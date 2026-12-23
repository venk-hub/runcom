// SPDX-License-Identifier: Apache-2.0
// Module "teach": main-process part (contract: teach-contract.md). Owner: the "write" engineer.
// The lessons are in the project's files (lessons.js). <userData>/features/teach.json keeps only, per folder and lesson
// id: the day it was added, the words it came from, and the days the person said it came back.
'use strict';
const fs = require('fs');
const path = require('path');
const notes = require('../memory/notes');
const lessons = require('./lessons');

exports.register = (api) => {
  const store = api.store();
  const last = new Map(); // folder -> the last apply of this run, for Undo
  const metaOf = (root) => { try { return ((store.get() || {}).lessons || {})[root] || {}; } catch { return {}; } };
  const change = (root, fn) => store.update((d) => {
    const s = { ...(d || {}), lessons: { ...((d && d.lessons) || {}) } };
    const m = { ...(s.lessons[root] || {}) };
    fn(m);
    s.lessons[root] = m;
    return s;
  });
  const quote = (said) => { const s = notes.clean(said); return notes.looksSecret(s) ? '' : s.slice(0, 200); };
  const handle = (method, fn) => api.handle(method, (args) => {
    try { return fn(args || {}); } catch (e) { return { ok: false, error: e.message }; }
  });

  handle('preview', ({ root, change: c }) => {
    const p = lessons.plan(root, c);
    const files = p.entries.map(({ name, action, added, removed, note }) => ({ name, action, added, removed, note }));
    const stuck = files.every((f) => f.action === 'skip');
    return { ok: !stuck, ...(stuck ? { error: files.map((f) => f.note).join(' ') } : {}), token: p.token, files };
  });

  handle('apply', ({ root, change: c, token }) => {
    const r = lessons.apply(root, c, token);
    if (!r.ok) return r;
    let createdNotesHash = '';
    if (r.createdNotes) { try { createdNotesHash = notes.read(r.root).hash; } catch {} }
    const oldId = r.change.id;
    const ids = [...new Set([oldId, r.id].filter(Boolean))];
    const before = metaOf(r.root);
    const meta = ids.map((id) => [id, before[id]]);
    last.set(r.root, { record: r.record, meta });
    try { // the files are written: a failure to remember the date is not a failed lesson
      const gone = oldId && !lessons.list(r.root).lessons.some((l) => l.id === oldId);
      change(r.root, (m) => {
        if (r.change.kind === 'add') m[r.id] = { added: new Date().toISOString(), said: quote(c.said), comeback: [], ...(m[r.id] || {}) };
        if (r.change.kind === 'edit' && r.id !== oldId && m[oldId]) m[r.id] = { ...m[oldId], ...(m[r.id] || {}) };
        if (gone && (r.change.kind === 'remove' || r.id !== oldId)) delete m[oldId];
      });
    } catch (e) { console.error(`features/teach: ${e.message}`); }
    return { ok: true, id: r.id, createdNotesHash };
  });

  handle('undo', ({ root }) => {
    const r = lessons.checkRoot(root);
    const u = last.get(r);
    if (!u) return { ok: false, messages: ['There is nothing to undo.'] };
    const made = u.record.files.some((f) => f.name === notes.FILE && f.before === null);
    const res = lessons.undo(u.record);
    if (made && !fs.existsSync(path.join(r, notes.FILE))) res.removedNotes = true;
    if (res.ok) {
      last.delete(r);
      try {
        change(r, (m) => { for (const [id, was] of u.meta) { if (was) m[id] = was; else delete m[id]; } });
      } catch (e) { console.error(`features/teach: ${e.message}`); }
    }
    return res;
  });

  handle('list', ({ root }) => {
    const r = lessons.checkRoot(root);
    const found = lessons.list(r);
    const meta = metaOf(r);
    return {
      ok: true,
      problems: found.problems,
      canUndo: last.has(r),
      lessons: found.lessons.map((l) => ({ ...l, added: (meta[l.id] || {}).added || '', said: (meta[l.id] || {}).said || '', comeback: (meta[l.id] || {}).comeback || [] })),
    };
  });

  handle('mark', ({ root, id, back }) => {
    const r = lessons.checkRoot(root);
    if (!lessons.list(r).lessons.some((l) => l.id === id)) return { ok: false, error: 'That lesson is no longer in the files. Open the list again.' };
    let count = 0;
    change(r, (m) => {
      const was = m[id] || { added: '', said: '', comeback: [] };
      const days = [...(was.comeback || [])];
      if (back) days.push(new Date().toISOString()); else days.pop();
      count = days.length;
      m[id] = { ...was, comeback: days };
    });
    return { ok: true, count };
  });
};
