// SPDX-License-Identifier: Apache-2.0
// K05 Results: one test per problem found by QA. Hidden instances with temporary folders, as test-accept.js.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { start, sleep } = require('./fixtures/drive');
const { make } = require('./fixtures/make-shelf');

const STANDIN = path.join(__dirname, 'fixtures', 'standin-agent.js');
const R = `document.querySelector('.ft-surface.ft-mod-review-room')`;
function it(name, fn, sets = ['basic']) {
  test(name, { timeout: 60000 }, async () => {
    const t = await start({ before: async (dir) => { make(dir.proj, sets); } });
    t.shelf = path.join(t.dir.proj, '.runcom', 'shelf');
    t.text = () => t.js(`${R} ? ${R}.innerText : ''`);
    t.open = async () => { await t.js(`commands[Object.keys(commands).find((k) => k.startsWith('review-room.'))]()`); await t.until(`!!${R}.querySelector('[data-path]')`); await sleep(400); };
    t.select = async (n) => { await t.js(`${R}.querySelector('[data-path$="${n}"]').click()`); await sleep(200); };
    t.selected = () => t.js(`(${R}.querySelector('.rr-selected') || { dataset: {} }).dataset.path || ''`);
    t.ready = () => t.js(`[...${R}.querySelectorAll('[data-path]')].filter((c) => /ready to show/.test(c.innerText)).length`);
    t.row = (id) => t.js(`${R}.querySelector('[data-pane="${id}"]').click()`);
    t.agent = async (pane) => {
      const log = path.join(t.dir.proj, `in${pane}.log`);
      await t.js(`window.term.write(${pane}, ${JSON.stringify(`node ${JSON.stringify(STANDIN)} ${JSON.stringify(log)} idle\r`)})`);
      assert.ok(await t.until(`!!(byId.get(${pane}).info && byId.get(${pane}).info.busy && byId.get(${pane}).proto)`, 15000), 'stand-in did not start');
      return () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).join('').replace(/\x1b\[20[01]~/g, '').replace(/\x1b\[[IO]/g, '');
    };
    try { await fn(t); } finally { await t.stop(); }
  });
}

it('keys: ⌘R, ⌘S and arrows in a box do nothing to a result; a held R acts once', async (t) => {
  await t.open();
  await t.key('r', { meta: true }); await t.key('s', { meta: true }); await sleep(500);
  assert.equal(await t.ready(), 0, '⌘R marked a result ready');
  assert.ok(await t.js(`!!${R}.querySelector('[data-path]')`), '⌘S opened Send');
  await t.event('down', 'r'); await sleep(500); await t.event('down', 'r', { repeat: true }); await sleep(500); await t.event('up', 'r');
  assert.equal(await t.ready(), 1, 'a held R toggled twice');
  const before = await t.selected();
  await t.key('/'); await t.type('o'); await t.key('ArrowLeft'); await t.key('ArrowRight'); await sleep(200);
  assert.equal(await t.js(`document.activeElement.className`), 'rr-search');
});

it('keys: ⌘Enter in Send types nothing, and Enter on another tile row picks it instead of sending', async (t) => {
  const one = await t.agent(1); const two = await t.agent(2);
  await t.open(); await t.key('s'); await sleep(400); await t.row(1); await sleep(200);
  await t.key('Enter', { meta: true }); await sleep(900);
  assert.equal(one(), '', '⌘↵ typed into the tile');
  await t.js(`${R}.querySelector('[data-pane="2"]').focus()`); await t.key('Enter'); await sleep(900);
  assert.equal(one() + two(), '', 'Enter on row #2 sent to the other tile');
});

it('selection: a new file arriving does not move R onto another card', async (t) => {
  await t.open(); await t.select('loose.html');
  const was = await t.selected();
  fs.writeFileSync(path.join(t.shelf, 'zz-new.md'), '# Brand new\n');
  assert.ok(await t.until(`!!${R}.querySelector('[data-path$="zz-new.md"]')`, 6000));
  assert.equal(await t.selected(), was);
  await t.key('r'); await sleep(600);
  assert.match(await t.js(`${R}.querySelector('[data-path$="loose.html"]').innerText`), /ready to show/);
});

it('the 3 s refresh keeps the search box and the note box focused, so letters stay letters', async (t) => {
  await t.open(); await t.key('/'); await t.type('ch'); await sleep(200);
  fs.appendFileSync(path.join(t.shelf, 'loose.html'), '<p>x</p>'); await sleep(4000);
  await t.type('ur'); await sleep(500);
  assert.equal(await t.js(`${R}.querySelector('.rr-search').value`), 'chur');
  assert.equal(await t.ready(), 0);
  await t.key('Escape'); await sleep(300); await t.select('loose.html'); await t.key('s'); await sleep(400);
  await t.js(`${R}.querySelector('.rr-note').focus()`); await t.type('abc');
  fs.appendFileSync(path.join(t.shelf, 'loose.html'), '<p>y</p>'); await sleep(4000);
  await t.type('def'); await sleep(200);
  assert.equal(await t.js(`${R}.querySelector('.rr-note').value`), 'abcdef');
});

it('send: after typing he is in that tile, with the path typed and not submitted', async (t) => {
  const two = await t.agent(2);
  await t.js('goPane(byId.get(1))'); await t.open(); await t.select('a.html'); await t.key('s'); await sleep(400); await t.row(2); await sleep(200);
  await t.js(`${R}.querySelector('.rr-go').focus()`); await t.key('Enter'); await sleep(1500);
  assert.match(two(), /^Look at this result: .*a\.html$/);
  assert.equal(await t.js(`!!${R}`), false, 'still in Results');
  assert.equal(await t.js('cur.focused.id'), 2);
  assert.match(await t.js('document.body.innerText'), /Typed into #2/);
});

it('send: a tile that cannot take it is off and says why; nothing typed if its program was restarted', async (t) => {
  await t.agent(2);
  await t.open(); await t.key('s'); await sleep(400);
  assert.equal(await t.js(`${R}.querySelector('[data-pane="1"]').disabled`), true);
  assert.match(await t.js(`${R}.querySelector('[data-pane="1"]').innerText`), /no agent running/);
  await t.row(2); await sleep(200);
  await t.js(`window.term.write(2, '\\x04')`); await sleep(1500);
  const two = await t.agent(2); await sleep(1500);
  await t.js(`${R}.querySelector('.rr-go').click()`); await sleep(1500);
  assert.equal(two(), '', 'typed into a program he had not chosen');
});

it('preview: a long page scrolls to its end with arrows and the wheel, and stays there over a refresh', async (t) => {
  await t.open(); await t.select('unsafe.html'); await t.key('Enter'); await sleep(1000);
  const top = () => t.js(`(${R}.querySelector('.rr-preview-wrap') || { scrollTop: -1 }).scrollTop`);
  for (let i = 0; i < 5; i++) await t.key('ArrowDown');
  const a = await top(); assert.ok(a > 300, `arrows did not scroll: ${a}`);
  const g = await t.js(`(() => { const w = ${R}.querySelector('.rr-preview-wrap'), f = w.firstChild, r = w.getBoundingClientRect(); return { x: r.x + 100, y: r.y + 50, h: f.clientHeight }; })()`);
  assert.ok(g.h > 7000, 'the frame is too short for 200 lines: ' + g.h);
  await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: g.x, y: g.y, deltaX: 0, deltaY: 600 }); await sleep(500);
  const b = await top(); assert.ok(b > a, 'the wheel did not scroll the page');
  await sleep(3500); assert.equal(await top(), b);
}, ['unsafe']);

it('mouse: Open, Send and Open outside are buttons; O works on a card', async (t) => {
  await t.open(); await t.select('a.html');
  const names = () => t.js(`[...${R}.querySelectorAll('button')].map((b) => b.innerText).join('|')`);
  assert.match(await names(), /Open ↵.*Send to a tile S.*Open outside Runcom O/);
  await t.key('o'); await sleep(900);
  assert.match(await t.text(), /Its scripts will run\. Confirm/);
  assert.match(await names(), /Send to a tile S/);
});

it('words: the maker comment is not printed, "1 result", and no tiles show under the toolbar', async (t) => {
  await t.open();
  assert.doesNotMatch(await t.text(), /\b1 results/);
  assert.ok(await t.js(`Math.abs(${R}.getBoundingClientRect().top - document.getElementById('btn-files').parentElement.getBoundingClientRect().bottom) <= 1`));
  await t.select('notes.md'); await t.key('Enter'); await sleep(900);
  assert.match(await t.text(), /Who left and why/);
  assert.doesNotMatch(await t.text(), /runcom from/);
});

it('mouse then arrows: after a real click on a card the arrows still move, and a double-click opens', async (t) => {
  await t.open();
  const click = async (n, count) => { const g = await t.js(`(() => { const r = ${R}.querySelector('[data-path$="${n}"]').getBoundingClientRect(); return { x: r.x + 20, y: r.y + 20 }; })()`); for (const type of ['mousePressed', 'mouseReleased']) await t.send('Input.dispatchMouseEvent', { type, x: g.x, y: g.y, button: 'left', clickCount: count }); await sleep(250); };
  const first = await t.js(`${R}.querySelector('[data-path]').dataset.path.split('/').pop()`);
  await click(first, 1); const was = await t.selected();
  await t.key('ArrowDown'); await sleep(200);
  assert.notEqual(await t.selected(), was, 'the selection snapped back');
  await click(first, 1); await click(first, 2); await sleep(700);
  assert.match(await t.text(), /Back Esc/);
});

it('send: the tile rows keep up with what the tiles are doing', async (t) => {
  await t.open(); await t.key('s'); await sleep(500);
  assert.equal(await t.js(`${R}.querySelector('[data-pane="2"]').disabled`), true);
  await t.agent(2);
  assert.ok(await t.until(`!${R}.querySelector('[data-pane="2"]').disabled`, 6000), 'the row stayed off');
});

it('send: an earlier ⌘Enter does not leave a mouse send waiting for a key-up', async (t) => {
  const two = await t.agent(2);
  await t.event('down', 'Enter', { meta: true }); await sleep(200);
  await t.open(); await t.key('s'); await sleep(400); await t.row(2); await sleep(200);
  await t.js(`${R}.querySelector('.rr-go').click()`); await sleep(1500);
  assert.match(two(), /Look at this result/);
  assert.equal(await t.js(`!!${R}`), false, 'still waiting in Results');
});

it('a file over 2 MB says its scripts will run before O opens it', async (t) => {
  await t.open(); await t.select('big.html'); await t.key('o'); await sleep(1000);
  assert.match(await t.text(), /Its scripts will run\. Confirm/);
}, ['odd']);

it('preview: a styled page can be scrolled to its last line, with no blank tail, over a redraw, and runs nothing', async (t) => {
  const section = (i) => `<section style="padding:120px 20px"><h2>Section ${i}</h2><div style="height:420px;background:#dde">chart</div><p>words</p></section>`;
  fs.writeFileSync(path.join(t.shelf, 'styled.html'), `<title>Styled</title><style>html,body{height:100%;overflow:auto}</style>${[1, 2, 3, 4, 5, 6, 7, 8].map(section).join('')}<p id="end" style="font-size:40px">THE LAST LINE</p><script>document.title = 'RAN'; document.body.textContent = 'RAN'</script>`);
  await t.open(); await t.select('styled.html'); await t.key('Enter'); await sleep(1200);
  for (let i = 0; i < 90; i++) await t.key('ArrowDown');
  const at = () => t.js(`(() => { const w = ${R}.querySelector('.rr-preview-wrap'), f = w.firstChild, d = f.contentDocument; if (!d) return null; const e = d.getElementById('end'); if (!e) return null;
    const y = f.getBoundingClientRect().top + e.getBoundingClientRect().bottom, r = w.getBoundingClientRect(); return { seen: y > r.top && y <= r.bottom + 1, top: w.scrollTop, blank: f.clientHeight - e.getBoundingClientRect().bottom, sandbox: f.getAttribute('sandbox') }; })()`);
  const g = await at();
  assert.ok(g && g.seen, 'the last line cannot be reached: ' + JSON.stringify(g));
  assert.ok(g.blank < 150, 'blank tail: ' + g.blank);
  assert.equal(g.sandbox, 'allow-same-origin');
  fs.writeFileSync(path.join(t.shelf, 'another.md'), '# Another\n'); await sleep(4500);
  assert.equal((await at()).top, g.top, 'a redraw lost the place');
});
