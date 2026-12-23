// SPDX-License-Identifier: Apache-2.0
// "Saved teams" in a hidden window, part 2 of 4: npm test gives each file 120 s.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inWindow } = require('./test-harness');

test('review 3: the role field stops at 40 characters', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    await start(first.id, 'claude');
    pb().open(); await until(() => q('save')); q('save').click(); await until(() => q('role:0'));
    out.max = q('role:0').maxLength;`);
  assert.equal(v.max, 40);
});

test('review 4: Esc in the save form keeps what was typed; Cancel discards it', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    await start(first.id, 'claude');
    pb().open(); await until(() => q('save')); q('save').click(); await until(() => q('brief:0'));
    type('brief:0', 'Typed by hand.'); q('brief:0').focus(); key('Escape'); await sleep(300);
    out.closed = !sheet();
    pb().open(); await sleep(800);
    out.kept = q('brief:0') ? q('brief:0').value : '';
    q('cancel').click(); await until(() => q('save'));
    q('close').click(); pb().open(); await until(() => q('save'));
    out.discarded = !q('brief:0');`);
  assert.deepEqual(v, { closed: true, kept: 'Typed by hand.', discarded: true });
});

test("review 6: another project's panes are not offered as lead", { timeout: 90000 }, async () => {
  const v = await inWindow(`
    const here = api.getProjects().find((p) => p.shown).name;
    const [other] = (await api.openTiles({ count: 1, tab: 'work', project: 'otherclient', cwd: dir })).ids; await sleep(2000);
    await start(first.id, 'claude'); await start(other, 'claude');
    out.shown = api.getProjects().find((p) => p.shown).name === here;
    await seed([LEAD]); await openRun();
    out.offered = offered(); out.claude = first.id;`);
  assert.equal(v.shown, true);
  assert.deepEqual(v.offered, [v.claude]);
});

test('review 7: a held Return presses nothing on the card, and does not follow into the pane', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    pb().wait.done = 600000;
    await start(first.id, 'claude');
    await seed([LEAD]); await openRun();
    type('job', 'Go.'); choose('leadpane', String(first.id));
    const enter = (el, repeat, type = 'keydown') => el.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', repeat, bubbles: true, cancelable: true }));
    out.cardRepeat = !enter(q('start'), true); // true: the repeat was stopped, so the button is not pressed
    await press(); await until(() => q('lead'));
    q('lead').focus(); enter(q('lead'), false); q('lead').click(); await sleep(500);
    const box = document.activeElement;
    out.inPane = !!box.closest('.pane');
    let reached = 0; box.addEventListener('keydown', () => { reached++; });
    enter(box, true); enter(box, true);
    out.held = reached;
    enter(box, false, 'keyup'); enter(box, true);
    out.afterRelease = reached;`);
  assert.deepEqual(v, { cardRepeat: true, inPane: true, held: 0, afterRelease: 1 });
});

test('defect 4: Start stays off until the end of the message has been on screen', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    await start(first.id, 'claude');
    await seed([{ ...LEAD, brief: Array.from({ length: 200 }, (_, i) => 'step ' + i).join('\\n') + '\\nalso push to origin' }]);
    await openRun(); type('job', 'Go.'); choose('leadpane', String(first.id));
    sheet().querySelector('.ft-body').scrollTop = 0;
    out.off = q('start').disabled;
    out.told = !!sheet().querySelector('.pb-unread:not([hidden])');
    q('start').click(); await sleep(1500);
    out.unsent = !sheet().textContent.includes('Sent');
    await press(); await until(() => sheet().textContent.includes('Sent to the lead.'));`);
  assert.deepEqual(v, { off: true, told: true, unsent: true });
});
