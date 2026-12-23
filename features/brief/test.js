// SPDX-License-Identifier: Apache-2.0
'use strict';
require('../../scripts/temp-clean');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { makeHost } = require('../host');
const collect = require('./collect');
const { build } = require('./build');
const brief = require('./main');

const HOUR = 36e5;
const made = [];
const running = [];
const tmp = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'brief-'))); made.push(d); return d; };
after(() => { for (const r of running) r.stop(); for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

// A clock near the real one, so that files written by the test have sensible times.
const clock = () => { let t = Date.now(); const now = () => t; now.add = (ms) => { t += ms; }; return now; };

// The real host, with only this module. opts go to brief.register.
function start(userData, now, opts = {}) {
  const sent = [];
  let mod;
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'brief'));
  fs.writeFileSync(path.join(dir, 'brief', 'main.js'), 'exports.register = (api) => module.exports.go(api);');
  require(path.join(dir, 'brief', 'main.js')).go = (api) => { mod = brief.register(api, { now, electron: null, ...opts }); };
  const panes = new Map();
  const windows = [{ isDestroyed: () => false, webContents: { send: (...a) => sent.push(a) } }];
  const host = makeHost({ userData: () => userData, names: ['brief'], dir, windows: () => windows, panes,
    askRenderer: async (wc, what, a) => ({ name: 'tests', project: 'shop', projectRoot: '/tmp/shop', cwd: '/tmp/shop', id: a.id }) });
  running.push(mod);
  return { host, mod, panes, call: (method, args) => host.invoke('brief', method, args) };
}
const file = (userData) => path.join(userData, 'features', 'brief.json');
const tile = (o) => ({ jid: 'aaaaaa11', id: 3, name: 'tests', project: 'shop', projectRoot: '/tmp/shop', tab: 'Eng', cwd: '/tmp/shop', agent: 'claude', state: 'working', text: '', ...o });
const ask = (app, panes = [], projectRoot = '/tmp/shop') => app.call('brief', { projectRoot, panes });
const names = (rows) => rows.map((r) => r.jid);

test('build() has the contract shape', () => {
  const b = build();
  for (const k of Object.keys(require('./fixture.json'))) assert.ok(k in b, k);
});

test('nothing is written before the first input; hello and offer are not input', async () => {
  const data = tmp();
  const app = start(data, clock());
  await app.call('hello');
  await app.call('pane', tile());
  await app.call('offer');
  app.mod.quit();
  assert.ok(!fs.existsSync(path.join(data, 'features')));
  await app.call('active');
  app.mod.flush();
  assert.equal(fs.statSync(file(data)).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(file(data))).data.events.length, 1);
});

test('after an absence: one offer, and input does not move the frozen since', async () => {
  const now = clock();
  const data = tmp();
  const app = start(data, now);
  await app.call('active');
  const left = now();
  now.add(59 * 60000);
  assert.deepEqual(await app.call('offer'), { offer: null });
  now.add(2 * 60000);
  assert.deepEqual(await app.call('active'), { offer: { since: left } });
  assert.deepEqual(await app.call('offer'), { offer: null });
  assert.deepEqual(await app.call('hello'), { offer: null });
  now.add(60000);
  await app.call('active');
  const b = await ask(app);
  assert.equal(b.since, left);
  assert.equal(b.sinceWhy, 'away');
});

test('at app open: offered once, also after another restart; the closed time is said', async () => {
  const now = clock();
  const data = tmp();
  const one = start(data, now);
  await one.call('active');
  const left = now();
  one.mod.quit();
  now.add(5 * HOUR);
  const two = start(data, now);
  assert.deepEqual(await two.call('hello'), { offer: { since: left } });
  assert.deepEqual(await two.call('hello'), { offer: null }); // a second window
  two.mod.quit();
  const three = start(data, now);
  assert.deepEqual(await three.call('hello'), { offer: null });
  const b = await ask(three);
  assert.equal(b.since, left);
  assert.match(b.unknown.map((u) => u.text).join(), /closed or not recording from/);
});

test('with no absence: the start of the log, at most 24 hours', async () => {
  const now = clock();
  const app = start(tmp(), now);
  const began = now();
  await app.call('active');
  now.add(10 * 60000);
  let b = await ask(app);
  assert.equal(b.sinceWhy, 'none');
  assert.equal(b.since, began);
  for (let i = 0; i < 60; i++) { now.add(30 * 60000); await app.call('active'); }
  b = await ask(app);
  assert.equal(b.since, now() - 24 * HOUR);
});

test('done stays done once seen, after a restart too; working to idle is not a stop', async () => {
  const now = clock();
  const data = tmp();
  const app = start(data, now);
  await app.call('active');
  now.add(1000);
  await app.call('pane', tile());
  await app.call('pane', tile({ jid: 'bbbbbb22', id: 4 }));
  now.add(1000);
  app.host.artifacts.add({ pane: 3, verified: true, agent: 'claude', project: 'shop', projectRoot: '/tmp/shop', text: 'All 40 tests pass', source: 'report' });
  await app.call('pane', tile({ state: 'done' }));
  await app.call('pane', tile({ state: null }));
  await app.call('pane', tile({ jid: 'bbbbbb22', id: 4, state: null })); // the agent is still there: idle
  let b = await ask(app);
  assert.deepEqual(names(b.done), ['aaaaaa11']);
  assert.equal(b.done[0].claim, 'All 40 tests pass');
  assert.equal(b.done[0].note, '');
  assert.equal(b.done[0].open, true);
  assert.equal(b.done[0].pane, 3);
  assert.deepEqual(b.failed, []);
  app.mod.quit();
  const again = start(data, now);
  await again.call('pane', tile({ id: 7, state: null, agent: '' }));
  b = await ask(again);
  assert.deepEqual(names(b.done), ['aaaaaa11']);
  assert.equal(b.done[0].pane, 7); // its number now
  assert.deepEqual(b.failed, []);
});

test('an older report is not the claim of a new turn', async () => {
  const now = clock();
  const app = start(tmp(), now);
  await app.call('active');
  await app.call('pane', tile());
  app.host.artifacts.add({ pane: 3, verified: true, text: 'first job done', source: 'report' });
  await app.call('pane', tile({ state: 'done' }));
  now.add(1000);
  await app.call('pane', tile({ state: null }));
  await app.call('pane', tile());
  await app.call('pane', tile({ state: 'done' }));
  const b = await ask(app);
  assert.equal(b.done[0].claim, '');
  assert.equal(b.done[0].note, 'Finished a turn and sent no report');
});

test('failed: an error, an agent that left, a closed tile; other projects are counted; a closed tile is not open', async () => {
  const now = clock();
  const app = start(tmp(), now);
  await app.call('active');
  const t = (jid, id, o) => app.call('pane', tile({ jid, id, ...o }));
  await t('eeeeee11', 1);
  await t('eeeeee11', 1, { state: 'error', text: 'build failed' });
  await t('eeeeee11', 1, { state: null }); // seen
  await t('eeeeee22', 2);
  await t('eeeeee22', 2, { state: null, agent: '' });
  await t('eeeeee33', 3, { state: 'needs' });
  await t('eeeeee33', 3, { state: 'closed' });
  await t('ffffff11', 4, { project: 'site', projectRoot: '/tmp/site' });
  await t('ffffff11', 4, { project: 'site', projectRoot: '/tmp/site', state: 'done' });
  const b = await ask(app);
  const notes = Object.fromEntries(b.failed.map((r) => [r.jid, r.note]));
  assert.equal(notes.eeeeee11, 'Reported an error: build failed');
  assert.equal(notes.eeeeee22, 'The agent exited while it was working');
  assert.equal(notes.eeeeee33, 'The tile was closed while it was waiting on you');
  assert.equal(b.failed.find((r) => r.jid === 'eeeeee33').open, false);
  assert.deepEqual(b.elsewhere, [{ project: 'site', projectRoot: '/tmp/site', count: 1 }]);
  // another window's brief: the tile is still open, though that window does not list it
  assert.equal((await ask(app, [])).failed.find((r) => r.jid === 'eeeeee11').open, true);
});

const journalDoc = (at, closed, panes) => JSON.stringify({ v: 1, savedAt: at, closed, panes });
const entry = (kind, o) => ({ id: 3, name: 'deploy', project: 'shop', tab: 'Ops', cwd: '/tmp/shop', agent: 'claude', state: { kind, text: '' }, ...o });

test('a crashed run: the tile left working is listed once, through restored idle tiles and another restart', async () => {
  const now = clock();
  const data = tmp();
  const one = start(data, now);
  await one.call('active');
  await one.call('pane', tile({ jid: 'cccccc11' }));
  one.mod.flush();
  fs.writeFileSync(path.join(data, 'journal.json'), journalDoc(now(), null, { cccccc11: entry('working'), dddddd11: entry('done'), dddddd22: entry('running', { agent: '' }) }));
  now.add(2 * HOUR);
  const two = start(data, now);
  await two.call('hello');
  await two.call('pane', tile({ jid: 'cccccc11', state: null, agent: '' }));
  let b = await ask(two);
  assert.deepEqual(names(b.failed), ['cccccc11']);
  assert.equal(b.failed[0].note, 'Runcom closed unexpectedly while it was working');
  two.mod.quit();
  b = await ask(start(data, now));
  assert.equal(b.failed.length, 1);
});

test('a tile known only from the journal of a quit run is listed under its project', async () => {
  const now = clock();
  const data = tmp();
  fs.writeFileSync(path.join(data, 'journal.json'), journalDoc(now() - 60000, 'quit', { cccccc11: entry('blocked') }));
  const app = start(data, now);
  const b = await ask(app);
  assert.equal(b.failed[0].note, 'Runcom was quit while it was waiting on you');
  assert.equal(b.failed[0].open, false);
  assert.ok(!fs.existsSync(file(data)));
});

test('a secret in a report or an error never reaches disk, and neither does raw report text', async () => {
  const now = clock();
  const data = tmp();
  const app = start(data, now);
  const key = 'sk-abcdefghijklmnopqrstuvwx';
  await app.call('active');
  app.panes.set(3, { wc: {}, p: { process: 'claude' }, cmd: 'claude' });
  app.host.report({ from: 3, to: 1, text: `done, the key is ${key} and password=hunter2secret`, verified: true }); // before the tile is known
  await new Promise((r) => setImmediate(r));
  await app.call('pane', tile({ state: 'error', text: `token: ${key}`, name: key }));
  app.mod.quit();
  let all = '';
  for (const n of fs.readdirSync(data, { recursive: true })) { const f = path.join(data, n); if (fs.statSync(f).isFile()) all += fs.readFileSync(f, 'utf8'); }
  assert.ok(!all.includes(key) && !all.includes('hunter2secret'), all);
  assert.match((await ask(app)).failed[0].claim, /done, the key is \[hidden\]/);
});

test('agents that report nothing are under Cannot tell', async () => {
  const app = start(tmp(), clock());
  const b = await ask(app, [{ id: 9, jid: 'abcdef99', name: 'quiet', agent: 'codex', state: null, projectRoot: '/tmp/shop' }]);
  assert.match(b.unknown.map((u) => u.text).join(), /“quiet” \(codex\) has no state in this record/);
});

test('wake and quit come from Electron when it is there', () => {
  const on = {};
  const emitted = [];
  const fake = { app: { isPackaged: true, on: (e, f) => { on[e] = f; } }, powerMonitor: { on: (e, f) => { on[e] = f; } } };
  const mod = brief.register({ userData: tmp, store: () => ({ get: () => null, set: () => {} }), handle: () => {}, emit: (e) => emitted.push(e), artifacts: { onAdd: () => {} } }, { electron: fake });
  running.push(mod);
  on.resume();
  on['unlock-screen']();
  assert.deepEqual(emitted, ['wake', 'wake']);
  assert.equal(typeof on['will-quit'], 'function');
});

test('a weekend: the absence found on Saturday is still there on Monday', async () => {
  const now = clock();
  const app = start(tmp(), now);
  await app.call('active');
  const left = now();
  now.add(2 * HOUR);
  await app.call('offer'); // a wake with nobody there
  now.add(40 * HOUR);
  await app.call('active');
  const b = await ask(app);
  assert.equal(b.sinceWhy, 'away');
  assert.equal(b.since, left);
});

test('a crash just after an input is still listed', async () => {
  const now = clock();
  const data = tmp();
  fs.mkdirSync(path.join(data, 'features'));
  const saved = now();
  fs.writeFileSync(file(data), JSON.stringify({ v: 1, data: { lastInput: saved + 4000, heartbeat: saved - 4000, started: saved - HOUR, events: [], gaps: [] } }));
  fs.writeFileSync(path.join(data, 'journal.json'), journalDoc(saved, null, { cccccc11: entry('working') }));
  now.add(2 * HOUR);
  const app = start(data, now);
  assert.equal((await ask(app)).failed.length, 1);
});

test('a night of brief wake-ups is one gap', async () => {
  const now = clock();
  const app = start(tmp(), now);
  await app.call('active');
  for (let i = 0; i < 3; i++) { now.add(2 * HOUR); app.mod.beat(); now.add(30000); app.mod.beat(); }
  assert.equal(app.mod.data.gaps.length, 1);
});

// ----- git -----
const git = (cwd, args, at) => execFileSync('git', args, { cwd, stdio: 'pipe', timeout: 20000, env: { ...process.env, ...(at ? { GIT_AUTHOR_DATE: new Date(at).toISOString(), GIT_COMMITTER_DATE: new Date(at).toISOString() } : {}) } });
const write = (root, name, at) => { const f = path.join(root, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `${name} ${Math.random()}\n`); if (at) fs.utimesSync(f, new Date(at), new Date(at)); };
function repo(at) {
  const root = tmp();
  git(root, ['init', '-q', '-b', 'main']);
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.invalid'], ['commit.gpgsign', 'false']]) git(root, ['config', k, v]);
  for (const n of ['old.js', 'gone.js', 'still.js']) write(root, n, at);
  git(root, ['add', '.']);
  git(root, ['commit', '-qm', 'before'], at);
  return root;
}

test('changed files: commits since, uncommitted by mtime, deletions, a worktree; old things left out', async () => {
  const now = Date.now();
  const since = now - 5 * HOUR;
  const root = repo(now - 48 * HOUR);
  write(root, 'src/new file.js');
  git(root, ['add', '.']);
  git(root, ['commit', '-qm', 'Add checkout, token=abc123secret'], now - 3 * HOUR);
  git(root, ['commit', '-qm', 'out of order', '--allow-empty'], now - 30 * HOUR); // an older date on top must not hide the one below
  write(root, 'notes.md');
  write(root, 'untouched.txt', now - 20 * HOUR);
  fs.rmSync(path.join(root, 'gone.js'));
  const tree = path.join(tmp(), 'wt');
  git(root, ['worktree', 'add', '-q', '-b', 'side', tree]);
  write(tree, 'side.js');
  const r = await collect.collectFiles({ folders: [root, path.join(root, 'src'), tree, '/no/such/folder'], projectRoot: root, since, git: await collect.findGit() });
  assert.deepEqual(r.problems, []);
  assert.equal(r.repos.length, 2);
  const [main, side] = r.repos;
  assert.equal(main.root, root);
  assert.equal(main.branch, 'main');
  assert.deepEqual(main.commits.map((c) => c.subject), ['Add checkout, token=[hidden]']);
  const got = Object.fromEntries(main.files.map((f) => [f.path, f.change]));
  assert.deepEqual(got, { 'src/new file.js': 'committed', 'notes.md': 'not committed', 'gone.js': 'deleted' });
  assert.equal(main.files.find((f) => f.path === 'gone.js').at, 0);
  assert.equal(main.total, 3);
  assert.equal(side.branch, 'side');
  assert.deepEqual(side.files.map((f) => f.path), ['side.js']);
});

test('a long history is not called cut; more recent commits than are read is', async () => {
  const now = Date.now();
  const root = repo(now - 48 * HOUR);
  const commit = (at) => git(root, ['commit', '-qm', 'c', '--allow-empty'], at);
  for (let i = 0; i < 3; i++) commit(now - 40 * HOUR);
  commit(now - HOUR);
  const read = async () => (await collect.collectFiles({ folders: [root], projectRoot: root, since: now - 5 * HOUR, git: await collect.findGit(), maxLog: 3 })).repos[0];
  assert.equal((await read()).cut, false);
  for (let i = 0; i < 4; i++) commit(now - HOUR);
  assert.equal((await read()).cut, true);
});

test('a folder without git, a git that hangs and a missing git are under Cannot tell', async () => {
  const plain = tmp();
  const real = await collect.findGit();
  let r = await collect.collectFiles({ folders: [plain], projectRoot: plain, since: 0, git: real });
  assert.match(r.problems.join(), /not a git folder/);
  const stub = path.join(tmp(), 'git');
  fs.writeFileSync(stub, '#!/bin/sh\nsleep 8\n', { mode: 0o755 }); // the child of the shell keeps the pipe open
  const began = Date.now();
  r = await collect.collectFiles({ folders: [plain], projectRoot: plain, since: 0, git: stub, timeout: 300 });
  assert.ok(Date.now() - began < 3000);
  assert.match(r.problems.join(), /did not answer in time/);
  const app = start(tmp(), clock(), { git: '' });
  const b = await ask(app, [], plain);
  assert.match(b.unknown.map((u) => u.text).join(), /Git is not available/);
});

test("Apple's git stand-in is never run without the command line tools", { skip: process.platform !== 'darwin' }, async () => {
  assert.equal(await collect.findGit({ pathVar: '/usr/bin', select: '/usr/bin/false' }).then((g) => g === '/usr/bin/git'), false);
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'select'), '#!/bin/sh\necho /usr\n', { mode: 0o755 });
  assert.notEqual(await collect.findGit({ pathVar: '/usr/bin', select: path.join(dir, 'select') }), '/usr/bin/git');
});

test('the log is capped at 500 events and 7 days, and says when it was cut', async () => {
  const now = clock();
  const app = start(tmp(), now);
  await app.call('active');
  const began = now();
  for (let i = 0; i < 620; i++) { now.add(10); await app.call('pane', tile({ state: i % 2 ? 'done' : 'working' })); }
  app.mod.flush();
  assert.equal(app.mod.data.events.length, 500);
  assert.ok(app.mod.data.cut > began);
  assert.match((await ask(app)).unknown.map((u) => u.text).join(), /entries before .* were dropped/);
  now.add(8 * 24 * HOUR);
  await app.call('active');
  app.mod.flush();
  assert.equal(app.mod.data.events.length, 0);
});

test('a turn that ends idle is never lost: with a report it is Done and says so, without one it is under Cannot tell', () => {
  const { build } = require('./build');
  const t = { jid: 'aaaaaa11', pane: 1, name: 't', project: 'p', projectRoot: '/p', agent: 'claude' };
  const run = (...states) => build({ now: 1e7, since: 0, sinceWhy: 'away', projectRoot: '/p', events: states.map((s, i) => ({ ...t, at: 10 + i, ...s })) });
  const said = run({ state: 'working' }, { state: 'report', text: 'fixed it' }, { state: null });
  assert.equal(said.done.length, 1);
  assert.equal(said.done[0].claim, 'fixed it');
  assert.match(said.done[0].note, /without saying it finished/);
  const silent = run({ state: 'working' }, { state: null });
  assert.equal(silent.done.length, 0);
  assert.ok(silent.unknown.some((u) => /did not say whether it finished/.test(u.text)));
  assert.equal(run({ state: 'working' }, { state: 'done' }, { state: null }).done.length, 1); // seen, not stopped
});

test('a young record says when it began, even when "since" is that same moment', () => {
  const { build } = require('./build');
  const b = build({ now: 1e7, since: 1e7 - 1000, started: 1e7 - 1000, sinceWhy: 'none' });
  assert.ok(b.unknown.some((u) => /started keeping this record/.test(u.text)));
});
