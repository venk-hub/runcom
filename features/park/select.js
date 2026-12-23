// SPDX-License-Identifier: Apache-2.0
'use strict';
// Park: who `--finished` covers. Pure: the caller (main.js) gathers the facts and says what rules.js refuses.
// See w1/park-contract.md, "select.js and CLI".

// Claude's own record wins where there is one: a tile's reported state can be stale (an interrupted turn).
const working = (t) => !!t.agent && !t.parked
  && (t.sessionStatus ? t.sessionStatus !== 'idle' : ['working', 'needs', 'needs_input'].includes(t.reported));

function select({ from, tiles = [] } = {}) {
  const panes = [];
  const skipped = [];
  // exactly 0 is the person; a missing or odd caller must not mean "everything"
  if (!Number.isInteger(from) || from < 0) return { panes, skipped };
  // A lead waiting on its helpers is idle itself, but not finished. Looks at all tiles, in scope or not.
  const leads = new Set();
  for (const t of tiles) if (working(t)) for (const lead of [t.createdBy, t.driver]) if (lead && lead !== t.pane) leads.add(lead);
  for (const t of tiles) {
    if (!t.agent || t.parked || t.pane === from || (from && t.createdBy !== from)) continue;
    if (t.refusal) skipped.push({ pane: t.pane, code: t.refusal.code, reason: t.refusal.reason });
    else if (leads.has(t.pane)) skipped.push({ pane: t.pane, code: 'helpers-working', reason: 'it has helpers that are still working' });
    else panes.push(t.pane);
  }
  return { panes, skipped };
}

module.exports = { select };
