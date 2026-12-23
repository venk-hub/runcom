// SPDX-License-Identifier: Apache-2.0
// "Set up this folder for agents?": main-process part. The work itself is bin/init.js (the same as `runcom init`).
// <userData>/features/setup.json keeps, per folder, that the card was shown or answered "Not now"; nothing else.
'use strict';
const fs = require('fs');
const path = require('path');
const INIT = require('../../bin/init');

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(String(p)); } };

exports.register = (api) => {
  const store = api.store();
  const records = new Map(); // folder -> what the last click added, for Undo (this run only)
  const opts = (root) => ({ trusted: INIT.trustedIn(api.userData(), root) });
  const mark = (root, answer) => store.update((d) => ({ ...(d || {}), [real(root)]: answer }));
  api.handle('state', ({ root }) => ({ ...INIT.status(root), answer: (store.get() || {})[real(root || '')] || '', undoable: records.has(real(root || '')) }));
  api.handle('preview', ({ root }) => INIT.preview(root, opts(root)));
  api.handle('shown', ({ root }) => { mark(root, 'shown'); });
  api.handle('decline', ({ root }) => { mark(root, 'no'); });
  api.handle('apply', ({ root }) => {
    const r = INIT.setUp(root, opts(root));
    if (!r.ok) return { ok: false, error: r.error };
    if (!r.already) records.set(real(root), r.record);
    mark(root, 'yes');
    return { ok: true, line: r.line, messages: r.messages };
  });
  api.handle('undo', ({ root }) => {
    const record = records.get(real(root));
    if (!record) return { ok: false, messages: ['there is nothing to undo'] };
    records.delete(real(root));
    return INIT.undo(root, record);
  });
};
