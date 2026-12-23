// SPDX-License-Identifier: Apache-2.0
// Module "clips": window part. API: features/api.js.
// The clips themselves live in main.js, in memory only. Nothing here types into a pane except the "Type into pane"
// button (or Return on a destination he has moved to), and it never presses Return in the pane.
(function () {
  'use strict';
  window.features.register('clips', (api) => {
    const h = api.h;
    const MIME = 'application/x-runcom-clip';
    let data = { clips: [], removed: 0, refused: '', max: 40 };
    let pill = null;
    let selected = ''; // clip id
    let openedFrom = 0; // the pane he was in when the panel opened
    let goneNote = null; // the strip that says that pane has closed
    let loadState = 'loading'; // 'loading' | 'ready' | 'failed'
    let note = null; // { text, bad }: stays until the next action

    const button = (text, onClick, cls) => {
      const b = h('button', cls, text);
      b.type = 'button';
      b.onclick = (e) => { e.stopPropagation(); onClick(); };
      return b;
    };
    // Names, titles, project names and screen text come from programs and files: what could reorder or hide them is
    // written out, the same way main.js treats clip text (S-ALL-9).
    const visible = (t) => String(t || '')
      .replace(/\r\n?|[\u2028\u2029\u0085]/g, '\n')
      .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
      .replace(/[\u202a-\u202e\u2066-\u2069]/g, (c) => `[U+${c.charCodeAt(0).toString(16).toUpperCase()}]`);
    const age = (at) => {
      const s = Math.max(0, (Date.now() - at) / 1000);
      return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
    };
    const AGENT = { claude: 'Claude Code', codex: 'Codex' };
    const badge = (c) => (c.kind === 'you' ? 'You' : visible([AGENT[c.agent] || c.paneName, `#${c.pane}`, c.project].filter(Boolean).join(' · ')));
    const trust = (c) => (c.kind === 'you' ? '' : c.kind === 'screen' ? 'Screen copy' : c.verified ? 'verified' : 'not verified');
    const looksAsking = (t) => /\?\s*$|\(y\/n\)|\[y\/n\]|\bdo you want\b|\bwould you like\b/i.test(t);
    const paneLabel = (p) => visible(`#${p.id}${p.name ? ` ${p.name}` : p.title ? ` ${p.title}` : ''}`);
    const clipById = (id) => data.clips.find((c) => c.id === id);
    // Trap Tab inside a surface.
    const trapTab = (root, e) => {
      const all = [...root.querySelectorAll('button, textarea, [tabindex="0"]')].filter((el) => !el.disabled && !el.hidden && el.offsetParent !== null);
      if (!all.length) return;
      e.preventDefault();
      const at = all.indexOf(document.activeElement);
      all[at < 0 ? 0 : (at + (e.shiftKey ? all.length - 1 : 1)) % all.length].focus();
    };

    // ----- the panel -----
    const panel = api.registerPanel({ label: 'Clips', dock: true, onOpen: onPanelOpen, onClose: onPanelClose });
    const count = h('span', 'cl-count');
    const status = h('div', 'cl-status');
    status.setAttribute('role', 'status');
    const list = h('div', 'cl-list');
    list.tabIndex = 0;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Clips');
    const clearButton = button('Clear all', () => confirmClear());
    const head = h('div', 'cl-head');
    head.append(h('h3', 'cl-title', 'Clips'), count, button('Close', () => panel.close()));
    const tools = h('div', 'cl-tools');
    tools.append(button('Add text', () => openEditor()), button('Save from pane', () => saveFromPane()), clearButton);
    panel.body.append(head, tools, status, list, h('div', 'cl-cue', 'Typing stays in Clips.'));
    let timer = null;

    const retry = button('Try again', () => load());
    function render() {
      const n = data.clips.length;
      if (!clipById(selected)) selected = n ? data.clips[0].id : '';
      count.textContent = n >= data.max ? `${data.max} clips, the most kept` : `${n} clip${n === 1 ? '' : 's'}`;
      clearButton.hidden = !n;
      const lines = [];
      if (data.removed) lines.push(h('div', 'cl-warn', `${data.removed} older clip${data.removed === 1 ? ' was' : 's were'} removed to make room.`));
      if (data.refused) lines.push(h('div', 'cl-warn', data.refused));
      if (note) lines.push(h('div', note.bad ? 'cl-bad' : '', note.text));
      if (loadState === 'failed') lines.push(h('div', 'cl-bad', 'Could not load clips.'), retry);
      const onRetry = document.activeElement === retry;
      status.replaceChildren(...lines);
      if (onRetry && retry.isConnected) retry.focus();
      const inList = list.contains(document.activeElement);
      const rows = data.clips.map(row);
      if (!n && loadState === 'loading') rows.push(h('p', 'cl-empty', 'Loading clips…'));
      if (!n && loadState === 'ready') {
        const empty = h('div', 'cl-empty');
        empty.append(h('p', '', 'No clips yet.'), h('p', '', 'Save an agent\'s answer or your own text.'), button('Add text', () => openEditor()));
        rows.push(empty);
      }
      const top = list.scrollTop;
      list.replaceChildren(...rows);
      list.scrollTop = top;
      if (inList) list.focus();
      mark(false);
    }
    function row(c) {
      const el = h('div', 'cl-clip');
      el.id = `cl-${c.id}`;
      el.dataset.id = c.id;
      el.draggable = true;
      el.setAttribute('role', 'option');
      const top = h('div', 'cl-top');
      top.append(h('span', 'cl-badge', badge(c)), h('span', 'cl-age', age(c.at)));
      el.append(top);
      if (trust(c)) el.append(h('div', c.verified ? 'cl-trust' : 'cl-trust cl-warn', trust(c)));
      el.append(h('div', 'cl-preview', c.text.replace(/^\s*\n/, '')));
      if (looksAsking(c.text)) el.append(h('div', 'cl-warn', 'Looks like a question. Check it first.'));
      const actions = h('div', 'cl-actions');
      actions.append(button('Type into…', () => { select(c.id); openSend(c.id); }), button('Remove', () => { select(c.id); confirmRemove(c.id); }));
      el.append(actions);
      el.onclick = () => { select(c.id); list.focus(); };
      el.ondragstart = (e) => { e.dataTransfer.setData(MIME, c.id); e.dataTransfer.effectAllowed = 'copy'; };
      return el;
    }
    function mark(scroll) {
      for (const el of list.querySelectorAll('.cl-clip')) {
        const on = el.dataset.id === selected;
        el.classList.toggle('on', on);
        el.setAttribute('aria-selected', String(on));
        if (on) { list.setAttribute('aria-activedescendant', el.id); if (scroll) el.scrollIntoView({ block: 'nearest' }); }
      }
    }
    const select = (id) => { selected = id; mark(true); };
    const say = (text, bad = false) => { note = text ? { text, bad } : null; if (panel.isOpen) render(); };

    // Never opened behind a card, bar or full view of another feature: it would take the keyboard from what he sees.
    const toggle = () => { if (panel.isOpen || !document.querySelector('.ft-surface:not(.ft-right):not(#ft-clips-dialog)')) panel.toggle(); };
    function focusPanel() {
      if (!panel.isOpen || dialog.isOpen) return;
      (data.clips.length ? list : list.querySelector('button') || panel.body).focus();
    }
    const focusedPane = () => (typeof cur !== 'undefined' && cur && cur.focused && cur.focused.id) || 0; // the API has no "focused pane"
    // The pane he opened this from has closed: say so, and see that the keyboard is in a pane, not nowhere.
    function afterClose() {
      const all = api.getPanes();
      if (!openedFrom || all.some((p) => p.id === openedFrom)) return;
      openedFrom = 0;
      let now = focusedPane();
      if (!document.activeElement || document.activeElement === document.body) {
        const shown = api.getProjects().find((p) => p.shown);
        const to = focusedPane() || (shown && shown.panes[0]) || (all[0] && all[0].id);
        if (to) { api.goToPane(to); now = to; }
      }
      if (!goneNote) goneNote = api.slot('bottom');
      const p = api.getPanes().find((x) => x.id === now);
      goneNote.replaceChildren(h('div', 'cl-gone', `The pane you were in has closed.${p ? ` Typing goes to ${paneLabel(p)}.` : ''}`));
      const clear = () => {
        goneNote.replaceChildren();
        document.removeEventListener('keydown', clear, true);
        document.removeEventListener('mousedown', clear, true);
      };
      document.addEventListener('keydown', clear, true); // it stays until his next action
      document.addEventListener('mousedown', clear, true);
    }
    function onPanelOpen() {
      openedFrom = focusedPane();
      note = null;
      selected = data.clips.length ? data.clips[0].id : '';
      render();
      focusPanel();
      load().then(focusPanel);
      timer = setInterval(render, 30000); // the ages
    }
    function onPanelClose() {
      clearInterval(timer);
      dialog.close();
      api.invoke('seen').catch(() => {});
      setTimeout(afterClose); // after api.js has put the keyboard back
    }
    panel.el.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') return trapTab(panel.el, e);
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const i = data.clips.findIndex((c) => c.id === selected);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = data.clips[Math.max(0, Math.min(data.clips.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (next) { select(next.id); list.focus(); }
        return;
      }
      if (e.repeat) { if (e.key === 'Enter') e.preventDefault(); return; }
      if (e.key === 'Enter' && e.target.closest('button')) return; // the button's own press
      if ((e.key === 'Enter' || e.key.toLowerCase() === 's') && selected) { e.preventDefault(); openSend(selected); }
      else if (e.key.toLowerCase() === 'a') { e.preventDefault(); openEditor(); }
    });

    // ----- one dialog on top: type into a pane, add text, save from a pane, the yes/no questions -----
    let onDialogKey = null;
    let onDialogGone = null;
    let noRefocus = false;
    const dialog = api.registerOverlay({ id: 'clips-dialog', label: 'Clips', onClose: () => {
      const gone = onDialogGone;
      onDialogKey = onDialogGone = null;
      if (gone) gone();
      // closing a card puts the keyboard in a terminal (api.js): take it back to the panel
      if (!noRefocus) queueMicrotask(focusPanel);
      noRefocus = false;
    } });
    dialog.el.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') return trapTab(dialog.el, e);
      if (e.repeat && e.key === 'Enter') return e.preventDefault();
      if (onDialogKey) onDialogKey(e);
    });
    function show(title, ...parts) {
      if (onDialogGone) onDialogGone();
      onDialogKey = onDialogGone = null;
      note = null;
      dialog.body.setAttribute('aria-label', title);
      dialog.body.replaceChildren(h('h3', 'cl-title', title), ...parts);
      dialog.open();
      dialog.body.focus();
    }
    const buttons = (...all) => { const d = h('div', 'cl-buttons'); d.append(...all); return d; };

    function confirmRemove(id) {
      const c = clipById(id);
      if (!c) return;
      const no = button('Cancel', () => dialog.close());
      show('Remove this clip?', h('pre', 'cl-text', c.text.slice(0, 600)), buttons(button('Remove', () => { api.invoke('remove', { id }).catch((e) => say(e.message, true)); dialog.close(); }, 'cl-primary'), no));
      no.focus();
    }
    function confirmClear() {
      const no = button('Cancel', () => dialog.close());
      show('Clear all clips?', h('p', '', 'Every clip is removed. This cannot be undone.'), buttons(button('Clear all', () => { api.invoke('clear').catch((e) => say(e.message, true)); dialog.close(); }, 'cl-primary'), no));
      no.focus();
    }

    let unsaved = ''; // "Add text" closed by Esc or a click outside: the text is still there next time. Cancel drops it.
    let trimmed = null; // { pane, from, text }: a screen copy he edited and closed without "Cancel"
    // Add text, or a copy of a pane's screen that he trims first. Nothing is saved without "Save clip".
    function openEditor({ title = 'Add text', text = '', meta = { kind: 'you' } } = {}) {
      const box = h('textarea', 'cl-editor');
      const mine = meta.kind === 'you';
      const again = !mine && trimmed && trimmed.pane === meta.pane && trimmed.from === text; // same screen: his edit is back
      box.value = mine ? unsaved : again ? trimmed.text : text;
      box.placeholder = 'Paste or type text';
      box.setAttribute('aria-label', 'Paste or type text');
      box.spellcheck = false;
      const problem = h('div', 'cl-bad');
      const save = button('Save clip', () => keep(false), 'cl-primary');
      const enable = () => { save.disabled = !box.value.trim(); };
      box.oninput = () => { if (mine) unsaved = box.value; else trimmed = { pane: meta.pane, from: text, text: box.value }; enable(); };
      enable();
      let saving = false;
      async function keep(replace) {
        if (saving) return;
        saving = true;
        try {
          const r = await api.invoke('add', { ...meta, text: box.value, replace });
          if (r.full) return askReplace();
          selected = r.id;
          if (mine) unsaved = ''; else trimmed = null;
          dialog.close();
          say('Clip saved.');
        } catch (e) { problem.textContent = e.message; } finally { saving = false; }
      }
      function askReplace() {
        const back = button('Cancel', () => { show(title, box, problem, buttons(save, cancel)); box.focus(); });
        show('40 clips, the most kept', h('p', '', 'Saving this removes the oldest clip.'), buttons(button('Replace oldest', () => { show(title, box, problem, buttons(save, cancel)); keep(true); }, 'cl-primary'), back));
        back.focus();
      }
      const cancel = button('Cancel', () => { if (mine) unsaved = ''; else trimmed = null; dialog.close(); });
      show(title, box, problem, buttons(save, cancel));
      box.focus();
    }
    async function saveFromPane() {
      // The pane that last had the keyboard, asked at the press: the panel stays open while he works elsewhere.
      const p = api.getPanes().find((x) => x.id === focusedPane());
      if (!p) return say('The pane you were in has closed.', true);
      let raw;
      try { raw = await api.screen(p.id, 60); } catch { return say('Could not read that pane. Nothing was saved.', true); }
      const screen = visible(raw).replace(/^(\s*\n)+/, '').replace(/\s+$/, '');
      if (!screen) return say('Nothing on that screen to save.', true);
      openEditor({ title: `From ${AGENT[p.agent] || visible(p.name) || 'pane'} · #${p.id}`, text: screen,
        meta: { kind: 'screen', pane: p.id, paneName: p.name, agent: p.agent, project: p.project, projectRoot: p.projectRoot } });
    }

    // A Return still held when the keyboard goes to a pane would repeat into it and send the draft: swallow Return
    // until it is let go.
    function holdReturn() {
      const eat = (e) => { if (e.key === 'Enter' && e.repeat) { e.preventDefault(); e.stopImmediatePropagation(); } };
      const done = (e) => {
        if (e.key !== 'Enter') return;
        document.removeEventListener('keydown', eat, true);
        document.removeEventListener('keyup', done, true);
      };
      document.addEventListener('keydown', eat, true);
      document.addEventListener('keyup', done, true);
    }

    // ----- type a clip into a pane -----
    // Whether the program in the pane takes a paste as one piece. The module API does not say, so this READS the
    // window's own terminal; if that ever fails the answer is "no" and nothing is typed. (Asked of the lead: see report.)
    const takesPaste = (id) => { try { return byId.get(id).term.modes.bracketedPasteMode === true; } catch { return false; } };
    const eligible = (p) => !!p && p.busy && !!p.agent; // Claude Code or Codex, running
    const destinations = () => api.getPanes().filter(eligible);
    // api.getPanes() (and what sendText's `expect` compares) is up to 3 s old: an agent that has just left would
    // still be listed, and the clip would be typed at the shell prompt. So ask what runs there NOW. The API has no
    // such call: this is the window's own read of its panes (preload.js panesInfo). No answer means "not an agent".
    const runningNow = async (id, agent) => {
      try {
        const info = (await window.term.panesInfo())[id];
        const word = String((info && info.busy && info.cmd) || '').trim().split(/\s+/)[0].replace(/^.*\//, '').toLowerCase();
        return new RegExp(`^${agent}($|[-_.@])`).test(word); // the same words api.js takes for an agent
      } catch { return false; }
    };
    const DOING = { working: 'working', done: 'done', error: 'failed', needs: 'needs you' };

    function openSend(clipId, dropped = 0) {
      const c = clipById(clipId);
      if (!c) return;
      let dest = 0;
      let shown = {}; // the tile and program of the chosen row, as the person saw it: what is typed into, or nothing is
      let busy = false;
      let typed = false;
      let refused = 0; // the pane just found waiting for an answer: off until a row is chosen or its state changes
      let refusedState = null;
      let left = false; // he closed this dialog: whatever is still being checked must not end in typing
      const out = h('div', 'cl-out');
      out.setAttribute('role', 'status');
      const tell = (text, bad = true) => { out.className = bad ? 'cl-out cl-bad' : 'cl-out'; out.textContent = text; };
      const full = h('pre', 'cl-text', c.draft); // exactly what will be typed
      full.tabIndex = 0;
      const where = h('div', 'cl-dests');
      where.tabIndex = 0;
      where.setAttribute('role', 'listbox');
      where.setAttribute('aria-label', 'Which pane?');
      const warn = h('div', 'cl-warn');
      const type = button('Type into pane', () => go(), 'cl-primary');
      const cancel = button('Cancel', () => dialog.close());
      const jump = button('Go to pane', () => { noRefocus = true; dialog.close(); panel.close(); holdReturn(); api.goToPane(dest); });
      jump.hidden = true;

      function draw() {
        const all = destinations();
        if (refused && all.find((p) => p.id === refused)?.state !== refusedState) { refused = 0; tell('', false); }
        if (dest && !typed && !api.getPanes().some((p) => p.id === dest)) { dest = 0; tell('That pane closed. Choose another.'); }
        where.replaceChildren(...all.map((p) => {
          const el = h('div', p.id === dest ? 'cl-dest on' : 'cl-dest', `${paneLabel(p)} · ${AGENT[p.agent] || visible(p.agent)} · ${p.id === refused ? 'needs you' : DOING[p.state] || 'idle'} · ${visible(p.project)}`);
          el.id = `cl-dest-${p.id}`;
          el.setAttribute('role', 'option');
          el.setAttribute('aria-selected', String(p.id === dest));
          el.onclick = () => { pick(p.id); where.focus(); };
          return el;
        }));
        if (!all.length) where.replaceChildren(h('p', '', 'No panes to send to.'));
        if (dest) where.setAttribute('aria-activedescendant', `cl-dest-${dest}`); else where.removeAttribute('aria-activedescendant');
        cancel.textContent = typed || !all.length ? 'Close' : 'Cancel';
        type.hidden = !all.length;
        type.disabled = !dest || dest === refused || busy || typed;
        const p = all.find((x) => x.id === dest);
        if (p && shown.id !== dest) shown = { id: dest, jid: p.jid, run: p.run };
        const lines = [];
        if (p && c.kind !== 'you' && p.projectRoot !== c.projectRoot) lines.push(`This goes to another project: ${visible(p.project)}. The clip is from ${c.project || 'an unknown project'}.`);
        if (p && document.getElementById('btn-broadcast')?.classList.contains('on')) lines.push('Broadcast is on: Return in that pane sends to every pane in its tab.');
        warn.replaceChildren(...lines.map((t) => h('div', '', t)));
      }
      function pick(id) {
        if (busy || typed) return;
        dest = id;
        refused = 0;
        shown = {}; // chosen again: draw() notes what the row shows now
        tell('', false);
        draw();
        where.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
      }

      // Every check is made at the moment of typing, not when the list was drawn.
      async function go() {
        if (busy || typed || !dest || dest === refused) return;
        busy = true;
        draw();
        const id = dest;
        const find = () => api.getPanes().find((p) => p.id === id);
        const waiting = 'That pane is waiting for an answer. Nothing was typed.';
        const refuse = () => { refused = id; refusedState = find()?.state; tell(waiting); };
        const cannot = 'That pane cannot take a draft now. Nothing was typed.';
        try {
          const gone = () => !clipById(c.id); // removed or cleared, also from another window
          if (gone()) return tell('That clip was removed. Nothing was typed.');
          let p = find();
          if (!p) { dest = 0; return tell('That pane closed. Choose another.'); }
          if (!eligible(p)) return tell(cannot);
          // A bell or a failure is not a question (a finished agent often rings): only the rest refuse.
          if ((await api.questions()).some((q) => q.pane === id && q.kind !== 'notice' && q.kind !== 'failed')) return refuse();
          if (await api.invoke('asking', { agent: p.agent, screen: await api.screen(id, 30) })) return refuse();
          p = find(); // it may have changed while we looked
          if (!p) { dest = 0; return tell('That pane closed. Choose another.'); }
          if (!eligible(p) || !(await runningNow(id, p.agent)) || !takesPaste(id)) return tell(cannot);
          if (left) return;
          if (gone()) return tell('That clip was removed. Nothing was typed.');
          const r = await api.sendText(id, c.draft, { enter: false, expect: p.agent, jid: shown.jid, run: shown.run });
          if (r.result !== 'typed') return tell(`Nothing was typed in ${paneLabel(p)}.`);
          typed = true;
          jump.hidden = false;
          tell(`Typed into ${paneLabel(p)}. Press Return there to send.`, false);
        } catch (e) {
          if (/waiting for an answer/.test(e.message)) refuse(); else tell(`Nothing was typed. ${e.message}`);
        } finally {
          busy = false;
          draw();
          if (dialog.isOpen) where.focus(); // never onto a button: a second Return must not go to the pane
        }
      }

      const parts = [h('p', 'cl-from', `From ${badge(c)}${trust(c) ? ` (${trust(c)})` : ''}`), full, h('p', 'cl-note', 'The source is added.')];
      if (looksAsking(c.text)) parts.push(h('p', 'cl-warn', 'Looks like a question. Check it first.'));
      parts.push(h('p', 'cl-label', 'Which pane?'), where, warn, out, buttons(type, jump, cancel));
      show('Type clip into a pane', ...parts);
      api.invoke('hold', { id: c.id }).catch(() => {});
      const offPane = api.onPaneState(draw);
      // a window that closes with this open must let go too, or the clip is held until Runcom quits
      const release = () => api.invoke('release', { id: c.id }).catch(() => {});
      window.addEventListener('pagehide', release, { once: true });
      onDialogGone = () => { left = true; offPane(); window.removeEventListener('pagehide', release); release(); };
      onDialogKey = (e) => {
        if (e.target !== where || e.metaKey || e.ctrlKey || e.altKey) return;
        const all = destinations();
        const i = all.findIndex((p) => p.id === dest);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const next = all[i < 0 ? 0 : Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
          if (next) pick(next.id);
        } else if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) go(); }
      };
      // Dropped on a pane: that pane is his choice; he still sees the whole text and presses the button.
      if (dropped) {
        if (destinations().some((p) => p.id === dropped)) dest = dropped;
        else tell('That pane cannot take a draft now. Nothing was typed.');
      }
      draw();
      where.focus();
    }

    // ----- the pill, the command, drag and drop, updates -----
    function update(snapshot) {
      data = snapshot;
      loadState = 'ready';
      const n = data.clips.length;
      if (n && !pill) pill = api.addPill({ title: 'Show clips (⌥⌘Y)', onClick: toggle }); // nothing until there is a clip
      if (pill) pill.set({ text: `Clips ${n}`, hidden: !n });
      if (panel.isOpen) render();
    }
    async function load() {
      try { update(await api.invoke('list')); } catch (e) { console.error('clips:', e.message); loadState = 'failed'; if (panel.isOpen) render(); }
    }
    api.on('changed', update);
    api.registerCommand({ id: 'open', label: 'Show clips', section: 'View', shortcut: 'meta+alt+y', run: toggle });
    api.onTileDrop(MIME, (paneId, id) => { if (clipById(id)) openSend(id, paneId); });
    load();
  });
})();
