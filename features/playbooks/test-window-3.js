// SPDX-License-Identifier: Apache-2.0
// "Saved teams" in a hidden window, part 3 of 4: npm test gives each file 120 s.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const { inWindow } = require('./test-harness');

test('defect 5: a lead that has shown nothing since it was started gets nothing', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    run(first.id, 'touch ' + dir + '/silent'); await sleep(1000);
    await start(first.id, 'claude'); await sleep(1500);
    await seed([LEAD]); await openRun(); type('job', 'Go.'); choose('leadpane', String(first.id));
    await press(); await sleep(3000);
    out.refused = sheet().textContent.includes('has not come up yet');`);
  assert.equal(v.refused, true);
});

test('N2: the "This time" line is cleaned like everything else that is sent', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    await start(first.id, 'claude');
    await seed([LEAD]); await openRun(); type('job', 'Ship\\u200b it\\u202e\\u{e0041}\\u0003.'); choose('leadpane', String(first.id));
    out.first = sheet().querySelector('.pb-send').textContent.split('\\n')[0];`);
  assert.equal(v.first, 'This time: Ship it.');
});

test('N4: teams saved under a home-folder project name that is not open can be moved here, by choice', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    const home = ${JSON.stringify(os.homedir())};
    const [p] = (await api.openTiles({ count: 1, tab: 'work', project: 'renamed', cwd: home })).ids; await sleep(2000);
    await api.store('playbooks').set({ teams: [{ id: 'old', name: 'Old name team', projectRoot: home, project: 'before-rename', jobs: [{ ...LEAD, cwd: home }] }] });
    api.goToPane(p); await sleep(500);
    pb().open(); await until(() => q('save'));
    out.hidden = !q('run:old');
    out.offered = !!q('adopt:old') && sheet().textContent.includes('before-rename');
    q('adopt:old').click(); await sleep(800);
    out.asks = !q('run:old') && q('adopt:old').textContent === 'Press again to move';
    q('adopt:old').click(); await until(() => q('run:old'));
    out.project = (await api.store('playbooks').get()).teams[0].project;`);
  assert.deepEqual(v, { hidden: true, offered: true, asks: true, project: 'renamed' });
});

test('N5: with helpers, the lead row says Claude Code, not the agent it was saved with', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    await seed([{ ...LEAD, agent: 'codex' }, HELPER]); await openRun();
    out.lead = sheet().querySelector('.pb-role').textContent;`);
  assert.equal(v.lead, 'Lead · Claude Code · lead');
});

test('earlier nit: the hint says what Esc does in this view', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    const hint = () => sheet().querySelector('.pb-hint').textContent;
    await seed([LEAD]); pb().open(); await until(() => q('run:t1')); out.list = hint();
    q('run:t1').click(); await until(() => q('job')); out.review = hint();`);
  assert.deepEqual(v, { list: 'Typing stays here · ↵ open · E edit · Esc close', review: 'Typing stays here · Esc back' });
});
