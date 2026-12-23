// SPDX-License-Identifier: Apache-2.0
// Control server: lets a program in one pane (a script, or an AI agent such as Claude Code) drive the others.
// It listens on a Unix socket that only this user can open; the `runcom` CLI in bin/ is its client.
// One request per connection: a JSON line in, a JSON line out.
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { execFile } = require('child_process');
const jr = require('./journal');
const agentsTable = require('./bin/agents');
const consentText = require('./bin/consent-text'); // the words of the three permission questions
const questions = require('./features/questions');
const statusRules = require('./features/status/rules');
const { outcome } = require('./features/status/outcome');

const KEYS = {
  enter: '\r', return: '\r', esc: '\x1b', escape: '\x1b', tab: '\t', 'shift-tab': '\x1b[Z', space: ' ',
  backspace: '\x7f', delete: '\x1b[3~', up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D',
  home: '\x1b[H', end: '\x1b[F', pageup: '\x1b[5~', pagedown: '\x1b[6~',
};
function keyBytes(name) {
  const k = String(name).toLowerCase();
  if (KEYS[k]) return KEYS[k];
  const m = /^(?:ctrl|c)[-+]([a-z])$/.exec(k);
  if (m) return String.fromCharCode(m[1].charCodeAt(0) - 96);
  if ([...String(name)].length === 1) return String(name); // a single character is typed as itself
  throw new Error(`unknown key "${name}" (try: enter esc tab up down left right backspace space ctrl-c ctrl-d …)`);
}

// Raw terminal bytes -> the text a person would have seen scroll past.
function plain(s) {
  s = s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')     // OSC (titles, our markers)
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')                   // CSI (colours, cursor moves)
    .replace(/\x1b[()][0-9A-Za-z]/g, '')
    .replace(/\x1b[=>78MDEHc]/g, '');
  return s.split('\n').map((l) => {
    l = l.replace(/\r+$/, '');
    const i = l.lastIndexOf('\r');                             // progress bars: keep the last redraw
    return i >= 0 ? l.slice(i + 1) : l;
  }).join('\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_OUT = 400000; // characters of output returned by `run`

// Pane credentials. Every pane's shell gets a random credential in $GRIDTERM_CALLER_ID; the CLI presents it, and
// the server works out from it which pane is calling. A number the caller merely claims ($GRIDTERM_PANE, --from)
// is never taken as its identity. (The variable's name avoids KEY/SECRET/TOKEN: Codex strips variables named like
// that from the commands it runs, and the credential must reach them.)
const creds = new Map(); // credential -> pane id
function issueCredential(id) {
  const c = crypto.randomBytes(16).toString('hex');
  creds.set(c, Number(id));
  return c;
}

// Operations a caller that can't prove which pane it is in may still use: leaving a message (it is marked unverified).
const OPEN_OPS = new Set(['msg']);

// ---------- The first-launch notice ("Before agents drive your terminals") ----------
// No command that types into, reads, runs in, opens, closes or moves a pane works until the person has accepted this notice
// (once; again whenever NOTICE.version changes). The check is HERE, on the server, so no window state can skip it: a window
// that is closed, an Escape, or a missing answer all mean "not accepted". These commands only describe or leave messages and
// work before: they cannot act in a pane.
const NOTICE_FREE = new Set(['msg', 'inbox', 'list', 'tabs', 'projects', 'journal']);
const NOTICE = {
  version: 1, // raise it when the text changes in a way that matters: everyone is asked again
  title: 'Before agents drive your terminals',
  text: 'Runcom lets AI agents type into your terminals and run commands as you. Agents are third-party programs you choose to run. They can change or delete anything your account can. Runcom\'s prompts reduce that risk but cannot remove it. You are responsible for what you allow. No warranty. Licence: Apache 2.0 (GridTerm 1.0 to 1.2: MIT).',
  link: 'Read the full terms (opens Help > Legal)',
  button: 'I understand',
};
const NOTICE_REFUSED = 'Runcom\'s first-launch notice has not been accepted yet, so agents cannot drive panes. Nothing was done. The person must open Runcom, read the notice and click "I understand" (it is shown when an agent first tries to drive a pane, and again from Help > Legal > Show the first-launch notice again).';
// A notice that was declined is not asked again for NOTICE_HOLD_MS (the same manners as a refused permission question, REFUSAL_MS):
// commands in that time fail at once, so a looping agent cannot keep raising a modal over the person's work.
const NOTICE_HOLD_MS = 60000;
const noticeHeld = (secs) => `Runcom's first-launch notice was declined, so agents cannot drive panes. Nothing was done. It is not shown again for ${secs} more second${secs === 1 ? '' : 's'}, so that a repeating command cannot keep interrupting the person; after that the next command shows it again. The person can open it at any time from Help > Legal > Show the first-launch notice again.`;
// file: where the answer is kept; ask(): shows the notice and resolves true only for "I understand" (anything else, an error included, is false).
// holdMs / now: for tests. One notice at a time: commands that arrive while it is open wait for that one answer.
function makeNoticeGate({ file, version = NOTICE.version, ask, holdMs = NOTICE_HOLD_MS, now = Date.now }) {
  let pending = null;
  let heldUntil = 0;
  const accepted = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')).version === version; } catch { return false; } };
  const accept = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ version, acceptedAt: new Date().toISOString() }) + '\n', { mode: 0o600 }); heldUntil = 0; };
  const holdLeft = () => Math.max(0, Math.ceil((heldUntil - now()) / 1000));
  async function require_() {
    if (accepted()) return true;
    if (heldUntil > now()) return false; // declined a moment ago: do not ask again, do not touch the window
    if (!pending) pending = (async () => { let ok = false; try { ok = (await ask()) === true; } catch { ok = false; } if (ok) accept(); else heldUntil = now() + holdMs; return ok; })().finally(() => { pending = null; });
    return pending;
  }
  return { accepted, accept, require: require_, holdLeft, holdMs };
}
const noticeAccepted = { accepted: () => true, accept() {}, require: async () => true }; // for tests that are not about the notice

// ----- Is the caller really inside the pane whose credential it presents? -----
// The credential sits in the pane's environment, and any process of this user can read another process's environment
// (`ps eww`). So a credential alone proves nothing: Runcom also checks that the process at the other end of the
// socket belongs to that pane, i.e. is its shell or a descendant of it. Node has no API for a Unix socket's peer
// pid, so the check uses /usr/sbin/lsof: the server's end of the connection has a kernel address; the peer's end
// shows "->" that address. It is done ONCE PER CONNECTION, started the moment the connection is accepted (before the
// request is read) and finished before any reply: a caller that waits for the answer, as the runcom command
// does, is still connected while it is looked up. One lsof and one ps run together (about 25 ms).
// A caller that has already disconnected can't be identified at all ("gone"): it is not refused as an intruder, it
// just can't be verified.
const runTool = (cmd, args, timeout) => new Promise((resolve) => {
  execFile(cmd, args, { timeout, maxBuffer: 16 << 20 }, (err, out) => { // lsof exits 1 when some item has no match: not a failure
    const failed = err && (err.killed ? 'timed out' : (err.code === 'ENOENT' || err.code === 'EACCES') ? String(err.code) : err.signal ? String(err.signal) : '');
    resolve({ out: out || '', failed: failed || '' });
  });
});
// `lsof -F pcfdn` output -> one record per socket: { pid, cmd, fd, d (kernel address), n (name) }
function parseLsof(out) {
  const recs = [];
  let pid = 0; let cmd = ''; let cur = null;
  for (const line of out.split('\n')) {
    const t = line[0]; const v = line.slice(1);
    if (t === 'p') { pid = Number(v); cmd = ''; cur = null; } else if (t === 'c') cmd = v;
    else if (t === 'f') { cur = { pid, cmd, fd: v, d: '', n: '' }; recs.push(cur); } else if (cur && t === 'd') cur.d = v;
    else if (cur && t === 'n') cur.n = v;
  }
  return recs;
}
// Who is at the other end of `conn`? Resolves to { pid, command, chain: Set(pid and all its ancestors) },
// or { gone: true } (already disconnected), or { failed: 'why the check could not run' }. Never rejects.
async function lookPeer(conn, T, st) {
  const fd = conn && conn._handle && conn._handle.fd;
  if (!(fd >= 0)) return { gone: true };
  if (Date.now() < st.downUntil) return { failed: st.why };
  const [l, p] = await Promise.all([
    runTool(T.lsof, ['-b', '-w', '+c', '0', '-a', '-u', String(process.getuid()), '-U', '-F', 'pcfdn'], T.timeout),
    runTool(T.ps, ['-axo', 'pid=,ppid='], T.timeout),
  ]);
  const why = l.failed ? `lsof ${l.failed}` : p.failed ? `ps ${p.failed}` : '';
  if (why) { st.down(why); return { failed: why }; }
  const recs = parseLsof(l.out);
  const mine = recs.find((r) => r.pid === process.pid && String(r.fd) === String(fd));
  if (!mine || !mine.d) return { gone: true };
  const peers = recs.filter((r) => r.n === `->${mine.d}`); // our own end shows the socket path, not "->"
  if (!peers.length) return { gone: true };
  const parent = new Map();
  for (const line of p.out.split('\n')) { const m = /^\s*(\d+)\s+(\d+)/.exec(line); if (m) parent.set(Number(m[1]), Number(m[2])); }
  const chain = new Set();
  for (const r of peers) for (let x = r.pid, i = 0; x > 0 && i < 64 && !chain.has(x); i++, x = parent.get(x) || 0) chain.add(x);
  return { pid: peers[0].pid, command: peers[0].cmd, chain };
}
const NO_CRED = 'this program can\'t show which Runcom pane it runs in ($GRIDTERM_CALLER_ID is missing or no longer valid), '
  + 'so it can only leave messages (runcom msg <pane> --from <your pane> "…"). Run runcom from a program started inside a Runcom pane.';

// ctx: { sockPath, panes (id -> { p, wc, lastOut, taps, proto, … }), ask(wc, op, args), shellName, cwdOf(id) }
// Per pane, the server also keeps: proto (the state the program last reported, see OSC 7501 in renderer.js),
// sentAt/task/driver (the last instruction it was given and by which pane) and createdBy.
function start(ctx) {
  const { panes, ask } = ctx;
  const mail = new Map(); // pane id -> [{ from, text, at }]: messages other panes left for it
  const runLocks = new Map(); // pane id -> the pane whose `runcom run` is going there: one run per pane at a time

  const rec = (id) => {
    const r = panes.get(Number(id));
    if (!r) throw new Error(`no pane ${id} (see: runcom list)`);
    return r;
  };
  const procOf = (r) => { try { return r.p.process || ''; } catch { return ''; } };
  // Which agent runs in this pane: from its process name AND its command line (Claude Code's process is named "claude.exe").
  const agentOfPane = (r) => agentsTable.agentOf(procOf(r), r.cmd);
  const atPrompt = (r) => procOf(r).replace(/^-/, '') === ctx.shellName;

  // The identity check (see lookPeer). ctx.peerCheck: tests may supply their own; ctx.tools: other lsof/ps paths.
  const T = { lsof: (ctx.tools && ctx.tools.lsof) || '/usr/sbin/lsof', ps: (ctx.tools && ctx.tools.ps) || '/bin/ps', timeout: ctx.lsofTimeout || 2500 };
  const COOLDOWN = ctx.peerCooldown === undefined ? 15000 : ctx.peerCooldown;
  // When lsof or ps fails or hangs, calls that present a credential fail closed at once for a while (instead of each
  // waiting out the timeout), and the main log says so once.
  const peerState = { downUntil: 0, why: '', down(why) {
    this.downUntil = Date.now() + COOLDOWN; this.why = why;
    console.error(`control: cannot check which program is calling (${why}); calls that present a pane credential fail closed for ${Math.round(COOLDOWN / 1000)} s`);
  } };
  const refusals_log = []; // the last 50, for a future audit view
  // How does the caller at `conn` stand with pane `claimed`'s credential? { ok } | { outside: peer } | { gone } | { failed }
  async function verdict(conn, peer, claimed) {
    if (ctx.peerCheck) return (await ctx.peerCheck(conn, claimed)) ? { ok: true } : { outside: {} };
    const id = await peer;
    if (id.failed) return { failed: id.failed };
    if (id.gone) return { gone: true };
    const r = panes.get(claimed);
    const shell = r && r.p && r.p.pid;
    return shell && id.chain.has(shell) ? { ok: true } : { outside: id };
  }
  function logRefused(claimed, op, peer) {
    const e = { at: new Date().toISOString(), pane: claimed, op, pid: peer.pid || null, program: peer.command || null };
    refusals_log.push(e); if (refusals_log.length > 50) refusals_log.shift();
    console.error(`control: REFUSED pane ${claimed}'s credential for "${op}" from pid ${e.pid || '?'} (${e.program || '?'}), which is not running inside pane ${claimed}`);
  }

  // ----- Parked panes (features/park): their agent was ended and only `runcom wake` types there. -----
  async function isParked(id) {
    const r = panes.get(Number(id));
    if (!r || !(ctx.features && ctx.features.parked)) return false;
    if (!r.jid) r.jid = ((await ask(r.wc, 'featurePane', { id: Number(id) }).catch(() => null)) || {}).jid; // not journalled yet
    return !!(r.jid && ctx.features.parked(r.jid));
  }
  async function notParked(ids) {
    for (const id of ids) if (await isParked(id)) throw new Error(`pane ${id} is parked: runcom wake ${id}. Nothing was typed.`);
  }

  // ----- Task tokens (how a driver can trust a report from a worker that can't prove which pane it is) -----
  // `runcom send` puts a fresh token where the brief says {token}. A worker that passes it back with
  // `runcom msg --token` gets its report marked "unverified sender, task token matches". The token is one random
  // value per driver, worker and task: it works only for a message to that driver from that worker's pane number, it
  // expires, and a new task (any later send by that driver to that worker) cancels it. It is not a credential: it
  // opens no operation except leaving that one kind of message, and so grants no permission over any pane.
  const TASK_TTL = ctx.taskTokenTtl || 6 * 3600 * 1000;
  const TASK_MAX = 50; // messages one token may carry
  const taskTokens = new Map(); // token -> { driver, worker, at, uses }
  // Tokens that were live when Runcom last closed, kept only as a hash (the journal never holds a usable token): the
  // worker still has the plain one in its brief, and showing it proves that just as before. Journal restore fills this.
  const restoredTokens = new Map(); // sha256(token) -> { driver, worker, at, uses }
  function revokeTaskTokens(driver, worker) {
    for (const [t, v] of taskTokens) if ((v.driver === driver && v.worker === worker) || Date.now() - v.at > TASK_TTL) taskTokens.delete(t);
    for (const [t, v] of restoredTokens) if ((v.driver === driver && v.worker === worker) || Date.now() - v.at > TASK_TTL) restoredTokens.delete(t);
  }
  function issueTaskToken(driver, worker) {
    revokeTaskTokens(driver, worker);
    const t = crypto.randomBytes(16).toString('hex');
    taskTokens.set(t, { driver, worker, at: Date.now(), uses: 0 });
    return t;
  }
  // Whether this Runcom issued the token (and it is still good); does not use it up.
  function knowsToken(token) {
    if (typeof token !== 'string' || token.length >= 200) return false;
    const v = taskTokens.get(token) || restoredTokens.get(jr.hashToken(token));
    return !!v && Date.now() - v.at <= TASK_TTL;
  }
  function takeTaskToken(token, to, from) {
    let v = typeof token === 'string' ? taskTokens.get(token) : null;
    let forget = () => taskTokens.delete(token);
    if (!v && typeof token === 'string' && token.length < 200) { const h = jr.hashToken(token); v = restoredTokens.get(h) || null; forget = () => restoredTokens.delete(h); }
    if (!v) return false;
    if (Date.now() - v.at > TASK_TTL) { forget(); return false; }
    if (v.driver !== to || v.worker !== from || v.uses >= TASK_MAX) return false;
    v.uses++;
    return true;
  }

  // The pane a credential belongs to, or 0. Credentials of closed panes are dropped (pane ids are never reused).
  function whoIs(cred) {
    if (typeof cred !== 'string' || !creds.has(cred)) return 0;
    const id = creds.get(cred);
    if (panes.has(id)) return id;
    creds.delete(cred);
    return 0;
  }

  // ----- Who may drive which pane -----
  // A pane may drive itself and the panes it created (runcom new). Any other pane, in this tab or another tab or
  // window, only with the person's approval, asked once per driver and pane and remembered until Runcom quits.
  // Two levels. "read" lets a pane read another pane's screen. "drive" lets it type, press keys, run commands, close,
  // rename and retype commands there, and includes read. Whatever runs in a pane can read that pane's credential, so
  // a pane allowed to drive pane B can also act AS pane B (its inbox, the panes B created, B's own grants): the
  // question for "drive" says so. "read" does not hand that over, which is why reading asks separately.
  const grants = new Map(); // "driver>target" -> 'read' | 'drive'
  const refusals = new Map(); // "driver>target|level" -> time until which a "Don't Allow" stands
  const pair = (from, id) => `${from}>${id}`;
  const owns = (from, id) => id === from || (panes.get(id) || {}).createdBy === from;
  const allowed = (from, id, level = 'drive') => owns(from, id) || grants.get(pair(from, id)) === 'drive' || (level === 'read' && grants.get(pair(from, id)) === 'read');
  const grant = (from, id, level) => { if (grants.get(pair(from, id)) !== 'drive') grants.set(pair(from, id), level); };
  const refusedUntil = (from, id, level) => refusals.get(`${pair(from, id)}|${level}`) || 0;
  const REFUSAL_MS = 60000; // a "Don't Allow" holds this long, so a looping agent can't keep raising the question
  const GONE = 'the runcom command that asked has ended, so nothing was done';
  // One question at a time per asking pane; different panes' questions never wait for each other, and a call that
  // needs no question never waits at all.
  const asking = new Map(); // driver pane -> promise of its current question

  // What a pane is running, in words: the foreground command line if known (not "Electron" for the runcom CLI itself).
  // Runcom's own binary also runs scripts as node (ELECTRON_RUN_AS_NODE: the demo's stand-in agent, the runcom
  // CLI). Its name ("Electron" in development, "Runcom" when packaged) says nothing, so such a pane is named after
  // the script it runs: "demo-agent driver 2 3". fresh: id -> command line read just now (see foreground()).
  const HOST_NAMES = new Set(['electron', 'gridterm', path.basename(process.execPath).toLowerCase(), ...jr.OWN_NAMES]); // rename:keep
  const isHost = (word) => { const w = String(word || '').replace(/^-/, ''); return HOST_NAMES.has(w.slice(w.lastIndexOf('/') + 1).toLowerCase()); };
  const ownScript = (c) => {
    if (!(c.startsWith(process.execPath + ' ') || isHost(c.split(/\s/)[0]))) return null;
    const m = /([^\s/]+)\.[cm]?js(?=\s|$)(.*)$/.exec(c);
    // The CLI's script is named gridterm.js on disk; a person reads (and typed) the command: runcom read 2
    return m ? `${m[1] === 'gridterm' && jr.OWN_NAMES[0] ? jr.OWN_NAMES[0] : m[1]}${m[2]}`.trim() : null; // rename:keep
  };
  const running = (x, fresh) => {
    const r = panes.get(x.id);
    const c = ((fresh && fresh.get(x.id)) || (r && r.cmd) || x.process || 'shell').replace(/^-/, '');
    const w = ownScript(c) || c.replace(/^\S*\/(?=[^/\s]+)/, '');
    return w.length > 60 ? `${w.slice(0, 59)}…` : w;
  };
  const label = (x, fresh) => `#${x.id}${x.name ? ` "${x.name}"` : ''} (${running(x, fresh)}${x.cwd ? ` in ${x.cwd.replace(os.homedir(), '~')}` : ''})`;
  // The command lines that panes run in the foreground now, for those whose last look (main.js polls every few
  // seconds) found nothing better than Runcom's own binary: a script just started under it shows by its name.
  function foreground(ids) {
    const want = [...new Set(ids)].map((id) => [id, panes.get(id)]).filter(([, r]) => r && r.p && r.p.pid && isHost(procOf(r)) && !ownScript((r.cmd || '').replace(/^-/, '')));
    if (!want.length) return Promise.resolve(new Map());
    return new Promise((resolve) => execFile('/bin/ps', ['-axww', '-o', 'pid=,tpgid=,args='], { timeout: 2000, maxBuffer: 16 << 20 }, (_err, out) => {
      const procs = new Map();
      for (const line of String(out || '').split('\n')) { const m = /^\s*(\d+)\s+(-?\d+)\s+(.*)$/.exec(line); if (m) procs.set(Number(m[1]), { tpgid: Number(m[2]), args: m[3] }); }
      const res = new Map();
      for (const [id, r] of want) {
        const sh = procs.get(r.p.pid);
        const fg = sh && sh.tpgid > 0 && sh.tpgid !== r.p.pid ? procs.get(sh.tpgid) : null;
        if (fg) res.set(id, fg.args);
      }
      resolve(res);
    }));
  }
  const where = (x, me) => (me && x.window !== me.window ? `, in another window, tab "${x.tab}"` : me && x.tabIndex !== me.tabIndex ? `, in tab "${x.tab}"` : '');

  // How a sheet names tiles (bin/consent-text.js), as the window does: "#21 “docs”" for a tile with a name, "Tile #3" without one,
  // "Claude #1" only for a tile whose program really is claude; `tileFull` adds what it runs and where. `fresh`: foreground().
  // Names come from the pane: control characters and quotes are removed and the length is cut; the #id always stands next to them.
  function tileNamers(fresh) {
    const cleanRaw = (t) => String(t == null ? '' : t).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u201c\u201d"]/g, ' ').replace(/\s+/g, ' ').trim();
    const clean = (t, max = 40) => consentText.shorten(cleanRaw(t), max); // too long: shortened in the middle, with an ellipsis
    const rawCmd = (x) => ((fresh && fresh.get(x.id)) || (panes.get(x.id) || {}).cmd || x.process || '').replace(/^-/, '');
    const isClaude = (x) => { const c = rawCmd(x); return /^(?:\S*\/)?claude(?:\s|$)/.test(c) || /\/@anthropic-ai\/claude-code\//.test(c); };
    const tileRef = (x) => (x.name && clean(x.name) ? `#${x.id} \u201c${clean(x.name)}\u201d` : `Tile #${x.id}`);
    const tileName = (x) => (isClaude(x) ? `Claude #${x.id}` : tileRef(x));
    const tileFull = (x, label = tileRef(x)) => `${label} (${clean(running(x, fresh)) || 'shell'}${x.cwd ? ` in ${clean(x.cwd.replace(os.homedir(), '~'))}` : ''})`;
    return { clean, tileRef, tileName, tileFull };
  }

  // The person's "don't ask" switch (trust.js). The project that holds every one of these tiles, or null: the same
  // window and the same project id. (Name and folder only look the setting up: an agent can make a look-alike.)
  async function oneProject(ids) {
    let found = null;
    for (const id of ids) {
      const r = panes.get(id);
      if (!r || r.wc.isDestroyed()) return null;
      const list = await ask(r.wc, 'projects').catch(() => null);
      const pr = (Array.isArray(list) ? list : []).find((x) => (x.panes || []).includes(id));
      if (!pr || (found && (found.wc !== r.wc || found.projectId !== pr.projectId))) return null;
      found = { ...pr, wc: r.wc };
    }
    return found;
  }
  // True when the person has said not to ask for this: the asker is a real tile, and the switch is on for the whole app
  // or for the one project that holds the asker and every tile asked about. Nothing is granted or remembered, so
  // switching it off takes effect at the next command.
  async function trusted(from, ids) {
    if (!ctx.trust || !from || !panes.has(from)) return false;
    if (ctx.trust.all()) return true;
    const pr = await oneProject([from, ...ids]);
    return !!pr && ctx.trust.has(pr);
  }

  // Resolves when `from` may act on `ids` at `level`, asking the person if needed; throws if not. alive() says whether
  // the caller is still waiting: once it has gone, its question is withdrawn and nothing it asked for is done.
  // once: a yes is for this one action only (park, wake): asked every time whatever was allowed before, and nothing is granted.
  async function consent(from, ids, verb, { level = 'drive', asDriver = false, once = false, alive = () => true } = {}) {
    const lvl = asDriver ? 'init' : once ? verb : level;
    const has = (id) => (once ? owns(from, id) : allowed(from, id, level));
    const need0 = asDriver ? [ids[0]] : ids.filter((id) => !has(id));
    if (!need0.length) return;
    if (await trusted(from, need0)) return;
    const refusedNow = () => {
      const r = need0.filter((id) => refusedUntil(from, id, lvl) > Date.now());
      if (r.length) throw new Error(`the person did not allow pane ${from} to ${verb} pane ${r.join(', ')} (asked less than a minute ago); nothing was done`);
    };
    refusedNow();
    const prev = asking.get(from) || Promise.resolve();
    const run = prev.then(async () => {
      if (!alive()) throw new Error(GONE);
      const need = asDriver ? [ids[0]] : ids.filter((id) => !has(id));
      if (!need.length) return; // allowed meanwhile
      if (await trusted(from, need)) return; // switched on while this waited its turn
      refusedNow();
      const st = await state(from);
      const fresh = await foreground([from, ...need]);
      const lab = (x) => label(x, fresh);
      const me = st.find((x) => x.id === from);
      const row = (id) => st.find((x) => x.id === id) || { id };
      const tabMates = me ? st.filter((x) => x.id !== from && x.window === me.window && x.tabIndex === me.tabIndex).map((x) => x.id) : [];
      const who = me ? lab(me) : `#${from}`;
      // How the sheet names tiles (bin/consent-text.js), as the window does: "#21 “docs”" for a tile with a name, "Tile #3" without
      // one, "Claude #1" only for a tile whose program really is claude (not one whose command line merely contains the word).
      // `full` adds what the tile is running and where, as the old sheet did, so the person can tell the tile that runs ssh.
      // The role (lead, helper) is not known yet, so the sheet never uses it. Names come from the pane: control characters and
      // quotes are removed and the length is cut, and the #id always stands next to them.
      const { clean, tileRef, tileName, tileFull } = tileNamers(fresh);
      const whereLines = need.map((id) => { const w = where(row(id), me).replace(/^,\s*/, ''); return w ? `${tileRef(row(id))} is ${w}` : ''; }).filter(Boolean);
      let q;
      if (asDriver) {
        const target = row(ids[0]);
        const others = st.filter((x) => x.id !== target.id && x.window === target.window && x.tabIndex === target.tabIndex);
        q = consentText.build({ asDriver: true, askedBy: me ? tileName(me) : `Tile #${from}`, askedByFull: me ? tileFull(me, tileName(me)) : `Tile #${from}`, targets: [tileName(target)], full: [tileFull(target, tileName(target))], mates: others.map(tileRef), where: [] });
      } else if (once) {
        const Verb = verb[0].toUpperCase() + verb.slice(1);
        const does = verb === 'park' ? 'The agent there is ended to free memory. The tile and its conversation are kept.' : 'The agent there resumes its conversation.';
        q = { message: `${Verb} ${consentText.nameList(need.map((id) => tileRef(row(id))))}?`, buttons: [Verb, consentText.NOT_NOW],
          detail: `runcom ${verb} was typed in ${me ? tileName(me) : `Tile #${from}`}, which did not open ${need.length === 1 ? 'that tile' : 'those tiles'}. ${does} This is for this time only.\n\n${need.map((id) => tileFull(row(id))).join('\n')}` };
      } else {
        const checkbox = tabMates.some((id) => !allowed(from, id, level) && !need.includes(id));
        q = consentText.build({ level, asker: me ? tileName(me) : `Tile #${from}`, askerFull: me ? tileFull(me, tileName(me)) : '', targets: need.map((id) => tileRef(row(id))), full: need.map((id) => tileFull(row(id))), where: whereLines, checkbox });
      }
      // The third button, offered when the asker and every tile asked about are in one project.
      const home = ctx.trust ? await oneProject([from, ...need]) : null;
      if (home) Object.assign(q, consentText.withDontAsk(q, clean(home.name)));
      // Withdraw the question if the command that asked goes away while the person is deciding.
      const abort = new AbortController();
      const watch = setInterval(() => { if (!alive()) abort.abort(); }, 300);
      q.signal = abort.signal;
      const r = panes.get(from);
      let ans = { ok: false, checked: false };
      try { ans = ctx.consent ? await ctx.consent(r && r.wc, q) : ans; } catch {} finally { clearInterval(watch); }
      if (abort.signal.aborted || !alive()) throw new Error(GONE);
      if (!ans.ok) {
        need.forEach((id) => refusals.set(`${pair(from, id)}|${lvl}`, Date.now() + REFUSAL_MS));
        throw new Error(`the person did not allow pane ${from} to ${verb} pane ${need.join(', ')}; nothing was done. `
          + 'Use panes you created (runcom new), or ask the person.');
      }
      if (ans.always && home) { ctx.trust.set(home, true); return; } // the switch, not a grant: off again means off
      if (asDriver) {
        const target = row(ids[0]);
        grant(from, target.id, 'drive');
        st.filter((x) => x.id !== target.id && x.window === target.window && x.tabIndex === target.tabIndex).forEach((x) => grant(target.id, x.id, 'drive'));
        return;
      }
      if (once) return;
      need.forEach((id) => grant(from, id, level));
      if (ans.checked) tabMates.forEach((id) => grant(from, id, level));
    });
    const tail = run.catch(() => {});
    asking.set(from, tail);
    tail.then(() => { if (asking.get(from) === tail) asking.delete(from); });
    return run;
  }

  // A yes/no from the person about something other than a pane (replacing a saved setup). Same rules as consent():
  // one question at a time per asking pane, withdrawn when the caller has gone, a "Don't Allow" holds a minute.
  async function personSays(from, key, q, alive = () => true) {
    if ((refusals.get(key) || 0) > Date.now()) throw new Error('the person said no to this less than a minute ago; nothing was done');
    const prev = asking.get(from) || Promise.resolve();
    const run = prev.then(async () => {
      if (!alive()) throw new Error(GONE);
      const abort = new AbortController();
      const watch = setInterval(() => { if (!alive()) abort.abort(); }, 300);
      q.signal = abort.signal;
      const r = panes.get(from);
      let ans = { ok: false };
      try { ans = ctx.consent ? await ctx.consent(r && r.wc, q) : ans; } catch {} finally { clearInterval(watch); }
      if (abort.signal.aborted || !alive()) throw new Error(GONE);
      if (!ans.ok) { refusals.set(key, Date.now() + REFUSAL_MS); throw new Error('the person did not allow it; nothing was changed'); }
    });
    const tail = run.catch(() => {});
    asking.set(from, tail);
    tail.then(() => { if (asking.get(from) === tail) asking.delete(from); });
    return run;
  }

  // Saved tab and project setups are the person's: opening one types its commands at the prompts. An agent may replace
  // one without asking only if it saved that very setup itself (this session) and nobody has changed it since.
  const savedHere = new Map(); // "tab:<name>" | "project:<name>" -> { by: pane, json: the setup as stored }
  // (savedAt is left out: the store stamps it afresh on every read)
  const storedJson = (store, name) => { try { return JSON.stringify(store.get(name), (k, v) => (k === 'savedAt' ? undefined : v)); } catch { return null; } };
  async function mayReplace(kind, store, name, from, alive) {
    const before = storedJson(store, name);
    if (before === null) return; // nothing there to replace
    const key = `${kind}:${String(JSON.parse(before).name || name)}`;
    const mine = savedHere.get(key);
    if (mine && mine.by === from && mine.json === before) return;
    const me = (await state(from)).find((x) => x.id === from);
    await personSays(from, `${from}|replace|${key}`, {
      message: `Let pane ${me ? label(me) : `#${from}`} replace the saved ${kind} "${JSON.parse(before).name || name}"?`,
      detail: `Pane #${from} did not save this ${kind}${mine ? ' in its current form' : ''}. If you allow it, the saved setup is overwritten with pane #${from}'s: `
        + `its folders, and the commands typed at the prompts whenever anyone opens it. You can't get the old one back.`,
    }, alive);
  }
  const rememberSaved = (kind, store, res, from) => { if (res && res.ok) savedHere.set(`${kind}:${res.name}`, { by: from, json: storedJson(store, res.name) }); };

  async function state(from) {
    const rows = [];
    for (const wc of new Set([...panes.values()].map((r) => r.wc))) {
      if (wc.isDestroyed()) continue;
      rows.push(...((await ask(wc, 'state')) || []).map((x) => ({ ...x, window: wc.id })));
    }
    const fresh = await foreground(rows.map((x) => x.id));
    const home = from && ctx.trust ? await oneProject([from]) : null;
    const unasked = (id) => !!(ctx.trust && from && panes.has(from) && (ctx.trust.all() || (home && ctx.trust.has(home) && panes.get(id).wc === home.wc && home.panes.includes(id))));
    return Promise.all(rows.filter((x) => panes.has(x.id)).map(async (x) => {
      const r = panes.get(x.id);
      r.jid = x.jid || r.jid;
      const parked = ctx.features && ctx.features.parked && r.jid && ctx.features.parked(r.jid);
      return {
        ...x, ...(parked ? { status: { state: 'parked', text: '' } } : {}), running: running({ id: x.id, process: procOf(r) }, fresh), self: x.id === from, mine: !!from && x.id !== from && (allowed(from, x.id) || unasked(x.id)), // what would be allowed now: a driver restored from a restart is not a permission
        process: procOf(r), busy: !atPrompt(r), cwd: await ctx.cwdOf(x.id),
        task: r.task ? r.task.text : '', mail: (mail.get(x.id) || []).length,
        driver: r.driver || 0, // who last gave it instructions (0: nobody)
        driving: [...panes].filter(([, o]) => o.driver === x.id).map(([id]) => id).sort((p, q) => p - q),
      };
    }));
  }


  // ----- The journal (see journal.js): where every pane and agent is, so a restart can pick things up -----
  // snapshot() gathers the facts (the renderer's view of each pane, what the control server knows: last instruction,
  // driver, last reports, unread messages, reply tokens as hashes) and finds each agent's own conversation id from its
  // session files. main.js writes the result to journal.json. restore() is the other direction, after a restart.
  const jhome = ctx.home || os.homedir();
  const carried = new Map(); // jid -> the resume record of the run before, kept until it is resumed or dismissed
  const seenState = new Map(); // jid -> { kind, text, since }: when a pane's state last changed
  const convCache = new Map(); // foreground pid -> { at, conv }
  const jidIds = new Map(); // jid -> pane id, for panes restored from the previous journal
  const restoredJids = new Set();
  const prevRun = { closed: null, savedAt: 0 };
  const PS_LINE = /^\s*(\d+)\s+(-?\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+(.*)$/;
  // id -> { pid, start (ms), args } of the program in the foreground of each pane's terminal, or nothing at the prompt
  function foregrounds(ids) {
    if (ctx.foregroundOf) return Promise.resolve(new Map(ids.map((id) => [id, ctx.foregroundOf(id)]).filter(([, v]) => v)));
    return new Promise((resolve) => execFile(T.ps, ['-axww', '-o', 'pid=,tpgid=,lstart=,args='], { timeout: 3000, maxBuffer: 16 << 20, env: { ...process.env, LC_ALL: 'C' } }, (_err, out) => {
      const procs = new Map();
      for (const line of String(out || '').split('\n')) { const m = PS_LINE.exec(line); if (m) procs.set(Number(m[1]), { tpgid: Number(m[2]), start: jr.parseLstart(m[3]), args: m[4] }); }
      const res = new Map();
      for (const id of ids) {
        const r = panes.get(id); const sh = r && r.p && procs.get(r.p.pid);
        const fg = sh && sh.tpgid > 0 && sh.tpgid !== r.p.pid ? procs.get(sh.tpgid) : null;
        if (fg) res.set(id, { pid: sh.tpgid, start: fg.start, args: fg.args });
      }
      resolve(res);
    }));
  }
  const kindOf = (x) => {
    if (['working', 'blocked', 'done', 'error', 'idle'].includes(x.reported)) return x.reported;
    const st = x.status && x.status.state;
    if (st === 'needs_input') return 'blocked';
    if (st === 'failed') return 'error';
    if (st === 'working' || st === 'done') return st;
    return x.busy ? 'running' : 'prompt';
  };
  async function journalSnapshot() {
    const rows = (await state(0)).filter((x) => jr.JID.test(x.jid || ''));
    const fgs = await foregrounds(rows.map((x) => x.id));
    const now = Date.now();
    const byId = new Map(rows.map((x) => [x.id, x]));
    const agents = new Map(); // id -> { agent, args, pid, start }
    for (const x of rows) {
      panes.get(x.id).jid = x.jid;
      const fg = fgs.get(x.id);
      const det = fg && jr.detectAgent(fg.args);
      if (det) agents.set(x.id, { ...det, pid: fg.pid, start: fg.start || now });
    }
    const entries = Object.create(null);
    const live = new Set();
    for (const x of rows) {
      const r = panes.get(x.id);
      const ag = agents.get(x.id);
      let conv = null;
      if (ag && jr.AGENTS[ag.agent].resume) {
        const c = convCache.get(ag.pid);
        if (c && now - c.at < 8000 && c.conv.how && c.conv.how !== 'guess') conv = c.conv;
        else {
          const liveConv = ag.agent === 'claude' ? jr.claudeLive(jhome, ag.pid, ag.start) : null; // the agent's own record: exact
          if (liveConv) conv = liveConv;
          else {
            const others = [...agents].filter(([id, o]) => id !== x.id && o.agent === ag.agent && (byId.get(id).cwd || '') === (x.cwd || '')).map(([, o]) => ({ start: o.start }));
            const files = ag.agent === 'claude' ? jr.claudeFiles(jhome, x.cwd || '') : jr.codexFiles(jhome, x.cwd || '', ag.start, now);
            conv = jr.pickConversation(ag.agent, { start: ag.start, args: ag.args }, others, files);
          }
          convCache.set(ag.pid, { at: now, conv });
        }
      }
      const kind = kindOf(x);
      const text = (x.status && x.status.text) || (r.proto && r.proto.text) || '';
      const was = seenState.get(x.jid);
      const since = was && was.kind === kind && was.text === text ? was.since : now;
      seenState.set(x.jid, { kind, text, since });
      const peer = (id) => { const o = byId.get(id); return o ? { peerName: o.name || '', peerJid: o.jid } : { peerName: '', peerJid: '' }; };
      const driverRow = r.driver ? byId.get(r.driver) : null;
      const e = jr.paneEntry({
        id: x.id, jid: x.jid, name: x.name, project: x.project, tab: x.tab, tabIndex: x.tabIndex, window: x.window, cwd: x.cwd, branch: ctx.branchOf ? ctx.branchOf(x.cwd) : '',
        program: running(x), cmd: fgs.has(x.id) ? fgs.get(x.id).args : '', agent: ag && ag.agent, title: x.agentTitle,
        lastAsked: r.task ? { text: r.task.text, from: r.task.from, at: r.sentAt } : null, state: { kind, text, since },
        driver: r.driver, driverJid: driverRow ? driverRow.jid : '', driving: [...panes].filter(([, o]) => o.driver === x.id).map(([id]) => id),
        reportReceived: r.reportReceived ? { ...r.reportReceived, dir: 'received', ...peer(r.reportReceived.peer) } : null,
        reportSent: r.reportSent ? { ...r.reportSent, dir: 'sent', ...peer(r.reportSent.peer) } : null,
        unread: (mail.get(x.id) || []).map((m) => ({ ...m, fromJid: (byId.get(m.from) || {}).jid || '', fromName: (byId.get(m.from) || {}).name || '', restored: !!m.restored })),
      }, conv, safeCmdOf);
      // What can be picked up: the agent running now, or what was running when Runcom last closed (until it is resumed or dismissed).
      if (e.agentRunning) { carried.delete(x.jid); e.resume = jr.resumeOf(e, now, 'live'); } else if (carried.has(x.jid)) e.resume = carried.get(x.jid);
      entries[x.jid] = e;
      live.add(x.jid);
    }
    for (const j of [...seenState.keys()]) if (!live.has(j)) seenState.delete(j);
    for (const [pid, c] of convCache) if (now - c.at > 60000) convCache.delete(pid);
    const tokens = [
      ...[...taskTokens].map(([t, v]) => ({ h: jr.hashToken(t), ...v })),
      ...[...restoredTokens].map(([h, v]) => ({ h, ...v })),
    ].filter((v) => now - v.at < TASK_TTL && panes.has(v.driver) && panes.has(v.worker))
      .map((v) => ({ h: v.h, driverJid: panes.get(v.driver).jid || '', workerJid: panes.get(v.worker).jid || '', at: v.at, uses: v.uses })).filter((v) => v.driverJid && v.workerJid).slice(0, 256);
    jr.guardShared(Object.values(entries).map((e) => e.resume)); // several agents in one folder: never "--continue" (F3)
    return { v: 1, savedAt: now, app: { pid: process.pid }, closed: null, panes: entries, tokens };
  }
  const safeCmdOf = (c) => (ctx.safeCmd ? ctx.safeCmd(c) : String(c || '').split(/\s+/)[0]);
  // After a restart: bring back what is safe to bring back, for the panes a window has just restored.
  // idMap: jid -> the pane's id now. prev: journal.previousOf() of the file that was there at launch.
  function restoreJournal(prev, idMap) {
    prevRun.closed = prev.closed; prevRun.savedAt = prev.savedAt;
    const fresh = [];
    for (const [jid, id] of Object.entries(idMap)) {
      const e = prev.panes[jid];
      const r = panes.get(id);
      if (!e || !r || restoredJids.has(jid)) continue;
      restoredJids.add(jid); jidIds.set(jid, id); r.jid = jid; fresh.push([jid, id, e, r]);
      if (e.resume) carried.set(jid, e.resume);
      if (e.lastAsked && e.lastAsked.text) { r.task = { text: e.lastAsked.text, from: e.lastAsked.from || 0 }; r.sentAt = e.lastAsked.at || 0; }
      if (e.reportSent) r.reportSent = { text: e.reportSent.text, at: e.reportSent.at, verified: e.reportSent.verified, task: e.reportSent.task, peer: e.reportSent.peer };
      if (e.reportReceived) r.reportReceived = { text: e.reportReceived.text, at: e.reportReceived.at, verified: e.reportReceived.verified, task: e.reportReceived.task, peer: e.reportReceived.peer };
    }
    jr.guardShared(fresh.map(([, , e]) => e.resume)); // the records kept across the restart, same rule
    let mails = 0;
    for (const [jid, id, e, r] of fresh) {
      if (e.driverJid && jidIds.has(e.driverJid)) { r.driver = jidIds.get(e.driverJid); if (!r.wc.isDestroyed()) ask(r.wc, 'relate', { worker: id, driver: r.driver }).catch(() => {}); }
      if (e.unread.length) {
        const items = e.unread.map((m) => ({ from: (m.fromJid && jidIds.get(m.fromJid)) || 0, text: m.text, at: m.at, verified: m.verified, task: m.task, route: m.route, restored: true }));
        mail.set(id, [...(mail.get(id) || []), ...items]);
        mails += items.length;
        if (!r.wc.isDestroyed()) ask(r.wc, 'mail', { id, count: mail.get(id).length }).catch(() => {});
      }
    }
    let tokens = 0;
    for (const t of prev.tokens || []) {
      if (!t || !/^[0-9a-f]{64}$/.test(t.h) || restoredTokens.has(t.h) || !jidIds.has(t.driverJid) || !jidIds.has(t.workerJid) || Date.now() - t.at >= TASK_TTL) continue;
      restoredTokens.set(t.h, { driver: jidIds.get(t.driverJid), worker: jidIds.get(t.workerJid), at: Number(t.at) || 0, uses: Number(t.uses) || 0 });
      tokens++;
    }
    return { panes: fresh.length, resumable: fresh.filter(([, , e]) => e.resume).length, mail: mails, tokens };
  }

  // "3", "#3", a pane's name, a list like "2,api,5", or "others" (every other pane in the caller's tab)
  async function targets(spec, from) {
    const words = String(spec === undefined ? '' : spec).split(',').map((w) => w.trim()).filter(Boolean);
    if (!words.length) throw new Error('which pane? give an id or name from: runcom list');
    let st = null;
    const ids = [];
    for (const w of words) {
      if (/^#?\d+$/.test(w)) { ids.push(Number(w.replace('#', ''))); continue; }
      st = st || await state(from);
      if (w === 'others') {
        const me = st.find((x) => x.self);
        if (!me) throw new Error('"others" only works from inside a Runcom pane');
        const rest = st.filter((x) => !x.self && x.tabIndex === me.tabIndex && x.window === me.window).map((x) => x.id);
        if (!rest.length) throw new Error('there are no other panes in this tab');
        ids.push(...rest);
        continue;
      }
      const named = st.filter((x) => x.name === w);
      if (!named.length) throw new Error(`no pane is named "${w}" (see: runcom list)`);
      // The same name in two tabs or windows must not silently mean "the first one": a brief could reach the wrong pane.
      if (named.length > 1) throw new Error(`the name "${w}" is used by more than one pane (${named.map((x) => `#${x.id}`).join(', ')}); use a pane id (see: runcom list). Nothing was done.`);
      ids.push(named[0].id);
    }
    ids.forEach(rec);
    return [...new Set(ids)];
  }
  const one = async (spec, from) => {
    const ids = await targets(spec, from);
    if (ids.length !== 1) throw new Error('this command takes a single pane');
    return ids[0];
  };

  // ----- Tabs -----
  const windows = () => [...new Set([...panes.values()].map((r) => r.wc))].filter((wc) => !wc.isDestroyed());
  // A tab by number or by name, the caller's window first (or `home` if given). Tabs belong to projects:
  //   project: a project's name: only its tabs count;
  //   otherwise a number counts in the project of pane `anchor` (or the project the window shows), and a name is
  //   looked for in that project first, then in the window's other projects, then in other windows.
  // Resolves to { wc, tabId, index (within its project), name, project, projectId, panes: [ids] }.
  async function findTab(spec, from, home, { project, anchor } = {}) {
    const s = String(spec == null ? '' : spec).trim();
    if (!s) throw new Error('which tab? give its number or name (see: runcom tabs)');
    const want = project == null || project === '' ? null : String(project).trim();
    const me = home ? { wc: home } : panes.get(from);
    const wins = windows().sort((x, y) => (me && x === me.wc ? -1 : me && y === me.wc ? 1 : 0));
    const hits = [];
    for (const wc of wins) {
      let list = (await ask(wc, 'tabs')) || [];
      if (want) {
        const exact = list.filter((t) => t.project === want);
        list = exact.length ? exact : list.filter((t) => t.project.toLowerCase() === want.toLowerCase());
        if (!list.length) continue;
      }
      const anchorTab = anchor ? list.find((t) => t.panes.includes(anchor)) : null;
      const scopeId = want ? list[0].projectId : anchorTab ? anchorTab.projectId : (list.find((t) => t.projectShown) || list[0] || {}).projectId;
      const scoped = list.filter((t) => t.projectId === scopeId);
      if (/^\d+$/.test(s)) {
        const t = scoped[Number(s) - 1];
        if (t) return { wc, ...t };
        throw new Error(`there is no tab ${s} in project "${(scoped[0] || {}).project || '?'}" (it has ${scoped.length}; see: runcom tabs)`);
      }
      for (const l of [scoped, list]) {
        let named = l.filter((t) => t.name === s);
        if (!named.length) named = l.filter((t) => t.name.toLowerCase() === s.toLowerCase());
        if (named.length > 1) throw new Error(`more than one tab is named "${s}"${l === scoped ? ` in project "${named[0].project}"` : ''}: use its number, or --project (see: runcom tabs)`);
        if (named.length) { hits.push({ wc, ...named[0] }); break; }
      }
      if (hits.length && me && wc === me.wc) break; // the caller's own window wins
    }
    if (!hits.length) throw new Error(want ? `no tab "${s}" in a project named "${want}" (see: runcom tabs)` : `no tab is named "${s}" (see: runcom tabs)`);
    if (hits.length > 1) throw new Error(`there is a tab named "${s}" in more than one window; run this from a pane in the window you mean`);
    return hits[0];
  }
  // A project by number (in the caller's window) or name; no spec: the caller's own project.
  // Resolves to { wc, projectId, index, name, root, panes, … }.
  async function findProject(spec, from) {
    const me = panes.get(from);
    const s = String(spec == null ? '' : spec).trim();
    const wins = windows().sort((x, y) => (me && x === me.wc ? -1 : me && y === me.wc ? 1 : 0));
    for (const wc of wins) {
      const list = (await ask(wc, 'projects')) || [];
      const p = !s ? list.find((x) => x.panes.includes(from))
        : /^\d+$/.test(s) ? list[Number(s) - 1]
          : list.find((x) => x.name === s) || list.find((x) => x.name.toLowerCase() === s.toLowerCase());
      if (p) return { wc, ...p };
      if (!s || /^\d+$/.test(s)) break; // numbers and "my project" count in the caller's window only
    }
    throw new Error(s ? `no project "${s}" (see: runcom projects)` : 'name the project: this program is not in a Runcom pane');
  }
  async function callerTab(from) {
    const me = panes.get(from);
    if (!me) throw new Error('name the tab: this program is not in a Runcom pane');
    const t = ((await ask(me.wc, 'tabs')) || []).find((x) => x.panes.includes(from));
    if (!t) throw new Error('could not tell which tab this pane is in');
    return { wc: me.wc, ...t };
  }
  const livePanes = (ids) => ids.filter((id) => panes.has(id));
  // Projects hold the person's separate pieces of work. A pane works in ITS OWN project: what it creates without naming
  // another project goes there, whatever the person is looking at. To put panes in another project it must name it
  // (--project) and the person must allow it: asked once per project, until Runcom quits (a "no" holds a minute).
  const entered = new Set(); // "<pane>|<window>|<projectId>"
  // `dest`: { wc, projectId, name }; `ids`: the panes that would end up there (they may already live there).
  async function enterProject(from, dest, ids, verb, alive) {
    const me = panes.get(from);
    if (!me || !dest || dest.wc !== me.wc) return; // not a pane's own call, or another window (the move itself refuses)
    if (ctx.trust && ctx.trust.all()) return; // "never ask"
    const list = (x) => (Array.isArray(x) ? x : []);
    const projects = list(await ask(me.wc, 'projects'));
    const mine = projects.find((x) => x.panes.includes(from));
    if (!mine || mine.projectId === dest.projectId) return; // its own project (or no project to speak of)
    // Is the project being entered switched to "don't ask"? A yes given before it was does not cover it now.
    const open = !!(ctx.trust && ctx.trust.has(projects.find((x) => x.projectId === dest.projectId)));
    const key = `${from}|${dest.wc.id}|${dest.projectId}|${open}`;
    if (entered.has(key)) return;
    const tabsNow = list(await ask(me.wc, 'tabs'));
    const home = (id) => (tabsNow.find((t) => t.panes.includes(id)) || {}).projectId;
    if (ids && ids.length && ids.every((id) => home(id) === dest.projectId)) return; // panes already there: nothing enters
    const meRow = (await state(from)).find((x) => x.id === from) || { id: from };
    const N = tileNamers(await foreground([from]));
    const asker = N.tileName(meRow);
    await personSays(from, `${from}|enter|${dest.wc.id}|${dest.projectId}`, consentText.buildProject({ asker, askerFull: N.tileFull(meRow, asker), home: mine.name, project: dest.name, verb, open }), alive);
    entered.add(key);
  }

  // Mark the pane that is giving the orders, so the person can see who is driving what (and what it is waiting on).
  function driving(from, ids, waiting) {
    const r = panes.get(from);
    if (r && !r.wc.isDestroyed()) ask(r.wc, 'driver', { from, ids: ids.map(Number).filter((id) => id !== from), waiting }).catch(() => {});
  }

  function flash(ids, from, task) {
    driving(from, ids);
    const by = new Map();
    // the window's badge (and its Drivers tab) and the server's record (list, msg driver) say the same: the last pane to act on it
    ids.forEach((id) => { const r = panes.get(id); if (r) { by.set(r.wc, [...(by.get(r.wc) || []), id]); if (from && from !== id) r.driver = from; } });
    by.forEach((list, wc) => { if (!wc.isDestroyed()) ask(wc, 'flash', { ids: list, from, task }).catch(() => {}); });
  }
  // Remember what a pane was last asked and by whom: `list` shows it, `wait` uses the time, `msg driver` uses the sender.
  function instructed(id, from, text) {
    const r = panes.get(id);
    if (!r) return;
    r.sentAt = Date.now();
    r.task = { text: plain(String(text)).replace(/\s+/g, ' ').trim().slice(0, 160), from };
    r.brief = { text: jr.redact(plain(String(text))).slice(0, 4000), from, at: r.sentAt }; // whole, for modules (api.brief); memory only
    if (from && from !== id) { r.driver = from; if (!r.wc.isDestroyed()) ask(r.wc, 'relate', { worker: id, driver: from }).catch(() => {}); }
  }
  // Whether the pane owes a report (features/status): a task that names `runcom msg` sets it, another task clears it, a
  // short answer leaves it. Only for what one pane gives another. Returns a function that takes it back (nothing typed).
  function noteExpect(id, from, text) {
    const r = panes.get(id);
    if (!r || !(from > 0) || from === id) return () => {};
    let wants = null;
    try { wants = statusRules.expectsReport(String(text)); } catch (err) { console.error('status expect:', err.message); }
    if (wants !== true && wants !== false) return () => {};
    const before = r.expect || null;
    const mine = wants ? { from, at: r.sentAt || Date.now() } : null;
    r.expect = mine;
    return () => { if (r.expect === mine) r.expect = before; };
  }
  // What happened to one send, for the person: 'delivered' | 'typed' | 'unknown' (features/status/outcome.js). The screen
  // is looked at only when a known agent gave no sign of having taken the text. Never fails the send.
  async function sendOutcome(id, r, text, { result, enter, agent, shell }) {
    try {
      let stillInInput = false;
      if (enter && agent && !shell && panes.has(id) && (result === 'unconfirmed' || result === 'unreported')) {
        if (result === 'unreported') { // type() has only just pressed Enter: let the program redraw first
          const t0 = Date.now();
          await sleep(300);
          while (panes.has(id) && Date.now() - r.lastOut < 200 && Date.now() - t0 < 2500) await sleep(50);
        }
        stillInInput = await inputStillHolds(r, id, text);
      }
      return outcome({ result, enter, agent, atPrompt: shell, stillInInput });
    } catch (err) { console.error('send outcome:', err.message); return 'unknown'; }
  }
  // A guard for send/key: refuse if the pane isn't running what the sender thinks it is.
  function expectProgram(id, want) {
    if (!want) return;
    const r = rec(id);
    const have = (atPrompt(r) ? procOf(r) : `${procOf(r)} ${r.cmd || ''}`).toLowerCase(); // r.cmd is from the last look: at a prompt it is stale
    if (!have.includes(String(want).toLowerCase())) throw new Error(`pane ${id} is running "${procOf(r)}", not "${want}"; nothing was sent`);
  }

  // Type text into a pane the way a paste would arrive, then (optionally) press Enter.
  // Enter waits until the program has finished echoing the text: some programs fold an Enter that arrives in the
  // same burst into the paste and then sit there with the message typed but not submitted.
  // A terminal whose program has not switched it to raw input (it reads whole lines, or is still starting: an agent is cooked
  // for its first moments) keeps at most 1023 bytes of ONE line and drops the rest, Enter included, without a word. In raw mode
  // nothing is lost however long the text or however late the program reads (tested on macOS 25.5 with a 3 s deaf reader and
  // 30 KB), so there the text is written in one go, exactly as it always was. (A line-mode receiver given many SHORT lines still loses its unfinished last line, as before: this is no promise that nothing is lost there.) Only a line over COOKED_LINE bytes is a problem:
  // wait (bounded) for the program to go raw, which is what a starting agent does, else refuse before typing anything.
  const COOKED_LINE = 1000;
  const COOKED_WAIT = ctx.cookedWait === undefined ? 20000 : ctx.cookedWait;
  async function cookedHold(id, r, data) {
    if (!ctx.ttyMode || atPrompt(r)) return null; // a shell's line editor is raw
    const longest = Math.max(...data.split('\r').map((l) => Buffer.byteLength(l)));
    if (longest <= COOKED_LINE) return null;
    const t0 = Date.now();
    for (;;) {
      const m = await ctx.ttyMode(id).catch(() => null);
      if (!m || !m.canon || !panes.has(id)) return null; // raw (or cannot be told, or gone): send as always
      if (Date.now() - t0 >= COOKED_WAIT) return `cooked:${longest}:${Math.round(COOKED_WAIT / 1000)}`;
      await sleep(Math.min(250, Math.max(20, COOKED_WAIT / 4)));
    }
  }
  // guard (modules' sends): throws when the tile no longer holds what the text is for. It runs right before every write,
  // and such a send never clears what the person has half-typed.
  async function type(id, text, opts) {
    const r = rec(id);
    r.typing = (r.typing || 0) + 1; // a pane being typed into is not parked
    try { return await typeNow(id, text, opts); } finally { r.typing--; }
  }
  async function typeNow(id, text, { enter, clear, guard }) {
    const r = rec(id);
    await notParked([id]);
    // Bracketed-paste markers inside the text would end our paste early and turn the rest into typed keys: drop them.
    let data = String(text).replace(/\x1b\[20[01]~/g, '').replace(/\r?\n/g, '\r');
    const pasted = data.includes('\r') || data.length > 200;
    if (data.includes('\r') && await ask(r.wc, 'bracketed', { id }).catch(() => false)) data = `\x1b[200~${data}\x1b[201~`;
    if (data) { const held = await cookedHold(id, r, data); if (held) return held; } // nothing is typed in that case
    if (guard) guard(false);
    else if (clear || atPrompt(r)) r.p.write('\x15'); // clear anything half-typed (always safe at a shell prompt)
    if (data) r.p.write(data);
    if (!enter) return 'typed';
    const t0 = Date.now();
    await sleep(data ? 300 : 0);
    while (panes.has(id) && Date.now() - r.lastOut < 200 && Date.now() - t0 < 2500) await sleep(50);
    if (!panes.has(id)) return 'closed';
    const sentAt = Date.now();
    await notParked([id]);
    if (guard) guard(true);
    r.p.write('\r');
    // A program that reports its state should say "working" once it has the message. If it doesn't, and the
    // text arrived as a paste, the Enter was probably swallowed: press it once more.
    // A known agent that has not reported any state in this pane: it may still be starting (a text typed then can land
    // in a start-up question), or be a version that never reports. Say so instead of "sent".
    if (!r.proto && !atPrompt(r) && agentOfPane(r)) return 'unreported';
    if (!r.proto || atPrompt(r)) return 'typed';
    // "idle" is not a reaction: an agent that is starting reports it just before it can take input, and a text that
    // arrived a moment earlier is still sitting in its input box. Working, blocked, done and error are.
    const reacted = async (ms) => {
      const until = Date.now() + ms;
      while (Date.now() < until) { if (r.proto && r.proto.at >= sentAt && r.proto.state !== 'idle') return true; await sleep(60); }
      return false;
    };
    if (await reacted(3000)) return r.proto.state;
    if (!(pasted && panes.has(id))) return 'unconfirmed';
    // The Enter may have been folded into the paste, so the text still sits in the input line and a second Enter
    // submits it. But if the program took the text and has since shown a question, that Enter would answer it
    // ("Yes" is usually the default). So it is pressed only when the typed text is still visible in an input line;
    // otherwise nothing more is pressed: the program gets the same time to report, and the driver is told if it
    // doesn't ("unconfirmed": read the pane, then decide).
    if (await inputStillHolds(r, id, String(text))) { if (guard) guard(true); r.p.write('\r'); }
    if (panes.has(id) && await reacted(3000)) return r.proto.state;
    return 'unconfirmed';
  }
  // Is the end of `typed` still shown in the input box at the very bottom of the pane's screen? False when the
  // screen can't be read, when it doesn't show the text, when more than two lines follow it (a question box, a
  // list), or when what follows looks like a question or a choice: then the program has moved on, and an Enter
  // would answer it. When in doubt this says no: the cost is an "unconfirmed" the driver can resolve; the cost of
  // a wrong yes is an answered question.
  async function inputStillHolds(r, id, typed) {
    const plainLine = (l) => l.replace(/[\u2500-\u257f|>\u276f\u203a]+/g, ' ').replace(/\s+/g, ' ').trim(); // box lines and prompt marks
    const last = plainLine(typed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() || '');
    if (last.length < 3) return false;
    const tail = last.slice(-24);
    let screen = '';
    try { screen = String(((await ask(r.wc, 'read', { id, lines: 14 })) || {}).text || ''); } catch { return false; }
    const who = agentOfPane(r);
    const lines = screen.split('\n').map(plainLine).filter(Boolean).filter((l) => !agentsTable.isFooter(who, l)); // "? for shortcuts" is not a question
    let k = -1;
    lines.forEach((l, i) => { if (l.includes(tail)) k = i; });
    if (k < 0) return false;
    const after = lines.slice(k + 1);
    if (after.length > 2) return false;
    return !after.some((l) => /\?|\(y\/n\)|\byes\b|\bno\b|^\d+[.)]\s/i.test(l));
  }

  // Before a brief is typed into a known coding agent: would it be taken as something else? Two dangers, both seen with
  // Codex 0.179: a brief typed while the agent shows a question (an approval,
  // the start-up trust prompt) is taken as the answer, and the Enter that follows picks the default, usually "yes";
  // and a first character that the agent reads as a command ("!" runs the line as a shell command). Both refuse with
  // the next move, and type nothing. A short single-line text is an answer ("y"), not a brief, and goes through.
  async function guardBrief(id, text, { answer, raw }) {
    const r = rec(id);
    const who = agentOfPane(r);
    if (!who || atPrompt(r)) return;
    const label = agentsTable.AGENTS[who].label;
    if (!raw) {
      const bad = agentsTable.firstCharProblem(who, text);
      if (bad) throw new Error(`pane ${id}: ${bad}. Nothing was typed. Start the brief with a word (for example "Task: …"); to send it exactly as it is anyway (a command you mean, a path), add --raw.`);
    }
    const isBrief = /\n/.test(text) || text.length > 60;
    if (answer || !isBrief) return;
    const blocked = !!(r.proto && r.proto.state === 'blocked');
    let prompt = null;
    // A screen is only read when it can matter: the agent says it is blocked, or has said nothing yet (starting up).
    if (blocked || !r.proto) {
      try { prompt = agentsTable.promptOn(who, String(((await ask(r.wc, 'read', { id, lines: 30 })) || {}).text || '')); } catch {}
    }
    if (!blocked && !prompt) return;
    const what = prompt ? `${prompt.what} (${Object.keys(prompt.answers).map((k) => `${k}: runcom key ${id} ${prompt.answers[k]}`).join(' · ')})` : `its question: ${(r.proto && r.proto.text) || 'unknown'}`;
    throw new Error(`pane ${id} (${label}) is waiting for an answer to a question, not for a task: ${what}. A brief typed now would be taken as the answer and its Enter would pick the default, usually "yes". `
      + `Nothing was typed. Look first: runcom read ${id}. Answer it with runcom key ${id} <key>, wait (runcom wait ${id}), then send the brief. To answer with these very words, add --answer.`);
  }

  // Has a pane come to rest, and how? null while it is still going.
  function settled(id) {
    const r = panes.get(id);
    if (!r) return { state: 'closed' };
    const now = Date.now();
    const silent = now - r.lastOut;
    const justTold = r.sentAt && now - r.sentAt < 6000;
    if (atPrompt(r)) return silent >= 400 && !(r.sentAt && now - r.sentAt < 1500) ? { state: 'prompt' } : null;
    if (r.proto) { // the program reports its own state: the reliable case
      const fresh = !r.sentAt || r.proto.at >= r.sentAt;
      if (!fresh && justTold) return null; // it has just been told something: give it a moment to pick it up
      if (r.proto.state === 'working') return null;
      return { state: r.proto.state, text: r.proto.text || '', unchanged: !fresh };
    }
    // A program that reports nothing: all we can see is that it has stopped printing.
    return silent >= 5000 && !justTold ? { state: 'quiet' } : null;
  }

  const ops = {
    async list(a, from) {
      const rows = await state(from);
      // modules may add fields to a row (features/status: source, since, age, flag)
      if (ctx.features && ctx.features.decorateRows) {
        try { ctx.features.decorateRows(rows, person.facts()); } catch (err) { console.error('features list:', err.message); }
      }
      return { panes: rows };
    },

    async send(a, from, alive) {
      const ids = await targets(a.target, from);
      ids.forEach((id) => expectProgram(id, a.expect));
      await consent(from, ids, 'type into', { asDriver: !!a.asDriver && ids.length === 1 && ids[0] !== from, alive });
      ids.forEach((id) => { rec(id); expectProgram(id, a.expect); }); // again: panes may have changed while the person decided
      await notParked(ids);
      for (const id of ids) await guardBrief(id, String(a.text), { answer: !!a.answer, raw: !!a.raw });
      flash(ids, from, a.text);
      const results = {};
      const outcomes = {};
      await Promise.all(ids.map(async (id) => {
        instructed(id, from, a.text);
        const takeBack = noteExpect(id, from, a.text);
        // {pane} and {driver} become the receiving pane's id and the sender's, so one brief can tell every worker
        // how to report back: 'when done run: runcom msg {driver} --from {pane} "<result>"'
        // {token}: a one-task reply token for this worker (see "Task tokens"); any earlier one for it stops working
        revokeTaskTokens(from, id);
        const tok = /\{token\}/.test(String(a.text)) ? issueTaskToken(from, id) : '';
        const text = String(a.text).replace(/\{pane\}/g, String(id)).replace(/\{driver\}/g, String(from || '')).replace(/\{token\}/g, tok);
        const r = rec(id);
        // looked at before typing: a command typed at a prompt has become the agent by the time type() returns
        const was = { enter: a.enter !== false, shell: atPrompt(r), agent: atPrompt(r) ? '' : agentOfPane(r) || '' };
        results[id] = await type(id, text, { enter: was.enter, clear: !!a.clear });
        if (/^cooked:/.test(results[id])) takeBack();
        outcomes[id] = await sendOutcome(id, r, text, { ...was, result: results[id] });
      }));
      return { sent: ids, results, outcomes };
    },

    async key(a, from, alive) {
      const ids = await targets(a.target, from);
      ids.forEach((id) => expectProgram(id, a.expect));
      const bytes = (a.keys || []).map(keyBytes).join(''); // unknown key names fail before anyone is asked
      await consent(from, ids, 'press keys in', { alive });
      await notParked(ids);
      ids.forEach((id) => expectProgram(id, a.expect));
      ids.forEach((id) => { const r = rec(id); r.p.write(bytes); if (from && from !== id) r.driver = from; });
      flash(ids, from);
      return { sent: ids };
    },

    async read(a, from, alive) {
      const id = await one(a.target, from);
      const r = rec(id);
      await consent(from, [id], 'read the screen of', { level: 'read', alive });
      driving(from, [id]);
      const res = await ask(r.wc, 'read', { id, lines: a.lines });
      return { text: res.text, process: procOf(r), busy: !atPrompt(r) };
    },

    // Run one shell command in a pane that is sitting at its prompt; returns what it printed and its exit code.
    async run(a, from, alive) {
      const id = await one(a.target, from);
      const r = rec(id);
      if (id === from) throw new Error("can't `run` in your own pane; just run the command yourself");
      if (!atPrompt(r)) throw new Error(`pane ${id} is busy running "${procOf(r)}", not at a shell prompt. Use send/key/read to talk to that program, or wait for it.`);
      if (/[\r\n]/.test(a.command)) throw new Error('`run` takes a single line; join steps with && or ; (or use send)');
      await consent(from, [id], 'run commands in', { alive });
      await notParked([id]);
      rec(id); // still open?
      if (!atPrompt(r)) throw new Error(`pane ${id} is busy running "${procOf(r)}", not at a shell prompt`);
      const n = crypto.randomBytes(3).toString('hex');
      const status = ctx.shellName === 'fish' ? '$status' : '$?';
      // Invisible OSC markers bracket the output, so the echoed command line and the prompt are never mistaken for it.
      // zsh and bash source a small helper that prints them (bin/run.sh); other shells get them spelled out inline.
      const quoted = `'${a.command.replace(/'/g, `'\\''`)}'`;
      const line = ['zsh', 'bash'].includes(ctx.shellName)
        ? `. "$GT_RUN" ${n} ${quoted}`
        : `printf '\\033]7770;S;${n}\\007'; ${a.command}; printf '\\033]7770;E;${n};%s\\007' ${status}`;
      const S = `\x1b]7770;S;${n}\x07`;
      const E = new RegExp(`\\x1b\\]7770;E;${n};(\\d+)\\x07`);
      // One run per pane at a time: a second line typed into the pane while the first is still going would mix its
      // output and markers with the first. (No await between this check and the lock, so two runs can't both pass.)
      if (runLocks.has(id)) throw new Error(`pane ${id} is still running the command pane ${runLocks.get(id)} gave it with runcom run; wait for it to finish (runcom wait ${id}) and run yours then. Nothing was typed.`);
      runLocks.set(id, from);
      let buf = '';
      let dropped = false;
      const tap = (d) => { buf += d; if (buf.length > 4 * MAX_OUT && buf.includes(S)) { buf = S + buf.slice(-2 * MAX_OUT); dropped = true; } };
      r.taps.add(tap);
      try {
        r.p.write(`\x15 ${line}\r`); // \x15 clears anything half-typed; the leading space keeps it out of history where the shell allows
        instructed(id, from, a.command);
        flash([id], from, a.command);
        const deadline = Date.now() + (a.timeout > 0 ? a.timeout : 120) * 1000;
        const output = () => {
          const i = buf.indexOf(S);
          let out = plain(i < 0 ? '' : buf.slice(i + S.length).replace(E, '\x00').split('\x00')[0]).replace(/^\n+|\s+$/g, '');
          if (out.length > MAX_OUT) { out = out.slice(-MAX_OUT); dropped = true; }
          return out;
        };
        for (;;) {
          const m = E.exec(buf);
          if (m) return { id, output: output(), exitCode: Number(m[1]), truncated: dropped };
          if (!panes.has(id)) return { id, output: output(), exitCode: null, closed: true, truncated: dropped };
          if (Date.now() > deadline) return { id, output: output(), exitCode: null, timedOut: true, truncated: dropped };
          if (!alive()) return {};
          await sleep(40);
        }
      } finally { r.taps.delete(tap); runLocks.delete(id); }
    },

    // Wait for panes to come to rest. Returns when all of them have (or, with any, the first one), and at once
    // if one is blocked on a question or has failed: a driver should hear about that immediately.
    // quiet is the single-pane mode for programs that report nothing: "printed nothing for N seconds".
    async wait(a, from, alive) {
      const ids = await targets(a.target, from);
      const deadline = Date.now() + (a.timeout > 0 ? a.timeout : 300) * 1000;
      driving(from, ids, true);
      try {
        if (a.quiet > 0) {
          if (ids.length !== 1) throw new Error('--quiet takes a single pane');
          return await waitOld(ids[0], a, deadline, alive);
        }
        await sleep(150);
        for (;;) {
          const res = ids.map(settled);
          const row = (id, i) => ({ id, ...(res[i] || { state: 'working' }) });
          const urgent = res.some((x) => x && (x.state === 'blocked' || x.state === 'error' || x.state === 'closed'));
          if (res.every(Boolean) || urgent || (a.any && res.some(Boolean))) {
            const out = ids.map(row);
            // A blocked pane: say what it asks, when this caller may read that screen anyway (no new permission).
            for (const p of out) {
              if (p.state !== 'blocked' || !allowed(from, p.id, 'read')) continue;
              try {
                const r = panes.get(p.id);
                const scr = String(((await ask(r.wc, 'read', { id: p.id, lines: 30 })) || {}).text || '');
                const known = agentsTable.promptOn(agentOfPane(r), scr);
                if (known) p.prompt = { id: known.id, what: known.what, answers: known.answers };
                p.question = scr.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim()).slice(-12).join('\n');
              } catch {}
            }
            return { panes: out };
          }
          if (Date.now() > deadline) return { timedOut: true, panes: ids.map(row) };
          if (!alive()) return {};
          await sleep(120);
        }
      } finally { driving(from, ids, false); }
    },

    // ----- messages between panes: how a worker hands a result or a question back to its driver -----
    // A caller with a valid credential is who it is (verified). One without (a sandboxed agent that had to drop the
    // message as a file without $GRIDTERM_CALLER_ID, or a program outside Runcom) may say which pane it is with
    // --from; the message is delivered, marked unverified.
    async msg(a, from) {
      let to;
      const verified = !!from;
      if (!verified) { const c = Number(String(a.from || '').replace('#', '')); from = panes.has(c) ? c : 0; }
      if (a.target === 'driver') {
        const me = panes.get(from);
        if (!me || !me.driver || !panes.has(me.driver)) throw new Error('no pane has given this pane instructions yet, so there is no driver to tell; name a pane instead');
        to = me.driver;
      } else to = await one(a.target, from);
      const text = String(a.text || '').slice(0, 200000);
      if (!text.trim()) throw new Error('the message is empty');
      // task: a sender that couldn't prove its pane, but showed this task's reply token for this driver and worker
      const task = !verified && takeTaskToken(a.token, to, from);
      const now = Date.now();
      mail.set(to, [...(mail.get(to) || []), { from, text, at: now, verified, task, route: a.route === 'file' ? 'file' : 'socket' }]);
      if (ctx.features) { try { ctx.features.report({ from, to, text, at: now, verified }); } catch (err) { console.error('features report:', err.message); } }
      // The journal keeps the last report each pane sent and received (text, who, whether verified): see journalSnapshot.
      const rep = { text: text.slice(0, 600), at: now, verified, task: !!task };
      if (panes.has(from)) panes.get(from).reportSent = { ...rep, peer: to };
      if (panes.has(to)) panes.get(to).reportReceived = { ...rep, peer: from };
      const r = panes.get(to);
      if (r && !r.wc.isDestroyed()) ask(r.wc, 'mail', { id: to, count: mail.get(to).length }).catch(() => {});
      return { to };
    },

    async inbox(a, from, alive) {
      if (!panes.has(from)) throw new Error('inbox only works from inside a Runcom pane');
      const want = Math.max(1, Number(a.count) || 1);
      const deadline = Date.now() + (a.timeout > 0 ? a.timeout : 300) * 1000;
      if (a.wait) {
        driving(from, [], true);
        try {
          while ((mail.get(from) || []).length < want && Date.now() < deadline && alive()) await sleep(120);
        } finally { driving(from, [], false); }
      }
      const messages = mail.get(from) || [];
      if (!a.peek) {
        mail.delete(from);
        const r = panes.get(from);
        if (r && !r.wc.isDestroyed()) ask(r.wc, 'mail', { id: from, count: 0 }).catch(() => {});
      }
      return { messages, timedOut: !!a.wait && messages.length < want };
    },

    // A name that survives restarts, so "tests" keeps meaning the same pane when ids are handed out afresh.
    async name(a, from, alive) {
      const id = await one(a.target, from);
      await consent(from, [id], 'rename', { alive });
      return ask(rec(id).wc, 'name', { id, name: a.name || '' });
    },

    // Start again whatever was running in these panes before Runcom was last closed.
    async rerun(a, from, alive) {
      const ids = a.target ? await targets(a.target, from) : [...panes.keys()].filter((id) => allowed(from, id));
      await consent(from, ids, 'type a previous command into', { alive });
      if (a.target) await notParked(ids); // without a target, the window passes over them
      const done = [];
      for (const wc of new Set(ids.map((id) => rec(id).wc))) {
        const res = await ask(wc, 'rerun', { ids: ids.filter((id) => rec(id).wc === wc) });
        done.push(...(res.started || []));
      }
      done.forEach((d) => instructed(d.id, from, d.cmd));
      return { started: done };
    },

    // Where every pane and agent was and is: the journal (see journal.js). Reading it is reading about panes, so it needs the
    // same permission as reading their screens (asked once; your own panes and the ones you created need none).
    async journal(a, from, alive) {
      const ids = a.target ? await targets(a.target, from) : [...panes.keys()];
      await consent(from, ids, 'read the journal of', { level: 'read', alive });
      const doc = await journalSnapshot();
      const out = ids.map((id) => doc.panes[(panes.get(id) || {}).jid]).filter(Boolean).sort((x, y) => x.id - y.id);
      driving(from, ids.filter((id) => id !== from));
      return { savedAt: doc.savedAt, previous: { closed: prevRun.closed, savedAt: prevRun.savedAt }, panes: out };
    },

    // Type the resume command of each pane whose agent was running when Runcom last closed, WITHOUT Enter: the person (or
    // the driver, with runcom key <pane> enter) checks it first. Same permission as rerun: typing at the prompts.
    async resume(a, from, alive) {
      const ids = a.target ? await targets(a.target, from) : [...panes.keys()].filter((id) => allowed(from, id) && carried.has((panes.get(id) || {}).jid));
      await consent(from, ids, 'type a resume command into', { alive });
      if (a.target) await notParked(ids);
      const done = [];
      const skipped = [];
      for (const wc of new Set(ids.map((id) => rec(id).wc))) {
        const mine = ids.filter((id) => rec(id).wc === wc);
        const res = await ask(wc, 'resume', { ids: mine });
        done.push(...(res.started || []));
        skipped.push(...(res.skipped || []));
      }
      done.forEach((d) => { instructed(d.id, from, d.cmd); const j = (panes.get(d.id) || {}).jid; if (j) carried.delete(j); });
      return { started: done, skipped };
    },

    async new(a, from, alive) {
      const src = panes.get(from) || [...panes.values()].find((r) => !r.wc.isDestroyed());
      if (!src) throw new Error('no Runcom window is open');
      // --project naming a project that is open and is not the caller's own: that takes the person's say-so.
      // (A project that does not exist yet is made: nothing of anyone's is entered.)
      if (from && (a.project || a.projectRoot)) {
        const want = a.projectRoot ? path.resolve(a.projectRoot) : String(a.project);
        const got = await ask(src.wc, 'projects');
        const list = Array.isArray(got) ? got : [];
        const hit = a.projectRoot ? list.find((x) => x.root === want)
          : list.find((x) => x.name === want) || list.find((x) => x.name.toLowerCase() === want.toLowerCase());
        if (hit) await enterProject(from, { wc: src.wc, ...hit }, [], 'open tiles', alive);
      }
      const res = await ask(src.wc, 'new', { from, cwd: a.cwd ? path.resolve(a.cwd) : null, tab: a.tab || null, count: a.count, name: a.name, project: a.project || null,
        projectRoot: a.projectRoot ? path.resolve(a.projectRoot) : null }, 10000);
      (res.ids || []).forEach((id) => { const r = panes.get(id); if (r && from) r.createdBy = from; });
      return res;
    },

    async close(a, from, alive) {
      if (a.tab != null && a.tab !== false) { // close --tab <tab>: every pane in it, then the tab
        const t = await findTab(a.tab, from, undefined, { project: a.project, anchor: from });
        const busyIn = (list) => {
          const busy = list.filter((id) => panes.has(id) && !atPrompt(rec(id)));
          if (busy.length && !a.force) throw new Error(`tab "${t.name}": ${busy.map((id) => `pane ${id} is running "${procOf(rec(id))}"`).join(', ')}; nothing was closed. Add --force to close anyway.`);
        };
        busyIn(livePanes(t.panes));
        await consent(from, livePanes(t.panes), 'close', { alive });
        // Again after any question: the tab may have gained panes, or one may have started something, meanwhile.
        const now = ((await ask(t.wc, 'tabs')) || []).find((x) => x.tabId === t.tabId);
        if (!now) throw new Error(`tab "${t.name}" is no longer there; nothing was closed`);
        const ids = livePanes(now.panes);
        const unapproved = ids.filter((id) => !allowed(from, id));
        if (unapproved.length && !(await trusted(from, unapproved))) throw new Error(`tab "${t.name}" now also holds pane ${unapproved.join(', ')}, which pane ${from} may not close; nothing was closed`);
        busyIn(ids);
        // Close exactly the panes checked above, one by one (a tab closes with its last pane). Never close the tab by
        // id: a pane moved in after this point would go with it, unchecked and unasked.
        for (const id of ids) { const r = panes.get(id); if (r) await ask(r.wc, 'close', { id }); }
        const after = ((await ask(t.wc, 'tabs')) || []).find((x) => x.tabId === t.tabId);
        const arrived = after ? livePanes(after.panes) : [];
        if (arrived.length) return { closed: ids, tab: t.name, kept: arrived };
        if (after) await ask(t.wc, 'closeTab', { tabId: t.tabId }); // an empty tab (re-read just now): nothing to lose
        return { closed: ids, tab: t.name };
      }
      const ids = await targets(a.target, from);
      // Closing a pane ends whatever runs in it, so that takes saying so. Checked again after any question: a pane
      // may have started something while the person decided.
      const busyCheck = () => {
        const running = ids.filter((id) => panes.has(id) && !atPrompt(rec(id)));
        if (running.length && !a.force) throw new Error(`${running.map((id) => `pane ${id} is running "${procOf(rec(id))}"`).join(', ')}; nothing was closed. Add --force to close anyway.`);
      };
      busyCheck();
      await consent(from, ids, 'close', { alive });
      busyCheck();
      for (const id of ids) { const r = panes.get(id); if (r) await ask(r.wc, 'close', { id }); }
      return { closed: ids };
    },

    // Show panes in another tab of their window (a.tab: number or name) or in a new tab (a.newTab: true or a name).
    // Nothing about them changes but where they are shown. Moving a pane the caller didn't create takes the same
    // approval as driving it.
    async move(a, from, alive) {
      // --undo / --redo: the last move in the caller's window (its panes need the same approval as moving them)
      if (a.undo || a.redo) {
        const me = panes.get(from);
        if (!me) throw new Error('--undo works from inside a Runcom pane');
        const peek = (await ask(me.wc, 'movePeek', { redo: !!a.redo })) || { ids: [] };
        if (!peek.ids.length) throw new Error(`nothing to ${a.redo ? 'redo' : 'undo'}: no move in this window that can still be ${a.redo ? 'redone' : 'undone'}`);
        await consent(from, peek.ids.filter((id) => panes.has(id)), 'move', { alive });
        // Again after any question: the last move may have changed meanwhile, to one with other panes.
        const now = (await ask(me.wc, 'movePeek', { redo: !!a.redo })) || { ids: [] };
        const unapproved = now.ids.filter((id) => panes.has(id) && !allowed(from, id));
        if (unapproved.length && !(await trusted(from, unapproved))) throw new Error(`the move to ${a.redo ? 'redo' : 'undo'} changed and now involves pane ${unapproved.join(', ')}; nothing was moved. Try again.`);
        return ask(me.wc, 'moveUndo', { redo: !!a.redo }, 15000);
      }
      const ids = await targets(a.target, from);
      const wcs = new Set(ids.map((id) => rec(id).wc));
      if (wcs.size > 1) throw new Error('those panes are in different windows; move the panes of one window at a time');
      const [wc] = wcs;
      if (!a.newTab) {
        // a number counts in the project of the (first) pane moved, or in --project
        const t = await findTab(a.tab, from, wc, { project: a.project, anchor: ids[0] });
        if (t.wc !== wc) throw new Error(`tab "${t.name}" is in another window: panes move only between tabs of the same window`);
        a = { ...a, tab: String(t.index), tabId: t.tabId, tabProjectId: t.projectId, tabProject: t.project };
      }
      await consent(from, ids, 'move', { alive });
      // Into a project that is not the caller's own: the person says so too (not needed for panes already living there)
      if (!a.newTab) await enterProject(from, { wc, projectId: a.tabProjectId, name: a.tabProject }, ids, 'move tiles', alive);
      else if (a.project) {
        const got = await ask(wc, 'projects');
        const pj = (Array.isArray(got) ? got : []).find((x) => x.name === a.project || x.name.toLowerCase() === String(a.project).toLowerCase());
        if (pj) await enterProject(from, { wc, ...pj }, ids, 'move tiles', alive);
      }
      ids.forEach(rec); // still open?
      if (ids.some((id) => rec(id).wc !== wc)) throw new Error('a pane changed window meanwhile; nothing was moved');
      return ask(wc, 'move', { ids, tab: a.tab, tabId: a.tabId || 0, newTab: a.newTab || false, project: a.project || null });
    },

    // The open tabs of every window, or (a.saved) the saved tab setups.
    async tabs(a, from) {
      if (a.saved) return { saved: ctx.savedTabs ? ctx.savedTabs.list() : [] };
      const me = panes.get(from);
      const out = [];
      for (const wc of windows()) {
        const list = (await ask(wc, 'tabs')) || [];
        out.push(...list.map((t) => ({ ...t, window: wc.id, here: !!me && t.panes.includes(from) })));
      }
      return { tabs: out };
    },

    // The projects of every window (name, root, colour, tabs, panes, which panes need you), or (a.saved) the saved ones.
    // runcom consent status: reads the person's switch. There is no operation that sets it.
    async consent(a, from) {
      const pr = from ? await oneProject([from]) : null;
      let projectsOn = 0; // of the projects open now
      for (const wc of ctx.trust ? windows() : []) projectsOn += ((await ask(wc, 'projects').catch(() => [])) || []).filter((x) => ctx.trust.has(x)).length;
      return { all: !!(ctx.trust && ctx.trust.all()), project: pr ? pr.name : '', projectOn: !!(pr && ctx.trust && ctx.trust.has(pr)), projectsOn };
    },

    async projects(a, from) {
      if (a.saved) return { saved: ctx.savedProjects ? ctx.savedProjects.list() : [] };
      const me = panes.get(from);
      const out = [];
      for (const wc of windows()) {
        const list = (await ask(wc, 'projects')) || [];
        out.push(...list.map(({ uid, ...p }) => ({ ...p, window: wc.id, here: !!me && p.panes.includes(from) })));
      }
      return { projects: out };
    },

    // Store a project's setup under a name (default: the caller's project): its root, colour and every tab.
    // Reading another pane's folder and command takes the same approval as reading its screen.
    async 'save-project'(a, from, alive) {
      if (!ctx.savedProjects) throw new Error('saved projects are not available here');
      const pr = await findProject(a.project, from);
      await consent(from, livePanes(pr.panes || []), 'save the setup of', { level: 'read', alive });
      const { setup } = await ask(pr.wc, 'projectSetup', { projectId: pr.projectId });
      if (a.replace) await mayReplace('project', ctx.savedProjects, a.name, from, alive);
      const res = ctx.savedProjects.put(a.name, setup, !!a.replace);
      if (res.exists) throw new Error(`a saved project named "${res.name}" already exists; add --replace to overwrite it`);
      rememberSaved('project', ctx.savedProjects, res, from);
      return { ...res, project: pr.name };
    },

    // Open a saved project as a new project in the caller's window. Its commands are typed at the prompts, not run.
    // The caller created these panes, so it may drive them.
    async 'open-project'(a, from) {
      if (!ctx.savedProjects) throw new Error('saved projects are not available here');
      ctx.savedProjects.get(a.name); // fails here, with the reason, if there is no such saved project
      const src = panes.get(from) || [...panes.values()].find((r) => !r.wc.isDestroyed());
      if (!src) throw new Error('no Runcom window is open');
      const res = await ask(src.wc, 'openSavedProject', { name: a.name }, 30000);
      (res.ids || []).forEach((id) => { const r = panes.get(id); if (r && from) r.createdBy = from; });
      return res;
    },

    // Store a tab's setup under a name: each pane's folder, name, colour and the command it runs (secrets filtered).
    async 'save-tab'(a, from, alive) {
      if (!ctx.savedTabs) throw new Error('saved tabs are not available here');
      const t = a.tab != null && a.tab !== '' ? await findTab(a.tab, from, undefined, { project: a.project, anchor: from }) : await callerTab(from);
      await consent(from, livePanes(t.panes), 'save the setup of', { level: 'read', alive });
      const { setup } = await ask(t.wc, 'tabSetup', { tabId: t.tabId });
      if (a.replace) await mayReplace('tab', ctx.savedTabs, a.name, from, alive);
      const res = ctx.savedTabs.put(a.name, setup, !!a.replace);
      if (res.exists) throw new Error(`a saved tab named "${res.name}" already exists; add --replace to overwrite it`);
      rememberSaved('tab', ctx.savedTabs, res, from);
      return { ...res, tab: t.name };
    },

    // Open a saved tab as a new tab in the caller's window. Its commands are typed at the prompts, not run.
    // The caller created these panes, so it may drive them.
    async 'open-tab'(a, from) {
      if (!ctx.savedTabs) throw new Error('saved tabs are not available here');
      ctx.savedTabs.get(a.name); // fails here, with the reason, if there is no such saved tab
      const src = panes.get(from) || [...panes.values()].find((r) => !r.wc.isDestroyed());
      if (!src) throw new Error('no Runcom window is open');
      const res = await ask(src.wc, 'openSaved', { name: a.name, from }, 15000); // from: the tab opens in the caller's project
      (res.ids || []).forEach((id) => { const r = panes.get(id); if (r && from) r.createdBy = from; });
      return res;
    },

    // merge one tab into another of the same window. Every pane of <tab> moves into <into> with its
    // program undisturbed, and the emptied tab closes. Moving panes the caller didn't create takes the same approval
    // as `move`. Only the panes checked here move: one that enters <tab> while the person is being asked stays there.
    async 'merge-tab'(a, from, alive) {
      const src = await findTab(a.tab, from, undefined, { project: a.project, anchor: from });
      const dst = await findTab(a.into, from, src.wc, { project: a.intoProject || a.project, anchor: from });
      if (dst.wc !== src.wc) throw new Error(`tab "${dst.name}" is in another window: tabs merge only within a window`);
      if (dst.tabId === src.tabId) throw new Error(`can't merge tab "${src.name}" into itself`);
      const ids = livePanes(src.panes);
      if (!ids.length) throw new Error(`tab "${src.name}" has no panes to merge`);
      await consent(from, ids, 'move', { alive });
      await enterProject(from, { wc: dst.wc, projectId: dst.projectId, name: dst.project }, ids, 'merge tabs', alive);
      ids.forEach(rec); // still open?
      return ask(src.wc, 'mergeTab', { from: src.tabId, into: dst.tabId, ids }, 15000);
    },

    async focus(a, from) {
      const id = await one(a.target, from);
      if (!allowed(from, id, 'read') && !(await trusted(from, [id]))) throw new Error(`pane ${from} may not bring pane ${id} to the front: it did not create it and has not been allowed to read or control it`);
      await ask(rec(id).wc, 'focus', { id });
      return { focused: id };
    },
  };

  // ----- The window's modules (features/api.js): what the PERSON does there, or a rule the person set. -----
  // No permission question (the person can type into any pane), but the same safeguards as `send`: the program that was
  // expected, no brief typed into a question, control bytes of a paste dropped, the echo awaited before Enter.
  const byRule = (by) => /^rule:[\w.:-]{1,80}$/.test(String(by || ''));
  function origin(by) {
    if (by === undefined || by === 'person') return false;
    if (byRule(by)) return true;
    throw new Error('by: "person" or "rule:<id>"');
  }
  const blockedNow = (r) => !!(r.proto && r.proto.state === 'blocked');
  async function needNotice() {
    if (!(ctx.notice && await ctx.notice.require())) throw new Error(NOTICE_REFUSED);
  }
  // ----- What is in a tile at this very moment (modules only) -----
  // The window's list of what runs where is a few seconds old, and an agent can leave in that time: its words would then be
  // typed at a shell and run. So a module's send looks again, here, at the moment of sending.
  const BARE_SHELL = /^-?(zsh|bash|sh|fish|dash|ksh|tcsh|csh)(\s+-[A-Za-z-]+)*$/;
  async function liveIn(id) {
    const r = rec(id);
    const fg = atPrompt(r) ? null : (await foregrounds([id])).get(id);
    const cmd = fg ? (ctx.shortCommand ? ctx.shortCommand(fg.args) : fg.args) : '';
    const shell = atPrompt(r) || BARE_SHELL.test(cmd);
    const proc = procOf(r);
    r.cmd = shell ? '' : cmd || r.cmd;
    return { r, proc, shell, cmd: shell ? '' : cmd, run: shell || !fg ? 0 : fg.pid, started: shell || !fg ? 0 : fg.start || 0, agent: shell ? null : agentsTable.agentOf(proc, cmd) };
  }
  // Throws unless this is still the tile (jid: its journal id) and the program (run) that were chosen. Numbers are used
  // again after a tile closes, and one agent can be ended and another started in the same tile.
  async function stillChosen(id, now, { jid, run }) {
    if (jid) {
      const v = await ask(now.r.wc, 'featurePane', { id }).catch(() => null);
      if (!v || v.jid !== jid) throw new Error(`pane ${id} is not the pane that was chosen: that one has closed and its number is in use again. Nothing was typed.`);
    }
    if (run && now.run !== Number(run)) throw new Error(`pane ${id}: the program that was chosen has ended or been started again. Nothing was typed.`);
  }
  // Throws unless the tile holds what the caller means (expect: an agent's name, or part of a command line). A bare shell
  // is refused unless the caller says it knows (shell: true). check(): the cheap look to repeat right before each write.
  async function meantFor(id, { expect, shell, jid, run } = {}) {
    const now = await liveIn(id);
    const want = String(expect || '').trim().toLowerCase();
    if (now.shell && !shell) throw new Error(`pane ${id}: ${want ? `${want} is no longer running there` : 'no agent is running there'} (it is at a shell prompt). Nothing was typed.`);
    const same = agentsTable.AGENTS[want] ? now.agent === want : `${now.proc} ${now.cmd}`.toLowerCase().includes(want);
    if (want && !same) throw new Error(`pane ${id} now runs "${now.cmd || now.proc}", not "${expect}". Nothing was typed.`);
    await stillChosen(id, now, { jid, run });
    const check = (typed) => {
      if (panes.get(id) !== now.r || procOf(now.r) !== now.proc) {
        throw new Error(`pane ${id}: the program there ended or changed just now. ${typed ? 'The text was typed, but Enter was not pressed.' : 'Nothing was typed.'}`);
      }
    };
    return { ...now, check };
  }

  // Has the program that is there now reported a state? A report from before it started is the last program's.
  const hasReported = (now) => !!(now.r.proto && !now.shell && now.r.proto.at >= now.started);

  // ----- Parking (features/park/main.js). Claude Code's own record of its process, read fresh every time. -----
  const sessionOf = (pid) => { try { return JSON.parse(fs.readFileSync(path.join(jhome, '.claude', 'sessions', `${Number(pid)}.json`), 'utf8')); } catch { return null; } };
  // Is that conversation saved (so it can be resumed)? Its folder is named after where it was started.
  // -> when it was begun (ms), or 0: not saved.
  function transcript(cwd, id) {
    const born = (dir) => { try { const s = fs.statSync(path.join(dir, `${id}.jsonl`)); return s.size > 0 ? s.birthtimeMs || 1 : 0; } catch { return 0; } };
    const here = cwd ? born(jr.claudeDir(jhome, cwd)) : 0;
    if (here) return here;
    const root = path.join(jhome, '.claude', 'projects');
    try { for (const d of fs.readdirSync(root)) { const at = born(path.join(root, d)); if (at) return at; } } catch {}
    return 0;
  }
  // The last report this tile sent (the journal brings it back after a restart), if it belongs to this conversation.
  const reportOf = (r, born) => (born && r.reportSent && r.reportSent.text && r.reportSent.at >= born ? { text: jr.redact(r.reportSent.text, 600), at: r.reportSent.at } : null);
  // Everything below a process: [{ pid, args, rss (KB) }] and the KB of it and them together.
  const family = (pid) => new Promise((resolve) => execFile(T.ps, ['-axww', '-o', 'pid=,ppid=,rss=,args='], { timeout: 3000, maxBuffer: 16 << 20 }, (_err, out) => {
    const all = String(out || '').split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], rss: +m[3], args: m[4] }));
    const under = new Set([pid]);
    for (let more = true; more;) { more = false; for (const x of all) if (under.has(x.ppid) && !under.has(x.pid)) { under.add(x.pid); more = true; } }
    resolve({ children: all.filter((x) => under.has(x.pid) && x.pid !== pid).map(({ pid: id, args, rss }) => ({ pid: id, args, rss })), rss: all.filter((x) => under.has(x.pid)).reduce((n, x) => n + x.rss, 0) });
  }));
  const reportedSince = (r, start) => (r.proto && r.proto.at >= start ? r.proto.state : null);

  const person = {
    async agentFacts(id) {
      id = Number(id);
      const r = rec(id);
      const jid = ((await ask(r.wc, 'featurePane', { id }).catch(() => null)) || {});
      r.jid = jid.jid || r.jid;
      const fg = atPrompt(r) ? null : (await foregrounds([id])).get(id);
      const det = fg && jr.detectAgent(fg.args);
      const agent = det ? det.agent : null;
      const fam = det ? await family(fg.pid) : { children: [], rss: 0 };
      const live = agent === 'claude' && fg.start ? jr.claudeLive(jhome, fg.pid, fg.start) : null; // never a cached or worked-out id
      const sess = live ? sessionOf(fg.pid) || {} : {};
      const born = live ? transcript(sess.cwd, live.id) : 0;
      return {
        report: reportOf(r, born),
        jid: r.jid || '', name: jid.name || '', cwd: await ctx.cwdOf(id),
        pid: fg ? fg.pid : 0, start: fg ? fg.start || 0 : 0, agent, conv: live, saved: !!born,
        sessionStatus: sess.status || null, waitingFor: sess.waitingFor || null, sessionCwd: sess.cwd || null,
        reported: fg ? reportedSince(r, fg.start || 0) : null, createdBy: r.createdBy || 0, driver: r.driver || 0,
        atPrompt: atPrompt(r), typing: !!r.typing || Date.now() - (r.sentAt || 0) < 3000, children: fam.children, rss: fam.rss,
      };
    },
    // End that agent, only if it is still the very process, in the very conversation, and still doing nothing.
    // The last look and the signal are in one step: no await between them.
    async stopAgent(id, { pid, start, conv }) {
      id = Number(id);
      const r = rec(id);
      const fg = (await foregrounds([id])).get(id);
      const live = fg && fg.pid === pid && fg.start === start && start ? jr.claudeLive(jhome, pid, start) : null;
      if (!live || live.id !== conv || panes.get(id) !== r) return { ok: false, code: 'gone' };
      const state = reportedSince(r, start);
      if ((sessionOf(pid) || {}).status !== 'idle' || (state !== 'done' && state !== 'idle') || r.typing) return { ok: false, code: 'working' };
      try { process.kill(pid, 'SIGTERM'); } catch { return { ok: false, code: 'gone' }; }
      carried.delete(r.jid);
      return { ok: true };
    },
    isAlive(pid) { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } },
    allPanes: () => [...panes.keys()],
    // The person's own say-so for ending or resuming agents in tiles a shell tile did not open. Throws unless they agree.
    consent: (from, ids, verb, alive) => consent(Number(from), ids.map(Number), verb, { once: true, alive }),
    screenCells: (id) => ask(rec(id).wc, 'cells', { id: Number(id) }),
    resetModes: (id) => ask(rec(id).wc, 'resetModes', { id: Number(id) }),
    // One line at a shell prompt, run. Only there: never into a program.
    async typeAtShell(id, line) {
      const r = rec(id);
      if (/[\x00-\x1f\x7f-\x9f]/.test(line)) throw new Error('that is not one line of text');
      if (!atPrompt(r)) throw new Error(`pane ${id} is not at a shell prompt. Nothing was typed.`);
      r.p.write(`\x15${line}\r`);
      return { typed: line };
    },
    // What runs in a pane now, for a module that wants to show or check it.
    // The last thing this pane was told through Runcom, as given (secrets blanked, at most 4000 characters), or null.
    async brief(id) { return (panes.get(id) || {}).brief || null; },
    // What features/status judges, for every pane. From memory only (no ps, no window): it is asked every 2 s.
    facts() {
      return [...panes].map(([id, r]) => ({
        id, atPrompt: atPrompt(r), agent: atPrompt(r) ? '' : agentOfPane(r) || '',
        proto: r.proto ? { state: r.proto.state, text: r.proto.text || '', at: r.proto.at } : null,
        lastOut: r.lastOut || 0, expect: r.expect ? { ...r.expect } : null, reportAt: (r.reportSent && r.reportSent.at) || 0,
      }));
    },
    async running(id) {
      const now = await liveIn(Number(id));
      const { shell, cmd, run } = now;
      const reported = hasReported(now);
      // ready: an agent that has said it is there and is not asking anything. An agent that is not ready and not asking is
      // still starting (or is a version that never reports): a send to it is refused.
      return { shell, cmd, run, agent: now.agent || '', reported, ready: !!now.agent && reported && !blockedNow(now.r) };
    },
    // shell: true also types into a pane that is at a shell prompt, and never presses Enter there.
    async send(id, text, { enter = true, expect, by, answer = false, shell = false, starting = false, jid, run } = {}) {
      const rule = origin(by);
      id = Number(id);
      const r = rec(id);
      await notParked([id]);
      // control characters are keys, not text: only newline and tab are let through
      const words = String(text || '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
      if (!words) throw new Error('there is nothing to send');
      if (rule) await needNotice();
      const asked = (typed) => { if (blockedNow(r) && (rule || !answer)) throw new Error(`pane ${id} is waiting for an answer to a question, not for text; ${typed ? 'the text was typed, but Enter was not pressed' : 'nothing was sent'}`); };
      asked();
      const now = await meantFor(id, { expect, shell, jid, run });
      // without bracketed paste every newline is an Enter: the program would take the first line by itself
      if (words.includes('\n') && !await ask(r.wc, 'bracketed', { id }).catch(() => false)) throw new Error(`pane ${id} cannot take text of several lines as one paste; nothing was typed`);
      // an agent that has reported nothing may be starting, or asking its start-up question: look, whatever the length
      if (now.agent && !hasReported(now) && !(answer && !rule)) {
        const screen = String(((await ask(r.wc, 'read', { id, lines: 30 }).catch(() => null)) || {}).text || '');
        if (agentsTable.promptOn(now.agent, screen)) throw new Error(`pane ${id} is waiting for an answer to a question, not for text; nothing was sent`);
        // starting: true is the person saying "send it anyway"; a rule may not
        if (!starting || rule) throw new Error(`pane ${id}: ${now.agent} is still starting (it has not said it is ready). Nothing was typed. Try again in a moment.`);
      }
      await guardBrief(id, words, { answer: !!answer && !rule, raw: false });
      const guard = (typed) => { now.check(typed); asked(typed); };
      guard(false);
      instructed(id, 0, words);
      return { result: await type(id, words, { enter: enter && !now.shell, clear: false, guard }) };
    },
    async keys(id, keys, { expect, by, shell = false, jid, run } = {}) {
      if (origin(by)) throw new Error('a rule may only answer a question it recognises (answer), never press keys on its own');
      id = Number(id);
      await notParked([id]);
      const now = await meantFor(id, { expect, shell, jid, run });
      now.check(false);
      now.r.p.write((keys || []).map(keyBytes).join(''));
      return { sent: true };
    },
    // Press the key for one choice, only if the screen still shows the very question that was read (excerpt).
    async answer(id, { key, excerpt, by, jid, run } = {}) {
      const rule = origin(by);
      id = Number(id);
      const r = rec(id);
      await notParked([id]);
      if (rule) await needNotice();
      let now = null;
      let asking = 0; // the report that was standing when the screen was read
      const look = async () => {
        now = await liveIn(id); // first: it takes a moment, and the screen must be the last thing looked at
        await stillChosen(id, now, { jid, run });
        const screen = String(((await ask(r.wc, 'read', { id, lines: 200 })) || {}).text || '');
        asking = blockedNow(r) ? r.proto.at : 0;
        return now.agent && asking ? questions.fromScreen(now.agent, screen) : null;
      };
      const press = (n) => {
        if (procOf(r) !== now.proc || !blockedNow(r) || r.proto.at !== asking) throw new Error(`pane ${id}: the question changed just now; ${n === 'enter' ? 'Enter was not pressed' : 'nothing more was pressed'}. Open the tile.`);
        r.p.write(keyBytes(n));
      };
      const q = await look();
      if (!q || q.excerpt !== excerpt) throw new Error(`pane ${id} no longer shows that question; nothing was pressed. Open the tile.`);
      if (rule && !q.exact) throw new Error('this question does not say exactly what it asks, so a rule may not answer it');
      const choice = q.choices.find((c) => c.key === key);
      if (!choice) throw new Error('that is not one of the choices');
      // one answer per question: a second press would land in whatever comes next (set before the first write)
      // (the highlight marker is left out: moving it does not make it a new question)
      const stamp = `${r.proto.at}\n${q.excerpt.replace(/^\s*[\u276f\u203a>]/gm, ' ').replace(/\s+/g, ' ')}`;
      if (r.answered === stamp) throw new Error(`pane ${id}: that question has just been answered; nothing was pressed`);
      r.answered = stamp;
      const names = key.split(' '); // "down enter": move the highlight, then Enter
      if (names.length > 1) {
        for (const n of names.slice(0, -1)) { press(n); await sleep(120); }
        await sleep(250);
        // Enter takes whatever is highlighted: press it only once the screen shows the highlight on the chosen answer
        const again = await look();
        const there = again && again.choices.find((c) => c.label === choice.label);
        if (!there || there.key !== names[names.length - 1]) {
          r.answered = ''; // nothing was answered: it may be tried again
          throw new Error(`pane ${id}: the highlight did not move as expected, so Enter was not pressed. Open the tile.`);
        }
      }
      press(names[names.length - 1]);
      return { pressed: key };
    },
  };

  // A module's CLI operation acting for a pane: the CLI's own operations, so consent applies.
  const drive = (op, args, from, alive = () => true) => {
    if (!['send', 'key', 'read'].includes(op)) throw new Error(`modules may only send, key or read, not "${op}"`);
    if (!from) throw new Error(NO_CRED);
    return ops[op](args, from, alive);
  };

  async function waitOld(id, a, deadline, alive) {
    const r = rec(id);
    const quiet = a.quiet * 1000;
    await sleep(150);
    for (;;) {
      if (!panes.has(id)) return { state: 'closed' };
      if (Date.now() - r.lastOut >= quiet) return { state: 'quiet', process: procOf(r), busy: !atPrompt(r) };
      if (Date.now() > deadline) return { state: 'timeout', process: procOf(r), busy: !atPrompt(r) };
      if (!alive()) return {};
      await sleep(100);
    }
  }

  // Messages dropped as files. A sandboxed program (some coding agents run their commands in one) may not be
  // allowed to open our socket, but can usually still write to /tmp; `runcom msg` falls back to that.
  // Every Runcom running has its own subfolder, named after its socket (control-<pid>.sock), and pane ids of two
  // Runcoms overlap: a message left for "pane 1" must reach the Runcom whose pane wrote it, not whichever one
  // looks first. Files at the top level come from programs that don't know their Runcom (and from 1.1).
  const dropDir = ctx.mailDir || mailDropDir(); // ctx.mailDir: tests use a folder of their own
  const ownDrop = ctx.mailDir ? path.join(ctx.mailDir, String(process.pid)) : mailDropDir(ctx.sockPath);
  try { fs.mkdirSync(dropDir, { recursive: true, mode: 0o700 }); fs.mkdirSync(ownDrop, { mode: 0o700 }); } catch {}
  const privateDir = (d) => { try { const st = fs.lstatSync(d); return st.isDirectory() && st.uid === process.getuid(); } catch { return false; } };
  const collect = async () => {
    if (!privateDir(dropDir)) return;
    const files = [];
    for (const d of [ownDrop, dropDir]) {
      if (d === ownDrop && !privateDir(d)) continue;
      try { files.push(...fs.readdirSync(d).filter((n) => n.endsWith('.json')).map((n) => path.join(d, n))); } catch {}
    }
    for (const file of files) {
      try {
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.size > 400000) { fs.unlinkSync(file); continue; }
        const m = JSON.parse(fs.readFileSync(file, 'utf8'));
        // The shared folder is read by every Runcom of this user, so a file in it with no credential is only for the
        // copy that runs on the default data folder (what a program that knows nothing about its Runcom means). Any
        // other copy (a test, a hidden run) takes from it only a message carrying a reply token it issued itself, and
        // leaves everything else alone, untouched and not cleared.
        if (!file.startsWith(ownDrop + path.sep) && !m.cred && ctx.sharedDrop === false && !knowsToken(m.token)) continue;
        // In the shared folder, a credential this Runcom doesn't know belongs to another Runcom: leave the file for
        // it (it is cleared after a minute if nobody takes it). In our own subfolder it is ours either way.
        if (m.cred && !whoIs(m.cred) && !file.startsWith(ownDrop + path.sep)) throw new Error('not ours');
        // A reply token this Runcom did not issue belongs to another one: leave the message for it (cleared after a minute).
        if (!m.cred && m.token && !knowsToken(m.token) && !file.startsWith(ownDrop + path.sep)) throw new Error('not ours');
        // A file can't show which process wrote it, so a message left this way is always UNVERIFIED (the credential,
        // if any, still names the sender's pane and keeps it in the right Runcom, see above).
        await ops.msg({ target: String(m.to), text: String(m.text), from: whoIs(m.cred) || m.from, token: m.token, route: 'file' }, 0);
        fs.unlinkSync(file);
      } catch (err) {
        // Not ours to deliver (another Runcom may own that pane): leave it a while, then clear it out.
        try { if (Date.now() - fs.statSync(file).mtimeMs > 60000) fs.unlinkSync(file); } catch {}
      }
    }
  };
  const dropTimer = setInterval(collect, 700);

  const server = net.createServer((c) => {
    let data = '';
    let handled = false;
    const peer = ctx.peerCheck ? null : lookPeer(c, T, peerState); // started now, before the request is even read
    c.setEncoding('utf8');
    c.on('error', () => {});
    c.on('data', async (d) => {
      data += d;
      const i = data.indexOf('\n');
      if (handled || i < 0) return;
      handled = true;
      let res;
      try {
        const req = JSON.parse(data.slice(0, i));
        // a module's own operation ("feature:<module>.<verb>") goes through the same credential and notice checks
        const feature = !Object.prototype.hasOwnProperty.call(ops, req.op) && ctx.features ? ctx.features.op(String(req.op)) : null;
        if (!ops[req.op] && !feature) throw new Error(`unknown command "${req.op}"`);
        let caller = whoIs(req.cred); // req.from is only what the caller claims, and is not used as its identity
        let args = { ...(req.args || {}) };
        delete args.route; // set by Runcom only (a message that arrived as a file)
        if (caller) {
          // The credential counts only if the calling process belongs to that pane (its shell or below it).
          // The reply waits for this, so the caller is still connected while it is looked up.
          const v = await verdict(c, peer, caller);
          if (!v.ok) {
            const claimed = caller;
            caller = 0;
            if (v.outside) logRefused(claimed, req.op, v.outside);
            else if (v.gone) console.error(`control: "${req.op}" with pane ${claimed}'s credential could not be checked: the caller had already disconnected`);
            if (!OPEN_OPS.has(req.op)) {
              throw new Error(v.outside
                ? `refused: this program presented pane ${claimed}'s credential but is not running inside pane ${claimed}. `
                  + 'Only programs started in a pane (its shell, and what that shell starts) can act for it. Nothing was done.'
                : v.gone
                  ? 'Runcom could not tell which program was calling: it had disconnected before the check could run. Nothing was done. '
                    + 'Wait for Runcom\'s answer before exiting (the runcom command does).'
                  : `Runcom could not check which program is calling (${v.failed}), so nothing was done. This is a fault in Runcom's check, `
                    + 'not in your credential: wait a moment and try once more, then tell the person.');
            }
            args = { ...args, from: args.from || claimed }; // a message is still delivered, marked UNVERIFIED
          }
        }
        if (!caller && !OPEN_OPS.has(req.op)) throw new Error(NO_CRED);
        if (!NOTICE_FREE.has(req.op) && !(feature && feature.free) && !(ctx.notice && await ctx.notice.require())) throw new Error(ctx.notice && ctx.notice.holdLeft && ctx.notice.holdLeft() > 0 ? noticeHeld(ctx.notice.holdLeft()) : NOTICE_REFUSED);
        res = { ok: true, ...(await (feature ? feature.run : ops[req.op])(args, caller, () => !c.destroyed)) };
      } catch (err) { res = { ok: false, error: err.message || String(err) }; }
      if (!c.destroyed) c.end(JSON.stringify(res) + '\n');
    });
  });

  // Clear sockets left behind by instances that are gone, then listen where only this user can connect.
  const dir = path.dirname(ctx.sockPath);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) {
    const m = /^control-(\d+)\.sock$/.exec(f);
    if (!m) continue;
    let live = true;
    try { process.kill(Number(m[1]), 0); } catch (err) { live = err.code === 'EPERM'; }
    if (!live || Number(m[1]) === process.pid) { try { fs.unlinkSync(path.join(dir, f)); } catch {} }
  }
  const mask = process.umask(0o177);
  server.listen(ctx.sockPath, () => { try { fs.chmodSync(ctx.sockPath, 0o600); } catch {} });
  process.umask(mask);
  server.on('error', (err) => console.error('control server:', err.message));
  return { person, drive, journal: { snapshot: journalSnapshot, restore: restoreJournal, dismiss: (jid) => carried.delete(jid), pending: () => [...carried.keys()] }, close() { clearInterval(dropTimer); try { server.close(); } catch {} try { fs.unlinkSync(ctx.sockPath); } catch {} try { fs.rmSync(ownDrop, { recursive: true, force: true }); } catch {} } };
}

// The shared drop folder, or (given a Runcom's socket path) that Runcom's own subfolder in it.
function mailDropDir(sockPath) {
  const base = path.join('/tmp', `gridterm-mail-${os.userInfo().uid}`);
  const m = sockPath && /control-(\d+)\.sock$/.exec(sockPath);
  return m ? path.join(base, m[1]) : base;
}

module.exports = { start, plain, keyBytes, mailDropDir, issueCredential, makeNoticeGate, noticeAccepted, NOTICE, NOTICE_FREE, NOTICE_REFUSED, NOTICE_HOLD_MS, noticeHeld };
