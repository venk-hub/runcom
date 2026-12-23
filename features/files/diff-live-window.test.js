// SPDX-License-Identifier: Apache-2.0
// The "diff" view: reload from disk, and inline mode.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');
const { repo, PRELUDE } = require('./diff-helpers.test');

test('changed on disk keeps the scroll position; inline mode never stalls the window', { timeout: 115000 }, async () => {
  const root = repo();
  const js = `(async () => { ${PRELUDE}
    const root = ${JSON.stringify(root)};
    const out = {};
    const api0 = allPanes()[0].id;
    // changed on disk: the scroll position stays, in a new file and in a changed one
    const scrolls = async (name, ed) => {
      await changes(root, name); await sleep(1500); // the shell reloads once, soon after opening
      ed().focus(); ed().setScrollTop(1500); await sleep(200);
      const before = ed().getScrollTop(), size = ed().getModel().getLineCount();
      window.term.write(api0, "printf 'appended\\n' >> '" + root + "/" + name + "'\\r");
      const grew = !!(await until(() => ed().getModel().getLineCount() > size));
      await sleep(800);
      return { before, after: ed().getScrollTop(), grew, focus: view().contains(document.activeElement) };
    };
    out.newScroll = await scrolls('grows.js', () => monaco.editor.getEditors().find((e) => view().contains(e.getDomNode())));
    out.about = text('.files-diff-about');
    q('.files-changes').click(); await sleep(200);
    out.lingering = q('.files-status').textContent.includes('every line');
    await files.open(root + '/much.js');
    window.term.write(api0, "cd '" + root + "' && seq 1 400 > much.js && git add much.js && git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -qm two much.js && sed 's/^3/x3/' much.js > m && mv m much.js\\r");
    await sleep(2500);
    out.diffScroll = await scrolls('much.js', () => diffs()[0].getModifiedEditor());
    // inline, where removed lines are real DOM
    await changes(root, 'space.js');
    [...document.querySelectorAll('.files-diff-button')][0].click(); await sleep(500);
    out.inline = {};
    for (const n of ['space.js', 'mass.txt', 'rewrite.txt', 'long.js', 'nearly.txt']) {
      await sleep(300); stall = 0; last = Date.now();
      const x = await changes(root, n);
      await sleep(1500);
      out.inline[n] = { ...x, stall, sideBySide: view().querySelector('.monaco-diff-editor').classList.contains('side-by-side') };
    }
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', root, js, delay: 100000, timeout: 112000 });
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  const said = JSON.stringify(v);
  for (const n of ['newScroll', 'diffScroll']) assert.ok(v[n].grew && v[n].focus && v[n].before > 1000 && Math.abs(v[n].after - v[n].before) < 40, `${n}: ${said}`);
  assert.match(v.about, /every line is added/);
  assert.equal(v.lingering, false);
  for (const [n, x] of Object.entries(v.inline)) assert.ok(!x.sideBySide && x.stall < 1500, `inline ${n}: ${said}`);
});
