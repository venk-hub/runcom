// SPDX-License-Identifier: Apache-2.0
// The "diff" view in a hidden window, against a real temporary git repository.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');
const { repo, tmp, PRELUDE } = require('./diff-helpers.test');

test('each kind of change, very large ones, and nothing left behind', { timeout: 115000 }, async () => {
  const root = repo();
  const js = `(async () => { ${PRELUDE}
    const root = ${JSON.stringify(root)};
    const out = {};
    out.same = await changes(root, 'same.js');
    for (const n of ['app.js', 'space.js', 'empty.js', 'fresh.js', 'nothing.js', 'was-binary.txt', 'rewrite.txt', 'mass.txt', 'long.js']) out[n] = await changes(root, n);
    await changes(root, 'app.js');
    out.sideButton = !!view().querySelector('.files-diff-host') && [...document.querySelectorAll('.files-diff-button')].map((b) => b.textContent + ':' + !b.hidden);
    const v = window.filesViews.get('diff');
    v.find(); await sleep(600);
    out.escFind = v.escape(); out.escAgain = v.escape();
    // an agent edits the file while Changes is open, then puts it back to the committed text
    const api0 = allPanes()[0].id;
    window.term.write(api0, "printf 'added line\\n' >> '" + root + "/app.js'\\r");
    out.reloaded = !!(await until(() => diffs()[0] && (diffs()[0].getLineChanges() || []).length === 3));
    out.reloadedModels = monaco.editor.getModels().length;
    window.term.write(api0, "cd '" + root + "' && git show HEAD:app.js > app.js\\r");
    out.restored = !!(await until(() => !q('.files-mark:not([hidden])')));
    await sleep(500);
    await changes(root, 'space.js');
    const toggle = async () => { q('.files-changes').click(); await sleep(100); q('.files-changes').click(); await sleep(500); };
    await toggle();
    const first = [monaco.editor.getModels().length, monaco.editor.getEditors().length];
    for (let i = 0; i < 4; i++) await toggle();
    out.grew = [monaco.editor.getModels().length - first[0], monaco.editor.getEditors().length - first[1]];
    out.diffEditors = monaco.editor.getDiffEditors().length;
    out.seen = seen;
    files.close(); await sleep(200);
    out.after = [monaco.editor.getModels().length, monaco.editor.getDiffEditors().length, monaco.editor.getEditors().length];
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', root, js, delay: 100000, timeout: 112000 });
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  const said = JSON.stringify(v);
  assert.equal(v.same, null, 'no Changes button on an unchanged file');
  assert.ok(v['app.js'].changes === 2 && v['app.js'].inserts > 0 && v['app.js'].deletes > 0 && !v['app.js'].cut, said);
  assert.equal(v['space.js'].changes, 1, 'indentation alone is a change');
  assert.ok(v['empty.js'].removed === 2 && !v['empty.js'].added, said);
  assert.ok(v['fresh.js'].added === 2 && !v['fresh.js'].removed, said);
  assert.match(v['nothing.js'].message, /new file. It is empty/);
  assert.match(v['was-binary.txt'].message, /committed version cannot be shown|No differences|binary/);
  assert.match(v['rewrite.txt'].cut, /too large/);
  assert.match(v['mass.txt'].cut, /too large/);
  assert.ok(v['rewrite.txt'].inserts + v['rewrite.txt'].deletes > 0 && v['mass.txt'].deletes > 0, said);
  assert.ok(v['long.js'].changes === 1, said);
  for (const n of ['rewrite.txt', 'mass.txt', 'long.js']) assert.ok(v[n].ms < 7000, `${n}: ${v[n].ms} ms`);
  assert.ok(v.reloaded && v.reloadedModels === 2 && v.restored, said);
  assert.ok(v.seen.workers > 0 && !v.seen.errors && !v.seen.warned.some((w) => /web worker/i.test(w)), said);
  assert.ok(v.escFind === true && v.escAgain === false, said);
  assert.deepEqual(v.grew, [0, 0], said);
  assert.equal(v.diffEditors, 1, said);
  assert.equal(v.after[0], 0, said);
  assert.equal(v.after[1], 1, `one diff editor, reused: ${said}`);
});

test('no git: no Changes button', { timeout: 60000 }, async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'a.js'), 'a\n');
  const js = `(async () => { ${PRELUDE}
    await files.open(${JSON.stringify(root)} + '/a.js');
    return JSON.stringify({ changes: !q('.files-changes').hidden, mark: !q('.files-mark').hidden }); })()`;
  const r = await runApp({ profile: 'existing', root, js, delay: 20000, timeout: 40000 });
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  assert.deepEqual(r.value, { changes: false, mark: false });
});
