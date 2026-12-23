// SPDX-License-Identifier: Apache-2.0
// The status facts as the control server gathers them, the send outcomes, the module's ledger and `runcom list`:
// a real control server and module host with stand-in panes, and the real `runcom` command. No window.
'use strict';
require('../../scripts/temp-clean');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const control = require('../../control');
const { DRIVER_PROMPT } = require('../../bin/init');
const { makeHost } = require('../host');

process.env.RUNCOM_STATUS_GRACE_MS = '0';
process.env.RUNCOM_STATUS_TICK_MS = '40';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-status-test-'));
const sockPath = path.join(tmp, `control-${process.pid}.sock`);
const events = [];
const wc = { id: 1, isDestroyed: () => false, send: (_c, module, event, data) => { if (module === 'status') events.push({ event, data }); } };
const panes = new Map();
const creds = {};
const screens = {}; // pane id -> what `read` shows
// onWrite: what the stand-in program does with what is typed into it
function addPane(id, proc, onWrite) {
  const rec = { wc, lastOut: 0, taps: new Set(), createdBy: 1, p: { process: proc, pid: 0, written: '', write(d) { this.written += d; if (onWrite) onWrite(rec, d); } } };
  panes.set(id, rec);
  creds[id] = control.issueCredential(id);
  return rec;
}
const reports = (state) => (rec, d) => { if (d === '\r') rec.proto = { state, text: '', at: Date.now() }; };

addPane(1, 'zsh');
const worker = addPane(2, 'claude', reports('working'));
const shellPane = addPane(3, 'zsh');
const silent = addPane(4, 'claude'); // a known agent that never reports
const stuck = addPane(5, 'claude'); // reports, but does not react to Enter
stuck.proto = { state: 'idle', text: '', at: 1 };
screens[5] = '> please do the thing';
const cooked = addPane(6, 'claude', reports('working'));

let bell = false; // pane 2 rang
const ask = async (_wc, op, a) => {
  if (op === 'state') return [...panes.keys()].map((id) => ({ id, tab: 'grid', tabIndex: 1, pane: id, name: '', status: id !== 2 ? null : bell ? { state: 'needs_input', text: 'bell' } : worker.proto && worker.proto.state === 'done' ? { state: 'done', text: '' } : null }));
  if (op === 'read') return { text: screens[a.id] || '' };
  return op === 'bracketed' ? false : {};
};
let server = null;
const host = makeHost({ userData: () => tmp, windows: () => [{ isDestroyed: () => false, webContents: wc }], control: () => server, panes, names: ['status'] });
server = control.start({ notice: control.noticeAccepted, sockPath, panes, ask, shellName: 'zsh', cwdOf: async () => '/tmp', consent: async () => ({ ok: true }), // the person says yes (a driver briefing asks)
  mailDir: path.join(tmp, 'mail'), peerCheck: async () => true, features: host, cookedWait: 0, ttyMode: async (id) => ({ canon: id === 6 && cooked.canon }) });
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

function call(from, op, args, { cred = creds[from] } = {}) {
  return new Promise((resolve, reject) => {
    const c = net.connect(sockPath);
    let data = '';
    c.on('connect', () => c.write(JSON.stringify({ op, args, cred }) + '\n'));
    c.on('data', (d) => { data += d; });
    c.on('end', () => resolve(JSON.parse(data)));
    c.on('error', reject);
  });
}
const send = (to, text, more = {}) => call(1, 'send', { target: String(to), text, ...more });
const facts = (id) => server.person.facts().find((f) => f.id === id);
const row = async (id) => (await call(1, 'list', {})).panes.find((p) => p.id === id);
const BRIEF = 'Task: fix the bug.\nWhen you finish, run: runcom msg {driver} --from {pane} --token {token} "<result>"';
// the real CLI, run as pane 1
const cli = (...args) => new Promise((resolve) => {
  execFile(process.execPath, [path.join(__dirname, '../../bin/gridterm.js'), ...args],
    { timeout: 30000, env: { ...process.env, GRIDTERM_SOCK: sockPath, GRIDTERM_PANE: '1', GRIDTERM_CALLER_ID: creds[1] } },
    (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
});

test('a task that asks for a report is remembered; another task clears it; a short answer and a self-send do not', async () => {
  assert.equal(facts(2).expect, null);
  await send(2, BRIEF);
  const owed = facts(2).expect;
  assert.equal(owed.from, 1);
  assert.ok(owed.at > 0);
  await send(2, 'y', { answer: true });
  assert.deepEqual(facts(2).expect, owed);
  await send(1, BRIEF, { enter: false });
  assert.equal(facts(1).expect, null);
  await server.person.send(2, 'Here is another long instruction from the person at the window, not from a pane.', { answer: true });
  assert.deepEqual(facts(2).expect, owed);
  await send(2, 'Task: now write the notes for the release, and nothing else at all, please.');
  assert.equal(facts(2).expect, null);
  await send(2, BRIEF);
  assert.ok((await send(2, DRIVER_PROMPT, { asDriver: true })).ok); // another task, with no report asked for
  assert.equal(facts(2).expect, null);
});

test('a brief that was not typed leaves what was owed before', async () => {
  await send(6, BRIEF);
  const before = facts(6).expect;
  cooked.canon = true;
  const r = await send(6, `Task: ${'x'.repeat(1100)}`);
  cooked.canon = false;
  assert.match(r.results[6], /^cooked:/);
  assert.deepEqual(facts(6).expect, before);
  assert.equal(r.outcomes[6], 'unknown');
});

test('outcomes: delivered, only typed, cannot tell; results stay as they were', async () => {
  let r = await send(2, 'do it');
  assert.deepEqual([r.results[2], r.outcomes[2]], ['working', 'delivered']);
  r = await send(2, 'do it', { enter: false });
  assert.deepEqual([r.results[2], r.outcomes[2]], ['typed', 'typed']);
  r = await send(3, 'echo hi');
  assert.deepEqual([r.results[3], r.outcomes[3]], ['typed', 'delivered']);
  r = await send(4, 'please do the thing');
  assert.deepEqual([r.results[4], r.outcomes[4]], ['unreported', 'unknown']);
  screens[4] = '> please do the thing';
  r = await send(4, 'please do the thing');
  assert.deepEqual([r.results[4], r.outcomes[4]], ['unreported', 'typed']);
  r = await send(5, 'please do the thing');
  assert.deepEqual([r.results[5], r.outcomes[5]], ['unconfirmed', 'typed']);
  assert.equal(shellPane.p.written.includes('echo hi'), true);
  assert.equal(silent.proto, undefined);
});

test('at rest without the report is "stopped early" in the ledger and in list, until the report comes', async () => {
  await send(2, BRIEF);
  worker.proto = { state: 'done', text: '', at: Date.now() };
  let p = await row(2);
  assert.deepEqual([p.flag, p.source, p.since], ['stopped-early', 'agent', worker.proto.at]);
  assert.ok(p.age >= 0);
  await sleep(150);
  assert.equal(events.at(-1).data.entries[2].flag, 'stopped-early');
  assert.equal((await host.invoke('status', 'snapshot')).entries[2].flag, 'stopped-early');
  const listed = await cli('list');
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout.split('\n').find((l) => /^\+2 /.test(l)), /stopped early\? \(no report\)/);
  assert.equal(JSON.parse((await cli('list', '--json')).stdout).find((x) => x.id === 2).flag, 'stopped-early');

  bell = true;
  assert.match((await cli('list')).stdout.split('\n').find((l) => /^\+2 /.test(l)), /needs you: bell/);
  bell = false;

  const quiet = events.length;
  await sleep(200);
  assert.equal(events.length, quiet, 'nothing changed, so nothing is sent');

  // a report without a credential (a sandboxed worker) counts too
  await call(2, 'msg', { target: '1', text: 'done', from: 2 }, { cred: '' });
  assert.ok(facts(2).reportAt >= facts(2).expect.at);
  p = await row(2);
  assert.equal(p.flag, '');
  await sleep(150);
  assert.equal(events.at(-1).data.entries[2].flag, '');
});

test('runcom send ends each line with the outcome, and exit codes are as before', async () => {
  let r = await cli('send', '2', 'do it');
  assert.deepEqual([r.code, r.stdout], [0, 'pane 2: sent, and it has started working [delivered]\n'], r.stderr);
  r = await cli('send', '2', 'do it', '--no-enter');
  assert.deepEqual([r.code, r.stdout], [0, 'pane 2: typed, not submitted [only typed, not submitted]\n'], r.stderr);
  screens[4] = '';
  r = await cli('send', '4', 'please do the thing');
  assert.equal(r.code, 5);
  assert.match(r.stdout, /^pane 4: typed, but the agent has not reported .* \[cannot tell if it was taken\]\n$/);
  cooked.canon = true;
  r = await cli('send', '6', 'x'.repeat(1100));
  cooked.canon = false;
  assert.equal(r.code, 5);
  assert.match(r.stdout, /NOT SENT/);
  assert.doesNotMatch(r.stdout, /\[/);
});

test('the server answers list without modules', async () => {
  const sock = path.join(tmp, 'bare.sock');
  const bare = control.start({ notice: control.noticeAccepted, sockPath: sock, panes, ask, shellName: 'zsh', cwdOf: async () => '/tmp', mailDir: path.join(tmp, 'mail-bare'), peerCheck: async () => true });
  try {
    await sleep(50);
    const res = await new Promise((resolve) => {
      const c = net.connect(sock); let d = '';
      c.on('connect', () => c.write(JSON.stringify({ op: 'list', args: {}, cred: creds[1] }) + '\n'));
      c.on('data', (x) => { d += x; }); c.on('end', () => resolve(JSON.parse(d)));
    });
    assert.ok(res.ok, res.error);
    assert.equal(res.panes[0].flag, undefined);
  } finally { bare.close(); }
});
