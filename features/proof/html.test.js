// SPDX-License-Identifier: Apache-2.0
// window.proofHtml.render in a real, HIDDEN instance. PROOF_SHOT=/path.png also saves a picture of it.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { runApp } = require('../../scripts/ux-harness');

// a box in the window like the view's, and a way to render into it
const PRELUDE = `const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const box = h('div'); box.style.cssText = 'position:fixed;inset:40px 20px 20px 20px;overflow:auto;z-index:9999;background:var(--bg1)'; document.body.append(box);
  const render = (a, b) => window.proofHtml.render(box, { before: { text: a }, after: { text: b }, h });
  const marks = () => [...box.querySelectorAll('.ph-marks')].map((m) => m.children.length);`;

const page = (body, css = '') => `<!DOCTYPE html><html><head><style>body{font:14px sans-serif;margin:16px}${css}</style></head><body>${body}</body></html>`;
const filler = Array.from({ length: 60 }, (_, i) => `<p>Line ${i} of the report.</p>`).join('');
const BEFORE = page(`<h1>Weekly report</h1><p>Sales were <b>12</b> units.</p><div class="card"><p>Same card.</p></div>${filler}`, '.card{border:1px solid #999;padding:8px}');
const AFTER = page(`<h1>Weekly report</h1><p>Sales were <b>19</b> units.</p><div class="card"><p>Same card.</p></div><p>A new closing note.</p>${filler}`, '.card{border:1px solid #999;padding:8px}');

test('outlines, summaries, honesty, scrolling together and twice in a row', { timeout: 60000 }, async () => {
  const cases = {
    two: [BEFORE, AFTER],
    same: [BEFORE, BEFORE],
    unseen: [page('<p class="a">Hello   there</p><!-- one -->'), page('<p class="b" data-x="1">Hello there</p><!-- two -->\n')],
    hidden: [page('<p>Hi</p><div style="display:none">old</div>'), page('<p>Hi</p><div style="display:none">new</div>')],
    link: [page('<p><a href="one.html">Go</a></p>'), page('<p><a href="two.html">Go</a></p>')],
    colour: [page('<p>Hi</p><p>Two</p>', 'p{color:#000}'), page('<p>Hi</p><p>Two</p>', 'p{color:#000}p+p{color:#c00}')],
    gap: [page('<p>Hi</p><div></div><p>Two</p>'), page('<p>Hi</p><div style="height:80px"></div><p>Two</p>')],
    background: [page('<p>Hi</p>'), page('<p>Hi</p>', 'body{background:#eef}')],
    // the same page indented differently: white space a browser never draws is not a change
    indent: [page('<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table><p>hello <b>big</b> world</p><svg width="40" height="20"><rect width="9" height="9"/></svg>'),
      page('<table>\n  <tr>\n    <th>a</th>\n    <th>b</th>\n  </tr>\n  <tr>\n    <td>\n      1\n    </td>\n    <td>2</td>\n  </tr>\n</table>\n<p>\n    hello <b>big</b>\n    world\n</p>\n<svg width="40" height="20">\n  <rect width="9" height="9"/>\n</svg>')],
    space: [page('<p><b>big</b> world</p>'), page('<p><b>big</b>world</p>')],
    scripted: [page('<div id="c"></div><script>draw(1)</script>'), page('<div id="c"></div><script>draw(2)</script>')],
    files: [page('<p>Old</p><img src="a.png" alt="chart">'), page('<p>New</p><img src="a.png" alt="chart">')],
  };
  const js = `(async () => { ${PRELUDE}
    const out = {};
    for (const [name, [a, b]] of Object.entries(${JSON.stringify(cases)})) out[name] = { ...(await render(a, b)), marks: marks() };
    await render(${JSON.stringify(BEFORE)}, ${JSON.stringify(AFTER)});
    const again = await render(${JSON.stringify(BEFORE)}, ${JSON.stringify(AFTER)});
    const [x, y] = box.querySelectorAll('.ph-scroll');
    x.scrollTop = 300; await sleep(200); const one = [x.scrollTop, y.scrollTop];
    y.scrollTop = 120; await sleep(200); const two = [x.scrollTop, y.scrollTop];
    out.again = { ...again, roots: box.querySelectorAll('.ph-root').length, one, two, labels: [...box.querySelectorAll('.ph-label')].map((e) => e.textContent) };
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', js });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  const info = JSON.stringify(v);
  const got = (k) => [v[k].changed, v[k].regions, v[k].marks];
  assert.deepEqual(got('two'), [true, 2, [1, 2]], info);
  assert.equal(v.two.summary, '1 block changed, 1 added.');
  assert.deepEqual(got('same'), [false, 0, [0, 0]], info);
  assert.equal(v.same.summary, 'Nothing changed.');
  assert.ok(v.space.changed, `a drawn space is a change ${info}`);
  for (const k of ['unseen', 'hidden', 'link', 'indent']) {
    assert.deepEqual(got(k), [false, 0, [0, 0]], `${k} ${info}`);
    assert.equal(v[k].summary, 'The file changed, but nothing you can see here did.', k);
  }
  for (const k of ['colour', 'gap', 'background']) assert.ok(v[k].changed && v[k].regions >= 1 && v[k].marks[1] >= 1, `${k} ${info}`);
  assert.equal(v.scripted.summary, 'The file changed, but nothing you can see here did; the preview leaves out scripts, so the real page may differ.');
  assert.equal(v.scripted.changed, false);
  assert.equal(v.files.summary, '1 block changed; the preview leaves out separate files, so the real page may differ.');
  assert.deepEqual(v.again.labels, ['Before', 'After']);
  assert.equal(v.again.roots, 1);
  assert.equal(v.again.regions, 2);
  assert.deepEqual(v.again.one, [300, 300], info);
  assert.deepEqual(v.again.two, [120, 120], info);
});

test('a hostile page runs nothing, fetches nothing and goes nowhere', { timeout: 60000 }, async () => {
  const hits = [];
  const server = http.createServer((req, res) => { hits.push(req.url); res.end('x'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const u = `http://127.0.0.1:${server.address().port}`;
  const hit = "try{parent.__pwned=1}catch(e){};try{top.__pwned=1}catch(e){}";
  const hostile = `<!DOCTYPE html><html><head><base href="${u}/base/"><meta http-equiv="refresh" content="0;url=${u}/refresh">
<link rel="stylesheet" href="${u}/css"><link rel="preload" as="image" href="${u}/preload"><link rel="prefetch" href="${u}/prefetch"><link rel="preconnect" href="${u}">
<style>@import "${u}/import"; body{background:url(${u}/bg)} @font-face{font-family:x;src:url(${u}/font)} p{font-family:x}</style>
<script>${hit}</script><script src="${u}/script.js"></script></head><body onload="${hit}">
<p style="background-image:url('${u}/inline')">Visible words</p><img src="${u}/img" onerror="${hit}"><img srcset="${u}/srcset 1x"><img src="x" onerror="${hit}">
<iframe src="${u}/iframe"></iframe><iframe srcdoc="<script>${hit}</script>"></iframe><object data="${u}/object"></object><embed src="${u}/embed">
<form action="${u}/form"><input value="kept"><button formaction="${u}/button" autofocus>Send</button></form>
<a href="${u}/link" ping="${u}/ping">link</a><a href="javascript:${hit}">js</a><video src="${u}/video" poster="${u}/poster" autoplay></video><audio autoplay><source src="${u}/audio"></audio>
<svg width="50" height="50" onload="${hit}"><script>${hit}</script><image href="${u}/svgimage" width="10" height="10"/><use href="${u}/use#a"/><a><set attributeName="href" to="javascript:${hit}"/><text y="20">t</text></a></svg>
<template shadowrootmode="open"><img src="${u}/shadow"></template><div><template shadowrootmode="open"><img src="${u}/shadow2" onerror="${hit}"></template></div>
<noscript><img src="${u}/noscript"></noscript><math><mtext><table><mglyph><style><img src="${u}/mxss" onerror="${hit}"></style></mglyph></table></mtext></math>
<table background="${u}/tablebg"><tr><td>cell</td></tr></table></body></html>`;
  const js = `(async () => { ${PRELUDE}
    const where = location.href;
    const res = await render(${JSON.stringify(page('<p>Visible words</p>'))}, ${JSON.stringify(hostile)});
    for (const f of box.querySelectorAll('iframe')) { const d = f.contentDocument; for (const a of d.querySelectorAll('a')) a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); d.querySelector('button')?.click(); }
    await sleep(2500);
    const frames = [...box.querySelectorAll('iframe')];
    const after = frames[1].contentDocument;
    return JSON.stringify({ res, pwned: !!window.__pwned, same: location.href === where, sandbox: frames.map((f) => f.getAttribute('sandbox')),
      urls: frames.map((f) => f.contentWindow.location.href), text: after.body.textContent.includes('Visible words'),
      active: after.querySelectorAll('script,base,link,iframe,object,embed,form,template,[href]:not(use),[onload],[onerror],[action],[formaction],[ping]').length,
      metas: [...after.querySelectorAll('meta')].map((m) => m.getAttribute('http-equiv')) }); })()`;
  let r;
  try { r = await runApp({ profile: 'existing', js }); } finally { server.close(); }
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  const info = JSON.stringify(v);
  assert.deepEqual(hits, []);
  assert.equal(v.pwned, false);
  assert.equal(v.same, true);
  assert.deepEqual(v.sandbox, ['allow-same-origin', 'allow-same-origin']);
  assert.deepEqual(v.urls, ['about:srcdoc', 'about:srcdoc']);
  assert.equal(v.text, true, info);
  assert.equal(v.active, 0, info);
  assert.deepEqual(v.metas, ['Content-Security-Policy']);
  assert.match(v.res.summary, /leaves out scripts and separate files, so the real page may differ\.$/);
});

test('a picture of it, when asked', { timeout: 60000, skip: !process.env.PROOF_SHOT }, async () => {
  const js = `(async () => { ${PRELUDE} return JSON.stringify(await render(${JSON.stringify(BEFORE)}, ${JSON.stringify(AFTER)})); })()`;
  const r = await runApp({ profile: 'existing', js, shot: process.env.PROOF_SHOT, appearance: process.env.PROOF_AP || 'void', delay: 7000 });
  assert.ok(r.ok, r.error + r.log);
});
