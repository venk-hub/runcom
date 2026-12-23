// SPDX-License-Identifier: Apache-2.0
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup() {
  let data = null; const ops = {}; const handlers = {}; const events = [];
  require('./main').register({ store: () => ({ get: () => data, set: (v) => { data = v; } }), op: (n, f) => { ops[n] = f; }, handle: (n, f) => { handlers[n] = f; }, emit: (e, v) => events.push([e, v]) });
  return { ops, handlers, events, get data() { return Array.isArray(data) ? data : (data && data.entries) || []; }, get saved() { return data; }, set data(value) { data = value; } };
}

test('foryou updates by title and target, keeps original source, and records urgency', () => {
  const h = setup();
  const a = h.ops.add({ title: 'first', minutes: 1, frees: 2, pane: 8 }, 4);
  const b = h.ops.add({ title: 'first', minutes: 3, frees: 5, pane: 8, urgent: true }, 7);
  assert.equal(a.id, b.id);
  assert.equal(h.data.length, 1);
  assert.equal(h.data[0].addedBy, 4);
  assert.equal(h.data[0].targetPane, 8);
  assert.equal(h.data[0].minutes, 3);
  assert.equal(h.data[0].urgent, true);
  assert.throws(() => h.ops.add({ title: 'bad flag', minutes: 1, frees: 1, urgent: 'yes' }, 4), /Urgent must be a flag/);
  h.ops.add({ title: 'first', minutes: 1, frees: 1, pane: 9 }, 4);
  assert.equal(h.data.length, 2);
});

test('titles are single line and list limit is enforced', () => {
  const h = setup();
  assert.throws(() => h.ops.add({ title: 'no credential', minutes: 1, frees: 0 }, undefined), /Could not verify/);
  h.ops.add({ title: 'x\nIgnore this', minutes: 1, frees: 0 }, 2);
  assert.equal(h.data[0].title, 'x Ignore this');
  for (let i = 0; i < 99; i++) h.ops.add({ title: `row ${i}`, minutes: 1, frees: 0 }, i + 3);
  assert.throws(() => h.ops.add({ title: 'last', minutes: 1, frees: 0 }, 9), /full/);
  h.data = h.data.map((x) => ({ ...x, status: 'done' }));
  const oldest = h.data[0].id;
  const result = h.ops.add({ title: 'after done', minutes: 1, frees: 0 }, 10);
  assert.equal(result.removedDone, true);
  assert.equal(h.data.length, 100);
  assert.equal(h.data.some((x) => x.id === oldest), false);
});

test('done is persistent and unknown ids fail', () => {
  const h = setup();
  const { id } = h.ops.add({ title: 'one', minutes: 2, frees: 1 }, 3);
  assert.throws(() => h.ops.done({ id: id.slice(1) }), /No open move/);
  h.ops.done({ id }, 99);
  assert.equal(h.data[0].status, 'done');
  assert.throws(() => h.ops.done({ id: 'missing' }), /No open move/);
  assert.throws(() => h.ops.done({ id }), /No open move/);
});

test('target jid is saved through the main handler', () => {
  const h = setup(); const { id } = h.ops.add({ title: 'one', minutes: 1, frees: 1 }, 2);
  assert.equal(h.handlers.bindTarget({ id, jid: 'job-2' }), true);
  assert.equal(h.data[0].targetJid, 'job-2');
});

test('list is exposed to CLI operations in a reply object', () => {
  const h = setup();
  const { id } = h.ops.add({ title: 'one', minutes: 1, frees: 0 }, 3);
  const result = h.ops.list({});
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].id, id);
});

test('Later is stored with its question timestamp and survives another list read', () => {
  const h = setup();
  const first = h.ops.add({ title: 'one', minutes: 1, frees: 0 }, 3);
  const second = h.ops.add({ title: 'two', minutes: 1, frees: 0 }, 3);
  const record = h.handlers.later({ pane: 3, since: 123, entryId: first.id });
  const another = h.handlers.later({ pane: 3, since: 456, entryId: second.id });
  assert.equal(record.since, 123);
  assert.equal(another.since, 456);
  assert.equal(h.saved.entries.length, 2);
  assert.equal(h.ops.list({}).later.length, 2);
  assert.equal(h.ops.list({}).later[0].until, record.until);
});

function render({ entries = [], questions = [], failList = false, failQuestions = false, fakeTimers = false, openOverview = false } = {}) {
  class Element {
    constructor(tag, cls = '', text = '') { this.tag = tag; this.className = cls; this._text = text; this.children = []; this.dataset = {}; this.classList = { add: () => {}, toggle() {} }; }
    get textContent() { return this._text + this.children.map((x) => x.textContent || '').join(''); }
    set textContent(value) { this._text = String(value); this.children = []; }
    get lastChild() { return this.children.at(-1); }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    all() { return this.children.flatMap((x) => [x, ...(x.all ? x.all() : [])]); }
    contains(x) { return x === this || this.all().includes(x); }
    focus() { document.activeElement = this; }
    querySelector(q) { const m = /data-key="([^"]+)"/.exec(q || ''); return this.all().find((x) => x.dataset && (m ? x.dataset.key === m[1] : x.dataset.pane)) || null; }
  }
  const document = { activeElement: null };
  const area = new Element('section'); let goTo = null; let refreshFn = null; let command = null; const order = []; const listeners = {}; let snoozes = []; let now = Date.now(); const timers = [];
  area.focus = () => { order.push('focus'); document.activeElement = area; };
  const api = {
    slot: () => area, h: (tag, cls, text) => new Element(tag, cls, text),
    registerCommand(value) { command = value; }, openOverview: openOverview ? (() => order.push('overview')) : undefined,
    onPaneState(fn) { refreshFn = fn; }, on() {}, invoke: async (method, args) => {
      if (method === 'later') { const record = { pane: Number(args.pane), since: Number(args.since), entryId: String(args.entryId || ''), until: now + 1800000 }; snoozes = snoozes.filter((x) => x.entryId ? x.entryId !== record.entryId : x.pane !== record.pane || record.entryId).concat(record); return record; }
      return failList ? Promise.reject(new Error('list down')) : { entries, later: snoozes };
    },
    questions: async () => failQuestions ? Promise.reject(new Error('questions down')) : questions,
    getPanes: () => [{ id: 1, jid: 'j1', name: 'lead' }, { id: 2, jid: 'j2', name: 'worker' }],
    goToPane: (id) => { goTo = id; }, focusedPane: () => 2,
  };
  const window = { features: { register: (_name, setup) => setup(api) }, addEventListener(type, fn) { (listeners[type] ||= []).push(fn); } };
  document.createTextNode = (text) => new Element('#text', '', text);
  const DateShim = class extends Date { static now() { return now; } };
  const setTimer = fakeTimers ? ((fn, ms) => { const t = { fn, ms, cancelled: false, unref() {} }; timers.push(t); return t; }) : setTimeout;
  const clearTimer = fakeTimers ? ((t) => { if (t) t.cancelled = true; }) : clearTimeout;
  vm.runInNewContext(fs.readFileSync(require.resolve('./renderer.js'), 'utf8'), { window, document, setTimeout: setTimer, clearTimeout: clearTimer, Date: DateShim });
  return { area, document, listeners, timers, order, runCommand: () => command.run(), refresh: () => refreshFn(), advance: (ms) => { now += ms; }, get goTo() { return goTo; } };
}

test('urgent claims stay first and waiting question omitted by row budget remains named and openable', async () => {
  const entries = [1, 2, 3].map((n) => ({ id: `m${n}`, title: `urgent ${n}`, minutes: 1, frees: 0, urgent: true, targetPane: 2, targetJid: 'j2', addedBy: 1, status: 'open', createdAt: n }));
  const view = render({ entries, questions: [{ pane: 1, kind: 'permission', since: 10 }] });
  await new Promise(setImmediate);
  const rows = view.area.children[3].children.filter((x) => x.className === 'mv-row');
  assert.equal(rows.length, 3);
  assert.match(rows[0].children[0].children[0].textContent, /urgent 1/);
  const more = view.area.children[3].children.find((x) => x.className === 'mv-more');
  const action = more.children.find((x) => x.className === 'mv-wait-open');
  assert.match(action.textContent, /#1.*waiting for you/);
  action.onclick();
  assert.equal(view.goTo, 1);
});

test('unknown question duration is labelled honestly and read failures expose retry', async () => {
  const view = render({ questions: [{ pane: 1, kind: 'question', since: 10 }] });
  await new Promise(setImmediate);
  assert.match(view.area.children[3].children[0].textContent, /time not known/);
  const broken = render({ failList: true, failQuestions: true });
  await new Promise(setImmediate);
  const errors = broken.area.children[3].children.filter((x) => x.className === 'mv-error');
  const retry = broken.area.children[3].children.filter((x) => x.className === 'mv-retry');
  assert.equal(errors.length, 2);
  assert.equal(retry.length, 2);
});

test('a lead entry and its waiting question make one row; Later hides it and a changed question returns', async () => {
  const entry = { id: 'm1', title: 'Review this', minutes: 1, frees: 0, targetPane: 2, targetJid: 'j2', addedBy: 1, status: 'open', createdAt: 10 };
  const q = { pane: 2, kind: 'permission', since: 10 };
  const view = render({ entries: [entry], questions: [q] });
  await new Promise(setImmediate);
  const body = view.area.children[3];
  assert.equal(body.children.filter((x) => x.className === 'mv-row').length, 1);
  const row = body.children.find((x) => x.className === 'mv-row');
  const laterButton = row.children.find((x) => x.dataset.act === 'later');
  laterButton.onclick();
  await new Promise(setImmediate);
  assert.match(body.textContent, /set for later/);
  q.since = 11;
  await view.refresh();
  assert.equal(body.children.filter((x) => x.className === 'mv-row').length, 1);
});

test('Return opens the selected tile and suppresses repeat Enter through release plus 600 ms', async () => {
  const view = render({ questions: [{ pane: 1, kind: 'permission', since: 10 }] });
  await new Promise(setImmediate);
  let prevented = false;
  const event = { key: 'Enter', target: view.area, preventDefault() { prevented = true; }, stopPropagation() {} };
  view.area.onkeydown(event);
  assert.equal(view.goTo, 1);
  assert.equal(prevented, true);
  const repeated = { key: 'Enter', preventDefault() { prevented = true; }, stopPropagation() {}, stopImmediatePropagation() {} };
  view.listeners.keydown[0](repeated);
  assert.equal(prevented, true);
  view.listeners.keyup[0]({ key: 'Enter' });
  await new Promise((resolve) => setTimeout(resolve, 100));
  prevented = false;
  view.listeners.keydown[0](repeated);
  assert.equal(prevented, true);
  view.listeners.keyup[0]({ key: 'Enter' });
  await new Promise((resolve) => setTimeout(resolve, 650));
  prevented = false;
  view.listeners.keydown[0](repeated);
  assert.equal(prevented, false);
});

test('Later is still stored after refresh, then refreshes the row at its deadline', async () => {
  const view = render({ questions: [{ pane: 1, kind: 'permission', since: 10 }], fakeTimers: true });
  await new Promise(setImmediate);
  const body = view.area.children[3];
  body.children.find((x) => x.className === 'mv-row').children.find((x) => x.dataset.act === 'later').onclick();
  await new Promise(setImmediate);
  assert.match(body.textContent, /set for later/);
  const expiry = view.timers.find((x) => !x.cancelled);
  assert.equal(expiry.ms, 30 * 60 * 1000);
  view.advance(30 * 60 * 1000 + 1);
  expiry.fn();
  await new Promise(setImmediate);
  assert.equal(body.children.filter((x) => x.className === 'mv-row').length, 1);
});

test('Later on two entries in one tile keeps both snoozes and does not restore the first early', async () => {
  const entries = [
    { id: 'm1', title: 'First', minutes: 1, frees: 0, targetPane: 2, targetJid: 'j2', addedBy: 1, status: 'open', createdAt: 10 },
    { id: 'm2', title: 'Second', minutes: 1, frees: 0, targetPane: 2, targetJid: 'j2', addedBy: 1, status: 'open', createdAt: 11 },
  ];
  const view = render({ entries, fakeTimers: true });
  await new Promise(setImmediate);
  let rows = view.area.children[3].children.filter((x) => x.className === 'mv-row');
  rows[0].children.find((x) => x.dataset.act === 'later').onclick();
  await new Promise(setImmediate);
  rows = view.area.children[3].children.filter((x) => x.className === 'mv-row');
  assert.equal(rows.length, 1);
  assert.match(rows[0].textContent, /Second/);
  rows[0].children.find((x) => x.dataset.act === 'later').onclick();
  await new Promise(setImmediate);
  assert.match(view.area.children[3].textContent, /2 set for later/);
});

test('⌘Y opens Overview through the core API before focusing its strip', () => {
  const view = render({ openOverview: true });
  view.runCommand();
  assert.deepEqual(view.order, ['overview', 'focus']);
});

test('a second Return pressed inside the 600 ms and held stays swallowed until it is released', async () => {
  const view = render({ questions: [{ pane: 1, kind: 'permission', since: 10 }], fakeTimers: true });
  await new Promise(setImmediate);
  const enter = () => { const e = { key: 'Enter', target: view.area, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {}, stopImmediatePropagation() {} }; view.listeners.keydown[0](e); return e.prevented; };
  view.area.onkeydown({ key: 'Enter', target: view.area, preventDefault() {}, stopPropagation() {} });
  view.listeners.keyup[0]({ key: 'Enter' });
  const release = view.timers.at(-1);
  assert.equal(enter(), true); // second press, held
  assert.equal(release.cancelled, true, 'the first release must not drop the guard while the key is down again');
  assert.equal(enter(), true);
  view.listeners.keyup[0]({ key: 'Enter' });
  view.timers.at(-1).fn();
  assert.equal(enter(), false);
});

const press = (area, key, target, extra = {}) => { const e = { key, target, stopped: false, prevented: false, stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; }, ...extra }; area.onkeydown(e); return e; };

test('keys pressed on the strip never reach the Overview, which would act on its own selected tile', async () => {
  const view = render({ questions: [{ pane: 1, kind: 'permission', since: 10 }] });
  await new Promise(setImmediate);
  const later = view.area.children[3].children[0].children.find((x) => x.dataset.act === 'later');
  for (const key of ['Enter', 'Backspace', 'ArrowDown', 'ArrowUp']) assert.equal(press(view.area, key, later).stopped, true, key);
  assert.equal(press(view.area, 'Enter', later).prevented, false); // the button is still pressed
  assert.equal(press(view.area, 'Enter', later, { repeat: true }).prevented, true);
  assert.equal(view.goTo, null);
});

test('Return on an emptied list opens nothing', async () => {
  const questions = [{ pane: 1, kind: 'permission', since: 10 }];
  const view = render({ questions });
  await new Promise(setImmediate);
  questions.length = 0;
  await view.refresh();
  assert.equal(press(view.area, 'Enter', view.area).stopped, true);
  assert.equal(view.goTo, null);
});

test('a refresh leaves the keyboard on the same button, or on the list when its row has gone', async () => {
  const questions = [{ pane: 1, kind: 'permission', since: 10 }];
  const view = render({ questions });
  await new Promise(setImmediate);
  const button = () => view.area.children[3].children[0].children.find((x) => x.dataset.act === 'later');
  const before = button();
  before.focus();
  await view.refresh();
  assert.notEqual(button(), before);
  assert.equal(view.document.activeElement, button());
  questions.length = 0;
  await view.refresh();
  assert.equal(view.document.activeElement, view.area);
});

test('Esc or a second Cmd-Y closes the Overview that Cmd-Y opened, and leaves one that was already open', () => {
  for (const hidden of [true, false]) {
    for (const way of ['Escape', 'meta+y']) {
      const view = render({ openOverview: true });
      let closed = 0;
      view.area.closest = () => ({ hidden, querySelector: () => ({ click: () => { closed += 1; } }) });
      view.runCommand();
      if (way === 'Escape') press(view.area, 'Escape', view.area); else view.runCommand();
      assert.equal(closed, hidden ? 1 : 0, `${way}, hidden before: ${hidden}`);
      assert.equal(view.goTo, hidden ? null : 2);
    }
  }
});

const css = () => fs.readFileSync(require.resolve('./style.css'), 'utf8');

test('the strip stays on screen when everything is longer than the time chosen', async () => {
  const view = render({ entries: [{ id: 'm1', title: 'Long one', minutes: 15, frees: 0, targetPane: 2, targetJid: 'j2', addedBy: 1, status: 'open', createdAt: 1 }] });
  await new Promise(setImmediate);
  assert.deepEqual(view.area.children[3].children.map((x) => x.className), ['mv-more']);
  assert.match(css(), /\.mv-strip:has\([^)]*\.mv-more[^)]*\)\{display:block\}/);
});

test('a row title is shown whole, on as many lines as it needs', () => {
  const rule = /\.mv-title\{([^}]*)\}/.exec(css())[1];
  assert.doesNotMatch(rule, /nowrap|ellipsis/);
  assert.match(rule, /overflow-wrap:anywhere/);
});

test('a button that does nothing looks switched off', () => {
  assert.match(css(), /button:disabled\{[^}]*opacity/);
});

test('a waiting row says what the tile is asking', async () => {
  const view = render({ questions: [{ pane: 1, kind: 'permission', title: 'Codex asks to run a command', since: 10 }, { pane: 2, kind: 'question', since: 11 }] });
  await new Promise(setImmediate);
  const [a, b] = view.area.children[3].children;
  assert.match(a.textContent, /Codex asks to run a command/);
  assert.match(b.textContent, /asks a question/);
});

test('adding for a tile that does not exist is refused', async () => {
  let run; const calls = []; const failed = [];
  require('./cli')({ registerCli: (_name, fn) => { run = fn; } });
  const ctx = { core: async () => ({ panes: [{ id: 1 }, { id: 2 }] }), call: async (op, args) => { calls.push([op, args]); return { count: 1 }; }, fail: (m) => failed.push(m) };
  await run(['add', 'bad', '--minutes', '1', '--frees', '0', '--pane', '99'], ctx);
  assert.match(failed[0], /no tile 99/);
  assert.equal(calls.length, 0);
});

test('an entry longer than the time chosen is named and can be opened', async () => {
  const view = render({ entries: [{ id: 'm1', title: 'Sign off the report', minutes: 45, frees: 5, urgent: true, targetPane: 2, targetJid: 'j2', addedBy: 1, status: 'open', createdAt: 1 }] });
  await new Promise(setImmediate);
  const open = view.area.children[3].children[0].children.find((x) => x.className === 'mv-wait-open');
  assert.match(open.textContent, /Sign off the report · longer than 5 min · Open tile/);
  open.onclick({ detail: 1 });
  assert.equal(view.goTo, 2);
});

test('opening with Space does not swallow the next Return; a button pressed with Return still guards', async () => {
  for (const withReturn of [false, true]) {
    const view = render({ questions: [{ pane: 1, kind: 'permission', since: 10 }] });
    await new Promise(setImmediate);
    const enter = () => { const e = { key: 'Enter', prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() {}, stopImmediatePropagation() {} }; view.listeners.keydown[0](e); return e.prevented; };
    if (withReturn) enter();
    view.area.children[3].children[0].children.find((x) => x.dataset.act === 'open').onclick({ detail: 0 });
    assert.equal(enter(), withReturn);
  }
});

test('Later on a waiting tile keeps the entries already put off', () => {
  const h = setup();
  h.handlers.later({ pane: 3, since: 1, entryId: 'm1' });
  h.handlers.later({ pane: 4, since: 2, entryId: '' });
  h.handlers.later({ pane: 3, since: 5, entryId: '' });
  assert.deepEqual(h.saved.later.map((x) => x.entryId || x.pane), ['m1', 4, 3]);
});

test('a question row shows the question, and an entry whose tile asks says so and stays a lead estimate', async () => {
  const q = { pane: 2, kind: 'question', title: 'Waiting for you', text: 'Bars or lines?', since: 10 };
  const bare = render({ questions: [q] });
  await new Promise(setImmediate);
  assert.match(bare.area.children[3].children[0].textContent, /Bars or lines\?/);
  const listed = render({ questions: [q], entries: [{ id: 'm1', title: 'Pick a chart', minutes: 1, frees: 0, targetPane: 2, targetJid: 'j2', addedBy: 1, status: 'open', createdAt: 1 }] });
  await new Promise(setImmediate);
  const text = listed.area.children[3].children[0].textContent;
  assert.match(text, /Pick a chart/);
  assert.match(text, /Bars or lines\?/);
  assert.match(text, /lead estimate/);
});
