// SPDX-License-Identifier: Apache-2.0
// The "rich" view (files-contract.md): Markdown rendered, pictures fitted, and a card for what is not shown as text.
// A file is never turned into HTML: elements are made one by one and its words go in as textContent. No id, class or
// href comes from the file. The only pictures are data: URLs, so nothing is fetched from the network.
'use strict';
(function () {
  const RENDER_MAX = 400000; // characters of Markdown shown rendered; "Source" has the rest
  const INLINE_MAX = 20000; // a longer paragraph is shown as plain words
  const DEPTH = 12;
  const PICTURES = 100;
  const PICTURE_CHARS = 30e6;

  // ----- Markdown to blocks -----
  const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
  const HEADING = /^ {0,3}(#{1,6})(?:[ \t]|$)/;
  const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])( +|$)/;
  const QUOTE = /^ {0,3}> ?/;
  // [label]: url "title", and nothing else on the line: a sentence or a footnote of that shape stays words
  const DEF = /^ {0,3}\[(?!\^)([^\]\[]{1,200})\]:[ \t]*<?([^ \t>]{1,2000})>?(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?$/;
  // ```one line``` is a code span, not the start of a fence
  const fenceAt = (l) => { const m = FENCE.exec(l); return m && !(m[1][0] === '`' && m[2].includes('`')) ? m : null; };
  const isRule = (l) => /^(-{3,}|\*{3,}|_{3,})$/.test(l.replace(/[ \t]/g, '')) && !/^ {4}/.test(l);
  const blank = (l) => !/\S/.test(l);
  const indentOf = (l) => l.length - l.trimStart().length;

  function cells(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    const out = [];
    let cell = '';
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\' && s[i + 1] === '|') { cell += '|'; i++; } else if (s[i] === '|') { out.push(cell.trim()); cell = ''; } else cell += s[i];
    }
    if (cell.trim()) out.push(cell.trim());
    return out;
  }
  const isDivider = (l) => l !== undefined && l.includes('-') && l.includes('|') && cells(l).every((c) => /^:?-+:?$/.test(c));
  const startsBlock = (l, next) => fenceAt(l) || HEADING.test(l) || QUOTE.test(l) || ITEM.test(l) || isRule(l) || /^ {0,3}<!--/.test(l) || (l.includes('|') && isDivider(next));

  function blocks(lines, refs, depth) {
    const out = [];
    if (depth > DEPTH) return [{ t: 'p', text: lines.join('\n'), plain: true }];
    let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      let m;
      if (blank(l)) { i++; continue; }
      if (/^ {0,3}<!--/.test(l)) { // a comment is not shown
        let j = i;
        while (j < lines.length && !lines[j].includes('-->')) j++;
        const rest = j < lines.length ? lines[j].slice(lines[j].indexOf('-->') + 3) : '';
        if (!blank(rest)) out.push({ t: 'p', text: rest });
        i = j + 1;
        continue;
      }
      if ((m = fenceAt(l))) {
        const mark = m[1], pad = indentOf(l), body = [];
        for (i++; i < lines.length; i++) {
          const end = lines[i].trim();
          if (indentOf(lines[i]) < 4 && end.startsWith(mark) && end === mark[0].repeat(end.length)) break;
          body.push(lines[i].slice(Math.min(pad, indentOf(lines[i]))));
        }
        i++;
        out.push({ t: 'code', text: body.join('\n') });
        continue;
      }
      if ((m = HEADING.exec(l))) {
        let text = l.slice(m[0].length).trim();
        let end = text.length;
        while (end && text[end - 1] === '#') end--;
        if (end < text.length && (!end || text[end - 1] === ' ')) text = text.slice(0, end).trim();
        out.push({ t: 'h', level: m[1].length, text });
        i++;
        continue;
      }
      if (isRule(l)) { out.push({ t: 'hr' }); i++; continue; }
      if (QUOTE.test(l)) {
        const body = [];
        while (i < lines.length && !blank(lines[i]) && (QUOTE.test(lines[i]) || !startsBlock(lines[i], lines[i + 1]))) body.push(lines[i++].replace(QUOTE, ''));
        out.push({ t: 'quote', blocks: blocks(body, refs, depth + 1) });
        continue;
      }
      if ((m = ITEM.exec(l))) {
        const ordered = /\d/.test(m[2]);
        const list = { t: 'list', ordered, start: ordered ? parseInt(m[2], 10) : 1, items: [], loose: false };
        while (i < lines.length && (m = ITEM.exec(lines[i])) && /\d/.test(m[2]) === ordered && !isRule(lines[i])) {
          const width = m[1].length + m[2].length + (m[3].length > 4 || !m[3].length ? 1 : m[3].length);
          const body = [lines[i].slice(width)];
          i++;
          while (i < lines.length) {
            if (blank(lines[i])) {
              let j = i;
              while (j < lines.length && blank(lines[j])) j++;
              if (j < lines.length && indentOf(lines[j]) >= width) { list.loose = true; while (i < j) { body.push(''); i++; } continue; }
              if (j < lines.length && ITEM.test(lines[j])) { list.loose = true; i = j; }
              break;
            }
            if (indentOf(lines[i]) >= width) body.push(lines[i++].slice(width));
            else if (!startsBlock(lines[i], lines[i + 1]) && !blank(body[body.length - 1])) body.push(lines[i++].trimStart());
            else break;
          }
          let check = null;
          const box = /^\[([ xX])\](?: |$)/.exec(body[0]);
          if (box) { check = box[1] !== ' '; body[0] = body[0].slice(box[0].length); }
          list.items.push({ check, blocks: blocks(body, refs, depth + 1) });
        }
        out.push(list);
        continue;
      }
      if (l.includes('|') && isDivider(lines[i + 1])) {
        const head = cells(l);
        const align = cells(lines[i + 1]).map((c) => (c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : ''));
        const rows = [];
        for (i += 2; i < lines.length && !blank(lines[i]) && lines[i].includes('|'); i++) rows.push(cells(lines[i]).slice(0, head.length));
        out.push({ t: 'table', head, align, rows });
        continue;
      }
      if (indentOf(l) >= 4) {
        const body = [];
        while (i < lines.length && (indentOf(lines[i]) >= 4 || blank(lines[i]))) body.push(lines[i++].slice(4));
        while (body.length && blank(body[body.length - 1])) body.pop();
        out.push({ t: 'code', text: body.join('\n') });
        continue;
      }
      if ((m = DEF.exec(l.trimEnd()))) { const key = m[1].toLowerCase(); if (!refs.has(key)) refs.set(key, m[2]); i++; continue; }
      const para = [l.trimStart()];
      let level = 0;
      for (i++; i < lines.length && !blank(lines[i]); i++) {
        const under = /^ {0,3}(=+|-+)[ \t]*$/.exec(lines[i]);
        if (under) { level = under[1][0] === '=' ? 1 : 2; i++; break; }
        if (startsBlock(lines[i], lines[i + 1])) break;
        para.push(lines[i].trimStart());
      }
      out.push(level ? { t: 'h', level, text: para.join(' ').trim() } : { t: 'p', text: para.join('\n') });
    }
    return out;
  }

  // Markdown text -> { blocks, refs, cut }
  function parse(source) {
    let text = String(source).replace(/\r\n?/g, '\n');
    const cut = text.length > RENDER_MAX;
    if (cut) { const at = text.lastIndexOf('\n', RENDER_MAX); text = text.slice(0, at > 0 ? at : RENDER_MAX); }
    const lines = text.split('\n').map((l) => l.replace(/^[ \t]+/, (s) => s.replace(/\t/g, '    ')));
    const refs = new Map();
    const front = [];
    if (lines[0] === '---') {
      const end = lines.indexOf('---', 1);
      if (end > 0 && end < 100) front.push({ t: 'code', text: lines.splice(0, end + 1).slice(1, -1).join('\n') });
    }
    return { blocks: front.concat(blocks(lines, refs, 0)), refs, cut };
  }

  // ----- inline: a paragraph's text -> strings and { t, kids, href, src, alt } -----
  const TAG = /<\/?(?:p|div|br|span|a|b|i|u|em|strong|sub|sup|kbd|center|details|summary|h[1-6]|img|picture|source|table|thead|tbody|tr|td|th|ul|ol|li|del|ins|s|small|figure|figcaption)(?=[\s/>])[^<>]{0,2000}>/iy;
  const URL_AT = /https?:\/\/[^\s<>"'`]+/iy;
  const word = (c) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
  const attr = (tag, name) => { const m = new RegExp(`\\s${name}\\s*=\\s*("[^"]*"|'[^']*'|[^\\s>]+)`, 'i').exec(tag); return m ? m[1].replace(/^["']|["']$/g, '') : ''; };

  const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', mdash: '—', ndash: '–', hellip: '…', rarr: '→', larr: '←', times: '×', middot: '·', bull: '•' };
  const ENTITY = /&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,6});/iy;
  function entity(name) {
    if (name[0] !== '#') return Object.hasOwn(NAMED, name) ? NAMED[name] : null;
    const n = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : null;
  }
  // The text with the insides of its code spans blanked, so that a * or _ there closes nothing.
  function masked(s) {
    if (!s.includes('`')) return s;
    const runs = [...s.matchAll(/`+/g)];
    const later = new Map(); // length -> the runs of that length, last first
    for (let k = runs.length - 1; k >= 0; k--) { const n = runs[k][0].length; if (!later.has(n)) later.set(n, []); later.get(n).push(runs[k].index); }
    let out = '', done = 0;
    for (const r of runs) {
      const same = later.get(r[0].length);
      while (same.length && same[same.length - 1] <= r.index) same.pop();
      if (r.index < done || !same.length) continue;
      const end = same[same.length - 1];
      out += s.slice(done, r.index + r[0].length) + 'x'.repeat(end - r.index - r[0].length);
      done = end;
    }
    return out + s.slice(done);
  }

  function inline(s, refs = new Map(), depth = 0) {
    if (s.length > INLINE_MAX || depth > 8) return [s];
    const match = new Map(); // "[" -> its "]"
    const open = [];
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\') i++;
      else if (s[i] === '[') open.push(i);
      else if (s[i] === ']' && open.length) match.set(open.pop(), i);
    }
    const plain = masked(s);
    const none = new Set(); // closers already looked for and not found
    const out = [];
    let buf = '';
    const flush = () => { if (buf) out.push(buf); buf = ''; };
    const push = (node) => { flush(); out.push(node); };
    const run = (i) => { let n = 1; while (s[i + n] === s[i]) n++; return n; };
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === '\\') {
        if (s[i + 1] === '\n') { push({ t: 'br' }); i += 2; continue; }
        if (/[!-/:-@[-`{-~]/.test(s[i + 1] || '')) { buf += s[i + 1]; i += 2; continue; }
      } else if (c === '\n') {
        const hard = buf.endsWith('  ');
        buf = buf.trimEnd();
        if (hard) push({ t: 'br' }); else buf += '\n';
        i++;
        continue;
      } else if (c === '`') {
        const n = run(i);
        let end = -1;
        for (let j = i + n; !none.has(`\`${n}`) && (j = s.indexOf('`', j)) >= 0;) { const k = run(j); if (k === n) { end = j; break; } j += k; }
        if (end >= 0) {
          let code = s.slice(i + n, end).replace(/\n/g, ' ');
          if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ')) code = code.slice(1, -1);
          push({ t: 'code', text: code });
          i = end + n;
        } else { none.add(`\`${n}`); buf += s.slice(i, i + n); i += n; }
        continue;
      } else if (c === '[' || (c === '!' && s[i + 1] === '[')) {
        const image = c === '!';
        const from = image ? i + 1 : i;
        const to = match.get(from);
        if (to !== undefined) {
          const label = s.slice(from + 1, to);
          let url = null, end = to + 1;
          if (s[to + 1] === '(') {
            let level = 0;
            for (let j = to + 1; j < s.length && j < to + 2100; j++) {
              if (s[j] === '\\') j++;
              else if (s[j] === '(') level++;
              else if (s[j] === ')' && !--level) {
                const inside = s.slice(to + 2, j).trim();
                url = inside.startsWith('<') ? inside.slice(1, inside.indexOf('>')) : inside.split(/\s/)[0];
                end = j + 1;
                break;
              }
            }
          } else if (refs.size) {
            let key = label;
            if (s[to + 1] === '[' && match.has(to + 1)) { key = s.slice(to + 2, match.get(to + 1)) || label; end = match.get(to + 1) + 1; }
            url = refs.get(key.toLowerCase()) ?? null;
          }
          if (url !== null) {
            push(image ? { t: 'img', src: url, alt: label } : { t: 'a', href: url, kids: inline(label, refs, depth + 1) });
            i = end;
            continue;
          }
        }
      } else if (c === '&') {
        ENTITY.lastIndex = i;
        const m = ENTITY.exec(s);
        const char = m && entity(m[1]);
        if (char) { buf += char; i = ENTITY.lastIndex; continue; }
      } else if (c === '<') {
        if (s.startsWith('<!--', i)) {
          const end = none.has('-->') ? -1 : s.indexOf('-->', i + 4);
          if (end >= 0) { i = end + 3; continue; }
          none.add('-->');
        }
        const auto = /<((?:https?|mailto):[^\s<>]{1,2000})>/iy;
        auto.lastIndex = i;
        const a = auto.exec(s);
        if (a) { push({ t: 'a', href: a[1], kids: [a[1]] }); i = auto.lastIndex; continue; }
        TAG.lastIndex = i;
        const tag = TAG.exec(s);
        if (tag) { // the few layout tags READMEs use: dropped, except a picture and a line break
          if (/^<img/i.test(tag[0])) push({ t: 'img', src: attr(tag[0], 'src'), alt: attr(tag[0], 'alt') });
          else if (/^<br/i.test(tag[0]) || /^<\/(tr|li)\b/i.test(tag[0])) push({ t: 'br' }); // rows and items stay apart
          else if (/^<\/t[dh]\b/i.test(tag[0])) buf += ' ';
          i += tag[0].length;
          continue;
        }
      } else if (c === '*' || c === '_' || c === '~') {
        const n = run(i);
        const mark = s.slice(i, i + n);
        const usable = c === '~' ? n === 2 : n <= 3;
        if (usable && s[i + n] !== undefined && !/\s/.test(s[i + n]) && !(c === '_' && word(s[i - 1]))) {
          let end = -1;
          for (let j = i + n; !none.has(mark) && (j = plain.indexOf(mark, j)) >= 0;) {
            let k = n;
            while (s[j + k] === c) k++;
            if (k === n && s[j - 1] !== c && !/\s/.test(s[j - 1]) && s[j - 1] !== '\\' && !(c === '_' && word(s[j + n]))) { end = j; break; }
            j += k;
          }
          if (end >= 0) {
            const kids = inline(s.slice(i + n, end), refs, depth + 1);
            if (c === '~') push({ t: 'del', kids });
            else push(n === 1 ? { t: 'em', kids } : n === 2 ? { t: 'strong', kids } : { t: 'strong', kids: [{ t: 'em', kids }] });
            i = end + n;
            continue;
          }
          none.add(mark);
        }
        buf += mark;
        i += n;
        continue;
      } else if ((c === 'h' || c === 'H') && !word(s[i - 1])) {
        URL_AT.lastIndex = i;
        const m = URL_AT.exec(s);
        if (m) {
          let url = m[0];
          let end = url.length;
          while (end && '.,;:!?)]*_~'.includes(url[end - 1])) end--;
          url = url.slice(0, end);
          push({ t: 'a', href: url, kids: [url] });
          i += url.length;
          continue;
        }
      }
      buf += c;
      i++;
    }
    flush();
    return out;
  }

  // ----- blocks to elements -----
  const slugOf = (text) => text.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').trim().replace(/ /g, '-');
  const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

  function builder(api) {
    const h = api.h;
    const pictures = []; // { el, src, alt }, filled in afterwards
    const slugs = new Map(); // "#fragment" -> heading
    let refs = new Map();
    const plainOf = (nodes) => nodes.map((n) => (typeof n === 'string' ? n : n.kids ? plainOf(n.kids) : n.text || n.alt || '')).join('');

    function link(node) {
      const el = h('span', 'files-link');
      el.setAttribute('role', 'link');
      el.tabIndex = 0;
      el.title = node.href;
      const go = (e) => {
        e.preventDefault();
        if (node.href.startsWith('#')) {
          const to = slugs.get(decode(node.href.slice(1)).toLowerCase());
          if (to) { to.scrollIntoView({ block: 'start' }); return; }
        }
        api.setStatus(`Link (not opened): ${node.href.slice(0, 300)}`);
      };
      el.onclick = go;
      el.onkeydown = (e) => { if (e.key === 'Enter') go(e); };
      return el;
    }
    function add(parent, nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') parent.append(n); // a string is appended as text, never as markup
        else if (n.t === 'br') parent.append(h('br'));
        else if (n.t === 'code') parent.append(h('code', '', n.text));
        else if (n.t === 'img') { const el = h('span', 'files-pic', n.alt || ''); pictures.push({ el, src: n.src, alt: n.alt }); parent.append(el); }
        else { const el = n.t === 'a' ? link(n) : h(n.t); add(el, n.kids); parent.append(el); }
      }
      return parent;
    }
    const words = (tag, text, plain) => (plain ? h(tag, '', text) : add(h(tag), inline(text, refs)));

    function element(b, tight) {
      if (b.t === 'p') {
        if (b.plain || b.text.length > INLINE_MAX) return h('p', 'files-plain', b.text);
        return words(tight ? 'div' : 'p', b.text);
      }
      if (b.t === 'h') {
        const nodes = inline(b.text, refs);
        const el = add(h(`h${b.level}`), nodes);
        const base = slugOf(plainOf(nodes));
        let slug = base;
        for (let n = 1; slugs.has(slug); n++) slug = `${base}-${n}`;
        slugs.set(slug, el);
        return el;
      }
      if (b.t === 'code') return h('pre', '', b.text);
      if (b.t === 'hr') return h('hr');
      if (b.t === 'quote') { const el = h('blockquote'); for (const k of b.blocks) el.append(element(k)); return el; }
      if (b.t === 'list') {
        const el = h(b.ordered ? 'ol' : 'ul');
        if (b.ordered && b.start !== 1) el.start = b.start;
        for (const item of b.items) {
          const li = h('li', item.check === null ? '' : 'files-task');
          if (item.check !== null) li.append(h('span', 'files-box', item.check ? '☑ ' : '☐ '));
          for (const k of item.blocks) li.append(element(k, !b.loose));
          el.append(li);
        }
        return el;
      }
      const table = h('table');
      const row = (tag, list) => {
        const tr = h('tr');
        list.forEach((text, i) => { const cell = words(tag, text); if (b.align[i]) cell.style.textAlign = b.align[i]; tr.append(cell); });
        return tr;
      };
      table.append(row('th', b.head));
      for (const r of b.rows) table.append(row('td', r));
      const wrap = h('div', 'files-table');
      wrap.append(table);
      return wrap;
    }
    return { element, pictures, setRefs: (r) => { refs = r; } };
  }

  // Put the pictures in, a few at a time. alive(): the view still wants them.
  async function loadPictures(api, pictures, alive) {
    const cache = new Map();
    let next = 0, chars = 0;
    const missing = (p, why) => { p.el.className = 'files-pic files-pic-missing'; p.el.textContent = `[${why}${p.alt ? `: ${p.alt}` : ''}]`; };
    async function one(p, n) {
      const src = String(p.src || '');
      const inlineData = /^data:image\//i.test(src);
      if (!inlineData && /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) return missing(p, 'picture from the web, not loaded');
      if (n >= PICTURES || chars > PICTURE_CHARS) return missing(p, 'picture not loaded, there are too many');
      const rel = inlineData ? src : decode(src.split(/[?#]/)[0]);
      if (!cache.has(rel)) cache.set(rel, inlineData ? Promise.resolve(src) : Promise.resolve(rel && api.readAsset(rel)).catch(() => null));
      const url = await cache.get(rel);
      if (!alive()) return undefined;
      if (!url) return missing(p, 'picture not found');
      chars += url.length;
      const img = api.h('img');
      img.alt = p.alt || '';
      img.draggable = false; // its data is never dragged onto a tile
      img.onerror = () => missing(p, 'picture cannot be shown');
      p.el.textContent = '';
      p.el.append(img);
      img.src = url;
      return img.decode().catch(() => {});
    }
    const worker = async () => { while (next < pictures.length && alive()) { const n = next++; await one(pictures[n], n); } };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }

  // ----- pictures and cards -----
  const sizeOf = (n) => (n < 1024 ? `${n} ${n === 1 ? 'byte' : 'bytes'}` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);
  function kindOf(file) {
    if (file.kind === 'folder') return file.ext === 'app' ? 'App' : 'Folder';
    if (file.kind === 'special') return 'Special file (a pipe or a device)';
    const type = file.ext ? `${file.ext.toUpperCase()} file` : 'File';
    return file.kind === 'binary' ? `${type}, not text` : type;
  }

  function card(api, file, why) {
    const h = api.h;
    const el = h('div', 'files-card');
    el.append(h('div', 'files-card-name', file.name), h('div', 'files-card-kind', file.kind === 'folder' || file.kind === 'special' ? kindOf(file) : `${kindOf(file)} · ${sizeOf(file.size)}`));
    el.append(h('p', 'files-card-why', why));
    const row = h('div', 'files-card-actions');
    const button = (cls, text, run) => {
      const b = h('button', cls, text);
      b.type = 'button';
      // the second click of a double-click is not the second press that a file which would run asks for
      b.onclick = (e) => { if (e.detail < 2) run(); };
      row.append(b);
    };
    if (file.kind !== 'special') button('files-card-open', 'Open in default app', () => api.openDefault());
    button('files-card-reveal', 'Show in Finder', () => api.reveal());
    el.append(row);
    return el;
  }

  const WHY = {
    large: 'Over 2 MB, so it is not shown here.',
    binary: 'This file is not text, so it is not shown here.',
    folder: 'A folder is not shown here.',
    special: 'This cannot be read like a file.',
  };

  function picture(api, file) {
    const h = api.h;
    const el = h('div', 'files-image');
    const info = h('div', 'files-image-info', sizeOf(file.size));
    const frame = h('div', 'files-image-frame');
    const img = h('img');
    img.alt = file.name;
    img.draggable = false;
    // an SVG may have no size of its own: the browser's stand-in is not shown as one
    const svg = file.ext === 'svg' ? (/<svg\b[^>]{0,4000}>/i.exec(file.text || '') || [''])[0] : null;
    const unsized = svg !== null && !['width', 'height'].every((a) => /^[\d.]+(px|pt|pc|mm|cm|in|em|ex)?$/.test(attr(svg, a)));
    if (unsized) img.className = 'files-image-free';
    img.onload = () => { if (!unsized && img.naturalWidth) info.textContent = `${img.naturalWidth} × ${img.naturalHeight} pixels · ${sizeOf(file.size)}`; };
    img.onerror = () => el.replaceChildren(card(api, file, 'This picture cannot be shown: it may be damaged.'));
    img.src = file.dataUrl;
    frame.append(img);
    el.append(info, frame);
    return el;
  }

  // ----- the view -----
  let box = null, api = null, shown = null, gen = 0;

  const emptyState = (file) => api.h('p', 'files-state files-state-empty', file.kind === 'markdown' ? 'This file is empty.' : `This file is empty (${kindOf(file)}).`);

  // Fill `into` for one file. Long Markdown goes in by parts, so the window stays usable.
  async function fill(into, file, mine) {
    const alive = () => mine === gen;
    if (file.size === 0 && !['folder', 'special'].includes(file.kind)) { into.append(emptyState(file)); return []; }
    if (file.kind === 'image' && file.dataUrl) { into.append(picture(api, file)); return []; }
    if (file.kind !== 'markdown') { into.append(card(api, file, WHY[file.kind] || WHY.binary)); return []; }
    const doc = parse(file.text || '');
    const make = builder(api);
    make.setRefs(doc.refs);
    const page = api.h('div', 'files-md');
    into.append(page);
    let since = performance.now();
    for (const b of doc.blocks) {
      page.append(make.element(b));
      if (performance.now() - since > 30) {
        await new Promise((r) => setTimeout(r, 0));
        if (!alive()) return [];
        since = performance.now();
      }
    }
    if (!page.firstChild) page.append(api.h('p', 'files-state', 'Nothing to show here. "Source" has the text.'));
    if (doc.cut) page.append(api.h('p', 'files-md-cut', 'This is a long file: only the first part is shown here. "Source" has all of it.'));
    return make.pictures;
  }

  window.filesViews.add({
    id: 'rich',
    canShow: (file) => ['markdown', 'image', 'binary', 'large', 'special', 'folder'].includes(file.kind),
    async render(container, file, viewApi) {
      const mine = ++gen;
      box = container; api = viewApi; shown = file.path;
      container.tabIndex = 0; // arrow keys scroll it, and ⌘C copies what is selected
      container.setAttribute('aria-label', file.name);
      const pictures = await fill(container, file, mine);
      if (mine === gen && pictures.length) loadPictures(api, pictures, () => mine === gen); // the text does not wait for them
    },
    async update(file) {
      if (!box) return;
      const mine = ++gen;
      const next = api.h('div', 'files-next');
      const pictures = await fill(next, file, mine);
      if (mine !== gen) return;
      await loadPictures(api, pictures, () => mine === gen); // in place before the swap, so the scroll position holds
      if (mine !== gen) return;
      const top = shown === file.path ? box.scrollTop : 0;
      shown = file.path;
      box.replaceChildren(...next.childNodes);
      box.scrollTop = top;
    },
    focus() { if (box) box.focus(); },
    find() { if (api && box && box.querySelector('.files-md')) api.setStatus('To search in this file, press "Source" first'); },
    dispose() { gen++; box = null; api = null; shown = null; },
    parse, inline, // for the tests
  });
})();
