// SPDX-License-Identifier: Apache-2.0
// "Questions": the one list of what is waiting for the person. No second detector: which panes are waiting comes from
// the window's own rule (waitingPanes in renderer.js), and which prompt is on the screen from bin/agents.js promptOn.
// Pure functions only.
'use strict';
const { AGENTS, agentOf, promptOn, isFooter } = require('../bin/agents');

// Which agent runs in a pane: from its process name and its command line (Claude Code's process is "claude.exe").
const agentIn = (proc, cmd) => agentOf(proc, cmd);

// The top rule of the box an agent draws round a question (at the left edge; a command inside the box is indented).
const BOX_TOP = /^[\u2500\u2501]{10,}\s*$/;

// The last line of a question's choice list: a numbered Yes or No, or the line saying which keys pick.
const UNDER_CHOICES = /^\s*(?:[\u276f\u203a>]\s*)?\d\.\s+(?:Yes|No)\b|press enter to confirm|esc to cancel/i;

// What the screen shows of one recognised question, or null when it cannot be read whole.
// screen: as much of the pane as there is (200 lines is what the callers read), so that a tall box is not cut.
// excerpt: the prompt as shown, from its box (Claude Code puts the command ABOVE its question), else from the line that
// identified it, to the bottom. Two different commands must never give the same excerpt.
// choices[].key: key names as `runcom key` takes them, space-separated when more than one ("down enter").
// choices[].safe: the choice that grants nothing (Esc). Not a recommendation.
// exact: it names the very thing asked (today: a Codex approval that shows the command), so a rule may be made of it.
function fromScreen(agent, screen) {
  const found = promptOn(agent, screen);
  if (!found) return null;
  const def = AGENTS[agent].prompts.find((p) => p.id === found.id);
  // an answer whose keys cannot be read off this screen is left out by promptOn: then nothing is offered
  if (Object.keys(found.answers).length !== Object.keys(def.answers).length) return null;
  const lines = String(screen || '').split('\n');
  const asks = [];
  lines.forEach((l, i) => { if (def.match.test(l)) asks.push(i); });
  if (!asks.length) return null;
  const at = asks[asks.length - 1];
  // two lines that look like the question anywhere in what was read: a command that quotes it would hide what stands above
  if (asks.length > 1) return null;
  let from = -1;
  for (let i = at - 1; i >= 0; i--) if (BOX_TOP.test(lines[i])) { from = i; break; }
  if (from < 0) { if (agent === 'claude') return null; from = at; }
  // A footer is a footer by where it is: at the very end, set apart by a blank line, under the list of choices. The same
  // words anywhere else are part of the command ("# for agents"), and a line left out is a command nobody sees.
  const shown = lines.slice(from).map((l) => l.replace(/\s+$/, ''));
  while (shown.length && !shown[shown.length - 1]) shown.pop();
  let cut = shown.length;
  while (cut && isFooter(agent, shown[cut - 1])) cut--;
  let above = cut;
  while (above && !shown[above - 1]) above--;
  if (above < cut && UNDER_CHOICES.test(shown[above - 1] || '')) shown.length = cut;
  const excerpt = shown.filter((l) => l.trim()).join('\n');
  // Claude Code numbers its options: yes is the digit printed beside it (the lead's ruling: a printed digit or Esc only).
  // That the number picks the option at once has NOT been checked against a live Claude Code.
  const answers = { ...found.answers };
  if (agent === 'claude' && found.id === 'approval') {
    const yes = lines.slice(at).map((l) => l.replace(/^\s*[\u276f\u203a>]\s?/, '')).find((l) => def.options.yes.test(l));
    if (yes) answers.yes = yes.trim()[0];
  }
  return {
    promptId: found.id,
    title: found.what,
    choices: Object.entries(answers).map(([label, key]) => ({ label, key, safe: key === 'esc' })),
    excerpt,
    // only Codex, and only a command shown under its own question (not one in the history above)
    exact: agent === 'codex' && found.id === 'approval' && /^\s*\$ \S/m.test(lines.slice(at).join('\n')),
  };
}

// rows: [{ pane, name, project, projectRoot, tab, proc, cmd, state: 'needs_input'|'failed', blocked, reportKind, text, since, screen }]
// -> [{ id, pane, name, project, projectRoot, tab, agent, kind, title, text, promptId, choices, excerpt, exact, readable, since }]
// readable false: the choices could not be read, so the only thing to offer is "Open the tile".
function build(rows) {
  return (rows || []).map((r) => {
    const agent = agentIn(r.proc, r.cmd);
    // Choices only for a program that says it is blocked on a permission (a bell, a note or a "question" is never guessed at).
    const q = r.state === 'needs_input' && r.blocked && r.reportKind !== 'question' && r.reportKind !== 'auth' && agent ? fromScreen(agent, r.screen) : null;
    const kind = r.state === 'failed' ? 'failed' : !r.blocked ? 'notice' : r.reportKind || (q ? 'permission' : 'question');
    return {
      id: `${r.pane}:${r.since}`, jid: r.jid || '', run: r.run || 0, pane: r.pane, name: r.name || '', project: r.project || '', projectRoot: r.projectRoot || '', tab: r.tab || '', agent,
      kind, title: q ? q.title : kind === 'failed' ? 'Something failed' : 'Waiting for you', text: r.text || '',
      promptId: q ? q.promptId : '', choices: q ? q.choices : [], excerpt: q ? q.excerpt : '', exact: !!(q && q.exact), readable: !!q, since: r.since,
    };
  });
}

module.exports = { build, fromScreen, agentIn };
