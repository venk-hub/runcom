// SPDX-License-Identifier: Apache-2.0
// Park finished agents: window part (tile cover, menu, commands). See w1/park-contract.md.
// Records come from main.js (list() and the "changed" event) and are matched to tiles by jid, never by pane number: the
// number can change across a restart. Nothing is added to the window unless a tile is parked.
(function () {
  'use strict';
  window.features.register('park', (api) => {
    const h = api.h;
    const OPTIONS = 'Waking continues the same conversation. Start options such as the permission mode are not restored.';
    let records = new Map(); // jid -> record
    const covers = new Map(); // jid -> { pane, cover, card, parts, shown }
    const waking = new Set(); // jids with a wake call of ours in flight
    const failed = new Map(); // jid -> why our last wake was refused
    let heard = 0; // "changed" events so far: a list() reply older than one of them is dropped
    let ticking = null;
    let parkingAll = false;

    function note(text) {
      for (const old of document.querySelectorAll('.ft-note')) old.remove();
      const el = h('div', 'ft-note pk-note', text);
      el.setAttribute('role', 'status');
      document.body.append(el);
      setTimeout(() => el.remove(), Math.min(15000, 4000 + text.length * 50));
    }
    const reasonOf = (r) => (r && (r.reason || r.code)) || 'no reason was given';
    const mem = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);
    function when(at) {
      const d = new Date(at);
      if (!at || Number.isNaN(d.getTime())) return 'Parked';
      const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return d.toDateString() === new Date().toDateString() ? `Parked at ${time}` : `Parked ${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} at ${time}`;
    }

    const paneByJid = (jid) => api.getPanes().find((p) => p.jid === jid);
    const paneById = (id) => api.getPanes().find((p) => p.id === id);
    const recordFor = (id) => { const p = paneById(id); return (p && records.get(p.jid)) || null; };

    // ----- the card -----
    function makeCard(jid) {
      const card = h('div', 'pk-card fr-card');
      const parts = {
        title: h('h2', 'pk-title'), meta: h('div', 'pk-meta'), report: h('div', 'pk-report fr-det'),
        status: h('div', 'pk-status'), button: h('button', 'pk-wake', 'Wake'), options: h('div', 'pk-options', OPTIONS),
      };
      parts.status.setAttribute('role', 'status');
      parts.button.type = 'button';
      card.append(parts.title, parts.meta, parts.report, parts.status, parts.button, parts.options);
      // one listener for the card and the button on it, so one click is one wake
      card.addEventListener('click', (e) => {
        // the button always wakes; elsewhere, a click that ends a text selection in this card does not
        const sel = e && e.target !== parts.button && window.getSelection && window.getSelection();
        if (!sel || !String(sel) || !card.contains(sel.anchorNode)) wake(jid);
      });
      return { card, parts };
    }

    function draw(jid) {
      const c = covers.get(jid);
      const r = records.get(jid);
      if (!c || !r) return;
      const busy = waking.has(jid) || r.state === 'waking';
      const why = busy ? '' : failed.get(jid) || r.error || '';
      const name = r.name || `#${c.pane}`;
      const report = (r.report && r.report.text) || '';
      const meta = [when(r.parkedAt), r.freedMB > 0 ? `${mem(r.freedMB)} of memory freed` : ''].filter(Boolean).join(' · ');
      const status = busy ? 'Waking: starting Claude again…' : why ? `Could not wake it: ${why.replace(/\.$/, '')}. Press Return to try again.` : 'Return to wake';
      const shown = JSON.stringify([name, meta, report, status, busy]);
      if (shown === c.shown) return;
      c.shown = shown;
      const { title, meta: m, report: rep, status: st, button } = c.parts;
      title.textContent = name;
      m.textContent = meta;
      rep.textContent = report;
      rep.hidden = !report;
      // the key is boxed, as everywhere in the app
      st.textContent = '';
      if (busy) st.textContent = status;
      else st.append(h('span', '', why ? `${status.slice(0, status.indexOf(' Press Return'))} Press ` : ''), h('kbd', '', 'Return'), h('span', '', why ? ' to try again.' : ' to wake'));
      st.title = why ? status : ''; // a small tile cuts a long reason short
      button.textContent = busy ? 'Waking…' : 'Wake';
      // a disabled button drops the keyboard: the cover keeps it, so Return still works and the terminal gets it back
      if (busy && document.activeElement === button) c.cover.el.focus();
      button.disabled = busy;
      c.card.classList.toggle('pk-waking', busy);
      c.card.classList.toggle('pk-failed', !!why);
    }

    function uncover(jid) {
      const c = covers.get(jid);
      if (!c) return;
      covers.delete(jid);
      c.cover.remove();
    }

    // Make the covers agree with the records and the tiles this window has now.
    function sync() {
      if (!api.tileCover) return;
      const byJid = new Map(api.getPanes().map((p) => [p.jid, p]));
      for (const [jid, c] of covers) {
        const p = byJid.get(jid);
        if (!records.has(jid) || !p || p.id !== c.pane) uncover(jid);
      }
      for (const jid of records.keys()) {
        const p = byJid.get(jid);
        if (!p) continue; // another window's, or a tile not restored yet: the next tick looks again
        if (!covers.has(jid)) {
          const cover = api.tileCover(p.id, { onReturn: () => wake(jid) });
          if (!cover) continue;
          const { card, parts } = makeCard(jid);
          cover.el.classList.add('pk-cover');
          const scrim = h('div', 'pk-scrim');
          scrim.append(card);
          cover.el.append(scrim);
          covers.set(jid, { pane: p.id, cover, card, parts, shown: '' });
        }
        draw(jid);
      }
    }

    // While anything is parked, look again each second: tiles arrive late after a start or a window reload, and a tile
    // that has not reported anything gives no event.
    // Often at first, so a restored parked tile does not sit there looking like a live shell.
    function tick() {
      if (!records.size) { clearInterval(ticking); ticking = null; return; }
      if (ticking) return;
      let quick = 75; // 15 s
      ticking = setInterval(() => {
        sync();
        if (--quick === 0) { clearInterval(ticking); ticking = setInterval(sync, 1000); }
      }, 200);
    }

    function take(data) {
      const list = (data && data.records) || [];
      const before = records;
      records = new Map(list.filter((r) => r && r.jid).map((r) => [r.jid, r]));
      // a refusal of ours is stale once the record has gone or moved on
      for (const jid of failed.keys()) {
        const r = records.get(jid);
        if (!r || r.state === 'waking' || (before.get(jid) || {}).parkedAt !== r.parkedAt) failed.delete(jid);
      }
      sync();
      tick();
    }

    async function load(tries = 5) {
      const seen = heard;
      try {
        const data = await api.invoke('list', {});
        if (seen === heard) take(data);
      } catch (err) {
        if (tries > 1) setTimeout(() => load(tries - 1), 1000);
        else console.error('park: list:', err.message);
      }
    }

    // ----- park and wake -----
    async function wake(jid) {
      const r = records.get(jid);
      const p = paneByJid(jid);
      if (!r || !p || r.state === 'waking' || waking.has(jid)) return;
      waking.add(jid);
      failed.delete(jid);
      draw(jid);
      try {
        const res = await api.invoke('wake', { panes: [p.id] });
        const one = res && res.results && res.results[0];
        if (!one || !one.ok) {
          failed.set(jid, reasonOf(one));
          if (!covers.has(jid)) note(`#${p.id} was not woken: ${reasonOf(one)}`);
        }
        // main.js says when it is awake: the record goes. Ask once as well, in case that event was missed.
        await load(1);
      } catch (err) {
        failed.set(jid, err.message);
        note(`#${p.id} was not woken: ${err.message}`);
      } finally {
        waking.delete(jid);
        draw(jid);
      }
    }

    async function park(id) {
      if (!id) return note('No tile is selected.');
      try {
        const res = await api.invoke('park', { panes: [id] });
        const one = res && res.results && res.results[0];
        if (!one || !one.ok) note(`#${id} was not parked: ${reasonOf(one)}`);
        await load(1);
      } catch (err) { note(`#${id} was not parked: ${err.message}`); }
    }

    async function parkFinished() {
      if (parkingAll) return;
      parkingAll = true;
      try {
        const found = (await api.invoke('finished', {})) || {};
        const ids = found.panes || [];
        const skipped = found.skipped || [];
        const res = ids.length ? (await api.invoke('park', { panes: ids })).results || [] : [];
        const done = res.filter((r) => r.ok);
        const left = [...res.filter((r) => !r.ok), ...skipped];
        const freed = done.reduce((n, r) => n + (r.freedMB || 0), 0);
        let text = done.length
          ? `Parked ${done.length} ${done.length === 1 ? 'tile' : 'tiles'}${freed > 0 ? `, ${mem(freed)} of memory freed` : ''}.`
          : ids.length ? 'No tile was parked.' : 'Nothing to park: no tile has a finished agent that can be parked.';
        if (left.length) text += ` Left alone: ${left.slice(0, 3).map((r) => `#${r.pane} ${reasonOf(r)}`).join('; ')}${left.length > 3 ? `; and ${left.length - 3} more` : ''}.`;
        note(text);
        await load(1);
      } catch (err) {
        note(`Park all finished did not work: ${err.message}`);
      } finally { parkingAll = false; }
    }

    function wakeHere() {
      const r = recordFor(api.focusedPane());
      if (!r) return note('This tile is not parked.');
      return wake(r.jid);
    }

    // ----- entry points -----
    api.registerCommand({ id: 'park', label: 'Park this tile', run: () => park(api.focusedPane()) });
    api.registerCommand({ id: 'wake', label: 'Wake this tile', run: wakeHere });
    api.registerCommand({ id: 'finished', label: 'Park all finished', run: parkFinished });
    if (api.tileMenu) {
      api.tileMenu((id) => {
        const r = recordFor(id);
        if (r) return [{ id: 'park.wake', label: 'Wake', run: () => wake(r.jid) }];
        const p = paneById(id);
        return p && p.agent === 'claude' ? [{ id: 'park.park', label: 'Park', run: () => park(id) }] : [];
      });
    }
    api.on('changed', (data) => { heard++; take(data); });
    api.onPaneState(() => { if (records.size) sync(); });
    load();
  });
})();
