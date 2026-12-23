// SPDX-License-Identifier: Apache-2.0
// Module "teach": renderer (contract: teach-contract.md). The command, the typed line it prefills from, and the card that
// shows the exact lines before anything is written.
(function () {
  'use strict';

  // ----- what the person last typed to an agent: memory only, never stored or sent -----
  // Mirrors looksSecret in features/memory/notes.js (and redact in journal.js), plus any long random-looking word.
  const SECRET = [
    /(?:pass(?:word|wd)?|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|credential|cookie|bearer|auth)[A-Za-z0-9_.-]*\s*[:=]\s*\S+/i,
    /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/,
    /:\/\/[^\s/:@]+:[^\s/@]+@/,
    /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{12,}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.)/,
  ];
  const SAID = /\b(?:password|passcode|passwd|pwd|passphrase|pin)\s*(?:is\b|:)\s*("[^"]{3,}"|'[^']{3,}'|\S{3,})/gi;
  const looksSecret = (s) => SECRET.some((re) => re.test(s))
    || [...s.matchAll(SAID)].some((m) => /^["']|\d|[!@#$%^&*_+=]|[a-z][A-Z]/.test(m[1]))
    || s.split(/\s+/).some((w) => w.length >= 32 && !w.includes('/') && /[A-Za-z]/.test(w) && /\d/.test(w));

  // One keyboard's bytes, as xterm hands them over, turned back into the line. state.last is the line last entered.
  function feed(state, data) {
    const word = () => { state.buf = state.buf.replace(/\S*\s*$/, ''); };
    for (const c of data) {
      if (state.mode === 'esc') {
        state.mode = 'text';
        if (c === '[') { state.mode = 'csi'; state.params = ''; }
        else if (c === 'O') state.mode = 'ss3';
        else if (c === ']' || c === 'P' || c === '_' || c === '^') state.mode = 'string';
        else if (c === '\r' || c === '\n') state.buf += ' '; // a new line inside the message, not Enter
        else if (c === '\x7f') word();
      } else if (state.mode === 'csi') {
        if (c >= '@' && c <= '~') {
          state.mode = 'text';
          if (c === '~' && state.params === '200') state.paste = true;
          else if (c === '~' && state.params === '201') state.paste = false;
        } else state.params += c;
      } else if (state.mode === 'ss3') state.mode = 'text';
      else if (state.mode === 'string') { if (c === '\x07') state.mode = 'text'; else if (c === '\x1b') state.mode = 'st'; }
      else if (state.mode === 'st') state.mode = 'text';
      else if (c === '\x1b') state.mode = 'esc';
      else if (state.paste) state.buf += c < ' ' || c === '\x7f' ? ' ' : c;
      else if (c === '\r') {
        if (state.buf.endsWith('\\')) { state.buf = `${state.buf.slice(0, -1)} `; continue; }
        const line = state.buf.replace(/\s+/g, ' ').trim();
        state.buf = '';
        if (/^[/!]/.test(line)) continue; // a command to the agent or a shell, not a correction
        if (line.length >= 4) state.last = looksSecret(line) ? '' : line.slice(0, 1000); // short: a menu answer
      } else if (c === '\n') state.buf += ' ';
      else if (c === '\x7f' || c === '\b') state.buf = Array.from(state.buf).slice(0, -1).join('');
      else if (c === '\x15' || c === '\x03') state.buf = '';
      else if (c === '\x17') word();
      else if (c >= ' ') state.buf += c;
      if (state.buf.length > 4000) state.buf = state.buf.slice(-4000);
    }
    if (data === '\x1b') state.mode = 'text'; // the Esc key by itself
  }

  window.features.register('teach', (api) => {
    const h = api.h;
    const typed = new Map(); // pane id -> { run, buf, last, mode, paste, params }
    const paneOf = (id) => api.getPanes().find((p) => p.id === id);

    api.onTyped((id, data) => {
      const p = paneOf(id);
      if (!p || !p.agent) { typed.delete(id); return; } // never a shell: a password is typed there
      let s = typed.get(id);
      if (!s || s.run !== p.run) typed.set(id, s = { run: p.run, buf: '', last: '', mode: 'text', paste: false, params: '' });
      feed(s, data);
    });
    api.onPaneState((p) => { if (p.state === 'closed') typed.delete(p.id); });
    function lastTyped(p) {
      const s = p && typed.get(p.id);
      return s && p.agent && s.run === p.run ? s.last : '';
    }

    // ----- which folder -----
    const usable = (dir) => !!dir && dir !== HOME && dir !== '/';
    function folder() {
      const p = paneOf(api.focusedPane());
      if (!p) return '';
      const dir = usable(p.projectRoot) ? p.projectRoot : p.cwd;
      return usable(dir) ? dir : '';
    }

    // ----- the card -----
    // Closing the card goes back to where it was opened from (card.back).
    const overlay = api.registerOverlay({ id: 'teach-edit', label: 'Lesson', onClose: () => {
      const back = card && card.back;
      if (back) { card.back = null; setTimeout(back, 0); }
    } });
    // Tab stays in the card.
    function trap(e) {
      if (e.key !== 'Tab') return;
      const all = [...overlay.body.querySelectorAll('textarea, button, .teach-preview:not(:empty)')].filter((x) => !x.disabled && x.getClientRects().length);
      if (!all.length) return;
      e.preventDefault();
      const at = all.indexOf(document.activeElement);
      all[at < 0 ? 0 : (at + (e.shiftKey ? all.length - 1 : 1)) % all.length].focus();
    }
    overlay.el.addEventListener('keydown', trap);
    const COME = 'This RUNCOM.md came with the folder: agents are not told to read it until you accept it in Notes (⌥⌘M).';
    let card = null; // what the open card is about; a new card replaces it, and late answers to an old one are dropped
    let timer = 0;
    const WORDS = {
      add: { title: 'Make this a lesson', go: 'Add lesson', done: 'Lesson added.' },
      edit: { title: 'Edit lesson', go: 'Save lesson', done: 'Lesson changed.' },
      remove: { title: 'Remove lesson', go: 'Remove lesson', done: 'Lesson removed.' },
    };
    const ACTIONS = { create: 'new file', add: 'added at the end', update: 'the lessons part changes', same: 'no change', skip: 'left alone' };
    const UNTOLD = 'RUNCOM.md was created, but agents are not yet told to read it. Open the shared notes and choose to use them.';

    async function call(method, args) {
      const r = await window.teach.invoke(method, args);
      if (!r || !r.ok) throw Object.assign(new Error((r && (r.error || (r.messages || []).join(' '))) || 'That did not work.'), { result: r });
      return r;
    }
    const refreshList = () => { if (window.teachList && window.teachList.refresh) window.teachList.refresh(); };
    function button(text, cls, fn) {
      const b = h('button', cls, text);
      b.type = 'button';
      b.addEventListener('click', fn);
      return b;
    }
    const row = (...buttons) => { const d = h('div', 'teach-buttons'); d.append(...buttons); return d; };
    // Words with the keys in boxes: keyed('Press ', ['Esc'], ' to close.')
    function keyed(cls, ...parts) {
      const p = h('p', cls);
      p.append(...parts.map((x) => (Array.isArray(x) ? h('kbd', '', x[0]) : x)));
      return p;
    }
    function place(el, focus) {
      overlay.body.replaceChildren(el);
      overlay.open();
      el.querySelector(focus).focus();
    }

    function show(kind, root, { text = '', id = '', said = '', back = null, orig = text } = {}) {
      clearTimeout(timer);
      const c = card = { kind, root, id, said, back, orig, seq: 0, ready: null, busy: false, files: [] };
      const words = WORDS[kind];
      const el = h('div', 'teach-card');
      el.append(h('h3', 'teach-title', words.title));
      if (!root) {
        el.append(h('p', 'teach-problem', 'Lessons are kept in a project folder, not your home folder. In a tile, go into the project folder, then try again.'),
          row(button('Close', 'teach-close', () => overlay.close())));
        place(el, '.teach-close');
        return;
      }
      el.append(h('p', 'teach-folder', root));
      c.input = h('textarea', 'teach-input');
      c.input.value = text;
      c.input.rows = 3;
      c.input.placeholder = 'One sentence: what should agents do, or not do, next time?';
      c.input.readOnly = kind === 'remove';
      c.input.setAttribute('aria-label', 'The lesson');
      c.input.addEventListener('input', () => later(c));
      c.input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing) return;
        e.preventDefault(); // a lesson is one line (⌘Return is the window's, so it does not press the button)
      });
      c.lines = h('div', 'teach-preview');
      c.lines.tabIndex = 0; // the keyboard can scroll to every line that will be written
      c.lines.setAttribute('aria-label', 'What will be written');
      c.problem = h('p', 'teach-problem');
      c.problem.setAttribute('role', 'status');
      c.go = button(words.go, 'teach-go', () => apply(c));
      c.go.disabled = true;
      // The list, and from it back to this card with the words as they are.
      const link = button('', 'teach-link', () => {
        const draft = c.input.value;
        const before = c.back;
        c.back = null;
        overlay.close();
        window.teachList.open(root, () => show(kind, root, { text: draft, id, said, back: before, orig: c.orig }));
      });
      link.hidden = true;
      el.append(c.input, c.lines, c.problem, keyed('teach-small', `Nothing is written until you press ${words.go}. `, ['Esc'], ' closes.'),
        row(c.go, button('Cancel', 'teach-close', () => overlay.close())), link);
      place(el, kind === 'remove' ? '.teach-close' : '.teach-input');
      if (window.teachList) {
        call('list', { root }).then((r) => { link.textContent = `Lessons in this project (${r.lessons.length})`; link.hidden = false; })
          .catch((e) => console.error('teach:', e.message));
      }
      preview(c);
    }

    const changeOf = (c) => {
      const text = c.input.value.replace(/\s+/g, ' ').trim();
      if (c.kind === 'remove') return { kind: 'remove', id: c.id };
      if (c.kind === 'edit') return { kind: 'edit', id: c.id, text };
      return c.said ? { kind: 'add', text, said: c.said } : { kind: 'add', text };
    };
    // The words changed: what was previewed may no longer be pressed.
    function later(c) {
      c.seq++;
      c.ready = null;
      c.go.disabled = true;
      c.problem.textContent = '';
      clearTimeout(timer);
      timer = setTimeout(() => preview(c), 250);
    }
    async function preview(c, why = '') {
      const seq = ++c.seq;
      const current = () => card === c && c.seq === seq;
      c.ready = null;
      c.go.disabled = true;
      const change = changeOf(c);
      // nothing typed yet, or an edit that changes nothing: there is nothing to show or complain about
      if (c.kind !== 'remove' && (!change.text || (c.kind === 'edit' && change.text === c.orig))) { c.lines.replaceChildren(); c.problem.textContent = why; return; }
      try {
        const r = await call('preview', { root: c.root, change });
        if (!current()) return;
        const notesFile = r.files.find((f) => f.name === 'RUNCOM.md');
        if (notesFile && (notesFile.action === 'add' || notesFile.action === 'update') && await window.teach.untold(c.root)) notesFile.warn = COME;
        if (!current()) return;
        c.files = r.files;
        drawLines(c, r.files);
        const writes = r.files.some((f) => f.action !== 'same' && f.action !== 'skip');
        c.problem.textContent = why || (writes ? '' : 'There is nothing to change in these files.');
        if (writes) c.ready = { change, token: r.token };
        c.go.disabled = !writes;
      } catch (e) {
        if (!current()) return;
        c.lines.replaceChildren();
        c.problem.textContent = e.message;
      }
    }
    function drawLines(c, files) {
      c.lines.replaceChildren(...files.map((f) => {
        const box = h('div', 'teach-file');
        box.append(h('b', '', `${f.name} (${ACTIONS[f.action] || f.action})`));
        for (const t of [f.note, f.warn]) if (t) box.append(h('p', 'teach-note', t));
        for (const [list, cls, head] of [[f.removed, 'teach-removed', 'Takes out:'], [f.added, 'teach-added', 'Writes:']]) {
          if (list && list.length) box.append(h('span', 'teach-small', head), h('pre', cls, list.join('\n')));
        }
        return box;
      }));
    }

    async function apply(c) {
      if (card !== c || !c.ready || c.busy) return;
      const { change, token } = c.ready;
      c.busy = true;
      c.go.disabled = true;
      c.input.readOnly = true;
      let r;
      try {
        r = await call('apply', { root: c.root, change, token });
      } catch (e) {
        c.busy = false;
        c.input.readOnly = c.kind === 'remove';
        if (card !== c) return;
        if (e.result && e.result.changed) await preview(c, `The files changed since you looked. Check the lines again, then press ${WORDS[c.kind].go}.`);
        else { c.problem.textContent = e.message; c.go.disabled = !c.ready; } // nothing was written: it can be pressed again
        return;
      }
      // A RUNCOM.md this very press created holds only what was shown: agents may be told to read it.
      let untold = '';
      if (r.createdNotesHash) {
        try {
          const t = await window.teach.trust(c.root, r.createdNotesHash);
          if (!t.ok || (t.value && t.value.conflict)) untold = UNTOLD;
        } catch { untold = UNTOLD; }
      }
      refreshList();
      if (card === c && overlay.isOpen) done(c, untold);
    }
    function done(c, untold) {
      const el = h('div', 'teach-card');
      const title = h('h3', 'teach-title', WORDS[c.kind].done);
      const said = h('p', 'teach-result', 'Agents already running have not read it.');
      said.setAttribute('role', 'status');
      // which files hold it now, and which were left alone and why
      const report = h('div', 'teach-report');
      const wrote = c.files.filter((f) => ['create', 'add', 'update'].includes(f.action)).map((f) => f.name);
      if (wrote.length) report.append(h('p', '', `Written to ${wrote.join(', ')}.`));
      for (const f of c.files) {
        if (f.action === 'skip') report.append(h('p', 'teach-note', `Not written to ${f.name}. ${f.note}`));
        if (f.warn) report.append(h('p', 'teach-note', f.warn));
      }
      const undo = button('Undo', 'teach-undo', async () => {
        undo.disabled = true;
        try {
          const r = await window.teach.undo(c.root);
          if (!r.ok) throw new Error((r.messages || []).join(' ') || r.error || 'That did not work.');
          refreshList();
          if (card !== c) return;
          title.textContent = 'Undone.';
          report.remove();
          said.textContent = (r.messages || []).join('\n');
          undo.remove();
          el.querySelector('.teach-problem')?.remove();
          el.querySelector('.teach-close').focus();
        } catch (e) { undo.disabled = false; said.textContent = e.message; }
      });
      el.append(title, h('p', 'teach-folder', c.root), report, said);
      if (untold) el.append(h('p', 'teach-problem', untold));
      el.append(row(undo, button('Close', 'teach-close', () => overlay.close())));
      place(el, '.teach-close');
    }

    function make() {
      // read everything before the card takes the keyboard
      const id = api.focusedPane();
      const root = folder();
      const picked = String(api.selection(id) || '').replace(/\s+/g, ' ').trim();
      const text = picked || lastTyped(paneOf(id));
      show('add', root, { text, said: looksSecret(text) ? '' : text.slice(0, 200) });
    }

    window.teach = {
      open: (root, text = '') => show('add', root, { text }),
      edit: (root, lesson, back) => show('edit', root, { text: lesson.text, id: lesson.id, back }),
      remove: (root, lesson, back) => show('remove', root, { text: lesson.text, id: lesson.id, back }),
      // Undo the last change; a RUNCOM.md it takes away is no longer trusted.
      async undo(root) {
        const r = await window.teach.invoke('undo', { root });
        if (r.removedNotes) await window.teach.untrust(root);
        return r;
      },
      untrust: (root) => window.featureHost.invoke('memory', 'untrust', { root }),
      async untold(root) {
        try { const r = await window.featureHost.invoke('memory', 'list', { root, git: false }); return !!(r.ok && r.value.exists && !r.value.trusted); } catch { return false; }
      },
      folder,
      // the two ways out of this window (the tests stand in for both)
      invoke: (method, args) => api.invoke(method, args),
      trust: (root, hash) => window.featureHost.invoke('memory', 'trust', { root, hash }),
    };
    api.registerCommand({ id: 'make', label: 'Make this a lesson', section: 'Agents', run: make });
  });
})();
