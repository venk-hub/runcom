// SPDX-License-Identifier: Apache-2.0
// Module "teach": the list of lessons in a project (contract: teach-contract.md). Changes to a lesson's words go through
// window.teach (renderer.js), which shows what will be written first. Lessons and quotes come from files: textContent only.
(function () {
  'use strict';
  window.features.register('teach', (api) => {
    const h = api.h;
    let then = null; // what to go back to when the list is closed (a card with words in it)
    const surface = api.registerOverlay({ id: 'teach-list', label: 'Lessons in this project', onClose: () => {
      const back = then;
      then = null;
      if (back) setTimeout(back, 0);
    } });
    // Tab stays in the list.
    surface.el.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const all = [...surface.body.querySelectorAll('button')].filter((x) => !x.disabled);
      if (!all.length) return;
      e.preventDefault();
      const at = all.indexOf(document.activeElement);
      all[at < 0 ? 0 : (at + (e.shiftKey ? all.length - 1 : 1)) % all.length].focus();
    });
    let root = '';
    let data = null; // the last answer of `list` for this root
    let failed = ''; // why the list could not be read
    let notice = []; // what the last action said
    let asked = 0; // only the newest `list` request may draw
    let busy = false; // one change at a time: a double click must not count twice

    function button(key, text, fn) {
      const b = h('button', 'teachl-btn', text);
      b.type = 'button';
      b.dataset.key = key;
      b.addEventListener('click', fn);
      return b;
    }
    const day = (v) => {
      const d = new Date(/^\d{4}-\d\d-\d\d$/.test(v) ? `${v}T00:00:00` : v || NaN);
      return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    };
    const came = (n) => (n === 0 ? 'Has not come back' : n === 1 ? 'Came back once' : `Came back ${n} times`);

    async function load() {
      const mine = ++asked;
      const at = root;
      let r;
      try { r = await api.invoke('list', { root: at }); } catch (e) { r = { ok: false, error: e.message }; }
      if (mine !== asked || !surface.isOpen) return;
      data = r.ok ? r : { lessons: [], problems: r.problems || [] };
      failed = r.ok ? '' : r.error || 'The lessons could not be read.';
      draw();
    }

    // "It came back", "Take back" and "Undo last change": do it, say what happened, read the files again.
    async function act(method, args, said) {
      if (busy) return;
      busy = true;
      const at = root;
      let r;
      try { r = method === 'undo' && window.teach && window.teach.undo ? await window.teach.undo(at) : await api.invoke(method, args); } catch (e) { r = { ok: false, error: e.message }; }
      if (at === root) {
        const messages = r.messages || [];
        notice = r.ok ? [...(said ? [said] : []), ...messages] : [r.error || 'That did not work.', ...messages];
        await load();
      }
      busy = false;
    }

    // The preview card may be open underneath (the list is reached from it), so the list goes away first.
    function change(what, lesson) {
      const fn = window.teach && window.teach[what];
      if (!fn) { notice = ['Editing is not available right now.']; draw(); return; }
      const at = root;
      const keep = then;
      then = null;
      surface.close();
      fn(at, lesson, () => window.teachList.open(at, keep));
    }

    function row(lesson) {
      const el = h('li', 'teachl-lesson');
      const files = (lesson.files || []).join(', ');
      const when = day(lesson.added);
      el.append(h('p', 'teachl-text', lesson.text),
        h('p', 'teachl-meta', [files && `In ${files}`, when ? `Added ${when}` : 'Date added not known'].filter(Boolean).join(' · ')));
      if (lesson.said) el.append(h('p', 'teachl-said', `From: “${lesson.said}”`));
      const n = (lesson.comeback || []).length;
      const last = n ? day(lesson.comeback[n - 1]) : '';
      const count = h('p', n ? 'teachl-count teachl-again' : 'teachl-count', came(n) + (last ? ` (last on ${last})` : ''));
      const buttons = h('div', 'teachl-buttons');
      const key = (k) => `${k}:${lesson.id}`;
      buttons.append(button(key('back'), 'It came back', () => act('mark', { root, id: lesson.id, back: true })));
      if (n) buttons.append(button(key('take'), 'Take back', () => act('mark', { root, id: lesson.id, back: false })));
      buttons.append(button(key('edit'), 'Edit', () => change('edit', lesson)), button(key('remove'), 'Remove', () => change('remove', lesson)));
      el.append(count, buttons);
      return el;
    }

    function how() {
      const p = h('p', 'teachl-how', 'To make one: press ');
      p.append(h('kbd', '', '⌘⇧P'), ' and choose “Make this a lesson”. Text you have selected in a tile is filled in for you.');
      return p;
    }

    function draw() {
      const body = surface.body;
      // Keep the keyboard where it was, and take it only if it was here (the preview card may have it).
      const had = body.contains(document.activeElement);
      const key = had && document.activeElement.dataset.key;
      const top = body.scrollTop;
      const head = h('div', 'teachl-head');
      const close = button('close', 'Close ', () => surface.close());
      close.append(h('kbd', '', 'Esc'));
      head.append(h('h3', 'teachl-title', 'Lessons in this project'), close);
      const parts = [head, h('p', 'teachl-folder', root)];
      for (const t of notice) { const p = h('p', 'teachl-notice', t); p.setAttribute('role', 'status'); parts.push(p); }
      if (!data) parts.push(h('p', 'teachl-wait', 'Reading the files…'));
      else {
        if (failed) parts.push(h('p', 'teachl-problem', failed), button('retry', 'Try again', () => load()));
        for (const t of data.problems || []) parts.push(h('p', 'teachl-problem', t));
        const lessons = data.lessons || [];
        if (lessons.length) {
          const list = h('ul', 'teachl-list');
          list.append(...lessons.map(row));
          parts.push(list);
        } else if (!failed) {
          parts.push(h('p', 'teachl-empty', (data.problems || []).length ? 'No lessons could be read.' : 'No lessons yet.'),
            how());
        }
        if (data.canUndo) parts.push(button('undo', 'Undo last change', () => act('undo', { root }, 'The last change was undone.')));
      }
      body.replaceChildren(...parts);
      body.scrollTop = top;
      if (had) ((key && body.querySelector(`[data-key="${CSS.escape(key)}"]`)) || body).focus();
    }

    window.teachList = {
      open(folder, back) {
        if (back !== undefined) then = back;
        const next = folder || (window.teach && window.teach.folder && window.teach.folder()) || '';
        data = null; // old rows must not be pressed: a lesson may have changed since
        root = next;
        failed = '';
        notice = [];
        surface.open();
        draw();
        return load();
      },
      refresh() { return surface.isOpen ? load() : Promise.resolve(); },
    };
  });
})();
