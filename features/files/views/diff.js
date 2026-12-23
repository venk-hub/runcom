// SPDX-License-Identifier: Apache-2.0
// The "diff" view: the file against the last commit (files-contract.md). Git is the shell's business (file.git,
// api.readHead); this only draws. Inline, or side by side when the panel is wide. Read-only.
'use strict';
(function () {
  const WIDE = 620; // px: narrower than this, side by side is not offered
  const MAX_CHANGED = 4000; // added + removed lines beyond this are cut (inline, every removed line is real DOM)
  const SHOWN = 2000; // lines kept of each side when cut
  const SHOWN_CHARS = 400000;
  const BUDGET = 400; // ms spent counting before a difference is called too large

  const lf = (s) => s.replace(/\r\n/g, '\n');
  const linesOf = (s) => (s === '' ? [] : s.replace(/\n$/, '').split('\n'));

  // How many lines were added or removed (Myers, distance only). Infinity when over `max` or out of time.
  function distance(a, b, max) {
    const n = a.length, m = b.length, until = Date.now() + BUDGET;
    if (Math.abs(n - m) > max) return Infinity;
    const v = new Int32Array(2 * max + 3), mid = max + 1;
    for (let d = 0; d <= max; d++) {
      if (!(d & 63) && Date.now() > until) return Infinity;
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && v[mid + k - 1] < v[mid + k + 1]) ? v[mid + k + 1] : v[mid + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) { x++; y++; }
        v[mid + k] = x;
        if (x >= n && y >= m) return d;
      }
    }
    return Infinity;
  }
  const clip = (lines) => {
    const out = [];
    let chars = 0;
    for (const l of lines) {
      if (out.length >= SHOWN || chars >= SHOWN_CHARS) break;
      out.push(l.slice(0, SHOWN_CHARS - chars));
      chars += l.length + 1;
    }
    return out;
  };
  // { original, modified, from }: from is 0 when both are whole, else the first changed line of a cut difference.
  function cut(before, after) {
    const whole = { original: before, modified: after, from: 0 };
    const a = before.split('\n'), b = after.split('\n');
    let p = 0;
    while (p < a.length && p < b.length && a[p] === b[p]) p++;
    let s = 0;
    while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
    const x = a.slice(p, a.length - s), y = b.slice(p, b.length - s);
    if (distance(x, y, MAX_CHANGED) !== Infinity) return whole;
    const head = a.slice(0, p);
    return { original: head.concat(clip(x)).join('\n'), modified: head.concat(clip(y)).join('\n'), from: p + 1 };
  }

  let seq = 0; // a later render, update or dispose wins
  let box = null, api = null;
  let monaco = null, editor = null, models = [], watcher = null;
  let kind = ''; // 'diff' | 'one' (all added or all removed) | ''
  let marks = null, markedAs = ''; // 'one': its decorations, 'add' or 'del'
  let sideBySide = true; // the person's choice, kept from file to file
  let parts = null; // { about, host, cutLine, side, prev, next }
  // Monaco 0.52 never forgets a diff editor, even a disposed one: so there is one, made once and moved into each view.
  let shared = null; // { el, editor }

  function drop() {
    // let go of the models before they are disposed
    if (kind === 'diff') { editor.setModel(null); shared.el.remove(); } else if (editor) editor.dispose();
    for (const m of models) m.dispose();
    editor = null; models = []; kind = ''; marks = null;
  }
  function message(text) {
    drop();
    parts.about.hidden = parts.cutLine.hidden = true;
    parts.side.hidden = parts.prev.hidden = parts.next.hidden = true;
    parts.host.replaceChildren(api.h('p', 'files-state', text));
  }
  const readOnly = { theme: 'runcom', readOnly: true, domReadOnly: true, automaticLayout: true, scrollBeyondLastLine: false,
    minimap: { enabled: false }, contextmenu: false, occurrencesHighlight: 'off', selectionHighlight: false, links: false, fontSize: 12, stickyScroll: { enabled: false } };
  const layout = () => {
    if (!parts) return;
    const wide = box.clientWidth >= WIDE;
    parts.side.hidden = !(wide && kind === 'diff');
    parts.side.setAttribute('aria-pressed', String(sideBySide));
    if (kind === 'diff') editor.updateOptions({ renderSideBySide: sideBySide });
  };
  const code = () => (!editor ? null : kind === 'diff' ? editor.getModifiedEditor() : editor);
  const editors = () => (!editor ? [] : kind === 'diff' ? [editor.getModifiedEditor(), editor.getOriginalEditor()] : [editor]);

  // Every line added (a new file) or removed (deleted or emptied): one plain editor, so no made-up empty line.
  function one(text, language, added) {
    const lines = linesOf(text), value = lines.join('\n'), what = added ? 'add' : 'del';
    const marked = () => [{ range: new monaco.Range(1, 1, lines.length, 1),
      options: { isWholeLine: true, className: `files-diff-${what}`, linesDecorationsClassName: `files-diff-sign files-diff-sign-${what}` } }];
    if (kind === 'one' && markedAs === what) { // changed on disk: same editor, so the scroll position and the keyboard stay
      const state = editor.saveViewState();
      if (models[0].getValue() !== value) models[0].setValue(value);
      marks.set(marked());
      editor.restoreViewState(state);
      return;
    }
    drop();
    models = [monaco.editor.createModel(value, language)];
    parts.host.replaceChildren();
    editor = monaco.editor.create(parts.host, { ...readOnly, model: models[0], renderLineHighlight: 'none', lineDecorationsWidth: 18, overviewRulerLanes: 0 });
    kind = 'one'; markedAs = what;
    marks = editor.createDecorationsCollection(marked());
  }
  function two(original, modified, language) {
    if (kind === 'diff') { // changed on disk: same editor, so the scroll position and opened parts stay
      if (models[0].getValue() === original && models[1].getValue() === modified) return;
      // Where the person was, in pixels. Monaco's own view state brings back stale folds, so it is not used here: the
      // position is set again once the new difference has arrived and folded the unchanged parts.
      const mine = editor, side = editor.getModifiedEditor();
      const top = side.getScrollTop(), left = side.getScrollLeft();
      const back = () => { if (editor === mine) side.setScrollPosition({ scrollTop: top, scrollLeft: left }); };
      const again = editor.onDidUpdateDiff(() => { again.dispose(); back(); requestAnimationFrame(back); });
      if (models[0].getValue() !== original) models[0].setValue(original);
      if (models[1].getValue() !== modified) models[1].setValue(modified);
      back();
      return;
    }
    drop();
    models = [monaco.editor.createModel(original, language), monaco.editor.createModel(modified, language)];
    if (!shared) {
      const el = api.h('div', 'files-diff-two');
      parts.host.replaceChildren(el);
      shared = { el, editor: monaco.editor.createDiffEditor(el, { ...readOnly, originalEditable: false, renderSideBySide: sideBySide,
        useInlineViewWhenSpaceIsLimited: true, renderSideBySideInlineBreakpoint: WIDE, ignoreTrimWhitespace: false,
        renderIndicators: true, renderMarginRevertIcon: false, renderGutterMenu: false, renderOverviewRuler: false,
        maxComputationTime: 3000, hideUnchangedRegions: { enabled: true, contextLineCount: 3 } }) };
    } else parts.host.replaceChildren(shared.el);
    editor = shared.editor;
    editor.setModel({ original: models[0], modified: models[1] });
    editor.layout();
    kind = 'diff';
    const mine = editor;
    const first = editor.onDidUpdateDiff(() => { first.dispose(); if (editor === mine) editor.revealFirstDiff(); });
  }

  async function show(file) {
    const mine = ++seq;
    let head, m;
    try {
      [head, m] = await Promise.all([file.deleted && file.head !== undefined ? file.head : api.readHead(), api.monaco()]);
    } catch (e) {
      if (mine === seq) message(`The changes cannot be shown: ${e.message}`);
      return;
    }
    if (mine !== seq) return;
    monaco = m;
    if (head === null) return message('The committed version cannot be shown (it is binary or over 2 MB).');
    const before = lf(head), after = file.deleted ? '' : lf(file.text);
    const isNew = file.git.isNew;
    if (before === after) return message(isNew ? 'A new file. It is empty.' : 'No differences in the text from the last commit.');
    parts.cutLine.hidden = true;
    const all = isNew || after === '';
    parts.about.hidden = !all;
    if (all) {
      parts.about.textContent = isNew ? 'New file: every line is added' : file.deleted ? 'Deleted: every line is removed' : 'Emptied: every line is removed';
      one(isNew ? after : before, file.language, isNew);
    } else {
      if (kind === 'one') drop();
      const c = cut(before, after);
      two(c.original, c.modified, file.language);
      parts.cutLine.hidden = !c.from;
      parts.cutLine.textContent = c.from ? `— Cut here: this difference is too large to show whole. It starts at line ${c.from}; only its first part is compared. —` : '';
    }
    parts.prev.hidden = parts.next.hidden = kind !== 'diff';
    layout();
  }

  window.filesViews.add({
    id: 'diff',
    cut,
    canShow: (file) => !!(file && file.git && file.git.changed && typeof file.text === 'string' && file.kind !== 'image'),
    async render(container, file, viewApi) {
      box = container; api = viewApi;
      const button = (text, tip, onClick) => { const b = api.h('button', 'files-diff-button', text); b.type = 'button'; b.title = tip; b.hidden = true; b.onclick = onClick; return b; };
      parts = { about: api.h('div', 'files-diff-about'), host: api.h('div', 'files-diff-host'), cutLine: api.h('div', 'files-diff-cut'),
        side: button('Side by side', 'Show the two versions next to each other, or in one column', () => { sideBySide = !sideBySide; layout(); }),
        prev: button('↑', 'Previous change', () => editor && editor.goToDiff('previous')),
        next: button('↓', 'Next change', () => editor && editor.goToDiff('next')) };
      parts.prev.setAttribute('aria-label', 'Previous change');
      parts.next.setAttribute('aria-label', 'Next change');
      parts.about.hidden = parts.cutLine.hidden = true;
      parts.cutLine.setAttribute('role', 'note');
      api.toolbar.append(parts.side, parts.prev, parts.next);
      container.replaceChildren(parts.about, parts.host, parts.cutLine);
      parts.host.append(api.h('p', 'files-state', 'Comparing…'));
      watcher = new ResizeObserver(layout);
      watcher.observe(container);
      await show(file);
    },
    async update(file) { if (parts) await show(file); },
    dispose() {
      seq++;
      if (watcher) watcher.disconnect();
      drop();
      watcher = null; box = null; api = null; parts = null;
    },
    focus() { const e = code(); if (e) e.focus(); else if (box) { box.tabIndex = -1; box.focus(); } },
    find() { const e = code(); if (e) { e.focus(); e.getAction('actions.find').run(); } },
    escape() {
      for (const e of editors()) {
        const f = e.getContribution('editor.contrib.findController');
        if (f && f.getState().isRevealed) { f.closeFindWidget(); e.focus(); return true; }
      }
      return false;
    },
  });
})();
