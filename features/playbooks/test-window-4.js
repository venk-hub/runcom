// SPDX-License-Identifier: Apache-2.0
// "Saved teams" in a hidden window, part 4 of 4: npm test gives each file 120 s.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inWindow, pickThen } = require('./test-harness');

test('earlier nit: a change of pane order or goal is shown before it is written', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    const plan = JSON.stringify({ v: 1, title: 'Pricing', goal: 'New goal', jobs: [{ name: 'analyst', agent: 'codex', brief: 'Check the numbers.' }, { name: 'lead', agent: 'claude', brief: 'Coordinate.' }] });
    run(first.id, "mkdir -p .runcom && echo '" + plan + "' > .runcom/plan.json"); await sleep(1500);
    await seed([LEAD, HELPER]); pb().open(); await until(() => q('save')); q('save').click(); await until(() => q('store'));
    q('store').click(); await until(() => q('replace')); q('replace').click(); await until(() => q('commit'));
    out.changes = [...sheet().querySelectorAll('.pb-job .pb-role')].map((e) => e.textContent);`);
  assert.ok(v.changes.includes('Goal') && v.changes.includes('Order of panes'), JSON.stringify(v.changes));
});

test('earlier nit: the review says that half-typed text in the lead pane goes along', { timeout: 90000 }, async () => {
  const v = await inWindow(`
    await seed([LEAD]); await openRun();
    out.told = sheet().textContent.includes('Anything half typed in that pane is sent with it.');`);
  assert.equal(v.told, true);
});

test('an agent that has left since it was picked: nothing is typed at the shell prompt', { timeout: 90000 }, async () => {
  const v = await pickThen(`window.term.write(first.id, '\\x04'); await sleep(700);`);
  assert.equal(v.sent, false, JSON.stringify(v));
  assert.equal(v.echoed, false, JSON.stringify(v));
  assert.doesNotMatch(v.got, /This time/);
  assert.match(v.why, /Nothing was (typed|sent)/);
});

test('an agent started again since it was picked: nothing is typed, and the lead has to be picked again', { timeout: 90000 }, async () => {
  const v = await pickThen(`window.term.write(first.id, '\\x04'); await sleep(1000); run(first.id, 'claude'); await sleep(6000);`);
  assert.equal(v.sent, false, JSON.stringify(v));
  assert.equal(v.echoed, false, JSON.stringify(v));
  assert.doesNotMatch(v.got, /This time/);
  assert.match(v.why, /started again|Pick the lead pane/);
});

test('an agent that has not said it is ready gets nothing', { timeout: 90000 }, async () => {
  const v = await pickThen('', `run(first.id, 'touch ' + dir + '/mute'); await sleep(1000);`);
  assert.equal(v.sent, false, JSON.stringify(v));
  assert.equal(v.echoed, false, JSON.stringify(v));
  assert.doesNotMatch(v.got, /This time/);
  assert.match(v.why, /still starting/);
});
