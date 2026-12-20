#!/usr/bin/env node
// "Show me around": every key the tour asks for must work while the tour is showing. Runs a hidden development copy
// (scripts/ux-harness.js), starts the tour with the scripted stand-in, and at each step does what the coach card says.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runApp } = require('./ux-harness');

const SLEEP = 'const sleep = (ms) => new Promise((r) => setTimeout(r, ms));';

test('the tour: Enter, ⌘J, ⌘↵ and ⌘P each do what the coach card says, with the tour showing', { timeout: 150000 }, async () => {
  const js = `(async () => { ${SLEEP}
    const out = {};
    const waitFor = async (f, ms = 40000) => { for (let t = 0; t < ms; t += 250) { if (f()) return true; await sleep(250); } return false; };
    const coachText = () => { const c = document.querySelector('.fr-coach'); return c ? c.querySelector('.fr-cb').textContent : ''; };
    await sleep(1500);
    commands.demo(); await sleep(800);
    document.querySelector('.fr-demo [data-agent="stand-in"]').click();
    document.querySelector('.fr-demo [data-act="start"]').click();
    // Step 0: the request is typed for you and the coach says to press Enter; Enter goes to the driver pane.
    out.typed = await waitFor(() => demo && demo.typed);
    out.step0 = coachText();
    out.step0Focus = document.activeElement === demo.driver.term.textarea;
    demo.driver.term.input('\\r', true);                  // as typed on the keyboard
    out.entered = await waitFor(() => demo.enterAt);
    // Step 3: the coach says "Press ⌘J". A shortcut typed with the coach in focus must not be swallowed by it, and ⌘J must go there.
    out.asked = await waitFor(() => demo.seen.has(3));
    await sleep(600);
    out.step3 = coachText();
    out.waiting = waitingPanes().map((p) => p.id);
    const btn = document.querySelector('.fr-coach [data-act="skip"]');
    btn.focus();                                              // the keyboard is on the coach card
    let reached = false;
    const spy = () => { reached = true; };
    document.addEventListener('keydown', spy);
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true, cancelable: true }));
    document.removeEventListener('keydown', spy);
    out.shortcutReachesPage = reached;
    const text = document.querySelector('.fr-coach .fr-cb');
    const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    text.dispatchEvent(md);
    out.clickOnCoachKeepsFocus = md.defaultPrevented;           // a click on the card does not take the keyboard from the shell
    commands['next-attention']();                              // what ⌘J does (the menu item sends this)
    await sleep(500);
    const asker = demo.anchorPane[3];
    out.jumpedTo = cur.focused.id; out.asker = asker.id;
    out.focusInTerminal = document.activeElement === asker.term.textarea;
    out.coachStillThere = !!document.querySelector('.fr-coach') && !document.querySelector('.fr-coach').hidden;
    commands['next-attention'](); await sleep(150);          // ⌘J again, already in the only waiting pane: it must show something
    out.pulse = asker.el.classList.contains('pulse');
    out.ackNotice = (document.getElementById('notice') || {}).textContent || '';
    await sleep(900);
    out.step3Here = coachText();                              // now in the asking pane: no "press ⌘J"
    // Answer it (the worker asks y/n), the driver finishes: step 4 "Press ⌘↵".
    window.term.write(asker.id, 'y\\r');
    out.done = await waitFor(() => demo.seen.has(4), 60000);
    await sleep(600);
    out.step4 = coachText();
    out.step4Focus = cur.focused === demo.driver && document.activeElement === demo.driver.term.textarea;   // the card says "on the driver"
    const z0 = !!cur.zoomed;
    commands.zoom(); await sleep(400);
    out.zoomWorks = !z0 && !!cur.zoomed && document.querySelector('.fr-coach') && !document.querySelector('.fr-coach').hidden;
    commands.zoom(); await sleep(300);
    // The end card says "Open my own project ⌘P": the key must do it.
    document.querySelector('.fr-coach [data-act="go"]').click();
    await sleep(500);
    out.endCard = !!document.getElementById('fr-end');
    commands.project(); await sleep(800);
    out.endCardClosed = !document.getElementById('fr-end');
    out.projectAsked = !!document.getElementById('fr-code') || !!document.querySelector('.palette, #palette, .picker');
    return JSON.stringify(out);
  })()`;
  const r = await runApp({ profile: 'fresh', js, timeout: 140000, delay: 135000, env: { GRIDTERM_AUTO_CONFIRM: 'yes' } });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.ok(v.typed && v.step0Focus, 'step 0: the request is typed and the keyboard is in the driver pane: ' + JSON.stringify(v));
  assert.ok(/Press ↵/.test(v.step0) && v.entered, 'step 0: Enter reaches the driver');
  assert.ok(v.asked && /⌘J/.test(v.step3) && v.waiting.length === 1, 'step 3 offers ⌘J while exactly one other pane waits: ' + JSON.stringify(v));
  assert.equal(v.shortcutReachesPage, true, 'a shortcut typed with the coach card focused is not swallowed by the card');
  assert.equal(v.clickOnCoachKeepsFocus, true, 'a click on the coach card does not take the keyboard');
  assert.equal(v.jumpedTo, v.asker, '⌘J goes to the pane that asks');
  assert.ok(v.focusInTerminal && v.coachStillThere, 'the keyboard is in that pane, the tour still showing');
  assert.ok(!/Press ⌘J/.test(v.step3Here) && /already in that pane/.test(v.step3Here), 'once there, the card no longer says "press ⌘J": ' + v.step3Here);
  assert.ok(v.pulse && /you are in it/.test(v.ackNotice), '⌘J on the only waiting tile, already focused, pulses it and says so: ' + v.ackNotice);
  assert.ok(v.done && /⌘↵/.test(v.step4), 'step 4 appears after the answer');
  assert.ok(v.step4Focus, 'step 4 says ⌘↵ on the driver: the keyboard is in the driver pane');
  assert.ok(v.zoomWorks, 'step 4: ⌘↵ zooms the driver with the tour showing');
  assert.ok(v.endCard, 'the end card opens');
  assert.ok(v.endCardClosed && v.projectAsked, 'the end card says ⌘P opens a project: it does: ' + JSON.stringify(v));
});
