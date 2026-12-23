// SPDX-License-Identifier: Apache-2.0
// Team wall: columns and type sizes for n cards. Pure, no DOM. Owner: the "layout" engineer.
(function (root) {
  'use strict';
  // These numbers mirror style.css: change both together (test-layout.js checks the CSS).
  const M = {
    pad: 8,          // .wall-grid padding (room for the selection outline)
    gap: 8,          // .wall-grid gap
    border: 1,       // .wall-card border
    padX: 0.3,       // card padding, in state-word sizes
    padY: 0.12,
    shape: 1,        // .wall-shape width, em of the word
    shapeGap: 0.35,  // between shape and word, em
    char: 0.62,      // monospace advance, em (Menlo 0.602, SF Mono 0.618)
    longest: 10,     // "CAN'T TELL"
    wordLH: 1.1, nameLH: 1.2, lineLH: 1.25,
    scrollbar: 12,
  };
  const MIN_WORD = 20; // below this the wall scrolls instead of shrinking
  const MIN_NAME = 13;
  const MIN_LINE = 14;
  const LINE_WORD = 24; // the word gives up size down to here so that "doing what" stays on the card
  // card width needed per px of state word, without the border
  const PER_WORD = M.shape + M.shapeGap + M.longest * M.char + 2 * M.padX;

  const nameFor = (word) => Math.max(MIN_NAME, Math.round(word * 0.62));
  const lineFor = (word) => Math.max(MIN_LINE, Math.min(nameFor(word) - 1, Math.round(word * 0.4)));
  const need = (word, line) => Math.ceil(2 * M.border + word * (2 * M.padY + M.wordLH) + nameFor(word) * M.nameLH + line * M.lineLH);
  const cardWidth = (inner, cols) => Math.floor((inner - (cols - 1) * M.gap) / cols);

  function fit(n, cols, W, H, cap) {
    const rows = Math.ceil(n / cols);
    const cardW = cardWidth(W, cols);
    const cellH = Math.floor((H - (rows - 1) * M.gap) / rows);
    const widest = Math.min(cap, Math.floor((cardW - 2 * M.border) / PER_WORD));
    // the largest word that leaves room for the line; without the line only if there is no such word
    let word = widest;
    while (word >= LINE_WORD && need(word, lineFor(word)) > cellH) word--;
    const line = word >= LINE_WORD ? lineFor(word) : 0;
    if (!line) {
      word = widest;
      while (word >= MIN_WORD && need(word, 0) > cellH) word--;
      if (word < MIN_WORD) return null;
    }
    // few tiles: do not stretch a card to the whole window
    const cardH = Math.min(cellH, Math.ceil(need(word, line) * 1.8));
    return { cols, rows, cardH, word, name: nameFor(word), line, scroll: false, shapeOff: Math.abs(Math.log(cardW / cardH / 2.2)) };
  }

  // grid(n, width, height) -> { cols, rows, cardH, word, name, line, scroll }
  // width, height: clientWidth / clientHeight of .wall-grid (its padding included). line 0 = no room for the line.
  function grid(n, width, height) {
    const count = Math.max(1, Math.floor(n) || 1);
    const W = Math.max(0, width - 2 * M.pad);
    const H = Math.max(0, height - 2 * M.pad);
    const cap = Math.floor(Math.min(width / 15, height / 8.5));

    const all = [];
    for (let cols = 1; cols <= count; cols++) {
      const c = fit(count, cols, W, H, cap);
      if (c) all.push(c);
    }
    if (all.length) {
      // a grid that keeps the line beats a larger word without it
      const lined = all.filter((c) => c.line);
      const pool = lined.length ? lined : all;
      const best = Math.max(...pool.map((c) => c.word));
      // among nearly the largest type, the best card shape
      const near = pool.filter((c) => c.word >= best * 0.95);
      near.sort((a, b) => a.shapeOff - b.shapeOff || b.word - a.word);
      const { shapeOff, ...out } = near[0];
      return out;
    }

    // small window: minimum sizes and scroll
    const inner = Math.max(0, W - M.scrollbar);
    const minCard = Math.ceil(PER_WORD * MIN_WORD + 2 * M.border);
    const cols = Math.max(1, Math.min(count, Math.floor((inner + M.gap) / (minCard + M.gap))));
    // narrower than one minimum card: the word still has to fit
    const word = Math.max(1, Math.min(MIN_WORD, Math.floor((cardWidth(inner, cols) - 2 * M.border) / PER_WORD)));
    return { cols, rows: Math.ceil(count / cols), cardH: need(word, 0), word, name: nameFor(word), line: 0, scroll: true };
  }

  const api = { grid, METRICS: M };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.wallLayout = api;
})(this);
