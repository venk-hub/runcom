// SPDX-License-Identifier: Apache-2.0
// The main-process side of the file viewer: the safety check, what a file is taken to be, git, the file list.
'use strict';
require('../../scripts/temp-clean');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const main = require('./main');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'files-')));
const put = (root, name, data) => { const p = path.join(root, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); return p; };
const open = (p, root) => main.openFile({ path: p, roots: [root] });
const handlers = () => { const m = new Map(); main.register({ handle: (n, f) => m.set(n, f) }); return (n, a) => m.get(n)(a); };

test('only files inside a project folder are read; links are resolved first', async () => {
  const base = tmp();
  const root = path.join(base, 'proj');
  put(root, 'a.txt', 'in');
  const sibling = put(base, 'proj-x/secret', 'no');
  const out = put(base, 'secret', 'no');
  fs.symlinkSync(out, path.join(root, 'link'));
  fs.symlinkSync(base, path.join(root, 'up'));
  fs.symlinkSync(path.join(root, 'a.txt'), path.join(root, 'inner'));
  assert.equal((await open(path.join(root, 'a.txt'), root)).text, 'in');
  assert.equal((await open(path.join(root, 'inner'), root)).text, 'in');
  for (const p of [out, sibling, path.join(root, 'link'), path.join(root, 'up/secret'), `${root}/../secret`]) {
    const r = await open(p, root);
    assert.ok(r.refused, p);
    assert.equal(r.text, undefined);
  }
  assert.match((await open(path.join(root, 'link'), root)).refused, /link to a file outside/);
  assert.ok((await main.openFile({ path: out, roots: [] })).refused);
  assert.ok((await open('a.txt', root)).refused, 'a relative path');
  assert.match((await open(path.join(root, 'none'), root)).refused, /not there/);
  const call = handlers();
  await assert.rejects(call('head', { path: out, roots: [root] }), /not in an open project/);
  await assert.rejects(call('openDefault', { path: path.join(root, 'link'), roots: [root] }), /outside/);
});

test('kinds: text, markdown, images, binary, too large, folders, a pipe (which never hangs)', async () => {
  const root = tmp();
  const kind = async (name, data) => (await open(put(root, name, data), root)).kind;
  assert.equal(await kind('a.js', 'x\ny\n'), 'text');
  assert.equal(await kind('a.md', '# h'), 'markdown');
  assert.equal(await kind('empty', ''), 'text');
  assert.equal(await kind('a.png', Buffer.from([0x89, 0x50, 0, 0])), 'image');
  assert.equal(await kind('a.bin', Buffer.from([1, 0, 2])), 'binary');
  assert.equal(await kind('big.txt', Buffer.alloc((2 << 20) + 1, 97)), 'large');
  assert.equal((await open(root, root)).kind, 'folder');
  execFileSync('mkfifo', [path.join(root, 'pipe')]);
  assert.equal((await open(path.join(root, 'pipe'), root)).kind, 'special');
  const long = await open(put(root, 'long', 'a'.repeat(20000)), root);
  assert.equal(long.longLine, true);
  const sh = await open(put(root, 'run', '#!/bin/sh\necho\n'), root);
  assert.equal(sh.language, 'shell');
  fs.chmodSync(path.join(root, 'run'), 0o755);
  assert.equal((await open(path.join(root, 'run'), root)).runs, true);
});

test('git: changed, unchanged, new, ignored, and no git; nothing the repository configures runs', async () => {
  const root = tmp();
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: root });
  const a = put(root, 'sub/a.txt', 'one\n');
  assert.deepEqual((await open(a, root)).git, { repo: false, changed: false, isNew: false, rev: '' });
  g('init', '-q');
  assert.deepEqual((await open(a, root)).git, { repo: true, changed: true, isNew: true, rev: '' }); // no commit yet
  put(root, '.gitignore', 'skip\n');
  g('add', '-A'); g('commit', '-qm', 'one');
  assert.equal((await open(a, root)).git.changed, false);
  const ran = path.join(root, 'ran');
  g('config', 'core.fsmonitor', `touch ${ran}; false`);
  g('config', 'filter.x.clean', `touch ${ran}; cat`);
  g('config', 'diff.x.textconv', `touch ${ran}; cat`);
  put(root, '.git/info/attributes', '*.txt filter=x diff=x\n');
  put(root, 'sub/a.txt', 'two\n');
  assert.equal((await open(a, root)).git.changed, true);
  const call = handlers();
  assert.deepEqual(await call('head', { path: a, roots: [root] }), { text: 'one\n' });
  assert.equal((await open(put(root, 'skip', 'x'), root)).git.changed, false);
  const n = put(root, 'new.txt', 'x');
  assert.equal((await open(n, root)).git.isNew, true);
  assert.deepEqual(await call('head', { path: n, roots: [root] }), { text: '' });
  await call('list', { root });
  assert.equal(fs.existsSync(ran), false, 'a configured command ran');
});

test('the file list, with and without git', async () => {
  const root = tmp();
  put(root, 'src/a.js', ''); put(root, 'node_modules/x/y.js', ''); put(root, 'b', '');
  assert.deepEqual((await main.listFiles({ root })).files.sort(), ['b', 'src/a.js']);
  execFileSync('git', ['init', '-q'], { cwd: root });
  put(root, '.gitignore', 'node_modules\n');
  assert.deepEqual((await main.listFiles({ root })).files.sort(), ['.gitignore', 'b', 'src/a.js']);
});

test('pictures for Markdown: beside the file and inside the project only, never a remote one', async () => {
  const base = tmp(), root = path.join(base, 'p');
  const md = put(root, 'd/a.md', '');
  put(root, 'd/i.png', 'x'); put(base, 'o.png', 'x');
  const call = handlers();
  const get = async (rel) => (await call('asset', { from: md, rel, roots: [root] })).dataUrl;
  assert.match(await get('i.png'), /^data:image\/png;base64,/);
  for (const rel of ['../../o.png', 'https://x/y.png', '//x/y.png', 'data:image/png;base64,AA', 'none.png', path.join(base, 'o.png')]) assert.equal(await get(rel), null, rel);
});
