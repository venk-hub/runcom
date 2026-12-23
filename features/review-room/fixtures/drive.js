// SPDX-License-Identifier: Apache-2.0
// Starts Runcom HIDDEN with the same environment as scripts/ux-harness.js (temporary data, shim and project folders,
// plus a temporary home), and keeps it running so a test can press real keys and change files in between. It drives the
// page through the DevTools port that instance prints for itself (as scripts/test-hidden.js does). Nothing is shown.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const SRC = path.join(__dirname, '..', '..', '..');
const { existingSession } = require(path.join(SRC, 'scripts', 'ux-harness'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEYS = { Enter: [13, 'Enter', '\r'], Escape: [27, 'Escape'], Tab: [9, 'Tab'], ArrowUp: [38, 'ArrowUp'], ArrowDown: [40, 'ArrowDown'], ArrowLeft: [37, 'ArrowLeft'], ArrowRight: [39, 'ArrowRight'], '/': [191, 'Slash', '/'] };

async function start({ appearance = 'void', before, env: extra = {} } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync('/tmp/k05-'));
  const dir = Object.fromEntries(['ud', 'shim', 'home', 'proj'].map((n) => [n, path.join(tmp, n)]));
  Object.values(dir).forEach((d) => fs.mkdirSync(d));
  if (before) await before(dir);
  fs.writeFileSync(path.join(dir.ud, 'notice.json'), JSON.stringify({ version: require(path.join(SRC, 'control.js')).NOTICE.version, acceptedAt: new Date().toISOString() }));
  const s = existingSession(dir.proj);
  const panes = s.windows[0].tabs[0].panes;
  panes.push({ ...panes[0], jid: 'p2f0e59746' });
  fs.writeFileSync(path.join(dir.ud, 'session.json'), JSON.stringify(s));
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GRIDTERM_') && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  Object.assign(env, { HOME: dir.home, GRIDTERM_HIDDEN: '1', GRIDTERM_USER_DATA: dir.ud, GRIDTERM_SHIM_DIR: dir.shim, GRIDTERM_APPEARANCE: appearance, GRIDTERM_AUTO_CONFIRM: 'no' }, extra);
  const child = require('../../../scripts/ux-harness').stopWithMe(spawn(require('../../../scripts/hidden-electron'), ['--remote-debugging-port=0', SRC], { env, stdio: ['ignore', 'pipe', 'pipe'] }));
  const app = { dir, out: '', requests: [], sleep };
  let ws;
  app.stop = async () => {
    try { if (ws) ws.close(); } catch {}
    const gone = new Promise((r) => (child.exitCode !== null || child.signalCode ? r() : child.once('exit', r)));
    child.kill('SIGKILL');
    await gone; await sleep(300);
    spawn('chmod', ['-R', 'u+rwX', tmp]).on('exit', () => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }));
    await sleep(200);
  };
  try {
    child.stdout.on('data', (d) => { app.out += d; });
    const port = await new Promise((resolve, reject) => {
      let buf = '';
      const t = setTimeout(() => reject(new Error('no DevTools port from the hidden instance')), 30000);
      child.stderr.on('data', (d) => { buf += d; const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(buf); if (m) { clearTimeout(t); resolve(Number(m[1])); } });
    });
    const get = () => new Promise((resolve) => http.get(`http://127.0.0.1:${port}/json`, (r) => { let d = ''; r.on('data', (c) => { d += c; }); r.on('end', () => { try { resolve(JSON.parse(d).find((p) => p.type === 'page')); } catch { resolve(null); } }); }).on('error', () => resolve(null)));
    let page;
    for (let i = 0; i < 100 && !(page = await get()); i++) await sleep(200);
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    let id = 0;
    const waiting = new Map();
    ws.onmessage = (m) => {
      const j = JSON.parse(m.data);
      if (j.method === 'Network.requestWillBeSent') app.requests.push(j.params.request.url);
      const w = waiting.get(j.id);
      if (w) { waiting.delete(j.id); w(j); }
    };
    app.send = (method, params) => new Promise((resolve, reject) => { const n = ++id; const t = setTimeout(() => reject(new Error(`${method} timed out`)), 15000); waiting.set(n, (j) => { clearTimeout(t); j.error ? reject(new Error(j.error.message)) : resolve(j.result); }); ws.send(JSON.stringify({ id: n, method, params })); });
    app.js = async (expression) => { const r = await app.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails).slice(0, 400)); return r.result.value; };
    app.until = async (expr, ms = 8000) => { const t0 = Date.now(); for (;;) { let v; try { v = await app.js(expr); } catch {} if (v || Date.now() - t0 > ms) return v; await sleep(100); } };
    app.event = (type, k, { meta, ctrl, alt, shift, repeat } = {}) => {
      const named = KEYS[k];
      const letter = /^[a-z]$/i.test(k);
      const vk = named ? named[0] : letter ? k.toUpperCase().charCodeAt(0) : /^\d$/.test(k) ? k.charCodeAt(0) : 0;
      const text = meta || ctrl ? undefined : named ? named[2] : k;
      return app.send('Input.dispatchKeyEvent', { type: type === 'down' ? (text ? 'keyDown' : 'rawKeyDown') : 'keyUp', key: k, code: named ? named[1] : letter ? `Key${k.toUpperCase()}` : /^\d$/.test(k) ? `Digit${k}` : k,
        windowsVirtualKeyCode: vk, autoRepeat: !!repeat, modifiers: (alt ? 1 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0) | (shift ? 8 : 0), ...(type === 'down' && text ? { text } : {}) });
    };
    app.key = async (k, mods) => { await app.event('down', k, mods); await app.event('up', k, mods); await sleep(80); };
    app.type = async (str) => { for (const c of str) await app.key(c); };
    await app.until('typeof allPanes === "function" && allPanes().filter((p) => p.id).length >= 2', 30000);
    await sleep(1200);
    return app;
  } catch (err) { await app.stop(); throw err; }
}
module.exports = { start, sleep, SRC };
