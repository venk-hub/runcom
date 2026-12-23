// Saved answers: what may be remembered, what the store keeps, and the window in a real HIDDEN instance with a
// stand-in for Decide's onAnswer and a fake Codex approval (a bash script named codex).
'use strict';
require('../../scripts/temp-clean');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { allowedCommand, parse, eligible } = require('./logic');
const { register } = require('./main');
const { makeStore } = require('../store');
const { runApp, existingSession } = require('../../scripts/ux-harness');

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rl-')));
const excerpt = (cmd) => ['  Would you like to run the following command?', `  $ ${cmd}`, '› 1. Yes, proceed (y)',
  "  2. Yes, and don't ask again for this command (p)", '  3. No, and tell Codex what to do differently (esc)', '  Press enter to confirm or esc to cancel'].join('\n');

test('only plain read-only commands may be remembered', () => {
  for (const ok of ['ls', 'ls -la src', 'pwd', 'git status', 'git diff --stat', 'git log --oneline -5', 'rg -n TODO src', 'wc -l a.txt']) assert.ok(allowedCommand(ok), ok);
  for (const no of ['rm -rf x', 'git push', 'git reset --hard', 'find . -delete', 'sudo ls', 'curl example.com', 'npm test', 'make', './run.sh', 'cat .env', 'rg KEY .env',
    'ls ~/.ssh', 'ls /etc', 'ls ..', 'ls a; rm b', 'ls && rm b', 'ls | sh', 'ls > f', 'ls $(rm x)', 'ls `x`', 'runcom send 1 x', 'git diff --output=x', 'rg --pre sh x', 'grep -r x .', 'chmod 777 a', 'launchctl list']) assert.ok(!allowedCommand(no), no);
});

test('a command of two lines, two questions or an edit is not read', () => {
  assert.equal(parse(excerpt('git status')).command, 'git status');
  assert.equal(parse(excerpt('git status')).text, parse(excerpt('git status').replace('› 1', '  1')).text);
  assert.equal(parse(excerpt('ls\n  rm -rf x')), null);
  assert.equal(parse(excerpt('ls\n      rm -rf x')), null);
  assert.equal(parse(`${excerpt('rm x')}\n${excerpt('ls')}`), null);
  assert.equal(parse('  Would you like to make the following edits?\n  $ ls'), null);
});

function rig() {
  const dir = temp();
  const root = temp();
  const handlers = new Map();
  let t = 1e12;
  register({ store: (o) => makeStore(dir, 'rulings', o), handle: (m, fn) => handlers.set(m, fn), emit: () => {} }, { now: () => t });
  let n = 0;
  const q = (cmd, extra = {}) => ({ id: `1:${++n}`, pane: 1, agent: 'codex', promptId: 'approval', exact: true, project: 'billing', projectRoot: root, excerpt: excerpt(cmd), ...extra });
  return { dir, root, file: path.join(dir, 'rulings.json'), call: (m, a) => handlers.get(m)(a || {}), q, later: (ms) => { t += ms; },
    answer(cmd, key = 'y', extra) { return this.call('record', { question: this.q(cmd, extra), key, cwd: root }); } };
}

test('the third identical answer offers; saving, matching and switching off', () => {
  const r = rig();
  assert.equal(r.call('match', { question: r.q('git status'), cwd: r.root }), null);
  assert.ok(!fs.existsSync(r.file), 'nothing written before the person answers');
  assert.deepEqual(r.answer('git status'), {});
  assert.deepEqual(r.answer('git status'), {});
  const { offer } = r.answer('git status');
  assert.equal(offer.count, 3);
  assert.equal(r.call('state').answers.length, 0, 'an offer is not a saved answer');
  r.call('save', { id: offer.id });
  const match = (cmd, extra, cwd = r.root) => r.call('match', { question: r.q(cmd, extra), cwd });
  assert.deepEqual(match('git status'), { answer: 'yes', key: 'y' });
  assert.equal(match('git log'), null);
  assert.equal(match('git status', { agent: 'claude' }), null);
  assert.equal(match('git status', { projectRoot: temp() }), null, 'same name, another project');
  const sub = path.join(r.root, 'sub');
  fs.mkdirSync(sub);
  assert.equal(match('git status', {}, sub), null, 'another folder');
  r.call('toggle', { id: offer.id, on: false });
  assert.equal(match('git status'), null);
  r.call('toggle', { id: offer.id, on: true });
  r.later(31 * 24 * 3600 * 1000);
  assert.equal(match('git status'), null, 'off after 30 days');
  r.call('toggle', { id: offer.id, on: true });
  r.answer('git status', 'esc');
  assert.equal(match('git status'), null, 'a contrary answer switches it off');
  assert.equal(fs.statSync(r.file).mode & 0o777, 0o600);
});

test('three different commands, mixed answers, "always" and risky commands offer nothing', () => {
  const r = rig();
  for (const c of ['ls', 'pwd', 'git status']) assert.deepEqual(r.answer(c), {});
  r.answer('git log'); r.answer('git log'); r.answer('git log', 'esc');
  assert.deepEqual(r.answer('git log'), {});
  r.answer('wc a'); r.answer('wc a'); r.answer('wc a', 'p');
  assert.deepEqual(r.answer('wc a'), {});
  for (const c of ['rm -rf x', 'git push', 'npm test', 'ls token=abc123']) for (let i = 0; i < 4; i++) assert.deepEqual(r.answer(c), {}, c);
  const q = r.q('ls -l');
  for (let i = 0; i < 4; i++) assert.deepEqual(r.call('record', { question: q, key: 'y', cwd: r.root }), {}, 'one asking counts once');
  assert.ok(!fs.readFileSync(r.file, 'utf8').includes('abc123'));
  assert.throws(() => r.call('save', { id: 'made-up' }));
});

test('never offer this; a link out of the project; an edited or unreadable file', () => {
  const r = rig();
  r.answer('ls'); r.answer('ls');
  const { offer } = r.answer('ls');
  r.call('never', { id: offer.id });
  assert.deepEqual(r.answer('ls'), {});
  r.call('offerAgain', { id: offer.id });
  r.call('save', { id: r.answer('ls').offer.id });
  fs.symlinkSync(os.homedir(), path.join(r.root, 'out'));
  assert.equal(eligible(r.q('ls out'), r.root), null);
  const doc = JSON.parse(fs.readFileSync(r.file, 'utf8'));
  doc.data.answers[0].command = 'rm -rf x';
  doc.data.answers[0].excerpt = parse(excerpt('rm -rf x')).text;
  fs.writeFileSync(r.file, JSON.stringify(doc));
  assert.equal(r.call('match', { question: r.q('rm -rf x'), cwd: r.root }), null);
  fs.writeFileSync(r.file, JSON.stringify({ v: 9, data: {} }));
  assert.throws(() => r.call('state'), /Could not load/);
});

test('hidden app: offer after three, save, list, keys and focus, "your usual", and nothing is pressed by itself', { timeout: 120000 }, async () => {
  const root = temp();
  const got = path.join(root, 'keys');
  const fake = path.join(root, 'fake.sh');
  fs.writeFileSync(fake, `printf '\\033[2J\\033[H  Would you like to run the following command?\\n\\n  $ git status\\n'\nstty -icanon -echo\nprintf '\\033]7501;state=blocked:kind=permission\\007'\nIFS= read -r -n1 c; printf %s "$c" >> '${got}'\nprintf '\\033]7501;state=working\\007'\nstty icanon echo\n`);
  const run = `(exec -a codex /bin/bash '${fake}')`;
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = async (f) => { for (let i = 0; i < 60; i++) { const v = await f(); if (v) return v; await sleep(250); } return null; };
    const before = document.querySelectorAll('.ft-mod-rulings').length;
    let listener; let api; features.register('deck', (a) => { api = a; a.provide({ onAnswer: (f) => { listener = f; } }); });
    await sleep(1500);
    const pane = api.getPanes()[0].id;
    const card = () => (document.querySelector('.ft-slot.ft-mod-rulings') || {}).textContent || '';
    const press = (text) => [...document.querySelectorAll('.ft-mod-rulings button')].find((b) => b.textContent === text).click();
    const key = (target, o) => target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...o }));
    const ask = async () => { window.term.write(pane, ${JSON.stringify(run)} + '\\r'); return until(async () => (await api.questions()).find((q) => q.exact)); };
    const cards = [];
    for (let i = 0; i < 3; i++) {
      const q = await ask();
      if (!q) return JSON.stringify({ stuck: i, qs: await api.questions() });
      await api.answer(q, 'y');
      listener(q, 'y');
      await sleep(1200);
      cards.push(card());
    }
    const stoleFocus = !!document.activeElement.closest('.ft-mod-rulings');
    press('Always in this project');
    await sleep(600);
    const pill = (document.querySelector('#ft-pill-rulings') || {}).textContent;
    const was = document.activeElement;
    key(was, { key: '®', code: 'KeyR', metaKey: true, altKey: true });
    await sleep(600);
    const panel = document.querySelector('#ft-rulings');
    const opened = !!panel && panel.contains(document.activeElement);
    const listed = panel ? panel.textContent : '';
    const contrast = (() => { const lum = (c) => { const [r, g, b] = c.match(/[\\d.]+/g).map(Number).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const bg = lum(getComputedStyle(panel.firstChild).backgroundColor);
      return Math.min(...[...panel.querySelectorAll('h2, p, .rl-dim, .rl-cmd')].map((e) => { const l = lum(getComputedStyle(e).color); return (Math.max(l, bg) + 0.05) / (Math.min(l, bg) + 0.05); })); })();
    key(document.activeElement, { key: 'Escape' });
    await sleep(100);
    const back = !document.querySelector('#ft-rulings') && document.activeElement === was;
    const q4 = await ask();
    await sleep(2500);
    const usual = card();
    const stillAsking = (await api.questions()).length;
    const mark = q4 && await features.use('rulings').usual(q4);
    return JSON.stringify({ before, cards, stoleFocus, pill, opened, listed, contrast, back, usual, stillAsking, mark }); })()`;
  const r = await runApp({ profile: 'existing', js, root, delay: 80000, timeout: 100000 });
  const keys = fs.existsSync(got) ? fs.readFileSync(got, 'utf8') : '';
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.equal(v.before, 0, 'nothing on screen until there is something to show');
  assert.ok(v.cards && !v.cards[0] && !v.cards[1], JSON.stringify(v));
  assert.match(v.cards[2], /git status.*You chose “Yes” 3 times in Decide\./);
  assert.equal(v.stoleFocus, false);
  assert.equal(v.pill, 'Saved answers 1');
  assert.ok(v.opened && v.back, JSON.stringify(v));
  assert.match(v.listed, /git status.*Answer: Yes/);
  assert.ok(v.contrast >= 4.5, `contrast ${v.contrast}`);
  assert.match(v.usual, /Your usual here: Yes/);
  assert.equal(v.stillAsking, 1);
  assert.deepEqual(v.mark, { answer: 'yes', key: 'y' });
  assert.equal(keys, 'yyy', 'only the three answers the stand-in gave');
});

test('hidden app: 20 more, arrows, edit and Esc, Tab stays in the panel, a closed pane drops the offer', { timeout: 90000 }, async () => {
  const root = temp();
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let listener; let api; features.register('deck', (a) => { api = a; a.provide({ onAnswer: (f) => { listener = f; } }); });
    await sleep(1500);
    const call = async (m, a) => { const r = await window.featureHost.invoke('rulings', m, a); if (!r.ok) throw new Error(r.error); return r.value; };
    const root = ${JSON.stringify(root)};
    let n = 0;
    const q = (cmd, pane) => ({ id: 'x:' + (++n), pane, agent: 'codex', promptId: 'approval', exact: true, project: 'billing', projectRoot: root,
      excerpt: '  Would you like to run the following command?\\n  $ ' + cmd });
    for (let i = 0; i < 25; i++) {
      let offer;
      for (let k = 0; k < 3; k++) ({ offer } = await call('record', { question: q('ls d' + i, 1), key: 'y', cwd: root }));
      await call('save', { id: offer.id });
    }
    await sleep(800);
    commands['rulings.open']();
    await sleep(600);
    const panel = document.querySelector('#ft-rulings');
    const rows = () => [...panel.querySelectorAll('.rl-row')];
    const key = (o) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...o }));
    const first = rows().length;
    const newest = rows()[0].querySelector('pre').textContent;
    panel.querySelector('[data-k="more"]').click();
    const all = rows().length;
    const after = document.activeElement === rows()[20];
    rows()[0].focus(); key({ key: 'ArrowDown' });
    const moved = document.activeElement === rows()[1];
    key({ key: 'e' });
    const editing = !!panel.querySelector('[data-k="save-edit"]');
    panel.querySelector('[data-k="pick-no"]').click();
    key({ key: 'Escape' });
    const cancelled = !!document.querySelector('#ft-rulings') && !panel.querySelector('[data-k="save-edit"]') && rows()[1].textContent.includes('Answer: Yes');
    key({ key: 'e' });
    panel.querySelector('[data-k="pick-no"]').click();
    panel.querySelector('[data-k="save-edit"]').click();
    await sleep(600);
    const edited = rows()[1].textContent.includes('Answer: No') && panel.textContent.includes('Saved');
    let kept = true;
    for (let i = 0; i < 6; i++) { key({ key: 'Tab', shiftKey: i % 2 === 0 }); kept = kept && panel.contains(document.activeElement); }
    key({ key: 'Escape' });
    const closed = !document.querySelector('#ft-rulings');
    const { ids } = await api.openTiles({ count: 1 });
    await sleep(2500);
    for (let k = 0; k < 3; k++) { listener(q('pwd', ids[0]), 'y'); await sleep(700); }
    const card = () => (document.querySelector('.ft-slot.ft-mod-rulings') || {}).textContent || '';
    const offered = card();
    commands['rulings.review']();
    const focused = document.activeElement.classList.contains('ft-slot');
    window.term.write(ids[0], 'exit\\r');
    await sleep(2500);
    return JSON.stringify({ first, newest, all, after, moved, editing, cancelled, edited, kept, closed, offered, focused, gone: card(), saved: (await call('state')).answers.length }); })()`;
  const r = await runApp({ profile: 'existing', js, root, delay: 60000, timeout: 75000 });
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.deepEqual([v.first, v.newest, v.all], [20, 'ls d24', 25], JSON.stringify(v));
  for (const k of ['after', 'moved', 'editing', 'cancelled', 'edited', 'kept', 'closed', 'focused']) assert.equal(v[k], true, `${k} ${JSON.stringify(v)}`);
  assert.match(v.offered, /pwd/);
  assert.equal(v.gone, 'That question is no longer waiting.');
  assert.equal(v.saved, 25);
});

// A hidden window with a stand-in Decide. The script sees: sleep, call(method, args), answer(cmd, key), card(), press(text), panel().
async function inApp(body) {
  const root = temp();
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let listener; features.register('deck', (a) => a.provide({ onAnswer: (f) => { listener = f; } }));
    await sleep(1500);
    commands['rulings.open'](); commands['rulings.open'](); // the module picks the stand-in up
    const call = (m, a) => window.featureHost.invoke('rulings', m, a).then((r) => { if (!r.ok) throw new Error(r.error); return r.value; });
    const root = ${JSON.stringify(root)};
    let n = 0;
    const answer = async (cmd, key = 'y') => { listener({ id: 'w:' + (++n), pane: 1, agent: 'codex', promptId: 'approval', exact: true, project: 'billing', projectRoot: ${JSON.stringify(root)},
      excerpt: '  Would you like to run the following command?\\n  $ ' + cmd }, key); await sleep(600); };
    const card = () => (document.querySelector('.ft-slot.ft-mod-rulings') || {}).textContent || '';
    const press = async (text) => { [...document.querySelectorAll('.ft-mod-rulings button')].find((b) => b.textContent === text).click(); await sleep(600); };
    const panel = () => (document.querySelector('#ft-rulings') || {}).textContent || '';
    ${body} })()`;
  const r = await runApp({ profile: 'existing', js, root, delay: 30000, timeout: 45000 });
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  return r.value;
}

test('F1: a different answer withdraws the offer, so the reversed one cannot be saved', () => {
  for (const other of ['esc', 'p']) {
    const r = rig();
    r.answer('ls'); r.answer('ls');
    const { offer } = r.answer('ls');
    assert.equal(r.answer('ls', other).drop, offer.id, other);
    assert.throws(() => r.call('save', { id: offer.id }), /no longer/);
  }
});

test('F1: hidden app: the card goes when the answer is reversed', { timeout: 60000 }, async () => {
  const v = await inApp(`for (let i = 0; i < 3; i++) await answer('ls');
    const up = card(); await answer('ls', 'esc');
    return JSON.stringify({ up, after: card() });`);
  assert.match(v.up, /Always in this project/);
  assert.equal(v.after, '');
});

test('F2: "Not now" restarts the count', () => {
  const r = rig();
  r.answer('ls'); r.answer('ls');
  r.call('notNow', { id: r.answer('ls').offer.id });
  assert.deepEqual(r.answer('ls'), {});
  assert.deepEqual(r.answer('ls'), {});
  assert.equal(r.answer('ls').offer.count, 3);
});

test('F2: hidden app: after "Not now" the next answer does not bring the card back', { timeout: 60000 }, async () => {
  const v = await inApp(`for (let i = 0; i < 3; i++) await answer('ls');
    await press('Not now'); await answer('ls');
    return JSON.stringify({ after: card() });`);
  assert.equal(v.after, '');
});

test('F3: a saved answer that was turned off is not offered again, and keeps its use count', () => {
  const r = rig();
  r.answer('ls'); r.answer('ls');
  const { offer } = r.answer('ls');
  r.call('save', { id: offer.id });
  r.answer('ls');
  r.call('toggle', { id: offer.id, on: false });
  for (let i = 0; i < 4; i++) assert.deepEqual(r.answer('ls'), {});
  assert.equal(r.call('state').answers[0].used, 1);
  assert.equal(r.call('state').answers[0].on, false);
});

test('F4: with "Turn all off" nothing is offered, and a card already up cannot be saved', () => {
  const r = rig();
  r.answer('pwd'); r.answer('pwd');
  const up = r.answer('pwd').offer;
  r.call('allOff', { off: true });
  assert.throws(() => r.call('save', { id: up.id }), /no longer/);
  for (let i = 0; i < 4; i++) assert.deepEqual(r.answer('ls'), {});
  r.call('allOff', { off: false });
  assert.ok(r.answer('ls').offer);
});

test('F4: hidden app: "Turn all off" takes the card away', { timeout: 60000 }, async () => {
  const v = await inApp(`for (let i = 0; i < 3; i++) await answer('ls');
    await press('Always in this project');
    for (let i = 0; i < 3; i++) await answer('pwd');
    const up = card(); commands['rulings.open'](); await sleep(600); await press('Turn all off');
    const off = card(); for (let i = 0; i < 3; i++) await answer('wc a');
    return JSON.stringify({ up, off, later: card() });`);
  assert.match(v.up, /Always in this project/);
  assert.doesNotMatch(v.off + v.later, /Always in this project/);
});

test('F5: the damaged-file warning stays after an answer, until dismissed', () => {
  const r = rig();
  fs.writeFileSync(r.file, 'not json');
  assert.equal(r.call('state').setAside, true);
  r.answer('ls');
  assert.equal(r.call('state').setAside, true);
  r.call('dismissWarning');
  r.answer('ls');
  assert.equal(r.call('state').setAside, false);
});

test('F5: hidden app: the warning shows in the pill and panel with nothing saved, and can be dismissed', { timeout: 60000 }, async () => {
  const data = temp();
  const root = temp();
  fs.mkdirSync(path.join(data, 'features'));
  fs.writeFileSync(path.join(data, 'features', 'rulings.json'), 'not json');
  fs.writeFileSync(path.join(data, 'session.json'), JSON.stringify(existingSession(root)));
  fs.writeFileSync(path.join(data, 'notice.json'), JSON.stringify({ version: require('../../control').NOTICE.version, acceptedAt: new Date().toISOString() }));
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    await sleep(2000);
    const pill = document.querySelector('#ft-pill-rulings');
    const shown = !!pill && !pill.hidden;
    commands['rulings.open'](); await sleep(600);
    const panel = document.querySelector('#ft-rulings');
    const before = panel.textContent;
    const b = panel.querySelector('[data-k="dismiss"]'); if (b) b.click(); await sleep(800);
    return JSON.stringify({ shown, before, after: panel.textContent, gone: !pill || pill.hidden }); })()`;
  const r = await runApp({ profile: 'existing', js, root, delay: 20000, env: { GRIDTERM_USER_DATA: data } });
  for (const d of [data, root]) fs.rmSync(d, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  assert.equal(r.value.shown, true);
  assert.match(r.value.before, /could not be read/);
  assert.doesNotMatch(r.value.after, /could not be read/);
  assert.equal(r.value.gone, true);
});

test('F6: hidden app: the panel and card say that only answers given in Decide count', { timeout: 60000 }, async () => {
  const v = await inApp(`commands['rulings.open'](); await sleep(600);
    const empty = panel(); commands['rulings.open']();
    for (let i = 0; i < 3; i++) await answer('ls');
    const offer = card(); await press('Always in this project'); commands['rulings.open'](); await sleep(600);
    return JSON.stringify({ empty, offer, listed: panel() });`);
  assert.match(v.empty, /the same way 3 times in Decide/);
  assert.match(v.offer, /3 times in Decide\./);
  for (const text of [v.empty, v.listed]) assert.match(text, /Only answers given in Decide count\./);
});

test('F7: nits: no confirmation date is expired, the shown command must match, nothing is "used" while all off', () => {
  const r = rig();
  r.answer('ls'); r.answer('ls');
  const { offer } = r.answer('ls');
  r.call('save', { id: offer.id });
  r.call('allOff', { off: true });
  r.answer('ls');
  assert.equal(r.call('state').answers[0].used, 0);
  assert.equal(r.call('state').answers[0].on, false, 'rows read as off while all are off');
  r.call('allOff', { off: false });
  const good = fs.readFileSync(r.file, 'utf8');
  for (const spoil of [(a) => { delete a.confirmedAt; }, (a) => { a.command = 'pwd'; }]) {
    const doc = JSON.parse(good);
    spoil(doc.data.answers[0]);
    fs.writeFileSync(r.file, JSON.stringify(doc));
    assert.equal(r.call('match', { question: r.q('ls'), cwd: r.root }), null);
  }
});

test('hidden app: the command palette opens the panel; only clicks in Runcom can save, and edit has no command field', { timeout: 60000 }, async () => {
  assert.ok(!fs.existsSync(path.join(__dirname, 'cli.js')), 'no command line verb (S-K02-7)');
  const v = await inApp(`for (let i = 0; i < 3; i++) await answer('ls');
    await press('Always in this project');
    commands.palette(); await sleep(300);
    const input = document.querySelector('#palette input');
    input.value = 'Saved answers'; input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await sleep(600);
    const el = document.querySelector('#ft-rulings');
    const opened = !!el && el.contains(document.activeElement) && !document.querySelector('#palette');
    await press('Edit');
    return JSON.stringify({ opened, fields: el.querySelectorAll('input, textarea, [contenteditable]').length, editing: !!el.querySelector('[data-k="save-edit"]') });`);
  assert.deepEqual(v, { opened: true, fields: 0, editing: true });
});

test('F8: hidden app: after "Turn all off" and deleting the last answer, offers can be turned on again', { timeout: 60000 }, async () => {
  const v = await inApp(`for (let i = 0; i < 3; i++) await answer('ls');
    await press('Always in this project');
    commands['rulings.open'](); await sleep(600);
    await press('Turn all off'); await press('Delete'); await press('Delete for good');
    const empty = panel();
    const on = [...document.querySelectorAll('.ft-mod-rulings button')].some((b) => b.textContent === 'Turn all on');
    if (on) await press('Turn all on');
    for (let i = 0; i < 3; i++) await answer('pwd');
    return JSON.stringify({ empty, on, card: card() });`);
  assert.equal(v.on, true, v.empty);
  assert.match(v.empty, /All saved answers are off\./);
  assert.match(v.card, /pwd.*Always in this project/);
});

test('F9: an answer switched off by a different answer says why, until the switch is touched', () => {
  const r = rig();
  r.answer('ls'); r.answer('ls');
  const { offer } = r.answer('ls');
  r.call('save', { id: offer.id });
  r.answer('ls', 'esc');
  const row = () => r.call('state').answers[0];
  assert.deepEqual([row().on, row().changed], [false, true]);
  r.call('toggle', { id: offer.id, on: true });
  r.call('toggle', { id: offer.id, on: false });
  assert.equal(row().changed, false);
});

test('F10: hidden app: Delete takes a second press, and the keyboard moves to the next row', { timeout: 60000 }, async () => {
  const v = await inApp(`for (const c of ['ls', 'pwd']) { for (let i = 0; i < 3; i++) await answer(c); await press('Always in this project'); }
    commands['rulings.open'](); await sleep(600);
    const rows = () => [...document.querySelectorAll('#ft-rulings .rl-row')];
    rows()[0].querySelector('[data-k^="delete:"]').focus(); await press('Delete');
    const afterOne = rows().length;
    await press('Delete for good');
    return JSON.stringify({ afterOne, left: rows().length, onRow: document.activeElement === rows()[0] });`);
  assert.deepEqual(v, { afterOne: 2, left: 1, onRow: true });
});

test('F11: hidden app: Esc on a message leaves the offer behind it, and an emptied card gives the keyboard back', { timeout: 60000 }, async () => {
  const v = await inApp(`for (const c of ['ls', 'pwd']) for (let i = 0; i < 3; i++) await answer(c);
    const was = document.activeElement;
    const el = () => document.querySelector('.ft-slot.ft-mod-rulings');
    const esc = async () => { document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await sleep(400); };
    commands['rulings.review'](); await press('Always in this project'); // "Saved" now covers the second offer
    const message = card(); el().focus(); await esc();
    const next = card(); el().focus(); await esc();
    return JSON.stringify({ message, next, empty: card(), back: document.activeElement === was });`);
  assert.equal(v.message, 'Saved');
  assert.match(v.next, /pwd.*Always in this project/);
  assert.deepEqual([v.empty, v.back], ['', true]);
});

test('F12: hidden app: clicking the pill does not take the keyboard from the pane, so Esc returns there', { timeout: 60000 }, async () => {
  const v = await inApp(`for (let i = 0; i < 3; i++) await answer('ls');
    await press('Always in this project');
    const was = document.activeElement;
    const pill = document.querySelector('#ft-pill-rulings');
    // a real click starts with mousedown, whose default moves the keyboard to the button
    const kept = !pill.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    return JSON.stringify({ kept, inPane: !!was.closest('.pane') });`);
  assert.deepEqual(v, { kept: true, inPane: true });
});

test('F13: hidden app: the card says which folder of the project the answer is for', { timeout: 60000 }, async () => {
  const v = await inApp(`for (let i = 0; i < 3; i++) await answer('ls');
    return JSON.stringify({ card: card() });`);
  assert.match(v.card, /from a pane in this project’s top folder\./);
});

test('F14: hidden app: the card is above an open Decide overlay', { timeout: 60000 }, async () => {
  const v = await inApp(`for (let i = 0; i < 3; i++) await answer('ls');
    let deck; features.register('deck', (a) => { deck = a.registerOverlay({ label: 'Needs you' }); });
    deck.open(); await sleep(300);
    const b = [...document.querySelectorAll('.ft-mod-rulings button')].find((x) => x.textContent === 'Not now');
    const r = b.getBoundingClientRect();
    const over = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b;
    deck.close();
    return JSON.stringify({ over });`);
  assert.equal(v.over, true);
});

test('F15: an offer reversed elsewhere is no longer listed as offered', () => {
  const r = rig();
  r.answer('ls'); r.answer('ls');
  const { offer } = r.answer('ls');
  const held = [{ id: offer.id, answer: 'yes' }];
  assert.deepEqual(r.call('offered', { offers: held }), [offer.id]);
  r.answer('ls', 'p'); // another window
  assert.deepEqual(r.call('offered', { offers: held }), []);
  r.answer('ls', 'esc'); r.answer('ls', 'esc'); r.answer('ls', 'esc');
  assert.deepEqual(r.call('offered', { offers: held }), [], 'the same question, offered with the other answer');
});

test('F15: hidden app: a card goes when another window reverses the answer', { timeout: 60000 }, async () => {
  const v = await inApp(`for (let i = 0; i < 3; i++) await answer('ls');
    const up = card();
    // another window: the same question told straight to the main process
    await call('record', { question: { id: 'other:1', pane: 9, agent: 'codex', promptId: 'approval', exact: true, project: 'billing', projectRoot: root,
      excerpt: '  Would you like to run the following command?\\n  $ ls' }, key: 'p', cwd: root });
    await sleep(800);
    return JSON.stringify({ up, after: card() });`);
  assert.match(v.up, /Always in this project/);
  assert.equal(v.after, '');
});

test('F16: hidden app: saving from the card gives the keyboard back at once, also with another offer waiting', { timeout: 60000 }, async () => {
  const v = await inApp(`for (const c of ['ls', 'pwd']) for (let i = 0; i < 3; i++) await answer(c);
    const was = document.activeElement;
    const click = async (t) => { const b = [...document.querySelectorAll('.ft-mod-rulings button')].find((x) => x.textContent === t); b.focus(); b.click(); await sleep(800); };
    commands['rulings.review'](); await click('Always in this project');
    const first = [card(), document.activeElement === was];
    await sleep(8000);
    commands['rulings.review'](); await click('Always in this project');
    return JSON.stringify({ first, last: [card(), document.activeElement === was] });`);
  assert.deepEqual(v, { first: ['Saved', true], last: ['Saved', true] });
});

test('F17: hidden app: Esc on the card acts on the card, not on the Decide overlay above the grid', { timeout: 60000 }, async () => {
  const v = await inApp(`for (let i = 0; i < 3; i++) await answer('ls');
    let deck; features.register('deck', (a) => { deck = a.registerOverlay({ label: 'Needs you' }); });
    deck.open(); await sleep(300);
    commands['rulings.review'](); await sleep(200);
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await sleep(500);
    return JSON.stringify({ card: card(), open: deck.isOpen });`);
  assert.deepEqual(v, { card: '', open: true });
});

test('F18: hidden app: a focused button is not carried over to another command\u2019s suggestion', { timeout: 60000 }, async () => {
  const v = await inApp(`for (const c of ['ls', 'pwd']) for (let i = 0; i < 3; i++) await answer(c);
    const b = document.querySelector('.ft-mod-rulings [data-k="always"]'); b.focus();
    await answer('ls'); // offered again: it moves behind the other one
    return JSON.stringify({ card: card(), on: document.activeElement.dataset.k || '' });`);
  assert.match(v.card, /pwd.*Always in this project/);
  assert.equal(v.on, '');
});

test('F19: hidden app: the palette also finds the panel as "Standing rulings"', { timeout: 60000 }, async () => {
  const v = await inApp(`commands.palette(); await sleep(300);
    const input = document.querySelector('#palette input');
    input.value = 'Standing rulings'; input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await sleep(600);
    return JSON.stringify({ open: !!document.querySelector('#ft-rulings') });`);
  assert.equal(v.open, true);
});

test('F20: hidden app: the empty panel says which questions can be saved', { timeout: 60000 }, async () => {
  const v = await inApp(`commands['rulings.open'](); await sleep(600); return JSON.stringify({ empty: panel() });`);
  assert.match(v.empty, /Only for Codex.*read-only command.*Claude’s, are not saved/);
});

test('F21: hidden app: the offer card says how to reach it from the keyboard', { timeout: 60000 }, async () => {
  const v = await inApp(`for (let i = 0; i < 3; i++) await answer('ls'); return JSON.stringify({ card: card() });`);
  assert.match(v.card, /⌘⇧P, then “Review suggested answer”/);
});

test('F22: hidden app: the panel sits beside the panes, not over them', { timeout: 60000 }, async () => {
  const v = await inApp(`commands['rulings.open'](); await sleep(900);
    const at = document.querySelector('#ft-rulings').getBoundingClientRect();
    const right = Math.max(...[...document.querySelectorAll('.pane')].map((p) => p.getBoundingClientRect().right));
    return JSON.stringify({ right, left: at.left });`);
  assert.ok(v.right <= v.left + 1, JSON.stringify(v));
});

test('F23: hidden app: "Turn all off" does not touch the line under it', { timeout: 60000 }, async () => {
  const v = await inApp(`for (let i = 0; i < 3; i++) await answer('ls');
    await press('Always in this project'); commands['rulings.open'](); await sleep(600);
    const box = document.querySelector('#ft-rulings');
    return JSON.stringify({ gap: box.querySelector('.rl-item').getBoundingClientRect().top - box.querySelector('[data-k="all"]').getBoundingClientRect().bottom });`);
  assert.ok(v.gap >= 8, JSON.stringify(v));
});
