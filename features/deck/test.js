// SPDX-License-Identifier: Apache-2.0
// Behavior checks for Deck choice handling and focus safety.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, 'renderer.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, 'style.css'), 'utf8');

function choiceHelpers() {
  const code = source.match(/function choicesFor\(q, p\) \{[\s\S]*?\n    function answerContextReady/)[0].replace(/\n    function answerContextReady$/, '');
  return vm.runInNewContext(`(() => { ${code}; return { choicesFor, choiceNumber }; })()`);
}

test('choice mapping rejects unsafe sets and preserves valid source order and keys', () => {
  const { choicesFor } = choiceHelpers();
  const original = [{ label: 'Yes', key: 'y' }, { label: 'No', key: 'esc' }];
  assert.deepEqual(choicesFor({ readable: true, choices: original }), original);
  assert.equal(choicesFor({ readable: true, choices: [{ label: 'A', key: 'y' }, { label: 'B', key: 'y' }] }).length, 0);
  assert.equal(choicesFor({ readable: true, choices: Array.from({ length: 10 }, (_, i) => ({ label: String(i), key: String(i) })) }).length, 0);
  assert.equal(choicesFor({ readable: false, choices: original }).length, 0);
});

test('Claude captured approval offers only a visible digit or safe Esc; trust and widening choices are view-only', () => {
  const { choicesFor, choiceNumber } = choiceHelpers();
  const excerpt = 'Bash command\nCreate empty test file\ntouch /tmp/rct-agents/w1/approval-test.txt\nDo you want to proceed?\n❯ 1. Yes\n  2. Yes, and always allow access to /tmp/rct-agents/w1 from this project\n  3. Yes, and switch to auto mode\n  4. No';
  const q = { agent: 'claude', promptId: 'approval', readable: true, excerpt, choices: [
    { label: 'Yes', key: '1' },
    { label: 'Yes, and always allow access to /tmp/rct-agents/w1 from this project', key: '2' },
    { label: 'Yes, and switch to auto mode', key: '3' },
    { label: 'No', key: 'esc', safe: true },
  ] };
  const offered = choicesFor(q);
  assert.deepEqual(Array.from(offered, (c) => c.key), ['1', 'esc']);
  assert.deepEqual(Array.from(offered, (c, i) => choiceNumber(q, c, i, offered)), [1, 4]);
  assert.equal(offered.findIndex((c, i) => choiceNumber(q, c, i, offered) === 2), -1);
  assert.equal(offered.findIndex((c, i) => choiceNumber(q, c, i, offered) === 3), -1);
  const noRow = { ...q, excerpt: 'Do you want to proceed?\n❯ 1. Yes\nNo, press Escape to cancel' };
  const noRowChoices = choicesFor(noRow);
  assert.equal(choiceNumber(noRow, noRowChoices[1], 1, noRowChoices), null);
  const trust = { ...q, promptId: 'trust', title: 'Trust this folder?', choices: [{ label: 'Yes', key: 'down enter' }, { label: 'No', key: 'esc', safe: true }] };
  assert.equal(choicesFor(trust).length, 0);
  assert.equal(choicesFor({ ...q, choices: [{ label: 'Yes', key: 'down enter' }] }).length, 0);
  assert.equal(choicesFor({ ...q, choices: [{ label: 'Yes, allow all edits during this session', key: '1' }], excerpt: '❯ 1. Yes, allow all edits during this session' }).length, 0);
});

test('a changed front question is identified and announces that nothing was sent', () => {
  const code = source.match(/function fingerprint\(q\) \{[\s\S]*?\n    function safeText/)[0].replace(/\n    function safeText$/, '');
  const helpers = vm.runInNewContext(`(() => { ${code}; return { fingerprint, changedFront, questionChangedMessage, questionChangedState, shouldAnnounceQuestionChange }; })()`);
  const previous = { id: '4:1', pane: 4, kind: 'permission', promptId: 'approval', title: 'Approval', excerpt: '$ pip install old', choices: [{ label: 'Yes', key: 'y' }] };
  const updated = { ...previous, id: '4:2', excerpt: '$ rm -rf new' };
  assert.equal(helpers.changedFront(previous, [updated]), updated);
  assert.equal(helpers.questionChangedMessage(updated), "#4's question changed. Nothing was sent.");
  const state = helpers.questionChangedState(updated, 1000);
  assert.equal(state.message, "#4's question changed. Nothing was sent.");
  assert.equal(state.suppressUntil, 1400);
  assert.equal(helpers.shouldAnnounceQuestionChange(previous, false, undefined), true);
  assert.equal(helpers.shouldAnnounceQuestionChange(previous, true, undefined), false);
  assert.equal(helpers.shouldAnnounceQuestionChange(previous, false, helpers.fingerprint(previous)), false);
  assert.equal(helpers.changedFront(previous, [{ ...previous, pane: 5 }]), null);
});

test('Codex persistent choice only appears when its p key is printed in the excerpt', () => {
  const { choicesFor } = choiceHelpers();
  const choices = [{ label: 'Yes', key: 'y' }, { label: 'Yes, always', key: 'p' }, { label: 'No', key: 'esc' }];
  const noP = { agent: 'codex', readable: true, excerpt: '› 1. Yes (y)\n  2. No (esc)', choices };
  assert.deepEqual(Array.from(choicesFor(noP), (c) => c.key), ['y', 'esc']);
  const withP = { ...noP, excerpt: '› 1. Yes (y)\n  2. Yes, always (p)\n  3. No (esc)' };
  assert.deepEqual(Array.from(choicesFor(withP), (c) => c.key), ['y', 'p', 'esc']);
});

test('truncated commands and trust/login cards without context are not answerable', () => {
  const code = source.match(/function answerContextReady\(q\) \{[\s\S]*?\n    async function refresh/)[0].replace(/\n    async function refresh$/, '');
  const answerContextReady = vm.runInNewContext(`(${code})`);
  assert.equal(answerContextReady({ title: 'Approval', excerpt: '… command', exact: true }), false);
  assert.equal(answerContextReady({ title: 'Trust this folder?', promptId: 'trust', excerpt: 'Trust this folder?', projectRoot: '/work/project' }), false);
  assert.equal(answerContextReady({ title: 'Sign in', kind: 'auth', excerpt: 'Sign in to continue' }), false);
  assert.equal(answerContextReady({ title: 'Sign in', kind: 'auth', excerpt: 'Signed in as dev@example.test' }), true);
  assert.equal(answerContextReady({ title: 'Codex approval', exact: true, excerpt: 'Would you like to run the following command?\n$ npm test' }), true);
  const long = ['Would you like to run the following command?', '$ node huge-script.js', ...Array(20).fill('  command argument')].join('\n');
  assert.equal(answerContextReady({ title: 'Codex approval', exact: true, excerpt: long }), false);
});

test('long choice text is measured after mounting and choices stay hidden until the end', () => {
  const mounted = source.indexOf('surface.body.replaceChildren(root);');
  const measured = source.indexOf('const needsScroll =', mounted);
  assert.ok(mounted >= 0 && measured > mounted);
  assert.match(source, /choiceList\.hidden = true/);
  assert.match(source, /Press ↓ to read it all, then answer\./);
});

test('question identity and keyboard navigation preserve guarded sends', () => {
  assert.match(source, /\[q\.id, q\.pane/);
  assert.match(source, /lastSent\.has\(shown\.id\)/);
  assert.match(source, /api\.answer\(before, choice\.key\)/);
  assert.match(source, /focusables\[next\]\.focus\(\)/);
  assert.match(source, /selectedChoice = \(selectedChoice \+/);
  assert.match(source, /choose\(selectedChoice, q, c\[selectedChoice\]\)/);
});

test('pane actions use renderer-owned references and app shortcuts close the Deck first', () => {
  assert.match(source, /const p = byId\.get\(Number\(id\)\)/);
  assert.match(source, /if \(p\) acknowledge\(p\)/);
  assert.match(source, /if \(appShortcut\) \{ surface\.close\(\); return; \}/);
  assert.match(css, /\.ft-mod-deck \.ft-deck-choice kbd/);
});

test('untrusted content is written with textContent-safe helpers and listed appearance colors', () => {
  assert.match(source, /function safeText\(value\)/);
  assert.doesNotMatch(source, /innerHTML/);
  assert.doesNotMatch(css, /var\(--mono\)|#[0-9a-f]{3,8}\b/i);
});
