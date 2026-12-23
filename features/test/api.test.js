// The window API in a real, HIDDEN instance (scripts/ux-harness.js): nothing is shown or clicked on screen.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runApp } = require('../../scripts/ux-harness');

test('modules add nothing until used; then pill, command, surface, pane state, send, store and questions work', { timeout: 60000 }, async () => {
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const before = [...document.querySelectorAll('[class*="ft-"]')].filter((e) => e.getClientRects().length && !e.matches('.ft-mod-memory')).length; // the Notes pill is always there
    let api; features.register('deck', (a) => { api = a; });
    const seen = [];
    api.onPaneState((p) => seen.push(p.state));
    api.addPill({ text: 'Decide (1)' });
    api.registerCommand({ id: 'open', label: 'Decide now', run: () => seen.push('ran'), shortcut: 'meta+shift+y' });
    commands['deck.open']();
    const s = api.registerOverlay({ label: 'Deck' }); s.open();
    const open = !!document.querySelector('#ft-deck');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const pane = api.getPanes()[0];
    await sleep(1500);
    await api.sendText(pane.id, 'echo FT-$((40+2))', { shell: true }); // typed, never entered
    window.term.write(pane.id, '\\r');
    await sleep(1500);
    const screen = await api.screen(pane.id, 50);
    window.term.write(pane.id, "printf '\\\\033]7501;state=blocked:kind=permission\\\\007'; sleep 8\\r"); // busy: a report left at an idle prompt is dropped
    await sleep(1500);
    const qs = await api.questions();
    let refused = '';
    try { await api.answer({ pane: pane.id, excerpt: 'x' }, 'y'); } catch (e) { refused = e.message; }
    let ruleKeys = '';
    try { await api.sendKeys(pane.id, 'y', { by: 'rule:1' }); } catch (e) { ruleKeys = e.message; }
    await api.store().set({ n: 1 });
    return JSON.stringify({ before, pill: !!document.querySelector('#ft-pill-deck'), open, closed: !document.querySelector('#ft-deck'), ran: seen.includes('ran'), seen, screen, qs, refused, ruleKeys, stored: await api.store().get() });
  })()`;
  const r = await runApp({ profile: 'existing', js });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.equal(v.before, 0);
  assert.ok(v.pill && v.open && v.closed && v.ran, JSON.stringify(v));
  assert.match(v.screen, /FT-42/);
  assert.ok(v.seen.includes('needs'), JSON.stringify(v.seen));
  assert.equal(v.qs.length, 1);
  assert.equal(v.qs[0].readable, false);
  assert.match(v.refused, /no longer shows/);
  assert.match(v.ruleKeys, /may only answer/);
  assert.deepEqual(v.stored, { n: 1 });
});

test('a surface has a solid background and readable text in every appearance', { timeout: 90000 }, async () => {
  for (const ap of ['void', 'phosphor', 'hud', 'aurora', 'blueprint', 'classic']) {
    const js = `(async () => { let api; features.register('deck', (a) => { api = a; }); api.registerOverlay().open();
      const cs = getComputedStyle(document.querySelector('#ft-deck > .ft-body'));
      return JSON.stringify({ bg: cs.backgroundColor, fg: cs.color }); })()`;
    const r = await runApp({ profile: 'existing', appearance: ap, js });
    assert.ok(r.ok, r.error + r.log);
    assert.doesNotMatch(r.value.bg, /rgba\([^)]*, 0\)|transparent/, `${ap}: ${r.value.bg}`);
    assert.notEqual(r.value.bg, r.value.fg, ap);
  }
});

test('a fake Codex approval is read, and two presses at once send one key', { timeout: 60000 }, async () => {
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ft-codex-'));
  const got = path.join(dir, 'keys');
  fs.writeFileSync(path.join(dir, 'fake.sh'), `printf '  Would you like to run the following command?\\n\\n  $ npm test\\n'\nstty -icanon -echo\nprintf '\\033]7501;state=blocked:kind=permission\\007'\nwhile IFS= read -r -n1 c; do printf %s "$c" >> '${got}'; done\n`);
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let api; features.register('deck', (a) => { api = a; });
    await sleep(1500);
    window.term.write(api.getPanes()[0].id, ${JSON.stringify(`(exec -a codex /bin/bash '${path.join(dir, 'fake.sh')}')
`)});
    await sleep(6000);
    const qs = await api.questions();
    const r = qs.length ? await Promise.allSettled([api.answer(qs[0], 'y'), api.answer(qs[0], 'y')]) : [];
    await sleep(1000);
    return JSON.stringify({ qs, r: r.map((x) => x.status) }); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 25000 });
  const keys = fs.existsSync(got) ? fs.readFileSync(got, 'utf8') : '';
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  assert.equal(r.value.qs.length, 1, JSON.stringify(r.value));
  assert.equal(r.value.qs[0].readable, true, JSON.stringify(r.value.qs));
  assert.equal(r.value.qs[0].exact, true);
  assert.deepEqual(r.value.r.sort(), ['fulfilled', 'rejected']);
  assert.equal(keys, 'y');
});

test('a fake Claude Code trust question: yes moves the highlight, checks it, then presses Enter', { timeout: 60000 }, async () => {
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ft-claude-'));
  const got = path.join(dir, 'keys');
  const fixture = (f) => path.join(__dirname, '../../scripts/fixtures/agents', f);
  fs.writeFileSync(path.join(dir, 'fake.sh'), [
    `cat '${fixture('claude-trust.txt')}'`,
    'stty -icanon -echo -icrnl',
    "printf '\\033]7501;state=blocked\\007'",
    "while IFS= read -r -n1 -d '' c; do",
    `  printf %s "$c" >> '${got}'`,
    `  if [ "$c" = B ]; then printf '\\033[2J\\033[H'; cat '${fixture('claude-trust-after-down.txt')}'; fi`,
    'done', ''].join('\n'));
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let api; features.register('deck', (a) => { api = a; });
    await sleep(1500);
    window.term.write(api.getPanes()[0].id, ${JSON.stringify(`(exec -a claude /bin/bash '${path.join(dir, 'fake.sh')}')\r`)});
    await sleep(6000);
    const qs = await api.questions();
    let error = '';
    if (qs.length && qs[0].readable) await api.answer(qs[0], qs[0].choices.find((c) => c.label === 'yes').key).catch((e) => { error = e.message; });
    await sleep(1000);
    // the old box is still up, now with Yes highlighted: it is the same question, so a second Enter is refused
    const again = await api.questions();
    let second = '';
    await api.answer(again[0], 'enter').catch((e) => { second = e.message; });
    await sleep(500);
    return JSON.stringify({ qs, error, second }); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 25000 });
  const keys = fs.existsSync(got) ? fs.readFileSync(got, 'utf8') : '';
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  assert.equal(r.value.qs.length, 1, JSON.stringify(r.value));
  assert.equal(r.value.qs[0].agent, 'claude');
  assert.equal(r.value.error, '');
  assert.match(r.value.second, /just been answered/);
  assert.match(keys, /^\x1b\[B[\r\n]$/, JSON.stringify(keys)); // the shell's read turns Enter into a newline
});

test('a module that holds the keyboard keeps it; closing after its tile has gone lands in another and says so', { timeout: 60000 }, async () => {
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let api; features.register('deck', (a) => { api = a; });
    await sleep(1500);
    const first = api.getPanes()[0].id;
    const esc = () => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const inPane = () => !!document.activeElement.closest('.pane');
    const out = {};
    // a panel with a dialog of its own, held with holdKeyboard
    const panel = api.registerPanel(); panel.open();
    const dialog = api.h('div'); dialog.append(api.h('input')); panel.body.append(dialog);
    const release = api.holdKeyboard(dialog);
    dialog.firstChild.focus();
    const [second] = (await api.openTiles({ count: 1 })).ids;
    await sleep(800);
    out.heldAfterNew = !inPane() && dialog.contains(document.activeElement);
    out.shown = [...document.querySelectorAll('.pane.focused')].length;
    control.focus({ id: second });
    await sleep(200);
    out.heldAfterFocus = !inPane();
    release(); panel.close();
    await sleep(200);
    out.backTo = document.activeElement.closest('.pane') === byId.get(first).el;
    // an overlay whose tile closes under it
    const card = api.registerOverlay({ id: 'card' }); card.open();
    control.close({ id: first });
    await sleep(500);
    out.stillHeld = card.body.contains(document.activeElement);
    esc();
    await sleep(300);
    out.landed = document.activeElement.closest('.pane') === byId.get(second).el;
    out.note = (document.querySelector('.ft-note') || {}).textContent || '';
    // a side panel: its tile closes while the keyboard is nowhere, and Esc still closes it
    const side = api.registerPanel({ id: 'side' }); side.open();
    await api.openTiles({ count: 1 });
    await sleep(500);
    out.sideKept = side.body.contains(document.activeElement); // no dialog, no hold: focus inside a panel is enough
    document.activeElement.blur();
    esc();
    await sleep(200);
    out.escFromNowhere = !side.isOpen && inPane();
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 25000 });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.ok(v.heldAfterNew && v.heldAfterFocus && v.backTo && v.stillHeld && v.landed && v.sideKept && v.escFromNowhere, JSON.stringify(v));
  assert.equal(v.shown, 1);
  assert.match(v.note, /^Pane #\d+ closed\. You are now in #\d+\.$/);
});

test('the Overview, the current tab, a docked panel and an answer typed in a tile', { timeout: 90000 }, async () => {
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ft-typed-'));
  fs.writeFileSync(path.join(dir, 'fake.sh'), "printf '  Would you like to run the following command?\\n\\n  $ npm test\\n'\nstty -icanon -echo\nprintf '\\033]7501;state=blocked:kind=permission\\007'\nwhile IFS= read -r -n1 c; do [ \"$c\" = y ] && printf '\\033[2J\\033[3J\\033[H'; done\n"); // redraws at once on the answer
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let api; features.register('deck', (a) => { api = a; });
    const typed = [];
    api.onTypedAnswer((q, key) => typed.push([q.pane, q.agent, key, q.exact, q.excerpt.includes('npm test')]));
    await sleep(1500);
    const id = api.getPanes()[0].id;
    const out = { focused: api.focusedPane() === id, tab: api.currentTab(), broadcasting: api.broadcasting(), dialog: api.coreDialogOpen() };
    const width = () => document.getElementById('grids').getBoundingClientRect().width;
    const before = width();
    const panel = api.registerPanel({ dock: true }); panel.open();
    await sleep(300);
    out.narrowed = before - width();
    out.panelWidth = panel.el.getBoundingClientRect().width;
    panel.close();
    await sleep(300);
    out.restored = width() === before;
    out.row = api.openOverview({ pane: id });
    out.inOverview = !!document.activeElement.closest('#overview') || document.activeElement === ovBody;
    out.selected = !!ovBody.querySelector('.ov-row.sel');
    setOverview(false);
    window.term.write(id, ${JSON.stringify(`(exec -a codex /bin/bash '${path.join(dir, 'fake.sh')}')
`)});
    await sleep(5000);
    const term = byId.get(id).term;
    term.input('n'); // not a choice
    await sleep(500);
    term.input('y');
    await sleep(1000);
    out.typed = typed;
    out.id = id;
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 25000 });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.ok(v.focused && v.restored && v.row && v.inOverview && v.selected, JSON.stringify(v));
  assert.deepEqual([v.broadcasting, v.dialog, v.tab.focused, v.tab.panes], [false, false, v.id, [v.id]]);
  assert.ok(v.narrowed > 0 && Math.abs(v.narrowed - v.panelWidth) < 2, JSON.stringify(v));
  assert.deepEqual(v.typed, [[v.id, 'codex', 'y', true, true]]);
});
