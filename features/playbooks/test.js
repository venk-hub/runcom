// SPDX-License-Identifier: Apache-2.0
// "Saved teams": what is kept (node only). The tests with a window are in test-window-*.js.
'use strict';
require('../../scripts/temp-clean');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const m = require('./main');
const { makeStore } = require('../store');
const { job, team } = require('./test-harness');

test('a brief loses report lines, control bytes and secrets, and keeps paths', () => {
  const r = m.cleanBrief('Check /Users/a/Projects/demo2026/reports/final-check-2026.md today.\nWhen done: runcom msg {driver} --from {pane} --token {token} "x"\nAsk pane 12 first.\npassword: hunter2\n\u001b[201~Done\u202e.');
  assert.equal(r.removed.length, 1);
  assert.ok(r.hidden);
  assert.doesNotMatch(r.text, /hunter2|\{token\}|\u001b|\u202e/);
  assert.match(r.text, /\/Users\/a\/Projects\/demo2026\/reports\/final-check-2026\.md/);
  assert.equal(m.cleanBrief('One.\nTwo.').text, 'One.\nTwo.');
});

test('only an agent name is kept, never a command or flags', () => {
  const t = m.cleanTeam(team({ cmd: 'rm x', jobs: [job({ cmd: 'rm x', agent: 'claude --dangerously-skip-permissions', flags: ['-a'] })] })).team;
  assert.doesNotMatch(JSON.stringify(t), /rm x|dangerously|flags|"cmd"/);
  assert.equal(t.jobs[0].agent, '');
  assert.match(m.problem(t), /Claude Code or Codex/);
});

test('saving: every row needs instructions and one lead; a name in use needs the choice; other projects do not clash', () => {
  assert.match(m.saveInto([], m.cleanTeam(team({ jobs: [job({ brief: '' })] })).team).error, /No instructions saved · lead/);
  assert.match(m.saveInto([], m.cleanTeam(team({ jobs: [job(), job({ name: 'b' })] })).team).error, /one lead/);
  const first = m.saveInto([], m.cleanTeam(team()).team);
  const again = m.saveInto(first.teams, m.cleanTeam(team({ name: 'pricing' })).team);
  assert.equal(again.taken.id, first.saved.id);
  assert.equal(again.teams, undefined);
  const replaced = m.saveInto(first.teams, m.cleanTeam(team({ name: 'pricing' })).team, { replaceId: first.saved.id });
  assert.equal(replaced.teams.length, 1);
  assert.equal(m.saveInto(first.teams, m.cleanTeam(team({ projectRoot: '/q' })).team).teams.length, 2);
});

test('a plan file fills the form; broken or empty ones are ignored', () => {
  const p = m.rowsFromPlan(JSON.stringify({ v: 1, title: 'Demo', jobs: [{ id: 'j1', name: 'tester', agent: 'codex', brief: 'Test it.', folder: 'tests/', status: 'done', pane: 4 }] }), '/p');
  assert.equal(p.jobs[0].cwd, '/p');
  assert.equal(p.jobs[0].folder, 'tests/');
  assert.equal(p.jobs[0].lead, true);
  assert.equal('status' in p.jobs[0] || 'pane' in p.jobs[0], false);
  assert.equal(m.rowsFromPlan('{', '/p'), null);
  assert.equal(m.rowsFromPlan('{"v":1,"jobs":[]}', '/p'), null);
});

test('a screen that asks something is recognised; a resting one is not', () => {
  for (const s of ['Trust this folder?', '❯ 1. Yes\n  2. No', 'Overwrite? (y/n)', 'Press Enter to continue', 'Select login method:']) assert.ok(m.asks('claude', s), s);
  for (const s of ['> \n  ? for shortcuts', 'Steps:\n 1. read\n 2. write', 'ready']) assert.equal(m.asks('claude', s), false, s);
});

test('nothing is written until a team is saved, and the file is private', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-store-'));
  const handlers = {};
  m.register({ store: (o) => makeStore(path.join(dir, 'features'), 'playbooks', o), handle: (n, f) => { handlers[n] = f; } });
  assert.deepEqual(handlers.list({ projectRoot: '/p' }), []);
  assert.equal(fs.existsSync(path.join(dir, 'features')), false);
  const changed = handlers.save({ team: team({ jobs: [job({ brief: 'Use API_KEY=abc123 here.' })] }) });
  assert.ok(changed.changed && !changed.saved);
  assert.equal(fs.existsSync(path.join(dir, 'features')), false);
  assert.ok(handlers.save({ team: changed.changed }).saved);
  const file = path.join(dir, 'features', 'playbooks.json');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /abc123/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('review 2: a line with a pane number is kept and flagged; a removed line is shown in full', () => {
  const r = m.cleanBrief('Fix tile 3 on the revenue dashboard.\nCompare pane 2 of the chart.\nThen: runcom msg 4 "done"');
  assert.equal(r.text, 'Fix tile 3 on the revenue dashboard.\nCompare pane 2 of the chart.');
  assert.match(m.cleanTeam(team({ jobs: [job({ brief: r.text + '\nruncom msg 4 "done"' })] })).notes.join(' '), /runcom msg 4 "done"/);
  const plan = m.rowsFromPlan(JSON.stringify({ v: 1, title: 'D', jobs: [{ name: 't', agent: 'codex', brief: 'Test.\nruncom msg 4 ok' }] }), '/p');
  assert.match(plan.notes.join(' '), /runcom msg 4 ok/);
});

test('review 3: too many panes or too long a role name is refused, never cut', () => {
  const many = m.cleanTeam(team({ jobs: Array.from({ length: 30 }, (_, i) => job({ name: `p${i}`, lead: !i })) })).team;
  assert.equal(many.jobs.length, 30);
  assert.match(m.problem(many), /at most 25 panes/);
  const long = 'a'.repeat(45);
  const two = m.cleanTeam(team({ jobs: [job({ name: `${long}1` }), job({ name: `${long}2`, lead: false })] })).team;
  assert.equal(two.jobs[1].name, `${long}2`);
  assert.match(m.problem(two), /40 characters/);
});

test('review 5: zero-width, tag and other invisible characters are stripped, from a plan file too', () => {
  const hidden = 'a\u200b\u200c\u200d\u200e\u200f\u2060\u2064\ufeff\u{e0041}\u{e007f}b';
  assert.equal(m.plain(hidden), 'ab');
  const plan = m.rowsFromPlan(JSON.stringify({ v: 1, title: hidden, jobs: [{ name: hidden, agent: 'codex', brief: hidden }] }), '/p');
  assert.deepEqual([plan.title, plan.jobs[0].name, plan.jobs[0].brief], ['ab', 'ab', 'ab']);
  assert.equal(m.plain('é 漢 🙂\n\tx'), 'é 漢 🙂\n\tx');
});

test('review 8: projects without their own folder (the home folder) do not share a list', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-home-'));
  const handlers = {};
  m.register({ store: (o) => makeStore(dir, 'playbooks', o), handle: (n, f) => { handlers[n] = f; } });
  const home = os.homedir();
  assert.ok(handlers.save({ team: team({ projectRoot: home, project: 'client-a' }) }).saved);
  assert.deepEqual(handlers.list({ projectRoot: home, project: 'client-b' }), []);
  assert.equal(handlers.list({ projectRoot: home, project: 'client-a' }).length, 1);
  assert.ok(handlers.save({ team: team({ projectRoot: home, project: 'client-b' }) }).saved, 'the same name is free in the other project');
  // a project with its own folder is still known by the folder, whatever it is called
  assert.ok(handlers.save({ team: team({ projectRoot: '/p', project: 'one' }) }).saved);
  assert.equal(handlers.list({ projectRoot: '/p', project: 'renamed' }).length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('defect 1: every row gets its own id, also in teams stored with "undefined"', () => {
  const ids = (jobs) => m.cleanTeam(team({ jobs })).team.jobs.map((j) => j.id);
  assert.deepEqual(ids([job(), job({ name: 'b' })]), ['j1', 'j2']);
  assert.deepEqual(ids([job({ id: 'undefined' }), job({ id: 'undefined' })]), ['j1', 'j2']);
  assert.deepEqual(ids([job({ id: 'j2' }), job(), job({ id: 'j2' })]), ['j2', 'j1', 'j3']);
});

test('defect 2: nothing inside a web address is shielded from the secret filter', () => {
  const r = m.cleanBrief('Post to https://hooks.slack.com/' + 'services/T01ABCDEF/B02ABCDEF/abcdEFGH1234abcdEFGH1234\nand read /Users/a/Projects/demo2026/reports/final-check-2026.md');
  assert.doesNotMatch(r.text, /abcdEFGH1234abcdEFGH1234/);
  assert.match(r.text, /\/Users\/a\/Projects\/demo2026\/reports\/final-check-2026\.md/);
});

test('defect 3: a bearer token goes too', () => {
  const r = m.cleanBrief('Header Authorization: Bearer tok9876543210abcdef\nauth = Basic dXNlcjpwYXNzd29yZA==\nBasic checks only.');
  assert.doesNotMatch(r.text, /tok9876543210abcdef|dXNlcjpwYXNzd29yZA/);
  assert.match(r.text, /Basic checks only\./);
  assert.ok(r.hidden);
});

test('N1: variation selectors and other characters that draw nothing are stripped', () => {
  assert.equal(m.plain('a\ufe00\ufe0f\u{e0100}\u{e01ef}\u00ad\u180e\u3164b'), 'ab');
});

test('N3: a role name that is too long is named', () => {
  const t = m.cleanTeam(team({ jobs: [job(), job({ name: 'the-analyst-who-checks-every-single-number', lead: false })] })).team;
  assert.match(m.problem(t), /“the-analyst-who-checks-every-single-number”/);
});

test('review B2 and E: an Authorization value is hidden whatever it looks like; ordinary words after Basic or Bearer stay', () => {
  for (const [line, secret] of [['Authorization: Basic dXNlcjpwYXNz', 'dXNlcjpwYXNz'], ['Authorization: Bearer AbCdEfGhIjKlMnOp', 'AbCdEfGhIjKlMnOp'],
    ['authorization: bearer abc123def456ghi789', 'abc123def456ghi789'], ['AUTHORIZATION: BEARER abc123def456', 'abc123def456'],
    ['curl -H "Authorization: token ghAbCdEfGh"', 'ghAbCdEfGh'], ['send bearer abc123def456ghi789', 'abc123def456ghi789'], ['Use Bearer AbCdEfGhIjKlMnOp', 'AbCdEfGhIjKlMnOp']]) {
    const once = m.cleanBrief(line);
    assert.doesNotMatch(once.text, new RegExp(secret), line);
    assert.equal(m.cleanBrief(once.text).text, once.text, `cleaning twice: ${line}`);
  }
  for (const line of ['Basic input/output checks first.', 'Basic front-end/back-end review.', 'Basic understanding of bearer instruments.', 'Do a Basic regression pass.']) {
    assert.equal(m.cleanBrief(line).text, line);
  }
});
