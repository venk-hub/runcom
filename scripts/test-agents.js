#!/usr/bin/env node
// Tests for bin/agents.js, the table of what Runcom knows about each coding agent. Plain Node, no app, no agent:
// node scripts/test-agents.js. The screens below are what Codex 0.179.0 really showed (read with runcom read in a
// hidden test instance on 20 Dec 2026); they are the evidence for the patterns, so a change to a pattern must keep
// these passing.
'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const ag = require('../bin/agents');

const TRUST = `
  Folder access
  /private/tmp/work/t1

  Trust this folder? Codex can read, edit, and run files here, subject to your
  permission settings. Folder settings can run code automatically, even without a
  model request. Continue only if you trust these files. Your trust decision will be
  saved.

› 1. Trust and continue
  2. Back to Agent Command Center

  enter continue · esc back · ⌃c quit
`;
const APPROVAL = `
    ▸ Running mkdir -p /Users/x/probe && printf 'outside' > /Users/x/probe/note.txt

  Would you like to run the following command?

  Environment: local

  Reason: The sandbox limits writes under /Users/x. Allow creating the requested directory?

  $ mkdir -p /Users/x/probe && printf 'outside' > /Users/x/probe/note.txt

› 1. Yes, proceed (y)
  2. Yes, and don't ask again for commands that start with \`mkdir -p\` (p)
  3. No, and tell Codex what to do differently (esc)

  Press enter to confirm or esc to cancel
`;
const IDLE = `
▸ Worked for 9s • 4:42 PM

• Created and verified hello.txt. Sent the result to runcom pane 1.

› Ask Codex to do anything

  GPT-6.3-Astra low · /private/tmp/work/t1 · Create hello.txt file
  ← for agents · ? for shortcuts
`;

test('agentOf: names, paths, command lines, a login-shell dash; unknown programs are ""', () => {
  assert.equal(ag.agentOf('codex'), 'codex');
  assert.equal(ag.agentOf('Codex'), 'codex');
  assert.equal(ag.agentOf('/Users/x/.npm-global/bin/codex --yolo'), 'codex');
  assert.equal(ag.agentOf('claude'), 'claude');
  assert.equal(ag.agentOf('zsh'), '');
  assert.equal(ag.agentOf('node'), '');
  assert.equal(ag.agentOf(''), '');
  assert.equal(ag.agentOf(undefined), '');
});

test('promptOn: the start-up trust question and an approval question are recognised; an idle screen is not', () => {
  assert.equal(ag.promptOn('codex', TRUST).id, 'trust');
  assert.equal(ag.promptOn('codex', TRUST).answers.trust, 'enter');
  assert.equal(ag.promptOn('codex', APPROVAL).id, 'approval');
  assert.equal(ag.promptOn('codex', APPROVAL).answers.yes, 'y');
  assert.equal(ag.promptOn('codex', IDLE), null);
  assert.equal(ag.promptOn('codex', ''), null);
  assert.equal(ag.promptOn('nonesuch', TRUST), null);
});

test('promptOn: a question that was answered and has scrolled far up is not seen again', () => {
  const later = TRUST + '\n' + Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n') + '\n' + IDLE;
  assert.equal(ag.promptOn('codex', later), null);
});

test('firstCharProblem: "!" is a shell command and "/" a slash command for Codex and Claude Code; ordinary text is not flagged', () => {
  assert.match(ag.firstCharProblem('codex', '!echo hi'), /shell command/);
  assert.match(ag.firstCharProblem('codex', '  \n!echo hi'), /shell command/);
  assert.match(ag.firstCharProblem('claude', '!ls'), /shell command/);
  assert.equal(ag.firstCharProblem('codex', 'Task: do it'), '');
  assert.match(ag.firstCharProblem('codex', '/private/tmp/x.txt must exist'), /slash command/);
  assert.match(ag.firstCharProblem('claude', '  /compact now'), /slash command/);
  assert.equal(ag.firstCharProblem('claude', 'Task: see /private/tmp/x.txt'), '');
  assert.equal(ag.firstCharProblem('codex', 'what is 2 + 2 !'), '');
  assert.equal(ag.firstCharProblem('zsh', '!!'), '');
  assert.equal(ag.firstCharProblem('codex', ''), '');
});

test('isFooter: Codex\'s own footer is not a question; a real question line is not a footer', () => {
  assert.equal(ag.isFooter('codex', '← for agents · ? for shortcuts'), true);
  assert.equal(ag.isFooter('codex', 'tab to queue message'), true);
  assert.equal(ag.isFooter('codex', 'Would you like to run the following command?'), false);
  assert.equal(ag.isFooter('', '? for shortcuts'), false);
});

test('reportsState: Codex from 0.163.0, Claude Code from 2.1.295; unknown text is null', () => {
  assert.equal(ag.reportsState('codex', 'codex-cli 0.179.0'), true);
  assert.equal(ag.reportsState('codex', 'codex-cli 0.163.0'), true);
  assert.equal(ag.reportsState('codex', 'codex-cli 0.162.9'), false);
  assert.equal(ag.reportsState('codex', 'codex-cli 1.0.0'), true);
  assert.equal(ag.reportsState('claude', '2.1.294 (Claude Code)'), false);
  assert.equal(ag.reportsState('claude', '2.1.295 (Claude Code)'), true);
  assert.equal(ag.reportsState('codex', 'no version here'), null);
});

test('interactiveCommand: unattended by default (never ask, workspace only); --ask drops it; a model is passed', () => {
  assert.equal(ag.interactiveCommand('codex'), 'codex -a never -s workspace-write');
  assert.equal(ag.interactiveCommand('codex', { unattended: false }), 'codex');
  assert.equal(ag.interactiveCommand('codex', { model: 'gpt-x' }), 'codex -m gpt-x -a never -s workspace-write');
  assert.equal(ag.interactiveCommand('claude'), 'claude');
  assert.equal(ag.interactiveCommand('claude', { model: 'sonnet' }), 'claude --model sonnet');
  assert.throws(() => ag.interactiveCommand('vim'), /does not know how to start "vim"/);
});

test('execCommand: no screen. The task is read from a file, the answer goes to a file, odd paths are quoted', () => {
  const c = ag.execCommand('codex', { task: '/tmp/a b/task.txt', out: '/tmp/a b/answer.txt', cwd: '/work/x' });
  assert.equal(c.line, "codex exec -s workspace-write --skip-git-repo-check -C /work/x -o '/tmp/a b/answer.txt' - < '/tmp/a b/task.txt'");
  const ask = ag.execCommand('codex', { task: '/t', out: '/o', unattended: false });
  assert.ok(!/-s workspace-write/.test(ask.line));
  const cl = ag.execCommand('claude', { task: '/t', out: '/o', model: 'haiku' });
  assert.equal(cl.line, 'claude -p --model haiku < /t > /o');
  const evil = ag.execCommand('codex', { task: "/t/$(touch PWNED)'`x`", out: '/o' });
  assert.ok(evil.line.includes(`'/t/$(touch PWNED)'\\''\`x\`'`), evil.line);
  assert.throws(() => ag.execCommand('vim', { task: '/t', out: '/o' }), /does not know how to run/);
});

test('the exit codes of send and start are written down in runcom help, runcom brief and the README, and the changelog says send can exit 5', () => {
  const { execFileSync } = require('child_process');
  const fs = require('fs');
  const path = require('path');
  const cli = path.join(__dirname, '..', 'bin', 'gridterm.js');
  const help = execFileSync(process.execPath, [cli, 'help'], { encoding: 'utf8' });
  const brief = execFileSync(process.execPath, [cli, 'brief'], { encoding: 'utf8' });
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  const changelog = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
  for (const [name, text] of [['help', help], ['README', readme]]) {
    assert.match(text, /unconfirmed/, name);
    assert.match(text, /closed/, name);
    assert.match(text, /unreported/, name);
    assert.match(text, /5/, name);
  }
  assert.match(help, /Exit 0 sent .*5 typed but not confirmed/s);
  for (const [name, text] of [['help', help], ['brief', brief], ['README', readme]]) assert.match(text, /NOT SENT/, name);
  assert.match(help, /Exit 0 the agent has started working .*1 refused or bad usage; 2 not ready.*3 it asks a question.*4 it did not start.*5 the\s+task was typed/s);
  assert.match(brief, /Exit codes: send 0 sent, 5 not sure it arrived \(unconfirmed; closed; unreported/);
  assert.match(brief, /start 0 working, 2 not ready, 3 asks something it will not answer, 4 did not start, 5 task\s+typed but no reaction/);
  assert.match(readme, /`runcom start` exits with 0 when the agent has started working.*2 when the agent was not ready.*3 when it asks something.*4 when it did not start.*5 when the task was typed/s);
  assert.match(changelog, /`runcom send` can now exit 5 where it used to exit 0/);
});
