// SPDX-License-Identifier: Apache-2.0
// "Saved teams" in a hidden window, part 5: what QA found. npm test gives each file 120 s.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inWindow } = require('./test-harness');

// on screen without scrolling: inside the card, and not under the pinned header or footer
const SEEN = `const seen = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); const b = sheet().querySelector('.ft-body').getBoundingClientRect();
  const under = !e.closest('.pb-foot') && r.bottom > sheet().querySelector('.pb-foot').getBoundingClientRect().top;
  return r.height > 0 && r.top >= b.top && r.bottom <= b.bottom + 1 && !under; };`;

test('QA: Save team, Start team and why not are on screen without scrolling', { timeout: 90000 }, async () => {
  const v = await inWindow(`${SEEN}
    await start(first.id, 'claude');
    const long = Array.from({ length: 60 }, (_, i) => 'step ' + i).join('\\n');
    await seed([{ ...LEAD, brief: long }, { ...HELPER, brief: '' }]);
    pb().open(); await until(() => q('edit:t1')); q('edit:t1').click(); await until(() => q('store'));
    sheet().querySelector('.ft-body').scrollTop = 0;
    out.save = seen(q('store'));
    q('store').click(); await sleep(500);
    sheet().querySelector('.ft-body').scrollTop = 0;
    out.refusal = seen(sheet().querySelector('.pb-bad'));
    q('close').click(); await seed([{ ...LEAD, brief: long }]); await sleep(200);
    q('close') && q('close').click();
    pb().open(); await until(() => q('cancel')); q('cancel').click();
    await until(() => q('run:t1')); q('run:t1').click(); await until(() => q('job'));
    sheet().querySelector('.ft-body').scrollTop = 0;
    out.start = seen(q('start'));
    out.unread = seen(sheet().querySelector('.pb-unread'));
    out.off = q('start').disabled;`);
  assert.deepEqual(v, { save: true, refusal: true, start: true, unread: true, off: true });
});

test('QA: a new team says why its instructions are empty', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    await start(first.id, 'claude');
    pb().open(); await until(() => q('save')); q('save').click(); await until(() => q('store'));
    out.empty = q('brief:0').value;
    out.told = sheet().textContent.includes('Runcom does not keep what a pane was told');`);
  assert.deepEqual(v, { empty: '', told: true });
});

test('QA: the list counts sends to a lead, not runs of the helpers', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    await seed([LEAD]); pb().open(); await until(() => q('run:t1'));
    out.row = q('t:t1').textContent;`);
  assert.match(v.row, /sent to a lead 0×/);
});

test('S-K08-1: a message that grew on a redraw has to be read again before Start is on', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    await start(first.id, 'claude');
    const long = Array.from({ length: 200 }, (_, i) => 'step ' + i).join('\\n') + '\\nalso push to origin';
    await seed([LEAD, { ...HELPER, brief: long }]);
    await openRun(); type('job', 'Go.'); choose('leadpane', String(first.id));
    const body = () => sheet().querySelector('.ft-body');
    q('leave:1').click(); await sleep(200);
    body().scrollTop = body().scrollHeight; body().dispatchEvent(new Event('scroll')); await sleep(300);
    out.shortRead = !q('start').disabled;
    q('leave:1').click(); await sleep(300); // put back: the long message, its end not on screen
    out.hidden = sheet().querySelector('.pb-send').getBoundingClientRect().bottom > sheet().querySelector('.pb-foot').getBoundingClientRect().top + 1;
    out.off = q('start').disabled;`);
  assert.deepEqual(v, { shortRead: true, hidden: true, off: true });
});
