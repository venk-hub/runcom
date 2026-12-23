// SPDX-License-Identifier: Apache-2.0
(function () {
  'use strict';
  window.features.register('moves', (api) => {
    const area = api.slot('overview');
    area.classList.add('mv-strip');
    area.tabIndex = 0;
    const title = api.h('div', 'mv-heading', 'Next up');
    const controls = api.h('div', 'mv-controls');
    let budget = 5;
    for (const n of [5, 20]) {
      const b = api.h('button', n === budget ? 'mv-budget on' : 'mv-budget', `${n} min`);
      b.dataset.budget = n;
      b.onclick = () => { budget = n; for (const x of controls.children) x.classList.toggle('on', Number(x.dataset.budget) === budget); refresh(); };
      controls.append(b);
    }
    const body = api.h('div', 'mv-rows');
    const cue = api.h('div', 'mv-cue', 'Press Return to open the top row. Typing stays in this list.');
    area.replaceChildren(title, controls, cue, body);
    let loaded = false;
    let later = [];
    let laterTimer = null;
    let returnGuard = false;
    let releaseTimer = null;
    let returnDown = false; // Space also clicks a button, and no Return release would ever follow it
    const swallowReturn = (e) => {
      if (e.key === 'Enter') returnDown = true;
      if (!returnGuard || e.key !== 'Enter') return;
      clearTimeout(releaseTimer); // down again: the guard stays until the next release
      e.preventDefault(); e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', swallowReturn, true);
    window.addEventListener('keypress', swallowReturn, true);
    window.addEventListener('keyup', (e) => {
      if (e.key === 'Enter') returnDown = false;
      if (!returnGuard || e.key !== 'Enter') return;
      clearTimeout(releaseTimer);
      releaseTimer = setTimeout(() => { returnGuard = false; }, 600);
    }, true);
    const openPane = (id, fromReturn) => {
      if (!id) return;
      opened = false;
      if (fromReturn === true || (fromReturn === 'click' && returnDown)) returnGuard = true;
      api.goToPane(Number(id));
    };
    // The strip is inside the Overview, whose own keys act on the tile selected there (Return opens it, ⌘⌫ closes it).
    // None of those may leave the strip.
    let top = null;
    // Cmd-Y or Esc puts things back: the Overview is closed again if Cmd-Y is what opened it.
    let opened = false;
    const dismiss = () => {
      const overview = area.closest && area.closest('#overview');
      const close = opened && overview && overview.querySelector('.ov-close');
      opened = false;
      if (close) close.click();
      else api.goToPane(api.focusedPane());
    };
    area.onkeydown = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss(); return; }
      if (!['Enter', 'Backspace', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.stopPropagation();
      if (e.key !== 'Enter' || e.repeat) { e.preventDefault(); return; }
      if (e.target !== area) return; // a button: the browser presses it
      e.preventDefault();
      if (top && top.pane) openPane(top.pane, true);
    };
    api.registerCommand({ id: 'open', label: 'Next up', shortcut: 'meta+y', run: () => {
      if (area.contains && area.contains(document.activeElement)) { dismiss(); return; }
      const overview = area.closest && area.closest('#overview');
      if (overview && overview.hidden) opened = true;
      if (typeof api.openOverview === 'function') api.openOverview();
      area.focus();
      refresh(); // entries may have changed in ways no tile state told this window about
    } });
    async function refresh() {
      if (!loaded) body.replaceChildren(api.h('p', 'mv-loading', 'Checking panes…'));
      let saved = [];
      let listFailed = false;
      try { const result = await api.invoke('list', {}); saved = result.entries || []; later = result.later || []; } catch { listFailed = true; }
      let questions = [];
      let questionsFailed = false;
      try { questions = await api.questions(); } catch { questionsFailed = true; }
      const panes = api.getPanes();
      const lead = saved.filter((x) => x.status === 'open').map((x) => {
        const pane = x.targetJid ? panes.find((p) => p.jid === x.targetJid) : null;
        return { kind: 'lead', title: x.title, minutes: x.minutes, frees: x.frees, urgent: !!x.urgent, pane: pane && pane.id, paneName: pane && pane.name, targetPane: x.targetPane, addedBy: x.addedBy, rank: x.urgent ? 0 : 3, createdAt: x.createdAt, id: x.id };
      });
      const allWaiting = questions.map((q) => {
        const pane = panes.find((p) => Number(p.id) === Number(q.pane));
        return { kind: q.kind === 'failed' ? 'failed' : 'question', detail: (q.title !== 'Waiting for you' && q.title) || q.text || { permission: 'asks for permission', question: 'asks a question', auth: 'asks you to sign in', notice: 'rang for you' }[q.kind] || '', title: `#${[q.pane, pane && pane.name].filter(Boolean).join(' ')} ${q.kind === 'failed' ? 'failed' : 'is waiting for you'}`, minutes: null, frees: 0, pane: pane && pane.id, paneName: pane && pane.name, rank: q.kind === 'failed' ? 2 : 1, createdAt: q.since || 0 };
      });
      const waiting = allWaiting.filter((q) => {
        const snooze = later.find((x) => !x.entryId && Number(x.pane) === Number(q.pane) && Number(x.since) === Number(q.createdAt)) || later.find((x) => Number(x.pane) === Number(q.pane) && Number(x.since) === Number(q.createdAt));
        if (!snooze || Date.now() >= snooze.until || Number(q.createdAt) !== Number(snooze.since)) return true;
        return false;
      });
      const merged = new Set();
      for (const item of lead) {
        const q = allWaiting.find((x) => x.pane && Number(x.pane) === Number(item.pane));
        if (q) { item.questionSince = q.createdAt; item.detail = q.detail; }
        const activeQ = waiting.find((x) => x.pane && Number(x.pane) === Number(item.pane) && !merged.has(x));
        const snooze = item.pane && later.find((x) => String(x.entryId || '') === String(item.id) && Number(x.pane) === Number(item.pane));
        if (snooze && Date.now() < snooze.until) item.snoozed = true;
        if (activeQ && !item.snoozed) { item.kind = 'question'; item.rank = activeQ.rank; merged.add(activeQ); }
      }
      const all = [...lead.filter((x) => !x.snoozed), ...waiting.filter((x) => !merged.has(x))].sort((a, b) => a.rank - b.rank || b.frees - a.frees || a.createdAt - b.createdAt);
      const chosen = []; let total = 0;
      for (const row of all) if (chosen.length < (budget === 5 ? 3 : 7) && total + (row.minutes === null ? 2 : row.minutes) <= budget) { chosen.push(row); total += row.minutes === null ? 2 : row.minutes; }
      top = chosen[0] || null;
      // Rebuilding the rows removes a focused button, which would leave the keyboard nowhere or on another button.
      const held = typeof document !== 'undefined' && area.contains && area.contains(document.activeElement) ? document.activeElement : null;
      const heldKey = held && held !== area ? held.dataset.key : '';
      const keepKeyboard = () => {
        if (!held || held === area) return;
        const again = heldKey && area.querySelector(`[data-key="${heldKey}"]`);
        (again || area).focus();
      };
      body.replaceChildren();
      if (listFailed) body.append(api.h('p', 'mv-error', 'Could not read your list. Waiting tiles are still shown.'));
      if (listFailed) {
        const retryList = api.h('button', 'mv-retry', 'Try again R');
        retryList.onclick = refresh;
        body.append(retryList);
      }
      if (questionsFailed) {
        const retry = api.h('button', 'mv-retry', 'Try again R');
        retry.onclick = refresh;
        body.append(api.h('p', 'mv-error', 'Could not check your tiles. Something may be missing.'), retry);
      }
      if (!all.length && !listFailed && !questionsFailed) {
        const hiddenItems = new Set([...allWaiting.filter((x) => later.some((s) => Number(s.pane) === Number(x.pane) && Number(s.since) === Number(x.createdAt) && Date.now() < s.until)), ...lead.filter((x) => later.some((s) => String(s.entryId || '') === String(x.id) && Number(s.pane) === Number(x.pane) && Date.now() < s.until))].map((x) => x.id || `${x.pane}:${x.createdAt}`));
        const hidden = hiddenItems.size;
        const stopped = panes.filter((p) => p.stopped);
        const quiet = hidden ? `Nothing to show for now. ${hidden} set for later.` : stopped.length ? 'No question is waiting.' : 'Nothing needs you right now.';
        body.append(api.h('p', 'mv-empty', stopped.length ? `${quiet} ${stopped.map((p) => `#${p.id}`).join(', ')} may have stopped early: open to check.` : quiet));
        for (const p of stopped) { const b = api.h('button', 'mv-wait-open', `Open #${p.id}`); b.onclick = () => openPane(p.id, 'click'); body.append(b); }
        scheduleLaterRefresh();
        keepKeyboard();
        return;
      }
      chosen.forEach((row, i) => {
        const el = api.h('article', 'mv-row'); el.dataset.pane = row.pane || ''; el.dataset.tile = row.pane || ''; el.dataset.kind = row.kind;
        const line = api.h('div', 'mv-line');
        line.append(api.h('strong', 'mv-title', row.title), api.h('span', 'mv-meta', row.minutes === null ? 'time not known' : `${row.minutes} min`));
        if (row.detail) line.append(api.h('span', 'mv-claim', row.detail));
        if (row.id && !row.pane) line.append(api.h('span', 'mv-unavailable', `Tile #${row.targetPane} is closed or in another window`));
        if (row.id) line.append(api.h('span', 'mv-claim', `${row.urgent ? 'urgent · ' : ''}lead estimate`));
        if (row.frees > 0) line.append(api.h('span', 'mv-frees', `unblocks ${row.frees} agent${row.frees === 1 ? '' : 's'}`));
        if (row.id) line.append(api.h('span', 'mv-added', `from tile #${row.addedBy}`));
        const open = api.h('button', 'mv-open', i === 0 ? 'Open tile ↵' : 'Open tile'); open.dataset.act = 'open'; open.disabled = !row.pane; open.onclick = () => openPane(row.pane, 'click');
        open.onkeydown = (e) => { if (e.key === 'Enter' && row.pane) { e.preventDefault(); e.stopPropagation(); openPane(row.pane, true); } };
        const laterButton = api.h('button', 'mv-later', 'Later'); laterButton.dataset.act = 'later'; laterButton.disabled = !row.pane;
        laterButton.onclick = () => { if (row.pane) api.invoke('later', { pane: row.pane, since: Number(row.questionSince ?? row.createdAt ?? 0), entryId: row.id || '' }).then(refresh).catch((err) => body.append(api.h('p', 'mv-error', err.message))); };
        const key = String(row.id || `q${row.pane}`).replace(/[^\w-]/g, '');
        open.dataset.key = `${key}:open`; laterButton.dataset.key = `${key}:later`;
        el.append(line, open, laterButton); body.append(el);
      });
      const more = all.length - chosen.length;
      if (more > 0) {
        const included = new Set(chosen);
        // Named and openable: waiting tiles, and entries that no choice of this many minutes can hold.
        const omittedWaiting = all.filter((x) => !included.has(x) && (x.kind === 'question' || x.minutes > budget));
        const aside = api.h('div', 'mv-more', `${more} more ${more === 1 ? 'is' : 'are'} waiting`);
        for (const q of omittedWaiting) {
          aside.append(document.createTextNode(' · '), api.h('button', 'mv-wait-open', `${q.title}${q.minutes > budget ? ` · longer than ${budget} min` : ''} · Open tile`));
          aside.lastChild.onclick = () => openPane(q.pane, 'click');
          aside.lastChild.disabled = !q.pane;
        }
        body.append(aside);
      }
      scheduleLaterRefresh();
      keepKeyboard();
      loaded = true;
    }
    api.onPaneState(refresh);
    api.on('changed', (data) => {
      const entry = data && data.entry;
      const pane = entry && api.getPanes().find((p) => Number(p.id) === Number(entry.targetPane));
      if (entry && pane && pane.jid) api.invoke('bindTarget', { id: entry.id, jid: pane.jid }).catch(() => {}).finally(refresh);
      else refresh();
    });
    refresh();

    function scheduleLaterRefresh() {
      clearTimeout(laterTimer);
      const next = later.map((x) => Number(x.until)).filter((x) => x > Date.now()).sort((a, b) => a - b)[0];
      if (!next) return;
      laterTimer = setTimeout(refresh, Math.max(0, next - Date.now()));
      if (laterTimer && typeof laterTimer.unref === 'function') laterTimer.unref();
    }
  });
})();
