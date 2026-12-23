// SPDX-License-Identifier: Apache-2.0
// The window side of the module API (documented in BUILD-PLAN.md). Loaded after renderer.js, before the modules.
// A module calls features.register('<folder name>', (api) => { … }) and uses only `api`. Until a module asks for
// something, nothing here adds anything to the window.
(function () {
  'use strict';
  const paneListeners = new Set();
  const lastState = new WeakMap(); // pane -> "cls|text"
  const lastAsk = new WeakMap(); // pane -> the report or bell it is waiting on
  const sinceOf = new WeakMap(); // pane -> when it got into its present state
  const shortcuts = new Map(); // "meta+shift+k" -> run
  const keyListeners = new Set();
  const eventListeners = new Map(); // "<module>.<event>" -> Set
  const openSurfaces = [];
  const safe = (what, fn) => { try { return fn(); } catch (err) { console.error(`features: ${what}:`, err); return undefined; } };
  const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

  const call = async (module, method, args) => {
    const r = await window.featureHost.invoke(module, method, args);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  };
  window.featureHost.on((module, event, data) => { for (const f of eventListeners.get(`${module}.${event}`) || []) safe(event, () => f(data)); });
  const listen = (key, fn) => { if (!eventListeners.has(key)) eventListeners.set(key, new Set()); eventListeners.get(key).add(fn); return () => eventListeners.get(key).delete(fn); };

  // ----- panes -----
  const STATE = { needs_input: 'needs', failed: 'error', done: 'done', working: 'working', stopped: null };
  function paneView(p) {
    const st = currentStatus(p);
    const info = p.info || {};
    return {
      id: p.id, name: p.name || '', project: p.tab.project.name, projectRoot: p.tab.project.root, tab: p.tab.name, title: p.title || '',
      cwd: info.cwd || p.startCwd || '', cmd: info.cmd || '', busy: !!info.busy, agent: agentName(info.cmd),
      stopped: !!st && st.cls === 'stopped', // may have stopped early (features/status): never say nothing needs the person
      state: st ? STATE[st.cls] : null, text: st ? st.text : '', kind: (topRecord(p) || {}).kind || '', since: sinceOf.get(p) || 0,
      driver: p.drivenBy || 0, jid: p.jid, run: info.run || 0,
      // needs with no blocked report behind it: the program only rang the bell; stopped: the status ledger's flag
      bell: !!st && st.cls === 'needs_input' && !((topRecord(p) || {}).state === 'blocked'), stopped: !!st && st.cls === 'stopped',
    };
  }
  const agentName = (cmd) => { const w = String(cmd || '').trim().split(/\s+/)[0].replace(/^.*\//, '').toLowerCase(); const m = /^(claude|codex)(?:$|[-_.@])/.exec(w); return m ? m[1] : ''; };
  const panes = () => allPanes().filter((p) => p.id && p.alive);
  function changed(p, gone) {
    const st = gone ? null : currentStatus(p);
    const key = gone ? 'closed' : st ? `${st.cls}|${st.text}` : '';
    // A question asked again is a new question, even in the same words: each report (and each bell) is its own object.
    const top = gone ? null : topRecord(p);
    const ask = st && st.cls === 'needs_input' ? (top && top.state === 'blocked' ? top : p.note) : null;
    if ((lastState.get(p) || '') === key && (lastAsk.get(p) || null) === ask) return;
    lastState.set(p, key);
    lastAsk.set(p, ask);
    sinceOf.set(p, (ask && ask === p.note ? 0 : top && top.at) || Date.now()); // a bell has no time of its own
    if (!p.id) return;
    const view = gone ? { id: p.id, state: 'closed' } : paneView(p);
    for (const f of paneListeners) safe('onPaneState', () => f(view));
  }

  const typedListeners = new Set();
  const openedListeners = new Set(); // a folder has just been made a project by the person
  // The screen as it stands, without waiting (renderer.js paneText waits, and by then the program may have redrawn).
  function shownNow(p, lines) {
    const b = p.term.buffer.active;
    const out = [];
    for (let i = 0; i < b.length; i++) {
      const l = b.getLine(i);
      if (!l) continue;
      const s = l.translateToString(true);
      if (l.isWrapped && out.length) out[out.length - 1] += s; else out.push(s);
    }
    while (out.length && !out[out.length - 1].trim()) out.pop();
    return out.slice(-lines).join('\n');
  }
  // The person typed into a tile that is waiting: was it one of the choices? The screen is read before the program can
  // react, and only the question and the matching choice are handed on, never anything else that is typed.
  async function typedInto(p, data) {
    const top = topRecord(p);
    if (!typedListeners.size || !top || top.state !== 'blocked' || data.length > 3) return;
    const v = paneView(p);
    const row = { pane: p.id, name: v.name, project: v.project, projectRoot: v.projectRoot, tab: v.tab, cmd: v.cmd, state: 'needs_input',
      blocked: true, reportKind: top.kind || '', text: v.text, since: v.since, jid: v.jid, run: v.run, screen: shownNow(p, 200) };
    const hit = await call('core', 'typed', { row, data });
    if (hit) for (const f of typedListeners) safe('onTypedAnswer', () => f(hit.question, hit.key));
  }

  // The rows questions.js reads: this window's waiting panes, by the one rule.
  async function waitingRows() {
    const rows = [];
    for (const p of waitingPanes()) {
      const top = topRecord(p);
      const v = paneView(p);
      rows.push({ pane: p.id, name: v.name, project: v.project, projectRoot: v.projectRoot, tab: v.tab, cmd: v.cmd, state: p.attn,
        blocked: !!top && top.state === 'blocked', reportKind: (top && top.kind) || '', text: v.text, since: v.since, jid: v.jid, run: v.run, screen: await paneText(p, 200) });
    }
    return rows;
  }
  control.featureWaiting = waitingRows;
  control.featurePane = (a) => { const p = byId.get(a.id); return p ? paneView(p) : null; };

  // ----- who holds the keyboard -----
  // A card, bar or full view holds it while open; a module's own dialog says so with api.holdKeyboard(el). Meanwhile no
  // terminal is given the keyboard, whatever the window does (a new tile, `runcom focus`, a core dialog closing).
  const holds = []; // { el, from, last }
  let going = false; // api.goToPane: the person asked to go there
  const visible = (el) => el.isConnected && el.getClientRects().length > 0;
  function holder() {
    for (let i = holds.length - 1; i >= 0; i--) if (visible(holds[i].el)) return holds[i];
    return [...openSurfaces].reverse().find((s) => !s.el.classList.contains('ft-right')) || null;
  }
  const holderEl = (held) => held.body || held.el;
  function takeBack() {
    const held = holder();
    if (!held || holderEl(held).contains(document.activeElement)) return;
    (held.last && held.last.isConnected ? held.last : holderEl(held)).focus();
  }
  function guardTerm(term) {
    const focus = term.focus.bind(term);
    term.focus = () => {
      const cover = term.element && term.element.closest('.pane-body')?.querySelector(':scope > .ft-cover'); // api.tileCover
      if (!holder()) { if (!cover) return focus(); if (!cover.contains(document.activeElement)) cover.focus(); return undefined; }
      // (a core dialog that has just closed leaves the keyboard nowhere: it goes back to who holds it)
      setTimeout(() => { if (document.activeElement === document.body) takeBack(); }, 0);
    };
  }
  for (const p of allPanes()) guardTerm(p.term);

  function say(text) {
    const note = h('div', 'ft-note', text);
    note.setAttribute('role', 'status');
    for (const old of document.querySelectorAll('.ft-note')) old.remove();
    document.body.append(note);
    setTimeout(() => note.remove(), 6000);
  }
  // Give the keyboard back to a tile when something that had it goes. from: the tile it was opened from.
  function giveBack(from) {
    if (holder()) return takeBack();
    const tile = cur && (cur.focused && cur.focused.alive ? cur.focused : cur.panes.find((p) => p.alive));
    if (!tile) return;
    setFocus(tile);
    tile.term.focus();
    if (from && !from.alive) say(`Pane #${from.id} closed. You are now in #${tile.id}.`);
  }

  // ----- shortcuts (⌘ keys that the window does not use already) -----
  const chord = (e) => [e.metaKey && 'meta', e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', (/^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : /^Digit\d$/.test(e.code) ? e.code.slice(5) : e.key).toLowerCase()].filter(Boolean).join('+');
  const CORE_KEYS = new Set(['t', 'd', 'w', 'n', 'p', 'f', 'b', 'i', 'j', 'k', 'z', 'c', 'v', 'x', 'a', 'q', 'm', 'h', '/', '[', ']', '=', '-', 'enter', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => `meta+${k}`)
    .concat(['meta+shift+p', 'meta+shift+b', 'meta+shift+w', 'meta+shift+r', 'meta+shift+t', 'meta+shift+e', 'meta+shift+z', 'meta+shift+n', 'meta+shift+[', 'meta+shift+]']));
  document.addEventListener('keydown', (e) => {
    // Esc closes a surface, but a side panel only when Esc is pressed inside it: in a tile it belongs to the program there.
    if (e.key === 'Escape' && !coreBox()) {
      // (with the keyboard nowhere, Esc cannot be meant for a program: it closes the panel too)
      const top = [...openSurfaces].reverse().find((s) => !s.el.classList.contains('ft-right') || s.el.contains(e.target) || e.target === document.body);
      if (top) { e.preventDefault(); e.stopPropagation(); top.close(); return; }
    }
    const run = e.metaKey && shortcuts.get(chord(e));
    if (run && !document.getElementById('notice-overlay')) { e.preventDefault(); e.stopPropagation(); safe('shortcut', run); }
  }, true);

  // ----- surfaces -----
  const coreBox = () => document.querySelector('#launcher, #palette, #notice-overlay');
  // The backstop for a click or anything else that reaches a terminal while the keyboard is held.
  document.addEventListener('focusin', (e) => {
    const held = holder();
    if (!held) return;
    if (holderEl(held).contains(e.target)) held.last = e.target;
    else if (!coreBox() && e.target.closest('.pane')) takeBack();
  }, true);
  // kind: 'overlay' (a card over the dimmed grid), 'bar' (one line near the top), 'right' (a panel), 'full' (the window)
  // A docked panel takes its width from the grid instead of covering tiles.
  function dock() {
    const width = Math.max(0, ...openSurfaces.filter((s) => s.dock && s.el.isConnected).map((s) => s.el.getBoundingClientRect().width));
    document.getElementById('workspace').style.paddingRight = width ? `${width}px` : '';
  }
  window.addEventListener('resize', dock); // the panel's width follows the window, so the grid's room for it must too
  function surface(module, { id = module, label = module, kind = 'overlay', dock: docked = false, onOpen, onClose } = {}) {
    const el = h('div', `ft-surface ft-${kind} ft-mod-${module}`);
    el.id = `ft-${id}`;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', label);
    const body = h('div', 'ft-body');
    body.tabIndex = -1;
    el.append(body);
    // typing in a surface never reaches a terminal or the window's other key handlers (window shortcuts still work)
    el.addEventListener('keydown', (e) => e.stopPropagation());
    if (kind === 'overlay' || kind === 'bar') el.addEventListener('mousedown', (e) => { if (e.target === el) s.close(); });
    const s = {
      el, body,
      dock: docked && kind === 'right',
      get isOpen() { return el.isConnected; },
      open() {
        if (el.isConnected) return;
        s.from = cur && cur.focused;
        document.body.append(el);
        openSurfaces.push(s);
        if (s.dock) dock();
        body.focus();
        if (onOpen) safe('onOpen', onOpen);
      },
      close() {
        if (!el.isConnected) return;
        const had = el.contains(document.activeElement) || document.activeElement === document.body;
        el.remove();
        openSurfaces.splice(openSurfaces.indexOf(s), 1);
        if (s.dock) dock();
        if (onClose) safe('onClose', onClose);
        if (had) giveBack(s.from);
      },
      toggle() { if (el.isConnected) s.close(); else s.open(); },
    };
    return s;
  }

  // ----- the api one module gets -----
  function apiFor(name) {
    const full = (id) => `${name}.${id}`;
    return {
      name,
      h,
      // { id, label, run, section: 'Agents'|'Panes & tabs'|'Projects'|'View'|'Other', shortcut: 'meta+shift+k' }
      registerCommand({ id, label, run, section = 'Agents', shortcut }) {
        commands[full(id)] = () => safe(full(id), run);
        let keys = '';
        if (shortcut) {
          const s = shortcut.toLowerCase();
          if (!s.startsWith('meta+') || CORE_KEYS.has(s) || shortcuts.has(s)) console.error(`features: ${full(id)}: the shortcut ${s} is taken or does not use ⌘`);
          else { shortcuts.set(s, commands[full(id)]); keys = s.replace('meta+', '⌘').replace('ctrl+', '⌃').replace('alt+', '⌥').replace('shift+', '⇧').toUpperCase(); }
        }
        COMMAND_LABELS.push([full(id), label, section, keys]);
      },
      registerOverlay: (o = {}) => surface(name, { kind: 'overlay', ...o }),
      registerPanel: (o = {}) => surface(name, { kind: 'right', dock: true, ...o }), // dock: false to lie over the tiles instead
      // A button in the toolbar. set({ text, title, hidden })
      addPill({ id = name, text = '', title = '', onClick, hidden = false }) {
        const b = h('button', `ft-pill ft-mod-${name}`);
        b.id = `ft-pill-${id}`;
        b.onclick = () => safe(full('pill'), onClick);
        const set = (o) => { if (o.text !== undefined) b.textContent = o.text; if (o.title !== undefined) b.title = o.title; if (o.hidden !== undefined) b.hidden = o.hidden; };
        set({ text, title, hidden });
        document.getElementById('btn-files').before(b);
        return { el: b, set };
      },
      // Your own strip at the top of the Overview, or a slim card at the bottom of the window.
      slot(place) {
        const el = h('div', `ft-slot ft-slot-${place} ft-mod-${name}`);
        if (place === 'overview') ovEl.querySelector('.ov-body').before(el);
        else if (place === 'bottom') document.getElementById('status').before(el);
        else throw new Error(`no slot "${place}" (overview, bottom)`);
        return el;
      },
      // Cover one tile's terminal (not its title bar). The cover has the keyboard whenever that tile is focused, and
      // nothing is typed into its shell until remove(). Return pressed on the cover calls onReturn. Fill el yourself.
      // null: no such tile, or it is covered already.
      tileCover(id, { onReturn } = {}) {
        const p = byId.get(id);
        if (!p || !p.alive || p.cover) return null;
        const el = h('div', `ft-cover ft-mod-${name}`);
        el.tabIndex = -1;
        el.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key !== 'Enter' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.target !== el) return;
          e.preventDefault();
          if (onReturn) safe('onReturn', onReturn);
        });
        el.addEventListener('focusin', () => setFocus(p));
        const toCover = () => { if (!holder()) el.focus(); };
        p.term.textarea.addEventListener('focus', toCover);
        const had = p.el.contains(document.activeElement);
        p.cover = el; // renderer.js sends nothing to the shell of a covered tile
        setWas(p, ''); // nothing else is offered back while it is covered
        if (p.resume) setResume(p, null);
        clearTyped(p);
        p.el.querySelector('.pane-body').append(el);
        if (had) el.focus();
        return {
          el,
          remove() {
            if (p.cover !== el) return;
            const held = el.contains(document.activeElement);
            p.term.textarea.removeEventListener('focus', toCover);
            el.remove();
            p.cover = null;
            if (held && p.alive) p.term.focus();
          },
        };
      },
      // A line above the bottom edge of one tile. Gone when the tile closes.
      tileBar(id) {
        const p = byId.get(id);
        if (!p) return null;
        let el = p.el.querySelector(`:scope > .ft-tilebar.ft-mod-${name}`);
        if (!el) { el = h('div', `ft-tilebar ft-mod-${name}`); p.el.append(el); }
        return el;
      },
      // Something of type `mime` dragged onto a tile: handler(paneId, data).
      onTileDrop(mime, handler) {
        const tileAt = (e) => e.dataTransfer && [...e.dataTransfer.types].includes(mime) && panes().find((p) => p.el.contains(e.target));
        document.addEventListener('dragover', (e) => { if (tileAt(e)) e.preventDefault(); }, true);
        document.addEventListener('drop', (e) => { const p = tileAt(e); if (p) { e.preventDefault(); e.stopPropagation(); safe('drop', () => handler(p.id, e.dataTransfer.getData(mime))); } }, true);
      },
      // fn(paneId) -> [{ id, label, run }]: more items in that tile's right-click menu.
      tileMenu(fn) { tileMenus.push(fn); },
      onPaneState(fn) { paneListeners.add(fn); return () => paneListeners.delete(fn); },
      getPanes: () => panes().map(paneView),
      onProjectOpened(fn) { openedListeners.add(fn); return () => openedListeners.delete(fn); },
      getProjects: () => projects.map((pr) => ({ name: pr.name, root: pr.root, accent: pr.accent, shown: pr === curProject, panes: panes().filter((p) => p.tab.project === pr).map((p) => p.id) })),
      goToPane: (id) => {
        const p = byId.get(id);
        if (!p) return;
        going = true;
        try { goPane(p, { zoom: false }); } finally { going = false; }
        for (const s of [...openSurfaces, ...holds]) s.from = p; // closing what is open now lands there
      },
      // For a dialog of your own (inside a panel, say) that takes the keyboard: el is the dialog. Until you call the
      // returned function, nothing gives a terminal the keyboard. Removing el releases it too.
      holdKeyboard(el) {
        const held = { el, from: cur && cur.focused };
        holds.push(held);
        if (!el.contains(document.activeElement)) { if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.tabIndex = -1; el.focus(); }
        return () => {
          const i = holds.indexOf(held);
          if (i < 0) return;
          holds.splice(i, 1);
          if (el.contains(document.activeElement) || document.activeElement === document.body) {
            const under = openSurfaces[openSurfaces.length - 1];
            if (under && under.el.contains(el)) under.body.focus(); else giveBack(held.from);
          }
        };
      },
      screen: (id, lines = 30) => { const p = byId.get(id); return p ? paneText(p, lines) : Promise.resolve(''); },
      // The guarded path (control.js). Only for something the person has just done, or a rule they set: by: 'rule:<id>'.
      // It is meant for the agent the pane runs when you call this (or opts.expect): if that one has left by the time of
      // typing, nothing is typed. A shell prompt is refused unless opts.shell, and Enter is never pressed there.
      sendText: (pane, text, opts = {}) => {
        const p = byId.get(pane);
        const agent = p && !opts.shell ? agentName((p.info || {}).cmd) : '';
        return call('core', 'send', { pane, text, opts: chosen(pane, { ...opts, expect: opts.expect || agent || undefined }) });
      },
      // What runs in a pane at this moment: { shell, cmd, agent, bracketedPaste }
      async running(id) {
        const p = byId.get(id);
        return { ...(await call('core', 'running', { pane: id })), bracketedPaste: !!(p && p.term.modes.bracketedPasteMode) };
      },
      brief: (pane) => call('core', 'brief', { pane }), // { text, from, at } or null: what the pane was last told
      sendKeys: (pane, keys, opts = {}) => call('core', 'keys', { pane, keys: [].concat(keys), opts: chosen(pane, opts) }),
      // Answer a question from questions(): refused if the screen no longer shows that very question.
      answer: (question, key, { by } = {}) => call('core', 'answer', { pane: question.pane, opts: { key, excerpt: question.excerpt, by, jid: question.jid, run: question.run } }),
      questions: () => call('core', 'questions'), // every window
      // fn(question, key): the person answered a recognised question by typing in its tile (not through api.answer).
      onTypedAnswer(fn) { typedListeners.add(fn); return () => typedListeners.delete(fn); },
      // fn(paneId, data): what the person types in a tile, as the bytes arrive. Keep it in memory only: it can be a password.
      onTyped(fn) { keyListeners.add(fn); return () => keyListeners.delete(fn); },
      selection: (id) => { const p = byId.get(id); return p ? p.term.getSelection() : ''; }, // the text selected in that tile
      focusedPane: () => (cur && cur.focused && cur.focused.alive && cur.focused.id) || 0,
      currentTab: () => (cur ? { name: cur.name, project: cur.project.name, projectRoot: cur.project.root, panes: cur.panes.filter((p) => p.id && p.alive).map((p) => p.id), focused: (cur.focused && cur.focused.id) || 0 } : null),
      broadcasting: () => broadcast, // typing in a tile goes to every tile of its tab
      coreDialogOpen: () => !!coreBox(), // the launcher, the palette or the first-launch notice
      // Open the Overview and give it the keyboard; with a pane id, its row is selected (false if it has no row).
      openOverview({ pane } = {}) {
        setOverview(true, { focus: true });
        if (pane === undefined) return true;
        if (!ovRows.some((r) => r.p.id === pane)) { ovState.filter = 'all'; ovState.query = ovSearch.value = ''; renderPanel(); }
        const i = ovRows.findIndex((r) => r.p.id === pane);
        if (i < 0) return false;
        ovState.sel = i;
        renderPanel();
        const row = ovBody.querySelector('.ov-row.sel');
        if (row) row.scrollIntoView({ block: 'nearest' });
        return true;
      },
      // Open tiles the way `runcom new` does: { count, name, tab, project, cwd } -> { ids, … }
      openTiles: (o) => control.new({ ...o }),
      artifacts: {
        list: (o) => call('core', 'artifacts.list', o),
        scan: (projectRoot, o) => call('core', 'artifacts.scan', { ...o, projectRoot }),
        add: (a) => call('core', 'artifacts.add', a),
        read: (projectRoot, path) => call('core', 'file.read', { projectRoot, path }),
        onAdd: (fn) => listen('core.artifact', fn),
      },
      // This module's own JSON file (<userData>/features/<name>.json).
      store: (which = name) => ({
        get: () => call('core', 'store.get', { module: which }),
        set: (data) => call('core', 'store.set', { module: which, data }),
        patch: (data) => call('core', 'store.patch', { module: which, data }),
      }),
      invoke: (method, args) => call(name, method, args), // this module's main.js
      on: (event, fn) => listen(`${name}.${event}`, fn),
      // Let other modules use what this one has: provide({ … }) here, features.use('deck') there.
      provide: (obj) => { provided.set(name, obj); },
    };
  }
  // Which tile and which program a send is meant for: what the caller captured when the person chose (opts.jid and
  // opts.run, from getPanes()), else what this window knows at the moment of the call. The main process checks both.
  function chosen(pane, opts) {
    const p = byId.get(pane);
    return { ...opts, jid: opts.jid || (p && p.jid) || undefined, run: opts.run || (!opts.shell && p && p.info && p.info.run) || undefined };
  }
  const provided = new Map();

  const tileMenus = []; // api.tileMenu

  window.features = {
    _tileMenu: (id) => tileMenus.flatMap((fn) => safe('tileMenu', () => fn(id)) || []),
    register(name, setup) { safe(name, () => setup(apiFor(name))); },
    use: (name) => provided.get(name) || null,
    // core hooks (renderer.js)
    _projectOpened: (root) => { for (const f of openedListeners) safe('onProjectOpened', () => f(root)); },
    _typed: (p, data) => { for (const f of keyListeners) safe('onTyped', () => f(p.id, data)); typedInto(p, data).catch((err) => console.error('features: typed:', err)); },
    _newTerm: (term) => safe('newTerm', () => guardTerm(term)),
    _holds: () => !going && !!holder(), // the highlight stays on the tile the person was in
    _inSurface: () => !!(document.activeElement && document.activeElement.closest('.ft-surface')),
    _paneState: (p) => safe('paneState', () => changed(p)),
    _paneClosed: (p) => safe('paneClosed', () => changed(p, true)),
  };
})();
