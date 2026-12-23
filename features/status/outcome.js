// SPDX-License-Identifier: Apache-2.0
// A06: what happened to a send. Pure.
'use strict';
const TOOK = ['working', 'blocked', 'done', 'error']; // the program reacted

// { result: what control.js type() returned, enter, agent, atPrompt, stillInInput } -> 'delivered' | 'typed' | 'unknown'
function outcome(f) {
  const result = String(f.result);
  if (result === 'closed' || result.startsWith('cooked:')) return 'unknown'; // first: 'cooked' typed nothing
  if (f.enter === false) return 'typed';
  if (TOOK.includes(result)) return 'delivered';
  if (result === 'typed' && f.atPrompt) return 'delivered'; // a shell runs the line on Enter
  if (['unconfirmed', 'typed', 'unreported'].includes(result) && f.agent && f.stillInInput) return 'typed';
  return 'unknown';
}
const WORDS = { delivered: 'delivered', typed: 'only typed, not submitted', unknown: 'cannot tell if it was taken' };
module.exports = { outcome, WORDS };
