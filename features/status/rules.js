// SPDX-License-Identifier: Apache-2.0
// Status from facts and rules, no model. Pure: no timers, no I/O. Contract: build/w1/status-contract.md
'use strict';
const GRACE_MS = 20000; // at rest this long after a task with no report
const QUIET_MS = 120000; // a program that reports nothing: printed nothing this long

const SAYS = {
  working: 'The agent says it is working',
  blocked: 'The agent says it needs an answer',
  done: 'The agent says it is done',
  error: 'The agent says it hit an error',
  idle: 'The agent says it is idle',
};

// facts: { id, atPrompt, agent, proto: {state,text,at}|null, lastOut, expect: {from,at}|null, reportAt }
// -> { state, source: 'agent'|'runcom'|'guess'|'none', at, flag: ''|'stopped-early', why, from, taskAt }
// `at` is since when: the report's time when the program reports, else the last time it printed.
function judge(facts, now, opts = {}) {
  const graceMs = opts.graceMs ?? GRACE_MS;
  const quietMs = opts.quietMs ?? QUIET_MS;
  const { atPrompt, proto, lastOut, expect } = facts;
  const from = (expect && expect.from) || 0;
  const taskAt = (expect && expect.at) || 0;
  const owed = from > 0 && (facts.reportAt || 0) < taskAt; // a task asked for a report and none has come since
  const task = from > 0 ? ` (task from #${from})` : '';
  const out = (state, source, at, why, flagged) => ({ state, source, at: at || 0, flag: flagged ? 'stopped-early' : '', why, from, taskAt });
  const noReport = `#${from} asked for a report and none came. Open the tile to check.`;

  if (atPrompt) { // the program left: whatever it last said no longer holds
    const flagged = owed && now - taskAt >= graceMs;
    return out('prompt', 'runcom', lastOut, flagged ? `Back at the shell prompt; ${noReport}` : `Back at the shell prompt${task}.`, flagged);
  }
  if (proto) {
    const state = SAYS[proto.state] ? proto.state : 'unknown';
    // a "done" from before the task says nothing about the task
    const flagged = owed && (state === 'done' || state === 'idle') && proto.at >= taskAt && now - proto.at >= graceMs;
    return out(state, 'agent', proto.at, flagged ? `The agent is at rest; ${noReport}` : `${SAYS[state] || 'The agent reported something Runcom does not know'}${task}.`, flagged);
  }
  const flagged = owed && now - lastOut >= quietMs && now - taskAt >= quietMs;
  return out('running', flagged ? 'guess' : 'none', lastOut,
    flagged ? `Quiet for a while, so this is a guess; ${noReport}` : `A program is running; Runcom cannot tell how far it is${task}.`, flagged);
}

// Does this text give a task that asks to be reported on? true | false (a task without a report) | null (not a task: keep what stood)
// It sees the text before {driver}, {pane} and {token} are filled in, and also briefs that already have numbers.
function expectsReport(text) {
  const t = typeof text === 'string' ? text.trim() : '';
  // a mention that only forbids it ("do not run runcom msg") asks for nothing
  const asked = t.replace(/\b(?:do not|don't|don\u2019t|never|no need to|without)\s+(?:(?:run|use|call|send|running|using|calling|sending)\s+)?(?:(?:a|any)\s+)?["'`]?runcom\s+msg\b/gi, '');
  if (/\bruncom\s+msg\b/i.test(asked) || asked.includes('{token}')) return true;
  return t.includes('\n') || t.length > 60 ? false : null;
}
module.exports = { judge, expectsReport, GRACE_MS, QUIET_MS };
