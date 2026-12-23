// SPDX-License-Identifier: Apache-2.0
// K05 Results: acceptance tests (spec K05.md section 8, its review, COPY.md, LOOKS-KEYS.md, security rules S-K05-*).
// Every app instance is HIDDEN with temporary folders.
// Words are matched loosely where the spec and COPY.md differ. DOM names the tests rely on:
// cards carry data-path, send rows carry data-pane, the surface is the module's .ft-surface.
'use strict';
require('../../scripts/temp-clean');
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { start, sleep } = require('./fixtures/drive');
const { make } = require('./fixtures/make-shelf');

const STANDIN = path.join(__dirname, 'fixtures', 'standin-agent.js');
const APPEARANCES = ['void', 'phosphor', 'hud', 'aurora', 'blueprint', 'classic'];

// ---------------------------------------------------------------- main.js alone (no app)
function mainList() {
  const handlers = {};
  require('./main').register({ handle: (m, f) => { handlers[m] = f; }, artifacts: { list: () => [] }, store: () => ({}), emit() {}, onReport() {}, op() {} });
  return handlers.list;
}
const tmpProj = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'k05u-')); const p = path.join(d, 'proj'); fs.mkdirSync(p); return fs.realpathSync(p); };
const rel = (root, f) => path.relative(path.join(root, '.runcom', 'shelf'), f.path);

describe('main.js list', () => {
  test('title, summary, stream, maker; dot files, other types and links are left out; over 2 MB is name only', async () => {
    const root = tmpProj(); make(root, ['basic', 'odd']);
    const r = await mainList()({ root });
    const by = Object.fromEntries(r.files.map((f) => [rel(root, f), f]));
    assert.ok(!Object.keys(by).some((n) => /hidden|skip\.txt|link\.md/.test(n)), Object.keys(by).join());
    assert.equal(by['forecast/a.html'].title, 'Forecast A');
    assert.equal(by['forecast/a.html'].summary, 'Revenue by quarter');
    assert.equal(by['forecast/a.html'].stream, 'forecast');
    assert.equal(by['loose.html'].stream, 'No stream');
    assert.equal(by['loose.html'].from, 'maker not known');
    assert.equal(by['churn/notes.md'].title, 'Churn notes');
    assert.equal(by['odd/from-late.md'].from, 'maker not known');
    assert.equal(by['odd/big.html'].title, 'big.html');
  });
  test('S-K05-6: the file\'s own comment reads "says #5" and main.js does not claim the tile is closed', async () => {
    const root = tmpProj(); make(root, ['basic']);
    const f = (await mainList()({ root })).files.find((x) => /notes\.md$/.test(x.path));
    assert.equal(f.from, 'says #5');
  });
  test('the hash follows the content even when size and mtime are kept', async () => {
    const root = tmpProj(); const shelf = make(root, ['basic']); const file = path.join(shelf, 'loose.html');
    const t = new Date(Date.now() - 60000); fs.utimesSync(file, t, t);
    const list = mainList();
    const one = (await list({ root })).files.find((x) => x.path === file).hash;
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Loose file', 'Loose FILE')); fs.utimesSync(file, t, t);
    assert.notEqual((await list({ root })).files.find((x) => x.path === file).hash, one);
  });
  test('newest 200 of 260, with the total', async () => {
    const root = tmpProj(); const shelf = make(root, []);
    for (let i = 0; i < 260; i++) fs.writeFileSync(path.join(shelf, `f${i}.md`), `# ${i}\n`);
    const r = await mainList()({ root });
    assert.equal(r.files.length, 200); assert.equal(r.total, 260);
  });
  for (const [what, link] of [['the shelf folder', ['.runcom', 'shelf']], ['the .runcom folder', ['.runcom']]]) {
    test(`S-K05-1: ${what} being a link out of the project lists nothing`, async () => {
      const root = tmpProj(); const out = path.join(root, '..', 'outside');
      fs.mkdirSync(path.join(out, 'shelf'), { recursive: true });
      fs.writeFileSync(path.join(out, link.length === 2 ? '' : 'shelf', 'secret.md'), '# OUTSIDE\n');
      if (link.length === 2) fs.mkdirSync(path.join(root, '.runcom'));
      fs.symlinkSync(out, path.join(root, ...link));
      let files = [];
      try { files = (await mainList()({ root })).files; } catch { /* refusing is fine */ }
      assert.deepEqual(files.map((f) => f.title), []);
    });
  }
});

// ---------------------------------------------------------------- in the window
const HELPERS = `(() => {
  const R = () => document.querySelector('.ft-surface.ft-mod-review-room');
  const vis = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  window.__t = {
    root: R, vis,
    text: () => (R() ? R().innerText : ''),
    cards: () => (R() ? [...R().querySelectorAll('[data-path]')].filter(vis) : []),
    card: (s) => window.__t.cards().find((c) => c.dataset.path.endsWith(s)),
    button: (re) => (R() ? [...R().querySelectorAll('button')].find((b) => vis(b) && re.test(b.innerText.replace(/\\s+/g, ' ').trim())) : null),
    row: (id) => (R() ? R().querySelector('[data-pane="' + id + '"]') : null),
    command: () => Object.keys(commands).find((k) => k.startsWith('review-room.')),
    screen: async (id) => { const p = byId.get(id); const b = p.term.buffer.active; let t = ''; for (let i = 0; i < b.length; i++) t += b.getLine(i).translateToString(true) + '\\n'; return t; },
  };
  return true; })()`;

// A scene: a hidden instance with a shelf. t: helpers on top of the driver.
async function scene(sets, fn, opts = {}) {
  const app = await start({ ...opts, before: async (dir) => { if (sets) make(dir.proj, sets, opts.base); if (opts.prepare) opts.prepare(dir); } });
  const t = app;
  t.shelf = path.join(app.dir.proj, '.runcom', 'shelf');
  t.text = () => app.js('__t.text()');
  t.has = (re, ms = 5000) => app.until(`${re}.test(__t.text())`, ms);
  t.isOpen = () => app.js('!!__t.root()');
  t.focused = () => app.js('cur.focused.id');
  t.open = async () => { await app.js('commands[__t.command()]()'); await app.until('!!__t.root()'); await sleep(700); };
  t.selectCard = async (name) => { assert.ok(await app.until(`!!__t.card(${JSON.stringify(name)})`), `no card (data-path) for ${name}`); await app.js(`__t.card(${JSON.stringify(name)}).click()`); await sleep(300); };
  t.openCard = async (name) => { await t.selectCard(name); if (await app.js(`!!__t.card(${JSON.stringify(name)})`)) await app.key('Enter'); await sleep(700); };
  t.press = async (re) => { assert.ok(await app.until(`!!__t.button(${re})`, 3000), `no button ${re}`); await app.js(`__t.button(${re}).click()`); await sleep(400); };
  t.agent = async (pane, state = 'idle') => {
    const log = path.join(app.dir.proj, `in${pane}.log`);
    await app.js(`window.term.write(${pane}, ${JSON.stringify(`node ${JSON.stringify(STANDIN)} ${JSON.stringify(log)} ${state}\r`)})`);
    assert.ok(await app.until(`!!(byId.get(${pane}).info && byId.get(${pane}).info.busy && byId.get(${pane}).proto)`, 15000), `stand-in in #${pane} did not start`);
    return () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).join('').replace(/\x1b\[20[01]~/g, '').replace(/\x1b\[[IO]/g, '');
  };
  t.focus = async (id) => { await app.js(`goPane(byId.get(${id}))`); await sleep(200); };
  try {
    await app.js(HELPERS);
    assert.ok(await app.js('!!__t.command()'), 'the module registers no command (not built)');
    await fn(t);
  } finally { await app.stop(); }
}
const it = (name, sets, fn, opts) => test(name, { timeout: 90000 }, () => scene(sets, fn, opts));

describe('open, close and keys', () => {
  it('nothing new in the project before he does anything; the key is ⌥⌘U (LOOKS-KEYS; the spec said ⌘R)', null, async (t) => {
    assert.equal(await t.isOpen(), false);
    assert.equal(fs.existsSync(path.join(t.dir.proj, '.runcom')), false);
    await t.key('u', { meta: true, alt: true });
    assert.ok(await t.until('!!__t.root()', 3000), '⌥⌘U did not open Results');
    await sleep(400);
    await t.key('u', { meta: true, alt: true });
    assert.ok(await t.until('!__t.root()', 3000), '⌥⌘U did not close Results');
  });

  it('1: full cover, says where typing is, Esc returns to the tile and typing lands there', ['basic'], async (t) => {
    const one = await t.agent(1); const two = await t.agent(2);
    await t.focus(2);
    await t.open();
    assert.match(await t.text(), /(Keys go to Results, not to a tile|Typing stays in Results)/);
    assert.match(await t.text(), /#2/);
    const g = await t.js(`(() => { const r = __t.root().getBoundingClientRect(); return { w: r.width, iw: innerWidth, bottom: r.bottom, ih: innerHeight,
      covered: allPanes().every((p) => { const b = p.el.getBoundingClientRect(); return __t.root().contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)); }),
      inside: __t.root().contains(document.activeElement) }; })()`);
    assert.ok(g.covered, 'a tile shows through: ' + JSON.stringify(g));
    assert.ok(g.w >= g.iw - 2 && g.bottom >= g.ih - 2, 'not full width and height: ' + JSON.stringify(g));
    assert.ok(g.inside, 'focus is not inside Results');
    await t.key('Escape'); await sleep(300);
    assert.equal(await t.isOpen(), false);
    assert.equal(await t.focused(), 2);
    await t.type('hi'); await sleep(300);
    assert.equal(two(), 'hi'); assert.equal(one(), '');
  });

  it('2: no key reaches a tile, broadcast on; ⌘/Ctrl keys are held back except the listed ones', ['basic'], async (t) => {
    const one = await t.agent(1); const two = await t.agent(2);
    await t.focus(2);
    await t.js('toggleBroadcast()');
    await t.js(`window.__ev = []; window.addEventListener('keydown', (e) => window.__ev.push(e), true)`);
    await t.open();
    const before = await t.js('JSON.stringify([allPanes().length, !!cur.zoomed, tabs.length])');
    await t.type('abc');
    await t.js('window.__ev.length = 0');
    for (const [k, m] of [['w', { meta: true }], ['d', { meta: true }], ['k', { meta: true }], ['Enter', { meta: true }], ['t', { meta: true }], ['w', { meta: true, shift: true }], ['b', { meta: true, shift: true }], ['1', { meta: true }], ['ArrowLeft', { meta: true, alt: true }], ['Tab', { ctrl: true }]]) await t.key(k, m);
    const loose = await t.js(`window.__ev.filter((e) => !e.defaultPrevented && !['Meta','Control','Alt','Shift'].includes(e.key)).map((e) => (e.ctrlKey ? '⌃' : '⌘') + e.key)`);
    assert.deepEqual(loose, [], 'not prevented');
    assert.equal(one(), ''); assert.equal(two(), '');
    assert.equal(await t.js('JSON.stringify([allPanes().length, !!cur.zoomed, tabs.length])'), before);
    assert.ok(await t.isOpen(), 'a held-back key closed Results');
    // synthetic events: they cannot reach the real Mac menu or clipboard
    const fake = (k) => `(() => { const e = new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, code: ${JSON.stringify(/[a-z]/.test(k) ? `Key${k.toUpperCase()}` : k)}, metaKey: true, bubbles: true, cancelable: true }); document.activeElement.dispatchEvent(e); return e.defaultPrevented; })()`;
    for (const k of ['q', 'h', 'm', 'c', 'v', 'x', 'a', 'z', '=', '-']) assert.equal(await t.js(fake(k)), false, `⌘${k} must be left alone`);
    assert.ok(await t.isOpen());
    for (const k of ['j', '/']) {
      if (!(await t.isOpen())) await t.open();
      assert.equal(await t.js(fake(k)), false, `⌘${k} must pass through`);
      await sleep(300);
      assert.equal(await t.isOpen(), false, `⌘${k} must close Results first`);
    }
  });

  it('focused tile closed while in Results: another is focused and it says so', ['basic'], async (t) => {
    await t.focus(2); await t.open();
    await t.js('closePane(byId.get(2))'); await sleep(500);
    await t.key('Escape'); await sleep(600);
    assert.equal(await t.isOpen(), false);
    assert.equal(await t.focused(), 1);
    assert.match(await t.js('document.body.innerText'), /#2 closed while you were in Results\. You are now in #1/);
  });
});

describe('cards and states', () => {
  for (const fails of [false, true]) {
    it(`3: empty project, C copies the helper line (${fails ? 'copy fails: says so' : 'copy works'}), nothing is created`, null, async (t) => {
      // never touch the person's real clipboard
      await t.js(`navigator.clipboard.writeText = async (s) => { ${fails ? "throw new Error('no')" : 'window.__clip = s'} }`);
      await t.open();
      assert.match(await t.text(), /(Nothing here yet|No results yet)/);
      await t.key('c'); await sleep(500);
      if (fails) assert.match(await t.text(), /Could not copy/);
      else {
        const clip = await t.js('window.__clip || ""');
        assert.ok(clip.startsWith(`Put anything I should look at in ${t.dir.proj}/.runcom/shelf/`), 'clipboard: ' + clip);
        assert.match(clip, /<!-- runcom from:#YOUR-TILE-NUMBER -->/);
        assert.match(await t.text(), /Copied\. Paste it into a tile/);
      }
      assert.equal(fs.existsSync(path.join(t.dir.proj, '.runcom')), false);
    });
  }

  it('4 and 5: a new file appears within 3 s; ready is undone by an edit', ['basic'], async (t) => {
    await t.open();
    fs.writeFileSync(path.join(t.shelf, 'forecast', 'b.html'), '<title>Forecast B</title><p>new</p>');
    assert.ok(await t.until(`!!__t.card('b.html')`, 4000), 'the new file did not appear in 4 s');
    assert.match(await t.js(`__t.card('b.html').innerText`), /needs review/);
    assert.match(await t.text(), /forecast/i);
    await t.selectCard('a.html');
    await t.key('r'); await sleep(500);
    assert.match(await t.text(), /(ready to show|marked ready)/i);
    fs.appendFileSync(path.join(t.shelf, 'forecast', 'a.html'), '<p>changed</p>\n');
    assert.ok(await t.has(/changed since you (checked|marked) it/, 5000), 'no "changed since" line: ' + await t.text());
  });

  it('6 and S-K05-3: a hostile page runs nothing and loads nothing; arrows scroll it; Esc steps back', null, async (t) => {
    const hits = [];
    const server = http.createServer((q, r) => { hits.push(q.url); r.end('x'); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      make(t.dir.proj, ['unsafe'], `http://127.0.0.1:${server.address().port}`);
      await t.send('Network.enable', {});
      await t.js(`window.__msg = []; addEventListener('message', (e) => window.__msg.push(String(e.data)))`);
      await t.open();
      await t.openCard('unsafe.html');
      await sleep(2000);
      const f = await t.js(`(() => { const f = __t.root().querySelector('iframe'); return f && { sandbox: f.getAttribute('sandbox'), tab: f.getAttribute('tabindex'), pe: getComputedStyle(f).pointerEvents, doc: f.srcdoc.length }; })()`);
      assert.ok(f, 'no preview iframe: ' + await t.text());
      assert.ok(f.sandbox !== null && !/allow-(scripts|forms|popups|top-navigation|downloads)/.test(f.sandbox), 'sandbox: ' + f.sandbox);
      assert.equal(f.sandbox, 'allow-same-origin', 'the spec: same origin so the height can be read, and nothing else');
      assert.equal(f.tab, '-1'); assert.equal(f.pe, 'none'); assert.ok(f.doc > 200);
      assert.match(await t.text(), /(Safe preview|Preview): scripts, links/);
      const shot = async () => (await t.send('Page.captureScreenshot', { format: 'png' })).data;
      const top = await shot();
      for (let i = 0; i < 5; i++) await t.key('ArrowDown');
      await sleep(500);
      assert.notEqual(await shot(), top, '↓ did not scroll the preview');
      await t.key('Tab'); await t.key('Enter'); await sleep(500);
      assert.deepEqual(await t.js('window.__msg.filter((m) => m === "k05-ran")'), [], 'a script ran');
      assert.deepEqual(hits, [], 'the preview asked the network');
    } finally { server.close(); }
  });

  it('Markdown and file names are shown as text, never as markup', ['basic', 'odd'], async (t) => {
    await t.open();
    await t.openCard('notes.md');
    assert.match(await t.text(), /code <b>not bold<\/b> <img/);
    assert.equal(await t.js(`__t.root().querySelectorAll('img, b').length`), 0);
    assert.equal(await t.js('window.__k05 === undefined'), true);
    assert.doesNotMatch(await t.text(), /^# Churn notes/m, 'headings are not rendered');
  });

  it('S-K05-1: a file swapped for a link after listing is not shown', ['basic'], async (t) => {
    fs.writeFileSync(path.join(t.dir.proj, '.env'), 'API_KEY=K05SECRET\n');
    fs.writeFileSync(path.join(t.dir.home, 'out.md'), '# K05SECRET outside\n');
    await t.open();
    for (const [name, target] of [['a.html', path.join(t.dir.home, 'out.md')], ['loose.html', path.join(t.dir.proj, '.env')]]) {
      const file = path.join(t.shelf, name === 'a.html' ? 'forecast' : '', name);
      fs.rmSync(file); fs.symlinkSync(target, file);
      if (await t.js(`!!__t.card(${JSON.stringify(name)})`)) await t.openCard(name);
      const shown = await t.js(`__t.text() + [...__t.root().querySelectorAll('iframe')].map((f) => f.srcdoc).join()`);
      assert.ok(!shown.includes('K05SECRET'), `${name}: the link target is on screen`);
      await t.key('Escape'); if (!(await t.isOpen())) await t.open();
    }
  });

  it('S-K05-2: O on an HTML file no report named asks first', ['basic'], async (t) => {
    await t.open(); await t.openCard('a.html');
    const asks = () => (t.out.match(/HIDDEN-ASK/g) || []).length;
    const before = [await t.text(), asks()];
    await t.key('o'); await sleep(800);
    const now = await t.text();
    const inApp = now !== before[0] && (now.match(/scripts/gi) || []).length > (before[0].match(/scripts/gi) || []).length;
    assert.ok(asks() > before[1] || inApp, 'nothing asked before opening a page whose scripts will run');
  });

  it('11: who made it', ['basic', 'odd'], async (t) => {
    await t.open();
    const of = (n) => t.js(`__t.card(${JSON.stringify(n)}) ? __t.card(${JSON.stringify(n)}).innerText : ''`);
    assert.match(await of('loose.html'), /maker not known/);
    assert.match(await of('notes.md'), /says #5/);
    assert.match(await of('from-late.md'), /maker not known/);
    assert.equal(await t.js(`!!__t.card('link.md') || !!__t.card('.hidden.md') || !!__t.card('skip.txt')`), false);
    await t.openCard('big.html');
    assert.match(await t.text(), /(Too big to show|over 2 MB)/);
  });
  it('11b: a comment naming an open tile says "says #2", not closed; a verified report beats it', ['basic'], async (t) => {
    fs.writeFileSync(path.join(t.shelf, 'two.md'), '<!-- runcom from:#2 -->\n# Two\n');
    await t.open();
    await t.until(`!!__t.card('two.md')`);
    const txt = await t.js(`__t.card('two.md').innerText`);
    assert.match(txt, /says #2/); assert.doesNotMatch(txt, /closed/);
    await t.key('Escape'); await t.focus(2);
    await t.js(`window.term.write(2, ${JSON.stringify(`node "$GRIDTERM_CLI" msg 1 "wrote ${path.join(t.shelf, 'two.md')}"\r`)})`);
    await sleep(2500); await t.open(); await sleep(3500);
    const after = await t.js(`__t.card('two.md').innerText`);
    assert.match(after, /#2/); assert.doesNotMatch(after, /says #2/);
  });

  it('10: 41 files and a very long title: arrows reach all, nothing overflows', ['many'], async (t) => {
    await t.open();
    assert.ok(await t.until('__t.cards().length === 41', 6000), 'cards with data-path: ' + await t.js('__t.cards().length'));
    const over = await t.js(`__t.cards().filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.dataset.path.slice(-20))`);
    assert.deepEqual(over, []);
    const seen = new Set(); let outOfView = 0;
    const cur = `(() => { const e = __t.root().querySelector('[data-path][aria-selected="true"], [data-path].selected, [data-path].sel, [data-path].rr-selected') || document.activeElement.closest('[data-path]'); if (!e) return null; const r = e.getBoundingClientRect(); return { p: e.dataset.path, in: r.top >= 0 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1 }; })()`;
    const note = async () => { const c = await t.js(cur); if (c) { seen.add(c.p); if (!c.in) outOfView++; } };
    for (let i = 0; i < 8; i++) await t.key('ArrowLeft');
    for (let col = 0; col < 8; col++) {
      for (let i = 0; i < 10; i++) await t.key('ArrowUp');
      await note();
      for (let i = 0; i < 10; i++) { await t.key('ArrowDown'); await note(); }
      await t.key('ArrowRight'); await note();
    }
    for (let i = 0; i < 45; i++) await t.key('ArrowUp');
    await note();
    for (let i = 0; i < 45; i++) { await t.key('ArrowDown'); await note(); } // a single-list layout
    assert.equal(seen.size, 41, 'reached by arrows');
    assert.equal(outOfView, 0, 'selection left the view');
  });
});

describe('open view and text boxes', () => {
  it('Esc in the open view goes back to the cards, not out of Results', ['basic'], async (t) => {
    await t.open(); await t.openCard('a.html');
    await t.key('Escape'); await sleep(500);
    assert.ok(await t.isOpen(), 'Esc closed the whole room');
    assert.ok(await t.js(`!!__t.card('a.html')`), 'not back at the cards');
  });
  it('R and S work from the open view', ['basic'], async (t) => {
    await t.open(); await t.openCard('a.html');
    await t.key('r'); await sleep(600);
    assert.match(await t.text(), /(✓ ready to show|marked ready|Mark needs review)/i, 'R did nothing in the open view');
    await t.key('s'); await sleep(600);
    assert.match(await t.text(), /(Which pane\?|Send this result)/, 'S did nothing in the open view');
  });
  it('the search box takes typing, letters stay letters', ['basic'], async (t) => {
    await t.open(); await t.key('/'); await sleep(300); await t.type('ros'); await sleep(300);
    assert.equal(await t.js(`[...__t.root().querySelectorAll('input')].filter(__t.vis).map((i) => i.value).join()`), 'ros');
  });
  it('the note box takes typing and what will be typed follows it', ['basic'], async (t) => {
    await t.open(); await t.selectCard('a.html'); await t.key('s'); await sleep(500);
    await t.js(`[...__t.root().querySelectorAll('input, textarea')].filter(__t.vis).pop().focus()`);
    await t.type('ros'); await sleep(300);
    assert.equal(await t.js(`[...__t.root().querySelectorAll('input, textarea')].filter(__t.vis).pop().value`), 'ros');
    assert.match(await t.text(), /Note: ros/);
  });
});

describe('send', () => {
  const openSend = async (t, card = 'a.html') => { await t.open(); await t.selectCard(card); await t.key('s'); await sleep(600); };
  const pick = async (t, id) => { assert.ok(await t.until(`!!__t.row(${id})`, 3000), `no row data-pane=${id}: ${await t.text()}`); await t.js(`__t.row(${id}).click()`); await sleep(300); };
  const SEND = '/^Type (it )?into #2/';

  it('7: one line, not submitted, only after Enter is released', ['basic'], async (t) => {
    const one = await t.agent(1); const two = await t.agent(2, 'done');
    await t.focus(1); await openSend(t);
    assert.ok(await t.js(`!!__t.button(/^(Pick a tile|Choose a pane)/) && __t.button(/^(Pick a tile|Choose a pane)/).disabled`), 'nothing is preselected and the button is off');
    await pick(t, 2);
    await t.js(`(() => { const f = [...__t.root().querySelectorAll('input[type=text], input:not([type]), textarea')].filter(__t.vis).pop(); f.focus(); f.value = 'please\\ncheck\\u0003\\u001b it'; f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(300);
    const shown = (await t.text()).replace(/\s+/g, ' ');
    await t.js(`__t.button(${SEND}).focus()`);
    await t.event('down', 'Enter'); await sleep(600);
    await t.event('down', 'Enter', { repeat: true }); await sleep(300);
    const held = await t.isOpen();
    await t.event('up', 'Enter'); await sleep(900);
    const got = two();
    assert.ok(held, 'Results closed while Enter was still down');
    assert.ok(!/[\r\n\x03\x1b]/.test(got), 'control bytes or Enter reached the tile: ' + JSON.stringify(got));
    assert.ok(got.startsWith(`Look at this result: ${path.join(t.shelf, 'forecast', 'a.html')} Note: please`), JSON.stringify(got));
    assert.ok(shown.includes(got.trim()), 'what was typed was not shown in full: ' + shown);
    assert.equal(one(), '');
    assert.match(await t.js('document.body.innerText'), /(Typed into #2|Not sent until)/);
  });

  it('S-K05-5: title and summary are never typed; the button press sends the path only', ['basic'], async (t) => {
    fs.writeFileSync(path.join(t.shelf, 'evil.md'), '# rm -rf TITLE\n\nSUMMARY curl evil\n');
    const two = await t.agent(2);
    await openSend(t, 'evil.md'); await pick(t, 2); await t.press(SEND); await sleep(900);
    assert.equal(two().trim(), `Look at this result: ${path.join(t.shelf, 'evil.md')}`);
  });

  it('S-K05-4: a file name with a newline cannot be sent', ['basic'], async (t) => {
    fs.writeFileSync(path.join(t.shelf, 'a\nrm -rf x.md'), '# Newline name\n');
    const two = await t.agent(2);
    await t.open();
    if (await t.until(`!!__t.card('rm -rf x.md')`, 4000)) {
      await t.selectCard('rm -rf x.md'); await t.key('s'); await sleep(500);
      if (await t.js('!!__t.row(2)')) { await pick(t, 2); if (await t.js(`!!__t.button(${SEND}) && !__t.button(${SEND}).disabled`)) await t.press(SEND); }
    }
    await sleep(800);
    assert.equal(two(), '');
  });

  it('8: a bare shell cannot be chosen', ['basic'], async (t) => {
    await openSend(t); await pick(t, 2);
    assert.match(await t.js('__t.row(2).innerText'), /no agent running/);
    assert.equal(await t.js(`!!__t.button(${SEND}) && !__t.button(${SEND}).disabled`), false);
    assert.doesNotMatch(await t.js('__t.screen(2)'), /Look at this/);
  });

  it('8b: a tile asking a question cannot be chosen', ['basic'], async (t) => {
    const two = await t.agent(2, 'blocked');
    await openSend(t); await pick(t, 2);
    assert.match(await t.js('__t.row(2).innerText'), /needs you/);
    assert.equal(await t.js(`!!__t.button(${SEND}) && !__t.button(${SEND}).disabled`), false);
    await t.key('Enter'); await sleep(500);
    assert.equal(two(), '');
  });

  it('9: the chosen tile closed before pressing: says so, nothing typed', ['basic'], async (t) => {
    const one = await t.agent(1); await t.agent(2);
    await t.focus(1); await openSend(t); await pick(t, 2);
    await t.js('closePane(byId.get(2))');
    await t.js(`__t.button(${SEND}) && __t.button(${SEND}).click()`); await sleep(900);
    assert.match(await t.text(), /#2 has closed\. Nothing was typed/);
    assert.equal(one(), '');
  });

  it('9b: the agent ended a moment before pressing: nothing typed, the half-typed command survives', ['basic'], async (t) => {
    await t.agent(2);
    await openSend(t); await pick(t, 2);
    await t.js(`window.term.write(2, '\\x04')`); await sleep(500);
    await t.js(`window.term.write(2, 'echo keep-me')`); await sleep(300);
    await t.js(`__t.button(${SEND}) && __t.button(${SEND}).click()`); await sleep(1500);
    await t.js(`window.term.write(2, '\\r')`); await sleep(800);
    const screen = await t.js('__t.screen(2)');
    assert.doesNotMatch(screen, /Look at this/);
    assert.match(screen, /^keep-me/m, 'the half-typed command was wiped: ' + screen);
  });
});

const CONTRAST = `(() => { const rgb = (c) => (/rgba?\\(([^)]+)\\)/.exec(c) || [,''])[1].split(/[ ,\\/]+/).filter(Boolean).map(Number);
  const lum = (p) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(p[0]) + 0.7152 * f(p[1]) + 0.0722 * f(p[2]); };
  const bad = [];
  for (const e of __t.root().querySelectorAll('*')) {
    if (!__t.vis(e) || e.disabled || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    let n = e, bg; while (n && !bg) { const p = rgb(getComputedStyle(n).backgroundColor); if (p.length && (p.length < 4 || p[3] > 0.9)) bg = p; n = n.parentElement; }
    const [x, y] = [lum(rgb(getComputedStyle(e).color)), lum(bg || rgb(getComputedStyle(document.body).backgroundColor))].sort((a, b) => b - a);
    if ((x + 0.05) / (y + 0.05) < 4.5) bad.push(e.textContent.trim().slice(0, 30) + ' ' + ((x + 0.05) / (y + 0.05)).toFixed(2));
  }
  return bad; })()`;
describe('looks', () => {
  for (const ap of APPEARANCES) {
    it(`12: ${ap}: text is 4.5:1 or better and states carry a symbol and words`, ['basic'], async (t) => {
      await t.open(); await t.selectCard('a.html'); await t.key('r'); await sleep(400);
      const check = CONTRAST;
      assert.deepEqual(await t.js(check), [], 'cards');
      const cards = await t.js(`__t.cards().map((c) => c.innerText)`);
      assert.ok(cards.some((c) => /●\s*needs review/.test(c)) && cards.some((c) => /✓\s*(ready|marked ready)/i.test(c)), cards.join(' | '));
      await t.openCard('a.html');
      assert.deepEqual(await t.js(check), [], 'open view');
    }, { appearance: ap });
  }
});
