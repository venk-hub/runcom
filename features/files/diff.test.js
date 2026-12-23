// SPDX-License-Identifier: Apache-2.0
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('the diff view loads and registers', () => {
  const added = [];
  new Function('window', fs.readFileSync(path.join(__dirname, 'views/diff.js'), 'utf8'))({ filesViews: { add: (x) => added.push(x) } });
  assert.equal(added[0].id, 'diff');
  for (const f of ['canShow', 'render', 'dispose']) assert.equal(typeof added[0][f], 'function');
});

const view = (() => {
  const added = [];
  new Function('window', fs.readFileSync(path.join(__dirname, 'views/diff.js'), 'utf8'))({ filesViews: { add: (x) => added.push(x) } });
  return added[0];
})();
const lines = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('\n');

test('Changes is offered only for a changed file with text', () => {
  const file = (o) => ({ text: 'a', kind: 'text', git: { repo: true, changed: true, isNew: false }, ...o });
  assert.equal(view.canShow(file()), true);
  assert.equal(view.canShow(file({ text: '' })), true);
  assert.equal(view.canShow(file({ kind: 'markdown' })), true);
  assert.equal(view.canShow(file({ git: { repo: false, changed: false, isNew: false } })), false);
  assert.equal(view.canShow(file({ text: null, kind: 'binary' })), false);
  assert.equal(view.canShow(file({ kind: 'image' })), false);
  assert.equal(view.canShow(null), false);
});

test('an ordinary difference is shown whole, however far apart the changes are', () => {
  const a = lines(60000, (i) => `line ${i}`);
  const b = a.replace('line 1\n', 'one\n').replace('line 59000\n', 'two\n');
  assert.deepEqual(view.cut(a, b), { original: a, modified: b, from: 0 });
});

test('a very large difference is cut, quickly: a rewrite, a mass deletion, shuffled lines, one huge line', () => {
  const a = lines(50000, (i) => `old ${i}`);
  for (const b of [lines(50000, (i) => `new ${i}`), 'old 0\nold 1', lines(50000, (i) => `old ${(i * 7919) % 50000}`)]) {
    const t = Date.now();
    const c = view.cut(a, b);
    assert.ok(c.from > 0);
    assert.ok(c.original.split('\n').length <= 2003 && c.modified.split('\n').length <= 2003);
    assert.ok(Date.now() - t < 2000);
  }
  const long = view.cut('x\n' + lines(5000, () => 'y'.repeat(1000)), 'x\n' + lines(5000, () => 'z'.repeat(1000)));
  assert.equal(long.from, 2);
  assert.ok(long.original.length < 410000 && long.modified.length < 410000);
});
