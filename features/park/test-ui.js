// SPDX-License-Identifier: Apache-2.0
// The parked card, menu and commands against a stand-in for the module API. Run: node --test features/park/test-ui.js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const code = fs.readFileSync(path.join(__dirname, 'renderer.js'), 'utf8');

class El {
  constructor(tag, cls, text) { this.tag = tag; this.children = []; this.listeners = {}; this.attributes = {}; this._text = text || ''; this._cls = new Set(String(cls || '').split(' ').filter(Boolean)); this.parent = null;
    this.classList = { add: (c) => this._cls.add(c), contains: (c) => this._cls.has(c), toggle: (c, on) => (on ? this._cls.add(c) : this._cls.delete(c)) }; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set innerHTML(v) { throw new Error('innerHTML must not be used'); }
  append(...n) { for (const c of n) { c.parent = this; this.children.push(c); } }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; }
  setAttribute(k, v) { this.attributes[k] = v; }
  addEventListener(k, fn) { this.listeners[k] = fn; }
  find(cls) { if (this._cls.has(cls)) return this; for (const c of this.children) { const f = c.find(cls); if (f) return f; } return null; }
}
const tick = () => new Promise((r) => setImmediate(r));
const settle = async () => { for (let i = 0; i < 6; i++) await tick(); };

const rec = (over) => ({ jid: 'aaaaaa', pane: 3, name: 'pricing', cwd: '/tmp', agent: 'claude', conv: 'c1', parkedAt: Date.now(), by: 0, report: { text: 'Done <b>bold</b>', at: 1 }, freedMB: 412, state: 'parked', ...over });

function start({ panes = [{ id: 7, jid: 'aaaaaa', agent: '' }], records = [], handlers = {} } = {}) {
  const w = { panes, records, calls: [], covers: new Map(), commands: {}, events: {}, timers: [], focused: panes[0] ? panes[0].id : 0 };
  const body = new El('body');
  const api = {
    h: (tag, cls, text) => new El(tag, cls, text),
    getPanes: () => w.panes.map((p) => ({ ...p })),
    focusedPane: () => w.focused,
    onPaneState: (fn) => { w.paneState = fn; },
    registerCommand: (c) => { w.commands[c.label] = c.run; },
    tileMenu: (fn) => { w.menu = fn; },
    tileCover: (id, o) => {
      if (!w.panes.some((p) => p.id === id)) return null;
      const el = new El('div');
      w.covers.set(id, { el, onReturn: o.onReturn });
      return { el, remove: () => w.covers.delete(id) };
    },
    on: (e, fn) => { w.events[e] = fn; },
    invoke: async (method, args) => {
      w.calls.push([method, args]);
      if (handlers[method]) return handlers[method](args, w);
      if (method === 'list') return { records: w.records };
      return { results: (args.panes || []).map((pane) => ({ pane, ok: true })) };
    },
  };
  let setup;
  const sandbox = {
    window: { features: { register: (_n, fn) => { setup = fn; } }, getSelection: () => '' },
    document: { body, querySelectorAll: () => body.children.filter((c) => c.classList.contains('ft-note')) },
    console, Date,
    setTimeout: (fn, ms) => { w.timers.push(fn); return w.timers.length; },
    setInterval: (fn) => { w.interval = fn; return 1; },
    clearInterval: () => { w.interval = null; },
  };
  vm.runInNewContext(code, sandbox);
  setup(api);
  w.changed = (list) => { w.records = list; w.events.changed({ records: list }); };
  w.card = (id) => { const c = w.covers.get(id); return c && c.el.find('pk-card'); };
  w.text = (id, cls) => w.card(id).find(cls).textContent;
  w.note = () => body.children.map((c) => c.textContent).join('|');
  w.count = (m) => w.calls.filter(([x]) => x === m).length;
  return w;
}

test('nothing is added when nothing is parked', async () => {
  const w = start();
  await settle();
  assert.equal(w.covers.size, 0);
  assert.equal(w.note(), '');
  assert.ok(!w.interval);
});

test('the card is matched by jid, not pane number, and shows the report as text', async () => {
  const w = start({ records: [rec()] });
  await settle();
  assert.deepEqual([...w.covers.keys()], [7]);
  assert.equal(w.text(7, 'pk-title'), 'pricing');
  assert.equal(w.text(7, 'pk-report'), 'Done <b>bold</b>');
  assert.match(w.text(7, 'pk-meta'), /^Parked at .*412 MB of memory freed$/);
  assert.equal(w.text(7, 'pk-status'), 'Return to wake');
  assert.match(w.text(7, 'pk-options'), /permission mode are not restored/);
});

test('a tile restored late is covered at the next look; one that moves to a new number is covered again', async () => {
  const w = start({ panes: [], records: [rec({ report: null, freedMB: 0 })] });
  await settle();
  assert.equal(w.covers.size, 0);
  w.panes = [{ id: 2, jid: 'aaaaaa', agent: '' }];
  w.interval();
  assert.deepEqual([...w.covers.keys()], [2]);
  assert.equal(w.card(2).find('pk-report').hidden, true);
  assert.doesNotMatch(w.text(2, 'pk-meta'), /memory/);
  w.panes = [{ id: 9, jid: 'aaaaaa', agent: '' }];
  w.interval();
  assert.deepEqual([...w.covers.keys()], [9]);
  w.changed([]);
  assert.equal(w.covers.size, 0);
  assert.ok(!w.interval, 'no timer is left when nothing is parked');
});

test('an old list() reply does not undo a newer "changed"', async () => {
  let release;
  const w = start({ handlers: { list: () => new Promise((r) => { release = r; }) } });
  w.changed([]);
  release({ records: [rec()] });
  await settle();
  assert.equal(w.covers.size, 0);
});

test('Return, a click and the menu together wake once; waking shows until the record goes', async () => {
  let release;
  const w = start({ records: [rec()], handlers: { wake: () => new Promise((r) => { release = r; }) } });
  await settle();
  w.covers.get(7).onReturn();
  w.card(7).listeners.click();
  w.menu(7)[0].run();
  assert.equal(w.count('wake'), 1);
  assert.deepEqual(w.calls.find(([m]) => m === 'wake')[1].panes[0], 7);
  assert.equal(w.text(7, 'pk-wake'), 'Waking…');
  w.records = [rec({ state: 'waking' })];
  release({ results: [{ pane: 7, ok: true }] });
  await settle();
  assert.match(w.text(7, 'pk-status'), /^Waking/);
  w.card(7).listeners.click();
  assert.equal(w.count('wake'), 1, 'still waking: no second wake');
  w.changed([]);
  assert.equal(w.covers.size, 0);
});

test('a refused or failed wake says why and can be tried again', async () => {
  const w = start({ records: [rec()], handlers: { wake: () => ({ results: [{ pane: 7, ok: false, code: 'gone', reason: 'the folder is gone.' }] }) } });
  await settle();
  w.commands['Wake this tile']();
  await settle();
  assert.equal(w.text(7, 'pk-status'), 'Could not wake it: the folder is gone. Press Return to try again.');
  w.covers.get(7).onReturn();
  await settle();
  assert.equal(w.count('wake'), 2);
  w.changed([rec({ error: 'Claude did not come back within 30 s' })]);
  assert.match(w.text(7, 'pk-status'), /Could not wake it/);
});

test('menu: Park only for Claude tiles, Wake only for parked ones; a refusal is a note', async () => {
  const panes = [{ id: 7, jid: 'aaaaaa', agent: '' }, { id: 8, jid: 'bbbbbb', agent: 'claude' }, { id: 9, jid: 'cccccc', agent: 'codex' }];
  const w = start({ panes, records: [rec()], handlers: { park: () => ({ results: [{ pane: 8, ok: false, code: 'working', reason: 'it is still working' }] }) } });
  await settle();
  assert.deepEqual(Array.from(w.menu(7), (i) => i.label), ['Wake']);
  assert.deepEqual(Array.from(w.menu(8), (i) => i.label), ['Park']);
  assert.equal(w.menu(9).length, 0);
  w.menu(8)[0].run();
  await settle();
  assert.equal(w.note(), '#8 was not parked: it is still working');
  w.focused = 8;
  w.commands['Wake this tile']();
  assert.equal(w.note(), 'This tile is not parked.');
});

test('Park all finished: one summary, also when there is nothing to park', async () => {
  let ids = [8, 9];
  const w = start({ handlers: {
    finished: () => ({ panes: ids, skipped: [{ pane: 4, code: 'working', reason: 'it is still working' }] }),
    park: () => ({ results: [{ pane: 8, ok: true, freedMB: 900 }, { pane: 9, ok: true, freedMB: 700 }] }),
  } });
  await settle();
  w.commands['Park all finished']();
  await settle();
  assert.equal(w.note(), 'Parked 2 tiles, 1.6 GB of memory freed. Left alone: #4 it is still working.');
  ids = [];
  w.commands['Park all finished']();
  await settle();
  assert.match(w.note(), /^Nothing to park/);
  assert.equal(w.count('park'), 1);
});

test('list() failing is quiet and tried again', async () => {
  let n = 0;
  const w = start({ handlers: { list: () => { if (!n++) throw new Error('no handler park.list'); return { records: [rec()] }; } } });
  await settle();
  assert.equal(w.note(), '');
  w.timers.shift()();
  await settle();
  assert.equal(w.covers.size, 1);
});
