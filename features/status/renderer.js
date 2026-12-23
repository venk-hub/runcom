// SPDX-License-Identifier: Apache-2.0
// The window side of Status: what main.js judged goes onto each pane (p.ledger); renderer.js draws it. See status-contract.md.
(function () {
  'use strict';
  window.features.register('status', (api) => {
    const entries = new Map(); // pane id -> the latest entry
    const put = () => {
      for (const [id, entry] of entries) {
        const p = byId.get(id);
        if (!p || !p.alive) continue;
        const key = JSON.stringify(entry);
        if (p.ledgerKey === key) continue;
        p.ledgerKey = key;
        p.ledger = entry;
        renderStatus(p);
      }
    };
    const take = (data, keepNewer) => {
      for (const [id, entry] of Object.entries((data && data.entries) || {})) if (!keepNewer || !entries.has(Number(id))) entries.set(Number(id), entry);
      put();
    };
    api.on('ledger', (data) => take(data));
    api.invoke('snapshot').then((data) => take(data, true)).catch((err) => console.error('status: snapshot:', err.message));
    setInterval(put, 2000); // a tile moved here from another window has no entry yet, and nothing has changed to send one
    api.provide({ take });
  });
})();
