// SPDX-License-Identifier: Apache-2.0
'use strict';
// Park: when an agent may be ended, and the words for when not. Pure. Anything not known for certain refuses.

const REFUSALS = {
  'not-claude': 'only Claude Code can be parked',
  'no-conversation': 'its conversation is not saved or cannot be identified for certain, so it could not be woken',
  working: 'it is still working',
  waiting: 'it is waiting for your answer',
  'unknown-state': 'cannot tell whether it has finished',
  'busy-children': 'a background command is still running under it',
  draft: 'there is unsent text in its input box',
  'no-input-box': 'cannot see its input box, so there may be unsent text',
  'already-parked': 'it is already parked',
  'not-parked': 'it is not parked',
  'not-yours': 'a tile may only park or wake tiles it opened',
  'did-not-exit': 'the agent has not ended yet; if it does, the tile will be parked',
  gone: 'that tile or its agent is no longer there',
};

// rows: the screen as renderer.js "cells" gives it: [{ text: [one string per column], dim: '0101…', inverse: '0101…' }].
// Claude Code's input box lies between two horizontal rules and starts with "❯" ("!" in shell mode). Its placeholder
// and suggestions are dim; typed text is not. -> { found, text }
const RULE = /^\s*[╭╰]?[─━]{8,}/;
function draftOf(rows) {
  const line = (r) => r.text.join('');
  for (let i = (rows || []).length - 1; i > 0; i--) {
    const m = /^(\s*(?:[│|]\s*)?)([❯>!])/.exec(line(rows[i]));
    if (!m || !RULE.test(line(rows[i - 1]))) continue;
    let text = m[2] === '!' ? '!' : '';
    let from = m[0].length;
    for (let y = i; y < rows.length; y++, from = 0) {
      const r = rows[y];
      if (y > i && RULE.test(line(r))) return { found: true, text: text.replace(/\s+/g, ' ').trim() };
      const dimAfter = (x) => { for (let n = x + 1; n < r.text.length; n++) if (r.text[n].trim()) return r.dim[n] === '1'; return false; };
      for (let x = y === i ? from : 0; x < r.text.length; x++) {
        const c = r.text[x];
        // (a drawn cursor over the first letter of a placeholder is inverse, not dim)
        if (!c.trim()) { text += ' '; continue; }
        if (c === '│' || r.dim[x] === '1' || (r.inverse[x] === '1' && dimAfter(x))) continue;
        text += c;
      }
      text += ' ';
    }
    return { found: false, text: '' }; // no closing rule: not a whole box
  }
  return { found: false, text: '' };
}

// facts: control.js person.agentFacts. draft: draftOf(). -> a code, or '' when it may be parked.
function check(facts, draft) {
  const f = facts || {};
  if (f.agent !== 'claude') return 'not-claude';
  if (!f.conv || f.conv.how !== 'live' || !f.saved || !f.pid || !f.start) return 'no-conversation';
  if (f.sessionStatus === 'waiting' || f.waitingFor || f.reported === 'blocked') return 'waiting';
  // Claude's own "shell" first: Runcom reports "working: 1 shell still running" then, which would hide the real reason.
  if (f.sessionStatus === 'shell' && !f.typing) return 'busy-children';
  if (f.sessionStatus === 'busy' || f.reported === 'working' || f.typing) return 'working';
  if (f.sessionStatus !== 'idle' || (f.reported !== 'done' && f.reported !== 'idle')) return 'unknown-state';
  if (draft !== undefined) {
    if (!draft || !draft.found) return 'no-input-box';
    if (draft.text) return 'draft';
  }
  return '';
}

module.exports = { REFUSALS, check, draftOf };
