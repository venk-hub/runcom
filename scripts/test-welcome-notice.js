#!/usr/bin/env node
// The welcome card and the one-time legal notice must coexist: a fresh profile sees the welcome card first and no notice;
// the notice appears only before the first time an agent drives a pane (and then asks once). Hidden window, real DOM.
// node --test scripts/test-welcome-notice.js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runApp } = require('./ux-harness');

test('fresh profile: the welcome card first, no notice; the notice appears only when an agent first drives a pane, then asks once', { timeout: 90000 }, async () => {
  const js = `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const card = () => !!document.querySelector('.fr-overlay:not(#notice-overlay)');
    const notice = () => !!document.getElementById('notice-overlay');
    const out = { startCard: card(), startNotice: notice() };
    await sleep(1200);
    out.laterCard = card(); out.laterNotice = notice();
    // "Just give me a terminal": the card closes; still no notice
    const skip = [...document.querySelectorAll('.fr-overlay button, .fr-overlay a')].find((b) => /Just give me a terminal/i.test(b.textContent));
    if (skip) skip.click();
    await sleep(500);
    out.afterSkipCard = card(); out.afterSkipNotice = notice();
    // a command that only reads state (list) drives nothing: no notice
    const pane = allPanes().find((p) => p.id && p.alive);
    const f1 = '/tmp/gtwn-' + Date.now();
    window.term.write(pane.id, 'node "$GRIDTERM_CLI" list > ' + f1 + '.a 2>&1; echo done >> ' + f1 + '.a\\r');
    await sleep(2500);
    out.noticeAfterList = notice();
    // the first command that drives a pane: the notice appears (and the command waits for the answer)
    window.term.write(pane.id, 'node "$GRIDTERM_CLI" new --name w > ' + f1 + '.b 2>&1; echo done >> ' + f1 + '.b\\r');
    for (let i = 0; i < 30 && !notice(); i++) await sleep(200);
    out.noticeOnDrive = notice();
    out.noticeText = (document.getElementById('notice-text') || {}).textContent || '';
    out.noticeButtons = [...document.querySelectorAll('#notice-overlay button')].map((b) => b.textContent);
    out.panesBefore = allPanes().length;
    if (notice()) document.getElementById('notice-ok').click();
    await sleep(3500);
    out.noticeAfterOk = notice(); out.panesAfter = allPanes().length;
    // the next driving command goes straight through
    window.term.write(pane.id, 'node "$GRIDTERM_CLI" new --name w2 > ' + f1 + '.c 2>&1; echo done >> ' + f1 + '.c\\r');
    await sleep(3000);
    out.noticeSecond = notice(); out.panesEnd = allPanes().length;
    return JSON.stringify(out);
  })()`;
  const r = await runApp({ profile: 'fresh', notice: false, js, delay: 40000, timeout: 80000 });
  assert.ok(r.ok, r.error + r.log);
  const o = r.value;
  assert.equal(o.startCard, true, 'the welcome card is the first thing a fresh profile sees');
  assert.equal(o.startNotice, false, 'no notice at start');
  assert.equal(o.laterNotice, false);
  assert.equal(o.afterSkipNotice, false, 'closing the card shows no notice');
  assert.equal(o.noticeAfterList, false, 'list drives nothing: no notice');
  assert.equal(o.noticeOnDrive, true, 'the first driving command raises the notice');
  assert.match(o.noticeText, /AI agents type into your terminals/);
  assert.deepEqual(o.noticeButtons, ['I understand']);
  assert.equal(o.noticeAfterOk, false, '"I understand" closes it');
  assert.ok(o.panesAfter > o.panesBefore, 'and the waiting command then ran');
  assert.equal(o.noticeSecond, false, 'asked once');
  assert.ok(o.panesEnd > o.panesAfter, 'the next one goes straight through');
});
