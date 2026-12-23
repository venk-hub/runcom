// SPDX-License-Identifier: Apache-2.0
'use strict';
// Park: lifecycle and records (contract: w1/park-contract.md). Parking ends only the agent process; the tile and its
// shell stay. The record (features/park.json, by jid) is what keeps the tile covered and silent, also after a restart.
const fs = require('fs');
const path = require('path');
const { REFUSALS, check, draftOf } = require('./rules');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quoted = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const same = (a, b) => { const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(String(p)); } }; return real(a) === real(b); };

// from: 0 is the person in the window; a CLI call always carries its tile's number. A tile with an agent is held to what it
// opened. A tile with none is the person's own shell: for the rest they are asked in control.js's dialog, every time.
// o: for tests (select, exitMs, wakeMs, pollMs).
exports.register = (api, o = {}) => {
  const exitMs = o.exitMs || 8000;
  const wakeMs = o.wakeMs || 30000;
  const pollMs = o.pollMs || 250;
  const lateMs = o.lateMs || 120000;
  const store = api.store({ version: 1 });
  const records = () => (store.get() || {}).records || {};
  const put = (jid, rec) => store.update((d) => {
    const all = { ...((d && d.records) || {}) };
    if (rec) all[jid] = rec; else delete all[jid];
    for (const old of Object.keys(all).slice(0, -200)) delete all[old]; // records of tiles long closed
    return { records: all };
  });
  const parking = new Set(); // pane ids
  const waking = new Set(); // jids; not stored: after a quit in the middle, the tile is simply parked
  const errors = new Map(); // jid -> why the last wake failed

  const person = () => api.person();
  const list = () => ({ records: Object.values(records()).map((r) => ({ ...r, state: waking.has(r.jid) ? 'waking' : 'parked', ...(errors.has(r.jid) ? { error: errors.get(r.jid) } : {}) })) });
  const changed = () => api.emit('changed', list());
  const drop = (jid) => { put(jid, null); errors.delete(jid); changed(); };
  api.parkedCheck((jid) => records()[jid] || null);

  const no = (pane, code, reason) => ({ pane, ok: false, code, reason: reason || REFUSALS[code] || code });
  const factsOf = async (id) => { try { return await person().agentFacts(id); } catch { return null; } };
  const draft = async (id) => { try { return draftOf(await person().screenCells(id)); } catch { return { found: false, text: '' }; } };
  const atShell = async (from) => { const me = from ? await factsOf(from) : null; return !!me && !me.agent; };
  async function opened(from, f, rec) {
    if (!from || f.createdBy === from) return true;
    const me = await factsOf(from); // after a restart the tile that opened it is known by its jid
    return !!rec.createdByJid && !!me && me.jid === rec.createdByJid;
  }

  // approved: the person said yes to this tile in the dialog just now.
  async function parkOne(id, from, approved) {
    const f = await factsOf(id);
    if (!f || !f.jid) return no(id, 'gone');
    if (records()[f.jid]) return no(id, 'already-parked');
    if (from && f.createdBy !== from && !approved) return no(id, 'not-yours');
    const first = check(f, await draft(id));
    if (first) return no(id, first);
    const creator = f.createdBy ? await factsOf(f.createdBy) : null;
    const rec = { jid: f.jid, pane: id, name: f.name, cwd: f.cwd, agent: 'claude', conv: f.conv.id, parkedAt: Date.now(), by: from, createdBy: f.createdBy || null,
      createdByJid: (creator && creator.jid) || '', sessionCwd: f.sessionCwd || f.cwd, report: f.report || null, freedMB: 0 };
    put(f.jid, rec); // before the signal: whatever happens next, the conversation id is on disk
    changed();
    let signalled = false;
    try {
      const typed = await draft(id);
      const again = await factsOf(id);
      const moved = !again || again.pid !== f.pid || again.start !== f.start || !again.conv || again.conv.id !== f.conv.id;
      const why = moved ? 'gone' : check(again, typed);
      if (why) { drop(f.jid); return no(id, why); }
      const stop = await person().stopAgent(id, { pid: f.pid, start: f.start, conv: f.conv.id });
      if (!stop.ok) { drop(f.jid); return no(id, stop.code); }
      signalled = true;
    } finally { if (!signalled && records()[f.jid]) drop(f.jid); }
    for (const until = Date.now() + exitMs; person().isAlive(f.pid) && Date.now() < until;) await sleep(pollMs);
    if (person().isAlive(f.pid)) { drop(f.jid); parkIfItEndsLate(id, f.pid, rec); return no(id, 'did-not-exit'); }
    const left = (f.children || []).filter((c) => person().isAlive(c.pid)).reduce((n, c) => n + c.rss, 0);
    const freedMB = Math.max(0, Math.round((f.rss - left) / 1024));
    put(f.jid, { ...rec, freedMB });
    changed();
    await sleep(pollMs); // the shell draws its prompt first
    await Promise.resolve(person().resetModes(id)).catch(() => {});
    return { pane: id, ok: true, freedMB };
  }

  // It was told to end and is slow about it: if it goes after all, the tile must not be left a bare shell.
  function parkIfItEndsLate(id, pid, rec) {
    const until = Date.now() + lateMs;
    const timer = setInterval(async () => {
      if (person().isAlive(pid)) { if (Date.now() > until) clearInterval(timer); return; }
      clearInterval(timer);
      const now = await factsOf(id);
      if (now && now.jid === rec.jid && !now.agent && !records()[rec.jid]) { put(rec.jid, rec); changed(); }
    }, pollMs);
    if (timer.unref) timer.unref();
  }

  async function wakeOne(id, from, approved) {
    const f = await factsOf(id);
    if (!f || !f.jid) return no(id, 'gone');
    const rec = records()[f.jid];
    if (!rec) return no(id, 'not-parked');
    if (!approved && !(await opened(from, f, rec))) return no(id, 'not-yours');
    if (waking.has(f.jid)) return { pane: id, ok: true }; // asked twice: the first one is at it
    waking.add(f.jid);
    errors.delete(f.jid);
    const fail = (code, reason) => { errors.set(f.jid, reason || REFUSALS[code]); return no(id, code, reason); };
    try {
      if (f.conv && f.conv.id === rec.conv) { drop(f.jid); return { pane: id, ok: true }; }
      if (!f.atPrompt) return fail('working', 'something is running in that tile; try again when its prompt is back');
      const dir = rec.sessionCwd || rec.cwd;
      let there = false;
      try { there = fs.statSync(dir).isDirectory(); } catch {}
      if (!there) return fail('gone', `its folder is gone: ${dir}`);
      if (!UUID.test(rec.conv)) return fail('no-conversation');
      // no other flags: what the agent was started with is not given back
      await person().typeAtShell(id, `${same(dir, f.cwd) ? '' : `cd ${quoted(dir)} && `}claude --resume ${rec.conv}`);
      changed();
      let started = false;
      let now = f;
      for (const until = Date.now() + wakeMs; Date.now() < until;) {
        await sleep(pollMs);
        now = await factsOf(id);
        if (!now) return fail('gone');
        if (now.conv && now.conv.id === rec.conv) { drop(f.jid); return { pane: id, ok: true }; }
        if (!now.atPrompt) started = true;
        else if (started) break; // it ran and ended again
      }
      if (now.atPrompt) return fail('gone', `Claude Code did not come back with that conversation, so it is still parked. To try by hand: claude --resume ${rec.conv}`);
      // Something runs there but has not said it is this conversation: never keep a live program behind the card.
      drop(f.jid);
      return no(id, 'no-conversation', `it has not confirmed the conversation; the tile is uncovered so you can see it (${rec.conv})`);
    } catch (err) {
      return fail('gone', err.message);
    } finally { waking.delete(f.jid); changed(); }
  }

  const ids = (a) => [...new Set([].concat((a && a.panes) || []).map(Number))].filter((n) => Number.isInteger(n) && n > 0);
  async function park(a, from, alive) {
    const results = [];
    const asked = new Map(); // id -> true (to be asked about, then approved) or the result that needs no question
    if (await atShell(from)) {
      const ask = [];
      for (const id of ids(a)) { // only what could be parked is asked about
        const f = await factsOf(id);
        if (!f || !f.jid) asked.set(id, no(id, 'gone'));
        else if (f.createdBy === from) continue;
        else if (records()[f.jid]) asked.set(id, no(id, 'already-parked'));
        else {
          const code = check(f, await draft(id));
          if (code) asked.set(id, no(id, code)); else { ask.push(id); asked.set(id, true); }
        }
      }
      if (ask.length) await person().consent(from, ask, 'park', alive); // a no throws: nothing at all is ended
    }
    for (const id of ids(a)) { // one at a time
      if (asked.has(id) && asked.get(id) !== true) { results.push(asked.get(id)); continue; }
      if (parking.has(id)) { results.push(no(id, 'already-parked', 'it is being parked right now')); continue; }
      parking.add(id);
      try { results.push(await parkOne(id, from, asked.get(id) === true)); } catch (err) { results.push(no(id, 'gone', err.message)); } finally { parking.delete(id); }
    }
    return { results };
  }
  async function wake(a, from, alive) {
    const approved = new Set();
    if (await atShell(from)) {
      for (const id of ids(a)) {
        const f = await factsOf(id);
        const rec = f && records()[f.jid];
        if (rec && !waking.has(f.jid) && !(await opened(from, f, rec))) approved.add(id);
      }
      if (approved.size) await person().consent(from, [...approved], 'wake', alive);
    }
    return { results: await Promise.all(ids(a).map((id) => wakeOne(id, from, approved.has(id)).catch((err) => no(id, 'gone', err.message)))) };
  }
  async function finished(a, from) {
    const select = o.select || require('./select').select;
    const tiles = [];
    for (const pane of await person().allPanes()) {
      const f = await factsOf(pane);
      if (!f) continue;
      const code = f.agent ? check(f, f.agent === 'claude' ? await draft(pane) : undefined) : '';
      tiles.push({ pane, ...f, parked: !!records()[f.jid], refusal: code ? { code, reason: REFUSALS[code] } : null });
    }
    return select({ from: (await atShell(from)) ? 0 : from, tiles }); // the question comes when they are parked, once for all
  }

  for (const [name, fn] of Object.entries({ park, wake, finished, list })) {
    api.handle(name, (a) => fn(a, 0)); // the window: the person
    api.op(name, (a, from, alive) => fn(a, from, alive), { free: name === 'list' });
  }
};
