// SPDX-License-Identifier: Apache-2.0
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { describe } = require('./state');

const pane = (o = {}) => ({ id: 3, name: '', title: '', cwd: '/Users/x/Projects/app', cmd: '', busy: false, agent: '', state: null, text: '', kind: '', since: 0, run: 0, ...o });
const run = (o = {}) => ({ shell: false, cmd: 'claude', run: 10, agent: 'claude', reported: true, ready: true, ...o });
const agentPane = (o = {}) => pane({ busy: true, agent: 'claude', cmd: 'claude', run: 10, ...o });

test('the table', () => {
  const rows = [
    [agentPane({ state: 'needs' }), run(), 'needs', 'NEEDS YOU', '●'],
    [agentPane({ state: 'error' }), run(), 'failed', 'FAILED', '✗'],
    [agentPane({ state: 'working' }), null, 'working', 'WORKING', '▶'],
    [agentPane({ state: 'done' }), null, 'done', 'DONE', '✓'],
    [pane(), null, 'prompt', 'AT PROMPT', '○'],
    [pane({ busy: true, cmd: 'npm test' }), null, 'running', 'RUNNING', '▷'],
    [agentPane(), run(), 'idle', 'IDLE', '◌'],
    [agentPane(), run({ reported: false }), 'unknown', "CAN'T TELL", '?'],
    [agentPane(), null, 'unknown', "CAN'T TELL", '?'],
  ];
  for (const [p, r, key, word, shape] of rows) {
    const d = describe(p, r);
    assert.deepStrictEqual([d.key, d.word, d.shape, d.needs], [key, word, shape, key === 'needs']);
  }
});

test('needs is kept, even from an unreported agent or at the prompt', () => {
  assert.strictEqual(describe(agentPane({ state: 'needs' }), run({ reported: false })).key, 'needs');
  assert.strictEqual(describe(pane({ state: 'needs' }), run({ shell: true, agent: '', run: 0, reported: false })).key, 'needs');
});

test('a report from a program that has left is not shown', () => {
  const p = agentPane({ state: 'working', text: 'old words', since: 5 });
  const gone = describe(p, run({ shell: true, agent: '', cmd: '', run: 0, reported: false }));
  assert.deepStrictEqual([gone.key, gone.line, gone.since, gone.who], ['prompt', '', 0, '#3']);
  for (const state of ['working', 'done', 'error']) {
    const next = describe(agentPane({ state, text: 'old words', since: 5 }), run({ reported: false }));
    assert.deepStrictEqual([next.key, next.line, next.since], ['unknown', 'claude', 0]);
  }
  const make = describe(pane({ busy: true, cmd: 'make', run: 11, state: 'done', text: 'old' }), run({ agent: '', cmd: 'make', run: 11, reported: false }));
  assert.deepStrictEqual([make.key, make.line], ['running', 'make']);
});

test('a result left at the prompt stays', () => {
  const d = describe(pane({ state: 'done', text: 'built' }), run({ shell: true, agent: '', run: 0, reported: false }));
  assert.deepStrictEqual([d.key, d.line, d.source], ['done', 'built', 'report']);
});

test('an agent started through a wrapper is known from run.agent', () => {
  const p = pane({ busy: true, cmd: 'npx @anthropic-ai/claude-code', run: 10 });
  assert.strictEqual(describe(p, run({ reported: false })).key, 'unknown');
  assert.strictEqual(describe(p, run()).who, '#3 · claude');
});

test('a cached answer about an earlier program is ignored', () => {
  assert.strictEqual(describe(agentPane({ run: 22 }), run({ run: 10 })).key, 'unknown');
});

test('an agent that left before the window noticed', () => {
  assert.strictEqual(describe(agentPane(), run({ shell: true, agent: '', run: 0, reported: false })).key, 'prompt');
});

test('a state this table does not know is never made calm', () => {
  const d = describe(agentPane({ state: undefined, text: 'stopped without reporting' }), run());
  assert.deepStrictEqual([d.key, d.line], ['unknown', 'stopped without reporting']);
  assert.strictEqual(describe(agentPane({ state: 'stopped' }), run()).key, 'unknown');
});

test('a bell is WANTS YOU, not a question, and still counts', () => {
  const p = pane({ busy: true, cmd: 'sleep 900', state: 'needs', bell: true, since: 7 });
  const d = describe(p, null);
  assert.deepStrictEqual([d.key, d.word, d.shape, d.needs, d.line, d.since], ['bell', 'WANTS YOU', '!', true, 'rang the bell', 7]);
  assert.strictEqual(describe({ ...p, text: 'build over' }, null).line, 'build over');
  assert.strictEqual(describe(agentPane({ state: 'needs', bell: true }), run({ reported: false })).key, 'bell');
});

test('stopped early is CAN\'T TELL and says so', () => {
  const d = describe(agentPane({ state: undefined, stopped: true, text: 'no report', title: 'Fix login' }), run());
  assert.deepStrictEqual([d.key, d.needs, d.line, d.source], ['unknown', false, 'stopped early?', '']);
});

test('who', () => {
  assert.strictEqual(describe(agentPane({ name: 'tester' }), null).who, 'tester · claude');
  assert.strictEqual(describe(agentPane({ name: 'claude' }), null).who, 'claude');
  assert.strictEqual(describe(pane(), null).who, '#3');
});

test('since only where it is the age of this state', () => {
  assert.strictEqual(describe(agentPane({ state: 'working', since: 9 }), null).since, 9);
  assert.strictEqual(describe(agentPane({ since: 9 }), run()).since, 9);
  assert.strictEqual(describe(pane({ since: 9 }), null).since, 0);
  assert.strictEqual(describe(pane({ busy: true, since: 9 }), null).since, 0);
});

test('line: report, then title, then command', () => {
  const p = agentPane({ state: 'working', text: 'tests\x07 running\nnow', title: '⠋ Fix login' });
  assert.deepStrictEqual([describe(p, null).line, describe(p, null).source], ['tests running now', 'report']);
  const t = describe({ ...p, text: '' }, null);
  assert.deepStrictEqual([t.line, t.source], ['Fix login', 'title']);
  const c = describe({ ...p, text: '', title: '✳ Claude Code' }, null);
  assert.deepStrictEqual([c.line, c.source], ['claude', 'command']);
});

test('titles that say nothing are skipped', () => {
  for (const title of ['zsh', '-zsh', 'app', '/Users/x/Projects/app', '~/Projects/app', 'me@mac: ~/app', '✳ ', '⠙ claude']) {
    assert.strictEqual(describe(pane({ busy: true, cmd: 'npm test', title }), null).line, 'npm test', title);
  }
  assert.strictEqual(describe(pane({ title: 'left behind' }), null).line, '');
  assert.strictEqual(describe(pane({ busy: true, title: '-v build' }), null).line, '-v build');
});

test('long commands are cut and cleaned', () => {
  const cmd = `FOO=1 /usr/local/bin/node /a/b/server.js --token abc123 ${'x'.repeat(200)}`;
  const { line } = describe(pane({ busy: true, cmd }), null);
  assert.ok(line.startsWith('node server.js --token … xxx'), line);
  assert.ok(line.length <= 60 && line.endsWith('…'));
});

test('a bare report kind reads as words; unknown says why', () => {
  assert.strictEqual(describe(agentPane({ state: 'needs', text: 'permission', kind: 'permission' }), null).line, 'waiting for permission');
  const d = describe(agentPane({ cmd: '' }), null);
  assert.deepStrictEqual([d.line, d.source], ['has not reported a state', '']);
});
