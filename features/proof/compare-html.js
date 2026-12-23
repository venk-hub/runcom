// SPDX-License-Identifier: Apache-2.0
// Before and after: html comparison. Owner: the html part. See w1/proof-contract.md.
//
// The page is untrusted. Three things keep it from running, loading or navigating, each enough alone for most of it:
//   1. it is parsed with DOMParser (inert) and everything active is taken out before it is shown;
//   2. the frame is sandboxed with allow-same-origin only, NEVER allow-scripts (also stops meta refresh and forms);
//   3. a policy inside the page loads nothing but data: pictures and inline styles.
// What "changed" means is read from the two RENDERED pages (text, computed style, size, place), never from the source.
(function () {
  'use strict';
  const CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";
  const DROP = new Set(['script', 'noscript', 'meta', 'base', 'link', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
    'portal', 'fencedframe', 'template', 'animate', 'animatemotion', 'animatetransform', 'set']);
  const URL_ATTRS = new Set(['src', 'href', 'xlink:href', 'poster', 'background', 'data', 'srcset', 'imagesrcset']);
  const DEAD_ATTRS = new Set(['ping', 'action', 'formaction', 'srcdoc', 'autofocus', 'target', 'http-equiv', 'download', 'manifest', 'autoplay']);
  const MAX_ITEMS = 4000; // blocks compared per page
  const MAX_SOURCE_LCS = 4e6;

  const outsideCss = (css) => /@import|url\(\s*(?!['"]?\s*(data:|#))/i.test(css);
  const fixVh = (css) => css.replace(/(\d*\.?\d+)([sld]?vh)\b/gi, (_, n) => `${Math.round(n * 6)}px`); // the frame is as tall as the page

  // Takes everything active out of a parsed document, noting what a reader would miss.
  function scrub(doc, left) {
    for (const el of [...doc.querySelectorAll('*')]) {
      const tag = el.localName.toLowerCase();
      if (tag === 'script' && !/json/i.test(el.getAttribute('type') || '')) left.scripts = true;
      if ((tag === 'script' && el.hasAttribute('src')) || (tag === 'link' && /stylesheet|icon|preload|import/i.test(el.rel || ''))
        || ((tag === 'iframe' || tag === 'frame') && el.hasAttribute('src')) || ((tag === 'object' || tag === 'embed') && (el.hasAttribute('data') || el.hasAttribute('src')))) left.files = true;
      if (el.hasAttribute('data-proof-own')) continue; // the policy put in below
      if (DROP.has(tag)) { el.remove(); continue; }
      // A form's contents are part of the page as seen; only the form itself goes.
      let node = el;
      if (tag === 'form') {
        node = doc.createElement('div');
        for (const a of el.attributes) { try { node.setAttribute(a.name, a.value); } catch { /* odd name */ } }
        node.append(...el.childNodes); el.replaceWith(node);
      }
      for (const a of [...node.attributes]) {
        const name = a.name.toLowerCase(); const value = a.value.trim();
        const local = value.startsWith('#') || /^data:/i.test(value);
        if (name.startsWith('on')) { left.scripts = true; node.removeAttributeNode(a); }
        else if (DEAD_ATTRS.has(name)) node.removeAttributeNode(a);
        else if (URL_ATTRS.has(name)) {
          if (/^javascript:/i.test(value.replace(/[\u0000- ]/g, ''))) left.scripts = true;
          if (tag === 'a' || tag === 'area') { node.removeAttributeNode(a); node.setAttribute('data-proof-link', ''); }
          else if (!local || name.endsWith('srcset')) { if (value && !/^(javascript|data):/i.test(value)) left.files = true; node.removeAttributeNode(a); }
        } else if (name === 'style') {
          if (outsideCss(value)) left.files = true;
          a.value = fixVh(a.value);
        }
      }
      if (node.localName === 'style') { if (outsideCss(node.textContent)) left.files = true; node.textContent = fixVh(node.textContent); }
    }
  }

  function sanitise(text) {
    const doc = new DOMParser().parseFromString(String(text), 'text/html');
    const left = { scripts: false, files: false };
    for (const el of doc.querySelectorAll('[data-proof-own]')) el.removeAttribute('data-proof-own'); // not the page's to claim
    scrub(doc, left);
    const meta = doc.createElement('meta'); meta.setAttribute('data-proof-own', ''); meta.setAttribute('http-equiv', 'Content-Security-Policy'); meta.setAttribute('content', CSP);
    const base = doc.createElement('style'); // links keep their look without being links; the page's own rules win
    base.textContent = ':where([data-proof-link]){color:LinkText;text-decoration:underline}';
    const still = doc.createElement('style'); // height follows the page; animations jump to their end
    still.textContent = 'html,body{height:auto!important;max-height:none!important}html{overflow:hidden!important}'
      + '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;animation-iteration-count:1!important;transition:none!important;caret-color:transparent!important}';
    doc.head.prepend(meta, base);
    doc.head.append(still);
    return { html: `<!DOCTYPE html>${doc.documentElement.outerHTML}`, ...left };
  }

  // ---- what can be seen ----
  const PROPS = ('display position top right bottom left float z-index order flex-direction justify-content align-items gap '
    + 'margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left '
    + 'color background-color background-image background-position background-size background-repeat '
    + 'border-top-width border-right-width border-bottom-width border-left-width border-top-style border-right-style border-bottom-style border-left-style '
    + 'border-top-color border-right-color border-bottom-color border-left-color border-top-left-radius border-top-right-radius border-bottom-left-radius border-bottom-right-radius '
    + 'box-shadow outline-style outline-width outline-color opacity transform translate rotate scale filter backdrop-filter clip-path mask-image mix-blend-mode '
    + 'font-family font-size font-weight font-style font-variant font-stretch line-height letter-spacing word-spacing text-align text-indent text-transform text-shadow '
    + 'text-decoration-line text-decoration-color text-decoration-style text-overflow white-space vertical-align direction writing-mode '
    + 'list-style-type list-style-position list-style-image overflow-x overflow-y fill stroke stroke-width object-fit -webkit-text-fill-color -webkit-line-clamp accent-color').split(' ');
  // Attributes that draw nothing themselves; what they do through CSS shows in the computed style.
  const SILENT = new Set(['class', 'id', 'style', 'title', 'name', 'lang', 'role', 'tabindex', 'rel', 'for', 'data-proof-link']);
  const styleOf = (cs) => PROPS.map((p) => cs.getPropertyValue(p)).join('|');
  const paints = (cs) => cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.backgroundImage !== 'none' || cs.boxShadow !== 'none'
    || ['Top', 'Right', 'Bottom', 'Left'].some((s) => cs[`border${s}Style`] !== 'none' && parseFloat(cs[`border${s}Width`]) > 0);

  function pseudo(win, el) {
    let out = '';
    for (const which of ['::before', '::after', '::marker']) {
      const cs = win.getComputedStyle(el, which);
      if (which === '::marker') { if (cs.display !== 'none' && win.getComputedStyle(el).display === 'list-item') out += `${which}${cs.content}${cs.color}${cs.fontSize}`; }
      else if (cs.content !== 'none' && cs.content !== 'normal' && cs.display !== 'none') out += `${which}${cs.content}${styleOf(cs)}${cs.width}x${cs.height}`;
    }
    return out;
  }

  function ownAttrs(el) {
    let out = [...el.attributes].filter((a) => !SILENT.has(a.name) && !/^(data-|aria-)/.test(a.name)).map((a) => `${a.name}=${a.value}`).sort().join(';');
    if (el.localName === 'input' || el.localName === 'textarea') out += `;v=${el.value};c=${el.checked}`;
    if (el.localName === 'select') out += `;v=${[...el.selectedOptions].map((o) => o.text).join()}`;
    return out;
  }

  // The visible blocks of a rendered page, in reading order: { el, sig, rect }.
  function blocks(win) {
    const doc = win.document; const items = []; let full = false;
    const seen = (el, cs) => {
      if (cs.display === 'none' || cs.opacity === '0') return false;
      if (cs.display !== 'contents' && !el.checkVisibility()) return false;
      return true;
    };
    const onPage = (r) => r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0;
    const inline = (el) => /^(inline|contents|ruby)/.test(win.getComputedStyle(el).display);
    // Is this end of a text at the edge of a line box (start or end of a block, or next to one)? Space there is not drawn.
    function atEdge(node, side) {
      for (let n = node; n; n = n.parentNode) {
        let next = n[side];
        while (next && (next.nodeType === 8 || (next.nodeType === 3 && !next.data.trim()))) next = next[side];
        if (next) return next.nodeType === 1 && (next.localName === 'br' || !/^(inline|contents|ruby)/.test(win.getComputedStyle(next).display));
        if (!n.parentElement || !inline(n.parentElement)) return true;
      }
      return true;
    }
    // The text as it is drawn: indenting the source changes nothing a reader sees.
    function textOf(node, cs) {
      if (/pre|break-spaces/.test(cs.whiteSpace)) return node.data;
      const parent = node.parentElement;
      if (!node.data.trim() && parent.namespaceURI === 'http://www.w3.org/2000/svg' && !/^(text|tspan|textPath)$/.test(parent.localName)) return '';
      let text = node.data.replace(/[ \t\r\n\f]+/g, ' '); // not \s: a no-break space is drawn
      if (text.startsWith(' ') && atEdge(node, 'previousSibling')) text = text.slice(1);
      if (text.endsWith(' ') && atEdge(node, 'nextSibling')) text = text.slice(0, -1);
      return text;
    }
    const atomic = (el) => el.localName === 'svg' || el.localName === 'select' || el.localName === 'tr';
    const blockLevel = (el, cs) => !/^(inline|ruby|none)/.test(cs.display) || (cs.display !== 'none' && [...el.children].some((c) => blockLevel(c, win.getComputedStyle(c))));
    // Everything inside one block, with places relative to it, so that text added above does not count as a change here.
    function inside(el, cs, origin) {
      const r = el.getBoundingClientRect();
      let sig = `<${el.localName} ${ownAttrs(el)} ${cs.visibility === 'hidden' ? 'hidden' : styleOf(cs) + pseudo(win, el)} ${Math.round(r.left - origin.left)},${Math.round(r.top - origin.top)},${Math.round(r.width)}x${Math.round(r.height)}>`;
      if (el.localName === 'textarea' || el.localName === 'select') return sig;
      for (const node of el.childNodes) {
        if (node.nodeType === 3) { if (cs.visibility !== 'hidden') sig += textOf(node, cs); }
        else if (node.nodeType === 1) { const c = win.getComputedStyle(node); if (seen(node, c)) sig += inside(node, c, origin); }
      }
      return `${sig}</>`;
    }
    function add(el, sig, rect) {
      if (items.length >= MAX_ITEMS) { full = true; return; }
      items.push({ el, sig: `${Math.round(rect.left)},${Math.round(rect.width)}x${Math.round(rect.height)} ${sig}`, rect });
    }
    function walk(el) {
      if (full) return;
      const cs = win.getComputedStyle(el);
      if (!seen(el, cs)) return;
      const kids = [...el.children].map((c) => [c, win.getComputedStyle(c)]);
      const deeper = !atomic(el) && (el === doc.body || el === doc.documentElement || kids.some(([c, s]) => blockLevel(c, s)));
      let rect = el.getBoundingClientRect();
      if (!deeper) {
        if (cs.display === 'contents') { const range = doc.createRange(); range.selectNodeContents(el); rect = range.getBoundingClientRect(); }
        if (onPage(rect)) add(el, inside(el, cs, rect), rect);
        return;
      }
      // a box that only holds other boxes is a block of its own when it paints something
      if (cs.visibility !== 'hidden' && onPage(rect) && (paints(cs) || pseudo(win, el).includes('::before') || pseudo(win, el).includes('::after'))) {
        const root = el === doc.body || el === doc.documentElement; // their height is their contents'
        items.push({ el, rect, sig: `box ${el.localName} ${styleOf(cs)} ${pseudo(win, el)} ${root ? '' : Math.round(rect.width)}` });
      }
      for (const node of el.childNodes) {
        if (node.nodeType === 1) walk(node);
        else if (node.nodeType === 3 && node.data.trim() && cs.visibility !== 'hidden') {
          const range = doc.createRange(); range.selectNodeContents(node);
          const r = range.getBoundingClientRect();
          if (onPage(r)) add(range, `text ${textOf(node, cs)} ${styleOf(cs)}`, r);
        }
      }
    }
    walk(doc.documentElement);
    return { items, full };
  }

  // Longest common run of equal blocks; what is left over is grouped into hunks { a: [...], b: [...] }.
  function diff(a, b) {
    let start = 0; let endA = a.length; let endB = b.length;
    while (start < endA && start < endB && a[start].sig === b[start].sig) start++;
    while (endA > start && endB > start && a[endA - 1].sig === b[endB - 1].sig) { endA--; endB--; }
    const x = a.slice(start, endA); const y = b.slice(start, endB);
    if (!x.length && !y.length) return [];
    if (x.length * y.length > MAX_SOURCE_LCS) return [{ a: x, b: y }];
    const w = y.length + 1; const len = new Uint16Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) len[i * w + j] = x[i].sig === y[j].sig ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
    const hunks = []; let hunk = null; let i = 0; let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i].sig === y[j].sig) { hunk = null; i++; j++; continue; }
      if (!hunk) { hunk = { a: [], b: [] }; hunks.push(hunk); }
      if (j >= y.length || (i < x.length && len[(i + 1) * w + j] >= len[i * w + j + 1])) hunk.a.push(x[i++]);
      else hunk.b.push(y[j++]);
    }
    return hunks;
  }

  // Same blocks in the same order can still sit somewhere else (an empty gap grew): the first one that moved.
  function moved(a, b) {
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i].rect.top - b[i].rect.top) > 1) return [{ a: [a[i]], b: [b[i]] }];
    return [];
  }

  function load(frame, html) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 8000);
      frame.onload = () => {
        const doc = frame.contentDocument;
        if (!doc || !frame.srcdoc || doc.URL !== 'about:srcdoc') return;
        clearTimeout(timer);
        // markup can read differently the second time it is parsed, so what actually arrived is cleaned too
        scrub(doc, { scripts: false, files: false });
        resolve(true);
      };
      frame.srcdoc = html;
    });
  }

  // As tall (and wide) as the page, so that the box around it does the scrolling and the outlines scroll with it.
  function fit(side) {
    const { frame, sheet } = side; const doc = frame.contentDocument;
    sheet.style.width = ''; frame.style.height = '0px';
    const root = doc.documentElement;
    const height = Math.max(root.scrollHeight, doc.body ? doc.body.scrollHeight : 0, 1);
    const width = Math.max(root.scrollWidth, doc.body ? doc.body.scrollWidth : 0);
    if (width > frame.clientWidth + 1) sheet.style.width = `${width}px`;
    frame.style.height = `${height}px`;
  }

  function together(x, y) {
    const expect = new WeakMap();
    for (const [from, to] of [[x, y], [y, x]]) {
      from.addEventListener('scroll', () => {
        const e = expect.get(from); expect.delete(from);
        if (e && Math.abs(e[0] - from.scrollTop) < 2 && Math.abs(e[1] - from.scrollLeft) < 2) return;
        const top = to.scrollTop; const left = to.scrollLeft;
        to.scrollTop = from.scrollTop; to.scrollLeft = from.scrollLeft;
        if (to.scrollTop !== top || to.scrollLeft !== left) expect.set(to, [to.scrollTop, to.scrollLeft]);
      }, { passive: true });
    }
  }

  const count = (n) => `${n} ${n === 1 ? 'block' : 'blocks'}`;
  function sentence(hunks) {
    let changed = 0; let added = 0; let removed = 0;
    for (const { a, b } of hunks) {
      const both = Math.min(a.length, b.length);
      changed += both; added += b.length - both; removed += a.length - both;
    }
    const parts = [[changed, 'changed'], [added, 'added'], [removed, 'removed']].filter(([n]) => n);
    return { regions: changed + added + removed, text: parts.map(([n, w], i) => `${i ? n : count(n)} ${w}`).join(', ') };
  }

  async function render(container, { before, after, h }) {
    container.proofHtmlStop?.();
    const root = h('div', 'ph-root');
    const sides = [['Before', before], ['After', after]].map(([label, data]) => {
      const col = h('div', 'ph-col'); const scroll = h('div', 'ph-scroll'); const sheet = h('div', 'ph-sheet');
      const frame = h('iframe', 'ph-frame'); const marks = h('div', 'ph-marks');
      frame.setAttribute('sandbox', 'allow-same-origin'); frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.tabIndex = -1; frame.title = `${label} (preview)`;
      scroll.tabIndex = 0; scroll.setAttribute('aria-label', label);
      sheet.append(frame, marks); scroll.append(sheet); col.append(h('div', 'ph-label', label), scroll); root.append(col);
      return { text: String(data?.text ?? ''), scroll, sheet, frame, marks, page: sanitise(data?.text ?? '') };
    });
    container.replaceChildren(root);
    const [a, b] = sides;
    const loaded = await Promise.all(sides.map((s) => load(s.frame, s.page.html)));
    together(a.scroll, b.scroll);

    function compare() {
      for (const s of sides) { s.marks.replaceChildren(); fit(s); }
      const [x, y] = sides.map((s) => blocks(s.frame.contentWindow));
      let hunks = diff(x.items, y.items);
      if (!hunks.length && x.items.length === y.items.length) hunks = moved(x.items, y.items);
      hunks.forEach((hunk) => [hunk.a, hunk.b].forEach((list, i) => {
        for (const item of list) {
          const r = item.el.getBoundingClientRect(); // a box or a text range
          const mark = h('div', 'ph-mark');
          Object.assign(mark.style, { left: `${Math.max(0, r.left - 2)}px`, top: `${Math.max(0, r.top - 2)}px`, width: `${r.width + 4}px`, height: `${r.height + 4}px` });
          sides[i].marks.append(mark);
        }
      }));
      return { hunks, full: x.full || y.full };
    }

    const out = [a.page.scripts || b.page.scripts ? 'scripts' : '', a.page.files || b.page.files ? 'separate files' : ''].filter(Boolean);
    const note = out.length ? ` The preview leaves out ${out.join(' and ')}, so the real page may differ.` : '';
    // one sentence: the note is joined on
    const say = (s) => (note ? `${s.replace(/\.$/, '')}; the preview leaves out ${out.join(' and ')}, so the real page may differ.` : s);

    if (!loaded[0] || !loaded[1]) {
      root.classList.add('ph-failed');
      const same = a.text === b.text;
      return { changed: same ? false : true, regions: 0, summary: say(same ? 'Nothing changed, and the preview could not be shown.' : 'The file changed, but the preview could not be shown.') };
    }
    const { hunks, full } = compare();
    let width = root.clientWidth; let pending = 0;
    const watch = new ResizeObserver(() => {
      if (Math.abs(root.clientWidth - width) < 1) return;
      width = root.clientWidth; clearTimeout(pending); pending = setTimeout(() => { if (root.isConnected) compare(); }, 120);
    });
    watch.observe(root);
    container.proofHtmlStop = () => { watch.disconnect(); clearTimeout(pending); };

    const first = hunks[0];
    if (first) { // open on the first change
      const tops = [...first.a, ...first.b].map((item) => item.rect.top);
      const top = Math.max(0, Math.min(...tops) - 90);
      a.scroll.scrollTop = top; b.scroll.scrollTop = top;
    }
    const { regions, text } = sentence(hunks);
    if (a.text === b.text) return { changed: false, regions: 0, summary: say('Nothing changed.') };
    if (regions) return { changed: true, regions, summary: say(`${text}${full ? ' (the page is very long, so only its first part was compared)' : ''}.`) };
    if (full) return { changed: true, regions: 0, summary: say('The file changed; the page is too long to check all of it, and no difference was found in the first part.') };
    return { changed: false, regions: 0, summary: say('The file changed, but nothing you can see here did.') };
  }

  window.proofHtml = { render };
}());
