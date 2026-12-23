// Core problems the module engineers reported (documents qa/K*-fixes.md), each in a HIDDEN instance or with stand-ins.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runApp } = require('../../scripts/ux-harness');

test('a tile strip is drawn on its own tile, not at the edge of the window', { timeout: 60000 }, async () => {
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    await sleep(1000); await addTab(4, 'grid'); await sleep(1000);
    let api; features.register('deck', (a) => { api = a; });
    const p = cur.panes[0];
    const bar = api.tileBar(p.id); bar.textContent = 'receives';
    const b = bar.getBoundingClientRect(), t = p.el.getBoundingClientRect();
    return JSON.stringify({ inside: b.left >= t.left - 1 && b.right <= t.right + 1 && b.top >= t.top - 1 && b.bottom <= t.bottom + 1, b: [b.left, b.bottom, b.width], t: [t.left, t.bottom, t.width] }); })()`;
  const r = await runApp({ profile: 'existing', js });
  assert.ok(r.ok, r.error + r.log);
  assert.equal(r.value.inside, true, JSON.stringify(r.value));
});

test('a side panel takes its width from the grid, also after the window changes size', { timeout: 60000 }, async () => {
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    await sleep(1000);
    let api; features.register('deck', (a) => { api = a; });
    const s = api.registerPanel({ label: 'Side' }); s.open(); await sleep(200);
    const ws = document.getElementById('workspace');
    const wide = [ws.style.paddingRight, s.el.getBoundingClientRect().width];
    s.el.style.width = '200px'; window.dispatchEvent(new Event('resize')); await sleep(200);
    const narrow = ws.style.paddingRight;
    s.close();
    return JSON.stringify({ wide, narrow, closed: ws.style.paddingRight }); })()`;
  const r = await runApp({ profile: 'existing', js });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.equal(v.wide[0], `${v.wide[1]}px`);
  assert.equal(v.narrow, '200px');
  assert.equal(v.closed, '');
});

test('a key that is still held down does not reach a tile it was not pressed in', { timeout: 60000 }, async () => {
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    await sleep(1000);
    const p = cur.panes[0];
    const box = document.createElement('input'); document.body.append(box); box.focus();
    const key = (target, type, repeat) => { const e = new KeyboardEvent(type, { key: 'Enter', code: 'Enter', repeat, bubbles: true, cancelable: true }); target.dispatchEvent(e); return e.defaultPrevented; };
    const got = [];
    p.term.textarea.addEventListener('keydown', (e) => got.push(e.repeat));
    key(box, 'keydown', false);            // pressed in a box
    box.remove(); p.term.focus();          // which closes and hands the keyboard to the tile
    const leaked = [key(p.term.textarea, 'keydown', true), key(p.term.textarea, 'keydown', true)];
    key(p.term.textarea, 'keyup', false);
    const reached = got.length;
    key(p.term.textarea, 'keydown', false); key(p.term.textarea, 'keydown', true); // pressed in the tile: it repeats as usual
    return JSON.stringify({ leaked, reached, after: got }); })()`;
  const r = await runApp({ profile: 'existing', js });
  assert.ok(r.ok, r.error + r.log);
  assert.deepEqual(r.value, { leaked: [true, true], reached: 0, after: [false, true] });
});

test('a module can read the brief a pane was given', { timeout: 60000 }, async () => {
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    await sleep(1500);
    let api; features.register('deck', (a) => { api = a; });
    const p = cur.panes[0];
    const none = await api.brief(p.id);
    const long = 'echo ' + 'word '.repeat(60) + 'END';
    await api.sendText(p.id, long, { shell: true });
    await sleep(500);
    const given = await api.brief(p.id);
    return JSON.stringify({ none, whole: given.text === long, from: given.from }); })()`;
  const r = await runApp({ profile: 'existing', js });
  assert.ok(r.ok, r.error + r.log);
  assert.deepEqual(r.value, { none: null, whole: true, from: 0 });
});

test('the panes that wait are all looked at together, not one after another', async () => {
  const { makeHost } = require('../host');
  let now = 0, most = 0;
  const wc = { isDestroyed: () => false };
  const panes = new Map([1, 2, 3, 4].map((id) => [id, { p: { process: 'zsh' }, wc }]));
  const host = makeHost({
    userData: () => '/nonexistent', dir: '/nonexistent', names: [], panes,
    askRenderer: async () => [...panes.keys()].map((pane) => ({ pane, blocked: true, state: 'needs_input', cmd: 'x', screen: '' })),
    control: () => ({ person: { running: async (id) => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 50)); now--; return { run: id }; } } }),
  });
  await host.questions();
  assert.equal(most, 4);
});
