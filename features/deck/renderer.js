// SPDX-License-Identifier: Apache-2.0
// Module "deck": window part. API: features/api.js.
(function () {
  'use strict';
  window.features.register('deck', (api) => {
    const h = api.h;
    const surface = api.registerOverlay({ label: 'Needs you', onOpen: onDeckOpen, onClose: onDeckClose });
    const pill = api.addPill({ text: 'Decide (0)', title: 'Answer what needs you (⌘⇧J)', hidden: true, onClick: () => surface.open() });
    api.registerCommand({ id: 'open', label: "Answer waiting questions (Decide)", section: 'Agents', shortcut: 'meta+shift+j', run: () => surface.toggle() });
    api.provide({ open: () => surface.open(), onAnswer: (fn) => { answerListeners.add(fn); return () => answerListeners.delete(fn); } });

    const answerListeners = new Set();
    let cards = [], index = 0, skipped = new Set(), busy = false, refreshToken = 0, running = null, again = false, restorePane = null, suppressUntil = 0;
    let message = '', messageTimer = null, confirmation = null, lastSent = new Map(), selectedChoice = -1, stateTransitionTimer = null;

    function setPill() {
      const waiting = api.getPanes().filter((p) => p.state === 'needs' || p.state === 'error').length;
      pill.set({ text: `Decide (${waiting})`, hidden: waiting === 0 });
    }
    function fingerprint(q) { return [q.id, q.pane, q.kind, q.promptId, q.title, q.excerpt, (q.choices || []).map((c) => `${c.label}\u0000${c.key}`).join('\u0001')].join('\u0002'); }
    function changedFront(previous, nextCards) { return previous && nextCards.find((q) => q.pane === previous.pane && fingerprint(q) !== fingerprint(previous)) || null; }
    function shouldAnnounceQuestionChange(previous, sending, sentFingerprint) { return !!previous && !sending && sentFingerprint !== fingerprint(previous); }
    function questionChangedMessage(q) { return `#${q.pane}'s question changed. Nothing was sent.`; }
    function questionChangedState(q, now) { return { message: questionChangedMessage(q), suppressUntil: now + 400 }; }
    function safeText(value) { return String(value || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ''); }
    // Display only: a full-width rule from the pane would wrap to two lines and push the question off the card.
    function shortRules(text) { return text.replace(/^[ \t]*([─━╌╍┄┅▔▁_-])\1{19,}[ \t]*$/gm, (_, ch) => ch.repeat(24)); }
    function age(q) { return Number(q.since) || 0; }
    function paneFor(q) { return api.getPanes().find((p) => p.id === q.pane); }
    function choicesFor(q, p) {
      if (!q.readable) return [];
      let choices = q.choices || [];
      if (q.agent === 'claude') {
        if (q.promptId === 'trust' || /trust.*folder/i.test(q.title || '')) return [];
        choices = choices.filter((c) => {
          if (!c || /always|auto mode|don't ask|do not ask|allow all|all edits|session|switch to auto|allow.*(?:access|edits|commands|files|everything|future)/i.test(c.label)) return false;
          if (c.safe && c.key === 'esc') return true;
          return /^\d$/.test(c.key) && claudeDigitVisible(q.excerpt, c.label, c.key);
        });
        const nums = new Set();
        if (choices.some((c, i) => { const n = choiceNumber(q, c, i, choices); if (n === null) return false; if (nums.has(n)) return true; nums.add(n); return false; })) return [];
      }
      if (q.agent === 'codex' && choices.some((c) => c && c.key === 'p') && !/\(p\)|\bp\s*[-:]/i.test(String(q.excerpt || ''))) choices = choices.filter((c) => c && c.key !== 'p');
      if (!choices.length || choices.length > 9 || choices.some((c) => !c || typeof c.key !== 'string' || !/^[a-z0-9]+(?: [a-z0-9]+)*$/i.test(c.key))) return [];
      const keys = new Set();
      if (choices.some((c) => keys.has(c.key) || !keys.add(c.key))) return [];
      return choices;
    }
    function claudeDigitVisible(excerpt, label, digit) {
      return claudePrintedDigit(excerpt, label) === Number(digit);
    }
    function claudePrintedDigit(excerpt, label) {
      const cleanLabel = String(label || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').trim();
      if (!cleanLabel) return null;
      for (const line of String(excerpt || '').split('\n')) {
        const match = new RegExp(`^\\s*(?:[❯›>]\\s*)?([1-9])[.)]\\s*${cleanLabel}(?:\\s|$)`, 'i').exec(line);
        if (match) return Number(match[1]);
      }
      return null;
    }
    function choiceNumber(q, choice, index, choices) {
      if (q.agent !== 'claude') return index + 1;
      if (/^\d$/.test(choice.key)) return Number(choice.key);
      if (choice.safe && choice.key === 'esc') return claudePrintedDigit(q.excerpt, choice.label);
      return null;
    }
    function answerContextReady(q) {
      const excerpt = String(q.excerpt || '');
      if (/(?:^\s*(?:…|\.\.\.)|(?:…|\.\.\.)\s*$)/.test(excerpt)) return false;
      if (q.exact && !/^\s*\$ \S/m.test(excerpt)) return false;
      if (q.exact && excerpt.split('\n').length > 18) return false;
      const id = `${q.title} ${q.promptId}`;
      if (/trust|folder/i.test(id)) return !!q.projectRoot && excerpt.includes(q.projectRoot);
      if (/login|sign in|account/i.test(id) || q.kind === 'auth') return /(?:[\w.+-]+@[\w.-]+\.[a-z]{2,}|account\s*[:=]\s*\S+|signed in as\s+\S+)/i.test(excerpt);
      return true;
    }
    async function refresh() {
      setPill(); // at once: a burst of changes must not leave the count behind
      if (surface.isOpen && !cardShown()) drawLoading();
      // One read at a time: changes that arrive meanwhile ask for one more, and never throw away the one under way.
      again = true;
      if (!running) running = (async () => { try { while (again) { again = false; await readOnce(); } } finally { running = null; } })();
      return running;
    }
    async function readOnce() {
      const token = refreshToken;
      try {
        const qs = await api.questions();
        if (token !== refreshToken) { again = true; return; } // closed meanwhile: read afresh
        const panes = api.getPanes();
        if (busy && surface.isOpen) return;
        const liveIds = new Set(qs.map((q) => q.id));
        const liveById = new Map(qs.map((q) => [q.id, fingerprint(q)]));
        const previous = current();
        const previousSentFingerprint = previous && lastSent.get(previous.id);
        lastSent = new Map([...lastSent].filter(([id, fp]) => liveIds.has(id) && liveById.get(id) === fp));
        cards = qs.filter((q) => { const p = panes.find((x) => x.id === q.pane); return p && (p.state === 'needs' || p.state === 'error'); })
          .sort((a, b) => (a.kind === 'failed' ? 1 : 0) - (b.kind === 'failed' ? 1 : 0) || age(a) - age(b) || a.pane - b.pane);
        index = Math.min(index, Math.max(0, cards.length - 1));
        // The card in front never changes by itself (except to move on from one you just answered).
        if (surface.isOpen && previous && previousSentFingerprint !== fingerprint(previous)) {
          const at = cards.findIndex((x) => x.pane === previous.pane);
          if (at >= 0) index = at;
        }
        if (surface.isOpen && previous) {
          const changed = changedFront(previous, cards);
          if (changed && shouldAnnounceQuestionChange(previous, busy, previousSentFingerprint)) {
            index = cards.indexOf(changed);
            const state = questionChangedState(changed, Date.now());
            message = state.message; suppressUntil = state.suppressUntil; selectedChoice = -1; confirmation = null;
          } else if (fingerprint(current() || {}) !== fingerprint(previous)) {
            suppressUntil = Math.max(suppressUntil, Date.now() + 400); selectedChoice = -1;
          }
        }
        setPill();
        if (surface.isOpen) render();
      } catch (_) {
        if (surface.isOpen) renderError();
      }
    }
    let drawn = null, drawnFingerprint = '';
    function cardShown() { return !!drawn && drawn.isConnected; }
    function drawLoading() { surface.body.replaceChildren(h('p', 'ft-deck-message', 'Checking panes…')); }
    function renderError() {
      surface.body.replaceChildren(h('h2', '', 'Needs you'), h('p', 'ft-deck-message', "Couldn't read your tiles."));
      const retry = button('Try again', refresh); retry.addEventListener('keydown', (e) => { if (e.key === 'Enter') refresh(); });
      surface.body.append(retry);
    }
    function button(label, fn, cls = '') { const b = h('button', `ft-deck-button ${cls}`, label); b.type = 'button'; b.addEventListener('click', fn); return b; }
    function current() { return cards[index] || null; }
    function setMessage(text, ms = 0) { message = text; clearTimeout(messageTimer); if (ms) messageTimer = setTimeout(() => { message = ''; render(); }, ms); render(); }
    function move(delta) {
      if (!cards.length || busy) return;
      if (delta > 0) skipped.add(fingerprint(current()));
      index = (index + delta + cards.length) % cards.length; selectedChoice = -1;
      if (index === 0 && skipped.size >= cards.length) message = 'Left for later'; else message = '';
      confirmation = null; suppressUntil = Date.now() + 400; render();
    }
    function onDeckOpen() { restorePane = cur && cur.focused && cur.focused.id || null; suppressUntil = Date.now() + 400; selectedChoice = -1; confirmation = null; message = ''; surface.body.replaceChildren(); cards = []; index = 0; refresh(); }
    function onDeckClose() {
      refreshToken++;
      confirmation = null;
      const id = restorePane; restorePane = null;
      if (!id) return;
      const p = api.getPanes().find((x) => x.id === id);
      if (p) { api.goToPane(id); pulse(id); announce(`Back in #${id} ${p.name}`); return; }
      const next = api.getPanes()[0];
      if (next) { api.goToPane(next.id); pulse(next.id); announce(`That pane closed. You're now in #${next.id} ${next.name}`); }
    }
    function openPane(q) {
      if (!q) return;
      const p = paneFor(q); const id = q.pane;
      restorePane = null;
      confirmation = null;
      surface.close();
      if (p) { api.goToPane(id); pulse(id); announce(`You're now typing in #${id} ${p.name}`); }
      else { const next = api.getPanes()[0]; if (next) { api.goToPane(next.id); announce(`#${id} closed. Nothing was sent. You're now typing in #${next.id} ${next.name}`); } else announce(`#${id} closed. Nothing was sent.`); }
    }
    function pulse(id) {
      const p = byId.get(Number(id));
      if (p && p.el) { p.el.classList.remove('pulse'); void p.el.offsetWidth; p.el.classList.add('pulse'); setTimeout(() => p.el.classList.remove('pulse'), 900); }
    }
    function announce(text) { if (typeof notice === 'function') notice(text); }
    function dismiss(q) {
      confirmation = null;
      const p = byId.get(Number(q.pane));
      if (p) acknowledge(p);
      cards = cards.filter((x) => x.pane !== q.pane); index = Math.min(index, Math.max(0, cards.length - 1)); render();
    }
    function render(scrollTop) {
      if (!surface.isOpen) return;
      const q = current();
      // A redraw of the same question keeps the place you had read to.
      const oldBox = cardShown() && q && drawnFingerprint === fingerprint(q) && surface.body.querySelector('.ft-deck-box');
      if (scrollTop === undefined && oldBox) scrollTop = oldBox.scrollTop;
      if (!q) {
        const stopped = api.getPanes().filter((p) => p.stopped);
        const said = stopped.length ? `No question is waiting. ${stopped.map((p) => `#${p.id}`).join(', ')} may have stopped early: open to check.` : 'Nothing needs you';
        surface.body.replaceChildren(h('h2', '', 'Needs you'), h('p', '', said), ...stopped.map((p) => button(`Open #${p.id}`, () => { surface.close(); api.goToPane(p.id); })), h('p', 'ft-deck-hint', 'Press Esc to go back.'));
        return;
      }
      const p = paneFor(q), n = cards.length, pos = index + 1;
      const c = choicesFor(q, p), failed = q.kind === 'failed', wants = q.kind === 'notice' || q.kind === 'question' || q.kind === 'auth';
      const root = h('section', `ft-deck-card ${failed ? 'is-failed' : ''}`);
      root.dataset.pane = String(q.pane); root.dataset.state = busy ? 'sending' : failed ? 'failed' : wants ? 'wants' : c.length ? 'normal' : 'unread';
      root.append(h('div', 'ft-deck-context', `${safeText(q.project || 'Project')} › ${safeText(q.tab || 'Tab')} › #${q.pane} ${safeText(q.name || '')}`), h('div', 'ft-deck-count', `${pos} of ${n}`));
      if (failed) {
        root.append(h('h2', 'ft-deck-title ft-deck-failed', `✗ #${q.pane} ${safeText(q.name)} failed`), h('p', '', safeText(q.text || q.title)));
      } else if (wants) {
        root.append(h('h2', 'ft-deck-title', `● #${q.pane} wants you`), h('p', '', safeText(q.text || q.title)));
      } else {
        const canAnswer = answerContextReady(q);
        root.append(h('h2', 'ft-deck-title', safeText(q.title || 'Waiting for you')));
        if (q.excerpt) root.append(h('pre', 'ft-deck-box', shortRules(safeText(q.excerpt))));
        if (c.length && canAnswer) {
          const list = h('div', 'ft-deck-choices');
          c.forEach((choice, i) => {
            const number = choiceNumber(q, choice, i, c);
            const row = button('', () => choose(i, q, choice), `ft-deck-choice${selectedChoice === i ? ' is-selected' : ''}`); row.setAttribute('aria-selected', String(selectedChoice === i));
            row.append(h('kbd', '', number === null ? 'Esc' : String(number)), h('span', '', safeText(choice.label)));
            if (/always|don't ask|do not ask|never ask|allow.*future/i.test(choice.label) || choice.key === 'p') row.append(h('span', 'ft-deck-tag', 'Allows this from now on'));
            list.append(row);
          }); root.append(list);
        } else {
          root.append(h('p', 'ft-deck-message', "Can't read the choices."));
          if (q.text) root.append(h('pre', 'ft-deck-box', safeText(String(q.text).split('\n').slice(-12).join('\n'))));
        }
      }
      if (q.agent === 'claude' && c.length && c.length < String(q.excerpt || '').split('\n').filter((l) => /^\s*(?:[❯›>]\s*)?[1-9][.)]\s/.test(l)).length) root.append(h('p', 'ft-deck-hint', 'The other choices can only be picked in the pane (O).'));
      const status = h('p', 'ft-deck-status', message || (busy ? `Sending your answer to #${q.pane}…` : ''));
      root.append(status);
      surface.body.replaceChildren(root);
      drawn = root; drawnFingerprint = fingerprint(q);
      const box = root.querySelector('.ft-deck-box');
      if (box && scrollTop !== undefined) box.scrollTop = scrollTop;
      const actions = h('div', 'ft-deck-actions');
      const needsScroll = !!box && box.scrollHeight > box.clientHeight + 1;
      const boxAtEnd = !needsScroll || box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
      const choiceList = root.querySelector('.ft-deck-choices');
      if (choiceList && !boxAtEnd) choiceList.hidden = true;
      const answerable = answerContextReady(q);
      if (needsScroll && !boxAtEnd) root.append(h('p', 'ft-deck-hint', 'Press ↓ to read it all, then answer.'));
      actions.append(button('Later', () => move(1)), button('Go to pane', () => openPane(q)));
      if (failed || wants) actions.append(button('Dismiss', () => dismiss(q)));
      actions.append(button('Close', () => surface.close())); root.append(actions);
      const nums = c.map((choice, i) => choiceNumber(q, choice, i, c)).filter((n) => n !== null);
      const footerKeys = c.length && answerable && boxAtEnd ? `${nums.join('–')}${c.some((choice, i) => choiceNumber(q, choice, i, c) === null) ? ' · Esc decline' : ''} · S later · O go to pane · Esc back` : 'S later · O go to pane · Esc back';
      root.append(h('p', 'ft-deck-hint', 'Typing stays on this card')); root.append(h('p', 'ft-deck-footer', footerKeys));
      surface.body.focus();
    }
    async function choose(i, shown, choice) {
      if (busy || Date.now() < suppressUntil || !surface.isOpen || fingerprint(current()) !== fingerprint(shown)) return;
      const box = surface.body.querySelector('.ft-deck-box');
      if (box && box.scrollHeight > box.clientHeight + 1 && box.scrollTop + box.clientHeight < box.scrollHeight - 1) { setMessage('Press ↓ to read it all, then answer.'); return; }
      if (lastSent.has(shown.id)) return;
      const id = fingerprint(shown), opened = refreshToken;
      // Sending from this moment: with many panes the read below takes seconds, and a second press must not send again.
      busy = true; message = ''; render();
      try {
        const p = paneFor(shown);
        const before = p && p.state === 'needs' ? (await api.questions()).find((q) => q.pane === shown.pane) : null;
        // Closed while reading (Esc, Go to pane): you left, so nothing is sent.
        if (opened !== refreshToken) { busy = false; return; }
        if (!before || fingerprint(before) !== id || !choicesFor(before, p).some((x) => x.key === choice.key)) { confirmation = null; throw new Error('changed'); }
        const persistent = /always|don't ask|do not ask|never ask|allow.*future/i.test(choice.label) || choice.key === 'p';
        if (persistent && (!confirmation || confirmation.id !== id || confirmation.choice !== i)) {
          busy = false; confirmation = { id, choice: i }; setMessage(`Also allows this later. Press ${choiceNumber(shown, choice, i, choicesFor(shown, p))} again.`); return;
        }
        if (!persistent) confirmation = null;
        await api.answer(before, choice.key);
        lastSent.set(shown.id, id);
        answerListeners.forEach((fn) => { try { fn(before, choice.key); } catch (_) {} });
        message = `Sent to #${shown.pane} ✓`;
        // A slow agent may take a moment to move on: only after 3 s is it "still needs you".
        const sentAt = Date.now();
        const settle = async () => {
          const latest = (await api.questions()).find((q) => q.pane === shown.pane);
          if (latest && fingerprint(latest) === id && Date.now() - sentAt < 3000) { setTimeout(settle, 500); return; }
          busy = false; message = '';
          if (!latest || fingerprint(latest) !== id) await refresh(); else { message = `Sent, but #${shown.pane} still needs you.`; render(); }
        };
        setTimeout(settle, 1000);
      } catch (err) {
        busy = false; message = /changed|no longer shows/i.test(err.message) ? `#${shown.pane}'s question changed. Nothing was sent.` : `Couldn't send to #${shown.pane}. Nothing was sent.`; await refresh();
      }
      render();
    }
    surface.body.addEventListener('keydown', (e) => {
      if (e.repeat || !surface.isOpen) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); surface.close(); return; }
      const q = current(); if (!q) return;
      // No key acts on a card that is not the one on screen.
      if (e.key !== 'Tab' && (!cardShown() || drawnFingerprint !== fingerprint(q))) return;
      if (e.key.toLowerCase() === 's' || e.key === 'ArrowRight') { e.preventDefault(); move(1); return; }
      if (e.key === 'ArrowLeft') { e.preventDefault(); move(-1); return; }
      if (e.key.toLowerCase() === 'o') { e.preventDefault(); openPane(q); return; }
      if (e.key.toLowerCase() === 'm' && (q.kind === 'failed' || q.kind === 'notice' || q.kind === 'question' || q.kind === 'auth')) { e.preventDefault(); dismiss(q); return; }
      const c = choicesFor(q, paneFor(q));
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const box = surface.body.querySelector('.ft-deck-box');
        if (box && box.scrollHeight > box.clientHeight + 1 && ((e.key === 'ArrowDown' && box.scrollTop + box.clientHeight < box.scrollHeight - 1) || (e.key === 'ArrowUp' && box.scrollTop > 0))) {
          e.preventDefault(); box.scrollTop += e.key === 'ArrowDown' ? Math.max(40, box.clientHeight * 0.75) : -Math.max(40, box.clientHeight * 0.75); render(box.scrollTop); return;
        }
        if (c.length) { e.preventDefault(); selectedChoice = (selectedChoice + (e.key === 'ArrowDown' ? 1 : -1) + c.length) % c.length; render(); return; }
      }
      const box = surface.body.querySelector('.ft-deck-box');
      const boxReady = !box || box.scrollHeight <= box.clientHeight + 1 || box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
      const answerable = answerContextReady(q);
      const choiceIndex = c.findIndex((choice, i) => choiceNumber(q, choice, i, c) === Number(e.key));
      if (/^[1-9]$/.test(e.key) && answerable && boxReady && choiceIndex >= 0) { e.preventDefault(); choose(choiceIndex, q, c[choiceIndex]); }
      else if (e.key === 'Enter' && !(e.target && e.target.tag === 'button' || e.target && e.target.tagName === 'BUTTON')) { e.preventDefault(); if (selectedChoice >= 0 && c[selectedChoice] && answerable && boxReady) choose(selectedChoice, q, c[selectedChoice]); else setMessage('Press a number to answer'); }
    });
    window.addEventListener('keydown', (e) => {
      if (!surface.isOpen) return;
      if (e.metaKey && e.key.toLowerCase() === 'j' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); surface.close(); return; }
      const key = e.key.toLowerCase();
      const appShortcut = e.metaKey && (['t', 'd', 'w', 'n', 'p', 'f', 'b', 'i', 'j', 'k', 'z', 'c', 'q', 'm', 'h', '/', '[', ']', '=', '-', 'enter', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].includes(key) || (e.shiftKey && ['p', 'b', 'w', 'r', 't', 'e', 'z', 'n'].includes(key)) || (e.altKey && ['arrowright', 'arrowleft', '1', '2', '3', '4', '5', '6', '7', '8', '9', '[', ']'].includes(key)));
      if (appShortcut) { surface.close(); return; }
      if (e.metaKey && ['c', 'q'].includes(key)) return;
      if (e.metaKey || e.ctrlKey) { e.preventDefault(); e.stopPropagation(); }
    }, true);
    surface.body.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const focusables = [...surface.body.querySelectorAll('button:not([disabled]), [tabindex]:not([tabindex="-1"])')];
      if (!focusables.length) { e.preventDefault(); surface.body.focus(); return; }
      const at = focusables.indexOf(document.activeElement);
      const next = e.shiftKey ? (at <= 0 ? focusables.length - 1 : at - 1) : (at < 0 || at === focusables.length - 1 ? 0 : at + 1);
      e.preventDefault(); focusables[next].focus();
    });
    api.onPaneState((state) => {
      setPill();
      const q = current();
      // Our own answer is on its way: keep "Sent to #N ✓"; the timer in choose() moves on.
      if (busy && q && q.pane === state.id) return;
      if (busy) { refresh(); return; }
      // Answered here, and it moved on late: that is the answer arriving, not someone else's.
      if (q && q.pane === state.id && state.state !== 'closed' && !['needs', 'error'].includes(state.state) && lastSent.get(q.id) === fingerprint(q)) { message = `Sent to #${q.pane} ✓`; setTimeout(refresh, 1000); render(); return; }
      if (q && q.pane === state.id && (state.state === 'closed' || !['needs', 'error'].includes(state.state))) {
        clearTimeout(stateTransitionTimer);
        message = state.state === 'closed' ? `#${q.pane} closed. Nothing was sent.` : `#${q.pane} no longer needs you.`;
        suppressUntil = Date.now() + 1500; render();
        stateTransitionTimer = setTimeout(() => { cards = cards.filter((x) => x.id !== q.id); index = Math.min(index, Math.max(0, cards.length - 1)); message = ''; refresh(); }, 1500);
        return;
      }
      refresh();
    });
    surface.body.addEventListener('focusout', () => { if (surface.isOpen) setTimeout(() => { if (surface.isOpen && !surface.el.contains(document.activeElement)) surface.body.focus(); }, 0); });
    refresh();
  });
})();
