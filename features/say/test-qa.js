// SPDX-License-Identifier: Apache-2.0
// Problems found by using K07 as a person would (qa/K07.md), and what sat behind them.
'use strict';
require('../../scripts/temp-clean');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeWindow } = require('./qa-dom');

test('Return on "Keep" or "Clear plan" never starts the team', async () => {
  const w = makeWindow(); await w.planned();
  await w.key('c'); w.button('Keep').focus(); await w.key('Enter');
  assert.equal(w.starts().length, 0); assert.ok(w.q('[data-say="list"]'), 'the plan is kept');
  await w.key('c'); await w.key('Enter');
  assert.equal(w.starts().length, 0, 'Return on the confirm clears, it does not start');
});
test('typing in "What should change?" is only typing', async () => {
  const w = makeWindow(); await w.planned();
  await w.key('Tab');
  const field = w.q('[data-say="change"]'); assert.equal(w.doc.activeElement, field);
  for (const k of ['c', ' ', '1', 'r', 'ArrowUp']) await w.key(k);
  assert.ok(w.q('[data-say="change"]') === field && !w.q('[data-say="confirm"]'), 'no list shortcut ran');
  assert.equal(w.all('[data-say="row"]').filter((r) => r.textContent.startsWith('☐')).length, 0);
});
test('⌘ keys and Return on another button do not press the list shortcuts', async () => {
  const w = makeWindow(); await w.planned();
  await w.key('c', { metaKey: true }); assert.ok(!w.q('[data-say="confirm"]'), '⌘C is copy, not clear');
  await w.key('Enter', { metaKey: true }); assert.equal(w.starts().length, 0);
  w.button('Clear plan').focus(); await w.key('Enter');
  assert.equal(w.starts().length, 0); assert.ok(w.q('[data-say="confirm"]'));
});

test('a plan that arrives after the box was closed does not take the keyboard', async () => {
  const w = makeWindow(); await w.ask();
  w.panel.close(); w.doc.activeElement = w.doc.body; // he is back in his tile
  w.plan = w.fivePlan(); await w.tick();
  assert.equal(w.panel.isOpen, false); assert.equal(w.doc.activeElement, w.doc.body);
  assert.equal(w.pill.text, 'plan ready'); assert.equal(w.pill.hidden, false);
  w.commands.open(); await w.settle();
  assert.equal(w.all('[data-say="row"]').length, 3, 'the plan is there when he asks for it');
});

test('unticked jobs and the pace stay as chosen once the plan is in', async () => {
  const w = makeWindow(); await w.ask(); await w.tick(); // one empty look first, as with a real lead
  w.plan = w.fivePlan(); await w.tick();
  w.context.Date = class extends Date { static now() { return Date.now() + 5000; } };
  await w.key('ArrowDown'); await w.key(' '); await w.key('1');
  await w.tick(); await w.tick();
  await w.key('Enter');
  assert.equal(w.starts().length, 1);
  assert.match(w.starts()[0].text, /at most 1 helpers/); assert.doesNotMatch(w.starts()[0].text, /Tester/);
});
test('the pace he picked is still his after a restart', async () => {
  const w = makeWindow(); await w.planned(); await w.key('1');
  const again = makeWindow({ saved: w.saved }); await again.settle(); again.commands.open(); await again.settle();
  assert.equal(again.all('[data-say="pace"]').find((b) => b.attrs['aria-pressed'] === 'true').textContent, '1');
});
test('a changed plan is picked up, however long the lead takes', async () => {
  const w = makeWindow(); await w.planned();
  await w.key('Tab'); w.q('[data-say="change"]').value = 'only test'; w.button('Send change').click(); await w.settle();
  await w.tick();
  w.plan = { ...w.fivePlan(), id: 'p2', jobs: [w.fivePlan().jobs[1]] }; await w.tick();
  assert.equal(w.all('[data-say="row"]').length, 1);
});

test('a tile changing state does not wipe what he is typing or the confirm', async () => {
  const w = makeWindow(); await w.planned(); await w.key('Tab');
  const field = w.q('[data-say="change"]'); field.value = 'half a sent';
  await w.paneChange({ id: 1, state: 'working' });
  assert.ok(field.isConnected); assert.equal(w.doc.activeElement, field); assert.equal(field.value, 'half a sent');
});
test('closing the box by its shortcut keeps the sentence', async () => {
  const w = makeWindow(); await w.settle(); w.commands.open(); await w.settle();
  const t = w.q('[data-say="sentence"]'); t.value = 'half typed'; for (const f of t.on.input || []) f();
  w.commands.open(); await w.settle(); w.commands.open(); await w.settle();
  assert.equal(w.q('[data-say="sentence"]').value, 'half typed');
});

test('a lead that has not answered yet is waiting, not an error', async () => {
  const w = makeWindow(); await w.ask(); await w.tick();
  assert.equal(w.q('[data-say="message"]').textContent, 'The lead is making the plan…');
});
test('a refused plan shows its reason here too', async () => {
  const w = makeWindow(); await w.ask();
  w.planError = 'after links contain a loop'; await w.tick();
  assert.equal(w.q('[data-say="message"]').textContent, "I could not read the lead's plan: after links contain a loop. The lead has been told why.");
});
test('plan:read says nothing yet, then why a plan was refused, then gives the plan', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { makeHost } = require('../host');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'say-read-')), data = fs.mkdtempSync(path.join(os.tmpdir(), 'say-read-data-'));
  const host = makeHost({ userData: () => data, names: ['say'], dir: path.resolve(__dirname, '..') });
  try {
    await host.invoke('say', 'lead', { id: 11, projectRoot: root });
    const { requestId } = await host.invoke('say', 'plan:begin', { id: 11, projectRoot: root });
    assert.deepEqual(await host.invoke('say', 'plan:read', {}), { plan: null, error: null });
    const set = host.op('feature:say.plan:set').run, job = (n, after) => ({ n, role: 'R', agent: 'codex', folder: '.', result: 'x', after });
    const send = (jobs) => set({ pane: 11, requestId, root, plan: { sentence: 's', jobs } }, 11, () => true);
    await assert.rejects(async () => send([job(1, [2]), job(2, [1])]), /loop/);
    assert.deepEqual(await host.invoke('say', 'plan:read', {}), { plan: null, error: 'after links contain a loop' });
    await send([job(1, [])]);
    const r = await host.invoke('say', 'plan:read', {});
    assert.equal(r.error, null); assert.equal(r.plan.jobs.length, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true }); }
});

test("the lead's result line shows even when the tile said done first", async () => {
  const w = makeWindow(); await w.planned();
  await w.key('Enter');
  const panes = w.panes;
  w.panes = [...panes, { id: 3, name: 'job1', state: 'working' }, { id: 4, name: 'job2', state: 'working' }, { id: 5, name: 'job3', state: 'working' }];
  w.plan = { ...w.plan, jobs: w.plan.jobs.map((j) => ({ n: j.n, id: `j${j.n}`, status: 'running', pane: j.n + 2, line: '' })) };
  await w.tick();
  for (const p of w.panes.slice(1)) p.state = 'done';
  await w.paneChange({ id: 3, state: 'done' }); await w.tick(); await w.tick();
  w.plan.jobs[0] = { ...w.plan.jobs[0], status: 'done', line: 'Week rules match' }; await w.tick();
  assert.match(w.all('[data-say="row"]')[0].textContent, /Week rules match/);
});

test('once started, the list no longer offers Start or a pace', async () => {
  const w = makeWindow(); await w.planned(); await w.key('Enter');
  assert.equal(w.q('[data-say="start"]'), null); assert.equal(w.all('[data-say="pace"]').length, 0);
  assert.doesNotMatch(w.q('[data-say="list"]').textContent, /starts nothing until/);
  assert.ok(w.button('Clear plan'));
});

test('the team list takes its width from the grid instead of covering tiles', async () => {
  const w = makeWindow(); await w.planned(); const docked = () => w.doc.body.classList.contains('say-docked');
  assert.equal(docked(), false, 'not while the plan is in the box');
  await w.key('Enter'); assert.equal(docked(), true);
  w.q('[data-say="list"]').focus(); await w.key('c'); await w.key('Enter'); assert.equal(docked(), false);
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, 'style.css'), 'utf8');
  assert.match(css, /body\.say-docked #workspace \{ padding-right: 340px/);
});
test('the plan card has no sideways scroll: its footer does not stick out', () => {
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, 'style.css'), 'utf8');
  assert.match(css, /\.say-in-box \.say-footer \{[^}]*margin: 14px 0 0/);
});

test('the plan reads plainly: one title, no internal id, a named lead, the status on its own, key hints', async () => {
  const w = makeWindow(); await w.planned();
  w.plan = null; const text = w.q('[data-say="list"]').textContent;
  assert.doesNotMatch(text, /Team plan · Team plan|p1/); assert.match(text, /To #1 lead \(your lead\)/);
  assert.equal(w.q('.say-job-status').dataset.kind, 'queued');
  assert.match(text, /↑↓ pick · space leave out · Tab change · ↵ start · Esc close/);
  for (const label of ['What should change?', 'Clear plan']) assert.match(w.button(label).className, /say-button/);
});

test('a plan the lead replaces on its own is shown; what he left out stays out and his typing stays', async () => {
  const w = makeWindow(); await w.planned(); await w.key('ArrowDown'); await w.key(' '); await w.key('1');
  await w.key('Tab'); const field = w.q('[data-say="change"]');
  w.plan = { ...w.fivePlan(), id: 'p2', jobs: w.fivePlan().jobs.slice(1) }; await w.tick();
  const rows = w.all('[data-say="row"]').map((r) => r.textContent);
  assert.equal(rows.length, 2); assert.ok(rows.some((r) => r.startsWith('☐  Tester')), 'still left out');
  assert.equal(w.doc.activeElement, field);
  assert.equal(w.all('[data-say="pace"]').find((b) => b.attrs['aria-pressed'] === 'true').textContent, '1');
  assert.match(w.panel.body.textContent, /The lead sent a new plan/);
});

test('a plan that is not JSON is reported to the window too', async () => {
  const verbs = {}, calls = [];
  require('./cli')({ registerCli: (n, fn) => { verbs[n] = fn; } });
  const ctx = { readStdin: async () => '{oops', fail: (m) => { throw new Error(m); }, call: async (verb, a) => { calls.push({ verb, a }); throw new Error(`plan JSON could not be read: ${a.unreadable}`); } };
  await assert.rejects(verbs.plan(['set', '--pane', '11', '--request', 'r1'], ctx), /could not be read/);
  assert.equal(calls[0].verb, 'plan:set'); assert.ok(calls[0].a.unreadable);
});

test('after his own change request, what he left out stays out, the pace stays, and the screen says so', async () => {
  const w = makeWindow(); await w.planned(); await w.key('ArrowDown'); await w.key(' '); await w.key('1');
  await w.key('Tab'); w.q('[data-say="change"]').value = 'shorter'; w.button('Send change').click(); await w.settle();
  const next = w.fivePlan(); next.id = 'p2'; next.jobs[1].result = 'shorter result'; w.plan = next; await w.tick();
  const rows = w.all('[data-say="row"]').map((r) => r.textContent);
  assert.ok(rows.some((r) => r.startsWith('☐  Tester')), 'still left out');
  assert.equal(w.all('[data-say="pace"]').find((b) => b.attrs['aria-pressed'] === 'true').textContent, '1');
  assert.match(w.q('[data-say="list"]').textContent, /Still left out: Tester \(space puts it back\)\. Still 1 at once\./);
  w.context.Date = class extends Date { static now() { return Date.now() + 20000; } }; // past the half second Return is ignored
  await w.key('Enter');
  assert.match(w.starts()[0].text, /at most 1 helpers/); assert.doesNotMatch(w.starts()[0].text, /Tester/);
});

test('an idle lead is not called busy', async () => {
  const w = makeWindow({ panes: [{ id: 1, name: 'lead', agent: 'claude', cmd: 'claude', projectRoot: '/p', driver: 0, busy: true, state: null }] });
  await w.ask();
  assert.equal(w.q('[data-say="message"]').textContent, 'The lead is making the plan…');
});
