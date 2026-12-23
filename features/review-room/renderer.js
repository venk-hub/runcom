// SPDX-License-Identifier: Apache-2.0
(function () {
  'use strict';
  window.features.register('review-room', (api) => {
    const surface = api.registerOverlay({ id: 'results', label: 'Results', kind: 'full', onOpen: load, onClose: () => { clearInterval(state.timer); restoreFocus(); startClosedPoll(); } });
    const pill = api.addPill({ text: 'Results', hidden: true, onClick: () => surface.open() });
    api.registerCommand({ id: 'open', label: 'Results from helpers', section: 'View', shortcut: 'meta+alt+u', run: () => surface.toggle() });
    const state = { rows: [], selected: 0, mode: 'list', filter: 'All', query: '', project: null, store: {}, timer: null, returnPane: null, target: null };
    let refreshBusy = false;
    let closedTimer = null;
    const h = api.h;
    function restoreFocus() {
      const panes = api.getPanes();
      if (state.returnPane && panes.some((p) => p.id === state.returnPane)) api.goToPane(state.returnPane);
      else if (state.returnPane && panes.length) {
        api.goToPane(panes[0].id);
        const slot = api.slot('bottom'); slot.textContent = `#${state.returnPane} closed while you were in Results. You are now in #${panes[0].id}.`;
        setTimeout(() => slot.remove(), 4000);
      }
    }
    api.onPaneState((p) => {
      if (p.state !== 'closed' || p.id !== state.returnPane || !surface.isOpen) return;
      const fallback = api.getPanes()[0];
      if (fallback) api.goToPane(fallback.id);
      if (state.mode === 'send') { draw(); return; }
      state.returnNotice = fallback ? `#${state.returnPane} closed while you were in Results. You are now in #${fallback.id}.` : `#${state.returnPane} closed while you were in Results.`;
      draw();
    });
    function ready(row) { return !row.tooBig && !!state.store[row.path] && state.store[row.path].readyHash === row.hash; }
    function shown() {
      let rows = state.rows.filter((r) => state.filter === 'All' || (state.filter === 'Needs review' ? !ready(r) : ready(r)));
      const q = state.query.toLowerCase();
      if (q) rows = rows.filter((r) => [r.title, r.summary, r.stream, r.from].join(' ').toLowerCase().includes(q));
      return rows.sort((a, b) => Number(ready(a)) - Number(ready(b)) || b.mtime - a.mtime);
    }
    // The selection is a file, not a place in the list: a new or re-sorted card must not move R or S onto another one.
    function current() {
      const rows = shown();
      let i = rows.findIndex((r) => r.path === state.selectedPath);
      if (i < 0) i = Math.max(0, Math.min(state.selected, rows.length - 1));
      state.selected = i; state.selectedPath = rows[i] ? rows[i].path : null;
      return rows[i];
    }
    function move(by) { current(); const rows = shown(); state.selected = Math.max(0, Math.min(rows.length - 1, state.selected + by)); state.selectedPath = rows[state.selected] ? rows[state.selected].path : null; draw(); }
    async function load() {
      state.selected = 0; state.selectedPath = null;
      clearInterval(closedTimer); closedTimer = null;
      state.returnPane = (cur && cur.focused && cur.focused.id) || null;
      state.mode = 'list'; state.returnNotice = null; state.confirmOutside = false; state.outsideError = null;
      state.project = (api.getProjects().find((p) => p.shown) || {}).root || null;
      try { state.store = (await api.store().get()) || {}; } catch (_) { state.store = {}; }
      const toolbar = document.getElementById('btn-files').parentElement; surface.el.style.top = `${Math.round(toolbar.getBoundingClientRect().bottom)}px`; // no sliver of tiles above
      state.painted = false; draw(); await refresh();
      clearInterval(state.timer); if (surface.isOpen) state.timer = setInterval(() => { if (surface.isOpen) refresh(); }, 3000);
    }
    async function refresh(drawWhenClosed = false) {
      if (refreshBusy || (!surface.isOpen && !drawWhenClosed)) return;
      refreshBusy = true;
      try {
        const out = await api.invoke('list', { root: state.project });
        state.rows = out.files || []; state.total = out.total || 0; state.missing = out.missing; state.error = null;
        const needs = state.rows.filter((r) => !ready(r)).length;
        pill.set({ text: `Results ● ${needs}`, hidden: needs === 0 });
        current();
        if (surface.isOpen && (state.painted !== true || signature() !== state.drawnSig)) { state.painted = true; draw(); }
      } catch (e) { state.error = e.message; draw(); }
      finally { refreshBusy = false; }
    }
    function startClosedPoll() {
      clearInterval(closedTimer);
      closedTimer = setInterval(() => { if (!surface.isOpen) refresh(true); }, 15000);
    }
    // Every redraw puts the keyboard back where it was (box and caret included): otherwise the next letters typed into
    // a box would act as commands. Scrolling is kept while the same view is shown.
    const SCROLLERS = ['.rr-grid', '.rr-targets', '.rr-preview-wrap'];
    function focusKey(el) {
      if (!el || el === surface.body || !surface.body.contains(el)) return null;
      if (el.dataset.path) return `[data-path="${CSS.escape(el.dataset.path)}"]`;
      if (el.dataset.pane) return `[data-pane="${el.dataset.pane}"]`;
      if (el.tagName === 'INPUT') return `.${el.className.split(' ')[0]}`;
      return el.dataset.k ? `[data-k="${el.dataset.k}"]` : null;
    }
    function draw() {
      const body = surface.body; const at = document.activeElement; const key = focusKey(at); const had = body.contains(at);
      const caret = at && at.tagName === 'INPUT' ? [at.selectionStart, at.selectionEnd] : null;
      const view = `${state.mode} ${state.mode === 'list' ? '' : state.current && state.current.path}`;
      const scrolls = view === state.drawnView ? [body.scrollTop, ...SCROLLERS.map((s) => { const el = body.querySelector(s); return el ? [el.scrollLeft, el.scrollTop] : null; })] : null;
      state.drawnView = view;
      paint();
      if (scrolls) { body.scrollTop = scrolls[0]; SCROLLERS.forEach((s, i) => { const el = body.querySelector(s); if (el && scrolls[i + 1]) [el.scrollLeft, el.scrollTop] = scrolls[i + 1]; }); }
      const sel = key && key.startsWith('[data-path') && body.querySelector('.rr-selected'); // a focused card follows the selection, never the other way round
      const next = sel || (key && body.querySelector(key));
      if (next) { next.focus({ preventScroll: true }); if (caret) next.setSelectionRange(...caret); }
      else if (had) body.focus({ preventScroll: true });
      state.drawnSig = signature();
      // Bring the selection into view when it changes (after the scrolling was put back), not on every refresh.
      if (state.mode === 'list') {
        if (state.shownPath !== state.selectedPath) body.querySelector('.rr-selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        state.shownPath = state.selectedPath;
      } else state.shownPath = null;
    }
    function signature() {
      const panes = state.mode === 'send' ? api.getPanes().map((p) => [p.id, p.jid, p.name, p.state, p.busy]) : null;
      return JSON.stringify([state.mode, state.rows, state.total, state.missing, state.error, panes, state.mode === 'list' ? Math.floor(Date.now() / 60000) : 0]);
    }
    function paint() {
      const body = surface.body; body.replaceChildren(); body.tabIndex = -1;
      const line = h('div', 'rr-cue', `Typing stays in Results. Esc: back to ${state.returnPane ? `#${state.returnPane}` : 'the pane'}.`); body.append(line);
      if (state.returnNotice) body.append(h('p', 'rr-notice', state.returnNotice));
      const head = h('h2', 'rr-title', `${(api.getProjects().find((p) => p.shown) || {}).name || 'Project'} · results`); body.append(head);
      if (state.error) { body.append(h('p', 'rr-error', `✗ Could not read the results folder: ${state.error}. Trying again…`)); return; }
      if (!state.project) { body.append(h('p', '', 'This project has no folder to look in. Open a project with ⌘P.')); return; }
      if (state.mode === 'detail') { detail(); return; }
      if (state.mode === 'send') { sendPanel(); return; }
      if (state.mode === 'sent') { body.append(h('p', 'rr-ok', state.sentText)); const go = h('button', '', `Go to #${state.target}`); go.onclick = () => { state.returnPane = state.target; surface.close(); api.goToPane(state.target); }; const stay = h('button', '', 'Stay here'); stay.onclick = () => { state.mode = 'list'; draw(); }; body.append(go, stay); return; }
      if (!state.rows.length) {
        if (state.missing) { body.append(h('p', '', 'No results yet. Paste this to your lead or a helper:')); const text = lineForProject(state.project); const pre = h('pre', 'rr-copyline', text); body.append(pre); const copy = h('button', '', state.copied ? 'Copied. Paste it into a tile.' : 'Copy line C'); copy.onclick = () => copyLine(text); body.append(copy); if (state.copyFailed) body.append(h('p', '', 'Could not copy. Select the line and copy it.')); return; }
        body.append(h('p', '', 'Looking for results…')); return;
      }
      const filters = h('nav', 'rr-filters');
      [['All', state.rows.length], ['Needs review', state.rows.filter((r) => !ready(r)).length], ['Ready to show', state.rows.filter(ready).length]].forEach(([name, n]) => { const b = h('button', state.filter === name ? 'rr-active' : '', `${name} ${n}`); b.dataset.k = `filter-${name}`; b.onclick = () => { state.filter = name; state.selected = 0; state.selectedPath = null; draw(); }; filters.append(b); });
      body.append(filters);
      const search = h('input', 'rr-search'); search.placeholder = 'Find a result'; search.setAttribute('aria-label', 'Find a result'); search.value = state.query; search.oninput = () => { state.query = search.value; state.selected = 0; state.selectedPath = null; draw(); }; body.append(search);
      const rows = shown(); current();
      if (!rows.length) { body.append(h('p', '', 'No results match. Esc clears.')); return; }
      const grid = h('div', 'rr-grid'); const groups = new Map();
      rows.forEach((r, i) => { if (!groups.has(r.stream)) groups.set(r.stream, []); groups.get(r.stream).push([r, i]); });
      for (const [stream, items] of groups) { const col = h('section', 'rr-col'); col.append(h('h3', '', stream)); col.append(h('p', 'rr-count', `${items.length} ${items.length === 1 ? 'result' : 'results'}`)); for (const [r, i] of items) { const card = h('article', `rr-card${i === state.selected ? ' rr-selected' : ''}`); card.dataset.path = r.path; card.tabIndex = 0; card.append(h('h4', '', r.title)); card.append(h('p', 'rr-summary', r.summary)); card.append(h('p', ready(r) ? 'rr-ready' : 'rr-needs', ready(r) ? '✓ ready to show' : changed(r) ? '● needs review · changed since you marked it' : '● needs review')); card.append(h('small', '', `${r.from} · ${age(r.mtime)}`)); if (r.tooBig) card.append(h('p', 'rr-error', 'Too big to show here (over 2 MB).')); card.onclick = (e) => { state.selected = i; state.selectedPath = r.path; if (e.detail === 2) openDetail(r); else draw(); }; card.onfocus = () => { state.selected = i; state.selectedPath = r.path; surface.body.querySelectorAll('.rr-card').forEach((c) => c.classList.toggle('rr-selected', c === card)); }; col.append(card); } grid.append(col); }
      body.append(grid);
      if (state.total > 200) body.append(h('p', '', `Showing the newest 200 of ${state.total}.`));
      const r = rows[state.selected]; const actions = h('div', 'rr-actions');
      actions.append(button('open', 'Open ↵', () => openDetail(current())), button('ready', ready(r) ? 'Back to needs review R' : 'Mark ready to show R', () => markReady(current())), button('send', 'Send to a tile S', () => openSend(current())), button('outside', 'Open outside Runcom O', () => outsideFromList(current())));
      body.append(actions, h('p', 'rr-hint', '↵ open · R ready · O outside · S send · / find · Esc close'));
    }
    function button(k, label, run) { const b = h('button', '', label); b.dataset.k = k; b.onclick = (e) => { if (k !== 'outside' || e.detail < 2) run(); }; return b; }
    async function outsideFromList(r) { await openDetail(r); if (state.mode === 'detail' && state.current?.path === r.path) openOutside(); }
    function outsideAsk(body) {
      if (state.confirmOutside) {
        const confirm = h('button', '', 'Open this file in your browser. Its scripts will run. Confirm');
        confirm.onclick = (e) => { if (e.detail < 2) openOutside(); }; // a double-click on Open outside is not a yes
        body.append(confirm);
      } else if (state.outsideError) body.append(h('p', 'rr-error', `✗ Could not open this file: ${state.outsideError}`));
    }
    function detail() {
      const r = state.current; const body = surface.body;
      if (!r) { body.append(h('p', '', 'This file is gone. Esc goes back.')); return; }
      if (r.tooBig) { body.append(h('h2', '', r.title), h('p', '', `${r.from} · ${age(r.mtime)}`), h('p', 'rr-error', 'Too big to show here (over 2 MB).')); body.append(button('back', 'Back Esc', () => { state.mode = 'list'; draw(); }), button('outside', 'Open outside Runcom O', openOutside)); outsideAsk(body); return; }
      body.append(h('h2', '', r.title), h('p', '', `${r.from} · ${age(r.mtime)} · ${ready(r) ? '✓ ready to show' : '● needs review'}`), h('p', 'rr-path', r.path));
      const readyBtn = h('button', '', ready(r) ? 'Mark needs review R' : 'Mark ready R');
      readyBtn.onclick = () => markReady(r);
      readyBtn.dataset.k = 'ready'; body.append(readyBtn);
      body.append(button('send', 'Send to a tile S', () => openSend(r)), button('outside', 'Open outside Runcom O', openOutside));
      const back = h('button', '', 'Back Esc'); back.onclick = () => { state.mode = 'list'; draw(); }; body.append(back);
      outsideAsk(body);
      if (/\.md$/i.test(r.path)) { body.append(markdown(state.preview || '')); return; }
      body.append(h('p', 'rr-warning', 'Preview: scripts, links and separate pictures are off, so charts may be missing. O opens it in your browser (scripts run).'));
      const frame = h('iframe', 'rr-preview');
      // Same origin so that its real height can be read. Never allow-scripts: nothing in the page runs, and the policy
      // in cspHtml loads nothing. The frame takes no mouse or keys, so it is made as tall as the page and this box scrolls.
      frame.setAttribute('sandbox', 'allow-same-origin'); frame.tabIndex = -1;
      // The page's own root must not scroll inside the frame (nothing could reach it), and vh must not follow the frame.
      const src = `${cspHtml(state.preview || '').replace(/(\d*\.?\d+)vh\b/gi, (_, n) => `${Math.round(n * 6)}px`)}<style>html,body{height:auto!important;max-height:none!important;overflow:visible!important}</style>`;
      if (state.measured?.src === src) frame.style.height = `${state.measured.height}px`; // a redraw keeps the scroll position
      frame.onload = () => {
        const doc = frame.contentDocument; if (!doc?.body) return;
        const top = frame.parentElement.scrollTop; // shrinking the frame resets it
        frame.style.height = '0px'; // so that the height read is the page's, not the frame's
        const height = Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight);
        frame.style.height = `${height}px`; state.measured = { src, height };
        frame.parentElement.scrollTop = top;
      };
      frame.srcdoc = src;
      const wrap = h('div', 'rr-preview-wrap'); wrap.append(frame); body.append(wrap);
      body.append(h('p', 'rr-hint', '↑↓ or the wheel scroll.'));
    }
    function cspHtml(src) {
      const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`;
      return `${csp}${src.replace(/<a\b/gi, '<span').replace(/<\/a>/gi, '</span>').replace(/<img\b[^>]*>/gi, '').replace(/<form\b[\s\S]*?<\/form>/gi, '')}`;
    }
    function markdown(src) {
      src = String(src).replace(/<!--\s*runcom\b[\s\S]*?-->/gi, '');
      const out = h('div', 'rr-markdown'); let fence = false; let code = null; let paragraph = [];
      const flush = () => { if (paragraph.length) { const p = h('p', '', paragraph.join(' ')); out.append(p); paragraph = []; } };
      for (const line of String(src).split(/\r?\n/)) {
        if (/^\s*```/.test(line)) { flush(); if (!fence) { code = h('pre', 'rr-code'); out.append(code); } fence = !fence; continue; }
        if (fence) { code.textContent += `${line}\n`; continue; }
        const heading = line.match(/^\s*(#{1,6})\s+(.+)$/);
        const item = line.match(/^\s*[-*+]\s+(.+)$/);
        if (heading) { flush(); out.append(h(`h${heading[1].length}`, '', heading[2])); }
        else if (item) { flush(); let ul = out.lastElementChild; if (!ul || ul.tagName !== 'UL') { ul = h('ul', ''); out.append(ul); } ul.append(h('li', '', item[1])); }
        else if (!line.trim()) flush();
        else paragraph.push(line);
      }
      flush(); return out;
    }
    async function openOutside() {
      const r = state.current;
      if (!r.verified && !state.confirmOutside) { state.confirmOutside = true; draw(); return; }
      state.confirmOutside = false;
      try {
        const fresh = await api.invoke('list', { root: state.project });
        const current = (fresh.files || []).find((item) => item.path === r.path);
        if (!current || current.hash !== r.hash || current.unsafePath) throw new Error('This file changed. Check the result again before opening it.');
        window.term.fsOpen(r.path);
      } catch (e) { state.outsideError = e.message; draw(); }
    }
    async function openDetail(r) {
      state.confirmOutside = false; state.outsideError = null; state.preview = '';
      if (r.tooBig) { state.current = r; state.mode = 'detail'; draw(); return; }
      state.current = r; state.mode = 'detail';
      try {
        const fresh = await api.invoke('list', { root: state.project });
        const current = (fresh.files || []).find((item) => item.path === r.path);
        if (!current) throw new Error('This file is gone. Esc goes back.');
        if (current.hash !== r.hash) { state.current = current; state.rows = fresh.files || []; state.preview = ''; state.error = 'This file has changed'; draw(); return; }
        const got = await api.artifacts.read(state.project, r.path);
        state.preview = new TextDecoder().decode(Uint8Array.from(atob(got.base64), (c) => c.charCodeAt(0)));
      }
      catch (_) { state.preview = ''; state.error = 'Could not read this file'; }
      draw();
    }
    async function markReady(r) {
      try {
        const fresh = await api.invoke('list', { root: state.project });
        const current = (fresh.files || []).find((item) => item.path === r.path);
        if (!current || current.hash !== r.hash) { state.rows = fresh.files || []; state.error = current ? 'This file has changed' : 'This file is gone'; draw(); return; }
        state.store[r.path] = ready(r) ? {} : { readyHash: current.hash };
        await api.store().set(state.store); draw();
      } catch (e) { fail(`✗ Could not save: ${e.message}`); }
    }
    function openSend(r) { state.current = r; state.mode = 'send'; state.target = null; state.picked = null; state.note = ''; state.sendNotice = ''; draw(); }
    function blocked(p) { return p.state === 'needs' ? 'needs you, so you can\'t send here' : !p.busy ? 'no agent running, so you can\'t send here' : ''; }
    function paneName(p) { return p.name || p.agent || String(p.cmd || '').split(/\s+/)[0].split('/').pop() || 'shell'; }
    function sendPanel() {
      const body = surface.body; body.append(h('h2', '', 'Send this result to which tile?'));
      const panes = api.getPanes();
      if (!panes.length) body.append(h('p', '', 'No tiles to send to.'));
      const list = h('div', 'rr-targets');
      for (const p of panes) {
        const no = blocked(p);
        const b = h('button', `rr-target${state.target === p.id ? ' rr-picked' : ''}`, `#${p.id} ${paneName(p)} · ${no || p.state || 'idle'}`);
        b.dataset.pane = p.id; b.disabled = !!no;
        // What was on screen when he chose the tile goes with the send: another program or tile there by the press is refused.
        b.onclick = () => { state.target = p.id; state.picked = { jid: p.jid, run: p.run, agent: p.agent }; state.sendNotice = ''; draw(); };
        list.append(b);
      }
      body.append(list);
      const chosen = panes.find((p) => p.id === state.target && p.jid === state.picked?.jid);
      if (state.target && !chosen) body.append(h('p', 'rr-error', `#${state.target} has closed. Nothing was typed. Pick another tile.`));
      else if (state.sendNotice) body.append(h('p', 'rr-error', state.sendNotice));
      const note = h('input', 'rr-note'); note.placeholder = 'Note (optional)'; note.maxLength = 500; note.value = state.note || ''; note.oninput = () => { state.note = note.value; updatePreview(); }; body.append(note);
      const preview = h('p', 'rr-send-preview'); body.append(preview);
      function updatePreview() { state.message = `Look at this result: ${state.current.path}${state.note ? ` Note: ${sanitize(state.note)}` : ''}`; preview.textContent = `Will type: ${state.message}`; }
      updatePreview();
      const send = h('button', 'rr-go', chosen ? `Type it into #${state.target} and go there ↵` : 'Pick a tile');
      send.dataset.k = 'go'; send.disabled = !chosen || !!blocked(chosen) || !!state.current.unsafePath || !!state.sending; send.onclick = () => typeToTarget(); body.append(send);
      if (state.current.unsafePath) body.append(h('p', 'rr-error', '✗ This file path contains control characters, so it cannot be typed into a tile.'));
      body.append(h('p', '', 'Nothing is sent until you press Enter in that tile.'));
    }
    async function typeToTarget() {
      if (state.sending) return;
      const id = state.target; const shot = state.picked; const p = api.getPanes().find((x) => x.id === id);
      const refuse = (msg) => { state.sending = false; state.sendNotice = msg; draw(); };
      if (!p || !shot || p.jid !== shot.jid) return refuse(`#${id} has closed. Nothing was typed. Pick another tile.`);
      if (blocked(p)) return refuse(`#${id} · ${blocked(p)}. Nothing was typed.`);
      state.sending = true;
      try {
        const result = await api.sendText(id, state.message, { enter: false, expect: shot.agent || undefined, jid: shot.jid, run: shot.run });
        if (result.result === 'typed') await goThere(id);
        else { state.mode = 'sent'; state.sentText = `Not sure it arrived in #${id}. Look at the tile before sending again.`; draw(); }
      } catch (e) { refuse(`✗ ${e.message}`); }
      finally { state.sending = false; }
    }
    // After typing: land in that tile, so the Enter he presses next is pressed there. Not while Enter is still down.
    async function goThere(id) {
      if (state.enterDown) await new Promise((done) => { state.onEnterUp = done; });
      if (!surface.isOpen) return;
      state.mode = 'list'; state.returnPane = id; api.goToPane(id); surface.close(); api.goToPane(id);
      const slot = api.slot('bottom'); slot.textContent = `Typed into #${id}. Check it, then press Enter.`;
      setTimeout(() => slot.remove(), 6000);
    }
    function fail(msg) { state.mode = 'sent'; state.sentText = msg; draw(); }
    function changed(row) { return !!state.store[row.path]?.readyHash && state.store[row.path].readyHash !== row.hash; }
    function sanitize(s) { return String(s).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/\s+/g, ' ').slice(0, 500); }
    function lineForProject(root) { return `Put anything I should look at in ${root}/.runcom/shelf/<stream name>/ as one .html or .md file, with a clear title and two lines on what it shows. Put pictures and charts inside the file and make them show without scripts. Put <!-- runcom from:#YOUR-TILE-NUMBER --> on the first line.`; }
    function copyLine(text) { navigator.clipboard.writeText(text).then(() => { state.copied = true; state.copyFailed = false; draw(); }, () => { state.copyFailed = true; draw(); }); }
    function age(ms) { const n = Math.max(0, Math.floor((Date.now() - ms) / 60000)); return n < 1 ? 'just now' : `${n} min ago`; }
    window.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) state.enterDown = true; }, true); // macOS sends no keyup under ⌘
    window.addEventListener('blur', () => { state.enterDown = false; state.onEnterUp?.(); state.onEnterUp = null; });
    window.addEventListener('keyup', (e) => { if (e.key !== 'Enter') return; state.enterDown = false; state.onEnterUp?.(); state.onEnterUp = null; }, true);
    window.addEventListener('keydown', (e) => {
      if (!surface.isOpen || e.key !== 'Escape') return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (state.mode === 'sent' || state.mode === 'detail' || state.mode === 'send') { state.mode = 'list'; state.confirmOutside = false; draw(); }
      else if (state.query) { state.query = ''; surface.body.focus(); draw(); }
      else if (state.filter !== 'All') { state.filter = 'All'; draw(); }
      else surface.close();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (!surface.isOpen || api.coreDialogOpen()) return;
      const key = e.key.toLowerCase();
      if (e.metaKey || e.ctrlKey) {
        // A ⌘/Ctrl chord is never one of the letter commands below: every branch returns.
        if (e.metaKey && e.altKey && e.code === 'KeyU') return;
        if (e.metaKey && ['j', '/', 'p'].includes(key)) { surface.close(); return; }
        if (!['q', 'h', 'm', 'c', 'v', 'x', 'a', 'z', '=', '-', 'j', '/', 'p'].includes(key)) { e.preventDefault(); e.stopImmediatePropagation(); }
        return;
      }
      if (e.repeat && ['r', 's', 'o', 'c', 'enter'].includes(key)) { e.preventDefault(); return; } // a held key acts once
      const inText = e.target.matches('input,textarea,select');
      if (inText) {
        if (state.mode === 'send' && e.key === 'Enter') { e.preventDefault(); surface.body.querySelector('.rr-go')?.click(); return; }
        if (state.mode !== 'list' || !['Enter', 'ArrowUp', 'ArrowDown'].includes(e.key)) return; // the box keeps its keys
        e.preventDefault();
      } else if (e.key === 'Enter' && e.target.matches('button') && surface.el.contains(e.target)) {
        // The focused button is what Enter presses. A tile row already picked means "type it there".
        if (e.target.dataset.pane && Number(e.target.dataset.pane) === state.target) { e.preventDefault(); surface.body.querySelector('.rr-go')?.click(); }
        return;
      }
      if (e.altKey) return;
      if (state.mode === 'send' && e.key === 'Enter') { e.preventDefault(); surface.body.querySelector('.rr-go')?.click(); return; }
      if (state.mode === 'detail' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault(); (surface.body.querySelector('.rr-preview-wrap') || surface.body).scrollTop += e.key === 'ArrowDown' ? 90 : -90; return;
      }
      if (state.mode === 'detail' && key === 'r') { e.preventDefault(); markReady(state.current); return; }
      if (state.mode === 'detail' && key === 's') { e.preventDefault(); openSend(state.current); return; }
      if (state.mode === 'detail' && key === 'o') { e.preventDefault(); openOutside(); return; }
      if (state.mode === 'list') {
        if (key === 'c' && !shown().length && state.project && state.missing) copyLine(lineForProject(state.project));
        else if (key === 'r' && current()) markReady(current());
        else if (key === 'o' && current()) { e.preventDefault(); outsideFromList(current()); }
        else if (key === 's' && current()) { openSend(current()); }
        else if (key === '/') { e.preventDefault(); document.querySelector('#ft-results .rr-search')?.focus(); }
        else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') move(1);
        else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') move(-1);
        else if (e.key === 'Enter' && current()) { e.preventDefault(); openDetail(current()); }
      }
    }, true);
    surface.el.addEventListener('click', (e) => { if (e.target.closest('#btn-files, .ft-pill:not(#ft-pill-review-room)')) surface.close(); });
    document.addEventListener('mousedown', (e) => { if (surface.isOpen && !surface.el.contains(e.target) && !pill.el.contains(e.target)) surface.close(); }, true);
    surface.el.addEventListener('keydown', (e) => e.stopPropagation());
    surface.el.addEventListener('transitionend', () => {});
    startClosedPoll();
  });
})();
