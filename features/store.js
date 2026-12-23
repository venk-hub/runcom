// SPDX-License-Identifier: Apache-2.0
// One small JSON file per module under <userData>/features/, mode 0600, written atomically, with a schema version.
// Main process only (every window shares it). Nothing is created until the first write.
'use strict';
const fs = require('fs');
const path = require('path');

const NAME = /^[a-z][a-z0-9-]{0,39}$/;

// version: the schema your module writes now. migrate(data, fromVersion) upgrades an older file.
function makeStore(dir, name, { version = 1, migrate } = {}) {
  if (!NAME.test(String(name))) throw new Error(`bad store name "${name}"`);
  const file = path.join(dir, `${name}.json`);
  // -> { data, newer }. data is null when there is nothing (or nothing readable). newer: written by a later version.
  function load() {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { data: null, newer: false }; throw e; }
    let doc;
    try { doc = JSON.parse(raw); if (!doc || typeof doc.v !== 'number') throw new Error('no version'); } catch {
      try { fs.renameSync(file, `${file}.bad-${Date.now()}`); } catch {} // kept for the person, never silently overwritten
      return { data: null, newer: false };
    }
    if (doc.v > version) return { data: null, newer: true };
    return { data: doc.v < version && migrate ? migrate(doc.data, doc.v) : doc.data, newer: false };
  }
  function set(data) {
    if (load().newer) throw new Error(`${name}.json was written by a newer Runcom: it is left alone`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: version, data }) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
    return data;
  }
  return {
    file,
    get: () => load().data,
    set,
    // Read, change and write in one step: fn(data) returns what to store.
    update: (fn) => set(fn(load().data)),
  };
}

module.exports = { makeStore };
