// SPDX-License-Identifier: Apache-2.0
// File viewer: the shell. A docked panel beside the tiles, the header buttons, reload on change, the states and the
// file picker. What a file looks like is up to the views in views/ (files-contract.md). Read-only, always: nothing here
// writes a file or sends anything to a tile.
'use strict';
(function () {
  window.features.register('files', (api) => {
    const h = api.h;
    const roots = () => api.getProjects().map((p) => p.root).filter(Boolean);
    const panel = api.registerPanel({ label: 'File viewer', onClose: stop });
    panel.el.classList.add('files-panel');

    const title = h('span', 'files-name');
    const mark = h('span', 'files-mark', '● changed');
    const where = h('div', 'files-where');
    const button = (cls, text, tip, onClick) => { const b = h('button', cls, text); b.type = 'button'; b.title = tip; b.onclick = onClick; return b; };
    const bChanges = button('files-changes', 'Changes', 'Compare with the last commit', () => setMode(mode === 'diff' ? primary() : 'diff'));
    const bSource = button('files-source', 'Source', 'Show the source text', () => setMode(mode === 'text' ? 'rich' : 'text'));
    const bOpen = button('files-open', 'Open in default app', 'Open in the default macOS app', openDefault);
    const bReveal = button('files-reveal', 'Show in Finder', 'Show in Finder', reveal);
    const bCopy = button('files-copy', 'Copy path', 'Copy the full path', copyPath);
    const bClose = button('files-close', '✕', 'Close (Esc)', () => panel.close());
    bClose.setAttribute('aria-label', 'Close file viewer');
    const top = h('div', 'files-top');
    top.append(title, mark, h('span', 'files-gap'), bClose);
    const bar = h('div', 'files-bar');
    const tools = h('div', 'files-tools'); // the current view's own buttons
    bar.append(bChanges, bSource, tools, h('span', 'files-gap'), bOpen, bReveal, bCopy);
    const note = h('div', 'files-status');
    note.setAttribute('role', 'status');
    const stage = h('div', 'files-stage');
    const strip = h('div', 'files-tabs');
    strip.setAttribute('role', 'tablist');
    strip.setAttribute('aria-label', 'Open files');
    panel.body.append(strip, top, where, bar, note, stage);

    let file = null; // the file shown (see files-contract.md)
    let asked = ''; // the path as it was asked for
    let view = null; // the view on screen
    let mode = '';
    let seq = 0; // a later open or close wins over an earlier one still loading
    let timer = 0;
    let noteTimer = 0;
    let origin = null; // where the keyboard was before the viewer opened
    // Pinned files stay until their tab is closed (for as long as the window lives). At most one other: the preview.
    const PINS = 12;
    let tabs = []; // [{ path, pinned }]

    const setStatus = (text, keep) => {
      clearTimeout(noteTimer);
      note.textContent = text || '';
      if (text && !keep) noteTimer = setTimeout(() => { note.textContent = ''; }, 4000);
    };
    const act = (method, done) => () => file || asked ? api.invoke(method, { path: (file && file.asked) || asked, roots: roots() }).then(() => done && setStatus(done), (e) => setStatus(e.message)) : undefined;
    function openDefault() {
      // a file that would run when opened asks for a second press
      if (file && file.runs && bOpen.dataset.sure !== file.path) { bOpen.dataset.sure = file.path; setStatus('Opening this file would run it. Press "Open in default app" again to do that.', true); return undefined; }
      return act('openDefault')();
    }
    function reveal() { return act('reveal')(); }
    function copyPath() { return act('copyPath', 'Path copied')(); }

    // What a view is given.
    const viewApi = {
      h,
      toolbar: tools,
      setStatus,
      monaco: () => window.filesMonaco.load(),
      readHead: async () => (await api.invoke('head', { path: file.path, roots: roots() })).text,
      readAsset: async (rel) => (await api.invoke('asset', { from: file.path, rel, roots: roots() })).dataUrl,
      openDefault, reveal, copyPath,
    };

    const primary = () => (window.filesViews.can('rich', file) ? 'rich' : 'text');
    function drop() {
      if (view) { try { view.dispose(); } catch (e) { console.error('files: dispose:', e); } }
      view = null; mode = '';
      tools.replaceChildren();
      stage.replaceChildren();
    }
    function message(text, kind) {
      drop();
      const p = h('p', `files-state files-state-${kind}`, text);
      if (kind === 'error') p.setAttribute('role', 'alert');
      stage.append(p);
    }
    function buttons() {
      const ok = !!file;
      mark.hidden = !(ok && file.git.changed);
      mark.textContent = ok && file.git.isNew ? '● new' : '● changed';
      bChanges.hidden = !(ok && window.filesViews.can('diff', file));
      bSource.hidden = !(ok && window.filesViews.can('rich', file) && window.filesViews.can('text', file));
      bChanges.setAttribute('aria-pressed', String(mode === 'diff'));
      bSource.setAttribute('aria-pressed', String(mode === 'text'));
      bOpen.hidden = bCopy.hidden = !ok;
      bReveal.hidden = !asked;
    }
    async function setMode(next, { focus = true } = {}) {
      const mine = seq;
      drop();
      mode = next;
      buttons();
      const v = window.filesViews.get(next);
      if (!v || !window.filesViews.can(next, file)) return message(file.kind === 'folder' ? 'This is a folder or an app bundle.' : 'This file cannot be shown here.', 'empty');
      const box = h('div', `files-view files-view-${next}`);
      stage.append(box);
      view = v;
      try {
        await v.render(box, file, viewApi);
        if (mine === seq && focus && view === v) focusView();
      } catch (e) {
        console.error('files:', e);
        if (mine === seq && view === v) message(`Could not show this file: ${e.message}`, 'error');
      }
    }
    const inPanel = () => panel.el.contains(document.activeElement);
    function focusView() {
      if (view && view.focus) view.focus(); else panel.body.focus();
    }

    async function load() {
      const mine = ++seq;
      const r = await api.invoke('open', { path: asked, roots: roots() });
      return mine === seq && panel.isOpen ? r : null;
    }
    // ----- tabs -----
    const nameOf = (p) => p.slice(p.lastIndexOf('/') + 1);
    function keep(path, pin) {
      let tab = tabs.find((t) => t.path === path);
      if (!tab) {
        tab = { path, pinned: false };
        const preview = tabs.findIndex((t) => !t.pinned);
        if (preview < 0) tabs.push(tab); else if (pin) tabs.splice(preview, 0, tab); else tabs[preview] = tab;
      }
      if (pin) tab.pinned = true;
      const pinned = tabs.filter((t) => t.pinned);
      if (pinned.length > PINS) tabs.splice(tabs.indexOf(pinned.find((t) => t.path !== path)), 1);
    }
    function drawTabs() {
      strip.hidden = !tabs.some((t) => t.pinned); // a preview alone has its name in the title
      strip.replaceChildren(...tabs.map((t) => {
        const item = h('div', `files-tab${t.path === asked ? ' on' : ''}${t.pinned ? '' : ' preview'}`);
        const pick = button('files-tab-name', nameOf(t.path), t.pinned ? t.path : `${t.path} (preview: double-click to keep it)`, () => { if (t.path !== asked) open(t.path, { pin: t.pinned }); });
        pick.setAttribute('role', 'tab');
        pick.setAttribute('aria-selected', String(t.path === asked));
        pick.ondblclick = () => { t.pinned = true; drawTabs(); };
        const x = button('files-tab-close', '✕', 'Close this file', () => closeTab(t));
        x.setAttribute('aria-label', `Close ${nameOf(t.path)}`);
        item.append(pick, x);
        return item;
      }));
      const on = strip.querySelector('.on');
      if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    function closeTab(tab) {
      const i = tabs.indexOf(tab);
      if (i < 0) return;
      tabs.splice(i, 1);
      if (tab.path !== asked) { drawTabs(); return; }
      const next = tabs[Math.min(i, tabs.length - 1)];
      if (next) open(next.path, { pin: next.pinned });
      else panel.close();
    }

    // Open a file. pin: it stays as a tab (double-click, Return, the picker), else it is the preview, which the next
    // one replaces. keepFocus: the keyboard stays where it is (a single click in the explorer).
    async function open(path, { keepFocus = false, pin = false } = {}) {
      const active = document.activeElement;
      if (!panel.el.contains(active)) origin = active;
      // the second click of a double-click: the file is already on screen, so it only has to stay
      const same = panel.isOpen && path === asked && !!file && !!view;
      panel.open();
      if (keepFocus && origin && origin.isConnected) origin.focus();
      keep(path, pin);
      if (same) { drawTabs(); if (!keepFocus) focusView(); return; }
      asked = path;
      drawTabs();
      file = null;
      delete bOpen.dataset.sure;
      title.textContent = path.slice(path.lastIndexOf('/') + 1);
      where.textContent = path;
      where.title = path;
      setStatus('');
      message('Loading…', 'loading');
      buttons();
      clearInterval(timer);
      let r;
      try { r = await load(); } catch (e) { message(`Could not open this file: ${e.message}`, 'error'); return; }
      if (!r) return;
      if (r.refused) { watch(); message(r.refused, 'error'); return; }
      file = r;
      watch(); // after `file`: it remembers what was read
      where.textContent = file.rel;
      where.title = file.path;
      await setMode(primary(), { focus: !keepFocus });
    }

    // ----- changed on disk -----
    let sig = '', ticks = 0, busy = false;
    const sigOf = (s) => (s.gone ? 'gone' : `${s.real}|${s.mtime}|${s.size}|${s.ino}`);
    function watch() {
      clearInterval(timer);
      sig = file ? sigOf({ real: file.path, mtime: file.mtime, size: file.size, ino: file.ino }) : '';
      ticks = 0;
      timer = setInterval(tick, 1000);
    }
    async function tick() {
      if (busy || !panel.isOpen || !asked) return;
      busy = true;
      const mine = seq;
      try {
        const s = await api.invoke('stat', { path: asked, roots: roots() });
        if (mine !== seq) return;
        const now = sigOf(s);
        if (!file) { if (!s.gone) { file = null; sig = now; await reload(); } return; } // it has appeared, or come back inside
        if (s.gone) {
          if (s.code === 'OUTSIDE') { file = null; buttons(); message('This is now a link to a file outside the open projects, so it is not shown.', 'error'); } // never keep reading it
          else if (sig !== 'gone') setStatus('Deleted on disk: this is the last version read', true);
          sig = 'gone';
          return;
        }
        if (now !== sig) { sig = now; await reload(); return; }
        if (++ticks % 4 === 0) { // a commit changes nothing in the file itself
          const g = await api.invoke('gitState', { path: file.path, roots: roots() });
          if (mine === seq && file && (g.changed !== file.git.changed || g.isNew !== file.git.isNew || g.repo !== file.git.repo || g.rev !== file.git.rev)) {
            file.git = g;
            buttons();
            if (mode === 'diff') await setMode(window.filesViews.can('diff', file) ? 'diff' : primary(), { focus: inPanel() });
          }
        }
      } catch (e) { console.error('files: watch:', e); } finally { busy = false; }
    }
    async function reload() {
      const r = await load();
      if (!r) return;
      if (r.refused) { file = null; buttons(); message(r.refused, 'error'); return; }
      const had = !!file;
      const kind = file && file.kind;
      file = r;
      sig = sigOf({ real: r.path, mtime: r.mtime, size: r.size, ino: r.ino });
      buttons();
      const focus = inPanel();
      if (had && view && view.update && kind === r.kind && window.filesViews.can(mode, r)) await view.update(r);
      else {
        const at = stage.firstElementChild && stage.firstElementChild.scrollTop;
        await setMode(had && window.filesViews.can(mode, r) ? mode : primary(), { focus });
        if (at && stage.firstElementChild) stage.firstElementChild.scrollTop = at;
      }
      if (had) setStatus('Changed on disk, reloaded');
    }

    // ----- closing and the keyboard -----
    function stop() {
      seq++;
      clearInterval(timer);
      drop();
      file = null; asked = '';
      tabs = tabs.filter((t) => t.pinned); // the preview goes with the panel
      setStatus('');
    }
    // The api gives the keyboard to a tile when a panel closes; it goes back to where it was instead.
    const closeSurface = panel.close;
    panel.close = () => {
      if (!panel.isOpen) return;
      const had = inPanel() || document.activeElement === document.body;
      closeSurface();
      if (had && origin && origin.isConnected && origin !== document.body) origin.focus();
    };
    const inExplorer = (el) => !!(el && el.closest && el.closest('#explorer'));
    const holdsKeys = () => panel.isOpen && (inPanel() || inExplorer(document.activeElement));
    // Before the api's own Esc handling: the view may use Esc first (its find box), and Esc in the explorer closes too.
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !panel.isOpen || api.coreDialogOpen() || e.target.tagName === 'INPUT' && inExplorer(e.target)) return;
      if (!(panel.el.contains(e.target) || inExplorer(e.target) || e.target === document.body)) return; // in a tile, Esc is the program's
      e.preventDefault();
      e.stopImmediatePropagation();
      if (view && view.escape && view.escape()) return;
      panel.close();
    }, true);

    // ----- "Open file…" -----
    const picker = api.registerOverlay({ id: 'files-pick', label: 'Open file' });
    picker.el.classList.add('files-picker');
    const q = h('input', 'files-query');
    q.placeholder = 'Open file: type part of its name';
    q.setAttribute('aria-label', 'File name');
    q.spellcheck = false;
    const list = h('div', 'files-list');
    list.setAttribute('role', 'listbox');
    picker.body.append(q, list);
    let names = [], shown = [], at = 0, base = '', capped = false, before = null;
    function draw() {
      const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
      const hit = names.filter((n) => words.every((w) => n.toLowerCase().includes(w)));
      const q0 = words[0] || '';
      const score = (n) => (n.slice(n.lastIndexOf('/') + 1).toLowerCase().includes(q0) ? 0 : 1);
      hit.sort((a, b) => score(a) - score(b) || a.length - b.length || a.localeCompare(b));
      shown = hit.slice(0, 100);
      at = Math.min(at, Math.max(0, shown.length - 1));
      list.replaceChildren(...shown.map((n, i) => {
        const row = h('div', `files-row${i === at ? ' sel' : ''}`);
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(i === at));
        row.append(h('b', '', n.slice(n.lastIndexOf('/') + 1)), h('span', '', n.slice(0, Math.max(0, n.lastIndexOf('/')))));
        row.onclick = () => choose(i);
        return row;
      }));
      if (!shown.length) list.append(h('p', 'files-state', names.length ? 'No file matches' : 'No files in this project'));
      else if (capped || hit.length > shown.length) list.append(h('p', 'files-state', capped ? 'This folder is very large: not every file is listed' : `${hit.length - shown.length} more: type to narrow`));
      const sel = list.querySelector('.sel');
      if (sel) sel.scrollIntoView({ block: 'nearest' });
    }
    function choose(i) {
      const n = shown[i];
      if (n === undefined) return;
      picker.close();
      if (before && before.isConnected && !panel.el.contains(before)) origin = before;
      const keep = origin;
      open(`${base.replace(/\/$/, '')}/${n}`, { pin: true }).then(() => { if (keep && !inPanel()) focusView(); });
      origin = keep;
    }
    q.addEventListener('input', () => { at = 0; draw(); });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') at = Math.min(at + 1, shown.length - 1);
      else if (e.key === 'ArrowUp') at = Math.max(at - 1, 0);
      else if (e.key === 'Enter') { e.preventDefault(); return choose(at); }
      else return undefined;
      e.preventDefault();
      return draw();
    });
    async function pick() {
      const tab = api.currentTab();
      if (!picker.isOpen) before = document.activeElement;
      picker.open();
      q.value = ''; names = []; at = 0; capped = false;
      q.focus();
      list.replaceChildren(h('p', 'files-state', 'Loading…'));
      try {
        if (!tab || !tab.projectRoot) throw new Error('No project is open');
        const r = await api.invoke('list', { root: tab.projectRoot });
        names = r.files; base = r.root; capped = r.capped;
        draw();
      } catch (e) { list.replaceChildren(h('p', 'files-state files-state-error', e.message)); }
    }
    api.registerCommand({ id: 'open', label: 'Open file…', section: 'View', run: pick });

    api.provide({
      open,
      close: () => panel.close(),
      pick,
      // ⌘F and ⌘W are menu keys (renderer.js asks here first): true when the viewer took them
      find() { if (!holdsKeys()) return false; if (view && view.find) view.find(); return true; },
      closeKey() { if (!holdsKeys()) return false; panel.close(); return true; }, // never a tile behind a preview
      state: () => ({ open: panel.isOpen, mode, tabs: tabs.map((t) => ({ ...t })), file: file && { ...file, text: undefined, dataUrl: undefined } }),
    });
  });
})();
