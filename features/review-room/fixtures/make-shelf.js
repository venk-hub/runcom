#!/usr/bin/env node
// Makes the K05 test files in <root>/.runcom/shelf.   node make-shelf.js <root> <set...>
// sets: basic, unsafe, many, odd   (also require()-able: make(root, sets))
'use strict';
const fs = require('fs');
const path = require('path');
const page = (title, body, head = '') => `<!doctype html><html><head><meta charset="utf-8">${title ? `<title>${title}</title>` : ''}${head}</head><body>${body}</body></html>\n`;
function make(root, sets = ['basic'], base = 'https://k05.invalid') {
  const shelf = path.join(root, '.runcom', 'shelf');
  const put = (rel, text) => { const f = path.join(shelf, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
  fs.mkdirSync(shelf, { recursive: true });
  const all = {
    basic() {
      put('forecast/a.html', page('Forecast A', '<h1>Forecast A</h1><p>Revenue by quarter. Two lines.</p>', '<meta name="description" content="Revenue by quarter">'));
      put('churn/notes.md', '<!-- runcom from:#5 -->\n# Churn notes\n\nWho left and why.\n\n- one\n- two\n\n```\ncode <b>not bold</b> <img src=x onerror="window.__k05=1">\n```\n');
      put('loose.html', page('', '<h1>Loose file</h1><p>No stream, no maker.</p>'));
    },
    unsafe() {
      // Each thing that must not run or load. window.__k05 / parent.__k05 set = a script ran.
      put('forecast/unsafe.html', page('Unsafe page', [
        '<h1>Unsafe page</h1><p id="p">Script, remote picture, link.</p>',
        `<script>document.getElementById("p").textContent="SCRIPT RAN"; parent.postMessage("k05-ran","*"); new Image().src="${base}/script-ran";</script>`,
        `<img id="img" src="${base}/x.png" onerror="parent.__k05=2">`,
        `<a id="a" href="${base}/page">a link</a> <a id="js" href="javascript:parent.__k05=3">js link</a>`,
        `<form action="${base}/f"><button id="b">send</button></form>`,
        `<iframe src="${base}/frame"></iframe>`,
        ...Array.from({ length: 200 }, (_, i) => `<p>line ${i + 1}</p>`),
      ].join('\n'), `<meta http-equiv="refresh" content="1;url=${base}/refresh"><link rel="stylesheet" href="${base}/x.css">`));
    },
    many() {
      for (let i = 1; i <= 40; i++) put(`s${1 + (i % 7)}/r${String(i).padStart(2, '0')}.md`, `# Result ${i}\n\nSummary ${i}.\n`);
      put('s1/long.md', `# ${'Very long title '.repeat(30)}${'x'.repeat(300)}\n\n${'y'.repeat(600)}\n`);
    },
    odd() {
      put('odd/big.html', page('Big', 'z'.repeat(2 * 1024 * 1024 + 10)));
      put('odd/.hidden.md', '# must not be listed\n');
      put('odd/skip.txt', 'not listed\n');
      const out = path.join(root, '..', `k05-outside-${path.basename(root)}.md`);
      fs.writeFileSync(out, '# OUTSIDE the project, must not be listed\n');
      try { fs.symlinkSync(out, path.join(shelf, 'odd', 'link.md')); } catch {}
      put('odd/from-late.md', `# Comment too late\n\n${'a '.repeat(1200)}\n<!-- runcom from:#5 -->\n`);
      put('odd/café & "quotes".md', '# <img src=x onerror="window.__k05=4"> title\n\nName with spaces, quotes and accents.\n');
    },
  };
  for (const s of sets) all[s]();
  return shelf;
}
module.exports = { make };
if (require.main === module) console.log(make(process.argv[2], process.argv.slice(3).length ? process.argv.slice(3) : ['basic']));
