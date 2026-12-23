// SPDX-License-Identifier: Apache-2.0
// Module "wall": the Team wall, every tile of the project as a large card. Owner: the "live" engineer.
// Nothing here types into a tile: the wall only reads, and on the person's Return or click goes to one.
(function () {
  'use strict';
  const POLL = 1000; // rename, title, a new idle tile, busy and a project switch fire no event
  const RECHECK = 5000; // what runs in a busy tile is asked about again: it may have been replaced
  const AT_ONCE = 3; // each question to the main process lists every process: never fifty at once

  window.features.register('wall', (api) => {
    const h = api.h;
    const wall = api.registerOverlay({ kind: 'full', label: 'Team wall', onOpen: opened, onClose: closed });
    api.registerCommand({ id: 'open', label: 'Team wall', section: 'View', shortcut: 'meta+shift+o', run: toggle });
    let fromOverview = false; // the keyboard was in the Overview when the wall was opened: closing gives it back there
    function toggle() {
      if (!wall.isOpen) fromOverview = !!(document.activeElement && document.activeElement.closest('#overview'));
      wall.toggle();
    }

    const title = h('span', 'wall-title');
    const count = h('span', 'wall-count');
    const head = h('header', 'wall-head');
    const keys = h('span', 'wall-keys');
    keys.append(h('kbd', '', '← → ↑ ↓'), ' move · ', h('kbd', '', '↵'), ' opens the tile · ', h('kbd', '', 'Esc'), ' back');
    head.append(title, count, keys);
    const grid = h('div', 'wall-grid');
    const empty = h('p', 'wall-empty', 'No tiles in this project yet. Press Esc to go back, then ⌘T to make one.');
    wall.body.append(head, grid);

    const cards = new Map(); // "id:jid" -> { key, id, jid, el, shape, word, who, line, age }
    let order = []; // keys, in the tiles' own order: never sorted by state
    let selected = '';
    let cols = 1;
    let armed = null; // { key, code }: a Return that went down inside the wall, not a repeat, and is not yet let go
    let timer = 0;
    let soon = 0;
    const runs = new Map(); // "jid:run" -> { value, at, busy }

    function opened() {
      armed = null;
      selected = '';
      const from = api.focusedPane();
      refresh();
      select(order.find((k) => cards.get(k).id === from) || selected, true);
      clearInterval(timer);
      timer = setInterval(refresh, POLL);
    }
    function closed() {
      armed = null;
      clearInterval(timer);
      clearTimeout(soon);
      timer = soon = 0;
      runs.clear();
      // after the surface has given the keyboard to the tile behind (and not if the Overview has been closed since)
      if (fromOverview) queueMicrotask(() => { if (!wall.isOpen && document.body.classList.contains('ov-open')) api.openOverview(); });
    }
    // Several changes at once draw once.
    function later() {
      if (!wall.isOpen || soon) return;
      soon = setTimeout(() => { soon = 0; refresh(); }, 0);
    }
    api.onPaneState(later);
    window.addEventListener('resize', later);
    window.addEventListener('blur', () => { armed = null; });

    // What is in a busy tile now: without it, a report left by an agent that has since exited would show as current.
    // Asked of the main process, so remembered for that tile and program (jid:run) and rechecked every few seconds.
    let asking = 0;
    function runOf(pane) {
      if (!pane.busy || pane.state === 'needs') return null;
      const key = `${pane.jid}:${pane.run}`;
      let r = runs.get(key);
      if (!r) runs.set(key, (r = { value: null, at: 0, busy: false }));
      if (!r.busy && asking < AT_ONCE && Date.now() - r.at >= RECHECK) {
        r.busy = true;
        asking++;
        const before = JSON.stringify(r.value);
        api.running(pane.id).then((v) => v, () => null).then((v) => {
          asking--;
          r.value = v;
          r.busy = false;
          r.at = Date.now();
          // draw again for news, and so that the tiles still waiting their turn get it
          if (runs.get(key) === r && (JSON.stringify(v) !== before || [...runs.values()].some((x) => !x.at && !x.busy))) later();
        });
      }
      return r.value;
    }

    const set = (el, text) => { if (el.textContent !== text) el.textContent = text; };
    const age = (since) => {
      if (!since) return '';
      const min = Math.floor((Date.now() - since) / 60000);
      return min < 1 ? 'now' : min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 1440)} d`;
    };

    function makeCard(key, pane) {
      const el = h('button', 'wall-card');
      el.type = 'button';
      el.tabIndex = -1; // the keyboard stays on the wall itself; the selection is aria-selected
      const state = h('div', 'wall-state');
      const c = { key, id: pane.id, jid: pane.jid, el, shape: h('span', 'wall-shape'), word: h('span', 'wall-word'), who: h('div', 'wall-who'), line: h('div', 'wall-line'), age: h('div', 'wall-age') };
      state.append(c.shape, c.word);
      el.append(state, c.who, c.line, c.age);
      el.addEventListener('mousedown', (e) => e.preventDefault());
      el.addEventListener('click', () => open(key));
      return c;
    }

    function refresh() {
      if (!wall.isOpen) return;
      const project = api.getProjects().find((p) => p.shown);
      const byPane = new Map(api.getPanes().map((p) => [p.id, p]));
      const panes = (project ? project.panes : []).map((id) => byPane.get(id)).filter(Boolean);
      const before = order;
      order = panes.map((p) => `${p.id}:${p.jid}`);
      for (const [key, c] of cards) if (!order.includes(key)) { c.el.remove(); cards.delete(key); }
      let needs = 0;
      let failed = 0;
      let unknown = 0;
      panes.forEach((pane, i) => {
        const key = order[i];
        let c = cards.get(key);
        if (!c) cards.set(key, (c = makeCard(key, pane)));
        const d = window.wallState.describe(pane, runOf(pane));
        if (d.needs) needs++;
        else if (d.key === 'failed') failed++;
        else if (d.key === 'unknown') unknown++;
        if (c.el.dataset.state !== d.key) c.el.dataset.state = d.key;
        set(c.shape, d.shape);
        set(c.word, d.word);
        set(c.who, d.who);
        set(c.line, d.line || '');
        set(c.age, age(d.since));
        if (grid.children[i] !== c.el) grid.insertBefore(c.el, grid.children[i] || null);
      });
      set(title, project ? project.name : '');
      // "nothing needs you" only when that is known: a tile it cannot tell about may be sitting at a question
      const rest = [failed && `${failed} failed`, unknown && `${unknown} can't tell`].filter(Boolean);
      const first = needs ? `${needs} ${needs === 1 ? 'needs' : 'need'} you` : rest.length ? 'none says it needs you' : 'nothing needs you';
      set(count, [first, ...rest].join(' · '));
      count.dataset.needs = String(needs);
      // only while there are no cards: style.css counts the grid's children
      if (order.length) empty.remove(); else grid.append(empty);
      layout();
      // the selection stays on its tile; if that one has gone, on the tile that took its place
      const was = before.indexOf(selected);
      select(order.includes(selected) ? selected : order[Math.max(0, Math.min(was, order.length - 1))] || '', !order.includes(selected));
    }

    function layout() {
      const g = window.wallLayout.grid(order.length, grid.clientWidth, grid.clientHeight); // the header is filled by now
      cols = Math.max(1, g.cols);
      grid.style.setProperty('--wall-cols', String(cols));
      for (const [name, v] of [['card-h', g.cardH], ['word', g.word], ['name', g.name], ['line', g.line]]) grid.style.setProperty(`--wall-${name}`, `${v}px`);
      grid.classList.toggle('wall-scroll', !!g.scroll);
      grid.classList.toggle('wall-noline', !g.line);
    }

    function select(key, scroll) {
      if (key !== selected) armed = null;
      selected = key;
      for (const c of cards.values()) {
        const on = String(c.key === key);
        if (c.el.getAttribute('aria-selected') !== on) c.el.setAttribute('aria-selected', on);
      }
      if (scroll && cards.has(key)) cards.get(key).el.scrollIntoView({ block: 'nearest' });
    }

    function move(arrow) {
      const n = order.length;
      const i = order.indexOf(selected);
      if (i < 0) return;
      let j = i + { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[arrow];
      // down into a shorter last row lands on its last card
      if (arrow === 'ArrowDown' && j >= n && Math.floor(i / cols) < Math.floor((n - 1) / cols)) j = n - 1;
      if (j >= 0 && j < n) select(order[j], true);
    }

    function open(key) {
      const c = cards.get(key);
      if (!c) return;
      if (!api.getPanes().some((p) => p.id === c.id && p.jid === c.jid)) return refresh(); // closed, or the number is another tile now
      fromOverview = false; // the person chose a tile
      wall.close();
      api.goToPane(c.id);
    }

    // SAFETY: the Return that opens a tile must never reach it (it may be at an approval question). So every Return is
    // swallowed here, and the tile is opened only when a Return that went down in the wall, afresh, is let go: by then
    // there are no more repeats to come. A Return still held from the palette is a repeat, and its release opens nothing.
    wall.el.addEventListener('keydown', (e) => {
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
      if (e.key === 'Enter') {
        e.preventDefault();
        if (!e.repeat && plain) armed = { key: selected, code: e.code };
      } else if (/^Arrow(Left|Right|Up|Down)$/.test(e.key)) {
        e.preventDefault();
        if (plain) move(e.key);
      } else if (e.key === ' ' || e.key === 'Tab') e.preventDefault();
    });
    wall.el.addEventListener('keyup', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (e.key !== 'Enter' || !armed || armed.code !== e.code) return;
      const { key } = armed;
      armed = null;
      if (key === selected) open(key);
    });
  });
})();
