// SPDX-License-Identifier: Apache-2.0
// Image comparison with real PNGs in a HIDDEN instance (scripts/ux-harness.js). PROOF_SHOTS=<folder> keeps the screenshots.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { runApp } = require('../../scripts/ux-harness');

// An RGBA PNG (or grey with channels 1): background, then filled rectangles [x, y, w, h, colour].
function png(w, h, rects = [], { bg = [240, 240, 240, 255], level = 9, channels = 4 } = {}) {
  const line = 1 + w * channels;
  const raw = Buffer.alloc(line * h);
  const fill = (x, y, rw, rh, c) => {
    const px = Buffer.from(c.slice(0, channels));
    for (let j = y; j < y + rh; j++) raw.fill(px, j * line + 1 + x * channels, j * line + 1 + (x + rw) * channels);
  };
  fill(0, 0, w, h, bg);
  for (const [x, y, rw, rh, c] of rects) fill(x, y, rw, rh, c);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, channels === 4 ? 6 : 0], 8);
  const file = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level })), chunk('IEND', Buffer.alloc(0))]);
  return { base64: file.toString('base64'), mime: 'image/png' };
}

const RED = [200, 30, 30, 255];
const BLUE = [30, 60, 200, 255];
const card = [[20, 20, 360, 40, BLUE], [20, 90, 200, 16, [40, 40, 40, 255]]];
const base = png(400, 300, card);
const two = png(400, 300, [...card, [40, 200, 60, 30, RED], [300, 130, 40, 40, RED]]);
const svg = (fill) => ({ mime: 'image/svg+xml', base64: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80"><script>window.piRan=1</script><rect x="10" y="10" width="30" height="30" fill="${fill}"/></svg>`).toString('base64') });

const cases = {
  identical: [base, base],
  resaved: [base, png(400, 300, card, { level: 1 })],
  hidden: [png(50, 50, [], { bg: [255, 0, 0, 0] }), png(50, 50, [], { bg: [0, 0, 255, 0] })],
  two: [base, two],
  near: [base, png(400, 300, [...card, [100, 200, 10, 10, RED], [114, 200, 10, 10, RED]])],
  faint: [base, png(400, 300, [...card, [300, 130, 40, 40, RED], [40, 200, 60, 30, [230, 230, 230, 255]]])],
  many: [png(800, 800), png(800, 800, Array.from({ length: 100 }, (_, i) => [(i % 10) * 80 + 5, Math.floor(i / 10) * 80 + 5, 6, 6, RED]))],
  taller: [base, png(400, 360, card)],
  onePixel: [png(3000, 2000), png(3000, 2000, [[2900, 1900, 1, 1, RED]])],
  reduced: [png(8000, 5200, [], { channels: 1 }), png(8000, 5200, [[100, 100, 400, 400, [0]]], { channels: 1 })],
  broken: [base, { mime: 'image/png', base64: Buffer.from('not a picture').toString('base64') }],
  gif: [{ mime: 'image/gif', base64: 'R0lGODlhAQABAIAAAP8AAP///yH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==' }, { mime: 'image/gif', base64: 'R0lGODlhAQABAIAAAP8AAP///yH5BAAKAAAALAAAAAABAAEAAAICRAEAOw==' }],
  svg: [svg('green'), svg('purple')],
};

const PRELUDE = `const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const mount = () => { const c = document.createElement('div'); c.style.cssText = 'position:fixed;left:20px;top:50px;width:820px;height:480px;overflow:auto;z-index:99999;background:var(--bg1);padding:12px'; document.body.append(c); return c; };`;

test('boxes, summaries, both sides, the o key and odd pictures', { timeout: 60000 }, async () => {
  const js = `(async () => { ${PRELUDE} const cases = ${JSON.stringify(cases)}; const c = mount(); const got = {};
    for (const [name, [before, after]] of Object.entries(cases)) {
      const r = await window.proofImage.render(c, { before, after, h });
      await new Promise((ok) => setTimeout(ok, 50));
      r.sides = [...c.querySelectorAll('.pi-side')].map((s) => {
        const f = s.querySelector('.pi-frame');
        if (!f) return { text: s.textContent, boxes: [] };
        const a = f.querySelector('img').getBoundingClientRect();
        return { text: s.textContent, shown: [a.width, a.height], boxes: [...f.querySelectorAll('.pi-box')].map((b) => { const q = b.getBoundingClientRect();
          return [(q.left - a.left) / a.width, (q.top - a.top) / a.height, (q.right - a.left) / a.width, (q.bottom - a.top) / a.height]; }) };
      });
      r.button = !!c.querySelector('.pi-toggle');
      r.inDom = c.querySelectorAll('svg, script').length;
      got[name] = r;
    }
    await window.proofImage.render(c, { before: cases.two[0], after: cases.two[1], h });
    await window.proofImage.render(c, { before: cases.two[0], after: cases.two[1], h });
    const look = () => [getComputedStyle(c.querySelector('.pi-box')).display, c.querySelector('.pi-toggle').textContent];
    const press = (extra) => c.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', bubbles: true, ...extra }));
    got.keys = [c.querySelectorAll('.pi-root').length];
    press({ metaKey: true }); got.keys.push(look());
    press(); got.keys.push(look());
    c.querySelector('.pi-toggle').click(); got.keys.push(look());
    got.ran = !!window.piRan;
    return JSON.stringify(got); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 40000, timeout: 50000 });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  const is = (name, changed, regions, summary) => {
    const x = v[name];
    assert.deepEqual([x.changed, x.regions], [changed, regions], `${name}: ${JSON.stringify(x)}`);
    assert.match(x.summary, summary, name);
  };
  is('identical', false, 0, /^Nothing changed\.$/);
  is('resaved', false, 0, /^The file changed, but nothing you can see here did\.$/);
  is('hidden', false, 0, /nothing you can see/);
  is('two', true, 2, /2 areas/);
  is('near', true, 1, /1 area/);
  is('faint', true, 2, /2 areas/);
  assert.ok(v.many.changed && v.many.regions >= 1 && v.many.regions <= 10, JSON.stringify(v.many.regions));
  is('taller', true, 1, /size changed from 400×300 to 400×360/);
  is('onePixel', true, 1, /1 area/);
  is('reduced', true, 1, /reduced size/);
  is('broken', true, 0, /After picture could not be opened/);
  is('gif', true, 0, /first frame/i);
  is('svg', true, 1, /1 area/);
  assert.equal(v.svg.inDom, 0);
  assert.equal(v.ran, false);
  assert.match(v.broken.sides[1].text, /cannot be opened/);
  assert.equal(v.identical.button, false);
  assert.equal(v.two.button, true);
  // the outlines sit on the changed pixels of both pictures (a few screen pixels of padding around them)
  const want = [[300 / 400, 130 / 300, 340 / 400, 170 / 300], [40 / 400, 200 / 300, 100 / 400, 230 / 300]];
  for (const s of v.two.sides) {
    const boxes = [...s.boxes].sort((a, b) => a[1] - b[1]);
    assert.equal(boxes.length, 2);
    boxes.forEach((b, i) => b.forEach((n, k) => assert.ok(Math.abs(n - want[i][k]) < 0.05, `${b} vs ${want[i]}`)));
  }
  assert.ok(Math.abs(v.two.sides[0].shown[0] / v.two.sides[0].shown[1] - 4 / 3) < 0.02);
  assert.deepEqual(v.taller.sides.map((s) => s.boxes.length), [0, 1]); // the new strip exists only After
  const px = v.onePixel.sides[1];
  assert.ok((px.boxes[0][2] - px.boxes[0][0]) * px.shown[0] >= 14, 'a one pixel change is still visible');
  const [count, meta, off, on] = v.keys;
  assert.equal(count, 1);
  assert.deepEqual(meta, ['block', 'Outlines ono']);
  assert.deepEqual(off, ['none', 'Outlines offo']);
  assert.deepEqual(on, ['block', 'Outlines ono']);
});

for (const [name, appearance, before] of [['dark', 'void', ''], ['classic with the light theme', 'classic', "applyTheme('Basic (Light)');"]]) {
  test(`a picture of it, ${name}`, { timeout: 40000 }, async () => {
    const out = process.env.PROOF_SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), 'pi-shot-'));
    const shot = path.join(out, `proof-image-${appearance}.png`);
    const js = `(async () => { ${PRELUDE} ${before} const c = mount();
      return JSON.stringify(await window.proofImage.render(c, { before: ${JSON.stringify(base)}, after: ${JSON.stringify(two)}, h })); })()`;
    const r = await runApp({ profile: 'existing', appearance, js, shot });
    assert.ok(r.ok, r.error + r.log);
    assert.equal(r.value.regions, 2);
    assert.ok(fs.statSync(shot).size > 1000);
    if (!process.env.PROOF_SHOTS) fs.rmSync(out, { recursive: true, force: true });
  });
}
