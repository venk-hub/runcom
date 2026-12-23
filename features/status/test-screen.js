// What a person sees of Status, in a real, HIDDEN instance (scripts/ux-harness.js). The entries main.js would send are
// faked here. STATUS_SHOTS=<folder> also saves screenshots of the tile chip and the Overview, dark and light.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');

const env = { RUNCOM_STATUS_TICK_MS: '3600000' }; // the real judge stays out of the way
// Three tiles: flagged (its program says done), really done, working. `entry` is what main.js would send.
const setUp = `const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  await sleep(1500);
  await control.new({ count: 2 });
  await sleep(1500);
  const [a, b, c] = allPanes().filter((p) => p.id && p.alive);
  const ago = (min) => Date.now() - min * 60000;
  const rec = (p, state, min, msg) => { p.records.set('', { state, at: ago(min), msg }); renderStatus(p); };
  const entry = (o) => ({ state: 'idle', source: 'agent', at: ago(4), flag: 'stopped-early', why: 'no report was sent', from: 1, taskAt: ago(9), ...o });
  const give = (p, o) => features.use('status').take({ entries: { [p.id]: entry(o) } });`;

test('"stopped early?" on the tile, in the Overview, the summary and the tab; never done; quiet in the tour', { timeout: 60000 }, async () => {
  const js = `(async () => { ${setUp}
    const chip = (p) => p.el.querySelector('.status-chip');
    const row = (p) => { const r = overviewRow(p); return [r.kind, r.chip, r.age]; };
    const sum = () => document.getElementById('st-sum').textContent;
    const out = {};
    a.ledger = null; // the real judge has filled it on load
    out.plain = [chip(a).textContent, row(a), overviewRow(a).age]; // no ledger: as before
    rec(b, 'done', 2); rec(c, 'working', 1); rec(a, 'done', 5);
    out.before = [chip(a).textContent, chip(b).title];
    await sleep(2200); // past the window's own gap between two notifications of one pane (main waits 20 s anyway)
    const doneAt = a.notifiedAt;
    give(a, {});
    out.chip = [chip(a).className, chip(a).textContent, chip(a).title, getComputedStyle(chip(a)).display];
    out.row = row(a);
    out.sum = sum();
    out.tab = a.tab.el.classList.contains('attention');
    out.told = !!a.toldStopped && a.notifiedAt > doneAt; out.toldAt = a.notifiedAt;
    out.api = [a.attn, isWaiting(a), waitingCounts().total];
    out.done = [ovKeep(overviewRow(a), 'done'), ovKeep(overviewRow(b), 'done'), stripCounts()[0].done];
    out.order = overviewGroups()[0].tabs[0].rows.map((r) => r.p.id);
    out.ids = [a.id, b.id, c.id];
    // every source, in words
    out.sources = ['agent', 'runcom', 'guess', 'none'].map((source) => { give(a, { source, at: source === 'none' ? 0 : ago(4) }); return [overviewRow(a).age, chip(a).title]; });
    give(a, {});
    // working, blocked and a bell each win over the flag; an error report does not (contract item 6)
    const say = () => { renderStatus(a); return [chip(a).textContent, ovKind(a).kind]; };
    a.records.set('', { state: 'working', at: ago(1) }); out.working = say();
    a.records.set('', { state: 'blocked', at: ago(1) }); out.blocked = say();
    a.records.set('', { state: 'done', at: ago(1) }); a.note = { text: 'look' }; out.bell = [...say(), overviewRow(a).age];
    a.note = null; a.records.clear(); out.none = say();
    a.records.set('', { state: 'done', at: ago(5) }); say();
    out.once = a.notifiedAt === out.toldAt;
    // the tour: nothing about it, and not "done" in its place; afterwards it is back by itself
    demo = { coach: true, ended: false, tab: cur }; demoQuiet(); await sleep(200);
    out.tour = [chip(a).textContent, ovKind(a).kind, sum()];
    demo.ended = true; demoQuiet(); demo = null; await sleep(200);
    out.after = chip(a).textContent;
    a.records.set('', { state: 'error', at: ago(1) }); out.error = say();
    a.records.set('', { state: 'done', at: ago(5) }); say();
    // long names stay beside their chip, with a ledger and without one, in the Overview and the list beside a zoomed pane
    a.name = 'status screen reviewer and tester'; b.name = 'another rather long pane name here';
    const beside = (root) => [a, b].map((p) => { const top = root.querySelector('.ov-row[data-id="' + p.id + '"] .ov-top');
      const [x, y] = ['.ov-chip', '.ov-who'].map((s) => top.querySelector(s).getBoundingClientRect()); return y.top < x.bottom && y.left >= x.right && y.width > 40; });
    setOverview(true); await sleep(600);
    out.beside = beside(document.getElementById('overview'));
    setOverview(false); goPane(c, { zoom: true }); await sleep(800);
    out.besideZoomed = beside(cur.side);
    setOverview(true); await sleep(900);
    out.nextUp = (document.querySelector('#overview .mv-empty') || {}).textContent || '';
    setOverview(false);
    commands['deck.open'](); await sleep(600);
    out.deck = document.body.textContent.includes('may have stopped early');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    // cleared by the next entry
    give(a, { flag: '', state: 'done' });
    out.cleared = [chip(a).textContent, row(a)];
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', js, env, delay: 25000 });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.equal(v.plain[0], '');
  assert.doesNotMatch(v.plain[2], /said|saw|guess|tell/);
  assert.deepEqual(v.before, ['✓ done', '']);
  assert.deepEqual(v.chip.slice(0, 2), ['status-chip stopped', '? stopped early? · no report was sent']);
  assert.equal(v.chip[2], 'no report was sent\n4m · agent said');
  assert.notEqual(v.chip[3], 'none');
  assert.deepEqual(v.row, ['stopped', '? stopped early?', '4m · agent said']);
  assert.match(v.sum, /\? 1 stopped early\?/);
  assert.match(v.sum, /✓ 1 done/);
  assert.match(v.nextUp, new RegExp(`No question is waiting\\. #${v.ids[0]} may have stopped early`));
  assert.ok(v.deck, 'the Decision Deck names it too');
  assert.ok(v.tab && v.told, JSON.stringify(v));
  assert.deepEqual(v.api, ['stopped', false, 0]);
  assert.deepEqual(v.done, [false, true, 1]);
  assert.deepEqual(v.order, v.ids.slice(0, 1).concat(v.ids[2], v.ids[1]), 'stopped, working, done');
  assert.deepEqual(v.sources.map((s) => s[0]), ['4m · agent said', '4m · Runcom saw', '4m · a guess', '5m · cannot tell']);
  assert.match(v.sources[1][1], /\n4m · Runcom saw$/);
  assert.match(v.sources[3][1], /\ncannot tell$/);
  assert.deepEqual(v.working, ['… working', 'working']);
  assert.deepEqual(v.blocked, ['● needs you', 'needs']);
  assert.deepEqual(v.bell.slice(0, 2), ['● wants you · look', 'needs']);
  assert.match(v.bell[2], /Runcom saw$/);
  assert.deepEqual(v.none, ['? stopped early? · no report was sent', 'stopped']);
  assert.ok(v.once, 'one notification for one task');
  assert.deepEqual([v.tour[0], v.tour[1]], ['', 'prompt']);
  assert.doesNotMatch(v.tour[2], /stopped/);
  assert.equal(v.after, '? stopped early? · no report was sent');
  assert.deepEqual(v.error, ['? stopped early? · no report was sent', 'stopped']);
  assert.deepEqual([v.beside, v.besideZoomed], [[true, true], [true, true]]);
  assert.equal(v.cleared[0], '✓ done');
  assert.equal(v.cleared[1][0], 'done');
  assert.match(v.cleared[1][2], / ago · agent said$/);
});

test('amber in every appearance, on the chip, the Overview, the summary and the palette', { timeout: 120000 }, async () => {
  for (const ap of ['void', 'phosphor', 'hud', 'aurora', 'blueprint', 'classic']) {
    const js = `(async () => { ${setUp}
      give(a, {});
      setOverview(true);
      await sleep(600);
      const probe = document.createElement('span'); probe.style.color = 'var(--amber)'; document.body.append(probe);
      const look = (e) => { const s = getComputedStyle(e); return [s.display !== 'none', s.color === getComputedStyle(probe).color]; };
      const tab = getComputedStyle(a.tab.el.querySelector('.tab-name'), '::after');
      const out = { tabMark: [tab.content.includes('?'), tab.color === getComputedStyle(probe).color], chip: look(a.el.querySelector('.status-chip')), row: look(document.querySelector('#overview .ov-chip.k-stopped')), sum: look(document.querySelector('#st-sum .s-stop')) };
      openPalette();
      const input = document.querySelector('#palette input'); input.value = '#' + a.id; input.dispatchEvent(new Event('input'));
      await sleep(300);
      out.palette = look(document.querySelector('#palette .row .pc.stopped'));
      return JSON.stringify(out); })()`;
    const r = await runApp({ profile: 'existing', appearance: ap, js, env, delay: 25000 });
    assert.ok(r.ok, `${ap}: ${r.error}${r.log}`);
    assert.deepEqual(r.value, { tabMark: [true, true], chip: [true, true], row: [true, true], sum: [true, true], palette: [true, true] }, ap);
  }
});

test('screenshots', { skip: !process.env.STATUS_SHOTS, timeout: 120000 }, async () => {
  const dir = process.env.STATUS_SHOTS;
  fs.mkdirSync(dir, { recursive: true });
  // the five designs are dark; "light" is Classic with its light terminal theme
  const looks = [['dark-void', 'void'], ['dark-phosphor', 'phosphor'], ['dark-hud', 'hud'], ['dark-aurora', 'aurora'], ['dark-blueprint', 'blueprint'], ['light-classic', 'classic']];
  for (const [name, ap] of looks) {
    const js = `(async () => { ${setUp}
      ${ap === 'classic' ? "applyTheme('Basic (Light)');" : ''}
      window.term.write(c.id, 'sleep 30\\r');
      await sleep(1500);
      rec(b, 'done', 2); rec(c, 'working', 1, 'running the tests'); rec(a, 'done', 5); give(a, {});
      setOverview(true);
      await sleep(800);
      return 1; })()`;
    const shot = path.join(dir, `${name}.png`);
    const r = await runApp({ profile: 'existing', appearance: ap, js, env, shot, delay: 9000 });
    assert.ok(r.ok, `${name}: ${r.error}${r.log}`);
    assert.ok(fs.existsSync(shot), name);
  }
});
