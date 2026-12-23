// SPDX-License-Identifier: Apache-2.0
// The card "Set up this folder for agents?". It comes by itself once per folder: when the folder is opened as a new
// project, or when the first agent is seen in it. Afterwards it is in the project menu and the command palette.
// Nothing is written before "Set up" is pressed. A card that came by itself never takes the keyboard.
(function () {
  'use strict';
  window.features.register('setup', (api) => {
    const h = api.h;
    const TITLE = 'Set up this folder for agents?';
    const settled = new Set(); // folders that need no look again in this window
    let card = null; // { root, el, release, note, holds }; holds: another folder's card waits until this one is closed
    let busy = false;

    function close() {
      if (!card) return;
      const { el, release } = card;
      card = null;
      const had = el.contains(document.activeElement);
      if (release) release();
      el.remove();
      if (had && !release && api.focusedPane()) api.goToPane(api.focusedPane());
    }
    function button(text, cls, fn) {
      const b = h('button', cls, text);
      b.type = 'button';
      b.addEventListener('click', fn);
      return b;
    }

    const folderName = (root) => root.split('/').filter(Boolean).pop() || root;
    const show = (root, el, note, holds = !note) => {
      close();
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); el.querySelector('.setup-no, .setup-x').click(); }
        e.stopPropagation(); // nothing typed here reaches a terminal
      });
      document.body.append(el);
      card = { root, el, release: null, note, holds };
    };
    // A line that stays until it is closed (never a message that fades: Undo is on it).
    function say(root, text, undoable) {
      const el = h('div', 'setup-card setup-done');
      el.setAttribute('role', 'status');
      const row = h('div', 'setup-buttons');
      if (undoable) row.append(button('Undo', 'setup-undo', () => undo(root)));
      row.append(button('✕', 'setup-x', close));
      row.lastChild.setAttribute('aria-label', 'Close');
      el.append(h('p', '', text), row);
      show(root, el, true, !!undoable); // a line with Undo on it stays until the person closes it
    }

    // The one answer to "which folder?", for the card that comes by itself, the menus and the palette: the project's
    // folder; in the Home project, the folder the focused pane (else an agent's pane) is in.
    function folderFor(root) {
      if (root !== HOME) return root;
      const panes = api.getPanes().filter((p) => p.projectRoot === HOME && p.cwd && p.cwd !== HOME);
      const p = panes.find((x) => x.id === api.focusedPane()) || panes.find((x) => x.agent);
      return p ? p.cwd : root;
    }

    async function draw(root, st, asked, changed) {
      const parts = await api.invoke('preview', { root });
      const el = h('div', 'setup-card');
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-label', TITLE);
      const notes = parts.find((p) => p.name === 'RUNCOM.md');
      const list = h('ul');
      list.append(h('li', '', 'adds a short Runcom section to CLAUDE.md and AGENTS.md (creates them if missing)'),
        h('li', '', !notes || notes.action === 'create' ? 'creates RUNCOM.md, the shared notes agents are told to read' : notes.action === 'keep' ? 'keeps your RUNCOM.md as it is' : notes.note));
      const exact = h('div', 'setup-exact');
      exact.hidden = true;
      for (const p of parts) {
        const head = { create: `${p.name} (new file)`, append: `${p.name} (added at the end; your own text is not changed)`, update: `${p.name} (its Runcom block is replaced by)` }[p.action];
        if (head) exact.append(h('b', '', head), h('pre', '', p.text));
        if (p.note) exact.append(h('p', '', p.note));
      }
      const link = button('Show what will be added', 'setup-link', () => { exact.hidden = !exact.hidden; link.textContent = exact.hidden ? 'Show what will be added' : 'Hide what will be added'; });
      const problem = h('p', 'setup-error', st.writable ? '' : `${st.reason} Agents still work here; they just won't share notes.`);
      problem.hidden = st.writable;
      const yes = button('Set up', 'setup-yes', () => apply(root, problem, JSON.stringify(parts)));
      yes.disabled = !st.writable;
      const no = button('Not now', 'setup-no', () => {
        settled.add(root);
        api.invoke('decline', { root });
        say(root, 'No changes made. To do it later: right-click the project name at the top left, then Set up for agents.');
      });
      const row = h('div', 'setup-buttons');
      row.append(yes, no);
      el.append(h('h3', '', TITLE), h('div', 'setup-folder', root), h('p', '', `This helps Claude and Codex work together in ${folderName(root)}, and share notes.`), list);
      // One card only: notes that came with the folder are spoken of here, not on a card of their own.
      if (notes && notes.unread) {
        const came = h('p', 'setup-came', 'This folder came with shared notes (RUNCOM.md). Agents are told to read them only once you have looked. ');
        const t = api.currentTab();
        // (memory.open toggles: only when Notes is closed)
        if (t && folderFor(t.projectRoot) === root && commands['memory.open']) came.append(button('Look first', 'setup-link', () => { if (!document.querySelector('.ft-surface.ft-mod-memory')) commands['memory.open'](); }));
        el.append(came);
      }
      el.append(h('p', 'setup-small', 'Nothing is written until you click Set up. You can undo it.'), link, exact, problem, row);
      show(root, el, false);
      if (changed) { problem.textContent = 'What will be added has changed. Look again, then click Set up.'; problem.hidden = false; }
      if (asked) { card.release = api.holdKeyboard(el); (st.writable ? yes : no).focus(); }
    }

    async function apply(root, problem, shown) {
      // Only what the card showed is ever written (the notes may have been accepted since it was drawn).
      if (JSON.stringify(await api.invoke('preview', { root })) !== shown) { await draw(root, await api.invoke('state', { root }), true, true); return; }
      let r;
      try { r = await api.invoke('apply', { root }); } catch (e) { r = { ok: false, error: e.message }; }
      if (!r.ok) { problem.textContent = `${r.error} Agents still work here; they just won't share notes.`; problem.hidden = false; return; }
      settled.add(root);
      const running = api.getPanes().some((p) => p.agent && (p.projectRoot === root || p.cwd === root));
      say(root, [r.line ? 'Set up. Agents started here now read RUNCOM.md' : 'Set up', ...r.messages,
        ...(running ? ['The one running now has not read it: close it and start it again'] : [])].join('. ') + '.', true);
    }
    async function undo(root) {
      const r = await api.invoke('undo', { root });
      const text = r.kept ? ['Removed what Runcom added where it could. Your own changes are kept', ...r.messages].join('. ') + '.' : 'Undone. The folder is as it was.';
      say(root, text);
    }

    // asked: the person chose it in a menu or the palette. -> false when it has to be tried again later
    async function offer(root, asked) {
      const st = await api.invoke('state', { root });
      if (asked) {
        if (st.setUp) say(root, 'This folder is set up for agents: CLAUDE.md and AGENTS.md have the Runcom section.', st.undoable);
        else if (!st.offerable) notice(st.reason || 'This folder cannot be set up.', true);
        else await draw(root, st, true);
        return true;
      }
      if (st.setUp || !st.offerable || st.answer) { settled.add(root); return true; }
      if ((card && card.holds) || api.coreDialogOpen() || document.querySelector('.fr-overlay')) return false;
      await draw(root, st, false);
      settled.add(root);
      await api.invoke('shown', { root });
      return true;
    }

    // The folders that want a card. An agent in the home project counts for the folder it was started in.
    const waiting = new Set();
    async function look() {
      if (busy) return;
      busy = true;
      try {
        if (card && !card.note) {
          const st = await api.invoke('state', { root: card.root });
          if (st.setUp) close();
        }
        for (const p of api.getPanes()) {
          if (!p.agent) continue;
          const root = p.projectRoot === HOME ? p.cwd : p.projectRoot; // as folderFor, for every agent pane
          if (root && root !== HOME && !settled.has(root)) waiting.add(root);
        }
        for (const root of waiting) if (settled.has(root) || await offer(root, false)) waiting.delete(root);
      } catch (e) { console.error('setup:', e.message); } finally { busy = false; }
    }
    setInterval(look, 1500);
    api.onProjectOpened((root) => { if (!settled.has(root)) { waiting.add(root); look(); } });

    api.registerCommand({ id: 'open', label: 'Set up for agents', section: 'Projects', run: () => { const t = api.currentTab(); if (t) offer(folderFor(t.projectRoot), true); } });
    api.provide({
      // the line in the project menu: the state, or the offer
      async menuItem(root) {
        const st = await api.invoke('state', { root: folderFor(root) });
        if (st.setUp) return { id: 'setup', label: 'Set up for agents ✓', enabled: true };
        return st.offerable ? { id: 'setup', label: 'Set up for agents', enabled: true } : null;
      },
      open: (root) => offer(folderFor(root), true),
    });
  });
})();
