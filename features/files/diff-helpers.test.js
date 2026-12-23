// SPDX-License-Identifier: Apache-2.0
// Shared by the two hidden-window tests of the "diff" view.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const lines = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('\n') + '\n';
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'diff-')));
function repo() {
  const root = tmp();
  const put = (name, text) => fs.writeFileSync(path.join(root, name), text);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: root, stdio: 'ignore' });
  const app = lines(200, (i) => `const value${i} = ${i};`);
  put('app.js', app); put('space.js', 'if (x) {\ny();\n}\n'); put('empty.js', 'one\ntwo\n'); put('same.js', 'a\n');
  put('nearly.txt', lines(4200, (i) => `kept ${i}`)); put('rewrite.txt', lines(50000, (i) => `old ${i}`)); put('mass.txt', lines(50000, (i) => `line ${i}`)); put('long.js', `var a="${'x'.repeat(300000)}";\n`);
  put('was-binary.txt', Buffer.from([0, 1, 2, 3]));
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'one');
  put('app.js', app.replace('value3 = 3', 'value3 = "three"').replace('const value150 = 150;\n', ''));
  put('space.js', 'if (x) {\n  y();\n}\n'); put('empty.js', ''); put('fresh.js', 'let a = 1;\nlet b = 2;\n'); put('nothing.js', '');
  put('rewrite.txt', lines(50000, (i) => `new ${i}`)); put('mass.txt', 'line 0\n'); put('long.js', `var a="${'y'.repeat(300000)}";\n`);
  put('was-binary.txt', 'text now\n'); put('nearly.txt', lines(300, (i) => `kept ${i}`));
  put('grows.js', lines(400, (i) => `new line ${i}`)); put('much.js', 'seed\n');
  return root;
}

const PRELUDE = `const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = (s) => document.querySelector(s);
  const until = async (f, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = f(); if (v) return v; await sleep(50); } return null; };
  await sleep(500);
  const seen = { workers: 0, errors: 0, warned: [] };
  const Real = window.Worker;
  window.Worker = class extends Real { constructor(...a) { super(...a); seen.workers++; this.addEventListener('error', () => seen.errors++); } };
  const warn = console.warn;
  console.warn = (...a) => { seen.warned.push(String(a[0])); warn(...a); };
  let stall = 0, last = Date.now();
  setInterval(() => { const n = Date.now(); stall = Math.max(stall, n - last); last = n; }, 50);
  const files = features.use('files');
  const view = () => q('.files-view-diff');
  const text = (s) => { const e = view() && view().querySelector(s); return e && !e.hidden ? e.textContent : ''; };
  const diffs = () => (window.monaco ? monaco.editor.getDiffEditors().filter((d) => view() && view().contains(d.getContainerDomNode())) : []);
  const changes = async (root, name) => {
    await files.open(root + '/' + name);
    const b = q('.files-changes');
    if (b.hidden) return null;
    const t = Date.now();
    // (the file already on screen keeps its view when opened again)
    if (b.getAttribute('aria-pressed') !== 'true') b.click();
    await until(() => view() && (view().querySelector('.files-state:not(:empty)') && !/Comparing/.test(view().textContent) || view().querySelector('.files-diff-add, .files-diff-del') || (diffs()[0] && diffs()[0].getLineChanges())));
    await sleep(600);
    const d = diffs()[0];
    return { ms: Date.now() - t, message: text('.files-state'), cut: text('.files-diff-cut'), changes: d ? d.getLineChanges() && d.getLineChanges().length : undefined,
      added: view().querySelectorAll('.files-diff-add').length, removed: view().querySelectorAll('.files-diff-del').length,
      inserts: view().querySelectorAll('.line-insert').length, deletes: view().querySelectorAll('.line-delete').length };
  };`;

module.exports = { repo, tmp, PRELUDE };
