// SPDX-License-Identifier: Apache-2.0
// Review (module "review-table"): the window part. A full sheet over the grid: the files handed in, a preview, Keep /
// Ask for changes / Later, and one "Send marks to lead" that shows the exact message before anything is typed.
// Every name, claim and file is untrusted: textContent only, and HTML runs in a frame with scripts off.
(function () {
  'use strict';
  window.features.register('review-table', (api) => {
    const h = api.h;
    let all = []; // items of every project, from main.js
    let selId = '';
    let mode = ''; // '' | 'note' | 'confirm'
    let shown = ''; // what the preview holds now: id and disk state
    let ready = ''; // id whose preview opened: only that one can be marked
    let note = null; // the note field
    let noteId = ''; // the item it was opened on
    const drafts = {}; // itemId -> note typed but not saved: a refused save or Close does not lose it
    let choose = {}; // itemId -> pane, picked by the person for items with no lead
    let timer = 0;
    let lastRoot = null;
    let asked = 0;
    let stopped = 0; // bumped by Cancel, Esc and Close: a send begun before that types nothing more

    const clean = (s) => String(s == null ? '' : s).replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, ' ').replace(/[\u202a-\u202e\u2066-\u2069]/g, '');
    const root = () => (api.getProjects().find((p) => p.shown) || {}).root || '';
    const projectName = () => (api.getProjects().find((p) => p.shown) || {}).name || '';
    const mine = () => all.filter((i) => i.projectRoot === root());
    const sel = () => mine().find((i) => i.id === selId) || null;
    const unmarked = (i) => !i.sent && !i.mark && !i.superseded; // what still waits for the person
    const plural = (n) => `${n} item${n === 1 ? '' : 's'}`;
    const status = (i) => (i.sent ? (i.sent.mark === 'keep' ? '✓ Sent: Keep' : '↩ Sent back')
      : i.unconfirmed ? '? Not confirmed' : i.mark === 'keep' ? '✓ Keep (not sent)' : i.mark === 'back' ? '↩ Ask for changes (not sent)' : '• to review');

    let pill = null; // made the first time there is something to show: nothing is added to the window before that
    function drawPill() {
      const list = mine();
      const n = list.filter(unmarked).length;
      const waiting = list.some((i) => !i.sent);
      if (!pill && !waiting) return;
      if (!pill) pill = api.addPill({ id: 'review', title: 'Review finished work (⌥⌘V)', onClick: () => sheet.open() });
      pill.set({ text: n ? `Review ${n}` : 'Review', hidden: !waiting });
    }

    const sheet = api.registerPanel({ id: 'review', kind: 'full', label: 'Review', onOpen, onClose });
    const ui = {};
    const button = (text, run, key) => {
      const b = h('button', '', text);
      b.type = 'button';
      if (key) b.append(h('kbd', '', key));
      b.onclick = run;
      return b;
    };

    function build() {
      const head = h('header', 'rv-head');
      const titles = h('div', 'rv-titles');
      ui.crumb = h('div', 'rv-crumb');
      ui.count = h('div', 'rv-count');
      titles.append(h('h2', '', 'Review'), ui.crumb);
      head.append(titles, ui.count, button('Close', () => sheet.close(), 'Esc'));

      const rail = h('aside', 'rv-rail');
      ui.railTitle = h('div', 'rv-railtitle');
      ui.list = h('div', 'rv-list');
      ui.list.tabIndex = 0;
      ui.list.setAttribute('role', 'listbox');
      ui.list.setAttribute('aria-label', 'Items to review');
      rail.append(ui.railTitle, ui.list);

      const main = h('main', 'rv-main');
      ui.claim = h('div', 'rv-claim');
      ui.from = h('div', 'rv-from');
      ui.notices = h('div', 'rv-notices');
      ui.label = h('div', 'rv-label');
      ui.preview = h('div', 'rv-preview');
      ui.note = h('div', 'rv-note');
      const actions = h('div', 'rv-actions');
      ui.keep = button('Keep', () => mark('keep'), 'K');
      ui.back = button('Ask for changes', openNote, 'S');
      ui.later = button('Later', later, 'Space');
      ui.unmark = button('Clear mark', () => mark(null));
      ui.remove = button('Remove from list', remove);
      ui.remove.title = 'The file in the project is not touched';
      ui.say = h('div', 'rv-say');
      ui.say.setAttribute('role', 'status');
      ui.send = button('Send marks to lead', openConfirm);
      ui.send.className = 'rv-send';
      actions.append(ui.keep, ui.back, ui.later, ui.unmark, ui.remove, ui.say, ui.send);
      main.append(ui.claim, ui.from, ui.notices, ui.label, ui.preview, ui.note, actions);

      ui.cols = h('div', 'rv-cols');
      ui.cols.append(rail, main);
      ui.empty = h('div', 'rv-empty');
      ui.empty.append(h('p', 'rv-emptytitle', 'Nothing to review yet.'), h('p', '', 'Ask a helper to run: runcom submit <file> "what it is"'));
      ui.confirm = h('div', 'rv-confirm');
      sheet.body.replaceChildren(h('div', 'rv-banner', 'Typing stays in Review'), head, ui.cols, ui.empty, ui.confirm);
      sheet.body.addEventListener('keydown', onKey);
    }
    build();

    const say = (text) => { ui.say.textContent = text; asked = text ? Date.now() : 0; };
    const keepFocus = () => { if (sheet.isOpen && !sheet.el.contains(document.activeElement)) sheet.body.focus(); };

    function render() {
      drawPill();
      if (!sheet.isOpen) return;
      const list = mine();
      if (!sel()) selId = (list.find(unmarked) || list.find((i) => !i.sent) || list[0] || {}).id || '';
      const i = sel();
      const marked = list.filter((x) => !x.sent && x.mark).length;
      ui.empty.hidden = !!list.length || mode === 'confirm';
      ui.cols.hidden = !list.length || mode === 'confirm';
      ui.confirm.hidden = mode !== 'confirm';
      ui.crumb.textContent = [i ? clean(i.src.project) : projectName(), i ? clean(i.src.tab) : '', `Review ${list.filter(unmarked).length}`].filter(Boolean).join(' / ');
      ui.count.textContent = `${plural(list.length)} · ${marked} marked`;
      ui.send.disabled = !marked;
      if (Date.now() - asked > 8000) ui.say.textContent = marked && !list.some(unmarked) ? 'All marked. Send to lead?' : '';
      ui.railTitle.textContent = `To review · ${list.filter(unmarked).length}`;
      const sig = JSON.stringify(list.map((x) => [x.id, status(x), x.closed, x.disk, x.id === selId]));
      if (ui.list.dataset.sig !== sig) {
        ui.list.dataset.sig = sig;
        const newer = (x) => list.some((y) => y.path === x.path && y.at > x.at && y.id !== x.id);
        ui.list.replaceChildren(...list.map((x, n) => {
          const row = h('div', `rv-item${x.id === selId ? ' rv-sel' : ''}`);
          row.id = `rv-row-${n}`;
          row.dataset.id = x.id;
          row.setAttribute('role', 'option');
          row.setAttribute('aria-selected', String(x.id === selId));
          row.append(h('div', 'rv-name', clean(x.name)),
            h('div', 'rv-sub', [clean(x.src.name) || `pane ${x.src.pane}`, x.closed ? 'Pane closed' : '', newer(x) ? 'newer version below' : ''].filter(Boolean).join(' · ')),
            h('div', `rv-status${x.mark === 'keep' || (x.sent && x.sent.mark === 'keep') ? ' rv-kept' : ''}`, status(x)));
          row.onclick = () => { if (!mode) select(x.id); };
          return row;
        }));
        const row = ui.list.querySelector('.rv-sel');
        if (row) { ui.list.setAttribute('aria-activedescendant', row.id); row.scrollIntoView({ block: 'nearest' }); }
      }
      drawItem(i);
      keepFocus();
    }

    function drawItem(i) {
      if (!i) { shown = ready = ''; ui.preview.replaceChildren(); return; }
      ui.claim.textContent = !i.claim ? 'No description. Check the file.' : i.claimSource === 'report' ? `From its report: “${clean(i.claim)}”` : `“${clean(i.claim)}”`;
      ui.from.textContent = `From: ${[`#${i.src.pane}`, clean(i.src.name)].filter(Boolean).join(' ')} · ${clean(i.src.project)}`;
      const notes = [
        i.cleared ? 'This file has changed. Its mark was cleared.' : '',
        i.disk === 'changed' ? 'This file has changed. You are seeing the submitted copy.' : '',
        i.disk === 'gone' ? 'File not found. You are seeing the submitted copy.' : '',
        i.closed ? 'Pane closed' : '',
        i.who === 'verified' ? '' : 'Sender not verified.',
        i.mark === 'back' && !i.sent ? `Your note: ${clean(i.note)}` : '',
        i.sent && i.sent.note ? `Sent note: ${clean(i.sent.note)}` : '',
      ].filter(Boolean);
      ui.notices.replaceChildren(...notes.map((t) => h('div', 'rv-notice', t)));
      ui.label.textContent = `Previewing ${clean(i.name)}`;
      const can = !i.sent && ready === i.id && mode !== 'note';
      ui.keep.disabled = ui.back.disabled = !can;
      ui.unmark.hidden = !i.mark || !!i.sent;
      ui.remove.hidden = !!i.sent;
      ui.remove.disabled = ui.later.disabled = mode === 'note';
      const key = `${i.id}|${i.disk}|${i.diskHash}`;
      if (key !== shown) preview(i, key);
    }

    // ----- preview -----
    // No script, no link, nothing fetched: the markup is stripped, given its own policy, and framed with everything off.
    function safeHtml(text) {
      const doc = new DOMParser().parseFromString(text, 'text/html');
      for (const el of doc.querySelectorAll('script, link, base, meta, iframe, frame, object, embed, portal, template')) el.remove();
      for (const el of doc.querySelectorAll('*')) {
        for (const a of [...el.attributes]) {
          const n = a.name.toLowerCase();
          if (n.startsWith('on') || n.endsWith('href') || ['action', 'formaction', 'ping', 'autofocus', 'srcdoc'].includes(n)
            || (['src', 'srcset', 'poster', 'background'].includes(n) && !/^data:/i.test(a.value.trim()))) el.removeAttribute(a.name);
        }
        if (/^(button|input|select|textarea)$/i.test(el.tagName)) el.setAttribute('disabled', '');
      }
      const policy = '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:"><style>html{background:white;color:black;font-family:-apple-system,BlinkMacSystemFont,sans-serif}</style>';
      return `<!doctype html><html><head>${policy}${[...doc.head.children].map((el) => el.outerHTML).join('')}</head>${doc.body.outerHTML}</html>`;
    }
    const visible = (text) => text.replace(/[\u202a-\u202e\u2066-\u2069]/g, (c) => `[U+${c.charCodeAt(0).toString(16).toUpperCase()}]`);

    function failed(i, key, why) {
      if (shown !== key) return;
      ready = '';
      const retry = button('Try again', () => { shown = ''; render(); });
      const skip = button('Later', later);
      const box = h('div', 'rv-error');
      box.append(h('p', '', 'Could not open this file.'), h('p', 'rv-path', clean(i.path)), h('p', '', clean(why)), retry, skip);
      ui.preview.replaceChildren(box);
      ui.keep.disabled = ui.back.disabled = true;
    }

    async function preview(i, key) {
      shown = key;
      ready = '';
      ui.keep.disabled = ui.back.disabled = true;
      ui.preview.replaceChildren(h('p', 'rv-loading', 'Opening file…'));
      let f;
      try { f = await api.invoke('read', { id: i.id }); } catch (err) { failed(i, key, err.message); return; }
      if (shown !== key) return;
      let el;
      if (f.kind === 'html') {
        el = h('div', 'rv-html');
        const frame = h('iframe');
        frame.setAttribute('sandbox', '');
        frame.tabIndex = -1;
        frame.title = 'Submitted page';
        frame.srcdoc = safeHtml(f.text);
        el.append(h('div', 'rv-hint', 'Submitted page. Scripts, links and files beside it are off.'), frame);
      } else if (f.kind === 'image') {
        el = h('div', 'rv-image');
        const img = h('img');
        img.alt = clean(i.name);
        img.onerror = () => failed(i, key, 'the image is broken');
        img.onload = () => { if (shown === key) { ready = i.id; render(); } };
        img.src = `data:${f.mime};base64,${f.base64}`;
        el.append(img);
        ui.preview.replaceChildren(el);
        return;
      } else if (f.kind === 'none') {
        el = h('div', 'rv-error');
        el.append(h('p', '', 'This kind of file cannot be previewed.'), h('p', 'rv-path', clean(i.path)));
      } else {
        el = h('pre', `rv-text rv-${f.kind}`, visible(f.text) || '(empty file)');
        el.tabIndex = 0;
      }
      ui.preview.replaceChildren(el);
      ready = i.id;
      render();
    }

    // ----- choosing and marking -----
    function select(id) { selId = id; say(''); render(); }
    function move(step) {
      const list = mine();
      const at = list.findIndex((x) => x.id === selId);
      const next = list[Math.min(list.length - 1, Math.max(0, at + step))];
      if (next) select(next.id);
    }
    function selectNext() {
      const list = mine();
      const at = list.findIndex((x) => x.id === selId);
      const next = [...list.slice(at + 1), ...list.slice(0, at)].find(unmarked);
      if (next) selId = next.id;
    }
    function later() { if (mode) return; say(''); selectNext(); render(); }

    async function remove() {
      const i = sel();
      if (!i || i.sent || mode) return;
      sheet.body.focus(); // so a second Space or Return cannot take the next one off too
      say('');
      try { await api.invoke('remove', { id: i.id }); } catch (err) { say(err.message); return; }
      const list = mine();
      const at = list.findIndex((x) => x.id === i.id);
      selId = ((list.slice(at + 1).find(unmarked) || list[at + 1] || list[at - 1]) || {}).id || '';
      await refresh();
    }

    async function mark(m, text) {
      const i = sel();
      if (!i || i.sent || (m && ready !== i.id)) return;
      const before = { mark: i.mark, note: i.note };
      Object.assign(i, { mark: m, note: text || '' }); // shown at once, so a second K is about the next item
      say('');
      if (m) selectNext();
      render();
      try { await api.invoke('mark', { id: i.id, mark: m, note: text, seen: i.diskHash }); } catch (err) {
        Object.assign(i, before);
        selId = i.id;
        say(err.message);
        await refresh();
        return;
      }
      delete drafts[i.id];
      await refresh();
    }

    function openNote() {
      const i = sel();
      if (!i || i.sent || ready !== i.id) return;
      mode = 'note';
      note = h('input');
      note.type = 'text';
      note.maxLength = 300;
      note.value = drafts[i.id] || i.oldNote || '';
      noteId = i.id;
      note.placeholder = 'What should change?';
      note.setAttribute('aria-label', 'What should change?');
      ui.note.replaceChildren(note, button('Save', saveNote, '↵'), button('Cancel', () => { delete drafts[noteId]; cancel(); }));
      render();
      note.focus();
    }
    function saveNote() {
      const text = note.value;
      if (!text.trim()) { say('Write what should change.'); note.focus(); return; }
      drafts[noteId] = text;
      if (selId === noteId && sel() && ready !== noteId) { say('The file is still opening. Press Save again.'); note.focus(); return; }
      if (selId !== noteId || !sel()) { closeMode(); say('That item changed, so the note was not saved.'); render(); return; }
      closeMode();
      mark('back', text);
    }
    function closeMode() {
      mode = '';
      note = null;
      ui.note.replaceChildren();
      ui.confirm.replaceChildren();
      sheet.body.focus();
    }
    function cancel() { stopped++; closeMode(); render(); }

    // ----- sending -----
    const noteFirst = () => { say('Save or cancel your note first.'); note.focus(); };
    async function openConfirm() {
      if (mode === 'note') { noteFirst(); return; }
      choose = {};
      await drawConfirm();
    }
    async function drawConfirm(problem = '') {
      let p;
      try { p = await api.invoke('plan', { projectRoot: root(), choose }); } catch (err) { say(err.message); return; }
      if (!sheet.isOpen) return;
      if (mode === 'note') return; // a note was opened while this loaded: it stays
      if (p.stale) { await refresh(); say('This file has changed. Its mark was cleared.'); if (!p.groups.length && !p.unled.length) { cancel(); return; } }
      if (!p.groups.length && !p.unled.length) { cancel(); return; }
      mode = 'confirm';
      const out = [h('h3', '', 'Send these decisions?')];
      for (const g of p.groups) {
        out.push(h('div', 'rv-to', `To: #${g.pane} ${clean(g.name)} (${g.agent})`), h('pre', 'rv-message', visible(g.text)));
        if (g.waiting) out.push(h('p', 'rv-problem', 'The lead is waiting on a question. Answer it, then try again.'));
      }
      if (p.unled.length) {
        out.push(h('p', '', 'Choose who gets these decisions'), h('p', 'rv-hint', p.unled.map((u) => clean(u.name)).join(', ')));
        for (const c of p.candidates) out.push(button(`#${c.pane} ${clean(c.name)} · ${c.agent} · ${clean(c.project)}`, () => { for (const u of p.unled) choose[u.id] = { pane: c.pane, jid: c.jid, run: c.run }; drawConfirm(); }));
        if (!p.candidates.length) out.push(h('p', '', 'No Claude or Codex pane is open.'));
      }
      if (problem) out.push(h('p', 'rv-problem', problem));
      const go = button(problem ? 'Try again' : 'Send', () => { go.disabled = true; send(p.groups); });
      go.disabled = !p.groups.length || !!p.unled.length || p.groups.some((g) => g.waiting);
      const no = button(problem ? 'Close' : 'Cancel', cancel);
      const row = h('div', 'rv-row');
      row.append(go, no);
      out.push(row);
      ui.confirm.replaceChildren(...out);
      render();
      no.focus();
    }
    async function send(groups) {
      const results = [];
      let problem = '';
      const since = stopped;
      for (const g of groups) {
        let begun;
        try { begun = await api.invoke('begin', { projectRoot: root(), choose, pane: g.pane, jid: g.jid, run: g.run, agent: g.agent, text: g.text }); } catch (err) { problem = err.message; break; }
        if (stopped !== since) { await api.invoke('finish', { ids: begun.ids, result: 'failed' }); break; }
        let result = 'failed';
        let why = '';
        try { result = (await api.sendText(g.pane, g.text, { expect: g.agent, jid: g.jid, run: g.run })).result; } catch (err) { why = err.message; }
        const out = await api.invoke('finish', { ids: begun.ids, result });
        results.push(out);
        if (out === 'failed') { problem = /question/i.test(why) ? 'The lead is waiting on a question. Answer it, then try again.' : `Not sent. Your marks are kept. ${clean(why || result)}`; break; }
      }
      await refresh();
      if (stopped !== since) { // cancelled: say only what had already gone, and leave what is open now alone
        if (results.some((x) => x !== 'failed')) say('Already sent before you cancelled. Check the lead pane.');
        return;
      }
      if (!sheet.isOpen) return;
      if (problem) { await drawConfirm(problem); return; }
      closeMode();
      say(results.includes('unconfirmed') ? 'Sent, but not confirmed. Check the lead pane before sending again.' : 'Sent to the lead.');
      render();
    }

    // ----- keys -----
    function onKey(e) {
      if (e.key === 'Tab') {
        const stops = [...sheet.body.querySelectorAll('button, input, [tabindex="0"]')].filter((el) => !el.disabled && el.offsetParent);
        if (!stops.length) return;
        e.preventDefault();
        const at = stops.indexOf(document.activeElement);
        stops[at < 0 ? (e.shiftKey ? stops.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
        return;
      }
      if (e.key === 'Enter' && e.repeat) { e.preventDefault(); return; }
      if (mode === 'note') {
        if (e.key === 'Enter' && e.target === note && !e.isComposing) { e.preventDefault(); saveNote(); }
        return;
      }
      if (mode || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (e.target.classList.contains('rv-text')) return; // there the arrows scroll
        e.preventDefault();
        move(e.key === 'ArrowUp' ? -1 : 1);
        return;
      }
      const k = e.key.toLowerCase();
      if (k !== 'k' && k !== 's' && k !== ' ') return;
      if (k === ' ' && e.target.tagName === 'BUTTON') { if (e.repeat) e.preventDefault(); return; }
      e.preventDefault();
      if (e.repeat) return;
      if (k === 'k') mark('keep');
      else if (k === 's') openNote();
      else later();
    }
    // On the window, so it runs before every other key handler: no key or app shortcut reaches the grid under the sheet.
    function guard(e) {
      if (api.coreDialogOpen()) return;
      const other = document.activeElement && document.activeElement.closest('.ft-surface');
      if (other && other !== sheet.el) return;
      const stop = () => { e.preventDefault(); e.stopPropagation(); };
      if (e.metaKey) {
        const k = e.key.toLowerCase();
        if (['q', 'h', 'm', 'c'].includes(k) || (note && e.target === note && ['v', 'x', 'a'].includes(k))) return;
        stop();
        return;
      }
      if (e.ctrlKey && e.key === 'Tab') { stop(); return; }
      if (!sheet.el.contains(document.activeElement)) { stop(); sheet.body.focus(); return; }
      if (e.key === 'Escape' && mode) { stop(); if (mode === 'note') delete drafts[noteId]; cancel(); } // the note or the message first, then the sheet
    }
    // A click inside the preview frame would take the keys with it: take them back.
    const onBlur = () => setTimeout(() => { if (sheet.isOpen && document.activeElement && document.activeElement.tagName === 'IFRAME') sheet.body.focus(); }, 0);

    // ----- keeping up -----
    async function refresh() {
      try { all = (await api.invoke('state')).items; } catch (err) { console.error('review:', err.message); return; }
      render();
    }
    function rollCall() { api.invoke('alive').then(refresh, () => {}); }
    function onOpen() {
      selId = '';
      shown = ready = '';
      ui.list.dataset.sig = '';
      say('');
      window.addEventListener('keydown', guard, true);
      window.addEventListener('blur', onBlur);
      render();
      refresh().then(rollCall);
      timer = setInterval(rollCall, 3000);
    }
    function onClose() {
      window.removeEventListener('keydown', guard, true);
      window.removeEventListener('blur', onBlur);
      clearInterval(timer);
      if (note && note.value.trim()) drafts[noteId] = note.value;
      stopped++;
      mode = '';
      note = null;
      ui.note.replaceChildren();
      ui.confirm.replaceChildren();
      ui.preview.replaceChildren();
      shown = ready = '';
    }

    api.registerCommand({ id: 'open', label: 'Review finished work', section: 'View', shortcut: 'meta+alt+v', run: () => sheet.open() });
    api.on('roll', ({ req }) => { api.invoke('rolled', { req, panes: api.getPanes() }).catch(() => {}); });
    api.on('changed', refresh);
    // there is no event for switching projects: a cheap look at which one is shown
    setInterval(() => { const r = root(); if (r !== lastRoot) { lastRoot = r; render(); } }, 500);
    refresh();
  });
})();
