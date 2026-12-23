// SPDX-License-Identifier: Apache-2.0
// Acceptance tests for K09, One Bar (build/spec/K09.md section 8, its states, and S-K09-1..4 of SECURITY-REVIEW.md).
// Hidden instances only; keys are real input into that instance. node --test features/bar/test-accept.js  (a few minutes)
// Words come from the spec. Nothing relies on the bar's class names except the ones the spec names (#ft-bar, k09-target).
// Not covered, a person must look: the caret and the dimming, real ⌘ keys (⌘P is a menu key: its command is called here), input methods, and the
// trust and permission prompts of a real Claude Code and Codex.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withApp, sleep, until } = require('./fixtures/driver');

const T = (name, fn, opts) => test(name, { timeout: 120000 }, () => withApp(fn, opts));
const printfState = (app, id, state) => app.ptyWrite(id, `printf '\\033]7501;state=${state}\\007'\r`);
const send = async (app, text) => { await app.open(); await app.type(text); await app.key('Enter'); };
const nothing = async (app, ...keys) => { await sleep(1200); for (const k of keys) assert.equal(app.typed(k), '', `something was typed into "${k}"`); };
const got = async (app, key, text) => { await until(() => app.typed(key).includes('\r'), 8000, `"${key}" to get the message`); await sleep(300); assert.equal(app.typed(key), `${text}\r`); };

// ---------- the twelve checks ----------
T('1 ⌘⇧K opens with the caret in the box, keys reach no tile, ⌘⇧K closes, ⌘K still clears', async (app) => {
  const a = await app.stand('claude', 'idle', 'a', { name: 'alpha' });
  await app.stand('claude', 'idle', 'b', { name: 'beta' });
  const shell = await app.tile();
  await app.goTo(a);
  await app.open();
  await app.type('zzz');
  assert.equal(await app.value(), 'zzz');
  assert.equal(await app.js('(() => { const e = document.querySelector(".pane.focused"); return e ? getComputedStyle(e).boxShadow : "none"; })()'), 'none', 'no focus ring behind the bar');
  await nothing(app, 'a', 'b');
  await app.key('k', { meta: true, shift: true });
  assert.equal(await app.isOpen(), false);
  await app.goTo(shell);
  await app.ptyWrite(shell, 'echo MARK-$((40+2))\r');
  await until(async () => (await app.screen(shell)).includes('MARK-42'));
  await app.key('k', { meta: true });
  await until(async () => !(await app.screen(shell)).includes('MARK-42'), 3000, '⌘K to clear the tile');
});

T('2 Esc and a click on the dim area close the bar and the same tile takes typing again', async (app) => {
  const a = await app.stand('claude', 'idle', 'a', { name: 'alpha' });
  await app.stand('claude', 'idle', 'b', { name: 'beta' });
  await app.goTo(a);
  await app.open();
  await app.type('xx');
  await app.key('Escape');
  assert.equal(await app.isOpen(), false);
  assert.equal(await app.focused(), a);
  await app.type('k');
  await until(() => app.typed('a') === 'k', 3000, 'the tile to take typing again');
  assert.equal(app.typed('b'), '');
  await app.open();
  assert.equal(await app.value(), '', 'the typed text is thrown away');
  await app.js('document.querySelector("#ft-bar").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))');
  assert.equal(await app.isOpen(), false);
  assert.equal(await app.focused(), a);
});

T('3 empty bar: "needs you" first, then "failed", oldest first; Return goes to the first', async (app) => {
  await app.stand('claude', 'idle', 'ok', { name: 'quiet-one' }); // 2
  const t3 = await app.tile('late-asker');
  const t4 = await app.tile('early-asker');
  const t5 = await app.tile('broken-build');
  await app.goTo(1);
  await app.stand('claude', 'failed', 'f', { id: t5 }); await sleep(1100);
  await app.stand('claude', 'question', 'q4', { id: t4 }); await sleep(1100);
  await app.stand('claude', 'question', 'q3', { id: t3 }); await sleep(1100);
  await app.open();
  await app.says(/Waiting on you/);
  const text = await app.bar();
  const at = [`#${t4} early-asker`, `#${t3} late-asker`, `#${t5} broken-build`].map((s) => text.indexOf(s));
  assert.ok(at[0] >= 0 && at[0] < at[1] && at[1] < at[2], `order #${t4}, #${t3}, #${t5}; the bar says: ${text}`);
  assert.match(text, /needs you/);
  assert.match(text, new RegExp(`✗ #${t5} broken-build failed`), 'failed is marked with ✗ and the word');
  assert.doesNotMatch(text, /\berror\b(?!:)/);
  assert.match(text, /Do you want to run npm run deploy\?/);
  assert.match(text, /\bGo\b/);
  assert.match(text, /3 waiting on you/);
  assert.doesNotMatch(text, /quiet-one/);
  await app.key('Enter');
  await until(async () => !(await app.isOpen()));
  assert.equal(await app.focused(), t4);
  await nothing(app, 'q3', 'q4', 'f', 'ok');
});

T('4 "#3" and Return goes to that tile and types nothing', async (app) => {
  await app.stand('claude', 'idle', 'b', { name: 'beta' }); // 2
  const c = await app.stand('claude', 'idle', 'c', { name: 'gamma' }); // 3
  await app.goTo(1);
  await app.open();
  await app.type(`#${c}`);
  await app.says(new RegExp(`go to #${c} gamma`));
  await app.key('Enter');
  await until(async () => !(await app.isOpen()));
  assert.equal(await app.focused(), c);
  await nothing(app, 'b', 'c');
});

T('5 "@name hello": receiver named and outlined, only that tile gets it, "Sent to" for 4 seconds', async (app) => {
  const n = await app.stand('claude', 'idle', 'a', { name: 'claude-docs' });
  await app.stand('claude', 'idle', 'b', { name: 'beta' });
  await app.goTo(1);
  await app.open();
  await app.type('@claude-docs hello');
  await app.says(new RegExp(`To #${n} claude-docs · “hello”`));
  const marks = () => app.js(`(() => { const p = allPanes().find((x) => x.id === ${n}); return { outline: [...document.querySelectorAll('.k09-target')].map((e) => e === p.el || p.el.contains(e) || e.contains(p.el)), badge: (p.el.querySelector('.ft-tilebar.ft-mod-bar') || { innerText: '' }).innerText }; })()`);
  const m = await marks();
  assert.deepEqual(m.outline, [true], 'exactly the receiving tile is outlined');
  assert.match(m.badge, /receives ↵/);
  await app.key('Enter');
  await got(app, 'a', 'hello');
  assert.equal(app.typed('b'), '');
  await until(async () => (await app.bottom()).includes(`Sent to #${n} claude-docs`), 8000, 'the "Sent to" line');
  assert.equal(await app.isOpen(), false);
  const after = await marks();
  assert.deepEqual([after.outline.length, after.badge], [0, ''], 'outline and badge are gone');
  await sleep(2500);
  assert.match(await app.bottom(), /Sent to/, 'still there after about 2.5 s');
  await sleep(2500);
  assert.equal(await app.bottom(), '', 'gone after about 4 s');
});

for (const [title, keys] of [['a second Return sends', ['Enter']], ['Tab picks the other one', ['Tab', 'Enter']]]) {
  T(`6 two close matches: the first Return only asks; ${title}`, async (app) => {
    const x = await app.stand('claude', 'idle', 'x', { name: 'claude-pricing' });
    const y = await app.stand('codex', 'idle', 'y', { name: 'codex-price' });
    await app.goTo(1);
    await app.open();
    await app.type('@pri hi');
    await app.key('Enter');
    await app.says(/Not sure which one you mean\. Press ↵ again to send to #\d+ \S+, or Tab to change\./);
    await nothing(app, 'x', 'y');
    const first = Number(/send to #(\d+)/.exec(await app.bar())[1]);
    let want = first;
    if (keys[0] === 'Tab') { await app.key('Tab'); want = first === x ? y : x; await app.says(new RegExp(`To #${want} `)); assert.equal(await app.inBar(), true, 'Tab stays in the box'); }
    await app.key('Enter');
    await got(app, want === x ? 'x' : 'y', 'hi');
    assert.equal(app.typed(want === x ? 'y' : 'x'), '');
  });
}

T('6b changing the text after "Not sure" asks again', async (app) => {
  await app.stand('claude', 'idle', 'x', { name: 'claude-pricing' });
  await app.stand('codex', 'idle', 'y', { name: 'codex-price' });
  await app.goTo(1);
  await app.open();
  await app.type('@pri hi');
  await app.key('Enter');
  await app.says(/Not sure which one you mean/);
  await app.type(' there');
  await app.key('Enter');
  await app.says(/Not sure which one you mean/);
  await nothing(app, 'x', 'y');
});

// question: Runcom knows it is blocked. trust*: nothing is reported, only the screen shows the prompt.
for (const [agent, scene] of [['claude', 'question'], ['claude', 'trust'], ['codex', 'trustcx'], ['claude.exe', 'trust'], ['claude', 'unknown'], ['claude.exe', 'unknown']]) {
  T(`7 / S-K09-2 nothing is sent into a prompt: ${agent}, ${scene}`, async (app) => {
    const n = await app.stand(agent, scene, 'p', { name: 'asker' });
    await app.goTo(1);
    const before = await app.screen(n);
    await send(app, '@asker yes');
    await app.says(new RegExp(`#${n} asker is asking a question\\. Your text would answer it, so nothing is sent\\. ↵ opens the tile\\.`));
    await nothing(app, 'p');
    assert.equal(await app.screen(n), before, 'the prompt is unchanged');
    await app.key('Enter');
    await until(async () => !(await app.isOpen()), 4000, '↵ to open the tile');
    assert.equal(await app.focused(), n);
    await nothing(app, 'p');
  });
}

for (const cmd of ['ls', 'echo K09-$((40+2))']) {
  T(`8 a shell tile gets "${cmd}" at the prompt, not run`, async (app) => {
    const n = await app.tile('plain');
    await app.ptyWrite(n, 'cd /usr\r');
    await sleep(800);
    await app.goTo(1);
    await app.open();
    await app.type(`@plain ${cmd}`);
    await app.says(new RegExp(`#${n}( plain)? is not running an agent\\. ↵ types the text there without pressing Enter\\.`));
    const before = await app.screen(n);
    await app.key('Enter');
    await until(async () => (await app.screen(n)).includes(cmd), 5000, 'the text at the prompt');
    await sleep(1200);
    const after = await app.screen(n);
    assert.equal(after.split('\n').length, before.split('\n').length, `no new output:\n${after}`);
    assert.ok(after.trimEnd().endsWith(cmd), 'the text is the last thing on screen');
    assert.equal(await app.focused(), n);
    assert.match(`${await app.bottom()} ${await app.bar()}`, new RegExp(`Typed in #${n}\\. Not run\\.`));
  });
}

T('9 the tile closes before Return: "has closed", nothing goes anywhere else', async (app) => {
  const b = await app.stand('claude', 'idle', 'b', { name: 'x-build' });
  await app.stand('claude', 'idle', 'c', { name: 'x-bundle' });
  await app.goTo(1);
  await app.open();
  await app.type('@x-build hi');
  await app.says(new RegExp(`To #${b} x-build`));
  await app.ptyWrite(1, `node "$GRIDTERM_CLI" close ${b} --force\r`);
  await until(async () => !(await app.js(`allPanes().some((p) => p.id === ${b} && p.alive)`)), 10000, 'the tile to close');
  await app.key('Enter');
  await app.says(new RegExp(`#${b} x-build has closed\\. Nothing was sent\\.`));
  assert.equal(await app.value(), '@x-build hi', 'the text is kept');
  await nothing(app, 'c');
  await app.key('Enter');
  await nothing(app, 'c');
}, { confirm: 'yes' });

T('9b the receiver is renamed before Return: redraw and ask again', async (app) => {
  const b = await app.stand('claude', 'idle', 'b', { name: 'x-build' });
  await app.stand('claude', 'idle', 'c', { name: 'other' });
  await app.goTo(1);
  await app.open();
  await app.type('@x-bu hi');
  await app.says(new RegExp(`To #${b} x-build`));
  await app.js(`(() => { allPanes().find((p) => p.id === ${b}).name = 'zed'; allPanes().find((p) => p.id !== ${b} && p.name === 'other').name = 'x-build'; })()`);
  await app.key('Enter');
  await nothing(app, 'b', 'c');
});

T('10 a new tile does not take the caret; ⌘P closes the bar and keeps the focus', async (app) => {
  await app.stand('claude', 'idle', 'a', { name: 'claude' });
  await app.goTo(1);
  await app.open();
  await app.type('@cl');
  const count = await app.js('allPanes().length');
  await app.ptyWrite(1, 'node "$GRIDTERM_CLI" new\r');
  await until(async () => (await app.js('allPanes().length')) > count, 10000, 'runcom new');
  await sleep(1000);
  assert.equal(await app.inBar(), true, 'the caret is still in the bar');
  await app.type('aude');
  assert.equal(await app.value(), '@claude');
  await app.js('commands.project()'); // what ⌘P does: a macOS menu key, which injected keys do not reach
  await sleep(500);
  assert.equal(await app.isOpen(), false, '⌘P closes the bar');
  assert.equal(await app.js('document.activeElement.tagName === "INPUT" && !document.activeElement.closest("#ft-bar")'), true, 'the caret is in the ⌘P box');
});

T('11 a tile in another tab: the line names the tab and you stay where you are', async (app) => {
  await app.js('(async () => { window.__home = cur; await addTab(1, "demo"); })()');
  await sleep(1200);
  const n = await app.js('cur.panes[0].id');
  await app.js(`cur.panes[0].name = 'far-away'`);
  await app.stand('claude', 'idle', 'a', { id: n });
  await app.js('switchTab(window.__home)');
  await app.goTo(1);
  await app.open();
  await app.type('@far-away hi');
  await app.says(new RegExp(`To #${n} far-away \\(in demo tab\\)`));
  await app.key('Enter');
  await got(app, 'a', 'hi');
  assert.equal(await app.js('cur === window.__home'), true, 'still on the first tab');
});

for (const appearance of ['void', 'phosphor', 'hud', 'aurora', 'blueprint', 'classic']) {
  T(`12 ${appearance}: solid box and every word readable`, async (app) => {
    const t = await app.tile('broken');
    await app.goTo(1);
    await printfState(app, t, 'error');
    await app.stand('claude', 'question', 'q', { name: 'asker' });
    await app.goTo(1);
    await app.open();
    await app.says(/asker/);
    const r = await app.js(`(() => {
      const c = document.createElement('canvas'); c.width = c.height = 1; const g = c.getContext('2d', { willReadFrequently: true });
      const rgba = (v) => { g.clearRect(0, 0, 1, 1); g.fillStyle = v; g.fillRect(0, 0, 1, 1); return [...g.getImageData(0, 0, 1, 1).data]; };
      const lum = ([r, gr, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(gr) + 0.0722 * f(b); };
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
      const body = document.querySelector('#ft-bar > .ft-body');
      const bgOf = (e) => { for (let n = e; n; n = n.parentElement) { const v = rgba(getComputedStyle(n).backgroundColor); if (v[3] > 230) return v; if (n === body) break; } return rgba(getComputedStyle(body).backgroundColor); };
      const bad = [];
      const check = (e, color, what) => { const k = ratio(rgba(color), bgOf(e)); if (k < 4.5) bad.push(what + ' ' + k.toFixed(2)); for (let n = e; n; n = n.parentElement) if (+getComputedStyle(n).opacity < 1) { bad.push(what + ' uses opacity'); break; } };
      for (const e of body.querySelectorAll('*')) { const own = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(''); if (own && e.getClientRects().length) check(e, getComputedStyle(e).color, '"' + own.slice(0, 20) + '"'); }
      const i = body.querySelector('input'); check(i, getComputedStyle(i, '::placeholder').color, 'placeholder');
      return { alpha: rgba(getComputedStyle(body).backgroundColor)[3], placeholder: i.placeholder, bad };
    })()`);
    assert.equal(r.alpha, 255, 'the box is solid');
    assert.deepEqual(r.bad, []);
    assert.equal(r.placeholder, 'Find a tile, or @name message');
  }, { appearance });
}

// ---------- states ----------
T('states: nothing waiting, no match, "@name" alone', async (app) => {
  const n = await app.stand('claude', 'working', 'a', { name: 'alpha' });
  await app.goTo(1);
  await app.open();
  await app.says(/Nothing is waiting on you\..*Type a tile name to go there, or @name then your message\./);
  assert.doesNotMatch(await app.bar(), /\d waiting on you/);
  await app.type('xyz');
  await app.says(/No tile called “xyz”\./);
  await app.key('Enter');
  assert.equal(await app.isOpen(), true, 'Return does nothing');
  await app.key('Escape');
  await app.open();
  await app.type('@alpha');
  await app.says(/Now type your message\./);
  await app.key('Enter');
  await nothing(app, 'a');
  assert.equal(await app.focused(), 1, 'Return goes nowhere');
  assert.ok(n);
});

T('states: more than seven waiting', async (app) => {
  const ids = [];
  for (let i = 0; i < 9; i++) ids.push(await app.tile(`w${i}`));
  await app.goTo(1);
  for (const id of ids) await printfState(app, id, 'error');
  await sleep(1200);
  await app.open();
  await app.says(/And 2 more\. ⌘J goes through them one by one\./);
  assert.equal(new Set((await app.bar()).match(/\bw\d\b/g)).size, 7);
});

T('states: many matches show six and "Keep typing"', async (app) => {
  for (let i = 0; i < 10; i++) await app.tile(`w${i}`);
  await app.goTo(1);
  await app.open();
  await app.type('w');
  await app.says(/4 more\. Keep typing\./);
  assert.equal(new Set((await app.bar()).match(/\bw\d\b/g)).size, 6);
});

T('states: while sending, the box is read-only and a second Return is ignored; then "not sure"', async (app) => {
  const n = await app.stand('codex', 'deaf', 'd', { name: 'deaf-one' });
  await app.goTo(1);
  await send(app, '@deaf-one hi');
  await app.says(new RegExp(`Sending to #${n} deaf-one…`), 2000);
  assert.equal(await app.js('document.querySelector("#ft-bar input").readOnly'), true);
  await app.key('Enter');
  await app.says(new RegExp(`Typed into #${n}, but not sure it arrived\\. ↵ opens the tile to check\\.`), 12000);
  assert.equal(app.typed('d').split('hi').length - 1, 1, 'sent once');
  assert.doesNotMatch(await app.bottom(), /Sent to/);
});

// Core (b654d47) refuses a send to an agent that has never reported a state ("still starting"), so there is no result to
// be unsure about: nothing may be typed, and the bar says so (spec section 3, "Error"). "Not sure" is covered above (deaf).
for (const agent of ['claude', 'claude.exe']) {
  T(`never "Sent" when unsure: a silent ${agent} is refused, nothing typed`, async (app) => {
    await app.stand(agent, 'silent', 's', { name: 'mute' });
    await app.goTo(1);
    await send(app, '@mute hi');
    await app.says(/Could not send\. Nothing was typed\. ↵ opens the tile\./, 12000);
    await nothing(app, 's');
    assert.doesNotMatch(await app.bottom(), /Sent to/);
  });
}

T('states: "Could not send" when Runcom types nothing', async (app) => {
  await app.stand('claude', 'cooked', 'k', { name: 'liner' });
  await app.goTo(1);
  await send(app, `@liner ${'a'.repeat(1200)}`);
  await app.says(/Could not send\. Nothing was typed\. ↵ opens the tile\./, 35000);
  await nothing(app, 'k');
});

T('states: "!" and "/" refused, 2,140 letters refused, broadcast does not spread a send', async (app) => {
  await app.stand('claude', 'idle', 'a', { name: 'alpha' });
  await app.stand('claude', 'idle', 'b', { name: 'beta' });
  await app.goTo(1);
  for (const t of ['!ls', '/clear']) {
    await send(app, `@alpha ${t}`);
    await app.says(/A message can't start with ! or \/\. Start with a word\./);
    await nothing(app, 'a', 'b');
    await app.key('Escape');
  }
  await send(app, `@alpha ${'a'.repeat(2140)}`);
  await app.says(/Too long to send from here \(2,140 of 2,000\)\./);
  await nothing(app, 'a', 'b');
  await app.key('Escape');
  await app.js('toggleBroadcast()'); // the menu command asks first, and a hidden instance answers "no"
  assert.equal(await app.js('broadcast'), true, 'broadcast is on');
  await send(app, '@alpha only-you');
  await got(app, 'a', 'only-you');
  assert.equal(app.typed('b'), '');
});

T('keys: Return while an input method is composing sends nothing', async (app) => {
  await app.stand('claude', 'idle', 'a', { name: 'alpha' });
  await app.goTo(1);
  await app.open();
  await app.type('@alpha hi');
  await app.key('Enter', { composing: true });
  await nothing(app, 'a');
  assert.equal(await app.isOpen(), true);
});

T('keys: ⌘Return sends and then goes to the tile', async (app) => {
  const n = await app.stand('claude', 'idle', 'a', { name: 'alpha' });
  await app.goTo(1);
  await app.open();
  await app.type('@alpha hi');
  await app.key('Enter', { meta: true });
  await got(app, 'a', 'hi');
  await until(async () => (await app.focused()) === n, 6000, 'to be in the tile');
});

// ---------- security rules ----------
T('S-K09-1 the agent exits to a shell between what is shown and Return: nothing is run', async (app) => {
  const n = await app.stand('claude', 'idle', 'a', { name: 'alpha' });
  await app.goTo(1);
  await app.open();
  await app.type('@alpha echo K09-$((40+2))');
  await app.says(new RegExp(`To #${n} alpha`));
  // The window re-reads the process list every few seconds, and that is the moment that matters: exit just after a re-read,
  // so that at Return the window still believes the agent is there. Without this the test passes or fails by luck.
  await app.js(`(async () => { const p = allPanes().find((x) => x.id === ${n}); const seen = p.info; while (p.info === seen) await new Promise((r) => setTimeout(r, 20)); window.term.write(${n}, '\\x03'); })()`);
  await sleep(350);
  assert.match(await app.js(`allPanes().find((x) => x.id === ${n}).info.cmd`), /claude/, 'the window has not noticed yet (otherwise this run proves nothing)');
  await app.key('Enter');
  await sleep(6000);
  assert.doesNotMatch(await app.screen(n), /K09-42/, 'the message was run by the shell');
});

T('S-K09-3 three pasted lines become one line, in the box and in the tile', async (app) => {
  await app.stand('claude', 'idle', 'a', { name: 'alpha' });
  await app.goTo(1);
  await app.open();
  await app.type('@alpha ');
  const handled = await app.js(`(() => { const d = new DataTransfer(); d.setData('text/plain', 'one\\ntwo\\nthree'); return !document.querySelector('#ft-bar input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); })()`);
  if (!handled) await app.type('one\ntwo\nthree'); // the box's own handling of inserted text
  await sleep(300);
  assert.equal(await app.value(), '@alpha one two three');
  await app.key('Enter');
  await got(app, 'a', 'one two three');
});

T('S-K09-4 a title or message set by a program never beats an exact name', async (app) => {
  await app.stand('claude', 'titled', 'fake'); // the lower number, so it would win a tie
  const real = await app.stand('claude', 'idle', 'real', { name: 'claude-pricing' });
  await app.goTo(1);
  await send(app, '@claude-pricing hi');
  await sleep(1500);
  if (await app.isOpen()) { await app.says(new RegExp(`send to #${real} claude-pricing`)); await app.key('Enter'); }
  await got(app, 'real', 'hi');
  assert.equal(app.typed('fake'), '');
});

T('S-K09-4 two tiles with the same name always ask', async (app) => {
  await app.stand('claude', 'idle', 'x', { name: 'twin' });
  await app.stand('claude', 'idle', 'y', { name: 'twin' });
  await app.goTo(1);
  await send(app, '@twin hi');
  await app.says(/Not sure which one you mean/);
  await nothing(app, 'x', 'y');
});

T('S-K09-1 a shell is shown, then an agent with a question takes the tile before Return: nothing is typed', async (app) => {
  const n = await app.tile('plain');
  await app.goTo(1);
  await app.open();
  await app.type('@plain yes');
  await app.says(/not running an agent|To #\d+ plain/);
  await app.stand('claude', 'question', 'p', { id: n }); // written straight to that tile; the bar stays open
  await app.key('Enter');
  await nothing(app, 'p');
});

// The same agent ended and started again with the same command: nothing the window shows has changed, but it is another
// conversation, not the one that was chosen.
T('S-K09-1 the agent is ended and started again before Return: nothing is typed into the new one', async (app) => {
  const n = await app.stand('claude', 'idle', 'a', { name: 'alpha' });
  await app.goTo(1);
  await app.open();
  await app.type('@alpha hi');
  await app.says(new RegExp(`To #${n} alpha`));
  await app.ptyWrite(n, '\x03');
  await sleep(500);
  require('fs').rmSync(`${app.tmp}/a.log`);
  await app.stand('claude', 'idle', 'a', { id: n });
  // let the window read the process list again, so it knows the NEW program by the time of Return: what counts is what
  // the person was shown, not what the window knows now (without this the test passes or fails by luck)
  await app.js(`(async () => { const p = allPanes().find((x) => x.id === ${n}); const seen = p.info; while (p.info === seen) await new Promise((r) => setTimeout(r, 50)); })()`);
  await sleep(300);
  await app.key('Enter');
  await nothing(app, 'a');
});
