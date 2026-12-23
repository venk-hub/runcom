// SPDX-License-Identifier: Apache-2.0
// "Artifacts": what agents produced, as far as it is known. From reports (runcom msg), from files a module hands in,
// and from a bounded look at the project folder. Who made a file found on disk is NOT known, and is marked so.
// Kept in memory only (nothing new is written unless a module stores it); secrets in report text are masked.
'use strict';
const fs = require('fs');
const path = require('path');
const { redact } = require('../journal');

const MAX = 500;
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.venv', '__pycache__']);

const real = (p) => { try { return fs.realpathSync(p); } catch { return ''; } };
const inside = (root, file) => { const r = real(root); const f = real(file); return !!r && !!f && (f === r || f.startsWith(r + path.sep)); };

// Files named in a report that exist under `root` (relative names are taken from cwd, then root).
function filesIn(text, cwd, root) {
  if (!root) return [];
  const out = new Map();
  // Bounded: this runs in the main process on every report. Words only, short ones, a limited number.
  const words = String(text || '').slice(0, 20000).split(/[\s"'`()\[\]{}<>,;:]+/).map((w) => w.replace(/\.+$/, '')).filter((w) => w.length <= 300 && /[\w-]\.[A-Za-z0-9]{1,8}$/.test(w));
  for (const word of [...new Set(words)].slice(0, 200)) {
    for (const base of [cwd, root]) {
      if (!base) continue;
      const file = path.resolve(base, word);
      let st;
      try { st = fs.statSync(file); } catch { continue; }
      if (!st.isFile() || !inside(root, file)) continue;
      out.set(file, { path: file, size: st.size, mtime: st.mtimeMs });
      break;
    }
    if (out.size >= 20) break;
  }
  return [...out.values()];
}

function makeArtifacts({ now = Date.now } = {}) {
  const list = [];
  const listeners = new Set();
  let seq = 0;
  // e: { pane, paneName, project, projectRoot, cwd, agent, verified, text, files: [absolute paths], source, claim }
  function add(e) {
    const root = e.projectRoot || e.cwd || '';
    const given = (e.files || []).map((f) => path.resolve(e.cwd || root || '/', String(f)));
    const files = given.map((f) => { try { const st = fs.statSync(f); return { path: f, size: st.size, mtime: st.mtimeMs }; } catch { return { path: f, missing: true }; } });
    for (const f of filesIn(e.text, e.cwd, root)) if (!files.some((x) => x.path === f.path)) files.push(f);
    const rec = {
      id: `a${++seq}`, at: e.at || now(), pane: e.pane || 0, paneName: e.paneName || '', project: e.project || '', projectRoot: root, cwd: e.cwd || '',
      agent: e.agent || '', who: e.pane ? (e.verified ? 'verified' : 'unverified') : 'unknown', text: redact(e.text, 4000), claim: redact(e.claim, 300), files, source: e.source || 'report',
    };
    list.push(rec);
    if (list.length > MAX) list.shift();
    for (const f of listeners) { try { f(rec); } catch (err) { console.error('artifacts listener:', err.message); } }
    return rec;
  }
  // Files changed under root since `since`. Author unknown. At most `limit` files, four folders deep.
  function scan(root, { since = 0, limit = 200, depth = 4 } = {}) {
    const out = [];
    let looked = 0;
    const walk = (dir, d) => {
      let names;
      try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const n of names) {
        if (out.length >= limit || ++looked > 5000) return;
        const p = path.join(dir, n.name);
        if (n.isDirectory()) { if (d < depth && !SKIP.has(n.name) && (!n.name.startsWith('.') || n.name === '.runcom')) walk(p, d + 1); continue; }
        if (!n.isFile() || n.name.startsWith('.')) continue;
        try { const st = fs.statSync(p); if (st.mtimeMs >= since) out.push({ path: p, size: st.size, mtime: st.mtimeMs, who: 'unknown', source: 'scan' }); } catch {}
      }
    };
    if (root) walk(root, 1);
    return out.sort((a, b) => b.mtime - a.mtime);
  }
  return { add, scan, list: ({ projectRoot } = {}) => list.filter((a) => !projectRoot || a.projectRoot === projectRoot).slice().reverse(), onAdd: (f) => { listeners.add(f); return () => listeners.delete(f); } };
}

module.exports = { makeArtifacts, filesIn, inside };
