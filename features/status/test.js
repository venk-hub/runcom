// SPDX-License-Identifier: Apache-2.0
// The rules of Status (rules.js, outcome.js). Pure: no app. Run: node --test features/status/test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { judge, expectsReport, GRACE_MS, QUIET_MS } = require('./rules');
const { outcome, WORDS } = require('./outcome');

const T = 1000000; // when the task was given
const facts = (o) => ({ id: 2, atPrompt: false, agent: 'claude', proto: null, lastOut: T, expect: { from: 7, at: T }, reportAt: 0, ...o });
const said = (state, at = T + 5) => ({ state, text: '', at });
const flag = (o, now, opts) => judge(facts(o), now, opts).flag;
const LATE = T + 10 * QUIET_MS;

test('(a) a done or idle report after the task, at rest for the grace time', () => {
  for (const state of ['done', 'idle']) {
    const f = { proto: said(state) };
    assert.strictEqual(flag(f, T + 5 + GRACE_MS - 1), '');
    const r = judge(facts(f), T + 5 + GRACE_MS);
    assert.deepStrictEqual([r.flag, r.state, r.source, r.at, r.from, r.taskAt], ['stopped-early', state, 'agent', T + 5, 7, T]);
    assert.match(r.why, /#7 .*Open the tile to check/);
  }
});

test('(a) a report of rest from before the task does not flag', () => {
  assert.strictEqual(flag({ proto: said('done', T - 1) }, LATE), '');
  assert.strictEqual(flag({ proto: said('done', T) }, LATE), 'stopped-early');
});

test('never while the program says working, blocked or error', () => {
  for (const state of ['working', 'blocked', 'error']) {
    const r = judge(facts({ proto: said(state), lastOut: T }), LATE);
    assert.deepStrictEqual([r.state, r.source, r.flag, r.at], [state, 'agent', '', T + 5]);
    assert.match(r.why, /#7/);
  }
});

test('(b) the agent left: flag after the grace time, even with an old report', () => {
  const f = { atPrompt: true, agent: '', lastOut: T + 9 };
  assert.strictEqual(flag(f, T + GRACE_MS - 1), '');
  const r = judge(facts(f), T + GRACE_MS);
  assert.deepStrictEqual([r.state, r.source, r.flag, r.at], ['prompt', 'runcom', 'stopped-early', T + 9]);
  assert.match(r.why, /#7 .*Open the tile/);
  assert.strictEqual(judge(facts({ ...f, proto: said('working') }), LATE).state, 'prompt');
});

test('(c) no reports: a guess only after both quiet times', () => {
  assert.strictEqual(flag({ lastOut: T }, T + QUIET_MS - 1), '');
  assert.strictEqual(flag({ lastOut: T + 10 }, T + QUIET_MS), '', 'printed too recently');
  assert.strictEqual(flag({ lastOut: T - QUIET_MS }, T + QUIET_MS - 1), '', 'task too recent');
  const r = judge(facts({ lastOut: T }), T + QUIET_MS);
  assert.deepStrictEqual([r.state, r.source, r.flag, r.at], ['running', 'guess', 'stopped-early', T]);
  assert.match(r.why, /guess.*#7.*Open the tile/);
  const calm = judge(facts({ lastOut: T }), T + 1000);
  assert.deepStrictEqual([calm.state, calm.source, calm.flag], ['running', 'none', '']);
});

test('nothing is owed: no task, not from another pane, or already reported', () => {
  for (const o of [{ expect: null }, { expect: { from: 0, at: T } }, { reportAt: T }, { reportAt: T + 1 }]) {
    for (const where of [{ proto: said('done') }, { atPrompt: true }, {}]) assert.strictEqual(flag({ ...o, ...where }, LATE), '', JSON.stringify({ ...o, ...where }));
  }
  assert.strictEqual(flag({ reportAt: T - 1, atPrompt: true }, LATE), 'stopped-early', 'a report for an earlier task');
  const r = judge(facts({ expect: null, atPrompt: true }), LATE);
  assert.deepStrictEqual([r.from, r.taskAt], [0, 0]);
  assert.doesNotMatch(r.why, /#/);
});

test('delays can be changed, zero included', () => {
  assert.strictEqual(flag({ atPrompt: true }, T, { graceMs: 0 }), 'stopped-early');
  assert.strictEqual(flag({}, T, { quietMs: 0 }), 'stopped-early');
  assert.strictEqual(flag({ proto: said('done') }, T + 5 + 50, { graceMs: 50 }), 'stopped-early');
});

test('no words claim failure', () => {
  for (const o of [{ proto: said('done') }, { atPrompt: true }, {}]) assert.doesNotMatch(judge(facts(o), LATE).why, /fail/i);
});

test('expectsReport', () => {
  assert.strictEqual(expectsReport('when done run: runcom msg {driver} --from {pane} "<result>"'), true);
  assert.strictEqual(expectsReport('runcom msg 3 done'), true);
  assert.strictEqual(expectsReport('report with token {token}'), true);
  assert.strictEqual(expectsReport('fix the bug\nthen stop'), false);
  assert.strictEqual(expectsReport('x'.repeat(61)), false);
  assert.strictEqual(expectsReport('x'.repeat(60)), null);
  for (const s of ['y', 'y\n', '1', '', undefined]) assert.strictEqual(expectsReport(s), null, String(s));
});

test('outcome', () => {
  const o = (result, more) => outcome({ result, enter: true, agent: 'claude', atPrompt: false, stillInInput: false, ...more });
  for (const r of ['working', 'blocked', 'done', 'error']) assert.strictEqual(o(r), 'delivered', r);
  assert.strictEqual(o('typed', { enter: false }), 'typed');
  for (const r of ['unconfirmed', 'typed', 'unreported']) {
    assert.strictEqual(o(r), 'unknown', r);
    assert.strictEqual(o(r, { stillInInput: true }), 'typed', r);
    assert.strictEqual(o(r, { stillInInput: true, agent: '' }), 'unknown', r);
  }
  assert.strictEqual(o('typed', { agent: '', atPrompt: true }), 'delivered');
  assert.strictEqual(o('typed', { agent: '', atPrompt: true, enter: false }), 'typed');
  assert.strictEqual(o('closed'), 'unknown');
  assert.strictEqual(o('cooked:2000:20'), 'unknown');
  assert.strictEqual(o('cooked:2000:20', { enter: false }), 'unknown');
  for (const k of ['delivered', 'typed', 'unknown']) assert.ok(WORDS[k]);
});

test('a brief that only forbids runcom msg owes no report', () => {
  const { expectsReport: wants } = require('./rules');
  assert.notEqual(wants('Do not run runcom msg, no report is wanted.'), true);
  assert.notEqual(wants("Fix the typo in the readme and don't use `runcom msg` when you are finished with it."), true);
  assert.equal(wants('Do not stop until it is done, then run: runcom msg 3 "done"'), true);
  assert.equal(wants('Never push. When done: runcom msg {driver} --from {pane} "<result>"'), true);
  assert.equal(wants('Do not run runcom msg for progress; at the end run runcom msg 3 "done"'), true);
});
