// SPDX-License-Identifier: Apache-2.0
// End to end in a HIDDEN instance: a stand-in agent reports working, rewrites a chart and a page, reports done.
// The control appears on its tile; the view shows both files as changed and the third as not listed.
'use strict';
require('../../scripts/temp-clean');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { runApp } = require('../../scripts/ux-harness');

function png(barHeight) {
  const W = 120; const H = 80;
  const raw = Buffer.alloc((W * 3 + 1) * H, 0xff);
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0;
    for (let x = 40; x < 60; x++) if (y >= H - barHeight) raw.set([30, 90, 200], y * (W * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const page = (total) => `<!doctype html><title>Report</title><h1>Sales</h1><p>Total: ${total}</p><p>Region: north</p>`;

test('a stand-in agent changes a chart and a page: the tile offers Before and after, and the view shows both', { timeout: 100000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'proof-e2e-')));
  fs.writeFileSync(path.join(root, 'chart.png'), png(20));
  fs.writeFileSync(path.join(root, 'report.html'), page(31));
  fs.writeFileSync(path.join(root, 'same.html'), page(1));
  fs.writeFileSync(path.join(root, 'new.png'), png(60)); // copied over chart.png by the agent
  fs.writeFileSync(path.join(root, 'fake.sh'), [
    "printf '\\033]7501;state=idle\\007'", 'sleep 8', // time for the first copies
    "printf '\\033]7501;state=working\\007'", 'sleep 3',
    'cp new.png chart.png', "printf '%s' '" + page(29) + "' > report.html", 'sleep 2',
    "printf '\\033]7501;state=done\\007'", 'sleep 60', ''].join('\n'));
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (f, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const v = f(); if (v) return v; await sleep(250); } return null; };
    const quietBefore = !document.querySelector('.ft-mod-proof');
    await sleep(1500);
    const id = document.querySelector('.pane') && [...byId.keys()][0];
    window.term.write(id, '(exec -a claude /bin/bash fake.sh)\\r');
    const bar = await until(() => document.querySelector('.proof-open'), 30000);
    const barText = bar && bar.textContent;
    if (bar) bar.click();
    await until(() => document.querySelector('.proof-item'), 8000);
    const items = [...document.querySelectorAll('.proof-item')].map((e) => e.textContent);
    const summaries = [];
    for (let i = 0; i < items.length; i++) {
      document.querySelectorAll('.proof-item')[i].click();
      await sleep(2500);
      summaries.push((document.querySelector('.proof-summary') || {}).textContent || '');
    }
    const words = (document.querySelector('.proof-body') || {}).textContent || '';
    return JSON.stringify({ quietBefore, barText, items, summaries, words });
  })()`;
  const r = await runApp({ profile: 'existing', root, js, timeout: 80000, delay: 75000 });
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.ok(v.quietBefore, 'nothing on screen before there is something to show');
  assert.equal(v.barText, 'Before and after: 2 files changed');
  assert.equal(v.items.length, 2, JSON.stringify(v.items));
  assert.ok(v.items.some((t) => t.startsWith('chart.png')) && v.items.some((t) => t.startsWith('report.html')), JSON.stringify(v.items));
  for (const s of v.summaries) assert.ok(s && !/not built|nothing changed|could not/i.test(s), JSON.stringify(v.summaries));
  assert.match(v.words, /does not mean correct/);
});
