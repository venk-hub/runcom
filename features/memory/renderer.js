// SPDX-License-Identifier: Apache-2.0
// Module "memory": window part, the "Project notes" drawer. API: features/api.js.
(function () {
  'use strict';
  window.features.register('memory', (api) => {
    const h = api.h;
    const TITLE = 'Project notes';
    const CHANGED = 'This note changed. Reload it first.';
    // RUNCOM.md that arrived with a folder is someone else's text given to every agent (notes.js SAFETY): until the
    // person has seen it and said yes, the drawer shows the whole file and asks, and no agent is told to read it.
    const ASK = 'This folder came with shared notes. Agents will read them. Look first?';
    const SECTIONS = ['Decided', 'Useful now', 'Still open'];
    let project = null; // { name, root } the drawer is about
    let data = null; // the last answer of main's `list`
    let view = null; // nested view: { kind: 'add' } | { kind: 'remove', id } | { kind: 'use', id, jid }
    let target = ''; // jid of the pane that had the keyboard when the drawer opened
    let status = ''; // one line under the header: what just happened
    const drafts = new Map(); // project root -> { text, source }: kept until saved or cancelled, so closing loses nothing
    let draft = null; // the one of the project the drawer is about
    const clearDraft = (d) => Object.assign(d, { text: '', source: '' });
    let lastPaneEl = null;
    let pill = null;
    let gitTracked = false;

    document.addEventListener('focusin', (e) => { const p = e.target.closest && e.target.closest('.pane'); if (p) lastPaneEl = p; });

    const drawer = api.registerOverlay({ label: TITLE, onClose: () => { view = null; status = ''; } });
    api.registerCommand({ id: 'open', label: `Notes: ${TITLE.toLowerCase()} (client memory)`, section: 'Projects', shortcut: 'meta+alt+m', run: () => (drawer.isOpen ? drawer.close() : open()) });

    const shownProject = () => api.getProjects().find((p) => p.shown) || null;
    const count = (d) => (d && d.notes ? d.notes.length : 0);

    // Always there while a project is shown, so that the feature can be found. "+1": an agent added a note.
    // On a narrow window the toolbar has no room for the word: a pen and the number, the same tooltip.
    const narrow = window.matchMedia('(max-width: 760px)');
    let pillData = null;
    narrow.addEventListener('change', () => { if (pill) setPill(pillData); });
    function setPill(d) {
      pillData = d;
      if (!pill) pill = api.addPill({ onClick: () => open() });
      const asks = d && d.exists && !d.error && !d.trusted;
      const name = narrow.matches ? '✎' : 'Notes ·';
      const more = asks ? (narrow.matches ? '!' : ' · look first') : d && d.news ? `${narrow.matches ? '' : ' · '}+${d.news}` : '';
      pill.set({ text: `${name} ${count(d)}${more}`, title: `${TITLE}: RUNCOM.md (⌥⌘M)`, hidden: false });
    }

    async function open() {
      const pr = shownProject();
      if (!pr) return;
      // Which pane had the keyboard: tileBar gives an element inside each pane, so its parent is the pane.
      const at = document.activeElement && document.activeElement.closest('.pane') ? document.activeElement.closest('.pane') : lastPaneEl;
      const was = api.getPanes().find((p) => pr.panes.includes(p.id) && api.tileBar(p.id).parentElement === at);
      target = was ? was.jid : '';
      project = { name: pr.name, root: pr.root };
      if (!drafts.has(pr.root)) drafts.set(pr.root, { text: '', source: '', section: 'Useful now' });
      draft = drafts.get(pr.root);
      data = null;
      view = null;
      status = '';
      drawer.open();
      render();
      await load(true);
      await seen();
      const first = drawer.body.querySelector('.mem-note') || drawer.body.querySelector('[data-k="Add a note"]') || drawer.body.querySelector('button');
      if (drawer.isOpen && first) first.focus();
    }

    // What is on screen has been seen: the "+1" goes.
    async function seen() {
      if (!drawer.isOpen || !data || !data.trusted || (!data.news && !data.moved)) return;
      const root = project.root;
      try { await api.invoke('seen', { root }); } catch (e) { console.error('features/memory:', e); return; }
      if (data && project.root === root) { data.news = 0; setPill(data); }
    }

    let loading = 0;
    async function load(git) {
      const root = project.root;
      const mine = ++loading;
      let d;
      try { d = await api.invoke('list', { root, git }); } catch (e) { d = { error: e.message, exists: false }; }
      if (mine !== loading || !project || project.root !== root) return;
      if (git) gitTracked = !!d.tracked;
      const changed = JSON.stringify({ ...d, tracked: 0 }) !== JSON.stringify(data && { ...data, tracked: 0 });
      if (data && data.moved && !d.moved) d.moved = data.moved; // said for as long as the drawer is open
      data = d;
      // a list that refreshes under the person must not take away a form, a question or a review they are in
      if (drawer.isOpen && changed && (!view || view.kind !== 'add')) render();
      const shown = shownProject();
      if (shown && shown.root === root) setPill(d);
    }

    // Every 2 s: the file can change under us (runcom remember), and there is no event for switching projects.
    let busy = false;
    setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        if (drawer.isOpen) { await load(false); await seen(); }
        else {
          const pr = shownProject();
          if (pr) setPill(await api.invoke('list', { root: pr.root }));
        }
      } catch (e) { console.error('features/memory:', e); }
      busy = false;
    }, 2000);
    setTimeout(async () => { const pr = shownProject(); if (pr) try { setPill(await api.invoke('list', { root: pr.root })); } catch (e) { console.error('features/memory:', e); } }, 300);

    // ----- drawing -----
    const button = (text, run, { disabled = false, title = '', key = text } = {}) => {
      const b = h('button', '', text);
      b.type = 'button';
      b.disabled = disabled;
      b.title = title;
      b.dataset.k = key;
      b.onclick = run;
      return b;
    };
    const focusKey = () => {
      const a = document.activeElement;
      if (!a || !drawer.el.contains(a)) return null;
      const note = a.closest('[data-note]');
      return { note: note ? note.dataset.note : '', k: a.dataset.k || '' };
    };
    function refocus(f) {
      const note = f && f.note ? drawer.body.querySelector(`[data-note="${f.note}"]`) : null;
      const within = note || drawer.body;
      const el = f && f.k ? within.querySelector(`[data-k="${CSS.escape(f.k)}"]`) : note;
      (el && !el.disabled ? el : note || drawer.body).focus();
    }

    const reload = () => button('Reload notes', async () => { status = ''; view = null; await load(true); render(); drawer.body.focus(); });

    function render() {
      if (!drawer.isOpen) return;
      const f = focusKey();
      const head = h('div', 'mem-head');
      head.append(h('h3', '', `${TITLE} · ${project.name}`), button('Close', () => drawer.close()));
      const out = [head, h('p', 'mem-meta', 'Keys go here, not to a pane. Esc closes.')];
      if (status) { const s = h('p', 'mem-status', status); s.setAttribute('role', 'status'); out.push(s); }
      if (status.includes(CHANGED)) out.push(reload());
      if (!data) out.push(h('p', '', 'Loading…'));
      else if (data.home) out.push(h('p', '', data.error));
      else if (data.error) {
        out.push(h('p', 'mem-bad', '✗ Could not read notes.'), h('p', '', data.error),
          ...(data.exists && data.file ? [h('p', '', `Your notes are still in ${data.file}. Try again.`)] : []),
          button('Try again', () => load(true)));
      } else if (data.exists && !data.trusted) out.push(...lookView());
      else if (view && view.kind === 'use') out.push(...useView());
      else out.push(...listView());
      drawer.body.replaceChildren(...out);
      if (f) refocus(f);
      else if (!drawer.el.contains(document.activeElement)) drawer.body.focus(); // a button that went disabled lets go of the keyboard
    }

    const openFile = () => button('Open RUNCOM.md', () => window.term.fsOpen(data.file));

    function lookView() {
      const shown = data.hash;
      return [h('h4', '', ASK), h('p', 'mem-meta', `${data.file}. Until you say yes, Runcom tells no agent to read it.`),
        ...(data.moveError ? [h('p', 'mem-bad', data.moveError)] : []), ...(data.moved ? [h('p', 'mem-new', data.moved)] : []),
        ...(data.hidden ? [h('p', 'mem-bad', '! It holds characters that draw nothing. They are written out below as [U+…].')] : []),
        ...(data.notes.some((n) => n.secret) ? [h('p', 'mem-bad', '! A line looks like it holds a password or key.')] : []),
        h('pre', 'mem-file', data.text),
        button('Use these notes', () => act(() => api.invoke('trust', { root: project.root, hash: shown }), 'Agents started here are now told to read RUNCOM.md.')),
        button('Not now', () => drawer.close()), openFile()];
    }

    function listView() {
      const notes = data.notes;
      const out = [h('p', 'mem-meta', data.exists ? `Saved in ${data.file}. Agents started here are told to read it. It is in your project folder, so it can be committed and shared.`
        : `Notes are saved in ${data.file}, which every agent started here is told to read. It is in your project folder, so it can be committed and shared.`)];
      if (data.moveError) out.push(h('p', 'mem-bad', data.moveError));
      if (data.moved) out.push(h('p', 'mem-new', data.moved));
      if (gitTracked) out.push(h('p', 'mem-new', '! This file is in git. Notes may be shared.'));
      if (view && view.kind === 'add') out.push(addForm());
      else out.push(button('Add a note', () => { view = { kind: 'add' }; render(); drawer.body.querySelector('textarea').focus(); }));
      if (data.exists) out.push(openFile());
      const list = h('div', 'mem-list');
      if (!notes.length) list.append(h('p', '', 'No notes yet.'), h('p', 'mem-meta', 'Save a fact the other agents need.'));
      // the three sections first, then whatever else the file has
      const names = [...new Set([...SECTIONS, ...notes.map((n) => n.section)])];
      for (const name of names) {
        const within = notes.filter((n) => n.section === name);
        if (within.length) list.append(h('h4', '', name || 'Other'), ...within.map(row));
      }
      out.push(list, h('p', 'mem-meta', `${notes.length} note${notes.length === 1 ? '' : 's'} · B add to instructions · R remove`));
      return out;
    }

    function row(n) {
      const el = h('div', 'mem-note');
      el.tabIndex = 0;
      el.dataset.note = n.id;
      el.setAttribute('role', 'group');
      el.setAttribute('aria-label', n.text);
      el.append(h('div', 'mem-text', n.text));
      const who = [n.from ? `from ${n.from}` : '', n.date].filter(Boolean).join(' · ');
      if (who) el.append(h('div', 'mem-meta', who));
      if (n.secret) el.append(h('div', 'mem-bad', '! Looks like a password or key. Every agent reads this file.'));
      const actions = h('div', 'mem-actions');
      if (view && view.kind === 'remove' && view.id === n.id) {
        actions.append(h('span', '', 'Remove this note? Its line leaves RUNCOM.md; a copy goes to .runcom/removed.md.'),
          button('Remove', () => remove(n), { key: 'confirm' }), button('Cancel', () => cancel(), { key: 'cancel' }));
      } else {
        actions.append(button('Add to instructions', () => use(n), { key: 'use' }));
        if (n.source) {
          const p = api.getPanes().find((x) => x.jid === n.source);
          actions.append(button(p ? 'Go to source' : 'Pane closed', () => { drawer.close(); api.goToPane(p.id); }, { disabled: !p, key: 'source' }));
        }
        actions.append(button('Remove', () => ask(n), { key: 'remove' }));
      }
      el.append(actions);
      return el;
    }

    function addForm() {
      const form = h('div', 'mem-form');
      const text = h('textarea');
      text.rows = 3;
      text.maxLength = 2000;
      text.value = draft.text;
      text.setAttribute('aria-label', 'Note');
      text.oninput = () => { draft.text = text.value; };
      const from = h('select');
      from.setAttribute('aria-label', 'Source pane');
      from.append(new Option('No source', ''));
      for (const p of api.getPanes().filter((x) => x.projectRoot === project.root)) from.append(new Option(`#${p.id} ${p.name}`.trim(), p.jid));
      from.value = draft.source;
      from.onchange = () => { draft.source = from.value; };
      const section = h('select');
      section.setAttribute('aria-label', 'Section');
      for (const name of SECTIONS) section.append(new Option(name, name));
      section.value = draft.section;
      section.onchange = () => { draft.section = section.value; };
      const save = button('Save note', async () => {
        const d = draft;
        const p = api.getPanes().find((x) => x.jid === d.source);
        save.disabled = true;
        try {
          const r = await api.invoke('add', { root: project.root, text: d.text, from: p ? `#${p.id} ${p.name}`.trim() : '', source: p ? p.jid : '', section: d.section });
          clearDraft(d);
          view = null;
          status = r.created ? 'Saved. RUNCOM.md is new in your project folder, so it can be committed and shared.' : 'Saved.';
          await load(true);
          render();
          drawer.body.focus();
        } catch (e) { // the typed text stays
          save.disabled = false;
          form.querySelector('.mem-bad').textContent = `✗ ${e.message}`;
          text.focus();
        }
      });
      form.append(text, section, from, save, button('Cancel', () => { clearDraft(draft); cancel(); }), h('p', 'mem-bad'));
      return form;
    }

    // ----- acting -----
    async function act(fn, done = '', note = '') {
      try {
        const r = await fn();
        status = r && r.conflict ? CHANGED : done;
      } catch (e) { status = `✗ ${e.message}`; }
      if (!view || view.kind !== 'add') view = null; // Keep, Put back and the switch leave a half-typed note open
      await load(false);
      render();
      if (note && drawer.isOpen) refocus({ note, k: '' });
    }
    function ask(n) { view = { kind: 'remove', id: n.id }; render(); refocus({ note: n.id, k: 'cancel' }); }
    const remove = (n) => act(() => api.invoke('remove', { root: project.root, id: n.id, key: n.key }), 'Removed.');
    function cancel() {
      const was = view;
      view = null;
      render();
      if (was && was.id) refocus({ note: was.id, k: '' }); else drawer.body.focus();
    }
    function use(n) {
      view = { kind: 'use', id: n.id, key: n.key, jid: target };
      status = '';
      render();
      refocus({ note: '', k: 'cancel' });
    }

    // Why this pane may not be typed into right now ('' when it may).
    async function blocked(p) {
      if (!p) return 'That pane is closed, or no pane was chosen.';
      if (!p.agent) return 'That pane is not running Claude Code or Codex.';
      if (p.state === 'needs') return 'That pane has a question waiting.';
      if (p.state === 'error') return 'That pane reports that it failed.';
      if ((await api.questions()).some((q) => q.pane === p.id)) return 'That pane has a question waiting.';
      return '';
    }

    function useView() {
      const n = data.notes.find((x) => x.id === view.id && x.key === view.key);
      const back = button('Cancel', () => cancel(), { key: 'cancel' });
      if (!n) return [h('p', 'mem-bad', CHANGED), reload(), back];
      const panes = api.getPanes().filter((p) => p.projectRoot === project.root);
      const pick = h('select');
      pick.dataset.k = 'pane';
      pick.setAttribute('aria-label', 'Pane');
      pick.append(new Option('Choose a pane', ''));
      for (const p of panes) pick.append(new Option(`#${p.id} ${p.name} · ${p.agent || 'no agent'}`, p.jid));
      pick.value = panes.some((p) => p.jid === view.jid) ? view.jid : '';
      pick.onchange = () => { view.jid = pick.value; view.shown = null; render(); };
      const why = h('p', 'mem-new');
      const go = button('Add', async () => {
        go.disabled = true;
        const v = view;
        const find = () => api.getPanes().find((p) => p.jid === v.jid);
        try {
          // everything again at the press: the note on disk, then the pane
          const now = await api.invoke('list', { root: project.root });
          const same = (now.notes || []).find((x) => x.id === v.id && x.key === v.key);
          if (!same || !now.trusted) throw new Error(CHANGED);
          const no = await blocked(find());
          if (no) throw new Error(no);
          const p = find();
          if (view !== v || !drawer.isOpen || !p || !v.shown) return;
          const r = await api.sendText(p.id, same.typed, { enter: false, expect: v.shown.agent, jid: v.shown.jid, run: v.shown.run });
          status = r.result === 'typed' ? `Typed into #${p.id}. Press Return there to send it.`
            : r.result.startsWith('cooked:') ? `✗ Not added. #${p.id} is still reading whole lines, so this long note would be cut off. Nothing was typed. Try again when it is ready.`
              : r.result === 'closed' ? `#${p.id} closed. Check that the note arrived.`
                : `#${p.id} did not confirm the text. Check the pane before pressing Return.`;
        } catch (e) { status = `✗ Not added. ${e.message}`; }
        view = null;
        render();
        refocus({ note: v.id, k: '' });
      }, { disabled: true, key: 'add' });
      go.className = 'mem-go';
      const chosen = panes.find((p) => p.jid === view.jid);
      blocked(chosen).then((no) => { why.textContent = no; go.disabled = !!no; }, (e) => { why.textContent = e.message; });
      // What was on screen when this pane was chosen goes with the send: if the program there is a different one by
      // the press, Runcom refuses it. Filled in later only while the pane has shown no agent yet.
      if (chosen && (!view.shown || view.shown.jid !== chosen.jid || !view.shown.agent || !view.shown.run)) view.shown = { jid: chosen.jid, run: chosen.run, agent: chosen.agent };
      // An idle agent and one still starting both have no state: only `running` tells them apart. Runcom refuses the second.
      const check = h('p', 'mem-new mem-check');
      if (chosen && chosen.agent) {
        api.running(chosen.id).then((now) => {
          if (now && !now.reported) check.textContent = `! #${chosen.id} has not said it is ready: it may still be starting. Runcom will not type into it until it does.`;
        }, () => {});
      }
      return [h('h4', '', 'Check the text'), pick, h('p', 'mem-meta', chosen ? `Into #${chosen.id} ${chosen.name} (${chosen.agent || 'no agent'}). Runcom does not press Return.` : 'Runcom does not press Return.'),
        h('pre', '', n.typed), check, why, go, back];
    }

    // ----- keys -----
    // On the window, so that it runs before the API's own Esc and shortcut handling on the document.
    // Copy, paste, cut, select all, quit, hide, minimise. ⌘Z only in a text box: elsewhere the menu's Undo would undo the
    // last pane or tab move behind the drawer.
    const ALLOWED = new Set(['KeyC', 'KeyV', 'KeyX', 'KeyA', 'KeyQ', 'KeyH', 'KeyM']);
    const focusable = () => [...drawer.body.querySelectorAll('button, textarea, select, input, [tabindex="0"]')].filter((e) => !e.disabled);
    window.addEventListener('keydown', (e) => {
      if (!drawer.isOpen || api.coreDialogOpen()) return;
      const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
      if (e.metaKey || e.ctrlKey) {
        if (e.metaKey && e.altKey && e.code === 'KeyM') return; // the API toggles the drawer
        if (e.metaKey && e.shiftKey && e.code === 'KeyP') { drawer.close(); return; } // close first, then the palette
        if (e.metaKey && !e.altKey && !e.shiftKey && ALLOWED.has(e.code)) return;
        if (e.metaKey && !e.altKey && e.code === 'KeyZ' && /^(TEXTAREA|INPUT)$/.test((document.activeElement || {}).tagName) && document.activeElement.type !== 'checkbox') return;
        stop(); // nothing else may act on the grid behind the drawer
        return;
      }
      if (e.key === 'Escape') { if (view) { stop(); cancel(); } return; }
      const a = document.activeElement;
      const items = focusable();
      const i = items.indexOf(a);
      const move = (d) => { stop(); if (items.length) items[i < 0 ? (d > 0 ? 0 : items.length - 1) : (i + d + items.length) % items.length].focus(); };
      if (e.key === 'Tab') { move(e.shiftKey ? -1 : 1); return; }
      if (a && /^(TEXTAREA|SELECT)$/.test(a.tagName)) return;
      if (e.key === 'ArrowDown') { move(1); return; }
      if (e.key === 'ArrowUp') { move(-1); return; }
      if (e.key === 'Enter' && e.repeat) { stop(); return; }
      if (!a || !a.classList.contains('mem-note')) return;
      const press = (k) => { const b = a.querySelector(`[data-k="${k}"]`); stop(); if (b && !b.disabled && !e.repeat) b.click(); };
      if (e.key === 'Enter') { stop(); const b = a.querySelector('button:not(:disabled)'); if (b) b.focus(); return; }
      if (e.altKey || e.shiftKey) return;
      if (e.code === 'KeyB') press('use'); // opens the check only; nothing is typed
      else if (e.code === 'KeyR') press('remove'); // asks first
    }, true);
  });
})();
