// SPDX-License-Identifier: Apache-2.0
// The journal: a running record of where every pane and agent is, so that after a quit, a crash, a force-quit or a reboot
// the person (and a driver agent) can see where things were and pick the conversations up again.
//
// This file holds the parts that need no Electron: telling which agent a pane runs, finding that agent's OWN conversation
// id from its session files (names and timestamps; the one exception is documented at codexCwd), filtering text,
// building the record and writing it atomically (mode 0600) to <userData>/journal.json. control.js gathers the live
// facts; main.js owns the timers and the quit path. Nothing here ever stores terminal output or conversation text.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JID = /^[a-z0-9]{6,16}$/;
const PEER_SLACK = 2000; // ms: a session file counts as "made by this process" if born up to this long before it started (ps shows start times to the second)

// ---------- Which agent is this? ----------
// Agents that report a conversation we can resume have resume: true. The others are only named.
const AGENTS = {
  claude: { label: 'Claude Code', resume: true }, codex: { label: 'Codex', resume: true },
  gemini: { label: 'Gemini CLI', resume: false }, opencode: { label: 'OpenCode', resume: false }, aider: { label: 'Aider', resume: false },
};
const baseOf = (w) => String(w || '').replace(/^-/, '').replace(/^.*\//, '').replace(/\.(c|m)?js$/, '');
// "claude --resume <id>", "node /…/@anthropic-ai/claude-code/cli.js", "codex resume <id>" → { agent, args: [words after it] }
function detectAgent(cmd) {
  const words = String(cmd || '').trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < Math.min(words.length, 3); i++) {
    const w = words[i];
    let name = baseOf(w);
    if (/\/claude-code\//.test(w)) name = 'claude';
    else if (/\/@openai\/codex\//.test(w)) name = 'codex';
    if (AGENTS[name]) return { agent: name, args: words.slice(i + 1) };
    if (!/^(node|env|npx|bunx|pnpm|exec|sudo|nohup|time)$/.test(baseOf(w)) && !w.startsWith('-')) break; // only look past wrappers
  }
  return null;
}
// The conversation named on the command line: { id } (exact), { last: true } (--continue / resume --last), or {}.
function cmdlineConversation(agent, args) {
  if (agent === 'claude') {
    for (let i = 0; i < args.length; i++) {
      const m = /^(?:--resume|-r|--session-id)(?:=(.*))?$/.exec(args[i]);
      if (m) { const v = m[1] !== undefined ? m[1] : args[i + 1]; if (UUID.test(v || '')) return { id: v.toLowerCase() }; }
    }
    return args.some((a) => a === '--continue' || a === '-c') ? { last: true } : {};
  }
  if (agent === 'codex') {
    const i = args.indexOf('resume');
    if (i >= 0) {
      const id = args.slice(i + 1).find((a) => UUID.test(a));
      if (id) return { id: id.toLowerCase() };
      if (args.includes('--last')) return { last: true };
    }
  }
  return {};
}

// ---------- The agent's own conversation: session files, by name and time ----------
const claudeDir = (home, cwd) => path.join(home, '.claude', 'projects', String(cwd).replace(/[^A-Za-z0-9]/g, '-'));
function claudeFiles(home, cwd) {
  const dir = claudeDir(home, cwd);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    const m = /^([0-9a-f-]{36})\.jsonl$/i.exec(n);
    if (!m || !UUID.test(m[1])) continue;
    try { const st = fs.statSync(path.join(dir, n)); out.push({ id: m[1].toLowerCase(), birth: st.birthtimeMs || st.ctimeMs, mtime: st.mtimeMs }); } catch {}
  }
  return out;
}
// Codex keeps one file per conversation: ~/.codex/sessions/YYYY/MM/DD/rollout-YYYY-MM-DDTHH-MM-SS-<id>.jsonl (the time is local).
// The only thing read from inside a file is the `cwd` in its first line (the session header, not the conversation): at most
// the first 16 KB, matched with one regular expression, and nothing else from it is kept. No folder found: the file is
// treated as "maybe", never skipped.
const cwdCache = new Map(); // rollout file -> its folder (a session's folder never changes), so each file is opened once
function codexCwd(file) {
  if (cwdCache.has(file)) return cwdCache.get(file);
  const found = readCodexCwd(file);
  if (found) { if (cwdCache.size > 2000) cwdCache.clear(); cwdCache.set(file, found); }
  return found;
}
function readCodexCwd(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(16384);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const head = buf.toString('utf8', 0, n).split('\n')[0];
    const m = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(head);
    return m ? JSON.parse(m[1]) : '';
  } catch { return ''; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}
function codexFiles(home, cwd, since, now) {
  const root = path.join(home, '.codex', 'sessions');
  const out = [];
  const days = new Set();
  for (const t of [since, now, since + 864e5]) { const d = new Date(t); days.add([d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('/')); }
  for (const day of days) {
    let names = [];
    try { names = fs.readdirSync(path.join(root, day)); } catch { continue; }
    for (const n of names) {
      const m = /^rollout-(\d{4})-(\d\d)-(\d\d)T(\d\d)-(\d\d)-(\d\d)-([0-9a-f-]{36})\.jsonl$/i.exec(n);
      if (!m || !UUID.test(m[7])) continue;
      const file = path.join(root, day, n);
      let st; try { st = fs.statSync(file); } catch { continue; }
      const birth = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
      const there = codexCwd(file);
      if (there && cwd && there !== cwd) continue; // another folder's conversation
      out.push({ id: m[7].toLowerCase(), birth, mtime: st.mtimeMs, known: !!there });
    }
  }
  return out;
}
// Claude Code writes down, for every running process, the conversation it is in: ~/.claude/sessions/<pid>.json
// ({ pid, sessionId, procStart, ... }). That is the agent's own word, so it beats every way of working it out from file
// times: it stays right when the agent was started with a bare "claude --resume" or "--continue", when it switched
// conversation inside the program, and when many agents share one folder. The record must be this very process: same pid
// and, where both are known, the same start time (a pid can be reused after the process has gone).
function claudeLive(home, pid, start) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  let d;
  try { d = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'sessions', `${pid}.json`), 'utf8')); } catch { return null; }
  if (!d || d.pid !== pid || typeof d.sessionId !== 'string' || !UUID.test(d.sessionId)) return null;
  const began = parseLstart(d.procStart);
  if (start && began && Math.abs(began - start) > 5000) return null;
  return { id: d.sessionId.toLowerCase(), how: 'live' };
}
// Decide which conversation a running agent is in.
//   live:    Claude Code's own record for this process (claudeLive above): exact.
//   exact:   its id is on its own command line ("claude --resume <id>", "codex resume <id>") and no newer conversation
//            file was started by this process: reliable.
//   matched: a session file in the pane's folder was created after the process started; if other agents of the same kind
//            run in the same folder, files and processes are paired in order of start: reliable with one agent per
//            folder, a good guess with several.
//   guess:   nothing better: the latest conversation in that folder. Marked as a guess and resumed as "latest in this
//            folder" (claude --continue, codex resume --last), never by an id that may belong to someone else.
// me: { start, cwd, args }, others: [{ start }] (other agents of this kind in the same folder), files: from claudeFiles/codexFiles.
function pickConversation(agent, me, others, files) {
  const cl = cmdlineConversation(agent, me.args || []);
  const mine = (files || []).filter((f) => f.birth >= me.start - PEER_SLACK);
  if (mine.length) {
    const group = [{ start: me.start, me: true }, ...(others || []).map((o) => ({ start: o.start }))].sort((a, b) => a.start - b.start);
    const fresh = mine.slice().sort((a, b) => a.birth - b.birth);
    if (group.length === 1) { const f = fresh.slice().sort((a, b) => b.mtime - a.mtime)[0]; return { id: f.id, how: 'matched' }; }
    if (fresh.length === group.length) return { id: fresh[group.findIndex((g) => g.me)].id, how: 'matched', shared: true };
  }
  if (cl.id) return { id: cl.id, how: 'cmdline' };
  const latest = (files || []).slice().sort((a, b) => b.mtime - a.mtime)[0];
  // Another agent of this kind runs in this folder: "the latest here" may be ITS conversation, so do not offer it.
  if (latest && (others || []).length) return { id: '', how: 'unmatched' };
  if (latest) return { id: latest.id, how: 'guess', last: true };
  return { id: '', how: '' };
}
// Agent panes in one folder whose conversation could not be told apart must not be resumed with "--continue" /
// "resume --last" (each would pick up the latest conversation, which belongs to one of the others). Given the resume
// records of all the panes (live ones and ones carried over a restart), those that would use the "latest here" form while
// another pane of the same agent shares the folder are changed IN PLACE to the plain command (a new conversation).
const LATEST_FORM = /^(claude --continue|codex resume --last)$/;
function guardShared(records) {
  const list = (records || []).filter((r) => r && AGENTS[r.agent] && r.cwd);
  const key = (r) => `${r.agent}\0${r.cwd}`;
  const count = new Map();
  for (const r of list) count.set(key(r), (count.get(key(r)) || 0) + 1);
  let changed = 0;
  for (const r of list) {
    if (count.get(key(r)) < 2 || !LATEST_FORM.test(r.typed || '')) continue;
    r.typed = r.agent; r.how = 'unmatched'; r.id = ''; changed++;
  }
  return changed;
}
// The command that gets typed to pick the conversation up. Flags the agent was started with are NOT carried over: an agent
// resumed with fewer permissions than before is the safe direction (the person can add them before pressing ↵).
function resumeCommand(agent, conv) {
  if (!conv || !AGENTS[agent] || !AGENTS[agent].resume) return '';
  if (conv.how === 'unmatched') return agent === 'claude' || agent === 'codex' ? agent : '';
  const exact = conv.id && UUID.test(conv.id) && conv.how !== 'guess';
  if (agent === 'claude') return exact ? `claude --resume ${conv.id}` : conv.id ? 'claude --continue' : '';
  if (agent === 'codex') return exact ? `codex resume ${conv.id}` : conv.id ? 'codex resume --last' : '';
  return '';
}
// "Sat Dec 19 20:56:29 2026" (ps lstart, local time) → ms, or 0
const parseLstart = (s) => { const t = Date.parse(String(s || '').trim()); return Number.isFinite(t) ? t : 0; };

// ---------- Text filtering ----------
// Free text (a last instruction, a report, an unread message) is kept, but anything that looks like a secret is masked:
// KEY=value / "token: value" pairs, bearer tokens, URLs with a password, well-known key prefixes and long unbroken
// token-like strings. Best effort: a report is prose, so the command-line rule (keep only the program name) does not fit.
function redact(text, max = 2000) {
  let t = String(text == null ? '' : text).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ');
  // ("Authorization: Bearer <token>": the scheme word belongs to the value, or it would be hidden and the token kept)
  t = t.replace(/\b((?:[A-Za-z0-9_.-]*(?:pass(?:word|wd)?|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|credential|cookie|bearer|auth)[A-Za-z0-9_.-]*))\s*[:=]\s*(?:(?:bearer|basic|token)\s+)?("[^"]*"|'[^']*'|\S+)/gi, '$1=[hidden]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 [hidden]')
    .replace(/(:\/\/[^\s/:@]+:)[^\s/@]+@/g, '$1[hidden]@')
    .replace(/\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{12,}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,})/g, '[hidden]')
    .replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}(?=\s|$)/g, (m) => (/[A-Za-z]/.test(m) && /[0-9]/.test(m) ? '[hidden]' : m));
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}
// The names this app goes by, lower case: its command names (package.json "gridterm"."cliNames", which keeps the old
// "runcom" after a rename) and its product name. A pane title that is only one of them says nothing about a conversation.
const OWN_NAMES = (() => { try { const p = require('./package.json'); return [...((p.gridterm || {}).cliNames || []), p.productName].filter(Boolean).map((n) => String(n).toLowerCase()); } catch { return []; } })(); // rename:keep
// A conversation title as the agent sets it on the terminal (OSC 0/2): without spinner glyphs, and only if it says something.
function cleanTitle(t) {
  if (/^\s*[~/]/.test(String(t || ''))) return ''; // a folder shown as a title is not a conversation name
  const s = String(t || '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/^[^\p{L}\p{N}"'(\[]+/u, '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!s || /^(claude( code)?|codex|zsh|bash|fish|sh|node|runcom|terminal|shell|-?(zsh|bash))$/i.test(s) || OWN_NAMES.includes(s.toLowerCase()) || s.startsWith('/') || s.startsWith('~')) return '';
  return redact(s, 120);
}
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

// ---------- The record ----------
const STATES = new Set(['idle', 'working', 'done', 'blocked', 'error', 'running', 'prompt', 'quiet', 'unknown']);
function cleanMsg(m) {
  return { from: Number(m.from) || 0, fromJid: JID.test(m.fromJid || '') ? m.fromJid : '', fromName: String(m.fromName || '').slice(0, 24), text: redact(m.text, 4000), at: Number(m.at) || 0,
    verified: !!m.verified, task: !!m.task, route: m.route === 'file' ? 'file' : 'socket', restored: !!m.restored };
}
function cleanReport(r) {
  if (!r || typeof r !== 'object' || !r.text) return null;
  return { dir: r.dir === 'sent' ? 'sent' : 'received', peer: Number(r.peer) || 0, peerName: String(r.peerName || '').slice(0, 24), text: redact(r.text, 500), at: Number(r.at) || 0, verified: !!r.verified, task: !!r.task };
}
// One pane's entry, from the facts control.js gathered. conv: the resolved conversation (or null).
function paneEntry(x, conv, safeCmd) {
  const agent = x.agent && AGENTS[x.agent] ? x.agent : '';
  const entry = {
    id: x.id, jid: x.jid, name: x.name || '', project: x.project || '', tab: x.tab || '', tabIndex: x.tabIndex || 0, window: x.window || 0,
    cwd: String(x.cwd || '').slice(0, 4096), branch: String(x.branch || '').slice(0, 200),
    program: String(x.program || '').slice(0, 60), cmd: safeCmd(x.cmd || ''),
    agent, agentRunning: !!agent,
    conversation: agent && conv && (conv.id || conv.how === 'unmatched') ? { id: conv.id, how: conv.how, shared: !!conv.shared, title: cleanTitle(x.title), titleFrom: 'the title the agent sets on the terminal', resume: resumeCommand(agent, conv) } : (agent ? { id: '', how: '', title: cleanTitle(x.title), titleFrom: 'the title the agent sets on the terminal', resume: '' } : null),
    lastAsked: x.lastAsked && x.lastAsked.text ? { text: redact(x.lastAsked.text, 200), from: Number(x.lastAsked.from) || 0, at: Number(x.lastAsked.at) || 0 } : null,
    state: { kind: STATES.has(x.state && x.state.kind) ? x.state.kind : 'unknown', text: redact((x.state && x.state.text) || '', 200), since: Number(x.state && x.state.since) || 0 },
    driver: Number(x.driver) || 0, driverJid: JID.test(x.driverJid || '') ? x.driverJid : '', driving: (x.driving || []).map(Number).filter(Boolean).slice(0, 64),
    reportReceived: cleanReport(x.reportReceived), reportSent: cleanReport(x.reportSent),
    unread: (x.unread || []).slice(-20).map(cleanMsg),
  };
  return entry;
}
// What can be picked up from an entry that had an agent running.
function resumeOf(entry, now, source) {
  if (!entry.agentRunning || !entry.conversation) return null;
  return {
    agent: entry.agent, label: AGENTS[entry.agent].label, source,
    id: entry.conversation.id, how: entry.conversation.how, shared: !!entry.conversation.shared, title: entry.conversation.title, typed: entry.conversation.resume,
    cwd: entry.cwd, branch: entry.branch, wasId: entry.id, name: entry.name, project: entry.project, tab: entry.tab,
    lastAsked: entry.lastAsked, state: entry.state, reportReceived: entry.reportReceived, reportSent: entry.reportSent, unread: entry.unread.length,
    seenAt: now,
  };
}
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------- The file ----------
function writeFileAtomic(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600); // only this user may read it: it names folders, commands and instructions
  fs.renameSync(tmp, file);
}
function readDoc(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw && raw.v === 1 && raw.panes && typeof raw.panes === 'object' ? raw : null;
  } catch { return null; }
}
// What survives a restart: the previous record's panes by jid (id, name, resume, unread messages, driver) and its reply
// tokens (as hashes: see control.js).
function previousOf(doc) {
  if (!doc) return null;
  const panes = Object.create(null);
  for (const [jid, e] of Object.entries(doc.panes)) {
    if (!JID.test(jid) || !e || typeof e !== 'object') continue;
    const resume = e.resume && typeof e.resume === 'object' && AGENTS[e.resume.agent] ? e.resume : null;
    panes[jid] = {
      id: Number.isInteger(e.id) && e.id > 0 && e.id < 100000 ? e.id : 0, name: String(e.name || '').slice(0, 24), driver: Number(e.driver) || 0, driverJid: JID.test(e.driverJid || '') ? e.driverJid : '',
      lastAsked: e.lastAsked || null, reportReceived: cleanReport(e.reportReceived), reportSent: cleanReport(e.reportSent),
      unread: Array.isArray(e.unread) ? e.unread.slice(-20).map(cleanMsg) : [],
      resume: resume ? { ...resume, typed: /^(claude --resume |codex resume )[0-9a-f-]{36}$|^(claude --continue|codex resume --last|claude|codex)$/.test(resume.typed || '') ? resume.typed : '', source: 'carried' } : null,
    };
  }
  return { closed: doc.closed === 'quit' ? 'quit' : null, savedAt: Number(doc.savedAt) || 0, panes, tokens: Array.isArray(doc.tokens) ? doc.tokens.slice(0, 256) : [] };
}

module.exports = {
  OWN_NAMES,
  UUID, JID, AGENTS, detectAgent, cmdlineConversation, claudeDir, claudeFiles, claudeLive, codexFiles, codexCwd, pickConversation, resumeCommand, parseLstart,
  guardShared,
  redact, cleanTitle, hashToken, cleanMsg, cleanReport, paneEntry, resumeOf, sameJson, writeFileAtomic, readDoc, previousOf,
};
