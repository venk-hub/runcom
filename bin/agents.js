// SPDX-License-Identifier: Apache-2.0
// What Runcom knows about each coding agent, in one place: how to start it so it can work on its own in a folder,
// which prompts it shows at start and what is safe to answer, how to run it without a screen at all, and which
// first characters of a brief it takes as commands. Used by the runcom command (start, send, wait) and by the
// control server (control.js). Nothing here talks to the network or to an agent: it is only a table and a few
// pure functions, so it can be tested without one. Every entry says what was seen with which version, and what was not.
'use strict';

// A prompt is a question the agent asks of the person, on the screen, not in the conversation.
//   match: a line of the screen that identifies it. keys: what to press for each answer. safe: the answer that
//   does least (the one `runcom start` presses for you only when you allowed it). Never guessed: if the screen
//   does not match, the tool reports "blocked" and leaves the pane alone.
const AGENTS = {
  codex: {
    label: 'Codex',
    bin: 'codex',
    // Seen with Codex 0.179.0 (read from the screen, 20 Dec 2026). It reports working / blocked / done over OSC 7501
    // from 0.163.0 (its release notes), including a "blocked" state with the text "permission" for the start-up
    // trust prompt and for every approval question.
    reports: [0, 163, 0],
    // codex -a never -s workspace-write: never stop to ask (a command that needs more than the folder fails, and the
    // model is told), and only the working folder, /tmp and $TMPDIR may be written. Tested with 0.179.0.
    unattended: ['-a', 'never', '-s', 'workspace-write'],
    modelFlag: '-m',
    prompts: [
      { id: 'trust', match: /Trust this folder\?/i, what: 'Codex asks whether it may read, edit and run files in this folder',
        answers: { trust: 'enter', 'not now': 'esc' }, safe: 'trust', needsAllow: true },
      { id: 'approval', match: /Would you like to run the following command\?|Do you want to approve|Would you like to make the following edits/i,
        what: 'Codex asks to run a command, or to edit files, outside what its sandbox allows', answers: { yes: 'y', 'yes, always for this command': 'p', no: 'esc' }, safe: 'no', needsAllow: true },
    ],
    // First characters of a brief that Codex does not take as plain text (tested: "!" runs the rest of the line as a
    // shell command on the person's own shell, outside the sandbox; the task is never started).
    firstChar: { '!': 'Codex runs a line that starts with "!" as a shell command, not as a task', '/': 'Codex treats a line that starts with "/" as a slash command and opens its command list: Enter would pick a suggestion instead of sending the text' },
    // Lines of Codex's own footer that look like a question but are not one ("? for shortcuts").
    footers: [/\? for shortcuts/i, /tab to queue message/i, /for agents/i],
    // A task run with no screen: the prompt goes in on stdin, the final answer comes back in a file, the exit code is
    // the agent's own. --skip-git-repo-check: works in a folder that is not a git repository (tested).
    exec: (o) => ['codex', 'exec', ...(o.model ? ['-m', o.model] : []), ...(o.unattended === false ? [] : ['-s', 'workspace-write']), '--skip-git-repo-check', ...(o.cwd ? ['-C', o.cwd] : []), '-o', o.out, '-'],
    execNote: 'codex exec refuses approval questions at once (the model is told it may not do that), so a task that needs more than its folder fails instead of stalling',
    resume: 'codex resume --last',
  },
  claude: {
    label: 'Claude Code',
    bin: 'claude',
    reports: [2, 1, 295],
    unattended: [],
    modelFlag: '--model',
    prompts: [
      // Not seen on this Mac in this work (the folders used were already trusted): matched on its wording as
      // Claude Code's docs give it. If the screen does not match, nothing is pressed.
      { id: 'trust', match: /Do you trust the files in this folder\?|Do you trust the contents of this directory\?/i, what: 'Claude Code asks whether it may work in this folder',
        answers: { yes: 'enter', no: 'esc' }, safe: 'yes', needsAllow: true },
    ],
    firstChar: { '!': 'Claude Code runs a line that starts with "!" as a shell command, not as a task', '/': 'Claude Code treats a line that starts with "/" as a slash command and opens its command list: Enter would pick a suggestion instead of sending the text' },
    footers: [/\? for shortcuts/i, /shift\+tab to cycle/i, /esc to interrupt/i],
    // claude -p "<task>" prints the answer and exits; the task comes on stdin.
    exec: (o) => ['claude', '-p', ...(o.model ? ['--model', o.model] : [])],
    execNote: 'claude -p runs one task and prints the answer',
    resume: 'claude --continue',
  },
};

// 'codex', 'Codex', '-codex', a path, or a command line that starts with one of them → the table key, or ''.
function agentOf(name) {
  const w = String(name || '').trim().split(/\s+/)[0] || '';
  const base = w.replace(/^-/, '').replace(/^.*\//, '').toLowerCase();
  return AGENTS[base] ? base : '';
}

// Which known prompt does this screen show? → { id, what, answers, safe, needsAllow } or null.
// Looks at the last 30 lines only, so a prompt that has been answered and scrolled up is not seen again.
function promptOn(agent, screen) {
  const a = AGENTS[agent];
  if (!a) return null;
  const tail = String(screen || '').split('\n').slice(-30).join('\n');
  const hit = a.prompts.find((p) => p.match.test(tail));
  return hit ? { id: hit.id, what: hit.what, answers: hit.answers, safe: hit.safe, needsAllow: hit.needsAllow } : null;
}

// Would this text, typed into the agent, be taken as something other than a task? → a sentence, or ''.
function firstCharProblem(agent, text) {
  const a = AGENTS[agent];
  if (!a) return '';
  const c = String(text || '').replace(/^\s+/, '')[0];
  return (c && a.firstChar[c]) || '';
}

// A screen line that is part of the agent's own footer, not a question.
function isFooter(agent, line) {
  const a = AGENTS[agent];
  return !!a && a.footers.some((re) => re.test(line));
}

// Is this agent's version one that reports its state? `text` is anything with a version in it ("codex-cli 0.179.0").
function reportsState(agent, text) {
  const a = AGENTS[agent];
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text || ''));
  if (!a || !m) return null; // unknown
  const v = [Number(m[1]), Number(m[2]), Number(m[3])];
  for (let i = 0; i < 3; i++) { if (v[i] !== a.reports[i]) return v[i] > a.reports[i]; }
  return true;
}

const shq = (w) => (/^[\w@%+=:,./~-]+$/.test(w) ? w : `'${String(w).replace(/'/g, `'\\''`)}'`);

// The command line that starts the agent in a pane that is at a shell prompt (interactive: a screen, a conversation).
function interactiveCommand(agent, { unattended = true, model } = {}) {
  const a = AGENTS[agent];
  if (!a) throw new Error(`runcom does not know how to start "${agent}" (it knows: ${Object.keys(AGENTS).join(', ')}). Start it yourself: runcom send <pane> <command>`);
  return [a.bin, ...(model ? [a.modelFlag, model] : []), ...(unattended ? a.unattended : [])].map(shq).join(' ');
}

// The one-line shell command for a task run with no screen. `task` is a file holding the brief, `out` a file for the
// agent's last message. Returns { line, note }.
function execCommand(agent, { task, out, cwd, unattended = true, model }) {
  const a = AGENTS[agent];
  if (!a) throw new Error(`runcom does not know how to run "${agent}" without a screen (it knows: ${Object.keys(AGENTS).join(', ')})`);
  const argv = a.exec({ out, cwd, unattended, model });
  // claude -p prints its answer to stdout; the others write it to the file. Both are read by the caller.
  const line = argv.map(shq).join(' ') + ` < ${shq(task)}` + (agent === 'claude' ? ` > ${shq(out)}` : '');
  return { line, note: a.execNote };
}

module.exports = { AGENTS, agentOf, promptOn, firstCharProblem, isFooter, reportsState, interactiveCommand, execCommand, shq };
