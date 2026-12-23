// SPDX-License-Identifier: Apache-2.0
// Before and after: image comparison. Owner: the image part. See w1/proof-contract.md.
// Pictures are only ever data: URLs on an <img> (an SVG included), so nothing inside one can run or load anything.
(function () {
  'use strict';
  const FULL = 40e6; // above this many pixels the comparison is made on a reduced copy
  const HUGE = 100e6; // above this a picture is not drawn at all
  const TILE_W = 1024;
  const TILE_H = 512;
  const MAX_BOXES = 10;
  const STRONG = 16; // in JPEG and WebP, boxes follow the clearly different pixels when there are any (re-saving noise is faint)

  const pause = () => new Promise((resolve) => { // not a timer: a hidden window slows those down
    const c = new MessageChannel();
    c.port1.onmessage = () => { c.port1.close(); resolve(); };
    c.port2.postMessage(0);
  });
  const size = (p) => `${p.w}×${p.h}`;

  function load(file) {
    return new Promise((resolve) => {
      if (!file || typeof file.base64 !== 'string' || !/^image\/[\w.+-]+$/.test(file.mime)) return resolve(null);
      const img = new Image();
      const url = `data:${file.mime};base64,${file.base64}`;
      img.onload = () => resolve({ url, img, w: img.naturalWidth || 300, h: img.naturalHeight || 150 }); // an SVG may give no size
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  const lossy = (file) => file.mime === 'image/jpeg' || file.mime === 'image/webp';

  // A GIF or an animated SVG, or a PNG or WebP with more than one frame: only the first frame can be compared.
  function moves(file) {
    if (!file) return false;
    if (file.mime === 'image/gif') return true;
    if (file.mime === 'image/svg+xml') { try { return /<animate|<set\b|@keyframes/i.test(atob(file.base64)); } catch { return false; } }
    const mark = { 'image/png': 'acTL', 'image/webp': 'ANIM' }[file.mime];
    if (!mark) return false;
    try { return atob(file.base64).includes(mark); } catch { return false; }
  }

  // Two grids of cells, each cell holding the tight extent of its differing pixels: any difference, and clear ones.
  async function diff(a, b, noisy) {
    const ow = Math.min(a.w, b.w);
    const oh = Math.min(a.h, b.h);
    const scale = ow * oh > FULL ? Math.sqrt(FULL / (ow * oh)) : 1;
    const w = Math.max(1, Math.floor(ow * scale));
    const h = Math.max(1, Math.floor(oh * scale));
    const cell = Math.max(8, Math.ceil(Math.max(w, h) / 128));
    const cols = Math.ceil(w / cell);
    const rows = Math.ceil(h / cell);
    const any = new Array(cols * rows);
    const strong = new Array(cols * rows);
    const mark = (grid, i, x, y) => {
      const c = grid[i];
      if (!c) grid[i] = [x, y, x + 1, y + 1];
      else { if (x < c[0]) c[0] = x; if (y < c[1]) c[1] = y; if (x >= c[2]) c[2] = x + 1; if (y >= c[3]) c[3] = y + 1; }
    };
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(TILE_W, w);
    canvas.height = Math.min(TILE_H, h);
    const g = canvas.getContext('2d', { willReadFrequently: true });
    const pixels = (p, tx, ty, tw, th) => {
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.drawImage(p.img, -tx, -ty, p.w * (w / ow), p.h * (h / oh));
      return g.getImageData(0, 0, tw, th).data;
    };
    let rested = performance.now();
    for (let ty = 0; ty < h; ty += TILE_H) {
      for (let tx = 0; tx < w; tx += TILE_W) {
        const tw = Math.min(TILE_W, w - tx);
        const th = Math.min(TILE_H, h - ty);
        const p = pixels(a, tx, ty, tw, th);
        const q = pixels(b, tx, ty, tw, th);
        for (let y = 0, i = 0; y < th; y++) {
          for (let x = 0; x < tw; x++, i += 4) {
            const pa = p[i + 3];
            const qa = q[i + 3];
            if (p[i] === q[i] && p[i + 1] === q[i + 1] && p[i + 2] === q[i + 2] && pa === qa) continue;
            // weighted by alpha: colour nobody can see does not count
            const d = Math.max(Math.abs(pa - qa), Math.abs(p[i] * pa - q[i] * qa) / 255,
              Math.abs(p[i + 1] * pa - q[i + 1] * qa) / 255, Math.abs(p[i + 2] * pa - q[i + 2] * qa) / 255);
            if (!d) continue;
            const c = Math.floor((ty + y) / cell) * cols + Math.floor((tx + x) / cell);
            mark(any, c, tx + x, ty + y);
            if (d > STRONG) mark(strong, c, tx + x, ty + y);
          }
        }
        if (performance.now() - rested > 40) { await pause(); rested = performance.now(); }
      }
    }
    const grid = noisy && strong.some(Boolean) ? strong : any;
    const cells = merge(grid, cols, rows);
    const faint = grid === strong && any.some((c) => c && !cells.some((r) => c[0] >= r[0] && c[1] >= r[1] && c[2] <= r[2] && c[3] <= r[3]));
    const boxes = cells.map((r) => [r[0] * (ow / w), r[1] * (oh / h), r[2] * (ow / w), r[3] * (oh / h)]);
    return { boxes, faint, reduced: scale < 1 };
  }

  const join = (r, c) => { r[0] = Math.min(r[0], c[0]); r[1] = Math.min(r[1], c[1]); r[2] = Math.max(r[2], c[2]); r[3] = Math.max(r[3], c[3]); };

  // Neighbouring cells become one box; while there are too many boxes, look at coarser blocks of cells.
  function merge(grid, cols, rows) {
    for (let step = 1; ; step *= 2) {
      const bw = Math.ceil(cols / step);
      const bh = Math.ceil(rows / step);
      const blocks = new Array(bw * bh);
      grid.forEach((c, i) => {
        const k = Math.floor(Math.floor(i / cols) / step) * bw + Math.floor((i % cols) / step);
        if (!blocks[k]) blocks[k] = c.slice(); else join(blocks[k], c);
      });
      const boxes = [];
      for (let k = 0; k < blocks.length; k++) {
        if (!blocks[k]) continue;
        const box = blocks[k].slice();
        const todo = [k];
        blocks[k] = undefined;
        while (todo.length) {
          const at = todo.pop();
          const x = at % bw;
          const y = Math.floor(at / bw);
          for (let ny = Math.max(0, y - 1); ny <= Math.min(bh - 1, y + 1); ny++) {
            for (let nx = Math.max(0, x - 1); nx <= Math.min(bw - 1, x + 1); nx++) {
              const n = ny * bw + nx;
              if (!blocks[n]) continue;
              join(box, blocks[n]);
              blocks[n] = undefined;
              todo.push(n);
            }
          }
        }
        boxes.push(box);
      }
      if (boxes.length > MAX_BOXES && (bw > 1 || bh > 1)) continue;
      for (let i = 0; i < boxes.length; i++) { // boxes that overlap read as one
        for (let j = i + 1; j < boxes.length; j++) {
          const [p, q] = [boxes[i], boxes[j]];
          if (p[0] <= q[2] && q[0] <= p[2] && p[1] <= q[3] && q[1] <= p[3]) { join(p, q); boxes.splice(j, 1); i = -1; break; }
        }
      }
      return boxes;
    }
  }

  function side(h, row, label) {
    const col = h('div', 'pi-side');
    const head = h('div', 'pi-label', label);
    const body = h('div', 'pi-body');
    body.append(h('div', 'pi-say', 'Loading…'));
    col.append(head, body);
    row.append(col);
    return { head, body, label };
  }

  function show(h, s, pic, boxes) {
    s.body.textContent = '';
    if (!pic) return void s.body.append(h('div', 'pi-say', `The ${s.label} picture cannot be opened. The file may be damaged or not a picture.`));
    s.head.textContent = `${s.label} · ${size(pic)}`;
    if (pic.w * pic.h > HUGE) return void s.body.append(h('div', 'pi-say', `The ${s.label} picture is too large to show here (${size(pic)}).`));
    const frame = h('div', 'pi-frame'); // exactly the box of the picture, so percentages land on its pixels
    const tall = pic.w / pic.h < 0.4; // a long page capture stays readable and scrolls
    frame.style.width = tall ? `min(${pic.w}px, 100%)` : `min(${pic.w}px, 100%, ${(70 * pic.w / pic.h).toFixed(2)}vh)`;
    frame.style.aspectRatio = `${pic.w} / ${pic.h}`;
    const img = h('img', 'pi-img');
    img.alt = `${s.label} picture`;
    img.src = pic.url;
    frame.append(img);
    for (const [x0, y0, x1, y1] of boxes) {
      const [r, b] = [Math.min(x1, pic.w), Math.min(y1, pic.h)];
      if (r <= x0 || b <= y0) continue; // this part is not in this picture
      const m = h('div', 'pi-box');
      m.style.left = `${(x0 + r) / 2 / pic.w * 100}%`;
      m.style.top = `${(y0 + b) / 2 / pic.h * 100}%`;
      m.style.width = `max(calc(${(r - x0) / pic.w * 100}% + 8px), 16px)`;
      m.style.height = `max(calc(${(b - y0) / pic.h * 100}% + 8px), 16px)`;
      frame.append(m);
    }
    s.body.append(frame);
  }

  async function compare(a, b, before, after) {
    const same = !!before && !!after && before.base64 === after.base64;
    const out = (changed, summary, boxes = []) => ({ changed, regions: boxes.length, summary, boxes });
    if (!a || !b) {
      if (same) return out(false, 'Nothing changed, but this picture cannot be opened.');
      const which = !a && !b ? 'Neither picture' : `The ${a ? 'After' : 'Before'} picture`;
      return out(true, `${which} could ${!a && !b ? '' : 'not '}be opened, so the two could not be compared.`);
    }
    if (same) return out(false, 'Nothing changed.');
    const resized = a.w !== b.w || a.h !== b.h;
    const sizes = `The size changed from ${size(a)} to ${size(b)}`;
    if (a.w * a.h > HUGE || b.w * b.h > HUGE) return out(true, resized ? `${sizes}; the pictures are too large to compare.` : 'The file changed; the pictures are too large to compare.');
    let found;
    try { found = await diff(a, b, lossy(before) || lossy(after)); } catch { return out(true, resized ? `${sizes}; the pictures could not be compared.` : 'The file changed, but the pictures could not be compared.'); }
    const boxes = found.boxes;
    if (resized) { // the part only one of them has
      const [ow, oh, w, h] = [Math.min(a.w, b.w), Math.min(a.h, b.h), Math.max(a.w, b.w), Math.max(a.h, b.h)];
      if (w > ow) boxes.push([ow, 0, w, h]);
      if (h > oh) boxes.push([0, oh, ow, h]);
    }
    const first = moves(before) || moves(after);
    const notes = (first ? ' Only the first frame was compared.' : '')
      + (found.faint ? ' Fainter differences elsewhere are not outlined.' : '')
      + (found.reduced ? ' The pictures are very large and were compared at a reduced size, so small changes may be missed.' : '');
    const n = boxes.length;
    const areas = n === 1 ? '1 area' : `${n} areas`;
    if (resized) return out(true, `${sizes}; ${areas} outlined.${notes}`, boxes);
    if (n) return out(true, `Changed: ${areas} outlined on both pictures.${notes}`, boxes);
    if (first) return out(true, 'The file changed. Only the first frame was compared and it looks the same; later frames may differ.');
    if (found.reduced) return out(true, `The file changed.${first ? ' Only the first frame was compared.' : ''} The pictures are very large and were compared at a reduced size; no difference showed there, but small ones may be missed.`);
    return out(false, 'The file changed, but nothing you can see here did.');
  }

  async function render(container, { before, after, h }) {
    // everything tied to the container is set up before the first wait, so a slower earlier call can only touch detached parts
    container.textContent = '';
    const root = h('div', 'pi-root');
    const bar = h('div', 'pi-bar');
    const row = h('div', 'pi-row');
    root.append(bar, row);
    const sides = [side(h, row, 'Before'), side(h, row, 'After')];
    const button = h('button', 'pi-toggle');
    const word = h('span', '', 'Outlines on');
    button.append(word, h('span', 'kc', 'o'));
    button.type = 'button';
    button.setAttribute('aria-pressed', 'true');
    const toggle = () => {
      const on = !root.classList.toggle('pi-off');
      word.textContent = `Outlines ${on ? 'on' : 'off'}`;
      button.setAttribute('aria-pressed', String(on));
    };
    button.addEventListener('click', toggle);
    if (container.piKey) container.removeEventListener('keydown', container.piKey);
    container.piKey = (e) => {
      if ((e.key !== 'o' && e.key !== 'O') || e.metaKey || e.ctrlKey || e.altKey || !bar.firstChild || !root.isConnected) return;
      e.preventDefault();
      e.stopPropagation();
      toggle();
    };
    container.addEventListener('keydown', container.piKey);
    if (!container.hasAttribute('tabindex')) container.tabIndex = 0;
    container.append(root);

    const [a, b] = await Promise.all([load(before), load(after)]);
    const { changed, regions, summary, boxes } = await compare(a, b, before, after);
    show(h, sides[0], a, boxes);
    show(h, sides[1], b, boxes);
    if (regions) bar.append(button);
    return { changed, regions, summary };
  }

  window.proofImage = { render };
}());
