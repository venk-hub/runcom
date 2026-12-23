#!/usr/bin/env node
// "Show me around": every key the tour asks for must work while the tour is showing. Runs a hidden development copy
// (scripts/ux-harness.js), starts the tour with the scripted stand-in, and at each step does what the coach card says.
'use strict';
require('./temp-clean');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runApp } = require('./ux-harness');

const SLEEP = 'const sleep = (ms) => new Promise((r) => setTimeout(r, ms));';

test('the tour: Enter, ⌘J, ⌘↵ and ⌘P each do what the coach card says, with the tour showing', { timeout: 150000 }, async () => {
  const js = `(async () => { ${SLEEP}
    const out = {};
    const waitFor = async (f, ms = 40000) => { for (let t = 0; t < ms; t += 250) { if (f()) return true; await sleep(250); } return false; };
    const coachText = () => { const c = document.querySelector('.fr-coach'); return c ? c.querySelector('.fr-cb').textContent : ''; };
    await sleep(1500);
    commands.demo(); await sleep(800);
    // What each tile said it was doing, each time it changed: the failure message shows it (a slow machine differs).
    const t0 = Date.now(); let last = ''; out.timeline = [];
    const rec = setInterval(() => {
      if (!demo || !demo.tab) return;
      const line = demo.tab.panes.map((p) => [p.id, (currentStatus(p) || {}).cls || '-', p.attn || '-', p.proto || '-'].join(':')).join(' ') + ' seen=' + [...demo.seen].join('');
      if (line !== last) { last = line; out.timeline.push(((Date.now() - t0) / 1000).toFixed(1) + 's ' + line); }
    }, 100);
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
    // The step begins before the helper has put its question up (seconds apart on a slow machine): wait for the question.
    await waitFor(() => waitingPanes().some((p) => p.id === demo.anchorPane[3]?.id) && coachText().includes('⌘J'), 30000);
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
    commands.zoom(); await sleep(900);
    out.zoomWorks = !z0 && !!cur.zoomed && document.querySelector('.fr-coach') && !document.querySelector('.fr-coach').hidden;
    out.zoomed = coachText();
    commands.zoom(); await sleep(900);
    out.back = coachText();                                   // zoomed and back again
    // The end card says "Open my own project ⌘P": the key must do it.
    document.querySelector('.fr-coach [data-act="go"]')?.click();   // no button: a step stalled; the assertions below say which
    await sleep(500);
    out.endCard = !!document.getElementById('fr-end');
    commands.project(); await sleep(800);
    out.endCardClosed = !document.getElementById('fr-end');
    out.projectAsked = !!document.getElementById('fr-code') || !!document.querySelector('.palette, #palette, .picker');
    clearInterval(rec);
    return JSON.stringify(out);
  })()`;
  const r = await runApp({ profile: 'fresh', js, timeout: 140000, delay: 135000, env: { GRIDTERM_AUTO_CONFIRM: 'yes' } });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.ok(v.typed && v.step0Focus, 'step 0: the request is typed and the keyboard is in the driver pane: ' + JSON.stringify(v));
  assert.ok(/Press Return to send/.test(v.step0) && /button that starts with “Let it”.*I understand.*Not now/.test(v.step0) && v.entered, 'step 0: Enter reaches the driver');
  assert.ok(v.asked && /⌘J/.test(v.step3) && v.waiting.length === 1, 'step 3 offers ⌘J while exactly one other pane waits: ' + JSON.stringify(v));
  assert.equal(v.shortcutReachesPage, true, 'a shortcut typed with the coach card focused is not swallowed by the card');
  assert.equal(v.clickOnCoachKeepsFocus, true, 'a click on the coach card does not take the keyboard');
  assert.equal(v.jumpedTo, v.asker, '⌘J goes to the pane that asks');
  assert.ok(v.focusInTerminal && v.coachStillThere, 'the keyboard is in that pane, the tour still showing');
  assert.ok(!/Press ⌘J/.test(v.step3Here) && /^Press y to say yes/.test(v.step3Here), 'once there, the card names the key that answers: ' + v.step3Here);
  assert.ok(v.pulse && /you are in it/.test(v.ackNotice), '⌘J on the only waiting tile, already focused, pulses it and says so: ' + v.ackNotice);
  assert.ok(v.done && /⌘ and Return/.test(v.step4), 'step 4 appears after the answer');
  assert.ok(v.step4Focus, 'step 4 says ⌘↵ on the driver: the keyboard is in the driver pane');
  assert.ok(v.zoomWorks, 'step 4: ⌘↵ zooms the driver with the tour showing');
  assert.match(v.zoomed, /This is zoom.*⌘ and Return again.*Finish/);
  assert.equal(v.back, 'You are back. Click “Finish”.');
  assert.ok(v.endCard, 'the end card opens');
  assert.ok(v.endCardClosed && v.projectAsked, 'the end card says ⌘P opens a project: it does: ' + JSON.stringify(v));
});

// A stand-in for Claude Code that shows its two real screens: the trust question with "No, exit" highlighted, and an approval.
const FAKE_CLAUDE = `say() { printf '\\033]7501;state=%s\\007' "$1"; }
trust() { printf '\\033[2J\\033[H Trust this folder?\\n\\n Files here can run code without asking.\\n\\n'
  if [ $sel = 0 ]; then printf ' ❯ No, exit\\n   Yes, I trust this folder\\n'; else printf '   No, exit\\n ❯ Yes, I trust this folder\\n'; fi
  printf '\\n enter to confirm · esc to cancel\\n'; }
line() { while IFS= read -rsn1 c; do [ -z "$c" ] && break; done; }
sleep 4   # a real one takes a moment before it draws anything
sel=0; trust; say blocked:kind=permission
while IFS= read -rsn1 k; do
  if [ -z "$k" ]; then break; fi
  if [ "$k" = $'\\033' ]; then IFS= read -rsn2 r; if [ "$r" = '[B' ]; then sel=1; else sel=0; fi; trust; fi
done
[ $sel = 0 ] && { say idle; exit 0; }
printf '\\033[2J\\033[H ready\\n'; say idle
line; say working; sleep 2
printf '\\033[2J\\033[H Do you want to proceed?\\n ❯ 1. Yes\\n   2. No\\n'; say blocked:kind=permission
IFS= read -rsn1 k; printf '\\033[2J\\033[H'; say working; sleep 1; say done; sleep 120
`;

// What on screen says "something is waiting", as the person sees it. The pane's own badge is the one that should be left.
const SIGNALS = `const shown = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const signals = () => {
    const found = ['#pj-attn', '#pj-elsewhere', '#pj-strip', '#st-sum .s-need', '#st-demo', '#overview', '.ft-pill', '.ft-slot', '.ft-tilebar', '.status-chip.needs_input']
      .flatMap((q) => [...document.querySelectorAll(q)].filter(shown).map(() => q));
    for (const n of document.querySelectorAll('#tabs .tab-name')) if (!['none', 'normal'].includes(getComputedStyle(n, '::after').content)) found.push('tab count');
    return found;
  };`;

test('the tour with Claude Code: every card names the key, the screen is quiet, nothing covers the question', { timeout: 160000 }, async () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gtux-home-')));
  fs.writeFileSync(path.join(home, 'fake.sh'), FAKE_CLAUDE);
  fs.writeFileSync(path.join(home, '.zshrc'), 'claude() { (exec -a claude /bin/bash "$HOME/fake.sh"); }\n');
  const js = `(async () => { ${SLEEP} ${SIGNALS}
    const out = {};
    const waitFor = async (f, ms = 20000) => { for (let t = 0; t < ms; t += 200) { if (f()) return true; await sleep(200); } return false; };
    const card = () => { const c = document.querySelector('.fr-coach:not([hidden])'); return c ? c.querySelector('.fr-cb').textContent : ''; };
    const overlaps = (el) => { const a = document.querySelector('.fr-coach').getBoundingClientRect(), b = el.getBoundingClientRect(); return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top; };
    // modules with something to say, everywhere they can say it
    features.register('deck', (api) => { api.addPill({ text: 'Decide (1)' }); api.slot('bottom').textContent = 'waiting'; api.slot('overview').textContent = 'waiting';
      api.onPaneState((p) => { if (p.state !== 'closed') api.tileBar(p.id).textContent = 'waiting'; }); });
    await sleep(1500);
    if (frCard) frCard.close(true);                             // the welcome card of a new profile
    setOverview(true);                                          // the Overview was open when the tour started
    demoConsent = async () => 'claude';                         // the pane's claude is the fake one in its .zshrc
    commands.demo();
    await sleep(3000);
    out.booting = [card(), !!document.querySelector('.fr-coach [data-act="go"]')];
    await waitFor(() => /↓/.test(card()));
    await sleep(600);
    out.trustNo = card();
    out.trustCovers = overlaps(demo.driver.el);
    out.trustStep = [demo.seen.has(3), demo.shown];
    out.signalsTrust = signals();
    demo.driver.term.input('\\r', true);                        // Return alone: "No, exit"
    await waitFor(() => /has closed/.test(card()));
    out.closed = card();
    document.querySelector('.fr-coach [data-act="go"]').click();  // Start it again
    await waitFor(() => /↓/.test(card()));
    demo.driver.term.input('\\x1b[B', true);
    await waitFor(() => !/↓/.test(card()));
    out.trustYes = card();
    demo.driver.term.input('\\r', true);
    await waitFor(() => document.querySelector('.fr-coach [data-act="go"]'));
    out.type = card();
    document.querySelector('.fr-coach [data-act="go"]').click();
    await sleep(600);
    out.send = card();
    out.request = demoRequest(demo);
    demo.driver.term.input('\\r', true);
    await waitFor(() => /Press 1/.test(card()));
    await sleep(600);
    out.approval = card();
    out.approvalCovers = overlaps(demo.anchorPane[3].el);
    out.signals = {};
    for (const id of APPEARANCE_IDS) { applyUiAppearance(id); await sleep(250); out.signals[id] = signals(); }
    switchTab(tabs[0]); await sleep(700);                        // looking elsewhere: the real signals are back
    out.away = signals();
    switchTab(demo.tab); await sleep(700);
    demo.driver.term.input('1', true);
    await waitFor(() => /⌘ and Return/.test(card()));
    out.done = card();
    demo.driver.term.input('\\r', true);                        // a stray Return clears the "done" badge
    await sleep(900);
    out.doneStays = card();
    document.querySelector('.fr-coach .fr-x').click();
    await sleep(700);
    out.after = { quiet: document.documentElement.classList.contains('tour-running'), overview: ovState.open, pill: [...document.querySelectorAll('.ft-pill')].some(shown) };
    out.cards = Object.entries(TOUR_TEXT).map(([k, f]) => [k, f(3, 4)]);
    return JSON.stringify(out);
  })()`;
  const r = await runApp({ profile: 'fresh', js, timeout: 130000, delay: 125000, env: { GRIDTERM_AUTO_CONFIRM: 'yes', HOME: home, ZDOTDIR: home, SHELL: '/bin/zsh' } });
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.match(v.trustNo, /^Press the Down arrow \(↓\), then Return\..*safe.*Runcom made this folder.*Return alone would choose “No”/, JSON.stringify(v));
  assert.match(v.trustYes, /^Press Return\..*safe/);
  assert.ok(/is starting/.test(v.booting[0]) && !v.booting[1], 'no "Type the request" while Claude is still starting: ' + v.booting);
  assert.match(v.closed, /^Claude Code has closed\. Click “Start it again”/);
  assert.match(v.doneStays, /Press ⌘ and Return/, 'the last card stays when the badge goes');
  assert.deepEqual(v.trustStep, [false, 0], 'the trust question is not step 3');
  assert.match(v.type, /^Click “Type the request”/);
  assert.match(v.send, /^Press Return to send the request\..*starts with “Let it”/);
  assert.match(v.request, /Use only panes #(\d+) and #(\d+); do not read any other pane\./);
  assert.match(v.approval, /^Press 1 \(yes, this once/);
  assert.match(v.done, /Press ⌘ and Return/);
  assert.equal(v.trustCovers, false, 'the card does not cover the trust question');
  assert.equal(v.approvalCovers, false, 'the card does not cover the pane that asks');
  assert.deepEqual(v.signalsTrust, ['.status-chip.needs_input']);
  for (const [id, found] of Object.entries(v.signals)) assert.deepEqual(found, ['.status-chip.needs_input'], `one waiting signal in ${id}, and no module entry`);
  assert.ok(v.away.includes('#pj-attn') && v.away.includes('.ft-pill'), 'on another tab nothing is hidden: ' + v.away);
  assert.deepEqual(v.after, { quiet: false, overview: true, pill: true }, 'all put back when the tour ends');
  assert.match(Object.fromEntries(v.cards).answered, /If Runcom asks your permission.*“Let it”/, 'a permission dialog can follow an answer');
  for (const [name, html] of v.cards) assert.ok(/<kbd>|press nothing|[Cc]lick /i.test(html), `the "${name}" card names a key or a button, or says to press nothing: ${html}`);
});

test('permission refused: the card keeps "Try again" past a minute, and it types the request again', { timeout: 200000 }, async () => {
  const js = `(async () => { ${SLEEP}
    const out = {};
    const waitFor = async (f, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (f()) return true; await sleep(250); } return false; };
    const card = () => { const c = document.querySelector('.fr-coach:not([hidden]) .fr-cb'); return c ? c.textContent : ''; };
    await sleep(1500);
    if (frCard) frCard.close(true);
    commands.demo(); await sleep(800);
    document.querySelector('.fr-demo [data-act="start"]').click();
    await waitFor(() => demo && demo.typed);
    await sleep(500);
    demo.driver.term.input('\\r', true);
    await waitFor(() => /permission was not given/.test(card()));
    out.refused = card();
    await sleep(65000);
    out.later = card();
    document.querySelector('.fr-coach [data-act="go"]').click();
    await waitFor(() => /to send the request/.test(card()));
    out.again = card();
    // the tour mark is used by one restore and then forgotten
    localStorage.setItem('tour.dir', '/nowhere');
    await restoreSession();
    out.mark = localStorage.getItem('tour.dir');
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'fresh', js, timeout: 150000, delay: 140000, env: { GRIDTERM_AUTO_CONFIRM: 'no' } });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.match(v.refused, /^Nothing was done, because permission was not given/);
  assert.match(v.later, /^Nothing was done/, 'still there after a minute: ' + v.later);
  assert.match(v.again, /^Press Return to send the request/);
  assert.equal(v.mark, null);
});
