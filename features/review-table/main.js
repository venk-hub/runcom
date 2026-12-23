// SPDX-License-Identifier: Apache-2.0
// Review (module "review-table"): the main-process part, shared by every window. It takes what `runcom submit` hands
// in, keeps a private copy of each file, holds the marks, and writes the message for the lead. It never types into a
// pane itself: the window sends the message, and only after the person has pressed Send.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const L = require('./logic');
const { redact } = require('../../journal');

const MAX_WAITING = 200; // unsent items: an agent in a loop cannot fill the disk
const MAX_SENT = 100;
const MAX_REPORTED = 50; // kept in memory with their contents
const AGENTS = new Set(['claude', 'codex']);
const PREVIEWED = /\.(html?|md|markdown|txt|diff|patch|png|jpe?g|gif|webp|svg)$/i; // which files of a report are listed

exports.register = (api, { home, wait = 3000 } = {}) => {
  const dir = () => path.join(api.userData(), 'features', 'review-table');
  const store = () => api.store({ version: 1 });
  const reported = new Map(); // id -> item from a `runcom msg`: in memory until the person marks it
  const sending = new Set(); // ids being sent right now, so a second window cannot send them again
  const removed = new Set(); // path + contents the person took off the list: a later report does not bring them back
  const version = (i) => `${i.path}\0${i.hash}`;
  let alive = null; // jids of the panes open at the last roll call (null: not asked yet)

  const items = () => ((store().get() || {}).items) || [];
  const changed = () => api.emit('changed', {});
  function save(fn) {
    let out;
    store().update((d) => { const list = ((d && d.items) || []); out = fn(list); return { items: prune(list) }; });
    changed();
    return out;
  }
  function prune(list) {
    const sent = list.filter((i) => i.sent);
    for (const old of sent.slice(0, Math.max(0, sent.length - MAX_SENT))) list.splice(list.indexOf(old), 1);
    const used = new Set([...list, ...reported.values()].map((i) => i.hash));
    let names = [];
    try { names = fs.readdirSync(dir()); } catch {}
    for (const n of names) if (/^[0-9a-f]{64}$/.test(n) && !used.has(n)) fs.rmSync(path.join(dir(), n), { force: true });
    return list;
  }
  function keepCopy(hash, buf) {
    fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir(), hash), buf, { mode: 0o600 });
  }

  // ----- which panes exist: every window is asked, and answers with its own -----
  const calls = new Map(); // request id -> add(panes)
  let reqs = 0;
  // Resolves when `enough(found)` is true, or after `ms`.
  function roll(enough = () => false, ms = wait) {
    return new Promise((resolve) => {
      const req = ++reqs;
      const found = new Map();
      const done = () => { clearTimeout(timer); calls.delete(req); resolve(found); };
      const timer = setTimeout(done, ms);
      calls.set(req, (panes) => { for (const p of panes) found.set(p.id, p); if (enough(found)) done(); });
      api.emit('roll', { req });
    });
  }
  api.handle('rolled', ({ req, panes }) => { const add = calls.get(req); if (add) add(Array.isArray(panes) ? panes : []); return true; });
  // The pane that handed something in, and the pane that was driving it then (its lead).
  async function sender(from) {
    let found = await roll((f) => f.has(from) && (!f.get(from).driver || f.has(f.get(from).driver)));
    const p = found.get(from);
    if (!p) throw new Error('Runcom could not find the pane that sent this; try again');
    const d = p.driver ? found.get(p.driver) : null;
    return {
      pane: p,
      src: { pane: p.id, jid: p.jid, name: L.clean(p.name, 40), project: L.clean(p.project, 60), tab: L.clean(p.tab, 60), agent: p.agent || '' },
      lead: d && AGENTS.has(d.agent) ? { pane: d.id, jid: d.jid, agent: d.agent, name: L.clean(d.name, 40) } : null,
    };
  }

  // ----- handing in -----
  api.op('submit', async (a, from) => {
    if (!from) throw new Error('submit works only from a pane in Runcom');
    const s = await sender(Number(from));
    const given = String((a && a.file) || '');
    if (!path.isAbsolute(given)) throw new Error('give the file to submit');
    const { real, buf, hash } = L.readSafe(s.pane.projectRoot, given, home);
    const claim = L.clean(redact(String(a.claim || '')));
    const item = { id: `s-${crypto.randomUUID()}`, at: Date.now(), path: real, name: path.basename(real), projectRoot: s.pane.projectRoot, claim, claimSource: 'submit', who: 'verified', hash, size: buf.length, src: s.src, lead: s.lead, mark: null, note: '', markDisk: '', sent: null };
    let added = false;
    removed.delete(version(item)); // handed in again on purpose
    save((list) => {
      const same = list.find((i) => !i.sent && i.path === real && i.hash === hash && i.src.jid === s.src.jid);
      if (same) { // handed in twice: one item. A different claim replaces the old one, and the mark with it.
        if (same.claim !== claim) Object.assign(same, { claim, mark: null, note: '', markDisk: '' });
        same.lead = s.lead;
        return;
      }
      if (list.filter((i) => !i.sent).length >= MAX_WAITING) throw new Error(`there are already ${MAX_WAITING} files waiting for review`);
      keepCopy(hash, buf);
      for (const [id, r] of reported) if (r.path === real && r.hash === hash) reported.delete(id);
      list.push(item);
      added = true;
    });
    if (added) api.artifacts.add({ pane: s.pane.id, paneName: s.src.name, project: s.src.project, projectRoot: s.pane.projectRoot, cwd: s.pane.cwd, agent: s.src.agent, verified: true, claim, files: [real], source: 'submitted' });
    return { name: item.name };
  });

  // A `runcom msg` that names a file (the way in for a sandboxed agent that cannot run submit).
  api.artifacts.onAdd(async (rec) => {
    if (rec.source !== 'report' || !rec.pane) return;
    const files = rec.files.filter((f) => !f.missing && PREVIEWED.test(f.path));
    if (!files.length) return;
    try {
      const s = await sender(rec.pane);
      for (const f of files) {
        let r;
        try { r = L.readSafe(s.pane.projectRoot, f.path, home); } catch { continue; }
        const id = `r-${L.sha(Buffer.from(`${r.real}\0${r.hash}\0${s.src.jid}`)).slice(0, 32)}`;
        if (removed.has(version({ path: r.real, hash: r.hash })) || items().some((i) => i.path === r.real && i.hash === r.hash)) continue;
        if (!reported.has(id) && reported.size >= MAX_REPORTED) reported.delete(reported.keys().next().value); // the oldest goes
        reported.set(id, { id, at: Date.now(), path: r.real, name: path.basename(r.real), projectRoot: s.pane.projectRoot, claim: L.clean(rec.text), claimSource: 'report', who: rec.who, hash: r.hash, size: r.buf.length, src: s.src, lead: s.lead, mark: null, note: '', markDisk: '', sent: null, buf: r.buf });
      }
      changed();
    } catch (err) { console.error('features/review-table:', err.message); }
  });

  // ----- what the sheet shows -----
  const every = () => [...items(), ...reported.values()].sort((a, b) => a.at - b.at);
  const find = (id) => reported.get(id) || items().find((i) => i.id === id);
  // Items with what is on disk now. A mark made on other contents than the file has now is cleared (S-K04-4).
  function checked() {
    const list = every().map((i) => ({ item: i, disk: i.sent ? { state: 'same', hash: i.hash } : L.diskState(i, home) }));
    const stale = list.filter(({ item, disk }) => item.mark && !item.sent && item.markDisk !== disk.hash).map(({ item }) => item.id);
    if (stale.length) {
      save((stored) => { for (const i of stored) if (stale.includes(i.id)) Object.assign(i, { mark: null, note: '', markDisk: '', unconfirmed: false, cleared: true, oldNote: i.note }); });
      for (const { item } of list) if (stale.includes(item.id)) Object.assign(item, { mark: null, note: '', markDisk: '', cleared: true, oldNote: item.note });
    }
    return { list, stale };
  }
  // An unmarked item with a newer version of the same file is not waiting for the person any more.
  const superseded = (i, list) => !i.sent && !i.mark && list.some(({ item: y }) => y.path === i.path && y.projectRoot === i.projectRoot && y.at > i.at);
  const view = ({ item: { buf, ...i }, disk }, _n, list) => ({ superseded: superseded(i, list), ...i, disk: disk.state, diskHash: disk.hash, why: disk.why || '', closed: !!alive && !alive.has(i.src.jid) });
  api.handle('state', () => {
    const { list, stale } = checked();
    return { items: list.map(view), stale: stale.length };
  });
  api.handle('alive', async () => {
    const found = await roll(() => false, Math.min(wait, 400));
    alive = new Set([...found.values()].map((p) => p.jid));
    return true;
  });
  // The preview: the private copy, and only while the file in the project still passes the check.
  api.handle('read', ({ id }) => {
    const i = find(id);
    if (!i) throw new Error('that item is gone');
    const disk = L.diskState(i, home);
    if (disk.state === 'refused') throw new Error(disk.why);
    const buf = i.buf || fs.readFileSync(path.join(dir(), i.hash));
    if (L.sha(buf) !== i.hash) throw new Error('the stored copy is damaged');
    const k = L.kindOf(i.name, buf);
    return { ...k, disk: disk.state, diskHash: disk.hash, text: k.kind === 'html' || k.kind === 'text' || k.kind === 'diff' ? buf.toString('utf8') : '', base64: k.kind === 'image' ? buf.toString('base64') : '' };
  });
  // mark: 'keep' | 'back' | null. seen: the disk hash the window was showing, so a change in between is not missed.
  api.handle('mark', ({ id, mark, note, seen }) => {
    if (![null, 'keep', 'back'].includes(mark)) throw new Error('keep, back or nothing');
    const i = find(id);
    if (!i || i.sent) throw new Error('that item cannot be marked');
    if (sending.has(id)) throw new Error('that item is being sent');
    const disk = L.diskState(i, home);
    if (seen !== undefined && seen !== disk.hash) throw new Error('This file has changed.');
    const text = mark === 'back' ? L.clean(note) : '';
    if (mark === 'back' && !text) throw new Error('Write what should change.');
    if (L.looksSecret(text) || (mark === 'back' && redact(text) !== text)) throw new Error('That note looks like it holds a password or key.');
    save((list) => {
      let at = list.find((x) => x.id === id);
      if (!at) { // from a report: stored from the first mark on
        if (!mark) return;
        const { buf, ...rest } = i;
        keepCopy(i.hash, buf);
        reported.delete(id);
        list.push(at = rest);
      }
      Object.assign(at, { mark, note: text, markDisk: mark ? disk.hash : '', unconfirmed: false, cleared: false, oldNote: '' });
    });
    return true;
  });
  // Off the list: the module's copy goes, the file in the project is never touched. Nothing is sent to anyone.
  api.handle('remove', ({ id }) => {
    const i = find(id);
    if (!i || i.sent) throw new Error('that item cannot be removed');
    if (sending.has(id)) throw new Error('that item is being sent');
    removed.add(version(i));
    if (reported.delete(id)) changed();
    else save((list) => { list.splice(list.findIndex((x) => x.id === id), 1); });
    return true;
  });

  // ----- sending -----
  // choose: { itemId: { pane, jid, run } } for items with no usable lead: the tile and program the person picked.
  async function plan(projectRoot, choose = {}) {
    const found = await roll(() => false, Math.min(wait, 500));
    const panes = [...found.values()];
    alive = new Set(panes.map((p) => p.jid));
    const { list, stale } = checked();
    const marked = list.filter(({ item }) => item.projectRoot === projectRoot && item.mark && !item.sent);
    const groups = new Map();
    const unled = [];
    for (const { item, disk } of marked) {
      const c = choose[item.id];
      const chosen = c ? panes.find((p) => p.id === c.pane && p.jid === c.jid && p.run === c.run && AGENTS.has(p.agent)) : null;
      const own = item.lead ? panes.find((p) => p.jid === item.lead.jid && p.agent === item.lead.agent) : null;
      const to = own || chosen;
      if (!to) { unled.push({ id: item.id, name: item.name }); continue; }
      if (!groups.has(to.id)) groups.set(to.id, { pane: to.id, jid: to.jid, run: to.run, agent: to.agent, name: L.clean(to.name, 40), waiting: to.state === 'needs', entries: [], ids: [] });
      const g = groups.get(to.id);
      g.ids.push(item.id);
      g.entries.push({ mark: item.mark, path: item.path, claim: item.claim, claimSource: item.claimSource, note: item.note, closed: !alive.has(item.src.jid), changed: disk.hash !== item.hash });
    }
    return {
      groups: [...groups.values()].map(({ entries, ...g }) => ({ ...g, text: L.message(entries) })),
      unled, stale: stale.length,
      candidates: panes.filter((p) => AGENTS.has(p.agent)).map((p) => ({ pane: p.id, jid: p.jid, run: p.run, agent: p.agent, name: L.clean(p.name, 40), project: L.clean(p.project, 60) })),
    };
  }
  api.handle('plan', ({ projectRoot, choose }) => plan(projectRoot, choose));
  // Right before the window types: everything is checked again, and the text must be exactly what the person saw.
  api.handle('begin', async ({ projectRoot, choose, pane, jid, run, agent, text }) => {
    const g = (await plan(projectRoot, choose)).groups.find((x) => x.pane === pane);
    if (!g || g.text !== text || g.jid !== jid || g.run !== run || g.agent !== agent) throw new Error('Something changed. Check the message again.');
    if (g.waiting) throw new Error('The lead is waiting on a question. Answer it, then try again.');
    if (g.ids.some((id) => sending.has(id))) throw new Error('These marks are already being sent.');
    for (const id of g.ids) sending.add(id);
    return { ids: g.ids };
  });
  api.handle('finish', ({ ids, result }) => {
    const out = L.outcome(result);
    for (const id of ids) sending.delete(id);
    if (out !== 'failed') save((list) => {
      for (const i of list) {
        if (!ids.includes(i.id) || !i.mark) continue;
        if (out === 'sent') Object.assign(i, { sent: { at: Date.now(), mark: i.mark, note: i.note }, unconfirmed: false });
        else i.unconfirmed = true;
      }
    });
    return out;
  });
};
