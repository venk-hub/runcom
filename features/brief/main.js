// SPDX-License-Identifier: Apache-2.0
// Dawn brief: main-process side. Owner: data engineer. Interface: see the squad contract.
// Keeps <userData>/features/brief.json: when the person last pressed a key or clicked, what each tile's state changed to,
// and short masked reports. Nothing is written before the person's first input, and nothing leaves the Mac.
'use strict';
const path = require('path');
const { redact, JID } = require('../../journal');
const collect = require('./collect');
const { build } = require('./build');

const HOUR = 36e5;
const DAY = 24 * HOUR;
const KEEP = 7 * DAY;
const MAX_EVENTS = 500;
const BEAT = 60000;
const NOT_RECORDING = 3 * BEAT; // a longer silence than this is a gap: Runcom was closed, or the Mac asleep

const text = (v, max = 200) => redact(v, max); // masked first, cut after
const folder = (v) => String(v || '').slice(0, 4096);
const under = (dir, root) => !!root && (dir === root || dir.startsWith(root + path.sep));

exports.register = (api, { now = Date.now, electron, git, gitTimeout, flushMs = 5000, beatMs = BEAT } = {}) => {
  if (electron === undefined) { try { electron = require('electron'); } catch { electron = null; } }
  const app = electron && electron.app; // under plain node, require('electron') is only a path
  const test = Number(process.env.GRIDTERM_BRIEF_AWAY_MS);
  const awayMs = !(app && app.isPackaged) && test > 0 ? test : HOUR;

  let store = null;
  let saved = null;
  try { store = api.store({ version: 1 }); saved = store.get(); } catch (err) { console.error('brief:', err.message); }
  const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
  const s = saved && typeof saved === 'object' ? saved : {};
  const data = {
    lastInput: Number(s.lastInput) || 0, heartbeat: Number(s.heartbeat) || 0, started: Number(s.started) || now(),
    away: s.away && Number(s.away.since) ? s.away : null, cut: Number(s.cut) || 0, gaps: list(s.gaps), events: list(s.events),
  };

  // ----- writing: batched, and only once there has been input -----
  let dirty = false;
  let timer = null;
  function prune() {
    const old = now() - KEEP;
    data.events = data.events.filter((e) => e.at >= old);
    data.gaps = data.gaps.filter((g) => g.to >= old);
    if (data.events.length > MAX_EVENTS) data.cut = data.events.splice(0, data.events.length - MAX_EVENTS).pop().at;
  }
  function flush() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!dirty || !store || !data.lastInput) return;
    prune();
    try { store.set(data); dirty = false; } catch (err) { console.error('brief:', err.message); }
  }
  function save() {
    dirty = true;
    if (!timer) { timer = setTimeout(flush, flushMs); if (timer.unref) timer.unref(); }
  }
  function record(e) {
    data.events.push(e);
    if (data.events.length > MAX_EVENTS) prune();
    save();
  }

  // ----- the time nothing was recorded -----
  let beatAt = data.heartbeat;
  function beat() {
    const t = now();
    if (beatAt && t - beatAt > NOT_RECORDING) {
      // a sleeping Mac wakes now and then by itself: one night is one gap
      const g = data.gaps[data.gaps.length - 1];
      if (g && beatAt - g.to <= NOT_RECORDING) g.to = t; else data.gaps.push({ from: beatAt, to: t });
    }
    beatAt = data.heartbeat = t;
    save();
  }

  // ----- what was still busy when the run before ended (read now: this run has not written its journal yet) -----
  try {
    for (const x of collect.stoppedTiles(path.join(api.userData(), 'journal.json'))) {
      // it was still running at the last sign of life: the journal is only as new as its last write
      const at = Math.max(x.savedAt, data.heartbeat, data.lastInput) || now();
      if (at < now() - KEEP) continue;
      const mine = data.events.filter((e) => e.jid === x.jid && e.state !== 'report');
      const last = mine[mine.length - 1];
      // already told, or it finished after the journal's last write
      if (last && last.at >= x.savedAt && ['stopped', 'closed', 'done', 'error'].includes(last.state)) continue;
      const doing = x.waiting ? 'waiting on you' : 'working';
      data.events.push({
        at, jid: x.jid, pane: x.pane, name: text(x.name, 40), project: text(x.project, 60), projectRoot: (last && last.projectRoot) || '', tab: text(x.tab, 60),
        cwd: folder(x.cwd), agent: text(x.agent, 20), state: 'stopped', text: x.quit ? `Runcom was quit while it was ${doing}` : `Runcom closed unexpectedly while it was ${doing}`,
      });
      dirty = true;
    }
  } catch (err) { console.error('brief: journal:', err.message); }
  beat();
  const ticking = setInterval(beat, beatMs);
  if (ticking.unref) ticking.unref();

  // ----- tiles and reports -----
  const open = new Map(); // jid -> the live view, every window
  const jids = new Map(); // pane number -> jid, in this run
  const seen = new Map(); // jid -> { state, agent, text } as last told in this run
  const early = new Map(); // pane number -> a report that came before the tile did

  api.handle('pane', (a) => {
    if (!JID.test(a.jid || '') || !Number(a.id)) return null;
    const id = Number(a.id);
    const closed = a.state === 'closed';
    const state = ['working', 'needs', 'done', 'error', 'closed'].includes(a.state) ? a.state : null;
    const view = {
      jid: a.jid, id, name: text(a.name, 40), project: text(a.project, 60), projectRoot: folder(a.projectRoot), tab: text(a.tab, 60),
      cwd: folder(a.cwd), agent: text(a.agent, 20), state,
    };
    const prev = seen.get(a.jid);
    const said = text(a.text);
    jids.set(id, a.jid);
    if (closed) open.delete(a.jid); else open.set(a.jid, view);
    seen.set(a.jid, { state, agent: view.agent, text: said });
    // A tile first seen idle says nothing: a restored tile must not look as if it has just stopped.
    const news = prev ? prev.state !== state || prev.agent !== view.agent || (state === 'error' && prev.text !== said) : state !== null && !closed;
    if (news) {
      record({ at: now(), jid: a.jid, pane: id, name: view.name, project: view.project, projectRoot: view.projectRoot, tab: view.tab, cwd: view.cwd, agent: view.agent, state, text: state === 'error' ? said : '' });
    }
    const report = early.get(id);
    if (report) { early.delete(id); record({ ...report, jid: a.jid }); }
    return null;
  });

  // Only the artifact's text: it is masked already (api.onReport's is not).
  api.artifacts.onAdd((a) => {
    if (a.source !== 'report' || !a.pane) return;
    const e = {
      at: now(), jid: jids.get(a.pane) || '', pane: a.pane, name: text(a.paneName, 40), project: text(a.project, 60), projectRoot: folder(a.projectRoot),
      tab: '', cwd: folder(a.cwd), agent: text(a.agent, 20), state: 'report', text: text(a.text), unverified: a.who !== 'verified',
    };
    if (e.jid) record(e); else early.set(a.pane, e);
  });

  // ----- away -----
  // Called before any new input is noted, so the old time is kept when it is found to be more than an hour old.
  function detect() {
    const t = now();
    if (data.lastInput && t - data.lastInput > awayMs && !(data.away && data.away.since === data.lastInput)) {
      data.away = { since: data.lastInput, found: t, offered: false };
      save();
    }
  }
  function offer() { // to one caller only, once per absence
    detect();
    const away = data.away; // kept until the next absence replaces it
    if (!away || away.offered) return { offer: null };
    away.offered = true;
    save();
    return { offer: { since: away.since } };
  }
  api.handle('hello', offer);
  api.handle('offer', offer);
  api.handle('active', () => {
    const r = offer();
    data.lastInput = now();
    save();
    return r;
  });

  // ----- the brief -----
  let found = '';
  api.handle('brief', async (a) => {
    detect();
    const t = now();
    const projectRoot = folder(a.projectRoot);
    const panes = list(a.panes);
    const { away } = data;
    let since;
    if (away) {
      since = away.since;
      if (!away.offered) { away.offered = true; save(); }
    } else {
      since = Math.max(t - DAY, data.events.reduce((m, e) => Math.min(m, e.at), data.started));
    }
    // A tile known only from the journal has a project name and a folder, but not the project's folder.
    const roots = new Map();
    for (const p of [...data.events, ...open.values(), ...panes]) if (p.project && p.projectRoot) roots.set(p.project, p.projectRoot);
    const events = data.events.map((e) => (e.projectRoot ? e : { ...e, projectRoot: roots.get(e.project) || (under(e.cwd || '', projectRoot) ? projectRoot : '') }));

    const folders = [projectRoot, ...panes.filter((p) => p.projectRoot === projectRoot).map((p) => p.cwd), ...events.filter((e) => e.projectRoot === projectRoot && e.at >= since).map((e) => e.cwd)];
    found = found || (git !== undefined ? git : await collect.findGit());
    const files = projectRoot ? await collect.collectFiles({ folders, projectRoot, since, git: found, timeout: gitTimeout }) : { repos: [], problems: [] };

    // the Mac may have slept since the last tick: note that gap before reading them
    beat();
    return build({ now: t, since, sinceWhy: away ? 'away' : 'none', projectRoot, events, open, panes, repos: files.repos, problems: files.problems, gaps: data.gaps, started: data.started, cut: data.cut });
  });

  // ----- wake and quit -----
  function quit() { beat(); flush(); }
  if (app && app.on) app.on('will-quit', quit);
  try {
    const power = electron && electron.powerMonitor;
    if (power) for (const what of ['resume', 'unlock-screen']) power.on(what, () => { beat(); api.emit('wake', {}); });
  } catch (err) { console.error('brief: power:', err.message); }

  return { flush, quit, beat, data, stop: () => { clearInterval(ticking); if (timer) clearTimeout(timer); timer = null; } };
};
