// SPDX-License-Identifier: Apache-2.0
// Module "memory": main-process part. The notes are <project>/RUNCOM.md (notes.js). What Runcom knows about a project
// lives in <userData>/features/memory.json: folder names and hashes, never note text.
//   trusted  RUNCOM.md may be given to agents: Runcom created it, or the person looked and said yes (see notes.js SAFETY)
//   seen     the agents' notes the person has had on screen (the rest are the pill's "+1")
//   moved    what to say once about an old .runcom/brain.md that was moved
//   approved from the first version: the notes of brain.md the person had kept
'use strict';
const notes = require('./notes');

const fromAgents = (ns) => ns.filter((n) => n.from.startsWith('#')).map((n) => n.key);
exports.register = (api) => {
  const store = api.store();
  const data = () => { const d = store.get() || {}; return { approved: d.approved || {}, trusted: d.trusted || {}, seen: d.seen || {}, moved: d.moved || {} }; };
  const change = (fn) => store.update((d) => { const s = { approved: {}, trusted: {}, seen: {}, moved: {}, ...(d || {}) }; delete s.brief; fn(s); return s; });

  // An old brain.md: moved the first time the project is seen. Trust is not gained for notes the person never kept.
  function move(r) {
    const s = data();
    const m = notes.migrate(r, s.approved[r]);
    if (!m) return;
    change((d) => {
      d.trusted[r] = m.unkept === 0 && (!m.merged || !!s.trusted[r]) && m.count > 0;
      d.moved[r] = `${m.merged ? 'Merged the notes of .runcom/brain.md into your RUNCOM.md' : 'Moved your notes from .runcom/brain.md to RUNCOM.md'} (${m.count}). The old file is kept as brain.md.moved. brain.md was left out of git; RUNCOM.md is not.`;
    });
  }

  function list({ root, git }) {
    let r;
    try { r = notes.checkRoot(root); } catch (e) { return { home: e.message === notes.HOME_ERROR, error: e.message, exists: false }; }
    const file = notes.filePath(r);
    try {
      let moveError = '';
      try { move(r); } catch (e) { moveError = `The notes in .runcom/brain.md were not moved: ${e.message}.`; }
      const cur = notes.read(r);
      let s = data();
      // the empty file (project setup, `runcom init`) holds nobody's words
      if (cur.exists && !s.trusted[r] && cur.text === notes.template()) { change((d) => { d.trusted[r] = true; }); s = data(); }
      if (cur.exists && !s.seen[r]) { change((d) => { d.seen[r] = fromAgents(cur.notes); }); s = data(); }
      const trusted = cur.exists && !!s.trusted[r];
      const seen = new Set(s.seen[r] || []);
      return {
        file, exists: cur.exists, trusted, moved: s.moved[r] || '', moveError,
        news: fromAgents(cur.notes).filter((k) => !seen.has(k)).length,
        ...(cur.exists && !trusted ? { hash: cur.hash, text: notes.visible(cur.text), hidden: notes.visible(cur.text) !== cur.text.replace(/\r/g, '') } : {}),
        notes: cur.notes.map(({ line, ...n }) => ({ ...n, typed: notes.lineFor(n), secret: notes.looksSecret(n.text) })),
        tracked: git && cur.exists ? notes.tracked(r) : false,
      };
    } catch (e) { return { file, exists: true, error: e.message }; }
  }

  // Adds a note. Only a file this call creates becomes trusted: adding to someone else's does not.
  function write(r, note) {
    const s = data();
    const had = notes.read(r);
    const done = notes.add(r, note);
    if (!s.seen[r]) change((d) => { d.seen[r] = fromAgents(had.notes); });
    if (done.created || had.text === notes.template()) change((d) => { d.trusted[r] = true; });
    return done;
  }

  api.handle('list', list);
  api.handle('add', ({ root, text, from, source, section }) => ({ created: write(notes.checkRoot(root), { text, from, source, section }).created }));
  api.handle('remove', ({ root, id, key }) => notes.remove(root, id, key));
  // "Use these notes": only the very file the person was shown.
  api.handle('trust', ({ root, hash }) => {
    const r = notes.checkRoot(root);
    if (notes.read(r).hash !== hash) return { conflict: true };
    change((s) => { s.trusted[r] = true; });
    return { conflict: false };
  });
  // Takes the trust back: the file the person accepted is gone (features/teach's Undo), so a later one must be looked at.
  api.handle('untrust', ({ root }) => {
    const r = notes.checkRoot(root);
    change((s) => { delete s.trusted[r]; });
  });
  api.handle('seen', ({ root }) => {
    const r = notes.checkRoot(root);
    const keys = fromAgents(notes.read(r).notes);
    change((s) => { s.seen[r] = keys; delete s.moved[r]; });
  });
  // `runcom remember` from a pane. `from` is the pane Runcom checked; folder, name and id are what the CLI read there.
  api.op('remember', ({ root, text, name, source }, from) => {
    if (!from) throw new Error('runcom remember works inside a Runcom pane');
    const r = notes.checkRoot(root);
    try { move(r); } catch {} // said in the drawer
    const done = write(r, { text, from: `#${from} ${name || ''}`.trim(), source });
    return { written: true, created: done.created };
  }, { free: true });
};
