// SPDX-License-Identifier: Apache-2.0
// Module "rulings" (on screen: Saved answers): window part. It learns from answers given in Decide, offers to remember
// one after the third time, lists what was saved, and points out "your usual". It never answers or types anything.
(function () {
  'use strict';
  window.features.register('rulings', (api) => {
    const h = api.h;
    // what agents, files and folders say: no control or direction-override characters on screen (textContent everywhere)
    const clean = (s) => String(s || '').replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '�');
    const word = (a) => (a === 'yes' ? 'Yes' : 'No');
    const usedText = (n) => (n === 1 ? 'Used once' : `Used ${n} times`);
    const button = (text, key, run, cls = '') => { const b = h('button', `rl-btn ${cls}`.trim(), text); b.type = 'button'; b.dataset.k = key; b.onclick = run; return b; };
    const where = (x) => clean(x.folder ? `${x.project} · ${x.folder}` : x.project);
    const tabbables = (el) => [...el.querySelectorAll('button:not([disabled])')].concat([...el.querySelectorAll('.rl-row[tabindex="0"]')])
      .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    function trapTab(e, el) {
      if (e.key !== 'Tab') return;
      e.preventDefault();
      const all = tabbables(el);
      if (!all.length) return;
      const i = all.indexOf(document.activeElement);
      all[i < 0 ? (e.shiftKey ? all.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + all.length) % all.length].focus();
    }

    // ----- the panel -----
    let data = null;
    let failed = false;
    let limit = 20;
    let editing = null; // { id, answer }
    let note = '';
    let doomed = ''; // the row whose Delete was pressed once
    let prior = null;
    let inside = false;
    let pill = null;
    const panel = api.registerPanel({
      label: 'Saved answers',
      dock: true, // beside the panes: it hides no terminal text
      onOpen: () => { limit = 20; editing = null; doomed = ''; note = ''; hook(); load(); },
      onClose: () => {
        const back = prior;
        if (inside && back && back.isConnected) queueMicrotask(() => back.focus());
        inside = false;
      },
    });
    const open = () => { if (panel.isOpen) return; prior = document.activeElement; panel.open(); inside = true; };
    const toggle = () => { if (panel.isOpen) panel.close(); else open(); };
    document.addEventListener('focusin', (e) => { if (panel.isOpen) inside = panel.el.contains(e.target); });

    async function load() {
      failed = false;
      if (!data) draw();
      try { data = await api.invoke('state'); } catch (err) { console.error('rulings:', err.message); data = null; failed = true; }
      if (data) setPill();
      draw();
    }
    function setPill() {
      const n = data.answers.length;
      const show = n > 0 || data.setAside;
      if (!pill && !show) return; // nothing on screen until there is something to show
      if (!pill) {
        pill = api.addPill({ onClick: toggle, title: 'Saved answers (⌥⌘R)' });
        // a mouse click leaves the keyboard where it was; Tab to the pill still works as for any button
        pill.el.addEventListener('mousedown', (e) => e.preventDefault());
      }
      pill.set({ text: data.setAside ? `⚠ Saved answers ${n}` : `Saved answers ${n}`, hidden: !show });
    }
    const act = async (method, args, done = '') => {
      try { await api.invoke(method, args); note = done; } catch (err) { note = clean(err.message); }
      await load();
      refresh();
    };

    function draw() {
      if (!panel.isOpen) return;
      const held = panel.el.contains(document.activeElement) ? document.activeElement.dataset.k : null;
      const title = h('h2', 'rl-title', 'Saved answers');
      const close = button('Close', 'close', () => panel.close());
      const out = [title];
      if (failed) out.push(h('p', '', 'Could not load saved answers.'), button('Try again', 'retry', load), close);
      else if (!data) out.push(h('p', '', 'Loading…'), close);
      else {
        if (note) { const n = h('p', 'rl-note', note); n.setAttribute('role', 'status'); out.push(n); }
        if (data.setAside) out.push(h('p', 'rl-warn', '⚠ An earlier saved answers file could not be read. It was set aside.'), button('Dismiss', 'dismiss', () => act('dismissWarning', {})));
        // drawn with or without saved answers: it is the only way back from "all off"
        const all = button(data.allOff ? 'Turn all on' : 'Turn all off', 'all', () => act('allOff', { off: !data.allOff }));
        if (data.allOff) out.push(h('p', 'rl-dim', 'All saved answers are off.'), all);
        if (!data.answers.length) {
          out.push(h('p', 'rl-strong', 'No saved answers yet'), h('p', 'rl-dim', 'Answer a question the same way 3 times in Decide and you can save it.'),
            h('p', 'rl-dim', 'Only for Codex asking to run a simple read-only command, such as ls or git status. Other questions, including Claude’s, are not saved.'));
        } else {
          out.push(h('p', 'rl-dim', 'Newest first'));
          if (!data.allOff) out.push(h('p', 'rl-dim', 'Runcom points these out. It does not answer for you.'), all);
          const list = h('div', 'rl-list');
          for (const a of data.answers.slice(0, limit)) list.append(row(a));
          out.push(list);
          if (data.answers.length > limit) {
            const n = h('p', 'rl-dim', `${limit} of ${data.answers.length}`);
            n.setAttribute('role', 'status');
            out.push(n, button('Show 20 more', 'more', () => {
              const first = data.answers[limit];
              limit += 20;
              draw();
              const el = panel.body.querySelector(`[data-k="row:${first.id}"]`);
              if (el) el.focus();
            }));
          }
        }
        out.push(h('p', 'rl-dim', 'Only answers given in Decide count. Typing in a pane does not change these.'));
        if (data.never.length) {
          out.push(h('h3', 'rl-sub', 'Never offered'));
          for (const n of data.never) {
            const r = h('div', 'rl-item');
            r.append(h('div', 'rl-dim', where(n)), h('pre', 'rl-cmd', clean(n.command)), button('Offer again', `offer:${n.id}`, () => act('offerAgain', { id: n.id })));
            out.push(r);
          }
        }
        out.push(close);
      }
      panel.body.replaceChildren(...out);
      if (held !== null) {
        const el = held && panel.body.querySelector(`[data-k="${CSS.escape(held)}"]`);
        (el || panel.body).focus();
      }
    }

    function row(a) {
      const r = h('div', 'rl-row rl-item');
      r.tabIndex = 0;
      r.dataset.k = `row:${a.id}`;
      r.dataset.id = a.id;
      r.append(h('div', 'rl-dim', where(a)), h('pre', 'rl-cmd', clean(a.command)));
      if (editing && editing.id === a.id) {
        const pick = (v) => { const b = button(`${editing.answer === v ? '● ' : '○ '}${word(v)}`, `pick-${v}`, () => { editing.answer = v; draw(); }); b.setAttribute('aria-pressed', String(editing.answer === v)); return b; };
        const actions = h('div', 'rl-actions');
        actions.append(pick('yes'), pick('no'),
          button('Save answer', 'save-edit', () => { const e = editing; editing = null; act('edit', { id: e.id, answer: e.answer }, 'Saved'); }),
          button('Cancel', 'cancel-edit', () => cancelEdit()));
        r.append(actions);
        return r;
      }
      const state = a.on ? '' : a.expired ? ' · off after 30 days unused' : a.changed ? ' · off: you answered differently' : ' · off';
      r.append(h('div', '', `Answer: ${word(a.answer)}`), h('div', 'rl-dim', `${usedText(a.used)}${state}`));
      const actions = h('div', 'rl-actions');
      actions.append(
        ...(data.allOff ? [] : [button(a.on ? 'Turn off' : 'Turn on', `toggle:${a.id}`, () => act('toggle', { id: a.id, on: !a.on }))]),
        button('Edit', `edit:${a.id}`, () => startEdit(a)),
        button(doomed === a.id ? 'Delete for good' : 'Delete', `delete:${a.id}`, () => remove(a)));
      r.append(actions);
      return r;
    }
    async function remove(a) {
      if (doomed !== a.id) { doomed = a.id; draw(); return; }
      const i = data.answers.findIndex((x) => x.id === a.id);
      const next = data.answers[i + 1] || data.answers[i - 1];
      doomed = '';
      await act('delete', { id: a.id });
      const el = next && panel.body.querySelector(`[data-k="row:${next.id}"]`);
      if (el) el.focus();
    }
    function startEdit(a) { editing = { id: a.id, answer: a.answer }; note = ''; draw(); const el = panel.body.querySelector('[data-k="save-edit"]'); if (el) el.focus(); }
    function cancelEdit() {
      const id = editing && editing.id;
      editing = null;
      draw();
      const el = panel.body.querySelector(`[data-k="row:${id}"]`);
      if (el) el.focus();
    }
    panel.el.addEventListener('keydown', (e) => {
      trapTab(e, panel.body);
      const r = e.target.closest('.rl-row');
      if (!r || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const rows = [...panel.body.querySelectorAll('.rl-row')];
        const next = rows[rows.indexOf(r) + (e.key === 'ArrowDown' ? 1 : -1)];
        e.preventDefault();
        if (next) next.focus();
      } else if (e.key.toLowerCase() === 'e') {
        const a = data && data.answers.find((x) => x.id === r.dataset.id);
        if (a) { e.preventDefault(); startEdit(a); }
      }
    });
    // Esc cancels an edit first. (On window, so it runs before the API's own Esc that closes the panel.)
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && editing && panel.isOpen && panel.el.contains(e.target)) { e.preventDefault(); e.stopPropagation(); cancelEdit(); }
    }, true);

    // ----- the card at the bottom: an offer, "your usual", or a short message. It never takes the keyboard by itself. -----
    let card = null;
    let offers = []; // waiting offers, first shown
    let usual = null; // { q, answer, pane }
    let message = '';
    let timer = 0;
    let came = null; // what had the keyboard before the card got it
    const dismissed = new Set();

    function say(text) { message = text; clearTimeout(timer); timer = setTimeout(() => { message = ''; showCard(); }, 8000); showCard(); }
    function ensureCard() {
      if (card) return;
      card = api.slot('bottom');
      card.tabIndex = -1;
      card.setAttribute('role', 'region');
      card.setAttribute('aria-label', 'Saved answer suggestion');
      card.addEventListener('focusin', (e) => { if (e.relatedTarget && !card.contains(e.relatedTarget)) came = e.relatedTarget; });
      card.addEventListener('keydown', (e) => { e.stopPropagation(); trapTab(e, card); });
    }
    // Esc on the card is the card's. (On window, so it runs before the API's Esc that closes an open overlay.)
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !card || !card.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      // only what is on screen is dismissed: a message first, else the offer, else the hint
      if (message) message = '';
      else if (offers.length) notNow(offers.shift());
      else if (usual) { dismissed.add(usual.q); usual = null; }
      done();
    }, true);
    const notNow = (offer) => api.invoke('notNow', { id: offer.id }).catch((err) => say(clean(err.message)));
    function handBack() {
      if (came && came.isConnected) came.focus(); else { const p = document.querySelector('.pane.focused textarea'); if (p) p.focus(); }
    }
    function done() {
      const had = card && card.contains(document.activeElement);
      showCard();
      // the card swallows keys: it keeps the keyboard only while there is still something on it to act on
      if (had && (message || (!offers.length && !usual))) handBack(); else if (had) card.focus();
    }
    function showCard() {
      const offer = offers[0];
      if (!offer && !usual && !message) {
        const had = card && card.contains(document.activeElement);
        if (card) card.replaceChildren();
        if (had) handBack();
        return;
      }
      ensureCard();
      let held = card.contains(document.activeElement) ? document.activeElement.dataset.k || '' : null;
      const box = h('div', 'rl-card');
      // a focused button is carried over only to the same suggestion: Return must never land on another command's
      box.dataset.of = message ? 'message' : offer ? `offer:${offer.id}:${offer.answer}` : `usual:${usual.q}:${usual.answer}`;
      if (held && (!card.firstChild || card.firstChild.dataset.of !== box.dataset.of)) held = '';
      if (message) box.append(h('div', 'rl-strong', message));
      else if (offer) {
        const actions = h('div', 'rl-actions');
        const settle = (fn) => async () => { offers = offers.filter((o) => o !== offer); try { await fn(); } catch (err) { say(clean(err.message)); } done(); };
        actions.append(
          button('Always in this project', 'always', settle(async () => { await api.invoke('save', { id: offer.id }); say('Saved'); })),
          button('Not now', 'not-now', settle(() => notNow(offer))),
          button('Never offer this', 'never', settle(() => api.invoke('never', { id: offer.id })), 'rl-link'));
        box.append(h('div', 'rl-eyebrow', '✳ Remember this answer?'), h('div', 'rl-dim', where(offer)), h('pre', 'rl-cmd', clean(offer.command)),
          h('div', 'rl-strong', `You chose “${word(offer.answer)}” ${offer.count} times in Decide.`),
          h('div', 'rl-dim', `Only for this exact question, from a pane in ${offer.folder ? `the folder “${clean(offer.folder)}” of this project` : 'this project’s top folder'}. Runcom shows it as your usual. It does not answer for you.`), actions,
          h('div', 'rl-dim', 'From the keyboard: ⌘⇧P, then “Review suggested answer”.'));
      } else {
        const u = usual;
        const actions = h('div', 'rl-actions');
        actions.append(button('Go to pane', 'go', () => { api.goToPane(u.pane.id); }),
          button('Later', 'later', () => { dismissed.add(u.q); usual = null; done(); }));
        box.append(h('div', 'rl-eyebrow', `✳ Your usual here: ${word(u.answer)}`), h('div', 'rl-dim', clean(`${u.pane.project} · ${u.pane.name || `#${u.pane.id}`}`)),
          h('pre', 'rl-cmd', clean(u.command)), actions);
      }
      card.replaceChildren(box);
      if (held !== null) { const el = held && card.querySelector(`[data-k="${held}"]`); (el || card).focus(); }
    }

    // ----- learning, and pointing out "your usual" -----
    const paneOf = (id) => api.getPanes().find((p) => p.id === id);
    async function match(question) {
      const p = question && paneOf(question.pane);
      return p ? api.invoke('match', { question, cwd: p.cwd }) : null;
    }
    async function answered(question, key) {
      const p = question && paneOf(question.pane); // only this window's panes: the folder of another window's is not known
      if (!p) return;
      try {
        const { offer, drop } = await api.invoke('record', { question, key, cwd: p.cwd });
        if (drop) { offers = offers.filter((o) => o.id !== drop); done(); }
        if (offer) { offers = offers.filter((o) => o.id !== offer.id).concat({ ...offer, pane: question.pane }); message = ''; showCard(); }
      } catch (err) { say(clean(err.message)); }
    }
    // Follows whichever Decide is provided now, and listens to one only.
    let hooked = null;
    let unhook = null;
    function hook() {
      const deck = window.features.use('deck');
      if (!deck || deck === hooked || typeof deck.onAnswer !== 'function') return;
      if (typeof unhook === 'function') unhook();
      hooked = deck;
      unhook = deck.onAnswer((q, key) => { answered(q, key); });
    }
    // Looked at more than once: a pane can report "blocked" before the window knows which program it runs, and no
    // further change of state follows.
    let waits = [];
    function refresh() { waits.forEach(clearTimeout); waits = [250, 1500, 4000].map((ms) => setTimeout(look, ms)); }
    let looking = 0;
    async function look() {
      const turn = ++looking;
      let found = null;
      try {
        if (data && data.answers.length && !data.allOff) {
          for (const q of await api.questions()) {
            if (q.agent !== 'codex' || !q.exact || dismissed.has(q.id)) continue;
            const m = await match(q);
            if (!m) continue;
            const line = /^\s*\$ (.*)$/m.exec(q.excerpt);
            found = { q: q.id, answer: m.answer, pane: paneOf(q.pane), command: line ? line[1] : '' };
            break;
          }
        }
      } catch (err) { console.error('rulings:', err.message); }
      if (turn !== looking) return;
      if ((usual && usual.q) === (found && found.q) && (usual && usual.answer) === (found && found.answer)) return;
      usual = found;
      if (found) message = ''; // a waiting question matters more than the last message
      showCard();
    }

    api.onPaneState((p) => {
      hook();
      if (p.state === 'closed' && offers.some((o) => o.pane === p.id)) {
        offers = offers.filter((o) => o.pane !== p.id);
        say('That question is no longer waiting.');
      }
      refresh();
    });
    api.on('changed', async () => {
      if (panel.isOpen) await load(); else await quiet();
      if (offers.length) {
        const stand = await api.invoke('offered', { offers: offers.map((o) => ({ id: o.id, answer: o.answer })) }).catch(() => null);
        if (stand && offers.some((o) => !stand.includes(o.id))) { offers = offers.filter((o) => stand.includes(o.id)); done(); }
      }
      refresh();
    });
    async function quiet() { try { data = await api.invoke('state'); setPill(); } catch (err) { console.error('rulings:', err.message); } }

    api.registerCommand({ id: 'open', label: 'Saved answers (standing rulings)', section: 'View', shortcut: 'meta+alt+r', run: toggle });
    api.registerCommand({ id: 'review', label: 'Review suggested answer', section: 'View', run: () => {
      if (card && card.childElementCount) card.focus(); else say('No suggested answer right now.');
    } });
    // for Decide, to mark the usual choice: features.use('rulings').usual(question) -> { answer, key } or null
    api.provide({ usual: (question) => match(question).catch(() => null) });
    hook();
    quiet();
  });
})();
