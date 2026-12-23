// SPDX-License-Identifier: Apache-2.0
// Test fixture for features/moves/test-accept.js. It exists beside scripts/ux-harness.js because that harness runs one
// script in the window and cannot send real key presses or restart the app.
// Starts a HIDDEN development copy of Runcom (temporary data, shim and home folders) and drives its page through
// that instance's own DevTools port, as scripts/test-hidden.js does. Key presses are real key events in the page,
// so they reach a terminal if the card lets them through. Menu keys (⌘J, ⌘1) do not fire this way: call commands[…].
//   const app = await start({ root: <runcom folder>, panes: 3, appearance: 'void', keep: <dirs from stop(true)> })
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const AGENT = path.join(__dirname, 'agent.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000, what = 'condition') => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`); await sleep(100); } };

async function start({ root = path.join(__dirname, '..', '..', '..'), panes = 3, appearance = 'void', keep } = {}) {
  const tmp = keep || fs.mkdtempSync('/tmp/k03-'); // short path: the control socket lives under it
  const dirs = { ud: path.join(tmp, 'ud'), shim: path.join(tmp, 'shim'), home: path.join(tmp, 'home'), agents: path.join(tmp, 'agents') };
  Object.values(dirs).forEach((d) => fs.mkdirSync(d, { recursive: true }));
  fs.writeFileSync(path.join(dirs.ud, 'notice.json'), JSON.stringify({ version: require(path.join(root, 'control.js')).NOTICE.version, acceptedAt: new Date().toISOString() }) + '\n');
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GRIDTERM_') && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  Object.assign(env, { HOME: dirs.home, GRIDTERM_HIDDEN: '1', GRIDTERM_USER_DATA: dirs.ud, GRIDTERM_SHIM_DIR: dirs.shim, GRIDTERM_PANES: String(panes), GRIDTERM_APPEARANCE: appearance, GRIDTERM_AUTO_CONFIRM: 'no' });
  const child = require('../../../scripts/ux-harness').stopWithMe(spawn(require('../../../scripts/hidden-electron'), ['--remote-debugging-port=0', root], { env, stdio: ['ignore', 'pipe', 'pipe'] }));
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  let ws;
  const stop = async (keepFiles = false) => {
    try { ws && ws.close(); } catch {}
    if (child.exitCode === null) { child.kill('SIGTERM'); await sleep(1500); if (child.exitCode === null) child.kill('SIGKILL'); }
    if (!keepFiles) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    return tmp;
  };
  try {
    const port = await until(() => { const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(log); return m && Number(m[1]); }, 30000, 'DevTools port');
    const page = await until(() => new Promise((res) => http.get(`http://127.0.0.1:${port}/json`, (r) => { let d = ''; r.on('data', (c) => { d += c; }); r.on('end', () => { try { res(JSON.parse(d).find((p) => p.type === 'page')); } catch { res(null); } }); }).on('error', () => res(null))), 30000, 'page');
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    let id = 0;
    const waiting = new Map();
    ws.onmessage = (m) => { const j = JSON.parse(m.data); const w = waiting.get(j.id); if (w) { waiting.delete(j.id); w(j); } };
    const send = (method, params) => new Promise((resolve, reject) => { const n = ++id; waiting.set(n, (j) => (j.error ? reject(new Error(j.error.message)) : resolve(j.result))); ws.send(JSON.stringify({ id: n, method, params })); });
    const js = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text); return r.result.value; };
    await send('Emulation.setFocusEmulationEnabled', { enabled: true }); // a hidden page otherwise has no focus

    // ---- keys ----
    const KEYS = { Enter: [13, 'Enter', '\r'], Escape: [27, 'Escape'], Backspace: [8, 'Backspace'], Tab: [9, 'Tab'], ArrowUp: [38, 'ArrowUp'], ArrowDown: [40, 'ArrowDown'] };
    function ev(key, { meta, shift, repeat } = {}) {
      const s = KEYS[key];
      const code = s ? s[1] : /^\d$/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`;
      const text = meta ? undefined : s ? s[2] : key;
      return { key, code, windowsVirtualKeyCode: s ? s[0] : key.toUpperCase().charCodeAt(0), modifiers: (meta ? 4 : 0) | (shift ? 8 : 0), autoRepeat: !!repeat, ...(text ? { text, unmodifiedText: text } : {}) };
    }
    const down = (key, o) => { const e = ev(key, o); return send('Input.dispatchKeyEvent', { type: e.text ? 'keyDown' : 'rawKeyDown', ...e }); };
    const up = (key, o) => send('Input.dispatchKeyEvent', { type: 'keyUp', ...ev(key, o), text: undefined, autoRepeat: false });
    const press = async (key, o) => { await down(key, o); await up(key, o); await sleep(120); };
    const type = async (s) => { for (const c of s) await press(c); };

    // ---- stand-in agents ----
    const file = (name, ext) => path.join(dirs.agents, `${name}.${ext}`);
    const agent = async (pane, name, as = 'codex') => {
      fs.rmSync(file(name, 'ready'), { force: true });
      await js(`window.term.write(${pane}, ${JSON.stringify(`\x15node '${AGENT}' '${dirs.agents}' ${name} ${as}\r`)})`);
      await until(() => fs.existsSync(file(name, 'ready')), 15000, `stand-in ${name}`);
      // Runcom learns the tile's program from the process list every few seconds; questions() needs it.
      await until(() => js(`(() => { const p = byId.get(${pane}); return !!(p.info && p.info.busy && p.info.cmd.startsWith(${JSON.stringify(as)})); })()`), 15000, `tile ${pane} seen as ${as}`);
    };
    const tell = async (name, line) => { fs.writeFileSync(file(name, 'cmd'), line); await until(() => !fs.existsSync(file(name, 'cmd')), 5000, `${name} took "${line}"`); await sleep(600); };
    // Run the runcom command inside an agent's tile; returns { code, text }.
    const cli = async (name, args) => { fs.rmSync(file(name, 'out'), { force: true }); await tell(name, `cli ${args}`); await until(() => { try { JSON.parse(fs.readFileSync(file(name, 'out'), 'utf8')); return true; } catch { return false; } }, 20000, `cli ${args}`); return JSON.parse(fs.readFileSync(file(name, 'out'), 'utf8')); };
    const keys = (name) => { try { return fs.readFileSync(file(name, 'keys'), 'utf8').split('\n').filter(Boolean).map(JSON.parse).join(''); } catch { return ''; } };

    const recordCopies = () => js('(() => { window.__copied = []; navigator.clipboard.writeText = async (t) => { window.__copied.push(String(t)); }; })()'); // never the person's clipboard
    await until(async () => { try { return (await js('allPanes().filter((p) => p.id).length')) >= panes; } catch { return false; } }, 30000, 'tiles');
    await recordCopies();
    await sleep(1500);
    return { js, send, press, down, up, type, agent, tell, cli, keys, stop, dirs, tmp, sleep, until, log: () => log, focused: () => js('document.activeElement && document.activeElement.closest(".ft-surface") ? "card" : (cur.focused && document.activeElement === cur.focused.term.textarea ? cur.focused.id : 0)') };
  } catch (err) { await stop(); throw err; }
}
module.exports = { start, sleep, until };
