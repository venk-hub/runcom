// SPDX-License-Identifier: Apache-2.0
// Second half of window.test.js: same hidden instance, same helpers.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');
const { fakes, HELPERS, READY } = require('./window-helpers');

test('a clip leaves nothing on disk, also after it is typed into a pane (S-K10-4)', { timeout: 90000 }, async () => {
  const f = fakes();
  const { existingSession } = require('../../scripts/ux-harness');
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-clips-ud-'));
  fs.writeFileSync(path.join(data, 'session.json'), JSON.stringify(existingSession(os.tmpdir())));
  const js = `(async () => { ${HELPERS}
    await sleep(1500); toggle(); await sleep(300);
    btn('#ft-clips', 'Add text').click(); const t = $('#ft-clips-dialog textarea'); t.value = 'MARKER-ZQ81'; t.dispatchEvent(new Event('input'));
    btn('#ft-clips-dialog', 'Save clip').click(); await sleep(300);
    const id = (await control.new({ count: 1 })).ids[0];
    await sleep(1500);
    window.term.write(id, ${JSON.stringify(f.good.run)} + '\\r');
    await sleep(4000);
    $('#ft-clips .cl-list').focus(); key('s'); await sleep(200);
    $('#ft-clips-dialog #cl-dest-' + id).click(); btn('#ft-clips-dialog', 'Type into pane').click();
    await sleep(9000);
    return JSON.stringify([$('#ft-clips .cl-clip').textContent, $('#ft-clips-dialog .cl-out').textContent]); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 35000, timeout: 70000, env: { GRIDTERM_USER_DATA: data } });
  const bytes = f.good.read();
  fs.rmSync(f.dir, { recursive: true, force: true });
  const found = [];
  let looked = 0;
  (function walk(d) {
    for (const n of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, n.name);
      if (n.isDirectory()) walk(p);
      else if (n.isFile()) { looked++; const bytes = fs.readFileSync(p); if (bytes.includes('MARKER-ZQ81') || bytes.includes(Buffer.from('MARKER-ZQ81', 'utf16le'))) found.push(p); }
    }
  })(data);
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 });
  assert.ok(r.ok, r.error + r.log);
  assert.match(r.value[0], /MARKER-ZQ81/);
  assert.match(r.value[1], /^Typed into /);
  assert.match(bytes, /MARKER-ZQ81/);
  assert.ok(looked > 0, 'the instance used the folder');
  assert.deepEqual(found, []);
});

test('the agent has just left the pane (the pane list is not yet refreshed): nothing reaches the shell', { timeout: 90000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-clips-'));
  const sh = path.join(dir, 'leaves.sh');
  fs.writeFileSync(sh, `stty raw -echo\nprintf '\\033[?2004hready\\r\\n\\033]7501;state=idle\\007'\nIFS= read -r -n1 c\nstty sane\n`); // one key and it exits
  const js = `(async () => { ${HELPERS} ${READY}
    window.term.write(id, ${JSON.stringify(`(exec -a codex /bin/bash '${sh}')`)} + '\\r');
    await sleep(4000);
    $('#ft-clips .cl-list').focus(); key('s'); await sleep(200);
    $(dlg + ' #cl-dest-' + id).click();
    const seen = byId.get(id).info;
    while (byId.get(id).info === seen) await sleep(20); // just after a refresh: the next is 3 s away
    window.term.write(id, 'q');
    await sleep(700);
    const stale = byId.get(id).info.cmd;
    btn(dlg, 'Type into pane').click();
    await sleep(1500);
    return JSON.stringify({ stale, out: $(dlg + ' .cl-out').textContent, screen: await paneText(byId.get(id), 30) }); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 30000, timeout: 60000 });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  assert.match(r.value.stale, /codex/, 'the list must still show the agent for this to test anything');
  assert.equal(r.value.out, 'That pane cannot take a draft now. Nothing was typed.', JSON.stringify(r.value));
  assert.doesNotMatch(r.value.screen, /CLIP-RAN|Quoted from/);
});

test('Cancel right after "Type into pane" types nothing', { timeout: 90000 }, async () => {
  const f = fakes();
  const js = `(async () => { ${HELPERS} ${READY}
    window.term.write(id, ${JSON.stringify(f.good.run)} + '\\r');
    await sleep(4000);
    $('#ft-clips .cl-list').focus(); key('s'); await sleep(200);
    $(dlg + ' #cl-dest-' + id).click();
    btn(dlg, 'Type into pane').click();
    btn(dlg, 'Cancel').click(); // while the checks are still running
    await sleep(2500);
    return JSON.stringify({ open: !!$(dlg) }); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 30000, timeout: 60000 });
  const got = f.good.read();
  fs.rmSync(f.dir, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  assert.equal(r.value.open, false);
  assert.equal(got, '');
});

test('"Save from pane" copies the pane he is working in now, not the one from when the panel opened', { timeout: 60000 }, async () => {
  const js = `(async () => { ${HELPERS} ${READY}
    window.term.write(id, 'echo SECOND-PANE\\r');
    await sleep(800);
    goPane(byId.get(id), { zoom: false }); // the panel stays open while he works elsewhere
    await sleep(300);
    btn('#ft-clips', 'Save from pane').click(); await sleep(500);
    return JSON.stringify({ id, title: $(dlg + ' .cl-title').textContent, text: $(dlg + ' textarea').value }); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 20000 });
  assert.ok(r.ok, r.error + r.log);
  assert.ok(r.value.title.endsWith(`#${r.value.id}`), JSON.stringify(r.value));
  assert.match(r.value.text, /SECOND-PANE/);
});

test('palette entry, Close button, a long clip shown in two lines but whole in the draft, no pane to type into', { timeout: 60000 }, async () => {
  const long = 'LONG-CLIP-BEGIN ' + 'a sentence that wraps in the narrow panel. '.repeat(20) + '\n\nmiddle, with its line breaks\nLONG-CLIP-END';
  const js = `(async () => { ${HELPERS}
    await sleep(1500);
    const dlg = '#ft-clips-dialog';
    openPalette(); await sleep(300);
    const listed = document.querySelector('#palette').textContent.includes('Show clips');
    key('Escape'); await sleep(200);
    commands['clips.open'](); await sleep(300);
    const out = { listed, opened: inPanel() };
    btn('#ft-clips', 'Add text').click(); $(dlg + ' textarea').value = ${JSON.stringify(long)}; $(dlg + ' textarea').dispatchEvent(new Event('input')); btn(dlg, 'Save clip').click(); await sleep(300);
    const pre = $('#ft-clips .cl-preview');
    out.lines = Math.round(pre.clientHeight / parseFloat(getComputedStyle(pre).lineHeight || 16));
    out.cut = pre.scrollHeight > pre.clientHeight;
    key('s'); await sleep(200);
    out.draft = $(dlg + ' .cl-text').textContent;
    out.dests = $(dlg + ' .cl-dests').textContent;
    btn(dlg, 'Close').click(); await sleep(200);
    btn('#ft-clips', 'Close').click(); await sleep(200);
    out.back = !$('#ft-clips') && document.activeElement === cur.focused.term.textarea;
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 20000 });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.ok(v.listed && v.opened && v.back && v.cut, JSON.stringify(v));
  assert.ok(v.lines <= 3, `${v.lines}`);
  assert.ok(v.draft.endsWith(long), v.draft);
  assert.equal(v.dests, 'No panes to send to.');
});
