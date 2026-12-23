// SPDX-License-Identifier: Apache-2.0
// The rich view: the Markdown parser in plain Node, then the view in a HIDDEN instance (scripts/ux-harness.js).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { runApp } = require('../../scripts/ux-harness');

const added = [];
new Function('window', fs.readFileSync(path.join(__dirname, 'views/rich.js'), 'utf8'))({ filesViews: { add: (x) => added.push(x) } });
const view = added[0];
const types = (md) => view.parse(md).blocks.map((b) => b.t);

test('the rich view loads and registers, and takes its own kinds only', () => {
  assert.equal(view.id, 'rich');
  for (const f of ['canShow', 'render', 'dispose', 'update', 'focus', 'find']) assert.equal(typeof view[f], 'function');
  for (const kind of ['markdown', 'image', 'binary', 'large', 'special', 'folder']) assert.equal(view.canShow({ kind }), true, kind);
  assert.equal(view.canShow({ kind: 'text', text: 'x' }), false);
});

test('Markdown blocks', () => {
  assert.deepEqual(types('# A\n\nb\nc\n\nD\n===\n\n---\n\n> q\n\n```\n# not a heading\n```\n\n    indented\n\n| a | b |\n|---|:-:|\n| 1 | x \\| y |\n'), ['h', 'p', 'h', 'hr', 'quote', 'code', 'code', 'table']);
  const table = view.parse('| a | b |\n|---|--:|\n| 1 | x \\| y |\n').blocks[0];
  assert.deepEqual([table.head, table.rows, table.align], [['a', 'b'], [['1', 'x | y']], ['', 'right']]);
  const list = view.parse('- [x] one\n- [ ] two\n  - inner\n\n3. c\n4. d').blocks;
  assert.deepEqual(list.map((l) => [l.ordered, l.start, l.items.length]), [[false, 1, 2], [true, 3, 2]]);
  assert.deepEqual(list[0].items.map((i) => i.check), [true, false]);
  assert.equal(list[0].items[1].blocks[1].t, 'list');
  assert.deepEqual(types('<!-- hidden\nstill hidden -->\ntext'), ['p']);
  assert.deepEqual(types('---\ntitle: x\n---\nbody'), ['code', 'p']);
});

test('Markdown inline; raw HTML stays words', () => {
  const t = (s, refs) => view.inline(s, refs);
  assert.deepEqual(t('a **b** _c_ ~~d~~ `<e>` snake_case_name 2 * 3').map((n) => n.t || n), ['a ', 'strong', ' ', 'em', ' ', 'del', ' ', 'code', ' snake_case_name 2 * 3']);
  assert.deepEqual(t('[x](javascript:alert(1)) ![p](img/a%20b.png "t")').filter((n) => n.t).map((n) => [n.t, n.href ?? n.src]), [['a', 'javascript:alert(1)'], ['img', 'img/a%20b.png']]);
  assert.equal(t('see [docs][d].', new Map([['d', 'https://example.com']]))[1].href, 'https://example.com');
  assert.equal(t('go to https://example.com/a.')[1].href, 'https://example.com/a');
  assert.deepEqual(t('<script>x()</script> <iframe src=y>'), ['<script>x()</script> <iframe src=y>']);
  assert.deepEqual(t('<table><tr><td>a</td><td>b</td></tr></table>'), ['a b ', { t: 'br' }]);
  assert.deepEqual(t('<p align="center"><img src="logo.png" alt="Logo"></p>'), [{ t: 'img', src: 'logo.png', alt: 'Logo' }]);
});

test('hostile Markdown is parsed quickly', () => {
  const nasty = ['[', '![', '*a ', '_a ', '**a ', '`', '<a ', '<!--', '](', '> ', '- ', '|', '#', 'http://', '  '].map((s) => s.repeat(20000 / s.length));
  nasty.push('> '.repeat(5000) + 'deep', Array.from({ length: 200 }, (_, i) => `${' '.repeat(i * 2)}- x`).join('\n'), '\n'.repeat(100000) + 'x', `# ${' #'.repeat(50000)}x`);
  const start = Date.now();
  for (const s of nasty) for (const b of view.parse(s).blocks) if (b.text) view.inline(b.text);
  view.parse(Array.from({ length: 50000 }, (_, i) => `line ${i}`).join('\n'));
  view.parse('- a\n\n'.repeat(80000));
  assert.ok(Date.now() - start < 5000, `took ${Date.now() - start} ms`);
});

test('words are never taken for Markdown marks and lost', () => {
  const words = (md) => JSON.stringify(view.parse(md).blocks);
  for (const md of ['[Note]: this matters', '[^1]: Some footnote here.', '```npm install```\nafter it']) for (const w of md.replace(/[`\[\]^:]/g, ' ').split(/\s+/).filter(Boolean)) assert.ok(words(md).includes(w), `${md}: ${w}`);
  assert.deepEqual(types('```npm install```\n\n# h'), ['p', 'h']);
  assert.equal(view.parse('[d]: https://example.com "T"').refs.get('d'), 'https://example.com');
  assert.deepEqual(view.inline('a &amp; &lt;b&gt; &#65; &bogus; `&amp;`'), ['a & <b> A &bogus; ', { t: 'code', text: '&amp;' }]);
  assert.deepEqual(view.inline('*see `a*b`*'), [{ t: 'em', kids: ['see ', { t: 'code', text: 'a*b' }] }]);
});

// a real grey PNG, 40 × 20 unless told otherwise
function png(w = 40, ht = 20) {
  const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return (~c) >>> 0; };
  const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4); data.copy(out, 8); out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(ht, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.alloc(ht * (w * 3 + 1)))), chunk('IEND', Buffer.alloc(0))]);
}

test('in the window: Markdown, pictures, cards and states; nothing runs, nothing is fetched', { timeout: 110000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rich-')));
  const put = (name, data) => fs.writeFileSync(path.join(root, name), data);
  put('pic.png', png());
  put('doc.md', `# Palette\n\n<script>window.__ran = 1</script>\n\n<img src=x onerror="window.__ran = 2">\n\n![far](https://example.com/a.png) ![near](pic.png) ![gone](none.png) ![out](../../etc/x.png)\n\n[js](javascript:window.__ran=3) [web](https://example.com/) [down](#end)\n\n- [x] task\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n${'filler\n\n'.repeat(200)}## End\n`);
  put('big.md', '# big\n\n' + 'a paragraph of **words** here\n\n'.repeat(16000));
  put('empty.md', '');
  put('wide.png', png(3000, 1000));
  put('tall.png', png(1000, 4000));
  put('free.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>');
  put('bad.png', 'not a picture');
  put('zero.png', '');
  put('art.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="10" onload="parent.__ran=4"><script>parent.__ran=5</script><rect width="30" height="10"/></svg>');
  put('data.bin', Buffer.from([0, 1, 2, 3, 0, 255]));
  put('huge.txt', Buffer.alloc(3 * 1024 * 1024, 'a'));
  put('secret.md', 'x');
  fs.chmodSync(path.join(root, 'secret.md'), 0);
  put('later.md', 'here');
  const js = `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const root = ${JSON.stringify(root)};
    const files = features.use('files');
    const q = (s) => document.querySelector('#ft-files ' + s);
    const text = () => q('.files-stage').textContent;
    const open = async (n) => { await files.open(root + '/' + n); await sleep(350); };
    const out = {};
    await open('doc.md');
    const href = location.href;
    for (const a of document.querySelectorAll('.files-link')) a.click();
    await sleep(300);
    out.doc = { h1: q('.files-md h1').textContent, ran: window.__ran || 0, srcs: [...document.querySelectorAll('.files-md img')].map((i) => i.src.slice(0, 15)),
      missing: [...document.querySelectorAll('.files-pic-missing')].map((e) => e.textContent), anchors: document.querySelectorAll('.files-md a, .files-md script, .files-md [id]').length,
      same: location.href === href, table: !!q('.files-md table'), scrolled: q('.files-view').scrollTop > 100, raw: text().includes('<script>window.__ran = 1</script>') };
    const box = q('.files-view');
    box.focus();
    const range = document.createRange(); range.selectNodeContents(q('.files-md h1')); getSelection().removeAllRanges(); getSelection().addRange(range);
    out.selected = String(getSelection());
    const copy = new ClipboardEvent('copy', { bubbles: true, cancelable: true }); // the event only: nothing is copied
    document.activeElement.dispatchEvent(copy);
    out.copyLeft = !copy.defaultPrevented;
    box.scrollTop = 400;
    await open('art.svg');
    const svg = q('.files-image img');
    out.svg = { info: q('.files-image-info').textContent, data: svg.src.startsWith('data:image/svg+xml'), inline: document.querySelectorAll('#ft-files svg').length, ran: window.__ran || 0 };
    await open('pic.png'); out.png = q('.files-image-info').textContent;
    for (const n of ['wide', 'tall']) {
      await open(n + '.png');
      const i = q('.files-image img'), a = i.getBoundingClientRect(), f = q('.files-image-frame').getBoundingClientRect(), v = q('.files-view');
      out[n] = { inside: a.width > 0 && a.left >= f.left - 1 && a.right <= f.right + 1 && a.top >= f.top - 1 && a.bottom <= f.bottom + 1,
        ratio: Math.abs(a.width / a.height - i.naturalWidth / i.naturalHeight) < 0.02, still: v.scrollHeight <= v.clientHeight + 1 && v.scrollWidth <= v.clientWidth + 1 };
    }
    await open('free.svg');
    const free = q('.files-image img').getBoundingClientRect();
    out.free = { seen: free.width > 100 && free.height > 100, info: q('.files-image-info').textContent };
    await open('bad.png'); out.bad = text();
    await open('zero.png'); out.zero = text();
    await open('empty.md'); out.empty = text();
    await open('data.bin'); out.bin = text();
    q('.files-card-reveal').click(); await sleep(200); out.act = (await window.featureHost.invoke('files', 'lastAct')).value.what;
    await open('huge.txt'); out.huge = text(); out.hugeLength = text().length;
    await open('secret.md'); out.secret = text();
    files.open(root + '/big.md'); await sleep(60); await open('empty.md'); await sleep(800); out.switched = text();
    await open('big.md'); for (let i = 0; i < 200 && !q('.files-md-cut'); i++) await sleep(100); out.big = { cut: !!q('.files-md-cut'), n: document.querySelectorAll('.files-md p').length };
    await open('later.md');
    out.entries = performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /^https?:/.test(n));
    return JSON.stringify(out);
  })()`;
  try {
    const r = await runApp({ profile: 'existing', root, js, delay: 80000, timeout: 90000 });
    assert.ok(r.ok, r.error + r.log);
    const v = r.value;
    assert.equal(v.doc.h1, 'Palette');
    assert.equal(v.doc.ran, 0);
    assert.deepEqual(v.doc.srcs, ['data:image/png;']);
    assert.equal(v.doc.missing.length, 4, JSON.stringify(v.doc.missing));
    assert.match(v.doc.missing.join(), /from the web, not loaded: far/);
    assert.deepEqual([v.doc.anchors, v.doc.same, v.doc.table, v.doc.scrolled, v.doc.raw], [0, true, true, true, true]);
    assert.deepEqual([v.selected, v.copyLeft], ['Palette', true]);
    for (const n of ['wide', 'tall']) assert.deepEqual(v[n], { inside: true, ratio: true, still: true }, n);
    assert.deepEqual(v.free, { seen: true, info: v.free.info });
    assert.doesNotMatch(v.free.info, /pixels/);
    assert.deepEqual(v.svg, { info: v.svg.info, data: true, inline: 0, ran: 0 });
    assert.match(v.svg.info, /30 × 10 pixels/);
    assert.match(v.png, /40 × 20 pixels/);
    assert.match(v.bad, /cannot be shown/);
    assert.match(v.zero, /empty/);
    assert.match(v.empty, /empty/);
    assert.match(v.bin, /data\.bin.*BIN file, not text · 6 bytes.*Open in default app.*Show in Finder/);
    assert.equal(v.act, 'reveal');
    assert.match(v.huge, /3\.0 MB.*Over 2 MB/);
    assert.ok(v.hugeLength < 300);
    assert.match(v.secret, /cannot be read/);
    assert.equal(v.switched, 'This file is empty.');
    assert.ok(v.big.cut && v.big.n > 5000, JSON.stringify(v.big));
    assert.deepEqual(v.entries, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('in the window: a change on disk keeps the place; a deleted file says so', { timeout: 60000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rich-')));
  const file = path.join(root, 'a.md');
  const body = (first) => `${first}\n\n${'line\n\n'.repeat(300)}`;
  fs.writeFileSync(file, body('before'));
  fs.writeFileSync(path.join(root, 'next.md'), body('after'));
  const js = `(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const q = (s) => document.querySelector('#ft-files ' + s);
    const until = async (f) => { for (let i = 0; i < 250 && !f(); i++) await sleep(100); };
    await features.use('files').open(${JSON.stringify(file)});
    await sleep(500);
    q('.files-view').scrollTop = 900;
    const pane = allPanes()[0].id;
    window.term.write(pane, 'cp next.md a.md\\r'); // the pane's own shell, in the project folder
    await until(() => q('.files-md p').textContent === 'after');
    await sleep(200);
    const out = { first: q('.files-md p').textContent, top: q('.files-view').scrollTop, note: q('.files-status').textContent };
    window.term.write(pane, 'rm a.md\\r');
    await until(() => /Deleted/.test(q('.files-status').textContent));
    out.gone = q('.files-status').textContent; out.kept = q('.files-md p').textContent;
    return JSON.stringify(out);
  })()`;
  try {
    const r = await runApp({ profile: 'existing', root, js, delay: 40000, timeout: 50000 });
    assert.ok(r.ok, r.error + r.log);
    assert.deepEqual([r.value.first, r.value.top, r.value.kept], ['after', 900, 'after']);
    assert.match(r.value.note, /reloaded/);
    assert.match(r.value.gone, /Deleted on disk/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
