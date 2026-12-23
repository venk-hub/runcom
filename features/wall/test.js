// The Team wall's live view and keyboard in a real, HIDDEN instance (scripts/ux-harness.js). The key events are made in
// the window and dispatched to whatever has the keyboard at that moment; nothing is shown or pressed on screen.
// What a card says and how the grid is sized are tested by test-state.js and test-layout.js, not here.
'use strict';
require('../../scripts/temp-clean');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');

// Shared by the scripts run in the window.
const HELP = `
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const CODES = { Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
  const key = (k, type = 'keydown', more = {}) => document.activeElement.dispatchEvent(new KeyboardEvent(type, { key: k, code: k, keyCode: CODES[k], which: CODES[k], bubbles: true, cancelable: true, ...more }));
  const press = (k) => { key(k); if (document.activeElement) key(k, 'keyup'); };
  const shortcut = () => key('O', 'keydown', { code: 'KeyO', metaKey: true, shiftKey: true });
  const isOpen = () => !!document.querySelector('#ft-wall');
  const cards = () => [...document.querySelectorAll('#ft-wall .wall-card')];
  const sel = () => cards().findIndex((c) => c.getAttribute('aria-selected') === 'true');
  const tileOf = () => { const e = document.activeElement.closest('.pane'); const p = e && [...byId.values()].find((x) => x.el === e); return p ? p.id : 0; };
  let api; features.register('deck', (a) => { api = a; });
`;

// 50 cards without 50 terminals: the same renderer.js again, given an api whose panes are made up. The surface, state.js,
// layout.js and style.css are the real ones.
const FIFTY = `
  let fake = Array.from({ length: 50 }, (_, i) => ({ id: 1001 + i, jid: 'fake' + i, run: 0, name: 'agent ' + (i + 1), title: '', cwd: '/x', cmd: '', busy: false, agent: '', state: i % 7 ? null : 'done', text: '', kind: '', since: 0 }));
  const went = []; let toggle; let real;
  const register = window.features.register;
  register('wall', (a) => { real = a; });
  window.features.register = (name, setup) => setup({ ...real, registerCommand: (c) => { toggle = c.run; }, onPaneState: () => {},
    getPanes: () => fake, getProjects: () => [{ name: 'fifty', shown: true, panes: fake.map((p) => p.id) }],
    focusedPane: () => 1003, goToPane: (id) => went.push(id), running: async () => null });
  ${fs.readFileSync(path.join(__dirname, 'renderer.js'), 'utf8')}
  window.features.register = register;
`;

test('command and shortcut open it; one tile to six; arrows, Return, Esc; rename and close while open; fifty cards', { timeout: 90000 }, async () => {
  const js = `(async () => { ${HELP}
    const out = {};
    const errors = []; const real_ = console.error; console.error = (...a) => { errors.push(a.map(String).join(' ')); real_(...a); };
    const g = () => document.querySelector('.wall-grid');
    const cols = () => Number(g().style.getPropertyValue('--wall-cols'));
    const arrows = () => { const at = []; for (const a of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp']) { press(a); at.push(sel()); } return at; };
    const many = (a) => { for (let i = 0; i < 60; i++) press(a); return sel(); };
    await sleep(1500);
    const first = api.getPanes()[0].id;
    out.keys = (COMMAND_LABELS.find((c) => c[0] === 'wall.open') || [])[3];
    commands['wall.open']();
    out.byCommand = isOpen();
    out.one = [cards().length, sel()];
    out.head = [document.querySelector('.wall-title').textContent, document.querySelector('.wall-keys').textContent, [...document.querySelectorAll('.wall-keys kbd')].map((k) => k.textContent)];
    for (const a of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp']) press(a);
    out.oneAfterArrows = sel();
    press('Escape');
    out.escOne = !isOpen() && tileOf() === first;
    shortcut();
    out.byShortcut = isOpen();
    shortcut();
    out.toggled = !isOpen() && tileOf() === first;

    await api.openTiles({ count: 5 }); // six real tiles, never more
    await sleep(1500);
    const ids = api.getProjects().find((p) => p.shown).panes;
    out.tiles = ids.length;
    const from = ids[2];
    api.goToPane(from);
    await sleep(300);
    commands['wall.open']();
    out.six = cards().length;
    out.startsOnMine = sel() === 2;
    many('ArrowLeft');
    const c = cols();
    out.moved = String(arrows()) === String([1, 1 + c, c, 0]);
    press('Escape');
    await sleep(200);
    out.escBack = !isOpen() && tileOf() === from;

    // Return opens the tile that is selected
    commands['wall.open']();
    many('ArrowLeft'); for (let i = 0; i < 4; i++) press('ArrowRight');
    const want = ids[sel()];
    key('Enter');
    out.stillOpenOnKeydown = isOpen();
    key('Enter', 'keyup');
    await sleep(200);
    out.opened = !isOpen() && want === ids[4] && tileOf() === want;

    // from the Overview: Esc and the shortcut give the keyboard back to it, Return still opens the tile
    const inOverview = () => !!document.activeElement.closest('#overview');
    const fromOverview = async () => { api.openOverview(); await sleep(200); shortcut(); return isOpen(); };
    out.ov = [await fromOverview()];
    press('Escape'); await sleep(300);
    out.ov.push(!isOpen() && inOverview());
    await fromOverview(); shortcut(); await sleep(300);
    out.ov.push(!isOpen() && inOverview());
    await fromOverview(); many('ArrowLeft'); press('Enter'); await sleep(500);
    out.ov.push(!isOpen() && tileOf() === ids[0]);
    setOverview(false); api.goToPane(ids[4]); await sleep(300);
    commands['wall.open'](); press('Escape'); await sleep(300);
    out.ov.push(tileOf() === ids[4] && !document.body.classList.contains('ov-open'));

    // rename and close while open
    commands['wall.open']();
    const card = cards()[4];
    setName(byId.get(ids[4]), 'alpha');
    await sleep(1500);
    out.renamed = cards()[4] === card && card.querySelector('.wall-who').textContent.includes('alpha');
    const next = cards()[5];
    control.close({ id: ids[4] });
    await sleep(1500);
    out.afterClose = [cards().length, sel(), cards()[4] === next, card.isConnected];
    control.close({ id: ids[0] });
    await sleep(1500);
    out.keptTile = cards()[sel()] === next;
    out.counted = document.querySelector('.wall-count').textContent;
    press('Escape');

    ${FIFTY}
    toggle();
    await sleep(200);
    const size = () => [g().style.getPropertyValue('--wall-card-h'), g().clientHeight];
    const before = size();
    const n = cols();
    const f = out.fifty = { cards: cards().length, cols: n, start: sel(), scrolls: g().scrollHeight > g().clientHeight + 1 };
    f.moved = String(arrows()) === String([3, 3 + n, 2 + n, 2]);
    f.bottom = many('ArrowDown'); f.end = many('ArrowRight'); f.first = many('ArrowLeft');
    await sleep(2500);
    f.steady = String(size()) === String(before) && before[1] > innerHeight / 2 && before[1] < innerHeight;
    press('ArrowRight'); press('Enter');
    f.went = went;
    f.closed = !isOpen();
    toggle(); many('ArrowRight');
    fake = fake.slice(0, -1); // the selected, last one closes
    await sleep(1500);
    f.neighbour = [cards().length, sel()];
    press('Escape');

    // the header never says more than it knows
    const header = async (panes) => {
      fake = panes.map((more, i) => ({ id: 2001 + i, jid: 'h' + i, run: 0, name: '', title: '', cwd: '/x', cmd: '', busy: false, agent: '', state: null, text: '', kind: '', since: 0, ...more }));
      toggle(); await sleep(100);
      const c = document.querySelector('.wall-count');
      const said = [c.textContent, c.dataset.needs];
      press('Escape');
      return said;
    };
    const cant = { agent: 'codex' }; const bad = { state: 'error' }; const asks = { state: 'needs' };
    out.said = [await header([{}, {}]), await header([cant, cant, {}]), await header([bad, {}]), await header([bad, cant]),
      await header([asks]), await header([asks, asks, bad, cant, cant, cant])];
    out.errors = errors.filter((e) => /wall|features:/.test(e));
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 40000, timeout: 60000 });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  const why = JSON.stringify(v);
  assert.equal(v.keys, '⌘⇧O', why); // empty when the shortcut was refused
  assert.deepEqual(v.errors, []);
  assert.ok(v.byCommand && v.byShortcut && v.toggled && v.escOne, why);
  assert.deepEqual(v.one, [1, 0], why);
  assert.equal(v.oneAfterArrows, 0);
  assert.ok(v.head[0], why);
  assert.equal(v.head[1], '← → ↑ ↓ move · ↵ opens the tile · Esc back', why);
  assert.deepEqual(v.head[2], ['← → ↑ ↓', '↵', 'Esc'], why);
  assert.deepEqual([v.tiles, v.six], [6, 6], why);
  assert.ok(v.startsOnMine && v.moved && v.escBack, why);
  assert.deepEqual(v.ov, [true, true, true, true, true], why);
  assert.deepEqual(v.said, [['nothing needs you', '0'], ["none says it needs you · 2 can't tell", '0'], ['none says it needs you · 1 failed', '0'],
    ["none says it needs you · 1 failed · 1 can't tell", '0'], ['1 needs you', '1'], ["2 need you · 1 failed · 3 can't tell", '2']], why);
  assert.ok(v.stillOpenOnKeydown && v.opened && v.renamed && v.keptTile, why);
  assert.deepEqual(v.afterClose, [5, 4, true, false], why);
  assert.equal(v.counted, 'nothing needs you', why);
  const f = v.fifty;
  assert.deepEqual([f.cards, f.start, f.scrolls], [50, 2, false], why);
  assert.ok(f.cols > 1 && f.moved && f.bottom >= 50 - f.cols && f.steady && f.closed, why);
  assert.deepEqual([f.end, f.first, f.went, f.neighbour], [49, 0, [1002], [49, 48]], why);
});

test('a busy tile is asked what runs in it, so an exited agent does not show as working; resize lays out again', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-wall-'));
  // an agent reports "working" and exits; another program then runs in the same tile
  fs.writeFileSync(path.join(dir, 'fake.sh'), "printf '\\033]7501;state=working\\007'\nsleep 1\n");
  const js = `(async () => { ${HELP}
    await sleep(1500);
    const id = api.getPanes()[0].id;
    window.term.write(id, ${JSON.stringify(`(exec -a codex /bin/bash '${path.join(dir, 'fake.sh')}'); sleep 40\r`)});
    await sleep(4000);
    let laid = 0; const size = window.wallLayout.grid;
    window.wallLayout.grid = (...a) => { laid++; return size(...a); };
    commands['wall.open']();
    await sleep(2500);
    const card = cards()[0];
    const state = card.dataset.state;
    const before = laid;
    window.dispatchEvent(new Event('resize'));
    await sleep(100);
    const resized = laid > before;
    press('Escape');
    const after = laid;
    await sleep(2500);
    return JSON.stringify({ pane: api.getPanes()[0].state, state, resized, stopped: laid === after }); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 25000 });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  const why = JSON.stringify(v);
  assert.equal(v.state, 'running', why);
  assert.ok(v.resized && v.stopped, why); // and nothing keeps running once it is closed
});

test('SAFETY: the Return that opens a tile never reaches it, held or not, also from the palette', { timeout: 90000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-wall-'));
  const got = path.join(dir, 'bytes');
  // a tile at an approval question that records every byte it is sent
  fs.writeFileSync(path.join(dir, 'fake.sh'), `stty raw -echo\nprintf '\\033]7501;state=blocked:kind=permission\\007'\nexec cat >> '${got}'\n`);
  const js = `(async () => { ${HELP}
    const out = {};
    await sleep(1500);
    const asking = api.getPanes()[0].id;
    window.term.write(asking, ${JSON.stringify(`bash '${path.join(dir, 'fake.sh')}'\r`)});
    const [other] = (await api.openTiles({ count: 1 })).ids;
    await sleep(2500);
    out.blocked = api.getPanes().find((p) => p.id === asking).state;
    const choose = () => { commands['wall.open'](); press('ArrowLeft'); return sel(); };
    const held = async () => { key('Enter'); for (let i = 0; i < 5; i++) { await sleep(30); key('Enter', 'keydown', { repeat: true }); } };

    api.goToPane(other); await sleep(300);
    out.chose = choose();
    out.head = [document.querySelector('.wall-count').textContent, cards()[0].dataset.state];
    press('Enter'); await sleep(500);
    out.normal = !isOpen() && tileOf() === asking;

    api.goToPane(other); await sleep(300);
    choose();
    await held();
    out.openWhileHeld = isOpen();
    key('Enter', 'keyup'); await sleep(500);
    out.held = !isOpen() && tileOf() === asking;

    // from the palette, while in the asking tile itself: that Return, its repeats and its release all land in the wall
    openPalette(); await sleep(300);
    const input = document.activeElement;
    input.value = 'Team wall';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await held();
    out.fromPalette = isOpen();
    key('Enter', 'keyup'); await sleep(500);
    out.staysOpen = isOpen() && sel() === 0;

    // clicking a card opens it
    press('Escape'); api.goToPane(other); await sleep(300);
    commands['wall.open']();
    cards()[0].click(); await sleep(500);
    out.clicked = !isOpen() && tileOf() === asking;

    // the control: a Return meant for the tile does arrive, so "nothing" above means something
    press('Enter'); await sleep(1500);
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 40000, timeout: 70000 });
  const bytes = fs.existsSync(got) ? fs.readFileSync(got, 'utf8') : null;
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  const why = JSON.stringify(v);
  assert.equal(v.blocked, 'needs', why);
  assert.equal(v.chose, 0, why);
  assert.deepEqual(v.head, ['1 needs you', 'needs'], why);
  assert.ok(v.normal && v.openWhileHeld && v.held && v.fromPalette && v.staysOpen && v.clicked, why);
  assert.equal(bytes, '\r', `the tile received ${JSON.stringify(bytes)}: only the control's Return may be there`);
});
