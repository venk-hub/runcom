// "Don't ask" (the person's own switch): which projects, or the whole app, let agents use each other's tiles with no
// permission sheet. Only main.js writes it, from a menu click or the sheet's third button; no runcom command can.
// The file is in the app's data folder, never in a project. In the signed app it is sealed with a Keychain key
// (seal/unseal), so a program in a tile that writes the file cannot switch it on; a file that does not open reads as off.
'use strict';
const fs = require('fs');
const crypto = require('crypto');

// A project is known by the random id the window gave it when it was made (kept in the saved session, so it survives a
// restart and a rename) together with its folder. Never by name and folder alone: anyone can make a look-alike of those.
// A closed project's id is gone: opening that folder again asks again. No id: never switched on.
const keyOf = (project) => (project && typeof project.uid === 'string' && project.uid ? JSON.stringify([project.uid, String(project.root || '')]) : null);

// The saved session is a plain file that a program can edit, so an id found in it proves nothing by itself. Each switch
// is stored with a fingerprint of the WHOLE saved window holding its project, exactly as this app wrote it: what gets
// restored into a project depends on the other entries too (their number and order, tabs nobody claims). After a
// restart the switch holds only if that window's entry is unchanged.
const list = (x) => (Array.isArray(x) ? x : []);
const projectsOf = (snaps) => list(snaps).flatMap((snap) => list(snap && snap.projects).filter(Boolean).map((p) => ({ p, snap })));
const fingerprint = (snap) => crypto.createHash('sha256').update(JSON.stringify(snap)).digest('hex');

function createTrust({ file, seal = (text) => Buffer.from(text), unseal = (buf) => buf.toString('utf8'), onChange = () => {} }) {
  let all = false;
  let projects = new Map(); // key -> fingerprint, or null until the session is next saved
  try {
    const d = JSON.parse(unseal(fs.readFileSync(file)));
    if (d && [1, 2, 3].includes(d.v)) { all = d.all === true; projects = new Map((d.v === 3 ? list(d.projects) : []).filter((e) => Array.isArray(e) && typeof e[0] === 'string')); }
  } catch { /* none yet, or not written by this app: off */ }
  const write = () => {
    try {
      fs.writeFileSync(`${file}.tmp`, seal(JSON.stringify({ v: 3, all, projects: [...projects] })), { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
    } catch (err) { console.error('trust:', err.message); } // then it holds until the app quits
  };
  const save = () => { write(); onChange(); };
  return {
    all: () => all,
    has: (project) => !!keyOf(project) && projects.has(keyOf(project)),
    count: () => projects.size,
    set(project, on) { const k = keyOf(project); if (!k) return; if (on) projects.set(k, projects.get(k) || null); else projects.delete(k); save(); },
    // Called with every window's session as it is saved. A project that has left the session is closed: its switch goes.
    record(snaps) {
      const now = new Map(projectsOf(snaps).map(({ p, snap }) => [keyOf(p), fingerprint(snap)]));
      let changed = false;
      for (const [k, seen] of projects) {
        if (now.has(k)) { if (now.get(k) !== seen) { projects.set(k, now.get(k)); changed = true; } } else if (seen) { projects.delete(k); changed = true; }
      }
      if (changed) write();
    },
    // The session about to be restored into a window: a switched-on project in a window entry that is not as it was saved loses its id
    // there, so the window gives it a new one and it asks. `snaps`: every window's, to catch an id used twice.
    check(snap, snaps) {
      if (!snap || !Array.isArray(snap.projects)) return snap;
      const uids = projectsOf(snaps).map(({ p }) => p.uid);
      const seen = fingerprint(snap);
      return { ...snap, projects: snap.projects.map((p) => {
        const k = keyOf(p);
        if (!k || !projects.has(k)) return p;
        const same = projects.get(k) === seen && uids.filter((u) => u === p.uid).length === 1;
        return same ? p : { ...p, uid: '' };
      }) };
    },
    setAll(on) { all = !!on; save(); },
  };
}

module.exports = { createTrust, keyOf };
