// SPDX-License-Identifier: Apache-2.0
// Loads the vendored Monaco on first use, offline, under the app's own CSP, and keeps its theme in step with the
// appearance. filesMonaco.load() -> monaco. Use theme 'runcom'.
'use strict';
(function () {
  const BASE = 'features/files/vendor/';
  let loading = null;
  const rgb = (value) => {
    const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    c.fillStyle = value;
    c.fillRect(0, 0, 1, 1);
    return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const hex = (v) => `#${rgb(v).map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  function theme(monaco) {
    const css = getComputedStyle(document.documentElement);
    const v = (name, other) => hex(css.getPropertyValue(name).trim() || other);
    const bg = v('--bg0', '#000000');
    const [r, g, b] = rgb(bg);
    const light = (0.299 * r + 0.587 * g + 0.114 * b) > 140;
    const fg = v('--fg', light ? '#000000' : '#ffffff'), dim = v('--dim', '#888888'), line = v('--line', '#444444');
    monaco.editor.defineTheme('runcom', { base: light ? 'vs' : 'vs-dark', inherit: true, rules: [], colors: {
      'editor.background': bg, 'editor.foreground': fg, 'editorLineNumber.foreground': dim, 'editorLineNumber.activeForeground': fg,
      'editorWidget.background': v('--bg1', bg), 'editorWidget.border': line, 'input.background': v('--bg2', bg), 'input.foreground': fg,
      'editorGutter.background': bg, 'editor.lineHighlightBorder': v('--line', bg) } });
    monaco.editor.setTheme('runcom');
  }
  function load() {
    if (loading) return loading;
    loading = new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `${BASE}monaco.css`;
      // before the app's own sheets, so that they win
      document.head.prepend(link);
      window.MonacoEnvironment = { getWorker: () => new Worker(`${BASE}editor.worker.js`) };
      const s = document.createElement('script');
      s.src = `${BASE}monaco.js`;
      s.onload = () => {
        theme(window.monaco);
        new MutationObserver(() => theme(window.monaco)).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
        resolve(window.monaco);
      };
      s.onerror = () => { loading = null; s.remove(); link.remove(); reject(new Error('the code viewer could not be loaded')); };
      document.head.append(s);
    });
    return loading;
  }
  window.filesMonaco = { load };
})();
