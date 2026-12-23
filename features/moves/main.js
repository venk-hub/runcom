// SPDX-License-Identifier: Apache-2.0
'use strict';

exports.register = (api) => {
  const store = api.store({ version: 1 });
  let seq = 0;
  const state = () => {
    const data = store.get();
    if (Array.isArray(data)) return { entries: data, later: [] };
    if (data && typeof data === 'object') return { entries: Array.isArray(data.entries) ? data.entries : [], later: Array.isArray(data.later) ? data.later : [] };
    return { entries: [], later: [] };
  };
  const rows = () => state().entries;
  const save = (entries, later = state().later) => store.set({ entries, later });
  api.op('add', (args, fromPane) => {
    const sender = Number(fromPane);
    if (!Number.isInteger(sender) || sender < 1) throw new Error('Could not verify the tile that added this move.');
    const title = String(args.title || '').replace(/[\r\n\t]+/g, ' ').trim();
    if (!title || title.length > 120) throw new Error('Title must be 1 to 120 characters.');
    if (args.urgent !== undefined && typeof args.urgent !== 'boolean') throw new Error('Urgent must be a flag.');
    const list = rows();
    const targetPane = Number(args.pane) || sender;
    const old = list.find((x) => x.title === title && Number(x.targetPane) === targetPane && x.status === 'open');
    const entry = { id: old ? old.id : `m${Date.now().toString(36)}${(++seq).toString(36)}`, title, minutes: Number(args.minutes), frees: Number(args.frees), urgent: args.urgent === true, targetPane, addedBy: old ? old.addedBy : sender, status: 'open', createdAt: old ? old.createdAt : Date.now() };
    if (!Number.isFinite(entry.minutes) || entry.minutes < 0 || !Number.isFinite(entry.frees) || entry.frees < 0) throw new Error('Minutes and frees must be non-negative numbers.');
    let base = list;
    let removedDone = false;
    if (!old && list.length >= 100) {
      const oldestDone = list.findIndex((x) => x.status === 'done');
      if (oldestDone < 0) throw new Error('the list is full (100).');
      base = list.filter((_x, i) => i !== oldestDone);
      removedDone = true;
    }
    const next = old ? base.map((x) => x.id === old.id ? entry : x) : [...base, entry];
    save(next);
    api.emit('changed', { entry, removedDone });
    return { id: entry.id, count: next.filter((x) => x.status === 'open').length, removedDone };
  });
  api.op('done', (args) => {
    let found = false;
    const next = rows().map((x) => { if (String(x.id) === String(args.id) && x.status === 'open') { found = true; return { ...x, status: 'done' }; } return x; });
    if (!found) throw new Error('No open move with that id.');
    save(next); api.emit('changed', {}); return { ok: true };
  });
  api.handle('later', ({ pane, since, entryId }) => {
    const id = Number(pane);
    if (!Number.isInteger(id) || id < 1) throw new Error('No tile to put off.');
    const current = state();
    const later = current.later.filter((x) => entryId ? String(x.entryId || '') !== String(entryId) : x.entryId || Number(x.pane) !== id);
    const record = { pane: id, since: Number(since) || 0, entryId: entryId ? String(entryId) : '', until: Date.now() + 30 * 60 * 1000 };
    save(current.entries, [...later, record]);
    api.emit('changed', { later: true });
    return record;
  });
  api.handle('clearLater', ({ pane }) => {
    const current = state();
    save(current.entries, current.later.filter((x) => Number(x.pane) !== Number(pane)));
  });
  api.handle('bindTarget', ({ id, jid }) => {
    if (!jid) return false;
    let found = false;
    save(rows().map((x) => { if (x.id === id) { found = true; return { ...x, targetJid: jid }; } return x; }));
    return found;
  });
  const list = () => state();
  api.handle('list', list);
  api.op('list', list, { free: true });
};
