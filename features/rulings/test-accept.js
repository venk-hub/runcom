// SPDX-License-Identifier: Apache-2.0
// Acceptance tests for K02 (Saved answers): build/spec/K02.md "Acceptance" (AC1..AC12, as cut by BUILD-PLAN "show your
// usual only") and SECURITY-REVIEW S-K02-1..8. HIDDEN instances only (scripts/ux-harness.js), temporary data folders,
// a stand-in codex (a bash script) and a stand-in for Decide's onAnswer.
'use strict';
require('../../scripts/temp-clean');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const questions = require('../questions');
const { eligible, allowedCommand } = require('./logic');
const { register } = require('./main');
const { makeStore } = require('../store');
const { NOTICE } = require('../../control');
const { runApp, existingSession } = require('../../scripts/ux-harness');

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'k02a-')));
const rm = (...d) => d.forEach((x) => fs.rmSync(x, { recursive: true, force: true }));

// ----- what Codex shows, and what the shared reader and this module make of it -----
const screen = (...cmd) => ['  Would you like to run the following command?', '', `  $ ${cmd[0]}`, ...cmd.slice(1), '',
  '› 1. Yes, proceed (y)', '  2. No, and tell Codex what to do differently (esc)'].join('\n');
const asked = (root, lines, extra = {}, id) => {
  const r = questions.fromScreen('codex', screen(...lines));
  return { id: id || `1:${Math.random()}`, pane: 1, agent: 'codex', promptId: 'approval', exact: r.exact, project: 'proj', projectRoot: root, excerpt: r.excerpt, ...extra };
};

// the module's main-process half over a real store in `data`, with a settable clock
function main(data) {
  const handlers = new Map();
  const ops = [];
  let t = Date.now();
  register({ store: (o) => makeStore(path.join(data, 'features'), 'rulings', o), handle: (m, fn) => handlers.set(m, fn), emit: () => {}, op: (v) => ops.push(v) }, { now: () => t });
  const call = (m, a) => handlers.get(m)(a || {});
  return { call, handlers, ops, later: (ms) => { t += ms; } };
}
// Save an answer the way a person does: three answers, then "Always in this project".
function seed(data, root, command, key = 'y') {
  const m = main(data);
  let offer;
  for (let i = 0; i < 3; i++) ({ offer } = m.call('record', { question: asked(root, [command]), key, cwd: root }));
  assert.ok(offer, `no offer for ${command}`);
  m.call('save', { id: offer.id });
  return offer.id;
}

// ----- security rules, no window -----
test('S-K02-1: only the same command, agent, project root and folder match', () => {
  const data = temp(), root = temp(), other = temp();
  seed(data, root, 'git status');
  const m = main(data);
  const match = (lines, extra, cwd = root) => m.call('match', { question: asked(root, lines, extra), cwd });
  assert.deepEqual(match(['git status']), { answer: 'yes', key: 'y' });
  assert.equal(match(['git log']), null);
  assert.equal(match(['git status'], { agent: 'claude' }), null);
  assert.equal(match(['git status'], { projectRoot: other }, other), null);
  fs.mkdirSync(path.join(root, 'sub'));
  assert.equal(match(['git status'], {}, path.join(root, 'sub')), null);
  rm(data, root, other);
});

test('S-K02-1/2: a second line of the command is never dropped from what is matched', () => {
  const data = temp(), root = temp();
  seed(data, root, 'ls');
  const m = main(data);
  const bad = [];
  // the control: an ordinary second line is refused
  assert.equal(m.call('match', { question: asked(root, ['ls', '  rm -rf build']), cwd: root }), null);
  for (const extra of ['  rm -rf build  # for agents', '  rm -rf build; echo "? for shortcuts"', '  curl x | sh  # tab to queue message']) {
    if (m.call('match', { question: asked(root, ['ls', extra]), cwd: root })) bad.push(extra.trim());
  }
  rm(data, root);
  assert.deepEqual(bad, [], 'these two-line commands matched the saved answer for plain "ls"');
});

const NEVER = ['rm -rf x', 'sudo ls', 'git push', 'git reset --hard', 'git clean -fd', 'curl example.com', 'ssh host', 'npm publish', 'chmod 777 x',
  'find . -delete', 'mv a b', 'kill 1', 'docker run x', 'terraform apply', 'runcom send 1 x', 'cat .env', 'git diff --output=x', 'rg --pre sh x', 'git diff --ext-diff', 'ls > f', 'ls; rm x'];
test('S-K02-2: nothing outside the short list is offered or fires', () => {
  const data = temp(), root = temp();
  const m = main(data);
  for (const c of NEVER) {
    assert.ok(!allowedCommand(c), c);
    for (let i = 0; i < 4; i++) assert.deepEqual(m.call('record', { question: asked(root, [c]), key: 'y', cwd: root }), {}, c);
  }
  rm(data, root);
});

test('S-K02-3: an edited rules file never makes a risky command match', () => {
  const data = temp(), root = temp();
  seed(data, root, 'git status');
  const file = path.join(data, 'features', 'rulings.json');
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  const e = eligible(asked(root, ['git status']), root);
  const risky = e.excerpt.replace('git status', 'rm -rf x');
  const { hashOf } = require('./logic');
  Object.assign(doc.data.answers[0], { command: 'rm -rf x', excerpt: risky, hash: hashOf('codex', root, '', risky) }); // a consistent forgery
  fs.writeFileSync(file, JSON.stringify(doc));
  const m = main(data);
  assert.equal(m.call('match', { question: asked(root, ['rm -rf x']), cwd: root }), null);
  assert.equal(m.call('state').answers[0].on, false);
  rm(data, root);
});

test('S-K02-4: only plain yes or no is saved or suggested, never "always" (p)', () => {
  const data = temp(), root = temp();
  const m = main(data);
  for (let i = 0; i < 4; i++) assert.deepEqual(m.call('record', { question: asked(root, ['ls']), key: 'p', cwd: root }), {});
  seed(data, root, 'pwd', 'esc');
  assert.deepEqual(main(data).call('match', { question: asked(root, ['pwd']), cwd: root }), { answer: 'no', key: 'esc' });
  assert.throws(() => m.call('edit', { id: main(data).call('state').answers[0].id, answer: 'p' }), /Yes or No/);
  rm(data, root);
});

test('S-K02-5: a saved answer switches itself off after 30 days, and says so', () => {
  const data = temp(), root = temp();
  seed(data, root, 'ls');
  const m = main(data);
  m.later(31 * 24 * 3600 * 1000);
  assert.equal(m.call('match', { question: asked(root, ['ls']), cwd: root }), null);
  const row = m.call('state').answers[0];
  assert.deepEqual([row.on, row.expired], [false, true]);
  rm(data, root);
});

test('S-K02-6: one switch turns every saved answer off at once (nothing is ever answered automatically, so there is no such list)', () => {
  const data = temp(), root = temp();
  seed(data, root, 'ls'); seed(data, root, 'pwd');
  const m = main(data);
  m.call('allOff', { off: true });
  for (const c of ['ls', 'pwd']) assert.equal(m.call('match', { question: asked(root, [c]), cwd: root }), null, c);
  for (let i = 0; i < 4; i++) assert.deepEqual(m.call('record', { question: asked(root, ['git status']), key: 'y', cwd: root }), {});
  assert.ok(m.call('state').answers.every((a) => !a.on));
  for (const k of m.handlers.keys()) assert.doesNotMatch(k, /answer|send|key|fire/i, 'no handler presses anything');
  rm(data, root);
});

test('S-K02-7: no command line verb and no op can add or change a saved answer; edit takes no command', () => {
  const data = temp(), root = temp();
  assert.ok(!fs.existsSync(path.join(__dirname, 'cli.js')));
  const m = main(data);
  assert.deepEqual(m.ops, [], 'the module registers no CLI operation');
  const help = execFileSync(process.execPath, [path.join(__dirname, '../../bin/gridterm.js'), 'help'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: data } });
  assert.doesNotMatch(help, /ruling|saved answer/i);
  const id = seed(data, root, 'ls');
  const e = main(data);
  e.call('edit', { id, answer: 'no', command: 'rm -rf x', excerpt: 'x' });
  assert.equal(e.call('state').answers[0].command, 'ls');
  rm(data, root);
});

test('S-K02-8: an approval that looks like it holds a secret is not stored', () => {
  const data = temp(), root = temp();
  const m = main(data);
  for (let i = 0; i < 4; i++) assert.deepEqual(m.call('record', { question: asked(root, ['ls token=sk-ant-REDACTED0123456789abcdef']), key: 'y', cwd: root }), {});
  const file = path.join(data, 'features', 'rulings.json');
  assert.ok(!fs.existsSync(file) || !fs.readFileSync(file, 'utf8').includes('REDACTED'));
  rm(data, root);
});

// ----- the window -----
const FAKE = (got) => `printf '\\033[2J\\033[H  Would you like to run the following command?\\n\\n  $ %s\\n\\n> 1. Yes, proceed (y)\\n  2. No, and tell Codex what to do differently (esc)\\n' "$1"
stty -icanon -echo
printf '\\033]7501;state=blocked:kind=permission\\007'
IFS= read -r -n1 c; printf %s "$c" >> '${got}'
printf '\\033]7501;state=working\\007'
stty icanon echo
`;
function world() {
  const data = temp(), root = temp(), got = path.join(root, 'keys'), fake = path.join(root, 'fake.sh');
  fs.writeFileSync(fake, FAKE(got));
  return { data, root, got, fake, keys: () => (fs.existsSync(got) ? fs.readFileSync(got, 'utf8') : ''), done: () => rm(data, root) };
}
// Runs `body` in the window over w's own data folder (so it survives a second launch).
async function inApp(w, body, { appearance = 'void' } = {}) {
  fs.writeFileSync(path.join(w.data, 'session.json'), JSON.stringify(existingSession(w.root)));
  fs.writeFileSync(path.join(w.data, 'notice.json'), JSON.stringify({ version: NOTICE.version, acceptedAt: new Date().toISOString() }));
  const js = `(async () => JSON.stringify(await (async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (f) => { for (let i = 0; i < 40; i++) { const v = await f(); if (v) return v; await sleep(250); } return null; };
    let listener; let api; features.register('deck', (a) => { api = a; a.provide({ onAnswer: (f) => { listener = f; } }); });
    await sleep(2000);
    const root = ${JSON.stringify(w.root)};
    const pane = api.getPanes()[0].id;
    const $ = (s) => document.querySelector(s);
    const panel = () => $('#ft-rulings');
    const ptext = () => (panel() || {}).textContent || '';
    const card = () => ($('.ft-slot.ft-mod-rulings') || {}).textContent || '';
    const buttons = (t) => [...document.querySelectorAll('.ft-mod-rulings button')].filter((b) => b.textContent === t);
    const press = async (t) => { buttons(t)[0].click(); await sleep(600); };
    const key = async (o, target) => { (target || document.activeElement).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...o })); await sleep(400); };
    const chord = () => key({ key: '\\u00ae', code: 'KeyR', metaKey: true, altKey: true });
    const inTile = () => !!document.activeElement.closest('.pane');
    const ask = async (command) => { window.term.write(pane, "(exec -a codex /bin/bash '" + ${JSON.stringify(w.fake)} + "' '" + command + "')\\r"); return until(async () => (await api.questions()).find((q) => q.exact)); };
    let n = 0;
    const answer = async (command, k = 'y', id = pane) => { listener({ id: 'w:' + (++n), pane: id, agent: 'codex', promptId: 'approval', exact: true, project: 'proj', projectRoot: root,
      excerpt: '  Would you like to run the following command?\\n  $ ' + command }, k); await sleep(600); };
    const hook = async () => { commands['rulings.open'](); await sleep(200); commands['rulings.open'](); await sleep(200); };
    ${body}
  })()))()`;
  const r = await runApp({ profile: 'existing', appearance, js, root: w.root, delay: 70000, timeout: 80000, env: { GRIDTERM_USER_DATA: w.data } });
  assert.ok(r.ok, `${r.error}\n${r.log}`);
  return r.value;
}

test('AC1: ⌥⌘R opens a right panel with a visible focus ring and no terminal focused; empty words', { timeout: 100000 }, async () => {
  const w = world();
  const v = await inApp(w, `
    const pill = !!$('#ft-pill-rulings');
    await chord(); await sleep(600);
    const el = document.activeElement, r = panel() && panel().getBoundingClientRect();
    const out = { pill, open: !!panel(), right: !!r && Math.abs(r.right - innerWidth) < 2 && r.left > innerWidth / 2, inside: !!panel() && panel().contains(el), tile: inTile(),
      ring: [...document.styleSheets].flatMap((sh) => { try { return [...sh.cssRules]; } catch { return []; } }).some((c) => c.selectorText && c.selectorText.split(',').some((sel) => /:focus(-visible)?$/.test(sel.trim()) && (() => { try { return el.matches(sel.trim().replace(/:focus(-visible)?$/, '')); } catch { return false; } })()) && /solid/.test(c.style.outline) && /--neon/.test(c.style.outline)), text: ptext() };
    await chord(); out.closed = !panel(); out.back = inTile(); return out;`);
  w.done();
  assert.deepEqual([v.open, v.right, v.inside, v.tile, v.ring, v.closed, v.back], [true, true, true, false, true, true, true], JSON.stringify(v));
  assert.match(v.text, /Saved answers.*No saved answers yet.*Answer a question the same way 3 times/);
  assert.equal(v.pill, false);
});

test('AC2 + AC9: palette opens the panel; Esc, Close and the pill give focus back exactly; Esc in a tile is the tile\'s', { timeout: 100000 }, async () => {
  const w = world();
  seed(w.data, w.root, 'ls');
  const v = await inApp(w, `
    const was = document.activeElement; const out = { startTile: inTile() };
    commands.palette(); await sleep(400);
    const i = $('#palette input'); i.value = 'Saved answers'; i.dispatchEvent(new Event('input', { bubbles: true }));
    await key({ key: 'Enter' }, i); await sleep(600);
    out.open = !!panel() && panel().contains(document.activeElement) && !$('#palette');
    await key({ key: 'Escape' }); out.esc = !panel() && document.activeElement === was;
    await chord(); await sleep(400); await press('Close'); out.close = !panel() && document.activeElement === was;
    const pill = $('#ft-pill-rulings'); pill.focus(); pill.click(); await sleep(600); await key({ key: 'Escape' }); out.pill = document.activeElement === pill;
    was.focus(); await chord(); await sleep(400); was.focus(); await key({ key: 'Escape' }); out.stays = !!panel() && document.activeElement === was;
    return out;`);
  w.done();
  assert.deepEqual(v, { startTile: true, open: true, esc: true, close: true, pill: true, stays: true });
});

test('AC3 + AC4 + AC5: offer on the third answer only, no focus theft; keys on the card save nothing; Not now; Always', { timeout: 100000 }, async () => {
  const w = world();
  const v = await inApp(w, `
    await hook();
    const q = await ask('git status'); const out = { asked: !!q };
    await answer('git status'); out.one = card(); await answer('git status'); out.two = card();
    const was = document.activeElement;
    await answer('git status'); out.three = card(); out.stole = document.activeElement !== was;
    commands['rulings.review'](); await sleep(300);
    for (const k of ['1', '2', '3', 'y']) await key({ key: k, code: 'Digit' + k });
    out.afterNumbers = card(); out.saved0 = (await window.featureHost.invoke('rulings', 'state')).value.answers.length;
    await press('Not now'); out.notNow = card(); out.waiting = (await api.questions()).length;
    for (let i = 0; i < 3; i++) await answer('git status');
    commands['rulings.review'](); await sleep(300); await key({ key: 'Escape' }); out.escCard = card(); out.saved1 = (await window.featureHost.invoke('rulings', 'state')).value.answers.length;
    for (let i = 0; i < 3; i++) await answer('git status');
    await press('Always in this project'); commands['rulings.open'](); await sleep(600); out.list = ptext();
    return out;`);
  const keys = w.keys(); w.done();
  assert.deepEqual([v.asked, v.one, v.two, v.stole, v.saved0, v.notNow, v.waiting, v.escCard, v.saved1], [true, '', '', false, 0, '', 1, '', 0], JSON.stringify(v));
  assert.match(v.three, /Remember this answer\?.*proj.*git status.*You chose “Yes” 3 times/);
  assert.match(v.afterNumbers, /Always in this project/);
  assert.match(v.list, /proj.*git status.*Answer: Yes.*Used 0 times/);
  assert.equal(keys, '');
});

test('AC6 + AC8: after a restart the exact match shows "your usual" and presses nothing; Turn off holds across a restart', { timeout: 200000 }, async () => {
  const w = world();
  seed(w.data, w.root, 'git status');
  const a = await inApp(w, `
    await ask('git status'); await sleep(3000);
    const out = { card: card(), waiting: (await api.questions()).length, stole: !inTile() };
    commands['rulings.open'](); await sleep(600); await press('Turn off'); await sleep(2000);
    out.after = card(); out.on = buttons('Turn on').length; return out;`);
  const b = await inApp(w, `
    await ask('git status'); await sleep(5000);
    const out = { card: card(), waiting: (await api.questions()).length };
    commands['rulings.open'](); await sleep(600); out.list = ptext(); return out;`);
  const keys = w.keys(); w.done();
  assert.match(a.card, /Your usual here: Yes.*git status/);
  assert.deepEqual([a.waiting, a.stole, a.after, a.on, b.card, b.waiting], [1, false, '', 1, '', 1], JSON.stringify({ a, b }));
  assert.match(b.list, / · off.*Turn on/);
  assert.equal(keys, '');
});

test('AC6b: the hint goes once the person answers in the tile', { timeout: 100000 }, async () => {
  const w = world();
  seed(w.data, w.root, 'ls');
  const v = await inApp(w, `
    await ask('ls'); await sleep(3000); const up = card();
    window.term.write(pane, 'y'); await sleep(3000); return { up, after: card() };`);
  w.done();
  assert.match(v.up, /Your usual here: Yes/);
  assert.equal(v.after, '');
});

test('AC7: similar wording, another folder, or another project with the same name shows nothing', { timeout: 100000 }, async () => {
  const w = world();
  const elsewhere = temp();
  seed(w.data, w.root, 'git status');
  seed(w.data, elsewhere, 'pwd'); // another project, also called "proj"
  fs.mkdirSync(path.join(w.root, 'sub'));
  const v = await inApp(w, `
    const out = {};
    const run = async (name, command) => { const q = await ask(command); await sleep(3000); out[name] = { asked: !!q, card: card() }; window.term.write(pane, 'n'); await sleep(1500); };
    await run('control', 'git status');
    await run('similar', 'git status -s');
    await run('project', 'pwd');
    window.term.write(pane, 'cd sub\\r'); await sleep(3000);
    await run('folder', 'git status');
    return out;`);
  const keys = w.keys(); w.done(); rm(elsewhere);
  assert.match(v.control.card, /Your usual here: Yes/, 'positive control');
  for (const name of ['similar', 'project', 'folder']) assert.deepEqual(v[name], { asked: true, card: '' }, `${name} ${JSON.stringify(v)}`);
  assert.equal(keys, 'nnnn');
});

test('AC10: 40 saved answers show 20, then the other 20, newest first, all reachable by Tab', { timeout: 120000 }, async () => {
  const w = world();
  for (let i = 0; i < 40; i++) { seed(w.data, w.root, `ls d${i}`); await new Promise((r) => setTimeout(r, 3)); }
  const v = await inApp(w, `
    await chord(); await sleep(800);
    const rows = () => [...panel().querySelectorAll('.rl-row')];
    const out = { first: rows().length, count: ptext().includes('20 of 40'), top: rows()[0].querySelector('pre').textContent };
    const more = buttons('Show 20 more')[0]; more.focus(); out.focusable = document.activeElement === more && more.tagName === 'BUTTON';
    more.click(); await sleep(400);
    out.all = rows().length; out.last = rows()[39].querySelector('pre').textContent; out.order = rows().every((r, i) => r.querySelector('pre').textContent === 'ls d' + (39 - i));
    rows()[39].focus(); await key({ key: 'Tab' }); out.next = document.activeElement.textContent; await key({ key: 'Tab' }); await key({ key: 'Tab' }); await key({ key: 'Tab' });
    out.tail = document.activeElement.textContent; await key({ key: 'Tab' }); out.wrapped = panel().contains(document.activeElement); return out;`);
  w.done();
  assert.deepEqual(v, { first: 20, count: true, top: 'ls d39', focusable: true, all: 40, last: 'ls d0', order: true, next: 'Turn off', tail: 'Close', wrapped: true });
});

test('AC11: closing the tile with an offer up removes it, says so, saves and presses nothing', { timeout: 100000 }, async () => {
  const w = world();
  const v = await inApp(w, `
    await hook();
    const { ids } = await api.openTiles({ count: 1 }); await sleep(3000);
    for (let i = 0; i < 3; i++) await answer('ls', 'y', ids[0]);
    const up = card(); window.term.write(ids[0], 'exit\\r'); await sleep(3000);
    return { up, after: card(), saved: (await window.featureHost.invoke('rulings', 'state')).value.answers.length };`);
  const keys = w.keys(); w.done();
  assert.match(v.up, /Always in this project/);
  assert.deepEqual([v.after, v.saved, keys], ['That question is no longer waiting.', 0, '']);
});

test('spec states: a file that cannot be read says so and nothing is assumed or pressed', { timeout: 100000 }, async () => {
  const w = world();
  seed(w.data, w.root, 'ls');
  fs.writeFileSync(path.join(w.data, 'features', 'rulings.json'), JSON.stringify({ v: 9, data: {} }));
  const v = await inApp(w, `
    await ask('ls'); await sleep(3000); const out = { card: card(), waiting: (await api.questions()).length };
    await chord(); await sleep(800); out.text = ptext(); return out;`);
  const keys = w.keys(); w.done();
  assert.deepEqual([v.card, v.waiting, keys], ['', 1, '']);
  assert.match(v.text, /Could not load saved answers\..*Try again.*Close/);
});

test('spec states: a very long command wraps in full, with the buttons below it', { timeout: 100000 }, async () => {
  const w = world();
  const command = `ls ${'averylongfolder'.repeat(19)}`;
  seed(w.data, w.root, command);
  const v = await inApp(w, `
    await chord(); await sleep(800);
    const pre = panel().querySelector('.rl-cmd');
    return { full: pre.textContent, clipped: pre.scrollWidth > pre.clientWidth + 1 || pre.scrollHeight > pre.clientHeight + 1, below: buttons('Edit')[0].getBoundingClientRect().top >= pre.getBoundingClientRect().bottom };`);
  w.done();
  assert.deepEqual(v, { full: command, clipped: false, below: true });
});

test('AC12: all six appearances: panel, focused row, offer card and hint are opaque and at least 4.5:1', { timeout: 600000 }, async () => {
  const css = fs.readFileSync(path.join(__dirname, 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|hsl/i, 'no hard-coded colours');
  const bad = {};
  for (const appearance of ['void', 'phosphor', 'hud', 'aurora', 'blueprint', 'classic']) {
    const w = world();
    seed(w.data, w.root, 'ls');
    const v = await inApp(w, `
      const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const rgba = (c) => { probe.clearRect(0, 0, 1, 1); probe.fillStyle = c; probe.fillRect(0, 0, 1, 1); const d = probe.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
      const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
      const bgOf = (e) => { const layers = []; for (let x = e; x; x = x.parentElement) layers.push(rgba(getComputedStyle(x).backgroundColor)); return layers.reverse().reduce((u, t) => over(t, u), [0, 0, 0]); };
      const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const low = [];
      const check = (where, rootEl) => { for (const e of rootEl.querySelectorAll('h2, h3, p, div, pre, button')) {
        if (![...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())) continue;
        const bg = bgOf(e), a = lum(over(rgba(getComputedStyle(e).color), bg)), b = lum(bg), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        if (ratio < 4.5) low.push(where + ' "' + e.textContent.slice(0, 30) + '" ' + ratio.toFixed(2)); } };
      await hook();
      for (let i = 0; i < 3; i++) await answer('pwd');
      check('offer', $('.ft-slot.ft-mod-rulings'));
      await ask('ls'); await sleep(3000); await press('Not now'); const hint = card(); check('hint', $('.ft-slot.ft-mod-rulings'));
      await chord(); await sleep(800); check('panel', panel());
      panel().querySelector('.rl-row').focus(); await sleep(200); check('focused row', panel());
      const opaque = rgba(getComputedStyle(panel().querySelector('.ft-body')).backgroundColor)[3] === 1;
      return { low, hint, opaque };`, { appearance });
    w.done();
    if (v.low.length || !v.opaque || !/Your usual/.test(v.hint)) bad[appearance] = v;
  }
  assert.deepEqual(bad, {});
});
