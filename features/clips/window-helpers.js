// SPDX-License-Identifier: Apache-2.0
// Shared by window.test.js and window-more.test.js (not a test file itself).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// A stand-in named "codex": raw input, every byte it gets goes to a file. paste: it turns bracketed paste on.
function fakes() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-clips-'));
  const make = (name, paste) => {
    const got = path.join(dir, `${name}.bytes`);
    const sh = path.join(dir, `${name}.sh`);
    fs.writeFileSync(sh, `stty raw -echo\nprintf '${paste ? '\\033[?2004h' : ''}ready\\r\\n\\033]7501;state=idle\\007'\nwhile IFS= read -r -d \'\' -n1 c; do printf %s "$c" >> '${got}'; done\n`);
    return { got, run: `(exec -a codex /bin/bash '${sh}')`, read: () => (fs.existsSync(got) ? fs.readFileSync(got, 'utf8') : '') };
  };
  return { dir, good: make('good', true), bare: make('bare', false) };
}

const HELPERS = `const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (s) => document.querySelector(s);
  const key = (k, extra = {}) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
  const toggle = () => key('y', { code: 'KeyY', metaKey: true, altKey: true });
  const btn = (root, text) => [...document.querySelectorAll(root + ' button')].find((b) => b.textContent === text && !b.hidden);
  const inPanel = () => !!$('#ft-clips') && $('#ft-clips').contains(document.activeElement);`;

// helpers for the tests below: a hand-typed clip, the send dialog open, and a fake Codex in a new pane
const READY = `await sleep(1500);
    const dlg = '#ft-clips-dialog';
    const first = cur.focused.id;
    toggle(); await sleep(300);
    btn('#ft-clips', 'Add text').click(); $(dlg + ' textarea').value = 'echo CLIP-RAN'; $(dlg + ' textarea').dispatchEvent(new Event('input')); btn(dlg, 'Save clip').click(); await sleep(300);
    const id = (await control.new({ count: 1 })).ids[0];
    await sleep(1500);`;

module.exports = { fakes, HELPERS, READY };
