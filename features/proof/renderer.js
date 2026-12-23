// SPDX-License-Identifier: Apache-2.0
// Before and after: the view. Owner: lead. Contract: build/w1/proof-contract.md.
(function () {
  'use strict';
  window.features.register('proof', (api) => {
    const h = api.h;
    const RESULT = /\.(png|jpe?g|gif|webp|svg|html?)$/i;
    const WIN = `w${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const seen = new Map(); // pane id -> { state, root }
    const barShown = new Map(); // pane id -> the check that drew its bar (a later one wins)
    let sent = '';
    let sentAt = 0;
    let opened = ''; // a folder the person asked about, watched even with no agent in it
    let watching = Promise.resolve();

    const quiet = () => document.documentElement.classList.contains('tour-running');
    const agentPanes = () => api.getPanes().filter((p) => p.agent && p.projectRoot);
    function watch(force) {
      const roots = [...new Set(agentPanes().map((p) => p.projectRoot).concat(opened || []))].sort();
      const key = roots.join('\n');
      if (!force && key === sent && Date.now() - sentAt < 5000) return watching;
      if (!roots.length && !sent) return watching; // nothing to say yet
      sent = key;
      sentAt = Date.now();
      watching = api.invoke('watch', { roots, win: WIN }).catch((e) => ({ ok: false, refused: [], error: e.message }));
      return watching;
    }
    setInterval(() => watch(false), 5000);

    // ----- the control on a tile -----
    function dropBar(id) {
      barShown.delete(id);
      const el = api.getPanes().some((p) => p.id === id) && api.tileBar(id);
      if (el) el.remove();
    }
    // named: files a report names. Without them, the bar appears only when something changed.
    async function offer(paneId, root, named = []) {
      if (quiet() || !root) return;
      const mine = Symbol('check');
      barShown.set(paneId, mine);
      await watch(false);
      let items;
      try { ({ items } = await api.invoke('changes', { root, named })); } catch (e) { console.error('proof:', e.message); return; }
      if (barShown.get(paneId) !== mine) return;
      const changed = items.filter((i) => ['changed', 'new', 'deleted'].includes(i.state));
      // (an unchanged file is only ever listed because the report named it; its path there may be spelt through a link)
      const same = named.length ? items.filter((i) => i.state === 'unchanged') : [];
      if (!changed.length && !same.length) return dropBar(paneId);
      const bar = api.tileBar(paneId);
      if (!bar) return;
      const words = changed.length ? `${changed.length} file${changed.length > 1 ? 's' : ''} changed` : 'nothing changed';
      const open = h('button', 'proof-open', `Before and after: ${words}`);
      open.title = 'Images and pages in this project, as they were and as they are now. Click to compare (also in ⌘⇧P).';
      open.onclick = () => show(root, named, (changed[0] || same[0]).path);
      const close = h('button', 'proof-dismiss', '×');
      close.title = 'Hide';
      close.setAttribute('aria-label', 'Hide Before and after');
      close.onclick = () => dropBar(paneId);
      bar.replaceChildren(open, close);
    }

    api.onPaneState((p) => {
      const was = seen.get(p.id);
      if (p.state === 'closed') { seen.delete(p.id); barShown.delete(p.id); return; }
      seen.set(p.id, { state: p.state, root: p.projectRoot });
      if (!p.agent || !p.projectRoot) return;
      const before = was ? was.state : null;
      if (p.state === 'working' && before !== 'working' && before !== 'needs') {
        // A new piece of work: "before" is how things are now. Not while another agent here is mid-task: its "before" would move.
        dropBar(p.id);
        const busy = agentPanes().some((o) => o.id !== p.id && o.projectRoot === p.projectRoot && (o.state === 'working' || o.state === 'needs'));
        watch(false).then(() => { if (!busy) return api.invoke('mark', { root: p.projectRoot }); }).catch((e) => console.error('proof:', e.message));
      } else {
        watch(false);
        if (p.state === 'done' && before !== 'done' && !barShown.has(p.id)) offer(p.id, p.projectRoot);
      }
    });
    api.artifacts.onAdd((a) => {
      const named = (a.files || []).map((f) => f.path).filter((f) => RESULT.test(f));
      if (a.pane && a.source === 'report' && named.length) offer(a.pane, a.projectRoot, named);
    });

    // ----- the view -----
    const view = { root: '', named: [], items: [], notes: [], at: 0, version: '', error: '', turn: 0 };
    const surface = api.registerOverlay({ id: 'proof', label: 'Before and after', kind: 'full', onClose: () => { view.turn++; document.documentElement.classList.remove('proof-viewing'); } });
    const list = h('div', 'proof-list');
    list.setAttribute('role', 'listbox');
    const detail = h('div', 'proof-detail');
    const note = h('p', 'proof-note');
    const key = (k) => h('span', 'kc', k);
    const done = h('button', 'proof-close', 'Close ');
    done.append(key('Esc'));
    done.onclick = () => surface.close();
    const head = h('div', 'proof-head');
    const hint = h('p', 'proof-honest', 'Changed does not mean correct: Runcom only shows what is different. ');
    hint.append(key('↑'), ' ', key('↓'), ' choose a file');
    head.append(h('h2', '', 'Before and after'), hint, done);
    const cols = h('div', 'proof-cols');
    cols.append(list, detail);
    surface.body.classList.add('proof-body');
    surface.body.append(head, note, cols);

    const time = (t) => (t ? new Date(t).toLocaleString([], { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' }) : 'an unknown time');
    const source = (from) => (from === 'git' ? 'from git (a commit)' : 'Runcom\'s copy');
    // "taken" and "saved" are different clocks: a copy taken now of an old file is later than the file's own time
    const earlier = (side) => (side.from === 'git' ? `a git commit of ${time(side.at)}` : `Runcom's copy, taken ${time(side.at)}`);
    const WORD = { changed: 'Changed', unchanged: 'Nothing changed', new: 'New', deleted: 'Deleted', nobefore: 'No earlier version', toobig: 'Too big to compare' };
    const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const text = (side) => ({ text: side ? new TextDecoder().decode(bytes(side.base64)) : '' });
    const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
    const image = (side, path) => ({ base64: side.base64, mime: MIME[path.split('.').pop().toLowerCase()] });

    function drawList() {
      note.textContent = [view.error, ...view.notes].filter(Boolean).join(' ');
      note.hidden = !note.textContent;
      if (!view.items.length) {
        list.replaceChildren();
        detail.replaceChildren(h('p', 'proof-empty', view.error ? 'Nothing to show.' : 'Nothing changed: no image or HTML page in this project differs from how Runcom first saw it for this task. Runcom starts keeping copies when an agent runs here. Press Esc to close.'));
        return;
      }
      list.replaceChildren(...view.items.map((item, i) => {
        const b = h('button', `proof-item proof-${item.state}`);
        b.setAttribute('role', 'option');
        b.setAttribute('aria-selected', String(i === view.at));
        b.append(h('span', 'proof-file', item.rel), h('span', 'proof-state', WORD[item.state] || item.state));
        b.onclick = () => select(i);
        return b;
      }));
    }
    function select(i, version = '') {
      view.at = Math.max(0, Math.min(i, view.items.length - 1));
      view.version = version;
      drawList();
      const on = list.children[view.at];
      if (on) { on.focus(); on.scrollIntoView({ block: 'nearest' }); }
      drawDetail();
    }
    async function drawDetail() {
      const mine = ++view.turn;
      const item = view.items[view.at];
      if (!item) return;
      const title = h('h3', 'proof-title', item.rel);
      detail.replaceChildren(title, h('p', '', 'Reading…'));
      let pair;
      try { pair = await api.invoke('pair', { root: view.root, path: item.path, versionId: view.version || undefined }); } catch (e) {
        if (mine === view.turn) detail.replaceChildren(title, h('p', 'proof-error', `Could not read this file: ${e.message}. Press ↓ for the next one, or Esc to close.`));
        return;
      }
      if (mine !== view.turn) return;
      const { before, after } = pair;
      const state = (pair.item || item).state;
      const when = h('p', 'proof-when', [before ? `Before: ${earlier(before)}.` : '', after ? `After: the file now, saved ${time(after.at)}.` : ''].join(' '));
      const summary = h('p', 'proof-summary', '');
      const box = h('div', 'proof-compare');
      const parts = [title, when];
      if (pair.versions && pair.versions.length > 1) {
        const pick = h('select', 'proof-versions');
        pick.setAttribute('aria-label', 'Compare with an earlier version');
        for (const v of pair.versions) { const o = h('option', '', `${time(v.at)}, ${source(v.from)}`); o.value = v.id; o.selected = before && before.id === v.id; pick.append(o); }
        pick.onchange = () => { view.version = pick.value; drawDetail(); };
        const label = h('label', 'proof-pick', 'Compare with ');
        label.append(pick);
        parts.push(label);
      }
      detail.replaceChildren(...parts, summary, box);
      const say = (s) => { summary.textContent = s; };
      if (state === 'toobig') return say('Too big to compare here (images over 5 MB and pages over 2 MB are not kept).');
      if (state === 'nobefore' || (!before && !after)) return say('There is no earlier version of this file: Runcom had not seen it and git does not have it.');
      try {
        if (item.kind === 'image' && !(before && after)) {
          say(after ? 'New file: there is no earlier version to compare with.' : 'This file was deleted. This is how it was.');
          const img = h('img', 'proof-single');
          const side = after || before;
          img.alt = item.rel;
          img.src = `data:${image(side, item.path).mime};base64,${side.base64}`;
          box.append(img);
          return undefined;
        }
        const out = item.kind === 'image'
          ? await window.proofImage.render(box, { before: image(before, item.path), after: image(after, item.path), h })
          : await window.proofHtml.render(box, { before: text(before), after: text(after), h });
        if (mine !== view.turn) return undefined;
        // What the files are outranks what the picture shows: different bytes are never "nothing changed".
        if (!before) say('New file: there is no earlier version to compare with.');
        else if (!after) say('This file was deleted. This is how it was.');
        else if (before.base64 === after.base64) say(`Nothing changed: the file is the same as ${earlier(before)}.`);
        else say(out.summary);
        if (/\.svg$/i.test(item.path) && [before, after].some((s) => s && /(href\s*=\s*["']?|url\(\s*["']?)(https?:)?\/\//i.test(new TextDecoder().decode(bytes(s.base64))))) say(`${summary.textContent} Outside pictures are left out.`);
      } catch (e) { say(`Could not compare these two: ${e.message}`); }
      return undefined;
    }

    async function refresh(path) {
      const root = view.root;
      const keep = path || (view.items[view.at] || {}).path;
      const old = view.items[view.at];
      try {
        const out = await api.invoke('changes', { root, named: view.named });
        if (root !== view.root) return;
        view.items = out.items;
        view.notes = out.notes || [];
        view.error = '';
      } catch (e) { view.items = []; view.notes = []; view.error = e.message; }
      const i = view.items.findIndex((x) => x.path === keep);
      view.at = Math.max(0, i);
      drawList();
      const now = view.items[view.at];
      // the right side is redrawn only when its file is another or has changed again
      if (path || !now || !old || now.path !== old.path || now.afterAt !== old.afterAt || now.state !== old.state) drawDetail();
    }
    async function show(root, named = [], path = '') {
      opened = root;
      Object.assign(view, { root, named, items: [], notes: [], at: 0, version: '', error: '' });
      surface.open();
      document.documentElement.classList.add('proof-viewing');
      list.replaceChildren();
      detail.replaceChildren(h('p', '', 'Looking for changes…'));
      note.hidden = true;
      const w = await watch(true);
      const refused = ((w && w.refused) || []).find((r) => r.root === root);
      await refresh(path);
      if (refused) { view.error = `Runcom does not watch this folder: ${refused.why}`; drawList(); }
      const on = list.children[view.at];
      if (on && surface.isOpen) on.focus();
    }
    surface.el.addEventListener('keydown', (e) => {
      const outlines = e.key === 'o' && !e.metaKey && !e.ctrlKey && list.contains(e.target) && detail.querySelector('.pi-toggle');
      if (outlines) { e.preventDefault(); outlines.click(); return; }
      if (e.target.tagName === 'SELECT' || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
      e.preventDefault();
      select(view.at + (e.key === 'ArrowDown' ? 1 : -1));
    });
    let later = 0;
    api.on('changed', ({ root }) => {
      if (!surface.isOpen || root !== view.root) return;
      clearTimeout(later);
      later = setTimeout(() => refresh(), 500);
    });

    api.registerCommand({
      id: 'open', section: 'View', label: 'Before and after: what changed',
      run: () => {
        const tab = api.currentTab();
        if (tab && tab.projectRoot) return show(tab.projectRoot);
        Object.assign(view, { root: '', items: [], notes: [], error: 'This tab is in no project folder. Open a project, then choose this again.' });
        surface.open();
        return drawList();
      },
    });
    api.registerCommand({
      id: 'clear', section: 'View', label: 'Before and after: delete the copies Runcom kept',
      run: async () => {
        Object.assign(view, { root: '', items: [], notes: [], error: '' });
        surface.open();
        list.replaceChildren();
        try {
          await api.invoke('clear', {});
          detail.replaceChildren(h('p', 'proof-empty', 'Deleted every copy Runcom had kept. Your own files were not touched. New copies start from how files are now. Press Esc to close.'));
        } catch (e) { detail.replaceChildren(h('p', 'proof-error', `Could not delete the copies: ${e.message}`)); }
        note.hidden = true;
      },
    });
  });
}());
