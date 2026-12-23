// SPDX-License-Identifier: Apache-2.0
// The keeper against real folders, real changing files and real git repositories. No Electron.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { makeKeeper } = require('./keeper');

const b64 = (s) => Buffer.from(s).toString('base64');
const text = (x) => (x ? Buffer.from(x.base64, 'base64').toString() : null);

function setup(t, opts = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'proof-keeper-')));
  const root = path.join(base, 'project');
  const store = path.join(base, 'store');
  fs.mkdirSync(root);
  let clock = Date.now();
  const events = [];
  const make = () => makeKeeper({ dir: store, now: () => clock, pollMs: 0, onChange: (r) => events.push(r), ...opts });
  const k = make();
  t.after(async () => { await k.close(); fs.rmSync(base, { recursive: true, force: true }); });
  const write = (rel, body) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: root, timeout: 10000, stdio: 'pipe' }).toString();
  const commit = () => { git('add', '-A'); git('commit', '-qm', 'x'); };
  const list = async (named) => Object.fromEntries((await k.changes({ root, named })).items.map((i) => [i.rel, i]));
  return { base, root, store, k, make, write, git, commit, list, events, tick: (ms = 1000) => { clock += ms; } };
}

test('watch refuses the root, the home folder, what is above it, links to them and non-folders', async (t) => {
  const s = setup(t);
  fs.symlinkSync(os.homedir(), path.join(s.base, 'h'));
  const bad = ['/', os.homedir(), path.dirname(os.homedir()), path.join(s.base, 'h'), 'relative', path.join(s.base, 'nothing'), s.write('a.png', 'a')];
  const r = await s.k.watch({ roots: [...bad, s.root] });
  assert.deepStrictEqual(r.refused.map((x) => x.root), bad);
  await assert.rejects(s.k.changes({ root: os.homedir() }), /not a watched/);
});

test('each window has its own list; a silent window is forgotten after 30 s', async (t) => {
  const s = setup(t);
  const other = path.join(s.base, 'other');
  fs.mkdirSync(other);
  await s.k.watch({ roots: [s.root], win: '1' });
  await s.k.watch({ roots: [other], win: '2' });
  await s.k.changes({ root: s.root });
  await s.k.changes({ root: other });
  s.tick(20000); await s.k.watch({ roots: [other], win: '2' });
  await s.k.changes({ root: s.root });
  s.tick(20000);
  await assert.rejects(s.k.changes({ root: s.root }), /not a watched/);
  await s.k.changes({ root: other });
  await s.k.watch({ roots: [], win: '2' });
  await assert.rejects(s.k.changes({ root: other }), /not a watched/);
});

test('before is how it was when the task started; new, deleted, named and unchanged', async (t) => {
  const s = setup(t);
  const a = s.write('a.png', 'one');
  s.write('b.html', '<b>');
  s.write('same.svg', '<svg/>');
  s.write('node_modules/x.png', 'no');
  s.write('.hidden/x.png', 'no');
  s.write('.runcom/shot.png', 'r1');
  s.write('notes.txt', 'no');
  await s.k.watch({ roots: [s.root] });
  assert.deepStrictEqual(await s.list(), {});
  s.tick(); s.write('a.png', 'two-'); await s.k.poll();
  assert.deepStrictEqual(s.events, [s.root]);
  assert.strictEqual((await s.list())['a.png'].state, 'changed');
  s.tick(); await s.k.mark({ root: s.root }); // a new piece of work: 'two-' is now the before
  assert.deepStrictEqual(await s.list(), {});
  for (const body of ['v3', 'v04', 'v005', 'v0006', 'v00007', 'v000008', 'v0000009']) { s.tick(); s.write('a.png', body); await s.k.poll(); }
  s.write('new.png', 'n'); s.write('.runcom/shot.png', 'r2-'); fs.rmSync(path.join(s.root, 'b.html'));
  const items = await s.list([path.join(s.root, 'same.svg')]);
  assert.deepStrictEqual(Object.fromEntries(Object.entries(items).map(([k, i]) => [k, i.state])),
    { 'a.png': 'changed', 'new.png': 'new', '.runcom/shot.png': 'changed', 'b.html': 'deleted', 'same.svg': 'unchanged' });
  const p = await s.k.pair({ root: s.root, path: a });
  assert.strictEqual(text(p.before), 'two-'); // kept through more than 5 versions
  assert.strictEqual(text(p.after), 'v0000009');
  assert.ok(p.versions.length <= 5 && p.versions.length >= 4);
  const other = await s.k.pair({ root: s.root, path: a, versionId: p.versions[0].id });
  assert.strictEqual(text(other.before), 'v000008');
  await assert.rejects(s.k.pair({ root: s.root, path: a, versionId: '../index.json' }), /not there/);
  const gone = await s.k.pair({ root: s.root, path: path.join(s.root, 'b.html') });
  assert.strictEqual(text(gone.before), '<b>');
  assert.strictEqual(gone.after, null);
});

test('paths outside the project and links are refused or never followed', async (t) => {
  const s = setup(t);
  const secret = path.join(s.base, 'secret.png');
  fs.writeFileSync(secret, 'SECRET');
  fs.mkdirSync(path.join(s.base, 'out'));
  fs.writeFileSync(path.join(s.base, 'out', 'o.png'), 'OUT');
  fs.symlinkSync(secret, path.join(s.root, 'link.png'));
  fs.symlinkSync(path.join(s.base, 'out'), path.join(s.root, 'dir'));
  s.write('sub/in.png', 'in');
  execFileSync('mkfifo', [path.join(s.root, 'pipe.png')], { timeout: 5000 });
  await s.k.watch({ roots: [s.root] });
  for (const p of [secret, path.join(s.root, 'link.png'), path.join(s.root, 'dir', 'o.png'), path.join(s.root, '..', 'secret.png')]) {
    await assert.rejects(s.k.pair({ root: s.root, path: p }), /not in the project/);
    await assert.rejects(s.k.changes({ root: s.root, named: [p] }), /not in the project/);
  }
  // a folder swapped for a link after it was copied
  fs.rmSync(path.join(s.root, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(s.base, 'out2'));
  fs.writeFileSync(path.join(s.base, 'out2', 'in.png'), 'STOLEN');
  fs.symlinkSync(path.join(s.base, 'out2'), path.join(s.root, 'sub'));
  s.tick();
  assert.strictEqual((await s.list())['sub/in.png'].state, 'deleted');
  for (const n of fs.readdirSync(path.join(s.store, 'blobs'))) assert.strictEqual(fs.readFileSync(path.join(s.store, 'blobs', n), 'utf8'), 'in');
});

test('the store is private, bounded, cleaned up and clearable', async (t) => {
  const s = setup(t, { limits: { image: 10, files: 3, total: 25 } });
  for (const n of ['a', 'b', 'c', 'd']) s.write(`${n}.png`, `${n}-123456`);
  s.write('big.html', 'x');
  await s.k.watch({ roots: [s.root] });
  const blobs = () => fs.readdirSync(path.join(s.store, 'blobs'));
  assert.strictEqual(fs.statSync(s.store).mode & 0o777, 0o700);
  assert.strictEqual(fs.statSync(path.join(s.store, 'index.json')).mode & 0o777, 0o600);
  assert.strictEqual(fs.statSync(path.join(s.store, 'blobs', blobs()[0])).mode & 0o777, 0o600);
  const r = await s.k.changes({ root: s.root });
  assert.match(r.notes.join(' '), /Only the first 3 files/);
  s.tick(); s.write('a.png', 'way too big for the cap'); await s.k.poll();
  assert.strictEqual((await s.list())['a.png'].state, 'toobig');
  s.tick(); s.write('b.png', 'b-999999'); await s.k.poll();
  assert.ok(blobs().reduce((n, f) => n + fs.statSync(path.join(s.store, 'blobs', f)).size, 0) <= 25);
  fs.rmSync(path.join(s.root, 'b.png')); await s.k.poll();
  const held = () => Object.keys(JSON.parse(fs.readFileSync(path.join(s.store, 'index.json'))).projects[s.root]?.files || {});
  s.tick(8 * 86400000); await s.k.watch({ roots: [s.root] }); await s.k.poll();
  assert.ok(!held().includes('b.png'));
  await s.k.watch({ roots: [] });
  s.tick(15 * 86400000); await s.k.watch({ roots: [] });
  assert.deepStrictEqual(blobs(), []);
  await s.k.watch({ roots: [s.root] });
  assert.ok(blobs().length);
  await s.k.clear();
  assert.deepStrictEqual(blobs(), []);
  await s.k.poll();
  assert.ok(blobs().length);
});

test('copies survive a restart; a file being written is picked up whole', async (t) => {
  const s = setup(t);
  const f = s.write('a.png', 'first');
  await s.k.watch({ roots: [s.root] });
  s.tick(); fs.writeFileSync(f, ''); await s.k.poll(); // truncated, about to be rewritten
  fs.writeFileSync(f, 'second!'); s.tick();
  const k2 = s.make();
  await k2.watch({ roots: [s.root] });
  const p = await k2.pair({ root: s.root, path: f });
  assert.strictEqual(text(p.before), 'first');
  assert.strictEqual(p.after.base64, b64('second!'));
  assert.strictEqual(p.versions.length, 1);
  await k2.close();
});

test('git: HEAD then history give the before, and nothing of the repository\'s is run', async (t) => {
  const s = setup(t);
  s.git('init', '-q');
  s.write('a.png', 'old'); s.write('sub/h.html', '<h>1'); s.write('clean.png', 'clean'); s.commit();
  s.write('a.png', 'head'); s.commit();
  // hostile config: each of these would leave a file behind if it ran
  const ran = path.join(s.base, 'ran');
  const evil = path.join(s.base, 'evil.sh');
  fs.writeFileSync(evil, `#!/bin/sh\ntouch '${ran}'\ncat\n`, { mode: 0o755 });
  for (const k of ['core.fsmonitor', 'filter.x.smudge', 'filter.x.clean', 'filter.x.process', 'diff.x.textconv', 'gpg.program', 'core.pager']) s.git('config', k, evil);
  s.git('config', 'log.showSignature', 'true');
  fs.writeFileSync(path.join(s.root, '.git', 'info', 'attributes'), '* filter=x diff=x\n');
  s.write('a.png', 'worktree'); // already different when first seen
  await s.k.watch({ roots: [s.root] });
  let items = await s.list();
  assert.deepStrictEqual(Object.keys(items), ['a.png']);
  assert.deepStrictEqual([items['a.png'].state, items['a.png'].from], ['changed', 'git']);
  assert.ok(items['a.png'].beforeAt > 0);
  const p = await s.k.pair({ root: s.root, path: path.join(s.root, 'a.png') });
  assert.strictEqual(text(p.before), 'head');
  assert.deepStrictEqual(p.versions.map((v) => v.from), ['git', 'git']);
  assert.ok(p.versions.some((v) => v.id === p.before.id));
  const older = await s.k.pair({ root: s.root, path: path.join(s.root, 'a.png'), versionId: p.versions.find((v) => v.id !== p.before.id).id });
  assert.strictEqual(text(older.before), 'old');
  // a kept copy that differs beats git
  s.tick(); s.write('sub/h.html', '<h>2'); items = await s.list();
  assert.deepStrictEqual([items['sub/h.html'].state, items['sub/h.html'].from], ['changed', 'copy']);
  assert.ok(!fs.existsSync(ran), 'something from the repository ran');
});

test('a big tree is walked in part, without freezing', async (t) => {
  const s = setup(t, { limits: { entries: 500 } });
  for (let i = 0; i < 1500; i++) s.write(`many/f${i}.txt`, '');
  s.write('top.png', 'x');
  await s.k.watch({ roots: [s.root] });
  const r = await s.k.changes({ root: s.root });
  assert.match(r.notes.join(' '), /very large/);
});
