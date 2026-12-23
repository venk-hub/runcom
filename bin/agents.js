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
      // Seen with Claude Code 2.1.353 on this Mac (20 Dec 2026, scripts/fixtures/agents/claude-trust.txt): "Trust this folder?" with
      // "❯ No, exit" HIGHLIGHTED and "Yes, I trust this folder" below it, so Enter alone means NO. The key to answer yes is not a
      // fixed key but "move the highlight to the Yes line, then Enter": keysFor() reads the screen for it (verified: down, enter).
      // The old wording is kept in case an older version shows it.
      { id: 'trust', match: /Trust this folder\?|Do you trust the files in this folder\?|Do you trust the contents of this directory\?/i, what: 'Claude Code asks whether it may work in this folder',
        options: { yes: /Yes, I trust|Yes, proceed/i, no: /No, exit/i }, answers: { yes: ['(select)', 'enter'], no: ['esc'] }, safe: 'yes', needsAllow: true },
      // Seen with 2.1.353: "Do you want to proceed?" with "❯ 1. Yes" highlighted, "2. Yes, and always allow ...", "3. ... auto mode",
      // "4. No", and "esc to cancel" (esc: "Interrupted · What should Claude do instead?"; verified). Enter on the default is Yes.
      { id: 'approval', match: /Do you want to (?:proceed|make this edit|create|overwrite|allow)[^\n]*\?/i, what: 'Claude Code asks to run a command or change a file',
        options: { yes: /^\s*1\.\s*Yes\b/i, no: /^\s*\d\.\s*No\b/i }, answers: { yes: ['(select)', 'enter'], no: ['esc'] }, safe: 'no', needsAllow: true },
    ],
    firstChar: { '!': 'Claude Code runs a line that starts with "!" as a shell command, not as a task', '/': 'Claude Code treats a line that starts with "/" as a slash command and opens its command list: Enter would pick a suggestion instead of sending the text' },
    // Claude Code 2.1.353's footer lines: "⏵⏵ auto mode on (shift+tab to cycle) · ← for agents", "⏸ manual mode on · esc to interrupt", an advisor notice.
    footers: [/\? for shortcuts/i, /shift\+tab to cycle/i, /esc to interrupt/i, /(?:auto|manual|plan) mode on/i, /accept edits on/i, /for agents/i, /Advisor is deprecated/i],
    // claude -p "<task>" prints the answer and exits; the task comes on stdin.
    exec: (o) => ['claude', '-p', ...(o.model ? ['--model', o.model] : [])],
    execNote: 'claude -p runs one task and prints the answer',
    resume: 'claude --continue',
  },
};

// Which agent is this? From the process name AND the command line, however it is named or launched. Real examples (20 Dec 2026,
// scripts/fixtures/agents/process-names.json): Claude Code 2.1.353 is a process named "claude.exe" (the native binary
// .../@anthropic-ai/claude-code/bin/claude.exe) whose command line reads "claude --model sonnet"; Codex 0.179.0 is "codex" run from
// .../@openai/codex-darwin-arm64/vendor/.../bin/codex. Also handled: a versioned or platform-suffixed binary (claude-2.1.353,
// codex-aarch64-apple-darwin), a launcher script (claude.sh, codex.js), node or another interpreter running the CLI, a wrapper
// (env, sudo, nohup, npx, bash script). A program that merely MENTIONS the word (vim ~/notes/claude/todo, less claude.log) is not one.
const WRAPPERS = new Set(['node', 'nodejs', 'bun', 'deno', 'env', 'sudo', 'nohup', 'time', 'exec', 'npx', 'bunx', 'pnpm', 'yarn', 'sh', 'bash', 'zsh', 'dash', 'caffeinate', 'arch', 'command']);
const stem = (w) => String(w || '').replace(/^-/, '').replace(/^.*\//, '').toLowerCase().replace(/\.(?:exe|sh|js|mjs|cjs|bin|app)$/, '');
function nameHit(w) {
  const s = stem(w);
  for (const k of Object.keys(AGENTS)) {
    if (s === k || new RegExp(`^${k}[-_.@]`).test(s)) return k; // claude, claude-2.1.353, claude-code, codex-aarch64-apple-darwin
  }
  return '';
}
function pathHit(text) {
  if (/(?:^|\/)@anthropic-ai\/claude-code(?:\/|$)|(?:^|\/)claude-code\/(?:cli|bin)|\/claude\/versions\/[\w.-]+(?:\s|$)/i.test(text)) return 'claude';
  if (/(?:^|\/)@openai\/codex(?:[-\w]*)\/|\/codex-(?:darwin|linux)-[\w]+\/vendor\//i.test(text)) return 'codex';
  return '';
}
function agentOf(name, cmd) {
  const proc = String(name || '').trim();
  const line = String(cmd == null ? '' : cmd).trim();
  const words = (s) => s.split(/\s+/).filter(Boolean);
  // 1. the process name itself ("claude.exe", "codex")
  const byName = nameHit(words(proc)[0]);
  if (byName) return byName;
  // 2. the command line: the program, or the program a wrapper runs (skipping options and VAR=value words)
  for (const text of [proc, line]) {
    const ws = words(text);
    for (let i = 0; i < Math.min(ws.length, 6); i++) {
      const w = ws[i];
      if (/^-/.test(w) && i > 0) continue;
      if (/^\w+=/.test(w)) continue;
      const hit = nameHit(w);
      if (hit) return hit;
      if (i === 0 || !WRAPPERS.has(stem(ws[i - 1]))) { if (!WRAPPERS.has(stem(w))) break; }
    }
  }
  // 3. a path that names the program's package, whatever runs it (node .../@anthropic-ai/claude-code/cli.js)
  return pathHit(`${proc} ${line}`);
}

// ----- Reading a question's options off the screen -----
const FOOTER_LINE = /enter to confirm|esc to cancel|tab to amend|press enter to confirm|enter continue|esc back/i;
const MARKER = /^\s*[❯›>]\s?/;
// The option lines of a question: the block of non-blank lines just above its key-hint footer line (and below the question).
function optionLines(lines, questionRe) {
  let foot = -1;
  lines.forEach((l, i) => { if (FOOTER_LINE.test(l)) foot = i; });
  if (foot < 0) return [];
  const out = [];
  let k = foot - 1;
  while (k >= 0 && !lines[k].trim()) k--;
  for (; k >= 0 && lines[k].trim() && !questionRe.test(lines[k]) && !/^[─╌━]+$/.test(lines[k].trim()); k--) out.unshift(lines[k]);
  return out;
}
// Concrete keys for one answer of a prompt on THIS screen, or null when they can't be told. '(select)' means "move the highlight
// to the option that is that answer": the highlighted option is the one with the marker (❯ or ›), so on Claude Code's trust
// question ("❯ No, exit" highlighted, "Yes, I trust this folder" below) yes is down, enter, and never plain enter (which is No).
function keysFor(def, screen, answer) {
  const keys = def.answers[answer];
  if (keys === undefined) return null;
  const list = [].concat(keys);
  if (!list.includes('(select)')) return list;
  const lines = String(screen || '').split('\n').slice(-30);
  const opts = optionLines(lines, def.match);
  const cur = opts.findIndex((l) => MARKER.test(l));
  const want = def.options && def.options[answer] ? opts.findIndex((l) => def.options[answer].test(l.replace(MARKER, ''))) : -1;
  if (cur < 0 || want < 0) return null;
  const move = want > cur ? Array(want - cur).fill('down') : Array(cur - want).fill('up');
  return list.flatMap((k) => (k === '(select)' ? move : [k]));
}

// Which known prompt does this screen show? → { id, what, answers, safe, needsAllow } or null. `answers` maps each answer to the
// exact keys to press, as text ("down enter"); an answer whose keys can't be read off this screen is left out.
// Looks at the last 30 lines only, so a prompt that has been answered and scrolled up is not seen again.
function promptOn(agent, screen) {
  const a = AGENTS[agent];
  if (!a) return null;
  const tail = String(screen || '').split('\n').slice(-30).join('\n');
  const hit = a.prompts.find((p) => p.match.test(tail));
  if (!hit) return null;
  const answers = {};
  for (const k of Object.keys(hit.answers)) { const ks = keysFor(hit, screen, k); if (ks) answers[k] = ks.join(' '); }
  return { id: hit.id, what: hit.what, answers, safe: hit.safe, needsAllow: hit.needsAllow };
}
const questionOf = promptOn;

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

module.exports = { AGENTS, agentOf, promptOn, questionOf, keysFor, firstCharProblem, isFooter, reportsState, interactiveCommand, execCommand, shq };
