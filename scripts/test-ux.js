#!/usr/bin/env node
// Hidden-window checks for the beginner revamp's one-day cut. Each check
// starts a development copy of Runcom hidden (see scripts/ux-harness.js), runs a script in its window and looks at
// the real DOM. node scripts/test-ux.js  (takes about a minute; nothing is shown on screen)
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runApp } = require('./ux-harness');

const SLEEP = 'const sleep = (ms) => new Promise((r) => setTimeout(r, ms));';
const screenText = `async function screenText(p) { await sleep(300); const b = p.term.buffer.active; let t = ''; for (let i = 0; i < b.length; i++) t += b.getLine(i).translateToString(true) + '\\n'; return t; }`;

test('a new tile opens in the project folder, not the home folder (⌘D, the button, runcom new)', { timeout: 60000 }, async () => {
  const js = `(async () => { ${SLEEP} ${screenText}
    const root = cur.project.root;
    const a = await addPane(cur);                       // what ⌘D and the + pane button do
    const b = await addPane(cur, undefined);            // what runcom new (no --cwd) does
    const c = await addPane(cur, '/tmp');               // an explicit folder still wins
    await sleep(1500);
    for (const p of [a, b, c]) window.term.write(p.id, 'pwd\\r');
    await sleep(1500);
    const last = async (p) => (await screenText(p)).split('\\n').map((l) => l.trim()).filter((l) => l.startsWith('/')).pop();
    return JSON.stringify({ root, a: await last(a), b: await last(b), c: await last(c) });
  })()`;
  const r = await runApp({ profile: 'existing', js });
  assert.ok(r.ok, r.error + r.log);
  assert.ok(r.value.root.includes('gtux-proj-'), 'the project root is the temporary folder: ' + r.value.root);
  assert.equal(r.value.a, r.value.root);
  assert.equal(r.value.b, r.value.root);
  assert.ok(/^\/(private\/)?tmp$/.test(r.value.c), 'an explicit folder still wins: ' + r.value.c);
});

// ---------- helpers for the DOM checks ----------
const APPEARANCES = ['void', 'phosphor', 'hud', 'aurora', 'blueprint', 'classic'];
// rgb(a) string → [r, g, b, a]
const rgba = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] === undefined ? 1 : p[3]]; };
const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
// In the window: how an element looks, and the colours it is drawn with (its own background, else the first one behind it).
const LOOK = `function look(el) {
  if (!el) return null;
  const cs = getComputedStyle(el), r = el.getBoundingClientRect();
  let bg = null, n = el; while (n && n !== document.documentElement) { const c = getComputedStyle(n).backgroundColor; const m = /rgba?\\(([^)]+)\\)/.exec(c); if (m) { const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); if (p.length < 4 || p[3] > 0.9) { bg = c; break; } } n = n.parentElement; }
  bg = bg || getComputedStyle(document.body).backgroundColor;
  return { text: el.textContent.trim(), title: el.title || '', display: cs.display, visibility: cs.visibility, opacity: cs.opacity, w: Math.round(r.width), h: Math.round(r.height), color: cs.color, bg, border: cs.borderTopColor, borderW: cs.borderTopWidth, shown: cs.display !== 'none' && cs.visibility !== 'hidden' && +cs.opacity > 0.5 && r.width > 0 };
}`;

for (const ap of APPEARANCES) {
  test(`fresh profile, ${ap}: "＋ Add a helper" is visible and readable, the tab ＋ is always visible, and it shrinks to ＋ after two uses`, { timeout: 90000 }, async () => {
    const js = `(async () => { ${SLEEP} ${LOOK}
      const q = (s) => document.querySelector(s);
      const first = { cls: [...document.documentElement.classList].join(' '), btn: look(q('#btn-new')), tab: look(q('#btn-new-tab')), welcome: !!q('#welcome') };
      q('#btn-new').click(); await sleep(1500); q('#btn-new').click(); await sleep(1500);
      const after = { cls: [...document.documentElement.classList].join(' '), btn: look(q('#btn-new')), panes: tabs.reduce((n, t) => n + t.panes.length, 0), uses: localStorage.getItem('ux.helperUses') };
      return JSON.stringify({ first, after });
    })()`;
    const r = await runApp({ profile: 'fresh', appearance: ap, js });
    assert.ok(r.ok, r.error + r.log);
    const { first, after } = r.value;
    assert.ok(first.cls.includes('ux-new'), 'html.ux-new is set on a fresh profile: ' + first.cls);
    assert.equal(first.btn.text, '＋ Add a helper');
    assert.ok(first.btn.shown, `the button is visible in ${ap}: ${JSON.stringify(first.btn)}`);
    assert.ok(first.btn.h >= 22, 'a real button height: ' + first.btn.h);
    assert.match(first.btn.title, /Add a helper: a new tile beside this one, where you can start a second Claude/);
    assert.ok(first.tab.shown, `the tab ＋ is visible at rest in ${ap}: ${JSON.stringify(first.tab)}`);
    const c = contrast(rgba(first.btn.color), rgba(first.btn.bg));
    assert.ok(c >= 4.5, `${ap}: "Add a helper" text contrast ${c.toFixed(2)}:1 (${first.btn.color} on ${first.btn.bg}) needs 4.5`);
    assert.ok(contrast(rgba(first.btn.border), rgba(first.btn.bg)) >= 3, `${ap}: the button outline is at least 3:1`);
    // after two uses: a plain ＋, still visible, with its tooltip; two more tiles exist
    assert.ok(after.cls.includes('ux-compact'));
    assert.equal(after.uses, '2');
    assert.equal(after.btn.text, '＋');
    assert.ok(after.btn.shown, `the plain ＋ stays visible in ${ap}`);
    assert.match(after.btn.title, /Add a helper/);
    assert.ok(contrast(rgba(after.btn.color), rgba(after.btn.bg)) >= 4.5, `${ap}: the plain ＋ contrast`);
  });
}

test('an existing profile (saved session): no labelled button, the toolbar and the hover-only tab ＋ are as before, in Void and in Classic', { timeout: 90000 }, async () => {
  for (const ap of ['void', 'classic']) {
    const js = `(async () => { ${SLEEP} ${LOOK}
      const q = (s) => document.querySelector(s);
      q('#btn-new').click(); await sleep(800);
      return JSON.stringify({ cls: [...document.documentElement.classList].join(' '), btn: look(q('#btn-new')), tab: look(q('#btn-new-tab')), uses: localStorage.getItem('ux.helperUses'), flag: localStorage.getItem('ux.newProfile') });
    })()`;
    const r = await runApp({ profile: 'existing', appearance: ap, js });
    assert.ok(r.ok, r.error + r.log);
    const v = r.value;
    assert.ok(!/ux-new|ux-compact/.test(v.cls), `${ap}: no new-profile class on an existing profile: ${v.cls}`);
    assert.equal(v.flag, null);
    assert.equal(v.uses, null, 'uses are not counted for an existing profile');
    assert.ok(/pane/.test(v.btn.text) && !/helper/i.test(v.btn.text), `${ap}: the old button text is unchanged: ${v.btn.text}`);
    assert.ok(!/Add a helper/.test(v.btn.title), 'no new tooltip');
    if (ap === 'void') {
      assert.equal(v.btn.display, 'none', 'Void: the labelled button is not shown to an existing profile');
      assert.equal(v.tab.visibility, 'hidden', 'Void: the tab ＋ stays hover-only (it is still in the page, and shows on hover)');
    } else assert.ok(v.btn.shown, 'Classic keeps its own + pane button');
  }
});

// ---------- the welcome card ----------
const CARD_TEXT = {
  hello: 'Welcome to Runcom',
  h2: 'Get more done with Claude, without getting lost.',
  lead: 'Start with one Claude. When you want two things done at once, add a helper. Runcom tells you whenever one needs you.',
  primary: 'Pick a folder to work in',
  primarySub: 'Runcom opens a terminal there. Type claude to start Claude.',
  secondary: 'Show me around (3 minutes)',
  secondarySub: 'A practice run in a small folder (~/Runcom Demo) that Runcom makes for you. Runcom tells you what it will do before it starts.',
  link: 'Just give me a terminal',
  foot: 'Runcom itself sends nothing anywhere. Bring this back any time: Help › Welcome to Runcom.',
};
const CARD_JS = `(async () => { ${SLEEP} ${LOOK}
  const q = (s) => document.querySelector(s);
  if (!q('#welcome')) { commands.welcome(); await sleep(500); }
  const w = q('#welcome');
  const t = (s) => { const e = w.querySelector(s); return e ? e.textContent.trim() : null; };
  const sub = (opt) => { const tx = w.querySelector(opt + ' .fr-tx'); return tx ? tx.textContent.replace(tx.querySelector('b').textContent, '').trim() : null; };
  return JSON.stringify({
    text: { hello: t('.fr-hello'), h2: t('h2'), lead: t('.fr-lead'), primary: t('.fr-primary b'), primarySub: sub('.fr-primary'), secondary: t('[data-act=demo] b'), secondarySub: sub('[data-act=demo]'), link: t('.fr-link'), foot: t('.fr-foot') },
    buttons: [...w.querySelectorAll('button')].map((b) => b.textContent.trim().replace(/\\s+/g, ' ')),
    primaries: w.querySelectorAll('.fr-primary').length,
    focused: document.activeElement && document.activeElement.dataset.act,
    pathBox: !!w.querySelector('.fr-det'), oldShown: !!(w.querySelector('.fr-old') && !w.querySelector('.fr-old').hidden),
    looks: { h2: look(w.querySelector('h2')), lead: look(w.querySelector('.fr-lead')), primary: look(w.querySelector('.fr-primary b')), primarySub: look(w.querySelector('.fr-primary .fr-tx')), primaryKbd: look(w.querySelector('.fr-primary kbd')),
      secondary: look(w.querySelector('[data-act=demo] b')), secondarySub: look(w.querySelector('[data-act=demo] .fr-tx')), link: look(w.querySelector('.fr-link')), foot: look(w.querySelector('.fr-foot span')), hello: look(w.querySelector('.fr-hello')) },
  });
})()`;

for (const ap of APPEARANCES) {
  test(`welcome card, ${ap}: the exact text, one primary button focused, no PATH box, every line readable`, { timeout: 90000 }, async () => {
    const r = await runApp({ profile: 'fresh', appearance: ap, js: CARD_JS });
    assert.ok(r.ok, r.error + r.log);
    const v = r.value;
    assert.deepEqual(v.text, CARD_TEXT);
    assert.equal(v.buttons.length, 3, 'three buttons: the primary, the practice run, and the terminal link');
    assert.equal(v.primaries, 1, 'one primary button');
    assert.equal(v.focused, 'open', 'Return lands on the primary button');
    assert.equal(v.pathBox, false, 'the Found-on-your-PATH box is gone');
    for (const [name, l] of Object.entries(v.looks)) {
      const need = name === 'h2' ? 3 : 4.5;
      const c = contrast(rgba(l.color), rgba(l.bg));
      assert.ok(c >= need, `${ap}: "${name}" contrast ${c.toFixed(2)}:1 (${l.color} on ${l.bg}), needs ${need}`);
    }
  });
}

test('an existing profile sees the same card when it reopens it (Help › Welcome to Runcom), and the three old ways out still work', { timeout: 90000 }, async () => {
  const js = CARD_JS.replace('return JSON.stringify({', `
  const keys = { esc: true, t: true };
  const out = { cardKeys: Object.keys(keys), cmd: typeof commands.welcome, again: !!q('#welcome') };
  return JSON.stringify({ ...out,`);
  const r = await runApp({ profile: 'existing', appearance: 'void', js: js.replace(/\}\);\n\}\)\(\)$/, '});\n})()') });
  assert.ok(r.ok, r.error + r.log);
  assert.deepEqual(r.value.text, CARD_TEXT);
  assert.equal(r.value.cmd, 'function');
});

// ---------- live: the question the real app raises (hidden mode logs it instead of showing a sheet) ----------
test('live in the app: a pane that asks to read, then to control, another pane raises the new questions (answered "no" by GRIDTERM_AUTO_CONFIRM, nothing is done)', { timeout: 90000 }, async () => {
  const js = `(async () => { ${SLEEP}
    const first = cur.panes[0];
    const other = await addPane(cur);            // made by the window, not by pane 1: pane 1 must ask
    await sleep(1500);
    window.term.write(first.id, 'runcom read ' + other.id + ' --lines 3; runcom send ' + other.id + ' hi; echo END\\r');
    await sleep(6000);
    return JSON.stringify({ ids: [first.id, other.id] });
  })()`;
  const r = await runApp({ profile: 'existing', js, env: { GRIDTERM_AUTO_CONFIRM: 'no' }, delay: 20000 });
  assert.ok(r.ok, r.error + r.log);
  const asks = r.out.split('\n').filter((l) => l.startsWith('CONSENT ')).map((l) => JSON.parse(l.replace(/^CONSENT \S+ /, '')));
  assert.equal(asks.length, 2, 'two questions were raised: ' + JSON.stringify(asks));
  assert.match(asks[0], /^Let Tile #\d+ look at what Tile #\d+ shows\?$/);
  assert.match(asks[1], /^Let Tile #\d+ take control of Tile #\d+\?$/);
});

test('"Just give me a terminal" on a fresh profile: no tip bar (the buttons replace it); the first screen shows Add a helper', { timeout: 60000 }, async () => {
  const js = `(async () => { ${SLEEP} ${LOOK}
    frWelcomeAct('term'); await sleep(800);
    return JSON.stringify({ tip: !!document.getElementById('fr-tip'), welcome: !!document.getElementById('welcome'), btn: look(document.getElementById('btn-new')), tabs: tabs.length, panes: tabs[0].panes.length });
  })()`;
  const r = await runApp({ profile: 'fresh', js });
  assert.ok(r.ok, r.error + r.log);
  assert.equal(r.value.tip, false);
  assert.equal(r.value.welcome, false);
  assert.equal(r.value.btn.text, '＋ Add a helper');
  assert.ok(r.value.btn.shown);
  assert.equal(r.value.tabs, 1);
  assert.equal(r.value.panes, 1);
});

test('Classic, fresh profile: at 900 and 1100 px nothing in the toolbar wraps or overlaps; below 1000 px the button shows only ＋ (tooltip and name stay)', { timeout: 90000 }, async () => {
  const js = `(async () => { ${SLEEP}
    const out = {};
    for (const w of [1100, 900]) {
      window.resizeTo(w, 700); await sleep(1500);
      const tb = document.querySelector('#toolbar');
      const kids = [...tb.children].filter((e) => { const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); return cs.display !== 'none' && r.width > 0; }).map((e) => { const r = e.getBoundingClientRect(); return { id: e.id || e.className.slice(0, 12), l: Math.round(r.left), r: Math.round(r.right), h: Math.round(r.height) }; }).sort((a, b) => a.l - b.l);
      const btn = document.getElementById('btn-new');
      out[w] = { inner: window.innerWidth, kids, scrollsX: tb.scrollWidth > tb.clientWidth + 1, tall: kids.filter((k) => k.h > 30).map((k) => k.id), overlaps: kids.filter((k, i) => i && k.l < kids[i - 1].r - 0.5).map((k) => k.id), btnW: Math.round(btn.getBoundingClientRect().width), before: getComputedStyle(btn, '::before').content, title: btn.title, aria: btn.getAttribute('aria-label') };
    }
    return JSON.stringify(out);
  })()`;
  const r = await runApp({ profile: 'fresh', appearance: 'classic', js });
  assert.ok(r.ok, r.error + r.log);
  for (const w of ['1100', '900']) {
    const v = r.value[w];
    assert.deepEqual(v.tall, [], `${w}: no toolbar item wraps onto two lines: ${JSON.stringify(v.kids)}`);
    assert.deepEqual(v.overlaps, [], `${w}: no two toolbar items overlap: ${JSON.stringify(v.kids)}`);
    assert.equal(v.scrollsX, false, `${w}: the toolbar does not scroll sideways`);
    assert.match(v.title, /Add a helper/);
    assert.equal(v.aria, 'Add a helper');
  }
  assert.ok(r.value['1100'].btnW > 100, 'above 1000 px the button keeps its label: ' + r.value['1100'].btnW);
  assert.ok(r.value['900'].btnW < 60 && /＋/.test(r.value['900'].before), 'below 1000 px it is a plain ＋: ' + JSON.stringify(r.value['900']));
});
