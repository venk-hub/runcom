// SPDX-License-Identifier: Apache-2.0
// Acceptance tests for K01, the Decision Deck: spec build/spec/K01.md section 8 (tests "A1".."A12") and the
// security rules S-K01-*. Each test starts its own HIDDEN instance (fixtures/drive.js, the method of
// scripts/test-hidden.js: real key events sent to that instance's own page only). Tiles run fixtures/agent.js under the
// name codex or claude; the real programs are never started. The screens in fixtures/scenes.js are hand-written.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { start } = require('./fixtures/drive');

const T = { timeout: 180000 };
const APPEARANCES = ['void', 'phosphor', 'hud', 'aurora', 'blueprint', 'classic'];

// Run fn with a fresh instance. d.tiles: every stand-in made, so "nothing sent" always means every one of them.
async function withApp(fn) {
  const app = await start();
  const d = { app, tiles: [], js: app.js, sleep: app.sleep };
  d.tile = async (proc, scene) => { const t = await app.tile(proc, scene); d.tiles.push(t); return t; };
  d.logs = () => d.tiles.map((t) => app.log(t).join(''));
  d.got = (t) => app.log(t).join('');
  d.clear = () => d.tiles.forEach((t) => fs.writeFileSync(path.join(app.tmp, 'ctl', `${t.name}.log`), ''));
  d.nothing = (why) => assert.deepEqual(d.logs(), d.tiles.map(() => ''), `${why}: no tile may receive anything`);
  d.card = () => app.js("(document.querySelector('#ft-deck') || {}).textContent || ''");
  d.isOpen = () => app.js("!!document.querySelector('#ft-deck')");
  d.pill = () => app.js("(() => { const b = document.querySelector('#ft-pill-deck'); return b && !b.hidden && getComputedStyle(b).display !== 'none' ? b.textContent.trim() : ''; })()");
  d.noticeText = () => app.js("(document.getElementById('notice') || {}).textContent || ''");
  d.front = async () => Number((/›\s*#(\d+)/.exec(await d.card()) || [])[1] || 0);
  d.shows = async (re, ms = 6000) => { const ok = await app.until(async () => re.test(await d.card()), ms); assert.ok(ok, `the card never showed ${re}; it shows: ${JSON.stringify((await d.card()).slice(0, 500))}`); };
  // ↓ until the box is at its end (a card with a tall box takes no number before that)
  d.toEnd = async () => {
    for (let i = 0; i < 40; i++) {
      if (await app.js("(() => { const b = document.querySelector('#ft-deck .ft-deck-box'); return !b || b.scrollTop + b.clientHeight >= b.scrollHeight - 1; })()")) break;
      await app.press('ArrowDown', { wait: 60 });
    }
    await app.sleep(500);
  };
  // the number the card shows beside "no"
  d.noKey = async () => { const k = await app.js("([...document.querySelectorAll('#ft-deck .ft-deck-choice')].find((r) => /^\\d\\s*no$/i.test(r.textContent.trim())) || { textContent: '' }).textContent.trim()[0] || ''"); assert.ok(k, 'the card offers no "no"'); return k; };
  d.chord = () => app.press('j', { mods: ['meta', 'shift'] });
  d.open = async () => {
    await d.chord();
    assert.ok(await app.until(d.isOpen, 4000), '⌘⇧J did not open the deck (#ft-deck)');
    await app.until(async () => !/Checking your tiles/.test(await d.card()), 6000);
    await app.sleep(600); // answer keys are ignored for 400 ms after a card appears
  };
  d.key = async (k, o) => { await app.press(k, o); await app.sleep(500); };
  // wait until the app has seen the tiles' states (the program name is polled)
  d.settle = async (waiting) => {
    await app.js('setFocus(allPanes()[0])');
    const ok = await app.until(async () => (await app.js('waitingPanes().length')) === waiting, 12000);
    assert.ok(ok, `staging: ${waiting} tiles should be waiting, ${await app.js('waitingPanes().length')} are`);
    await app.sleep(4000);
  };
  d.focus = (t) => app.js(`(() => { const p = byId.get(${t.id}); if (p.tab !== cur) switchTab(p.tab); setFocus(p); p.term.focus(); })()`);
  d.focused = () => app.js('cur.focused.id');
  try { await fn(d); } finally { await app.close(); }
}
const has = (id) => new RegExp(`#${id}(?!\\d)`);

test('A0 positive control: a real key reaches the focused stand-in (without this, "nothing sent" means nothing)', T, () => withApp(async (d) => {
  const a = await d.tile('codex', 'quiet');
  await d.focus(a);
  await d.key('x');
  assert.equal(d.got(a), 'x');
}));

test('A1 count, pill, order (needs you oldest first, then failed), skip, nothing marked seen', T, () => withApp(async (d) => {
  const a = await d.tile('codex', 'quiet');
  const b = await d.tile('claude', 'quiet');
  const f = await d.tile('codex', 'quiet');
  for (const [t, s] of [[f, 'failed'], [b, 'claude'], [a, 'codex']]) { d.app.scene(t, s); await d.sleep(1800); }
  await d.settle(3);
  assert.equal(await d.pill(), 'Decide (3)');
  await d.open();
  await d.shows(/1 of 3/);
  assert.equal(await d.front(), b.id, 'the tile that has waited longest comes first, not the lowest number');
  await d.key('s');
  assert.equal(await d.front(), a.id);
  await d.key('s');
  assert.equal(await d.front(), f.id, 'failed comes after needs you');
  await d.shows(/failed/i);
  await d.key('s');
  await d.shows(/Left for later/);
  d.nothing('opening and skipping');
  assert.equal(await d.pill(), 'Decide (3)', 'skip and open mark nothing as seen');
}));

test('A2 nothing waiting: says so, keys go to no tile, Esc goes back', T, () => withApp(async (d) => {
  const a = await d.tile('codex', 'quiet');
  await d.sleep(1000);
  await d.focus(a);
  assert.equal(await d.pill(), '', 'the pill is hidden at 0');
  await d.open();
  await d.shows(/Nothing needs you/);
  await d.shows(/Press Esc to go back\./);
  for (const k of ['a', 'y', '1', 'Enter', 'Tab']) await d.key(k);
  d.nothing('typing on the empty deck');
  assert.ok(await d.js("!!document.activeElement.closest('#ft-deck')"), 'no terminal has focus while the deck is open');
  await d.key('Escape');
  assert.equal(await d.isOpen(), false);
  assert.equal(await d.focused(), a.id);
  d.nothing('Esc must never reach a tile');
}));

test('A3 broadcast on: 1, 2 and 3 reach only the card\'s tile; 2 needs two presses', T, () => withApp(async (d) => {
  const a = await d.tile('codex', 'codex');
  await d.tile('codex', 'quiet');
  await d.tile('claude', 'quiet');
  await d.settle(1);
  await d.js('toggleBroadcast()');
  for (const [keys, sent] of [[['1'], 'y'], [['3'], '\x1b']]) {
    d.app.scene(a, 'codex'); await d.sleep(1500); d.clear();
    await d.open();
    for (const k of keys) await d.key(k);
    await d.sleep(600);
    assert.deepEqual(d.logs(), [sent, '', ''], `key ${keys} with broadcast on; card: ${(await d.card()).slice(-350)}`);
    if (await d.isOpen()) await d.key('Escape');
  }
  d.app.scene(a, 'codex'); await d.sleep(1500); d.clear();
  await d.open();
  await d.key('2');
  d.nothing('first press of a keeps-allowing choice');
  await d.key('2');
  assert.deepEqual(d.logs(), ['p', '', '']);
}));

// Lead's rulings: a Claude card sends only a digit printed beside that option, or Esc. Since core dc80a17 api.questions()
// gives the captured approval screen "yes" = 1 and "no" = Esc.
for (const proc of ['claude', 'claude.exe']) {
  test(`A4 Claude approval (captured screen) in "${proc}": 1 approves by its digit`, T, () => withApp(async (d) => {
    await d.tile(proc, 'claude-real');
    await d.tile('claude', 'quiet');
    await d.settle(1);
    await d.open();
    await d.shows(/approval-test/);
    await d.toEnd();
    await d.key('1');
    await d.sleep(800);
    assert.deepEqual(d.logs(), ['1', '']);
  }));
}

test('A4 Claude approval: 2 and 3 are "Yes, …" rows in the box, so they must not decline; "no" is sent as Esc by its own number', T, () => withApp(async (d) => {
  await d.tile('claude', 'claude-real');
  await d.settle(1);
  await d.open();
  await d.shows(/approval-test/);
  await d.toEnd();
  const no = await d.noKey();
  for (const k of ['2', '3']) { await d.key(k); await d.sleep(400); d.nothing(`${k} (the box says "${k}. Yes, …"; the card numbers "no" ${no})`); }
  await d.key(no);
  await d.sleep(800);
  assert.deepEqual(d.logs(), ['\x1b']);
}));

test('A4/A8 Claude card sends only its two choices: "always allow" and other keys do nothing (S-K01-2, S-K01-3)', T, () => withApp(async (d) => {
  await d.tile('claude', 'claude-real');
  await d.settle(1);
  await d.open();
  await d.shows(/approval-test/);
  await d.toEnd();
  for (const k of ['y', 'n', '3', '9', '0']) await d.key(k);
  d.nothing('y, n, 3, 9, 0');
  await d.key('Escape');
  await d.open();
  await d.toEnd();
  await d.key('Enter');
  d.nothing('Return with no row moved to');
}));

test('A4 unrecognised Claude menus are "can\'t read" and send nothing', T, () => withApp(async (d) => {
  const a = await d.tile('claude', 'claude-tickbox');
  await d.settle(1);
  const wrong = [];
  for (const s of ['claude-tickbox', 'claude-tabs', 'claude-textfield', 'claude-no-marker', 'prose-list', 'unreadable']) {
    d.app.scene(a, s); await d.sleep(1200); d.clear();
    await d.open();
    const card = await d.card();
    for (const k of ['1', '2', '3', 'Enter']) await d.key(k);
    if (!/can.t read the choices/i.test(card) || d.got(a) !== '') wrong.push(`${s} (sent ${JSON.stringify(d.got(a))}; card ${card.slice(0, 120)})`);
    if (await d.isOpen()) await d.key('Escape');
  }
  assert.deepEqual(wrong, []);
}));

test('A4 the same menu in a tile that is not Claude is not read as one', T, () => withApp(async (d) => {
  await d.tile('codex', 'claude');
  await d.settle(1);
  await d.open();
  await d.shows(/can.t read the choices/i);
  await d.key('1');
  d.nothing('a Claude-shaped menu in a Codex tile');
}));

for (const [proc, scene, k] of [['codex', 'codex-chain', '1'], ['claude', 'claude-real-chain', 'no']]) {
  test(`A4 a second question right after your answer (${proc}): "Sent", never "still needs you"`, T, () => withApp(async (d) => {
    const a = await d.tile(proc, scene);
    await d.settle(1);
    await d.open();
    await d.toEnd();
    await d.key(k === 'no' ? await d.noKey() : k);
    const seen = [];
    for (let i = 0; i < 12; i++) { seen.push(await d.card()); await d.sleep(400); }
    assert.ok(seen.some((t) => has(a.id).test(t) && /Sent to #\d+ ✓/.test(t)) , `no "Sent to #${a.id} ✓": ${JSON.stringify(seen[0].slice(0, 300))}`);
    assert.ok(!seen.some((t) => /still needs you/.test(t)), 'it said "still needs you" for a new question');
    await d.shows(proc === 'codex' ? /rm -rf/ : /other-file/);
  }));
}

test('A4 still blocked on the same question after 3 s: says so and offers no number keys', T, () => withApp(async (d) => {
  const a = await d.tile('codex', 'codex-stuck');
  await d.settle(1);
  await d.open();
  await d.key('1');
  await d.shows(/Sent, but #\d+ still needs you\./, 8000);
  await d.key('1');
  assert.equal(d.got(a), 'y', 'one key only');
}));

for (const [proc, from, to, k] of [['codex', 'codex', 'codex-changed', '1'], ['claude', 'claude-real', 'claude-real-changed', 'no']]) {
  test(`A5 question changed under an open card (${proc}), also S-K01-1: nothing sent`, T, () => withApp(async (d) => {
    const a = await d.tile(proc, from);
    await d.settle(1);
    await d.open();
    await d.toEnd();
    const key = k === 'no' ? await d.noKey() : k;
    d.app.scene(a, to);
    assert.ok(await d.app.until(async () => /rm -rf|other-file/.test(await d.js(`paneText(byId.get(${a.id}), 30)`)), 4000), 'the tile redrew');
    await d.app.press(key);
    await d.sleep(800);
    d.nothing('the card was for the old command');
    await d.shows(/question changed\. Nothing was sent\./i);
    await d.shows(proc === 'codex' ? /rm -rf/ : /other-file/);
  }));
}

test('A6 the card\'s tile is closed: says so, sends nothing, moves on', T, () => withApp(async (d) => {
  const a = await d.tile('codex', 'codex');
  const b = await d.tile('codex', 'quiet');
  d.app.scene(b, 'codex-changed');
  await d.settle(2);
  await d.open();
  const first = await d.front();
  const other = first === a.id ? b : a;
  await d.js(`closePane(byId.get(${first}))`);
  await d.shows(new RegExp(`#${first} closed\\. Nothing was sent\\.`), 3000);
  await d.app.press('1');
  assert.equal(d.got(other), '', 'a key pressed during the message answers nothing');
  await d.sleep(2200);
  assert.equal(await d.front(), other.id);
}));

test('A6 answered elsewhere: "no longer needs you"', T, () => withApp(async (d) => {
  const a = await d.tile('codex', 'codex');
  await d.settle(1);
  await d.open();
  d.app.scene(a, 'idle');
  await d.shows(new RegExp(`#${a.id} no longer needs you\\.`), 5000);
  d.nothing('answered elsewhere');
}));

test('A7 and S-K01-5: a held key, a double press, and the same question asked again get one answer', T, () => withApp(async (d) => {
  const a = await d.tile('codex', 'codex-again');
  const b = await d.tile('codex', 'quiet');
  d.app.scene(b, 'codex-changed');
  await d.settle(2);
  await d.open();
  const first = await d.front();
  const [t, o] = first === a.id ? [a, b] : [b, a];
  await d.app.press('1', { up: false, wait: 30 });
  for (let i = 0; i < 6; i++) await d.app.press('1', { repeat: true, up: false, wait: 120 });
  await d.app.press('1', { wait: 30 });
  await d.sleep(2500);
  assert.equal(d.got(t), 'y', 'one answer to the card\'s tile');
  assert.equal(d.got(o), '', 'the next card got nothing');
}));

test('A7 a key pressed as a card appears (under 400 ms) is ignored', T, () => withApp(async (d) => {
  await d.tile('codex', 'codex');
  await d.settle(1);
  await d.chord();
  assert.ok(await d.app.until(async () => /pip install/.test(await d.card()), 5000), 'the card never appeared');
  await d.app.press('1', { wait: 0 });
  await d.sleep(800);
  d.nothing('a key in the first 400 ms');
}));

test('A8 and S-K01-3: a keeps-allowing choice needs the same number twice, also by ↓ and Return', T, () => withApp(async (d) => {
  const a = await d.tile('codex', 'codex');
  await d.settle(1);
  await d.open();
  await d.shows(/Allows this from now on/);
  await d.key('2');
  d.nothing('first press of 2');
  await d.shows(/Also allows this later\. Press 2 again\./);
  await d.key('Escape');
  await d.open();
  for (let i = 0; i < 4; i++) { await d.key('ArrowDown'); if (await d.js("/always|again/i.test((document.querySelector('#ft-deck [aria-selected=true], #ft-deck [aria-current=true], #ft-deck :focus') || {}).textContent || '')")) break; }
  await d.key('Enter');
  assert.ok(!d.got(a).includes('p'), `one Return on the "always" row sent ${JSON.stringify(d.got(a))}`);
  d.clear();
  d.app.scene(a, 'codex'); await d.sleep(1500);
  if (await d.isOpen()) await d.key('Escape');
  await d.open();
  await d.key('2'); await d.key('2');
  assert.equal(d.got(a), 'p');
}));

test('A8 a Codex box with no "always" choice never gets p', T, () => withApp(async (d) => {
  const a = await d.tile('codex', 'codex-no-always');
  await d.settle(1);
  await d.open();
  assert.doesNotMatch(await d.card(), /always/i);
  for (const k of ['3', '2', '2']) await d.key(k);
  assert.ok(!d.got(a).includes('p'), JSON.stringify(d.got(a)));
}));

test('A9 Esc goes back to the tile you left, with a pulse and a notice; O goes to the card\'s tile', T, () => withApp(async (d) => {
  const home = await d.tile('codex', 'quiet');
  const a = await d.tile('codex', 'codex');
  await d.settle(1);
  await d.focus(home);
  await d.js(`(() => { window.__pulsed = false; const el = byId.get(${home.id}).el; new MutationObserver(() => { if (el.classList.contains('pulse')) window.__pulsed = true; }).observe(el, { attributes: true, attributeFilter: ['class'] }); })()`);
  await d.open();
  await d.key('Escape');
  assert.equal(await d.focused(), home.id);
  assert.ok(await d.js(`document.activeElement === byId.get(${home.id}).term.textarea`), 'the terminal has the keyboard again');
  assert.ok(await d.js('window.__pulsed'), 'the tile was pulsed');
  assert.match(await d.noticeText(), new RegExp(`Back in #${home.id}`));
  d.nothing('Esc');
  await d.open();
  await d.key('o');
  assert.equal(await d.isOpen(), false);
  assert.equal(await d.focused(), a.id);
  assert.match(await d.noticeText(), new RegExp(`You.re now typing in #${a.id}`));
  d.nothing('O');
  await d.key('z');
  assert.deepEqual(d.logs(), ['', 'z']);
}));

test('A9 the tile you left is gone: the notice says where you are', T, () => withApp(async (d) => {
  const home = await d.tile('codex', 'quiet');
  await d.tile('codex', 'codex');
  await d.settle(1);
  await d.focus(home);
  await d.open();
  await d.js(`closePane(byId.get(${home.id}))`);
  await d.sleep(600);
  await d.key('Escape');
  assert.match(await d.noticeText(), new RegExp(`That pane closed\\. You.re now in #${await d.focused()}`));
}));

for (const [name, scene] of [['long command', 'codex-long'], ['narrow long command', 'codex-long']]) {
  test(`A10 and S-K01-4 ${name}: no answer until the end has been shown`, T, () => withApp(async (d) => {
    const a = await d.tile('codex', scene);
    await d.settle(1);
    if (name.startsWith('narrow')) await d.app.cdp('Emulation.setDeviceMetricsOverride', { width: 900, height: 500, deviceScaleFactor: 1, mobile: false });
    await d.open();
    const atEnd = () => d.js("(() => { const b = document.querySelector('#ft-deck .ft-deck-box'); return !!b && b.scrollTop + b.clientHeight >= b.scrollHeight - 1; })()");
    assert.equal(await atEnd(), false, 'the fixture must overflow the box');
    await d.key('1');
    d.nothing('1 before scrolling');
    const before = await d.card();
    for (let i = 0; i < 80 && !(await atEnd()); i++) await d.app.press('ArrowDown', { wait: 60 });
    await d.shows(/END-OF-COMMAND/);
    await d.sleep(600);
    await d.key('1');
    assert.equal(d.got(a), 'y', 'after scrolling to the end, 1 sends');
    assert.match(before, /Press ↓ to read it all, then answer\./, 'the card must say why the number did nothing');
  }));
}

test('S-K01-4 a command whose top is off the screen (40 and 100 lines): only "Open tile"', T, () => withApp(async (d) => {
  const a = await d.tile('codex', 'codex-overflow');
  await d.settle(1);
  for (const s of ['codex-overflow', 'codex-huge']) {
    d.app.scene(a, s); await d.sleep(1500); d.clear();
    await d.open();
    await d.shows(/can.t read the choices/i);
    for (let i = 0; i < 30; i++) await d.app.press('ArrowDown', { wait: 30 });
    for (const k of ['1', '2', '3']) await d.key(k);
    d.nothing(s);
    await d.key('Escape');
  }
}));

test('S-K01-6 a trust question shows the folder, or is "Open tile" only', T, () => withApp(async (d) => {
  await d.tile('codex', 'codex-trust');
  await d.settle(1);
  await d.open();
  const card = await d.card();
  if (!/secret-project/.test(card)) {
    await d.shows(/can.t read the choices/i);
    await d.key('1');
    d.nothing('a trust question with no folder shown');
  }
}));

test('S-K01-6 and the ruling: Claude trust is view-only, its two-key "yes" is never sent', T, () => withApp(async (d) => {
  await d.tile('claude', 'claude-trust-here');
  await d.settle(1);
  await d.open();
  await d.shows(/Trust this folder\?/);
  await d.shows(/Go to pane/);
  await d.toEnd();
  assert.equal(await d.js("document.querySelectorAll('#ft-deck .ft-deck-choice, #ft-deck .ft-deck-choice-button').length"), 0, 'no answer button');
  for (const k of ['1', '2', 'Enter']) await d.key(k);
  d.nothing('a trust card');
}));

test('S-K01-6 Claude trust for another folder: the folder is on the card, or nothing can be sent', T, () => withApp(async (d) => {
  await d.tile('claude', 'claude-trust-elsewhere');
  await d.settle(1);
  await d.open();
  if (!/rct-agents\/w1/.test(await d.card())) { await d.key('1'); d.nothing('folder not shown'); }
}));

test('S-K01-1 the deck\'s window part never presses a Claude key by itself (sendKeys compares nothing)', () => {
  const src = fs.readFileSync(path.join(__dirname, 'renderer.js'), 'utf8');
  assert.match(src, /registerOverlay/, 'the deck is not built');
  assert.doesNotMatch(src, /\bsendKeys\s*\(/, 'the re-read, compare and key press must be one step in the main process');
  assert.doesNotMatch(src, /answer:\s*true|window\.term\.write|innerHTML/);
});

test('A11 forty waiting: one card, ⌘ and Ctrl shortcuts do nothing, the digit goes to the card\'s tile only', { timeout: 300000 }, () => withApp(async (d) => {
  const a = await d.tile('codex', 'codex');
  await d.tile('codex', 'quiet');
  await d.sleep(1500);
  await d.js(`(async () => { await addTab(1, 'fill'); while (cur.panes.length < 39) await addPane(cur); await new Promise((r) => setTimeout(r, 2500));
    for (const p of cur.panes) window.term.write(p.id, 'sleep 600\\r'); await new Promise((r) => setTimeout(r, 6000));
    for (const p of cur.panes) { p.records.set('t', { state: 'blocked', at: Date.now(), msg: 'x' }); renderStatus(p); } switchTab(tabs[0]); })()`);
  await d.settle(40);
  assert.equal(await d.pill(), 'Decide (40)');
  await d.focus(d.tiles[1]);
  await d.open();
  await d.shows(/1 of 40/);
  assert.equal(await d.front(), a.id);
  await d.key('s');
  await d.shows(/2 of 40/);
  await d.key('ArrowLeft');
  assert.equal(await d.front(), a.id, '← goes back to the previous card');
  // Spec: the deck swallows these. LOOKS-KEYS line 7 allows "close first, then pass through". Either is accepted (lead to decide);
  // what is never accepted: the deck staying open while the shortcut acts, or a byte reaching a tile.
  const state = () => d.js('JSON.stringify([allPanes().length, tabs.length, broadcast, cur.name, cur.focused.id])');
  for (const [k, mods] of [['w', ['meta']], ['d', ['meta']], ['t', ['meta']], ['ArrowRight', ['meta', 'alt']], ['b', ['meta', 'shift']], ['1', ['meta']], ['k', ['meta']], ['j', ['meta']], ['d', ['ctrl']]]) {
    if (!(await d.isOpen())) await d.open();
    const before = await state();
    await d.key(k, { mods });
    if (await d.isOpen()) {
      assert.equal(await state(), before, `${mods}+${k} acted with the deck open`);
      assert.ok(await d.js("!!document.activeElement.closest('#ft-deck')"), 'focus stayed on the card');
    }
    d.nothing(`${mods}+${k}`);
  }
  if (await d.isOpen()) await d.key('Escape');
  await d.focus(d.tiles[1]);
  d.clear();
  await d.open();
  await d.key('1');
  await d.sleep(3000);
  assert.deepEqual(d.logs(), ['y', ''], `card: ${(await d.card()).slice(-350)}`);
}));

test('A12 every appearance: opaque card, readable text, pill visible', T, () => withApp(async (d) => {
  await d.tile('codex', 'codex');
  await d.settle(1);
  await d.open();
  await d.js('loadAppearances()');
  const bad = [];
  for (const ap of APPEARANCES) {
    await d.js(`applyUiAppearance('${ap}')`);
    await d.sleep(400);
    const r = JSON.parse(await d.js(`(() => {
      const cv = document.createElement('canvas'); cv.width = cv.height = 1; const g = cv.getContext('2d', { willReadFrequently: true });
      const rgba = (c) => { g.clearRect(0, 0, 1, 1); g.fillStyle = c; g.fillRect(0, 0, 1, 1); return [...g.getImageData(0, 0, 1, 1).data]; };
      const lum = (c) => { const [r, g2, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g2 + 0.0722 * b; };
      const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 250) return c.slice(0, 3); } return rgba(getComputedStyle(document.body).backgroundColor).slice(0, 3); };
      const ratio = (el) => { const [x, y] = [lum(rgba(getComputedStyle(el).color).slice(0, 3)), lum(bgOf(el))].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
      const card = document.querySelector('#ft-deck > .ft-body');
      const texts = [...card.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().width && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()));
      const pill = document.querySelector('#ft-pill-deck');
      return JSON.stringify({ alpha: rgba(getComputedStyle(card).backgroundColor)[3], n: texts.length,
        low: texts.map((e) => [e.textContent.trim().slice(0, 30), +ratio(e).toFixed(2)]).filter((x) => x[1] < 4.5),
        pill: pill.getBoundingClientRect().width > 0 && getComputedStyle(pill).visibility !== 'hidden' ? +ratio(pill).toFixed(2) : 0 }); })()`));
    if (r.alpha < 255 || !r.n || r.low.length || r.pill < 4.5) bad.push(`${ap}: ${JSON.stringify(r)}`);
  }
  assert.deepEqual(bad, []);
}));

test('other states: a bell-only tile and a failed tile offer Open and Mark as seen only; M clears it', T, () => withApp(async (d) => {
  const w = await d.tile('claude', 'quiet');
  const f = await d.tile('codex', 'failed');
  await d.js('setFocus(allPanes()[0])');
  d.app.scene(w, 'wants-you');
  await d.settle(2);
  await d.open();
  await d.shows(new RegExp(`#${w.id}.*wants you`));
  await d.key('1');
  await d.key('m');
  await d.sleep(2000);
  await d.shows(new RegExp(`#${f.id}.*failed`));
  await d.key('1');
  await d.key('m');
  await d.sleep(2000);
  d.nothing('bell and failed cards');
  assert.equal(await d.js('waitingPanes().length'), 0);
  assert.equal(await d.pill(), '');
}));

test('for K02: features.use("deck") has open() and onAnswer(), told after a sent answer', T, () => withApp(async (d) => {
  await d.tile('codex', 'codex');
  await d.settle(1);
  assert.equal(await d.js("(() => { const x = features.use('deck'); return !!x && typeof x.open === 'function' && typeof x.onAnswer === 'function'; })()"), true);
  await d.js("window.__ans = []; features.use('deck').onAnswer((q, k) => window.__ans.push([q.pane, k]))");
  await d.open();
  await d.key('1');
  await d.sleep(1000);
  assert.deepEqual(await d.js('window.__ans'), [[d.tiles[0].id, 'y']]);
}));
