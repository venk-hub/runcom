// SPDX-License-Identifier: Apache-2.0
// The "text" view (files-contract.md): the file in a read-only Monaco, with line numbers, find, go to line, word wrap
// and copy. Nothing here writes a file or sends anything to a tile.
'use strict';
(function () {
  const CUT = 10000; // characters of one line that are drawn without word wrap

  let gen = 0; // dispose() moves it on: a render still waiting for Monaco then does nothing
  let file = null; // the newest version of the file, also while Monaco is still loading
  let api = null;
  let box = null;
  let editor = null;
  let model = null;
  let wrapChoice = false; // what the person last chose, for the files that follow
  let wrap = false; // what this file has now
  let ui = null; // { wrapButton, goButton, goInput, note }

  const thousands = (n) => Number(n).toLocaleString('en-US');

  // What stays true of the file is said in the view itself: the shell's status line is for passing messages.
  function notes() {
    let text = '';
    if (file.text === '') text = 'This file is empty';
    else if (file.longLine && !wrap) text = `Very long line: only its first ${thousands(CUT)} characters are drawn. Turn on Wrap to see all of it.`;
    ui.note.textContent = text;
    ui.note.hidden = !text;
  }

  // wordWrap alone is not obeyed: for a file that is mostly one long line Monaco wraps anyway, unless told twice.
  const wrapping = () => ({ wordWrap: wrap ? 'on' : 'off', wordWrapOverride1: wrap ? 'on' : 'off' });

  function setWrap(on) {
    wrap = on;
    ui.wrapButton.setAttribute('aria-pressed', String(on));
    if (editor) editor.updateOptions(wrapping());
  }
  function toggleWrap() {
    setWrap(!wrap);
    if (!file.longLine) wrapChoice = wrap; // turning it on for a huge line says nothing about other files
    if (editor) notes();
  }

  // Monaco can believe it still has the keyboard when it has moved on (no blur was delivered), so make sure of it.
  function focusText() {
    editor.focus();
    const area = box.querySelector('textarea.inputarea');
    if (area && document.activeElement !== area) area.focus();
  }

  function closeGo() {
    ui.goInput.hidden = true;
    ui.goButton.setAttribute('aria-pressed', 'false');
  }
  function openGo() {
    if (!editor) return;
    closeFind();
    ui.goInput.hidden = false;
    ui.goButton.setAttribute('aria-pressed', 'true');
    ui.goInput.value = '';
    ui.goInput.placeholder = `Line 1 to ${thousands(model.getLineCount())}`;
    ui.goInput.focus();
  }
  // "120" or "120:8"; a number past the end goes to the end.
  function go(text) {
    const m = /^\s*(\d[\d,]*)\s*(?::\s*(\d+))?\s*$/.exec(text);
    if (!m) { api.setStatus('Type a line number, such as 120'); return false; }
    const lineNumber = Math.min(Math.max(1, Number(m[1].replace(/,/g, ''))), model.getLineCount());
    const column = Math.min(Math.max(1, Number(m[2] || 1)), model.getLineMaxColumn(lineNumber));
    editor.setPosition({ lineNumber, column });
    editor.revealPositionInCenter({ lineNumber, column });
    focusText();
    closeGo();
    return true;
  }

  const finder = () => editor && editor.getContribution('editor.contrib.findController');
  function closeFind() {
    const f = finder();
    if (!f || !f.getState().isRevealed) return false;
    f.closeFindWidget();
    return true;
  }
  function find() {
    if (!editor) return;
    closeGo();
    focusText();
    editor.getAction('actions.find').run();
  }

  // The selection, or the whole file when nothing is selected. (⌘C in the text itself is Monaco's own.)
  function copy() {
    if (!editor) return;
    const parts = editor.getSelections().filter((s) => !s.isEmpty()).map((s) => model.getValueInRange(s));
    const text = parts.length ? parts.join('\n') : file.text;
    const done = parts.length ? 'Selection copied' : 'Whole file copied';
    navigator.clipboard.writeText(text).then(() => api.setStatus(done), () => api.setStatus('Could not copy'));
  }

  function toolbar() {
    const h = api.h;
    const button = (cls, text, tip, onClick) => { const b = h('button', cls, text); b.type = 'button'; b.title = tip; b.onclick = onClick; return b; };
    const wrapButton = button('files-text-wrap', 'Wrap', 'Word wrap', toggleWrap);
    const goButton = button('files-text-goto', 'Go to line', 'Go to line (⌃G)', () => (ui.goInput.hidden ? openGo() : closeGo()));
    const findButton = button('files-text-find', 'Find', 'Find in this file (⌘F)', find);
    const copyButton = button('files-text-copy', 'Copy', 'Copy the selection, or the whole file', copy);
    const goInput = h('input', 'files-text-line');
    goInput.hidden = true;
    goInput.inputMode = 'numeric';
    goInput.spellcheck = false;
    goInput.setAttribute('aria-label', 'Line number');
    goInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(goInput.value); } });
    wrapButton.setAttribute('aria-pressed', String(wrap));
    goButton.setAttribute('aria-pressed', 'false');
    api.toolbar.append(findButton, goButton, goInput, wrapButton, copyButton);
    const note = h('div', 'files-text-note');
    note.setAttribute('role', 'status');
    note.hidden = true;
    ui = { wrapButton, goButton, goInput, note };
  }

  // Tab past the end of the text would leave the viewer (it is last in the window), where Esc no longer reaches it:
  // it goes round to the viewer's first button instead.
  function tabbedOut(e) {
    if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
    const usable = (el) => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    const stops = [...box.querySelectorAll('textarea, input, button, [tabindex="0"]')].filter(usable);
    const f = finder();
    const inText = e.target.classList.contains('inputarea') && !(f && f.getState().isRevealed);
    if (!inText && e.target !== stops[stops.length - 1]) return false;
    const first = [...box.closest('.files-panel').querySelectorAll('button')].find(usable);
    if (!first) return false;
    e.preventDefault();
    e.stopPropagation();
    first.focus();
    return true;
  }

  // Before Monaco sees the key: its own "go to line" and command list would not close with Esc here (the viewer takes
  // Esc first), so ⌃G opens ours and F1 does nothing.
  function keys(e) {
    if (tabbedOut(e)) return;
    const goKey = e.ctrlKey && !e.metaKey && !e.altKey && e.code === 'KeyG';
    if (!goKey && e.key !== 'F1') return;
    e.preventDefault();
    e.stopPropagation();
    if (goKey) openGo();
  }

  function dispose() {
    gen++;
    if (box) box.removeEventListener('keydown', keys, true);
    if (editor) editor.dispose();
    if (model) model.dispose();
    editor = model = box = file = ui = api = null;
  }

  async function render(container, first, viewApi) {
    dispose();
    const mine = gen;
    box = container;
    file = first;
    api = viewApi;
    wrap = wrapChoice && !file.longLine;
    toolbar();
    box.addEventListener('keydown', keys, true);
    box.append(api.h('p', 'files-state files-state-loading', 'Loading…'));
    const monaco = await api.monaco();
    if (mine !== gen) return;
    const host = api.h('div', 'files-text-host');
    box.replaceChildren(ui.note, host);
    model = monaco.editor.createModel(file.text, file.language);
    editor = monaco.editor.create(host, {
      model,
      theme: 'runcom',
      ariaLabel: `${file.name}, read-only`,
      readOnly: true,
      domReadOnly: true,
      readOnlyMessage: { value: 'This viewer is read-only' },
      automaticLayout: true,
      lineNumbers: 'on',
      ...wrapping(),
      fontSize: 12,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      lineDecorationsWidth: 6,
      lineNumbersMinChars: 3,
      glyphMargin: false,
      links: false,
      contextmenu: false,
      colorDecorators: false,
      occurrencesHighlight: 'off',
      quickSuggestions: false,
      dragAndDrop: false,
      dropIntoEditor: { enabled: false },
      bracketPairColorization: { enabled: false },
      stopRenderingLineAfter: CUT,
      maxTokenizationLineLength: 20000,
      largeFileOptimizations: true,
      fixedOverflowWidgets: false,
      find: { seedSearchStringFromSelection: 'selection' },
    });
    notes();
  }

  function update(next) {
    if (!box) return;
    const { longLine: wasLong, text: before } = file;
    file = next;
    if (!editor) return; // still loading: render() takes the newest
    if (next.longLine && !wasLong) setWrap(false);
    if (next.text !== before) { // the same text again would still drop the selection and the find matches
      const at = editor.saveViewState();
      model.setValue(next.text);
      editor.restoreViewState(at);
    }
    notes();
  }

  window.filesViews.add({
    id: 'text',
    canShow: (f) => !!f && typeof f.text === 'string',
    render,
    update,
    dispose,
    focus() { if (editor) focusText(); else if (box) { box.tabIndex = -1; box.focus(); } },
    find,
    escape() {
      if (!ui) return false;
      if (!ui.goInput.hidden) { if (editor) focusText(); closeGo(); return true; }
      if (!closeFind()) return false;
      focusText();
      return true;
    },
  });
})();
