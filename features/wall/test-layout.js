// SPDX-License-Identifier: Apache-2.0
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { grid, METRICS: M } = require('./layout.js');

const WORDS = ['NEEDS YOU', 'WANTS YOU', 'FAILED', 'WORKING', 'DONE', 'AT PROMPT', 'RUNNING', 'IDLE', "CAN'T TELL"];
// .wall-grid sizes: window 1440x900 and larger
const SIZES = [[1440, 780], [1680, 930], [1920, 960], [2560, 1320], [3840, 2040]];

const cardW = (g, width) => Math.floor((width - 2 * M.pad - (g.scroll ? M.scrollbar : 0) - (g.cols - 1) * M.gap) / g.cols);
const wordRow = (g, word) => g.word * (M.shape + M.shapeGap + word.length * M.char);
const wordRoom = (g, width) => cardW(g, width) - 2 * M.border - 2 * M.padX * g.word;
const contentH = (g) => 2 * M.border + g.word * (2 * M.padY + M.wordLH) + g.name * M.nameLH + g.line * M.lineLH;

function checkFits(g, n, width) {
  const at = `n=${n} width=${width} ${JSON.stringify(g)}`;
  for (const w of WORDS) assert.ok(wordRow(g, w) <= wordRoom(g, width), `${w} clipped: ${at}`);
  assert.ok(contentH(g) <= g.cardH, `card content too tall: ${at}`);
  assert.ok(g.cols * g.rows >= n, `cards missing: ${at}`);
}

for (const [width, height] of SIZES) {
  test(`1..50 tiles fit ${width}x${height} without scrolling`, () => {
    for (let n = 1; n <= 50; n++) {
      const g = grid(n, width, height);
      checkFits(g, n, width);
      assert.strictEqual(g.scroll, false, `n=${n}`);
      assert.ok(g.rows * g.cardH + (g.rows - 1) * M.gap + 2 * M.pad <= height, `too tall n=${n}`);
      assert.ok(g.word >= 24, `word ${g.word} at n=${n}`);
      assert.ok(g.word > g.name, `state word is not the largest n=${n}`);
      assert.ok(g.line >= 14, `line hidden or small n=${n}: ${g.line}`);
      assert.ok(g.line < g.name, `line not below name n=${n}`);
    }
  });
}

test('1 to 3 tiles are very large but bounded', () => {
  for (const [width, height] of SIZES) {
    for (let n = 1; n <= 3; n++) {
      const g = grid(n, width, height);
      assert.ok(g.word >= height / 11 && g.word <= height / 8.5, `n=${n} word ${g.word} at ${height}`);
      assert.ok(g.line > 0);
      assert.ok(g.cardH <= height * 0.65, `card stretched: ${g.cardH} of ${height}`);
    }
  }
});

test('the line goes only when the window is too small for it', () => {
  const g = grid(50, 1440, 780);
  assert.ok(g.word >= 24 && g.line >= 14 && !g.scroll, JSON.stringify(g));
  const small = grid(50, 1100, 600);
  assert.strictEqual(small.line, 0, JSON.stringify(small));
});

test('type scales with the window', () => {
  for (const n of [1, 12, 50]) assert.ok(grid(n, 2560, 1320).word > grid(n, 1440, 780).word);
});

test('small windows scroll at minimum sizes and never clip the word', () => {
  for (const [width, height] of [[900, 500], [600, 400], [320, 300], [160, 200], [1100, 600]]) {
    for (let n = 1; n <= 50; n++) {
      const g = grid(n, width, height);
      checkFits(g, n, width);
      if (!g.scroll) assert.ok(g.rows * g.cardH + (g.rows - 1) * M.gap + 2 * M.pad <= height);
    }
  }
  assert.strictEqual(grid(50, 900, 500).scroll, true);
});

test('n = 0 and fractions give a usable grid', () => {
  assert.deepStrictEqual(grid(0, 1440, 780), grid(1, 1440, 780));
});

test('style.css uses the same numbers as layout.js', () => {
  const css = fs.readFileSync(path.join(__dirname, 'style.css'), 'utf8');
  for (const s of [`padding: ${M.pad}px;`, `gap: ${M.gap}px;`, `border: ${M.border}px solid`, `* ${M.padY}) calc(`, `* ${M.padX});`,
    `* ${M.shapeGap})`, `width: ${M.shape}em`, `line-height: ${M.wordLH};`, `line-height: ${M.nameLH};`, `line-height: ${M.lineLH};`]) {
    assert.ok(css.includes(s), `style.css lost "${s}"`);
  }
});

test('style.css stays on brand', () => {
  const css = fs.readFileSync(path.join(__dirname, 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(css), 'a colour that is not a variable');
  for (const [, v] of css.matchAll(/(?:font-family|font):\s*([^;}]+)/g)) assert.ok(v === 'inherit' || /var\(--mono\)$/.test(v), `font ${v}`);
  for (const [, w] of css.matchAll(/font-weight:\s*(\d+)/g)) assert.ok(Number(w) <= 700, `weight ${w}`);
  for (const [, w] of css.matchAll(/border(?:-width)?:\s*(\d+)px/g)) assert.ok(Number(w) <= 1, `border ${w}px`);
});
