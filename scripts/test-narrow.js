#!/usr/bin/env node
// Classic look at 700 px (hidden window of that size, GRIDTERM_WIN_SIZE): nothing runs past the right edge, the tab chip does not overlap a button.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runApp } = require('./ux-harness');

test('Classic at 700 px: no toolbar item past the edge, the tab chip clear of the buttons', { timeout: 60000 }, async () => {
  const js = `(async () => { await new Promise((r) => setTimeout(r, 1500));
    const vis = (e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
    const items = [...document.querySelectorAll('#toolbar > button, #toolbar > .brand')].filter(vis).map((e) => { const r = e.getBoundingClientRect(); return { id: e.id || 'brand', l: r.left, r: r.right }; });
    const tab = document.querySelector('#tabs .tab.active').getBoundingClientRect();
    const tabs = document.getElementById('tabs').getBoundingClientRect();
    const visibleTabRight = Math.min(tab.right, tabs.right);
    const first = items.filter((x) => x.id !== 'brand' && x.id !== 'btn-new-tab').sort((a, b) => a.l - b.l)[0];
    return JSON.stringify({ w: innerWidth, past: items.filter((x) => x.r > innerWidth).map((x) => x.id), clear: !first || visibleTabRight <= first.l });
  })()`;
  for (const profile of ['existing', 'fresh']) {
    const r = await runApp({ profile, appearance: 'classic', js, env: { GRIDTERM_WIN_SIZE: '700x600' }, timeout: 40000 });
    assert.ok(r.ok, r.error + r.log);
    assert.equal(r.value.w, 700);
    assert.deepEqual(r.value.past, [], profile + ': past the right edge');
    assert.ok(r.value.clear, profile + ': the tab chip overlaps a button');
  }
});
