// End-to-end test of the journal: node scripts/test-journal.js
// Starts Runcom HIDDEN (GRIDTERM_HIDDEN=1) with a temporary user-data folder, shim folder and HOME, so nothing of the
// person's is read or written: the "agents" are stand-in programs named claude and codex, and their "conversations" are
// fake session files in the temporary HOME (~/.claude, ~/.codex). It then does what a crash does: kill -9 (twice), restarts,
// and checks the journal file, the restore view in the page (DOM), the typed resume commands and the command line.
// A reboot takes the same path as kill -9: everything in memory is gone and only the files in the user-data folder are left.
// Needs Electron (node_modules/electron, as `npm start` uses) and the lsof/ps that the app itself needs. No windows are shown.
require('./temp-clean');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const electron = require('./hidden-electron');

const APP = path.join(__dirname, '..');
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'gt-journal-'));
const D = { home: `${root}/home`, ud: `${root}/ud`, shim: `${root}/shim`, bin: `${root}/bin`, t: `${root}/t` };
Object.values(D).forEach((d) => fs.mkdirSync(d, { recursive: true }));
const work = (n) => { const d = `${root}/work/${n}`; fs.mkdirSync(d, { recursive: true }); return d; };
const CWD = { ops: work('ops'), api: work('api'), web: work('web'), docs: work('docs') };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail !== undefined ? `   <- ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`); };
async function until(what, fn, ms = 20000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(150); }
  throw new Error(`timed out: ${what}${last instanceof Error ? ` (${last.message})` : ''}`);
}

// ----- the conversations (fake session files) and the stand-in agents -----
const ID = { A: '11111111-aaaa-4aaa-8aaa-111111111111', B: '22222222-bbbb-4bbb-8bbb-222222222222', OLD: '33333333-cccc-4ccc-8ccc-333333333333', X: '44444444-dddd-4ddd-8ddd-444444444444', XOTHER: '55555555-eeee-4eee-8eee-555555555555' };
const claudeDir = (cwd) => `${D.home}/.claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, '-')}`;
const FAKE_SECRET = 'hunter2hunter2-very-secret';
const MARK = 'TERMINAL-OUTPUT-MARKER-9f3a';
const TITLES = { api: 'Fix the login test', web: 'Add pagination to the list', docs: 'Refactor the store' };
function writeStandIns() {
  const src = `#!/usr/bin/env node
// A stand-in agent: reports its state and title the way a real one does (OSC 2 / OSC 7501), tells the driver (pane 1) it is
// alive, records what it is typed, and runs until it is killed. Named claude or codex so Runcom takes it for one.
const fs = require('fs');
const { execFileSync } = require('child_process');
const T = process.env.TJ_DIR;
const pane = process.env.GRIDTERM_PANE;
const titles = ${JSON.stringify({ api: TITLES.api, web: TITLES.web, docs: TITLES.docs })};
const where = process.cwd().split('/').pop();
fs.appendFileSync(T + '/started-' + pane, process.pid + '\\n');
const b64 = (s) => Buffer.from(s).toString('base64');
process.stdout.write('\\x1b]2;' + titles[where] + '\\x07');
process.stdout.write('\\x1b]7501;state=working:msg=' + b64('running the tests in ' + where) + '\\x07');
console.log('${MARK} pane ' + pane);
process.stdin.on('data', (d) => fs.appendFileSync(T + '/recv-' + pane + '.txt', d));
try { execFileSync('runcom', ['msg', '1', 'worker ' + pane + ' (' + where + '): first results are in, still going. api_key=${FAKE_SECRET}']); } catch (e) { fs.appendFileSync(T + '/err-' + pane + '.txt', String(e.stderr || e) + '\\n'); }
setInterval(() => process.stdout.write('\\x1b]7501;state=working:msg=' + b64('running the tests in ' + where) + '\\x07'), 1000);
`;
  for (const n of ['claude', 'codex']) { fs.writeFileSync(`${D.bin}/${n}`, src, { mode: 0o755 }); }
}
function writeConversations() {
  fs.mkdirSync(claudeDir(CWD.api), { recursive: true });
  fs.mkdirSync(claudeDir(CWD.web), { recursive: true });
  fs.writeFileSync(`${claudeDir(CWD.api)}/${ID.OLD}.jsonl`, '{"fake":"an older conversation in the same folder"}\n'); // older than the agent: must not be taken for it
  fs.writeFileSync(`${claudeDir(CWD.web)}/${ID.B}.jsonl`, '{"fake":"the conversation claude --resume names"}\n');
}
function writeNewConversations() { // made after the agents started, as a real agent does at its first message
  fs.writeFileSync(`${claudeDir(CWD.api)}/${ID.A}.jsonl`, '{"fake":"this agent\'s own conversation"}\n');
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const dir = `${D.home}/.codex/sessions/${d.getFullYear()}/${p2(d.getMonth() + 1)}/${p2(d.getDate())}`;
  fs.mkdirSync(dir, { recursive: true });
  const ts = (x) => `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())}T${p2(x.getHours())}-${p2(x.getMinutes())}-${p2(x.getSeconds())}`;
  fs.writeFileSync(`${dir}/rollout-${ts(d)}-${ID.X}.jsonl`, `${JSON.stringify({ type: 'session_meta', payload: { cwd: CWD.docs } })}\n{"fake":"turn"}\n`);
  fs.writeFileSync(`${dir}/rollout-${ts(new Date(d.getTime() + 1000))}-${ID.XOTHER}.jsonl`, `${JSON.stringify({ type: 'session_meta', payload: { cwd: `${root}/somewhere/else` } })}\n`); // another folder's: never ours
}

// ----- the app -----
function writeSession() { // four panes in one tab, as a person's session would have them (the first run of the app restores this)
  const pane = (name, cwd, jid) => ({ jid, cwd, accent: 0, name, cmd: '' });
  fs.writeFileSync(`${D.ud}/session.json`, JSON.stringify({ v: 2, windows: [{ v: 2, active: 0, tabs: [{ name: 'work', auto: false, cols: 2, focused: 0, panes: [pane('ops', CWD.ops, 'jopsaaaa11'), pane('api', CWD.api, 'japibbbb22'), pane('web', CWD.web, 'jwebcccc33'), pane('docs', CWD.docs, 'jdocsdddd4')] }] }] }), { mode: 0o600 });
}
let runNo = 0;
function launch(extra = {}) {
  const port = 9300 + Math.floor(Math.random() * 600);
  const log = `${root}/run${++runNo}.log`;
  const proc = spawn(electron, [APP, `--remote-debugging-port=${port}`], {
    env: { HOME: D.home, USER: process.env.USER || 'x', SHELL: '/bin/zsh', LANG: 'en_US.UTF-8', TMPDIR: os.tmpdir(), PATH: `${D.bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      GRIDTERM_HIDDEN: '1', GRIDTERM_USER_DATA: D.ud, GRIDTERM_SHIM_DIR: D.shim, GRIDTERM_AUTO_CONFIRM: 'yes', GRIDTERM_JOURNAL_MS: '400', TJ_DIR: D.t, ...extra },
    stdio: ['ignore', fs.openSync(log, 'w'), fs.openSync(log, 'a')],
  });
  return { proc, port, log };
}
async function page(app, expr) {
  const list = await (await fetch(`http://127.0.0.1:${app.port}/json/list`)).json();
  const t = list.find((p) => p.type === 'page' && p.url.includes('index.html'));
  if (!t) throw new Error('no page yet');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
  const m = await new Promise((r) => ws.addEventListener('message', (e) => { const d = JSON.parse(e.data); if (d.id === 1) r(d); }));
  ws.close();
  if (m.result.exceptionDetails) throw new Error(`page: ${m.result.exceptionDetails.exception ? m.result.exceptionDetails.exception.description : m.result.exceptionDetails.text}`);
  return m.result.result.value;
}
const paneId = (app, name) => page(app, `(allPanes().find((p) => p.name === ${JSON.stringify(name)}) || {}).id || 0`);
const type = (app, id, text) => page(app, `window.term.write(${id}, ${JSON.stringify(text)})`);
const paneText = async (app, id) => (await page(app, `paneText(byId.get(${id}), 60)`)).replace(/\n/g, ''); // a long line the shell redraws shows as two rows: join them
const readJournal = () => { try { return JSON.parse(fs.readFileSync(`${D.ud}/journal.json`, 'utf8')); } catch { return null; } };
const sh = (app, id, line, file) => type(app, id, `${line} > ${D.t}/${file} 2>&1\r`); // a command in a pane's shell, its output to a file
async function ready(app, n = 4) { await until('the window and its panes', async () => (await page(app, 'allPanes().filter((p) => p.id && p.alive).length')) >= n, 30000); await sleep(800); }
async function hardKill(app) { process.kill(app.proc.pid, 'SIGKILL'); await until('the app to be gone', () => { try { process.kill(app.proc.pid, 0); return false; } catch { return true; } }, 8000); await sleep(600); }
function strayStandIns() { // stand-ins whose shell died with the app: end them by their pids (only ours: they were listed in our own files)
  for (const f of fs.readdirSync(D.t).filter((n) => n.startsWith('started-'))) for (const pid of fs.readFileSync(`${D.t}/${f}`, 'utf8').split('\n').filter(Boolean)) { try { process.kill(Number(pid), 'SIGTERM'); } catch {} }
}

(async () => {
  writeStandIns(); writeConversations(); writeSession();
  const apps = [];
  try {
    // ===== run 1: three agents mid-task =====
    console.log('--- run 1: four panes, three "agents" at work, then kill -9');
    let app = launch(); apps.push(app);
    await ready(app);
    const ids = {};
    for (const n of ['ops', 'api', 'web', 'docs']) ids[n] = await paneId(app, n);
    check('the session restored four panes with ids 1-4', Object.values(ids).sort().join() === '1,2,3,4', ids);
    await sleep(4000); // the fake older conversations must be clearly older than the agents (a file made within 2 s before an agent starts counts as its own)
    await type(app, ids.api, 'claude\r'); // matched by its own new session file
    await type(app, ids.web, `claude --resume ${ID.B} --dangerously-skip-permissions\r`); // its id is on the command line
    await type(app, ids.docs, 'codex\r');
    await until('the three agents to start', () => ['api', 'web', 'docs'].every((n) => fs.existsSync(`${D.t}/started-${ids[n]}`)));
    await sleep(500);
    writeNewConversations();
    // the driver (pane "ops") gives each worker a task, with a reply token and something that looks like a secret
    for (const n of ['api', 'web', 'docs']) {
      await type(app, ids.ops, `printf '%s' "work on ${n}: make it pass. api_key=${FAKE_SECRET}. Report with: runcom msg {driver} --from {pane} --token {token} done" | runcom send ${ids[n]} > ${D.t}/send-${n}.txt 2>&1\r`);
      await until(`the task for ${n}`, () => fs.existsSync(`${D.t}/recv-${ids[n]}.txt`) && /--token [0-9a-f]{32}/.test(fs.readFileSync(`${D.t}/recv-${ids[n]}.txt`, 'utf8')), 15000);
    }
    const token = /--token ([0-9a-f]{32})/.exec(fs.readFileSync(`${D.t}/recv-${ids.web}.txt`, 'utf8'))[1];
    let j;
    await until('the journal to know all three conversations', () => {
      j = readJournal();
      const e = (n) => j && j.panes.japibbbb22 && j.panes;
      return j && ['japibbbb22', 'jwebcccc33', 'jdocsdddd4'].every((k) => j.panes[k] && j.panes[k].agentRunning && j.panes[k].conversation && j.panes[k].conversation.id && j.panes[k].conversation.how !== 'guess') && j.panes.jopsaaaa11.unread.length >= 3 && j.panes.japibbbb22.lastAsked;
    }, 25000);
    const P = j.panes;
    check('journal.json is mode 0600', (fs.statSync(`${D.ud}/journal.json`).mode & 0o777) === 0o600);
    check('every pane has an entry with project, tab, folder, name and pane id', Object.values(P).every((e) => e.project && e.tab === 'work' && e.cwd && e.name && e.id), Object.keys(P));
    check('claude found by its new session file: id, "matched", typed command', P.japibbbb22.agent === 'claude' && P.japibbbb22.conversation.id === ID.A && P.japibbbb22.conversation.how === 'matched' && P.japibbbb22.conversation.resume === `claude --resume ${ID.A}`, P.japibbbb22.conversation);
    check('an older conversation in the same folder was not taken for it', P.japibbbb22.conversation.id !== ID.OLD);
    check('claude with --resume <id> on its command line: id from the command line', P.jwebcccc33.conversation.id === ID.B && P.jwebcccc33.conversation.how === 'cmdline', P.jwebcccc33.conversation);
    check('codex found by its rollout file in its folder (another folder\'s newer rollout ignored)', P.jdocsdddd4.agent === 'codex' && P.jdocsdddd4.conversation.id === ID.X && P.jdocsdddd4.conversation.how === 'matched' && P.jdocsdddd4.conversation.resume === `codex resume ${ID.X}`, P.jdocsdddd4.conversation);
    check('the conversation title is the one the agent set on the terminal', P.japibbbb22.conversation.title === TITLES.api && P.jwebcccc33.conversation.title === TITLES.web, [P.japibbbb22.conversation.title, P.jwebcccc33.conversation.title]);
    check('state, what it reported, and for how long', P.japibbbb22.state.kind === 'working' && /running the tests/.test(P.japibbbb22.state.text) && P.japibbbb22.state.since > 0, P.japibbbb22.state);
    check('last instruction and who gave it', /make it pass/.test(P.japibbbb22.lastAsked.text) && P.japibbbb22.lastAsked.from === ids.ops, P.japibbbb22.lastAsked);
    check('driver and driven are recorded both ways', P.japibbbb22.driver === ids.ops && P.jopsaaaa11.driving.length === 3, [P.japibbbb22.driver, P.jopsaaaa11.driving]);
    check('the last report the driver received: text, sender, verified', P.jopsaaaa11.reportReceived && P.jopsaaaa11.reportReceived.verified === true && /first results/.test(P.jopsaaaa11.reportReceived.text), P.jopsaaaa11.reportReceived);
    check('unread messages are kept (three, from the three workers)', P.jopsaaaa11.unread.length === 3 && P.jopsaaaa11.unread.every((m) => m.verified), P.jopsaaaa11.unread.length);
    const raw = fs.readFileSync(`${D.ud}/journal.json`, 'utf8');
    check('terminal output is never stored', !raw.includes(MARK));
    check('anything that looks like a secret is masked (instructions, reports, messages)', !raw.includes(FAKE_SECRET) && /hidden/.test(raw));
    check('reply tokens are stored only as hashes', !raw.includes(token) && j.tokens.length >= 1 && j.tokens.every((t) => /^[0-9a-f]{64}$/.test(t.h)), j.tokens.length);
    check('--dangerously-skip-permissions (a flag) is not in the typed resume command', !P.jwebcccc33.conversation.resume.includes('--'.concat('dangerously')) );
    check('no question went unanswered in run 1', !/HIDDEN-ASK/.test(fs.readFileSync(app.log, 'utf8')));
    await hardKill(app); strayStandIns();
    check('the app was killed with kill -9 and the record is not marked as quit', readJournal().closed === null);

    // ===== run 2: the restart =====
    console.log('--- run 2: restart; the restore view, then kill -9 again before anything is resumed');
    fs.rmSync(`${D.t}`, { recursive: true, force: true }); fs.mkdirSync(D.t);
    app = launch(); apps.push(app);
    await ready(app);
    const ids2 = {};
    for (const n of ['ops', 'api', 'web', 'docs']) ids2[n] = await paneId(app, n);
    check('every pane came back with the pane number it had', JSON.stringify(ids2) === JSON.stringify(ids), [ids, ids2]);
    const bar = await until('the restore bar', () => page(app, `(document.getElementById('restore-bar') || {}).textContent || ''`));
    check('the restore bar says three agents had conversations and that Runcom closed unexpectedly', /3 agents had conversations/.test(bar) && /closed unexpectedly/.test(bar) && /Claude Code/.test(bar) && /Codex/.test(bar), bar);
    check('the bar offers "Resume all 3…"', /Resume all 3/.test(await page(app, `(document.querySelector('#restore-bar .rb-resume') || {}).textContent || ''`)));
    const chips = await page(app, `allPanes().map((p) => p.el.querySelector('.was-chip').textContent)`);
    check('each agent pane carries a "resume" chip with the conversation title; the others carry nothing', chips.filter((c) => c.startsWith('↺ resume')).length === 3 && chips.some((c) => c.includes(TITLES.api)) && chips.some((c) => c === ''), chips);
    check('nothing was typed or started by the restore itself', (await Promise.all(Object.values(ids2).map((id) => paneText(app, id)))).every((t) => !/claude|codex/.test(t.replace(/claude|codex/g, (m, o, s) => (/resume|continue/.test(s) ? '' : m)).split('\n').filter((l) => /^\S*[%$#>] ?(claude|codex)/.test(l)).join('\n'))));
    await page(app, `document.querySelector('#restore-bar .rb-resume').click()`);
    const sheet = await page(app, `document.getElementById('resume-sheet') ? [...document.querySelectorAll('#resume-sheet .rs-row')].map((r) => r.textContent) : null`);
    check('the list shows where each agent was before anything is typed', sheet && sheet.length === 3 && sheet.every((t) => /state: working/.test(t) && /asked:/.test(t) && /will (run|type, not run):/.test(t)) && sheet.some((t) => t.includes(TITLES.docs) && t.includes(`codex resume ${ID.X}`)) && sheet.some((t) => /a GUESS|matched|command line/.test(t)), sheet);
    check('the list says how sure each conversation is', sheet.some((t) => /command line the agent was started/.test(t)) && sheet.some((t) => /matched by the session file/.test(t)));
    check('the list shows the last report each agent sent or got', sheet.every((t) => /last report: /.test(t)) && sheet.some((t) => /last report: (heard from|told) #1/.test(t)), sheet.map((t) => t.match(/last report:[^·]*/)));
    const shot = async (name) => { // optional pictures of the restore view (TJ_SHOT=/folder), taken from the hidden window
      if (!process.env.TJ_SHOT) return;
      const list = await (await fetch(`http://127.0.0.1:${app.port}/json/list`)).json();
      const ws = new WebSocket(list.find((p) => p.type === 'page').webSocketDebuggerUrl);
      await new Promise((r) => ws.addEventListener('open', r));
      ws.send(JSON.stringify({ id: 1, method: 'Page.captureScreenshot', params: { format: 'png' } }));
      const m = await new Promise((r) => ws.addEventListener('message', (e) => { const d = JSON.parse(e.data); if (d.id === 1) r(d); }));
      ws.close();
      fs.writeFileSync(`${process.env.TJ_SHOT}/${name}.png`, Buffer.from(m.result.data, 'base64'));
    };
    await shot('restore-sheet');
    await page(app, `document.getElementById('resume-sheet').remove()`);
    await page(app, `commands.overview()`);
    await sleep(600);
    await shot('restore-overview');
    const ov = await page(app, `[...document.querySelectorAll('#overview .ov-was')].map((e) => e.textContent)`);
    check('the Overview shows "was: agent, title, state, asked" on those panes', ov.length === 3 && ov.every((t) => /^↺ was:/.test(t) && /working/.test(t)) && ov.some((t) => t.includes(TITLES.web)), ov);
    await page(app, `commands.overview()`);
    const j2 = await until('the journal after the restart to carry the old conversations', () => { const x = readJournal(); return x && ['japibbbb22', 'jwebcccc33', 'jdocsdddd4'].every((k) => x.panes[k] && x.panes[k].resume && x.panes[k].resume.source === 'carried') && x.panes.jopsaaaa11.unread.length >= 3 && x; }, 15000);
    check('the previous record is carried in the new journal until resumed (a second crash loses nothing)', j2.panes.jwebcccc33.resume.id === ID.B && j2.panes.jdocsdddd4.resume.typed === `codex resume ${ID.X}`);
    check('unread messages were put back in the driver\'s inbox (marked as restored)', j2.panes.jopsaaaa11.unread.length === 3 && j2.panes.jopsaaaa11.unread.every((m) => m.restored), j2.panes.jopsaaaa11.unread.length);
    await hardKill(app);

    // ===== run 3: the second restart: the CLI, the typed commands, the token, a normal quit =====
    console.log('--- run 3: restart again; command line, resume, reply token, normal quit');
    app = launch(); apps.push(app);
    await ready(app);
    check('the restore bar is still there after the second crash', /3 agents had conversations/.test(await until('the bar', () => page(app, `(document.getElementById('restore-bar') || {}).textContent || ''`))));
    const ops = ids.ops;
    await sh(app, ops, 'runcom journal --json', 'journal.json');
    await sh(app, ops, 'runcom journal', 'journal.txt');
    await sh(app, ops, 'runcom journal 3', 'journal3.txt');
    await until('the journal command output', () => fs.existsSync(`${D.t}/journal.txt`) && fs.readFileSync(`${D.t}/journal.txt`, 'utf8').includes('#4') && fs.existsSync(`${D.t}/journal.json`) && fs.existsSync(`${D.t}/journal3.txt`) && fs.readFileSync(`${D.t}/journal3.txt`, 'utf8').length > 20);
    let cj;
    try { cj = JSON.parse(fs.readFileSync(`${D.t}/journal.json`, 'utf8')); } catch (e) { cj = { error: fs.readFileSync(`${D.t}/journal.json`, 'utf8').slice(0, 300) }; }
    check('runcom journal --json: every pane, with where it was', cj.panes && cj.panes.length === 4 && cj.previous && cj.previous.closed === null && cj.panes.filter((e) => e.resume && e.resume.source === 'carried').length === 3, cj.error || cj.previous);
    const txt = fs.readFileSync(`${D.t}/journal.txt`, 'utf8');
    check('runcom journal: says the run before ended unexpectedly and what was running', /ended unexpectedly/.test(txt) && /WAS RUNNING when Runcom closed: Claude Code "Fix the login test"/.test(txt) && txt.includes(`codex resume ${ID.X}`) && /conversation: 22222222.* \(id was on its command line\)/.test(txt), txt.slice(0, 600));
    check('runcom journal <pane>: just that pane', /^journal written/.test(fs.readFileSync(`${D.t}/journal3.txt`, 'utf8')) && !/#2 /.test(fs.readFileSync(`${D.t}/journal3.txt`, 'utf8')));
    // resume from the command line: pane "api"
    await sh(app, ops, `runcom resume ${ids.api}`, 'resume-api.txt');
    await until('runcom resume', () => fs.existsSync(`${D.t}/resume-api.txt`) && fs.readFileSync(`${D.t}/resume-api.txt`, 'utf8').length > 5);
    const rtxt = fs.readFileSync(`${D.t}/resume-api.txt`, 'utf8');
    check('runcom resume types the command and says it did not run it', new RegExp(`pane ${ids.api}: typed, not run.*claude --resume ${ID.A}`).test(rtxt), rtxt);
    await sleep(400);
    const apiText = await paneText(app, ids.api);
    check('the command is at the prompt of that pane, not run', apiText.includes(`claude --resume ${ID.A}`) && !fs.existsSync(`${D.t}/started-${ids.api}`) && (await page(app, `byId.get(${ids.api}).info ? !byId.get(${ids.api}).info.busy : true`)), apiText.slice(-300));
    check('the pane\'s chip is gone once it was resumed; the others still offer it', (await page(app, `allPanes().filter((p) => p.resume).length`)) === 2);
    // the reply token still works for a worker that can't prove which pane it is (sent from outside any pane, with --from)
    const cli = (args) => execFileSync(electron, [`${APP}/bin/gridterm.js`, ...args], { env: { ELECTRON_RUN_AS_NODE: '1', HOME: D.home, GRIDTERM_SOCK: `${D.ud}/control-${app.proc.pid}.sock`, PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
    cli(['msg', String(ops), '--from', String(ids.web), '--token', token, 'late report: all green']);
    cli(['msg', String(ops), '--from', String(ids.web), '--token', 'f'.repeat(32), 'forged report']);
    await sh(app, ops, 'runcom inbox', 'inbox.txt');
    await until('the inbox', () => fs.existsSync(`${D.t}/inbox.txt`) && /forged report/.test(fs.readFileSync(`${D.t}/inbox.txt`, 'utf8')));
    const inbox = fs.readFileSync(`${D.t}/inbox.txt`, 'utf8');
    check('the unread messages from before the crash are in the inbox, marked as kept across a restart', (inbox.match(/kept across a restart/g) || []).length === 3 && (inbox.match(/\(verified\)/g) || []).length === 3, inbox.slice(0, 500));
    check('a reply token from before the crash still works (task token matches); a wrong one does not', /late report: all green/.test(inbox) && /unverified sender, task token matches\) ---[^]*late report/.test(inbox) && /UNVERIFIED[^]*forged report/.test(inbox.slice(inbox.indexOf('late report'))), inbox.slice(-400));
    // Resume all: the sheet is the one explicit confirmation
    await page(app, `document.querySelector('#restore-bar .rb-resume').click()`);
    check('the list now holds the two that are left', (await page(app, `document.querySelectorAll('#resume-sheet .rs-row').length`)) === 2);
    await page(app, `document.getElementById('rs-all').click()`);
    // both conversations are exact (command line, session file): the confirmation runs them
    await until('"Resume all" to run claude --resume <id> and codex resume <id>', () => fs.existsSync(`${D.t}/started-${ids.web}`) && fs.existsSync(`${D.t}/started-${ids.docs}`), 15000);
    const webText = await paneText(app, ids.web); const docsText = await paneText(app, ids.docs);
    check('"Resume all" ran claude --resume <id> and codex resume <id>', webText.includes(`claude --resume ${ID.B}`) && docsText.includes(`codex resume ${ID.X}`), [webText.slice(-200), docsText.slice(-200)]);
    check('the restore bar is gone once everything was resumed', (await page(app, `!document.getElementById('restore-bar')`)));
    // a normal quit marks the record
    process.kill(app.proc.pid, 'SIGTERM');
    await until('the app to quit', () => { try { process.kill(app.proc.pid, 0); return false; } catch { return true; } }, 15000);
    const jq = readJournal();
    check('a normal quit marks the journal "quit" and keeps the record', jq && jq.closed === 'quit' && Object.keys(jq.panes).length === 4, jq && jq.closed);
    strayStandIns();
  } catch (err) {
    failed++;
    console.log(`FAIL ${err.stack || err}`);
  } finally {
    for (const a of apps) { try { process.kill(a.proc.pid, 'SIGKILL'); } catch {} }
    strayStandIns();
    if (failed) console.log(`logs and files kept in ${root}`); else fs.rmSync(root, { recursive: true, force: true });
    console.log(failed ? `\n${failed} FAILED` : '\nall journal checks passed');
    process.exit(failed ? 1 : 0);
  }
})();
