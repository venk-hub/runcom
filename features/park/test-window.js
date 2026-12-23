// SPDX-License-Identifier: Apache-2.0
// The card on the real window API in a hidden instance (no visible window, temporary data folders): the real tileCover,
// focus, Return and layout. main.js is stood in for, except in the last test. Run: node --test features/park/test-window.js
// PARK_SHOTS=<folder> also writes a screenshot per appearance.
'use strict';
require('../../scripts/temp-clean');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runApp, existingSession } = require('../../scripts/ux-harness');

const SOURCE = fs.readFileSync(path.join(__dirname, 'renderer.js'), 'utf8');

// Loads renderer.js a second time, on the real api, with list / wake / park answered here.
const STAND_IN = `
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const T = window.parkTest = { records: [], calls: [], changed: null };
  window.features.register('parktest', (real) => {
    const api = { ...real, on: (_e, fn) => { T.changed = (list) => { T.records = list; fn({ records: list }); }; },
      invoke: async (m, a) => { T.calls.push(m); if (m === 'list') return { records: T.records }; await wait(T.delay || 0); return { results: a.panes.map((pane) => ({ pane, ok: false, reason: T.reason || 'the folder is gone' })) }; } };
    const window_ = { features: { register: (_n, setup) => setup(api) }, getSelection: () => window.getSelection() };
    ((window) => {
${SOURCE}
    })(window_);
  });
`;

const script = (body) => `(async () => { ${STAND_IN}
  const out = {};
  try {
    await wait(2500);
    const pane = shownTab(curProject).panes[0];
    setFocus(pane); pane.term.focus();
    window.term.write(pane.id, 'echo PARKED-SCREEN-BELOW-THE-CARD\\r');
    await wait(600);
    const parked = { jid: pane.jid, pane: 999, name: 'pricing page', parkedAt: Date.now(), freedMB: 412, state: 'parked',
      report: { text: 'Done: the pricing page is rebuilt.\\n<img src=x onerror=alert(1)>\\nTwo tests added, all green.', at: Date.now() } };
    ${body}
  } catch (e) { out.failed = e.stack; }
  return JSON.stringify(out);
})()`;

const run = async (body, opts = {}) => {
  const r = await runApp({ profile: 'existing', js: script(body), ...opts });
  assert.ok(r.ok, `${r.error}\n${r.log}`);
  const v = typeof r.value === 'string' ? JSON.parse(r.value) : r.value;
  assert.equal(v.failed, undefined, v.failed);
  return v;
};

test('the cover takes the keyboard; Return, click and the button wake; it goes when the record goes', { timeout: 60000 }, async () => {
  const v = await run(`
    out.before = document.querySelectorAll('.ft-cover').length;
    T.changed([parked]);
    const cover = pane.el.querySelector('.pk-cover');
    out.covered = !!cover;
    out.focus = document.activeElement === cover;
    pane.term.focus();
    out.stillOnCover = document.activeElement === cover;
    const card = cover.querySelector('.pk-card');
    out.text = card.innerText;
    out.injected = card.querySelectorAll('img').length;
    const fits = () => { const a = cover.getBoundingClientRect(), b = card.querySelector('.pk-wake').getBoundingClientRect(); return b.height > 0 && b.top >= a.top && b.bottom <= a.bottom; };
    out.fits = fits();
    out.kbd = card.querySelector('.pk-status kbd')?.textContent;
    out.boxed = parseFloat(getComputedStyle(card.querySelector('kbd')).borderTopWidth);
    const enter = () => cover.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    const wakes = () => T.calls.filter((m) => m === 'wake').length;
    enter(); await wait(150); out.byReturn = wakes();
    out.why = card.querySelector('.pk-status').textContent;
    card.click(); await wait(150); out.byClick = wakes();
    const button = card.querySelector('.pk-wake');
    const range = document.createRange(); range.selectNodeContents(card.querySelector('.pk-report'));
    window.getSelection().removeAllRanges(); window.getSelection().addRange(range);
    card.click(); await wait(150); out.selecting = wakes();
    T.delay = 300; button.focus(); button.click(); await wait(100);
    out.keptWhileWaking = document.activeElement === cover;
    await wait(400); out.byButton = wakes();
    out.keptAfter = document.activeElement === cover;
    window.getSelection().removeAllRanges(); T.delay = 0;
    out.menu = window.features._tileMenu(pane.id).map((i) => i.label);
    cover.parentElement.style.height = '120px'; cover.parentElement.style.flex = 'none'; await wait(200);
    out.smallFits = fits();
    out.smallText = card.innerText;
    cover.parentElement.style.height = '140px'; cover.parentElement.style.width = '260px';
    T.reason = 'Claude did not come back within 30 seconds; the conversation is kept and the folder is where it was, so try once more';
    enter(); await wait(200); out.narrowFits = fits();
    T.changed([]);
    out.gone = !pane.el.querySelector('.ft-cover');
    out.back = document.activeElement === pane.term.textarea;
  `);
  assert.equal(v.before, 0);
  assert.equal(v.kbd, 'Return');
  assert.ok(v.boxed >= 1, 'the key is boxed');
  assert.ok(v.covered && v.focus && v.stillOnCover, JSON.stringify(v));
  assert.match(v.text, /pricing page[\s\S]*412 MB of memory freed[\s\S]*Return to wake[\s\S]*permission mode are not restored/);
  assert.match(v.text, /<img src=x/);
  assert.equal(v.injected, 0);
  assert.ok(v.fits && v.smallFits, JSON.stringify(v));
  assert.match(v.smallText, /pricing page[\s\S]*Wake/);
  assert.deepEqual([v.byReturn, v.byClick, v.selecting, v.byButton], [1, 2, 2, 3]);
  assert.ok(v.keptWhileWaking && v.keptAfter && v.narrowFits, JSON.stringify(v));
  assert.match(v.why, /Could not wake it: the folder is gone\. Press Return to try again\./);
  assert.ok(v.menu.includes('Wake'));
  assert.ok(v.gone && v.back, JSON.stringify(v));
});

const SHOTS = process.env.PARK_SHOTS;
test('screenshots in every appearance', { skip: !SHOTS, timeout: 300000 }, async () => {
  for (const appearance of ['classic', 'phosphor', 'void', 'hud', 'aurora', 'blueprint']) {
    await run(`T.changed([parked]);`, { appearance, shot: path.join(SHOTS, `park-${appearance}.png`), delay: 7000 });
  }
});

test('a saved record covers the restored tile, and a real wake that cannot work says why on the card', { timeout: 60000 }, async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gt-park-')));
  const data = path.join(base, 'userdata');
  const jid = 'p2f0e59745';
  const gone = path.join(base, 'no-such-folder');
  fs.mkdirSync(path.join(data, 'features'), { recursive: true });
  fs.writeFileSync(path.join(data, 'session.json'), JSON.stringify(existingSession(base)));
  fs.writeFileSync(path.join(data, 'notice.json'), JSON.stringify({ version: require('../../control').NOTICE.version, acceptedAt: new Date().toISOString() }));
  const rec = { jid, pane: 41, name: 'saved tile', cwd: gone, sessionCwd: gone, agent: 'claude', conv: '11111111-2222-3333-4444-555555555555', parkedAt: Date.now() - 90000000, by: 0, createdBy: null, report: { text: 'Saved report.', at: 1 }, freedMB: 1500 };
  fs.writeFileSync(path.join(data, 'features', 'park.json'), JSON.stringify({ v: 1, data: { records: { [jid]: rec } } }));
  try {
    const r = await runApp({ profile: 'existing', root: base, env: { GRIDTERM_USER_DATA: data }, js: `(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (fn) => { for (let i = 0; i < 100; i++) { const v = fn(); if (v) return v; await wait(100); } return null; };
      const cover = await until(() => document.querySelector('.pk-cover'));
      if (!cover) return JSON.stringify({ cover: false });
      await wait(500);
      const out = { cover: true, covers: document.querySelectorAll('.pk-cover').length, text: cover.innerText, focus: document.activeElement === cover };
      const button = cover.querySelector('.pk-wake');
      button.focus(); button.click();
      out.why = await until(() => /Could not wake/.test(cover.querySelector('.pk-status').textContent) && cover.querySelector('.pk-status').textContent);
      out.still = cover.isConnected && document.activeElement === cover;
      return JSON.stringify(out);
    })()` });
    assert.ok(r.ok, `${r.error}\n${r.log}`);
    const v = JSON.parse(typeof r.value === 'string' ? r.value : JSON.stringify(r.value));
    assert.ok(v.cover && v.covers === 1 && v.focus && v.still, JSON.stringify(v));
    assert.match(v.text, /saved tile[\s\S]*1\.5 GB of memory freed[\s\S]*Saved report\./);
    assert.match(v.why, /its folder is gone/);
  } finally { fs.rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); }
});

test('screenshots: light Classic theme, and a failed wake in a small tile', { skip: !SHOTS, timeout: 90000 }, async () => {
  await run(`applyTheme('Basic (Light)'); await wait(300); T.changed([parked]);`, { appearance: 'classic', shot: path.join(SHOTS, 'park-light.png'), delay: 7000 });
  await run(`T.changed([{ ...parked, error: 'its folder is gone: /Users/someone/Projects/a-rather-long-folder-name/pricing' }]);
    const body = pane.el.querySelector('.pane-body'); body.style.flex = 'none'; body.style.height = '150px'; body.style.width = '300px';`, { shot: path.join(SHOTS, 'park-small.png'), delay: 7000 });
});
