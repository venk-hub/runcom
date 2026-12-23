// SPDX-License-Identifier: Apache-2.0
// Keyboard focus as in a FOCUSED window. A hidden window never fires focus events, so this turns on DevTools focus
// emulation (nothing is shown) and drives the instance over its own DevTools port, as scripts/test-hidden.js does.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { existingSession } = require('../../scripts/ux-harness');

const root = path.join(__dirname, '..', '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Where focus cannot be had here (no hidden app, no DevTools, no emulation), the test is skipped with that reason.
class NoFocus extends Error {}
const LIMIT = 20000; // for everything below; the test's own limit is 30 s, and node's limit does not stop a child

async function focused(expression) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-clips-focus-'));
  const ud = path.join(tmp, 'ud');
  fs.mkdirSync(ud);
  fs.writeFileSync(path.join(ud, 'session.json'), JSON.stringify(existingSession(tmp)));
  fs.writeFileSync(path.join(ud, 'notice.json'), JSON.stringify({ version: require(path.join(root, 'control.js')).NOTICE.version, acceptedAt: new Date().toISOString() }));
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GRIDTERM_') && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  Object.assign(env, { GRIDTERM_HIDDEN: '1', GRIDTERM_USER_DATA: ud, GRIDTERM_SHIM_DIR: path.join(tmp, 'shim') });
  const child = require('../../scripts/ux-harness').stopWithMe(spawn(require('../../scripts/hidden-electron'), ['--remote-debugging-port=0', root], { env, stdio: ['ignore', 'ignore', 'pipe'] }));
  let ws;
  let timer;
  const stopped = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new NoFocus(`the hidden instance gave no answer within ${LIMIT / 1000} s`)), LIMIT);
    child.once('error', (e) => reject(new NoFocus(`the hidden instance did not start: ${e.message}`)));
    child.once('exit', (code, signal) => reject(new NoFocus(`the hidden instance ended early (${signal || code})`)));
  });
  const drive = async () => {
    const port = await new Promise((resolve) => {
      let buf = '';
      child.stderr.on('data', (d) => { buf += d; const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(buf); if (m) resolve(Number(m[1])); });
    });
    const pages = () => new Promise((resolve) => http.get(`http://127.0.0.1:${port}/json`, (r) => { let d = ''; r.on('data', (c) => { d += c; }); r.on('end', () => { try { resolve(JSON.parse(d).find((p) => p.type === 'page')); } catch { resolve(null); } }); }).on('error', () => resolve(null)));
    let page = null;
    for (let i = 0; i < 100 && !page; i++) { page = await pages(); if (!page) await sleep(100); }
    if (!page) throw new NoFocus('DevTools showed no window');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new NoFocus('DevTools refused the connection')); });
    const waiting = new Map();
    ws.onmessage = (m) => { const j = JSON.parse(m.data); waiting.get(j.id)?.(j); };
    let seq = 0;
    const send = (method, params) => new Promise((resolve) => { const id = ++seq; waiting.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
    const on = await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    if (on.error) throw new NoFocus(`focus emulation is not offered: ${on.error.message}`);
    await sleep(3000); // the window and its shell
    if (!(await send('Runtime.evaluate', { expression: 'document.hasFocus()', returnByValue: true })).result.result.value) throw new NoFocus('focus emulation was accepted but the window still has no focus');
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    assert.ok(!r.result.exceptionDetails, JSON.stringify(r.result.exceptionDetails));
    return r.result.result.value;
  };
  try {
    return await Promise.race([drive(), stopped]);
  } finally {
    // Never wait on the child: it may already be gone, and its helpers may hold the pipe open.
    clearTimeout(timer);
    try { ws.close(); } catch {}
    child.kill('SIGKILL');
    child.stderr.destroy();
    child.unref();
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); } catch {}
  }
}

test('a pane that opens while the send dialog is up does not take the keyboard (acceptance X2)', { timeout: 30000 }, async (t) => {
  let v;
  try { v = await focused(`(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const $ = (s) => document.querySelector(s);
    const btn = (root, text) => [...document.querySelectorAll(root + ' button')].find((b) => b.textContent === text && !b.hidden);
    const dlg = '#ft-clips-dialog';
    commands['clips.open'](); await sleep(300);
    btn('#ft-clips', 'Add text').click(); $(dlg + ' textarea').value = 'x'; $(dlg + ' textarea').dispatchEvent(new Event('input')); btn(dlg, 'Save clip').click(); await sleep(300);
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true })); await sleep(300);
    const hasFocus = document.hasFocus();
    await control.new({ count: 1 }); await sleep(1200);
    return { hasFocus, open: !!$(dlg), inDialog: !!$(dlg) && $(dlg).contains(document.activeElement), active: document.activeElement.className }; })()`); } catch (e) {
    if (e instanceof NoFocus) return t.skip(`cannot emulate a focused window: ${e.message}`);
    throw e;
  }
  assert.ok(v.hasFocus, 'the window lost its emulated focus, so this proves nothing');
  assert.ok(v.open && v.inDialog, JSON.stringify(v));
});
