// SPDX-License-Identifier: Apache-2.0
// The "text" view: its waiting and tidying by itself (no window), then in a hidden copy of the app. No real clipboard is
// written: the app's writeText is replaced, and ⌘C is read from a made-up copy event.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');

const load = () => {
  const added = [];
  new Function('window', fs.readFileSync(path.join(__dirname, 'views/text.js'), 'utf8'))({ filesViews: { add: (x) => added.push(x) } });
  return added[0];
};

test('the text view loads, and shows anything with text, an empty file too', () => {
  const v = load();
  assert.equal(v.id, 'text');
  for (const f of ['canShow', 'render', 'update', 'dispose', 'focus', 'find', 'escape']) assert.equal(typeof v[f], 'function');
  assert.equal(v.canShow({ text: '' }), true);
  assert.equal(v.canShow({ text: null }), false);
  assert.equal(v.escape(), false);
  v.find(); v.focus(); v.update({ text: 'x' }); v.dispose(); // nothing shown yet: all of these do nothing
});

// Just enough of a window for render() to run up to Monaco, and past it with a stand-in.
function stand() {
  const el = () => ({ children: [], setAttribute() {}, addEventListener() {}, removeEventListener() {}, append(...c) { this.children.push(...c); }, replaceChildren(...c) { this.children = c; } });
  const made = { models: [], editors: 0 };
  let resolve;
  const waiting = new Promise((r) => { resolve = r; });
  const monaco = { editor: {
    createModel: (text) => { made.models.push(text); return { dispose() {} }; },
    create: () => { made.editors++; return { dispose() {}, updateOptions() {}, getContribution: () => null }; },
  } };
  return { made, box: el(), api: { h: () => el(), toolbar: el(), setStatus() {}, monaco: () => waiting }, ready: () => resolve(monaco) };
}

test('closed while Monaco is still loading: no editor is made', async () => {
  const v = load(), s = stand();
  const done = v.render(s.box, { text: 'a', name: 'a' }, s.api);
  v.dispose();
  s.ready();
  await done;
  assert.deepEqual(s.made, { models: [], editors: 0 });
});

test('changed on disk while Monaco is still loading: the newest text is shown', async () => {
  const v = load(), s = stand();
  const done = v.render(s.box, { text: 'old', name: 'a' }, s.api);
  v.update({ text: 'new', name: 'a' });
  s.ready();
  await done;
  assert.deepEqual(s.made, { models: ['new'], editors: 1 });
  v.dispose();
});

// ----- in the app -----
const PRELUDE = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what) => { for (let i = 0; i < 200; i++) { const v = f(); if (v) return v; await sleep(25); } throw new Error('never: ' + what); };
const errors = [];
const was = console.error;
console.error = (...a) => { errors.push(a.map(String).join(' ')); was(...a); };
addEventListener('securitypolicyviolation', (e) => errors.push('CSP ' + e.violatedDirective + ' ' + e.blockedURI));
let longest = 0;
new PerformanceObserver((l) => l.getEntries().forEach((e) => { longest = Math.max(longest, e.duration); })).observe({ entryTypes: ['longtask'] });
let clip = null;
navigator.clipboard.writeText = async (t) => { clip = t; };
const view = () => document.querySelector('.files-view-text');
const $ = (s) => document.querySelector('.files-panel ' + s);
const lines = () => [...view().querySelectorAll('.view-line')].map((l) => l.textContent.replace(/\\u00a0/g, ' '));
const numbers = () => [...view().querySelectorAll('.line-numbers')].map((l) => l.textContent);
const status = () => document.querySelector('.files-status').textContent;
const esc = () => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
const press = (b) => $('.files-text-' + b).click();
const pressed = (b) => $('.files-text-' + b).getAttribute('aria-pressed');
const goto = (text) => { press('goto'); const i = $('.files-text-line'); i.value = text; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); };
const note = () => { const n = view().querySelector('.files-text-note'); return n.hidden ? '' : n.textContent; };
const findOpen = () => !!view().querySelector('.find-widget.visible');
const open = async (p, first) => { await features.use('files').open(p); await until(() => view() && lines().join('\\n').includes(first), 'shown ' + first); };
`;

async function inApp(files, script) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'files-text-')));
  try {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(root, name), text);
    const js = `(async () => { const ROOT = ${JSON.stringify(root)}; ${PRELUDE} const out = {}; try { ${script} } catch (e) { return JSON.stringify({ thrown: String(e.message), got: out, rows: view() ? lines().length : 0, status: status(), note: view() ? note() : '', errors }); } out.errors = errors; out.longest = Math.round(longest); return JSON.stringify(out); })()`;
    const r = await runApp({ profile: 'existing', root, js, delay: 45000, timeout: 55000 });
    assert.ok(r.ok, r.error || r.log);
    assert.equal(r.value.thrown, undefined, JSON.stringify(r.value));
    return r.value; // the harness has already read the JSON the script returned
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

const SMALL = '// a comment\nconst word = "needle";\nfunction f() { return 1; }\nconsole.log(word, "needle");\n';
const BIG = Array.from({ length: 50000 }, (_, i) => `const v${i + 1} = ${i + 1}; // row`).join('\n') + '\n';
const LONG = `var first = 1;\nvar s = "${'ab '.repeat(70000)}TAIL";\nvar last = 2;\n`;

test('colours, line numbers, read-only, find, go to line, copy, Esc', { timeout: 90000 }, async () => {
  const out = await inApp({ 'a.js': SMALL, 'empty.txt': '' }, `
    await open(ROOT + '/a.js', 'a comment');
    await sleep(300);
    out.numbers = numbers();
    out.colours = new Set([...view().querySelectorAll('.view-line span span')].map((s) => getComputedStyle(s).color)).size;

    const area = view().querySelector('textarea.inputarea');
    out.readOnly = area.readOnly;
    area.focus();
    const before = lines();
    document.execCommand('insertText', false, 'typed');
    await sleep(100);
    out.unchanged = JSON.stringify(before) === JSON.stringify(lines());

    press('copy'); await sleep(50);
    out.copiedAll = clip; out.saidAll = status();
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', keyCode: 65, metaKey: true, bubbles: true, cancelable: true }));
    await sleep(50);
    const data = new DataTransfer();
    area.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
    out.cmdC = data.getData('text/plain');

    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38, metaKey: true, bubbles: true, cancelable: true }));
    out.menuFind = features.use('files').find();
    const input = await until(() => view().querySelector('.find-widget.visible textarea'), 'the find box');
    input.value = 'needle';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    out.matches = await until(() => { const m = view().querySelector('.find-widget .matchesCount'); return m && /of 2/.test(m.textContent) && m.textContent; }, 'two matches');
    input.focus();
    esc(); await sleep(300);
    out.escFind = [findOpen(), !!view(), !!(document.activeElement && view().contains(document.activeElement))];

    press('goto');
    out.gotoShown = !$('.files-text-line').hidden && document.activeElement === $('.files-text-line');
    esc(); await sleep(50);
    out.escGoto = [$('.files-text-line').hidden, !!view()];
    out.backInText = view().contains(document.activeElement);
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', code: 'KeyG', keyCode: 71, ctrlKey: true, bubbles: true, cancelable: true }));
    out.ctrlG = !$('.files-text-line').hidden;
    esc(); await sleep(50);
    goto('nonsense'); out.bad = status(); esc(); await sleep(50);
    out.stillOpen = !!view();

    area.focus();
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', keyCode: 9, bubbles: true, cancelable: true }));
    out.tab = [!!document.activeElement.closest('.files-panel'), document.activeElement.tagName];

    esc(); await sleep(200);
    out.escViewer = [!!view(), document.querySelectorAll('.monaco-editor').length];

    await features.use('files').open(ROOT + '/empty.txt');
    await until(() => view() && view().querySelector('.monaco-editor'), 'the empty file');
    out.empty = note();
  `);
  assert.deepEqual(out.numbers.slice(0, 4), ['1', '2', '3', '4']);
  assert.ok(out.colours >= 3, `syntax colours: ${out.colours}`);
  assert.equal(out.readOnly, true);
  assert.equal(out.unchanged, true);
  assert.equal(out.copiedAll, SMALL);
  assert.equal(out.saidAll, 'Whole file copied');
  assert.equal(out.cmdC.replace(/\n$/, ''), SMALL.replace(/\n$/, ''));
  assert.equal(out.menuFind, true);
  assert.match(out.matches, /of 2/);
  assert.deepEqual(out.escFind, [false, true, true]);
  assert.equal(out.gotoShown, true);
  assert.deepEqual(out.escGoto, [true, true]);
  assert.equal(out.backInText, true);
  assert.equal(out.ctrlG, true);
  assert.match(out.bad, /line number/);
  assert.equal(out.stillOpen, true);
  assert.deepEqual(out.tab, [true, 'BUTTON']);
  assert.deepEqual(out.escViewer, [false, 0]);
  assert.equal(out.empty, 'This file is empty');
  assert.deepEqual(out.errors, []);
});

test('50,000 lines and a 210,000-character line: no freeze, and word wrap is careful', { timeout: 90000 }, async () => {
  const out = await inApp({ 'big.js': BIG, 'long.js': LONG, 'a.js': SMALL }, `
    await open(ROOT + '/big.js', 'const v1 = 1;');
    goto('49,999');
    await until(() => numbers().includes('49999'), 'line 49999');
    out.jumped = lines().some((l) => l.includes('const v49999 = 49999;'));
    goto('999999');
    out.past = await until(() => numbers().includes('50001') && true, 'the end');
    features.use('files').find();
    const input = await until(() => view().querySelector('.find-widget.visible textarea'), 'the find box');
    input.value = 'v25000 =';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    out.found = await until(() => lines().some((l) => l.includes('const v25000 = 25000;')), 'the match');

    await open(ROOT + '/a.js', 'a comment');
    press('wrap'); out.wrapOn = pressed('wrap');

    await open(ROOT + '/long.js', 'var first');
    await sleep(200);
    out.longWrap = pressed('wrap'); out.longSays = note(); out.rowsOff = lines().length;
    press('wrap');
    await until(() => lines().some((l) => l.includes('TAIL')) || lines().length > 10, 'wrapped');
    out.afterPress = [pressed('wrap'), lines().length > 10, note()];
    press('wrap'); await sleep(200); out.offAgain = lines().length;
    features.use('files').find();
    const inLong = await until(() => view().querySelector('.find-widget.visible textarea'), 'the find box');
    inLong.value = 'TAIL';
    inLong.dispatchEvent(new Event('input', { bubbles: true }));
    out.tail = await until(() => { const m = view().querySelector('.find-widget .matchesCount'); return m && /of 1/.test(m.textContent) && m.textContent; }, 'TAIL');
    press('wrap'); await sleep(200);
    goto('3');
    await until(() => lines().some((l) => l.includes('var last')), 'the last line');

    await open(ROOT + '/a.js', 'a comment');
    out.remembered = pressed('wrap');

    // opened over each other, and closed while showing: one editor at most, none left
    features.use('files').open(ROOT + '/big.js');
    features.use('files').open(ROOT + '/long.js');
    await open(ROOT + '/a.js', 'a comment');
    await sleep(300);
    out.editors = document.querySelectorAll('.monaco-editor').length;
    features.use('files').close();
    out.left = document.querySelectorAll('.monaco-editor').length;
  `);
  assert.equal(out.jumped, true);
  assert.equal(out.found, true);
  assert.equal(out.wrapOn, 'true');
  assert.equal(out.longWrap, 'false');
  assert.ok(out.rowsOff <= 4, `not wrapped: ${out.rowsOff} rows`);
  assert.ok(out.offAgain <= 4, `not wrapped again: ${out.offAgain} rows`);
  assert.match(out.longSays, /Very long line/);
  assert.deepEqual(out.afterPress, ['true', true, '']);
  assert.equal(out.remembered, 'true');
  assert.equal(out.editors, 1);
  assert.equal(out.left, 0);
  assert.ok(out.longest < 1500, `the window was busy for ${out.longest} ms`);
  assert.deepEqual(out.errors, []);
});

test('changed on disk by an agent: re-read, the place and word wrap kept, a new long line turns wrap off', { timeout: 90000 }, async () => {
  const out = await inApp({ 'f.js': BIG.split('\n').slice(0, 500).join('\n') + '\n' }, `
    await open(ROOT + '/f.js', 'const v1 = 1;');
    press('wrap');
    goto('300');
    await until(() => numbers().includes('300'), 'line 300');
    await sleep(300);
    const top = numbers()[0];
    const id = allPanes().find((p) => p.id && p.alive).id;
    window.term.write(id, "sed -i '' 's/^const v300 = 300;/const changed = 300;/' '" + ROOT + "/f.js'\\r");
    await until(() => lines().some((l) => l.includes('const changed = 300;')), 'the new text');
    out.kept = [numbers()[0] === top, pressed('wrap'), status()];
    window.term.write(id, "printf '%030000d\\\\n' 0 >> '" + ROOT + "/f.js'\\r");
    await until(() => pressed('wrap') === 'false', 'wrap off');
    await sleep(300);
    out.rows = lines().length;
    window.term.write(id, ": > '" + ROOT + "/f.js'\\r");
    await until(() => note() === 'This file is empty', 'emptied');
    await sleep(4500);
    out.later = note();
  `);
  assert.deepEqual(out.kept, [true, 'true', 'Changed on disk, reloaded']);
  assert.ok(out.rows > 10, 'the new lines are shown');
  assert.equal(out.later, 'This file is empty');
  assert.deepEqual(out.errors, []);
});
