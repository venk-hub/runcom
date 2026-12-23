// SPDX-License-Identifier: Apache-2.0
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');
const code = fs.readFileSync(require('node:path').join(__dirname, 'renderer.js'), 'utf8');
const sandbox = { window: { features: { register() {} } }, module: { exports: {} } };
vm.runInNewContext(code, sandbox, { filename: 'features/bar/renderer.js' });
const { match, sureTarget, confirmationKey, sameDisplayedPane, sameRows, targetChange, cycleIndex, sendOptions, refusalReason, supported, oneLine } = sandbox.module.exports;
const panes = [
  { id: 7, name: 'claude-pricing', project: 'shop', tab: 'work', cwd: '/tmp' },
  { id: 12, name: 'codex-price', project: 'shop', tab: 'demo', cwd: '/tmp' },
  { id: 3, name: 'other', title: 'claude-pricing', project: 'shop', tab: 'work', cwd: '/tmp' },
];
assert.deepEqual(match(panes, 'claude-pricing', 'shop').map((p) => p.id), [7, 3]);
assert.equal(match(panes, '#12', 'shop')[0].id, 12);
assert.deepEqual(match(panes, 'pri', 'shop').map((p) => p.id), [7, 12, 3]);
assert.equal(supported({ cmd: '/usr/bin/claude.exe --x' }), true);
assert.equal(supported({ cmd: '/usr/bin/claude --add-dir /a/b' }), true, 'slashes in arguments do not change the program');
assert.equal(supported({ cmd: '/usr/bin/node server.js /usr/bin/claude' }), false, 'an agent path in a later argument does not change the program');
assert.equal(supported({ cmd: 'python3' }), false);
assert.equal(oneLine('first\nsecond\rthird'), 'first second third');
assert.equal(cycleIndex(-1, 2, 1, 0), 1, 'Tab advances from the displayed first result');
assert.equal(cycleIndex(-1, 2, -1, 0), 1, 'Shift+Tab wraps from the displayed first result');
assert.equal(cycleIndex(-1, 2, 1), 0, 'ArrowDown starts at the first result');
assert.equal(sureTarget(panes, panes[0], 'claude-pricing'), true);
assert.equal(sureTarget(panes, panes[2], 'claude-pricing'), false, 'matching output or title never makes a pane a sure recipient');
assert.equal(sureTarget([...panes, { ...panes[0], id: 8 }], panes[0], 'claude-pricing'), false, 'duplicate names require confirmation');
const before = confirmationKey(panes[0], 'hello', 'claude-pricing');
assert.notEqual(before, confirmationKey({ ...panes[0], name: 'renamed' }, 'hello', 'claude-pricing'));
assert.notEqual(confirmationKey({ ...panes[0], run: 1 }, 'hello', 'claude-pricing'), confirmationKey({ ...panes[0], run: 2 }, 'hello', 'claude-pricing'), 'a restarted program run needs a fresh confirmation');
assert.equal(sameDisplayedPane(panes[0], { ...panes[0] }), true);
assert.equal(sameDisplayedPane({ ...panes[0], run: 1 }, { ...panes[0], run: 2 }), false, 'a restarted program is a different displayed recipient');
assert.equal(sameRows([panes[0]], [{ ...panes[0], name: 'renamed' }]), false, 'a renamed recipient invalidates the displayed list');
assert.equal(targetChange([panes[0]], [panes[0]], panes[0], panes), 'same');
assert.equal(targetChange([panes[0]], [{ ...panes[0], name: 'replacement' }], panes[0], [...panes, { id: 8 }]), 'changed', 'renamed or replaced ranking must ask again');
assert.equal(targetChange([panes[0]], [], panes[0], panes.slice(1)), 'closed', 'a closed recipient cannot fall through to a new match');
assert.equal(sendOptions({ cmd: '/opt/claude --work' }).expect, '/opt/claude --work');
const optionsForTile = sendOptions({ cmd: 'claude', jid: 'tile-a', run: 3 });
assert.equal(optionsForTile.expect, 'claude'); assert.equal(optionsForTile.jid, 'tile-a'); assert.equal(optionsForTile.run, 3);
assert.equal(refusalReason({ id: 7, state: 'working' }, [{ pane: 7, readable: false, kind: 'question' }], ''), 'question', 'an unreadable blocked question still refuses a send');
assert.equal(refusalReason({ id: 7, state: 'needs' }, [], ''), 'question', 'a blocked state refuses a send even when question text is unavailable');
assert.equal(refusalReason({ id: 7, state: 'working' }, [], 'Trust this project?'), 'question', 'screen-only trust prompts refuse a send');

class Element {
  constructor(tag, doc) { this.doc = doc; this.tagName = String(tag).toUpperCase(); this.children = []; this.listeners = {}; this.dataset = {}; this.attributes = {}; this.value = ''; this.readOnly = false; this._text = ''; this._classes = new Set(); this.parentElement = null; }
  set className(value) { this._classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
  get className() { return [...this._classes].join(' '); }
  get classList() { return { add: (...xs) => xs.forEach((x) => this._classes.add(x)), remove: (...xs) => xs.forEach((x) => this._classes.delete(x)), contains: (x) => this._classes.has(x) }; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  append(...nodes) { for (const n of nodes) { n.parentElement = this; this.children.push(n); } }
  replaceChildren(...nodes) { this.children = []; this._text = ''; this.append(...nodes); }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  addEventListener(k, fn) { this.listeners[k] = fn; }
  contains(el) { return el === this || this.children.some((c) => c.contains(el)); }
  focus() { this.doc.activeElement = this; }
  querySelector(sel) { if (sel === 'input' && this.tagName === 'INPUT') return this; const want = sel.slice(1).split('.'); return this.children.find((c) => want.every((x) => c.classList.contains(x))) || this.children.map((c) => c.querySelector(sel)).find(Boolean) || null; }
}

function makeBar(panes, sendText = async () => ({ result: 'working' })) {
  let setup, paneState;
  const navigated = [];
  const doc = { activeElement: null, querySelector: () => null };
  doc.createElement = (tag) => new Element(tag, doc);
  doc.documentElement = new Element('html', doc); doc.body = new Element('body', doc);
  const sandbox = {
    document: doc,
    window: { features: { register: (_name, fn) => { setup = fn; } } },
    module: { exports: {} },
    console,
    setTimeout: (fn, ms) => { if (!ms) Promise.resolve().then(fn); return 1; },
    clearTimeout() {},
  };
  vm.runInNewContext(code, sandbox, { filename: 'features/bar/renderer.js' });
  const classes = [];
  let overlay;
  const surface = ({ onOpen, onClose }) => {
    const el = new Element('div', doc), body = new Element('div', doc);
    const s = { el, body, isOpen: false, open() { if (s.isOpen) return; s.isOpen = true; doc.body.append(el); el.append(body); body.focus(); onOpen?.(); }, close() { if (!s.isOpen) return; s.isOpen = false; onClose?.(); }, toggle() { s.isOpen ? s.close() : s.open(); } };
    overlay = s;
    return s;
  };
  const api = {
    h: (tag, cls, txt) => { const e = new Element(tag, doc); e.className = cls; if (txt !== undefined) e.textContent = txt; return e; },
    registerOverlay: surface,
    slot: () => new Element('div', doc),
    registerCommand: (c) => classes.push(c),
    getPanes: () => panes,
    getProjects: () => [{ name: 'shop', shown: true }],
    onPaneState: (fn) => { paneState = fn; },
    tileBar: (id) => { const p = panes.find((x) => x.id === id); if (!p) return null; const b = new Element('div', doc); b.className = 'ft-tilebar ft-mod-bar'; b.parentElement = p.el || (p.el = new Element('div', doc)); return b; },
    questions: async () => [],
    screen: async () => '',
    sendText,
    goToPane: (id) => navigated.push(id),
  };
  if (panes.shownTab) api.currentTab = () => panes.shownTab;
  setup(api);
  return { doc, commands: classes, paneState, overlay, navigated };
}

test('overlay refuses stale or closed recipients and protects one async send', async () => {
  // The state helpers above cover search ranking; these assertions exercise the real surface handlers.
  const panesNow = [{ id: 7, jid: 'a', name: 'x-build', cmd: 'claude', state: 'working', project: 'shop', projectRoot: '/shop', tab: 'work', cwd: '/shop' },
    { id: 8, jid: 'b', name: 'other', cmd: 'claude', state: 'working', project: 'shop', projectRoot: '/shop', tab: 'work', cwd: '/shop' }];
  let resolver, sends = 0;
  const app = makeBar(panesNow, (...args) => { sends++; assert.equal(args[2].expect, 'claude'); return new Promise((resolve) => { resolver = () => resolve({ result: 'working' }); }); });
  const input = app.overlay.body.querySelector('input');
  const foot = app.overlay.body.querySelector('.k09-foot');
  const key = (key) => input.listeners.keydown({ key, isComposing: false, preventDefault() {} });
  app.commands[0].run();
  input.value = '@x-bu hi'; input.listeners.input();
  assert.match(foot.textContent, /To #7 x-build/);
  panesNow[0].name = 'zed'; panesNow[1].name = 'x-build';
  key('Enter');
  assert.equal(sends, 0, 'a changed recipient is shown for confirmation before sending');
  assert.match(foot.textContent, /Not sure which one you mean/);

  const restarted = [{ id: 27, jid: 'same-tile', run: 10, name: 'builder', cmd: 'claude', state: 'working', project: 'shop', projectRoot: '/shop', tab: 'work', cwd: '/shop' }];
  let restartedSends = 0;
  const restartApp = makeBar(restarted, async () => { restartedSends++; return { result: 'working' }; });
  const restartInput = restartApp.overlay.body.querySelector('input');
  const restartFoot = restartApp.overlay.body.querySelector('.k09-foot');
  restartApp.commands[0].run(); restartInput.value = '@builder hi'; restartInput.listeners.input();
  assert.match(restartFoot.textContent, /To #27 builder/);
  restarted[0] = { ...restarted[0], run: 11 }; // fresh pane snapshot: same tile and command, new process incarnation
  restartInput.listeners.keydown({ key: 'Enter', isComposing: false, preventDefault() {} });
  assert.equal(restartedSends, 0, 'a restarted agent never receives a message addressed to the run that was shown');
  assert.match(restartFoot.textContent, /Not sure which one you mean/, 'a restarted agent is shown again for confirmation');

  const closingPanes = [{ id: 17, jid: 'j17', name: 'x-build', cmd: 'claude', state: 'working', project: 'shop', projectRoot: '/shop', tab: 'work', cwd: '/shop' }];
  let closedSends = 0;
  const closing = makeBar(closingPanes, async () => { closedSends++; return { result: 'working' }; });
  const closingInput = closing.overlay.body.querySelector('input');
  const closingFoot = closing.overlay.body.querySelector('.k09-foot');
  closing.commands[0].run(); closingInput.value = '@x-build hi'; closingInput.listeners.input();
  closingPanes.splice(0, 1); closing.paneState({ id: 17, state: 'closed' });
  assert.match(closingFoot.textContent, /#17 x-build has closed\. Nothing was sent\./);
  assert.equal(closingInput.value, '@x-build hi');
  closingInput.listeners.keydown({ key: 'Enter', isComposing: false, preventDefault() {} });
  assert.equal(closedSends, 0, 'a closed recipient never falls through to a matching pane');

  const question = [{ id: 19, jid: 'j19', name: 'asker', cmd: 'claude', state: 'needs', project: 'shop', projectRoot: '/shop', tab: 'work', cwd: '/shop' }];
  let questionSends = 0;
  const questionApp = makeBar(question, async () => { questionSends++; return { result: 'working' }; });
  const questionInput = questionApp.overlay.body.querySelector('input');
  questionApp.commands[0].run(); questionInput.value = '@asker yes'; questionInput.listeners.input();
  const questionKey = () => questionInput.listeners.keydown({ key: 'Enter', isComposing: false, preventDefault() {} });
  questionKey();
  assert.match(questionApp.overlay.body.querySelector('.k09-foot').textContent, /#19 asker is asking a question\. Your text would answer it, so nothing is sent\. ↵ opens the tile\./);
  questionKey();
  assert.deepEqual(questionApp.navigated, [19], 'Return after a refusal opens the named question pane');
  assert.equal(questionSends, 0);

  const shell = [{ id: 18, jid: 'j18', run: 5, name: 'plain', cmd: 'zsh', state: null, project: 'shop', projectRoot: '/shop', tab: 'work', cwd: '/shop' }];
  let shellOptions;
  const shellApp = makeBar(shell, async (_pane, text, opts) => { assert.equal(text, 'ls'); shellOptions = opts; return { result: 'typed' }; });
  const shellInput = shellApp.overlay.body.querySelector('input');
  const shellFoot = shellApp.overlay.body.querySelector('.k09-foot');
  shellApp.commands[0].run(); shellInput.value = '@plain ls'; shellInput.listeners.input();
  assert.match(shellFoot.textContent, /#18 plain is not running an agent\. ↵ types the text there without pressing Enter\./);
  shellInput.listeners.keydown({ key: 'Enter', isComposing: false, preventDefault() {} });
  for (let i = 0; i < 20 && !shellOptions; i++) await new Promise((r) => setImmediate(r));
  assert.equal(shellOptions.shell, true); assert.equal(shellOptions.enter, false);
  assert.equal(shellOptions.jid, 'j18'); assert.equal(shellOptions.run, 5);
  assert.equal(Object.hasOwn(shellOptions, 'expect'), false, 'shell sends do not pass an agent command expectation');

  let longSends = 0;
  const longApp = makeBar([{ id: 20, jid: 'j20', name: 'alpha', cmd: 'claude', state: 'working', project: 'shop', projectRoot: '/shop', tab: 'work', cwd: '/shop' }], async () => { longSends++; return { result: 'working' }; });
  const longInput = longApp.overlay.body.querySelector('input');
  const longFoot = longApp.overlay.body.querySelector('.k09-foot');
  longApp.commands[0].run(); longInput.value = `@alpha ${'x'.repeat(2140)}`; longInput.listeners.input();
  longInput.listeners.keydown({ key: 'Enter', isComposing: false, preventDefault() {} });
  assert.match(longFoot.textContent, /Too long to send from here \(2,140 of 2,000\)\./);
  assert.equal(longSends, 0);

  const exact = [{ id: 9, jid: 'j9', run: 42, name: 'alpha', cmd: 'claude', state: 'working', project: 'shop', projectRoot: '/shop', tab: 'work', cwd: '/shop' }];
  const sending = makeBar(exact, (pane, text, opts) => { sends++; assert.equal(pane, 9); assert.equal(text, 'hello'); assert.equal(opts.expect, 'claude'); assert.equal(opts.jid, 'j9'); assert.equal(opts.run, 42); return new Promise((resolve) => { resolver = () => resolve({ result: 'working' }); }); });
  const input2 = sending.overlay.body.querySelector('input');
  const key2 = (key) => input2.listeners.keydown({ key, isComposing: false, preventDefault() {} });
  sending.commands[0].run(); input2.value = '@alpha hello'; input2.listeners.input();
  key2('Enter'); key2('Enter');
  for (let i = 0; i < 20 && sends === 0; i++) await new Promise((r) => setImmediate(r));
  assert.equal(sends, 1, 'a second Return during async checking cannot start another send');
  assert.equal(input2.readOnly, true);
  resolver();
  for (let i = 0; i < 20 && sending.overlay.isOpen; i++) await new Promise((r) => setImmediate(r));
  assert.equal(sending.overlay.isOpen, false);
});

// ---------- QA round 1 ----------
const agent = (id, name, extra) => ({ id, jid: `j${id}`, run: 1, name, cmd: 'claude', state: 'working', project: 'shop', projectRoot: '/shop', tab: 'work', cwd: '/shop', ...extra });
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
function started(panes, send, text = '') {
  const app = makeBar(panes, send);
  const q = (s) => app.overlay.body.querySelector(s);
  const input = q('input');
  app.commands[0].run();
  if (text) { input.value = text; input.listeners.input(); }
  const key = (k, more) => input.listeners.keydown({ key: k, isComposing: false, preventDefault() {}, ...more });
  return { ...app, input, key, foot: () => q('.k09-foot').textContent, hint: () => q('.k09-hint').textContent, rows: () => q('.k09-list').children.filter((c) => c.tagName === 'BUTTON') };
}
const selected = (app) => app.rows().filter((r) => r.classList.contains('selected')).map((r) => Number(r.dataset.pane));

test('Esc while the tile is being checked: nothing is sent', async () => {
  let sends = 0;
  const app = started([agent(1, 'alpha')], async () => { sends++; return { result: 'working' }; }, '@alpha hi');
  app.key('Enter'); app.overlay.close();
  await settle();
  assert.equal(sends, 0);
});
test('a send that finishes late leaves a reopened bar open', async () => {
  let done;
  const app = started([agent(1, 'alpha')], () => new Promise((r) => { done = () => r({ result: 'working' }); }), '@alpha hi');
  app.key('Enter', { metaKey: true }); await settle();
  app.overlay.close(); app.commands[0].run();
  done(); await settle();
  assert.equal(app.overlay.isOpen, true);
  assert.deepEqual(app.navigated, []);
});

test('auto-repeat of Return does not confirm "Not sure"', async () => {
  let sends = 0;
  const app = started([agent(1, 'pri-a'), agent(2, 'pri-b')], async () => { sends++; return { result: 'working' }; }, '@pri hi');
  app.key('Enter'); app.key('Enter', { repeat: true });
  await settle();
  assert.equal(sends, 0);
});

test('new output in the picked tile does not hand the send back to the first match', async () => {
  const sent = [];
  const panes = [agent(1, 'pri-a'), agent(2, 'pri-b')];
  const app = started(panes, async (id) => { sent.push(id); return { result: 'working' }; }, '@pri hi');
  app.key('Tab');
  panes[1] = { ...panes[1], text: 'still building' }; app.paneState(panes[1]);
  panes[1] = { ...panes[1], text: 'more output' };
  app.key('Enter'); await settle();
  assert.deepEqual(sent, [2]);
});

test('a row does not take the keyboard from the field', () => {
  const app = started([agent(1, 'alpha')], undefined, 'alpha');
  let prevented = false;
  app.rows()[0].onmousedown?.({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
});

test('Down or Tab in the waiting list opens the second tile', () => {
  for (const k of ['ArrowDown', 'Tab']) {
    const app = started([agent(3, 'docs', { state: 'needs', since: 1 }), agent(4, 'price', { state: 'error', since: 2 })]);
    app.key(k); app.key('Enter');
    assert.deepEqual(app.navigated, [4], k);
  }
});

test('exactly the row Return acts on is highlighted', () => {
  const waiting = started([agent(3, 'docs', { state: 'needs', since: 1 }), agent(4, 'price', { state: 'error', since: 2 })]);
  assert.deepEqual(selected(waiting), [3]);
  assert.deepEqual(selected(started([agent(1, 'pri-a'), agent(2, 'pri-b')], undefined, 'pri')), [1]);
});

test('find mode badges the tile "go ↵"', () => {
  const panes = [agent(1, 'alpha')];
  started(panes, undefined, 'alpha');
  assert.equal(panes[0].el.classList.contains('k09-target'), true);
});

test('the key hint follows what Return does', async () => {
  const app = started([agent(1, 'alpha', { state: 'needs' })], undefined, '@alpha hi');
  assert.match(app.hint(), /^↵ send/);
  app.key('Enter'); await settle();
  assert.match(app.hint(), /^↵ go/);
});

test('a tile in another tab with the same name is named as elsewhere', () => {
  const panes = [agent(1, 'alpha'), agent(2, 'beta')];
  panes.shownTab = { name: 'work', project: 'shop', panes: [2] };
  assert.match(started(panes, undefined, '@alpha hi').foot(), /To #1 alpha \(in another work tab\)/);
});

test('the badge strip is placed inside its tile', () => {
  const css = fs.readFileSync(require('node:path').join(__dirname, 'style.css'), 'utf8');
  assert.match(css, /\.pane\.k09-target \{ position: relative; \}/);
  assert.match(css, /\.pane > \.ft-tilebar\.ft-mod-bar \{ top:/);
});

test('palette label is the spec\'s', () => {
  assert.equal(started([]).commands[0].label, 'Say anything: send, jump, see what’s waiting');
});

test('after "has closed", Return sends nothing until a new pick or an edit', async () => {
  for (const pick of [[], ['Tab']]) {
    const sent = [];
    const panes = [agent(2, 'claude-one'), agent(3, 'claude-two'), agent(4, 'claude-three')];
    const app = started(panes, async (id) => { sent.push(id); return { result: 'working' }; }, '@claude secret');
    for (const k of pick) app.key(k); if (!pick.length) app.key('Enter');
    const [gone] = panes.splice(pick.length, 1); app.paneState({ id: gone.id, state: 'closed' });
    for (let i = 0; i < 3; i++) { app.key('Enter'); await settle(); }
    assert.deepEqual(sent, []);
    assert.match(app.foot(), /has closed\. Nothing was sent\./);
    app.key('Tab');
    assert.match(app.foot(), new RegExp(`To #${panes[0].id} ${panes[0].name} `), 'Tab picks the first tile left and names it');
    app.key('Enter'); await settle();
    assert.deepEqual(sent, [panes[0].id]);
  }
});
test('a close reported by the send itself also drops the target', async () => {
  let sends = 0;
  const app = started([agent(1, 'alpha')], async () => { sends++; return { result: 'closed' }; }, '@alpha hi');
  app.key('Enter'); await settle(); app.key('Enter'); await settle();
  assert.equal(sends, 1);
});
