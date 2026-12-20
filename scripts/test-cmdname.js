#!/usr/bin/env node
// What a person is shown for a pane that runs the CLI: "runcom inbox …", as typed, never "gridterm.js …" / "gridterm …".
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runApp } = require('./ux-harness');

const SLEEP = 'const sleep = (ms) => new Promise((r) => setTimeout(r, ms));';

test('a pane running the CLI is shown as runcom, in the pane info and in runcom list', { timeout: 90000 }, async () => {
  const js = `(async () => { ${SLEEP}
    await sleep(1500);
    const me = cur.focused;
    const other = await addPane(cur);
    await sleep(2500);
    window.term.write(other.id, 'ELECTRON_RUN_AS_NODE=1 "$GRIDTERM_EXE" "$GRIDTERM_CLI" inbox --wait --timeout 25\\r');
    await sleep(2500);
    await refreshInfo();
    const out = { info: other.info && other.info.cmd, title: other.el.querySelector('.pane-title').textContent };
    const screen = () => { const b = me.term.buffer.active; let t = ''; for (let i = 0; i < b.length; i++) t += b.getLine(i).translateToString(true) + '\\n'; return t; };
    window.term.write(me.id, '\\x15node "$GRIDTERM_CLI" list; echo LIST$((1+1))END\\r');
    for (let i = 0; i < 40 && !/^LIST2END/m.test(screen()); i++) await sleep(250);
    out.list = screen();
    return JSON.stringify(out);
  })()`;
  const r = await runApp({ profile: 'existing', js, timeout: 80000, delay: 75000 });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.match(v.info, /^runcom inbox --wait/, 'pane info: ' + v.info);
  assert.ok(!/gridterm/i.test(v.info), 'no old name in what the person is shown: ' + v.info);
  assert.ok(/runcom inbox/.test(v.list) && !/gridterm\.js|gridterm inbox/.test(v.list), 'runcom list shows the command as typed:\n' + v.list);
});
