#!/usr/bin/env node
// runcom new --tab: a tab holds at most 16 tiles and says so; --tab <name> adds to the tab of that name. Runs the real CLI
// in a pane of a hidden development copy (scripts/ux-harness.js) and reads what it printed and its exit code.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runApp } = require('./ux-harness');

const SLEEP = 'const sleep = (ms) => new Promise((r) => setTimeout(r, ms));';

test('runcom new --tab: the 16-tile limit is reported, a named tab is reused, move --new-tab will not duplicate a name', { timeout: 120000 }, async () => {
  const js = `(async () => { ${SLEEP}
    const out = {};
    await sleep(1500);
    const me = cur.focused;
    await sleep(1500);
    const screen = (p) => { const b = p.term.buffer.active; let t = ''; for (let i = 0; i < b.length; i++) t += b.getLine(i).translateToString(true) + '\\n'; return t; };
    // Runs the CLI in the pane and gives what it printed after the marker, and its exit code.
    let k = 0;
    const cli = async (args) => {
      const m = 'M' + (++k) + 'X';
      window.term.write(me.id, '\\x15echo ' + m + 'S; node "$GRIDTERM_CLI" ' + args + ' 2>&1; echo ' + m + 'E$?\\r');
      for (let i = 0; i < 80; i++) { await sleep(250); const t = screen(me); if (new RegExp(m + 'E\\\\d+').test(t)) { const a = t.lastIndexOf(m + 'S'); const e = t.search(new RegExp(m + 'E\\\\d+')); return { text: t.slice(a + m.length + 1, e).split('\\n').map((l) => l.trim()).filter(Boolean).join('\\n'), code: Number(new RegExp(m + 'E(\\\\d+)').exec(t)[1]) }; } }
      return { text: 'timeout', code: -1 };
    };
    const tabsNamed = (n) => tabs.filter((t) => t.name === n);
    out.first = await cli('new --tab simtest --count 20');
    out.simtestAfter20 = tabsNamed('simtest').map((t) => t.panes.length);
    out.second = await cli('new --tab simtest --count 4');
    out.simtestAfterSecond = tabsNamed('simtest').map((t) => t.panes.length);
    out.small = await cli('new --tab other --count 3');
    out.smallAgain = await cli('new --tab other --count 2');
    out.otherAfter = tabsNamed('other').map((t) => t.panes.length);
    const tabsBefore = tabs.length;
    out.bare = await cli('new --tab --count 1');
    out.bare2 = await cli('new --tab --count 1');
    out.bareTabs = tabs.length - tabsBefore;   // counted, not named: an unnamed tab later takes its project's name
    // move --new-tab with a name that is in use
    out.mv = await cli('move ' + (tabsNamed('other')[0].panes[0].id) + ' --new-tab other');
    out.otherAfterMove = tabsNamed('other').map((t) => t.panes.length);
    return JSON.stringify(out);
  })()`;
  const r = await runApp({ profile: 'existing', js, timeout: 110000, delay: 100000 });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.deepEqual(v.simtestAfter20, [16], '20 asked: 16 are opened in one tab');
  assert.equal(v.first.code, 6, 'exit 6 when fewer than asked were opened: ' + JSON.stringify(v.first));
  assert.match(v.first.text, /opened 16 of 20: at most 16 tiles per call; 4 not opened\. Run it again for the rest/);
  assert.deepEqual(v.simtestAfterSecond, [20], 'the second call added to the tab named simtest, no second tab: a tab has no limit');
  assert.equal(v.second.code, 0);
  assert.match(v.second.text, /the tab "simtest" already existed: 4 tiles added to it \(it has 20 now\)/);
  assert.deepEqual(v.otherAfter, [5], '--tab other twice: one tab, 3 + 2 tiles: ' + JSON.stringify(v.smallAgain));
  assert.equal(v.small.code, 0);
  assert.equal(v.smallAgain.code, 0);
  assert.match(v.smallAgain.text, /the tab "other" already existed: 2 tiles added to it \(it has 5 now\)/);
  assert.equal(v.bareTabs, 2, '--tab without a name always makes a new tab');
  assert.notEqual(v.mv.code, 0, 'move --new-tab with a name in use is refused');
  assert.match(v.mv.text, /already has a tab named "other"/);
  assert.deepEqual(v.otherAfterMove, [5]);
});
