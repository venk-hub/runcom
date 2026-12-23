// SPDX-License-Identifier: Apache-2.0
// A HIDDEN development copy of Runcom that a test can type into. scripts/ux-harness.js only runs a script inside the page,
// where a made-up KeyboardEvent inserts no text, so "the keys did not reach a tile" would pass without proving anything.
// Same rules as ux-harness (GRIDTERM_HIDDEN=1, temporary data, launcher and home folders), plus the DevTools port of THIS
// instance only, as scripts/test-hidden.js does. Also stages stand-in agents. No dependencies.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const root = path.join(__dirname, '..', '..', '..');
const { existingSession } = require(path.join(root, 'scripts', 'ux-harness'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000, what = String(fn)) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`waited ${ms} ms for: ${what}`); await sleep(100); } };
const KEYS = { Enter: ['Enter', 13, '\r'], Escape: ['Escape', 27], Tab: ['Tab', 9], ArrowDown: ['ArrowDown', 40], ArrowUp: ['ArrowUp', 38] };

async function start({ appearance = 'void', confirm = 'no' } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync('/tmp/k09-'));
  const dir = (n) => { const d = path.join(tmp, n); fs.mkdirSync(d); return d; };
  const [ud, shim, home, proj, bin] = ['ud', 'shim', 'home', 'proj', 'bin'].map(dir);
  // copies of node named like the agents: the process table then says "claude", which is how Runcom knows which agent
  // runs (through a link the process keeps the name "node"). claude.exe is what a real Claude Code process is called.
  for (const n of ['claude', 'codex', 'claude.exe']) { fs.copyFileSync(process.execPath, path.join(bin, n), fs.constants.COPYFILE_FICLONE); fs.chmodSync(path.join(bin, n), 0o755); }
  fs.writeFileSync(path.join(ud, 'session.json'), JSON.stringify(existingSession(proj)));
  fs.writeFileSync(path.join(ud, 'notice.json'), JSON.stringify({ version: require(path.join(root, 'control.js')).NOTICE.version, acceptedAt: new Date().toISOString() }) + '\n');
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GRIDTERM_') && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  Object.assign(env, { HOME: home, GRIDTERM_HIDDEN: '1', GRIDTERM_USER_DATA: ud, GRIDTERM_SHIM_DIR: shim, GRIDTERM_APPEARANCE: appearance, GRIDTERM_AUTO_CONFIRM: confirm });
  const child = require('../../../scripts/ux-harness').stopWithMe(spawn(require('../../../scripts/hidden-electron'), ['--remote-debugging-port=0', root], { env, stdio: ['ignore', 'pipe', 'pipe'] }));
  let ws;
  const stop = async () => {
    try { ws && ws.close(); } catch {}
    if (child.exitCode === null) { child.kill('SIGTERM'); const t = setTimeout(() => child.kill('SIGKILL'), 4000); await new Promise((r) => child.once('exit', r)); clearTimeout(t); }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  };
  try {
    const port = await new Promise((resolve, reject) => {
      let buf = '';
      const t = setTimeout(() => reject(new Error('no DevTools port from the hidden instance')), 30000);
      child.stderr.on('data', (d) => { buf += d; const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(buf); if (m) { clearTimeout(t); resolve(Number(m[1])); } });
      child.on('exit', () => reject(new Error('the hidden instance exited early')));
    });
    child.stdout.resume();
    const getPage = () => new Promise((resolve) => http.get(`http://127.0.0.1:${port}/json`, (r) => { let d = ''; r.on('data', (c) => { d += c; }); r.on('end', () => { try { resolve(JSON.parse(d).find((p) => p.type === 'page')); } catch { resolve(null); } }); }).on('error', () => resolve(null)));
    const page = await until(getPage, 30000, 'the page');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
  } catch (e) { await stop(); throw e; }

  const waiting = new Map();
  let nextId = 0;
  ws.onmessage = (m) => { const j = JSON.parse(m.data); const w = waiting.get(j.id); if (w) { waiting.delete(j.id); w(j); } };
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    waiting.set(id, (j) => (j.error ? reject(new Error(j.error.message)) : resolve(j.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
  const js = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(String((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text).slice(0, 300));
    return r.result.value;
  };
  const q = JSON.stringify;

  await until(async () => { try { return await js('typeof allPanes === "function" && allPanes().length >= 1 && !!allPanes()[0].id'); } catch { return false; } }, 30000, 'the first tile');
  await sleep(1200); // shell up

  const app = {
    tmp, proj, js, sleep, until,
    async key(key, { meta = false, shift = false, composing = false } = {}) {
      const letter = /^[a-z]$/i.test(key);
      const [code, vk, text] = letter ? [`Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)] : KEYS[key];
      const base = { key: letter && shift ? key.toUpperCase() : key, code, windowsVirtualKeyCode: vk, modifiers: (meta ? 4 : 0) | (shift ? 8 : 0) };
      if (composing) return js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: ${q(key)}, bubbles: true, cancelable: true, isComposing: true }))`);
      await cdp('Input.dispatchKeyEvent', { type: text && !meta ? 'keyDown' : 'rawKeyDown', ...base, ...(text && !meta ? { text } : {}) });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
      await sleep(80);
    },
    async type(text) { await cdp('Input.insertText', { text }); await sleep(150); },
    // a new tile; returns its number
    async tile(name) {
      const id = await js(`(async () => { const p = await addPane(cur); for (let i = 0; i < 80 && !p.id; i++) await new Promise((r) => setTimeout(r, 100)); ${name ? `p.name = ${q(name)};` : ''} return p.id; })()`);
      await sleep(700);
      return id;
    },
    ptyWrite: (id, data) => js(`window.term.write(${id}, ${q(data)})`),
    // start a stand-in in a tile (a new one unless `id` is given) and wait until Runcom sees the program
    async stand(agent, scene, key, { name, id } = {}) {
      const n = id || await app.tile(name);
      await app.ptyWrite(n, `'${bin}/${agent}' '${path.join(__dirname, 'stand.js')}' ${scene} '${tmp}/${key}.log'\r`);
      const re = `(^|/)${agent.replace('.', '[.]')} `;
      await until(() => js(`new RegExp(${q(re)}).test((allPanes().find((p) => p.id === ${n}).info || {}).cmd || '')`), 10000, `${agent} in tile ${n}`);
      // the program is seen before it is ready (a fresh copy of node is slow to start): wait for its own word
      await until(() => fs.existsSync(path.join(tmp, `${key}.log`)), 20000, `the stand-in "${key}" to be ready`);
      await sleep(500);
      return n;
    },
    // everything typed into that stand-in so far ('' = nothing)
    typed: (key) => fs.readFileSync(path.join(tmp, `${key}.log`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).slice(1).join('').replace(/\x1b\[20[01]~/g, ''),
    screen: (id) => js(`paneText(allPanes().find((p) => p.id === ${id}), 200)`),
    goTo: (id) => js(`goPane(allPanes().find((p) => p.id === ${id}), { zoom: false })`),
    focused: () => js('cur.focused && cur.focused.id'),
    // In a hidden window the page has no focus until this: blur would never fire. Call after the scene is staged, because
    // a tile that is "looked at" does not count as waiting.
    focusPage: () => cdp('Emulation.setFocusEmulationEnabled', { enabled: true }),
    isOpen: () => js('!!document.querySelector("#ft-bar")'),
    inBar: () => js('!!document.activeElement && !!document.activeElement.closest("#ft-bar") && document.activeElement.tagName === "INPUT"'),
    bar: () => js('(document.querySelector("#ft-bar > .ft-body") || { innerText: "" }).innerText.replace(/\\s+/g, " ").trim()'),
    value: () => js('(document.querySelector("#ft-bar input") || {}).value'),
    bottom: () => js('[...document.querySelectorAll(".ft-slot.ft-mod-bar")].map((e) => e.innerText).join(" ").trim()'),
    async open() {
      await app.focusPage();
      await app.key('k', { meta: true, shift: true });
      await until(app.inBar, 4000, 'the bar to open with the caret in it (⌘⇧K)');
      await sleep(200);
    },
    async says(re, ms = 6000) {
      let last = '';
      try { await until(async () => { last = await app.bar(); return re.test(last); }, ms); } catch { throw new Error(`the bar never said ${re}; it says: "${last}"`); }
    },
    stop,
  };
  return app;
}

async function withApp(fn, opts) {
  const app = await start(opts);
  try { await app.goTo(1); return await fn(app); } finally { await app.stop(); }
}

module.exports = { withApp, sleep, until };
