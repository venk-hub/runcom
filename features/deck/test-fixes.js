// SPDX-License-Identifier: Apache-2.0
// Fast behaviour checks for the QA fixes: renderer.js runs against a small stand-in window, so timing is exact.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, 'renderer.js'), 'utf8');

function deck({ questions, panes, boxHeight = 0 }) {
  const world = { questions, panes, sent: [], clock: 1000, timers: [], hold: null, pill: {}, commands: [] };
  let doc;
  class El {
    constructor(tag, cls = '', text) { this.tag = tag; this.className = cls; this.text = text || ''; this.kids = []; this.dataset = {}; this.on = {}; this.attrs = {}; this.scrollTop = 0; this.parent = null; this.root = false;
      this.classList = { add: () => {}, remove: () => {} }; this.clientHeight = 100; }
    get scrollHeight() { return /ft-deck-box/.test(this.className) && boxHeight ? boxHeight : this.clientHeight; }
    get isConnected() { return this.root || !!(this.parent && this.parent.isConnected); }
    get textContent() { return this.text + this.kids.map((k) => k.textContent).join(' '); }
    append(...k) { for (const x of k) { x.parent = this; this.kids.push(x); } }
    replaceChildren(...k) { for (const x of this.kids) x.parent = null; this.kids = []; this.append(...k); }
    all() { return this.kids.flatMap((k) => [k, ...k.all()]); }
    querySelector(s) { return this.all().find((e) => e.className.split(' ').includes(s.slice(1))) || null; }
    querySelectorAll() { return this.all().filter((e) => e.tag === 'button'); }
    addEventListener(t, f) { (this.on[t] = this.on[t] || []).push(f); }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    focus() { doc.activeElement = this; }
    contains(e) { return e === this || this.all().includes(e); }
  }
  doc = { activeElement: null };
  const body = new El('div'); body.root = true;
  let hooks, state;
  const surface = { body, el: body, isOpen: false,
    open() { if (this.isOpen) return; this.isOpen = true; hooks.onOpen(); },
    close() { if (!this.isOpen) return; this.isOpen = false; hooks.onClose(); },
    toggle() { if (this.isOpen) this.close(); else this.open(); } };
  const api = {
    h: (t, c, x) => new El(t, c, x),
    registerOverlay: (o) => { hooks = o; return surface; },
    addPill: (o) => { Object.assign(world.pill, o); return { set: (v) => Object.assign(world.pill, v) }; },
    registerCommand: (c) => world.commands.push(c), provide: () => {},
    onPaneState: (f) => { state = f; },
    getPanes: () => world.panes,
    questions: () => { const copy = world.questions.map((q) => ({ ...q })); return world.hold ? world.hold.then(() => copy) : Promise.resolve(copy); },
    answer: async (q, key) => { world.sent.push([q.pane, key]); },
    goToPane: () => {},
  };
  const ctx = { window: { addEventListener: () => {}, features: { register: (_, f) => f(api) } }, document: doc,
    Date: { now: () => world.clock }, setTimeout: (f, ms) => { world.timers.push({ f, at: world.clock + ms }); return world.timers.length; },
    clearTimeout: (n) => { if (world.timers[n - 1]) world.timers[n - 1].f = null; },
    cur: null, byId: new Map(), acknowledge: () => {}, notice: () => {} };
  vm.runInNewContext(source, ctx);
  const flush = () => new Promise((r) => setImmediate(r));
  Object.assign(world, { surface, body, doc, flush });
  world.open = async () => { surface.open(); await flush(); world.clock += 500; };
  world.key = async (key, target = body) => { let prevented = false; const e = { key, target, preventDefault: () => { prevented = true; }, stopPropagation: () => {} }; for (const f of body.on.keydown) f(e); await flush(); return prevented; };
  world.event = async (v) => { state(v); await flush(); };
  world.advance = async (ms) => { world.clock += ms; for (const t of world.timers) if (t.f && t.at <= world.clock) { const f = t.f; t.f = null; f(); await flush(); } await flush(); };
  world.text = () => body.textContent;
  world.box = () => body.querySelector('.ft-deck-box');
  return world;
}
const pane = (id, state = 'needs') => ({ id, name: 'codex', state });
const q = (n, extra = {}) => ({ id: `${n}:1`, pane: n, kind: 'permission', agent: 'codex', readable: true, since: n, title: `Question of ${n}`, excerpt: `$ run ${n}`,
  choices: [{ label: 'yes', key: 'y' }, { label: 'no', key: 'esc' }], ...extra });

test('a number pressed before the card is drawn answers nothing', async () => {
  const d = deck({ questions: [q(2)], panes: [pane(2)] });
  await d.open();
  d.surface.close();
  let release; d.hold = new Promise((r) => { release = r; });
  d.surface.open(); d.clock += 1000;
  await d.key('1');
  d.hold = null; release(); await d.flush();
  assert.deepEqual(d.sent, []);
});

test('Return sends nothing after reopening, or on a focused Close button', async () => {
  const d = deck({ questions: [q(2)], panes: [pane(2)] });
  await d.open();
  await d.key('ArrowDown');
  d.surface.close();
  await d.open();
  await d.key('Enter');
  assert.deepEqual(d.sent, [], 'a row chosen before closing is forgotten');
  await d.key('ArrowDown');
  const prevented = await d.key('Enter', d.body.all().find((e) => e.tag === 'button' && e.textContent === 'Close'));
  assert.deepEqual(d.sent, []);
  assert.equal(prevented, false, 'Return presses the focused button');
});

test('the card in front does not change when another tile starts waiting', async () => {
  const failed = q(4, { kind: 'failed', readable: false, choices: [] });
  const d = deck({ questions: [failed], panes: [pane(4, 'error')] });
  await d.open();
  d.questions = [failed, q(2)]; d.panes = [pane(2), pane(4, 'error')];
  await d.event({ id: 2, state: 'needs' });
  assert.match(d.text(), /#4/);
  assert.match(d.text(), /2 of 2/);
});

test('a long box keeps its place when another tile changes and on a second ↓', async () => {
  const d = deck({ questions: [q(2)], panes: [pane(2), { id: 3, state: null }], boxHeight: 160 });
  await d.open();
  await d.key('ArrowDown');
  const at = d.box().scrollTop;
  assert.ok(at > 0);
  await d.event({ id: 3, state: null });
  assert.equal(d.box().scrollTop, at, 'another tile changed');
  await d.key('ArrowDown');
  assert.equal(d.box().scrollTop, at, 'a second press moves to the choices, not back to the top');
  d.clock += 500;
  await d.key('1');
  assert.deepEqual(d.sent, [[2, 'y']]);
});

test('after your answer the card says Sent, not "no longer needs you"', async () => {
  const d = deck({ questions: [q(2), q(3)], panes: [pane(2), pane(3)] });
  await d.open();
  await d.key('1');
  d.questions = [q(3)]; d.panes = [pane(2, null), pane(3)];
  await d.event({ id: 2, state: null });
  assert.match(d.text(), /Sent to #2 ✓/);
  assert.doesNotMatch(d.text(), /no longer needs you/);
  await d.advance(1000);
  assert.match(d.text(), /Question of 3/);
  assert.deepEqual(d.sent, [[2, 'y']]);
});

test('the row moved to with ↓ is marked as selected', async () => {
  const d = deck({ questions: [q(2)], panes: [pane(2)] });
  await d.open();
  await d.key('ArrowDown'); await d.key('ArrowDown');
  const rows = d.body.all().filter((e) => e.attrs['aria-selected']);
  assert.deepEqual(rows.map((r) => r.attrs['aria-selected']), ['false', 'true']);
});

test('the pill count follows the tiles even while the questions are still being read', async () => {
  const d = deck({ questions: [], panes: [] });
  await d.flush();
  d.hold = new Promise(() => {});
  d.panes = [pane(2), pane(3)];
  await d.event({ id: 3, state: 'needs' });
  assert.equal(d.pill.text, 'Decide (2)');
});

test('typing "decide" in the palette finds the command', () => {
  const d = deck({ questions: [], panes: [] });
  assert.match(d.commands[0].label.toLowerCase(), /answer waiting questions.*decide/);
});

test('each choice is listed once, is clickable, and long rule lines take one line', async () => {
  const d = deck({ questions: [q(2, { excerpt: '─'.repeat(100) + '\n$ run 2' })], panes: [pane(2)] });
  await d.open();
  const buttons = d.body.all().filter((e) => e.tag === 'button' && /yes/.test(e.textContent));
  assert.equal(buttons.length, 1);
  assert.equal(d.box().textContent, '─'.repeat(24) + '\n$ run 2');
  d.clock += 500;
  for (const f of buttons[0].on.click) f();
  await d.flush();
  assert.deepEqual(d.sent, [[2, 'y']]);
  const css = fs.readFileSync(path.join(__dirname, 'style.css'), 'utf8');
  assert.match(css, /max-height: 600px/);
});

test('a Claude card says where the other choices are, in the COPY words, with an amber pill', async () => {
  const claude = q(2, { agent: 'claude', excerpt: 'Do you want to proceed?\n❯ 1. Yes\n  2. Yes, and always allow\n  3. No', choices: [{ label: 'Yes', key: '1' }, { label: 'No', key: '3' }] });
  const d = deck({ questions: [claude], panes: [pane(2)] });
  await d.open();
  assert.match(d.text(), /other choices can only be picked in the pane/);
  assert.match(d.text(), /Typing stays on this card/);
  assert.match(fs.readFileSync(path.join(__dirname, 'style.css'), 'utf8'), /\.ft-pill\.ft-mod-deck \{[^}]*var\(--amber\)/);
});

test('a pane that moves on 1.5 s or 4 s after your answer still reads Sent', async () => {
  for (const late of [1500, 4000]) {
    const d = deck({ questions: [q(2)], panes: [pane(2)] });
    await d.open();
    await d.key('1');
    for (let t = 0; t < late; t += 500) await d.advance(500);
    if (late < 3000) assert.doesNotMatch(d.text(), /still needs you/);
    d.questions = []; d.panes = [pane(2, null)];
    await d.event({ id: 2, state: null });
    assert.doesNotMatch(d.text(), /no longer needs you/, `${late} ms`);
    if (late > 3000) assert.match(d.text(), /Sent to #2 ✓/);
  }
});

test('the pill counts a change to the front card too', async () => {
  const d = deck({ questions: [q(2), q(3)], panes: [pane(2), pane(3)] });
  await d.open();
  d.panes = [pane(2, null), pane(3)];
  await d.event({ id: 2, state: null });
  assert.equal(d.pill.text, 'Decide (1)');
});

test('opening the deck never says "question changed" about a card you have not seen', async () => {
  const d = deck({ questions: [q(2)], panes: [pane(2)] });
  await d.open();
  d.surface.close();
  d.questions = [q(2, { excerpt: '$ run something else' })];
  await d.open();
  assert.match(d.text(), /something else/);
  assert.doesNotMatch(d.text(), /question changed/);
});

test('a grid that keeps changing does not leave the card on "Checking panes"', async () => {
  const d = deck({ questions: [q(2)], panes: [pane(2)] });
  await d.flush();
  const releases = [];
  d.hold = { then: (f) => new Promise((r) => releases.push(() => r(f()))) };
  d.surface.open();
  for (let i = 0; i < 3; i++) await d.event({ id: 9, state: null });
  releases.shift()(); await d.flush(); await d.flush();
  assert.match(d.text(), /Question of 2/);
});

test('a double press during a slow read sends once, and Esc during it sends nothing', async () => {
  for (const leave of [false, true]) {
    const d = deck({ questions: [q(2)], panes: [pane(2)] });
    await d.open();
    let release; d.hold = new Promise((r) => { release = r; });
    await d.key('1'); await d.key('1');
    if (leave) d.surface.close(); else assert.match(d.text(), /Sending your answer to #2/);
    d.hold = null; release();
    for (let i = 0; i < 5; i++) await d.flush();
    assert.deepEqual(d.sent, leave ? [] : [[2, 'y']]);
  }
});
