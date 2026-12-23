// SPDX-License-Identifier: Apache-2.0
// Judges every pane every couple of seconds and tells the windows. See status-contract.md.
'use strict';
const { judge, GRACE_MS, QUIET_MS } = require('./rules');

const TICK_MS = 2000;

exports.register = (api) => {
  const ms = (name, dflt) => { const n = Number(process.env[name]); return process.env[name] && n >= 0 ? n : dflt; };
  const opts = { graceMs: ms('RUNCOM_STATUS_GRACE_MS', GRACE_MS), quietMs: ms('RUNCOM_STATUS_QUIET_MS', QUIET_MS) };
  const judged = (facts) => judge(facts, Date.now(), opts);
  async function entries() {
    const all = await api.facts();
    return Object.fromEntries(all.map((f) => [f.id, judged(f)]));
  }

  let last = '{}';
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const now = await entries(); // a closed pane drops out, which is a change too
      const text = JSON.stringify(now);
      if (text !== last) { last = text; api.emit('ledger', { entries: now }); }
    } catch { /* the control server is not up yet, or has stopped: nothing to judge */ }
    busy = false;
  }
  setInterval(tick, ms('RUNCOM_STATUS_TICK_MS', TICK_MS) || TICK_MS).unref();

  api.handle('snapshot', async () => ({ entries: await entries() }));
  // `runcom list`: how each state is known, since when, and whether a report is missing
  api.decorateList((row, facts) => {
    const e = judged(facts);
    return { source: e.source, since: e.at, age: e.at ? Math.max(0, Math.floor((Date.now() - e.at) / 1000)) : null, flag: e.flag };
  });
};
