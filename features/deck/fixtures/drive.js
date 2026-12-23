// SPDX-License-Identifier: Apache-2.0
// A hidden Runcom of our own, driven through ITS DevTools port (same way as scripts/test-hidden.js). Nothing is shown.
//   const app = await start({ repo, appearance }); const t = await app.tile('codex', 'codex'); await app.press('1'); app.log(t)
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t0 > ms) return v; await sleep(100); } };
const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
const NAMED = { Escape: [27], Enter: [13, '\r'], Tab: [9], ArrowUp: [38], ArrowDown: [40], ArrowLeft: [37], ArrowRight: [39] };

async function start({ repo = path.resolve(__dirname, '../../..'), appearance = 'void' } = {}) {
  const tmp = fs.mkdtempSync('/tmp/k01-');
  const d = (n) => { const p = path.join(tmp, n); fs.mkdirSync(p); return p; };
  const ud = d('ud'), shim = d('shim'), home = d('home'), ctl = d('ctl');
  fs.writeFileSync(path.join(home, '.zshrc'), '');
  fs.writeFileSync(path.join(ud, 'notice.json'), JSON.stringify({ version: require(path.join(repo, 'control.js')).NOTICE.version, acceptedAt: new Date().toISOString() }) + '\n');
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GRIDTERM_') && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  Object.assign(env, { HOME: home, ZDOTDIR: home, GRIDTERM_HIDDEN: '1', GRIDTERM_USER_DATA: ud, GRIDTERM_SHIM_DIR: shim, GRIDTERM_PANES: '1', GRIDTERM_FRESH: '1', GRIDTERM_AUTO_CONFIRM: 'no', GRIDTERM_APPEARANCE: appearance });
  const child = require('../../../scripts/ux-harness').stopWithMe(spawn(require('../../../scripts/hidden-electron'), ['--remote-debugging-port=0', repo], { env, stdio: ['ignore', 'pipe', 'pipe'] }));
  let ws;
  const close = async () => {
    try { ws && ws.close(); } catch {}
    child.kill('SIGTERM'); await sleep(1500); if (child.exitCode === null) child.kill('SIGKILL');
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  };
  try {
    const port = await new Promise((resolve, reject) => {
      let buf = '';
      const t = setTimeout(() => reject(new Error('no DevTools port')), 30000);
      child.stderr.on('data', (c) => { buf += c; const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(buf); if (m) { clearTimeout(t); resolve(+m[1]); } });
      child.on('exit', () => reject(new Error('exited early')));
    });
    const page = await until(() => new Promise((resolve) => http.get(`http://127.0.0.1:${port}/json`, (r) => { let s = ''; r.on('data', (c) => { s += c; }); r.on('end', () => { try { resolve(JSON.parse(s).find((p) => p.type === 'page')); } catch { resolve(null); } }); }).on('error', () => resolve(null))), 30000);
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => { ws.onopen = r; });
    let n = 0; const waiting = new Map();
    ws.onmessage = (m) => { const j = JSON.parse(m.data); const w = waiting.get(j.id); if (w) { waiting.delete(j.id); w(j); } };
    const cdp = (method, params = {}) => new Promise((resolve, reject) => { const id = ++n; waiting.set(id, (j) => (j.error ? reject(new Error(j.error.message)) : resolve(j.result))); ws.send(JSON.stringify({ id, method, params })); });
    const js = async (expression) => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails).slice(0, 400)); return r.result.value; };
    await until(async () => { try { return (await js('allPanes().length')) >= 1; } catch { return false; } }, 30000);
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
    await sleep(1500);
    // A trusted key event in this window only. mods: ['meta','shift']; repeat: true for a held key.
    async function press(key, { mods = [], repeat = false, up = true, wait = 150 } = {}) {
      const named = NAMED[key];
      const code = named ? key : /^\d$/.test(key) ? `Digit${key}` : /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : '';
      const vk = named ? named[0] : key.toUpperCase().charCodeAt(0);
      const text = mods.includes('meta') || mods.includes('ctrl') ? undefined : named ? named[1] : key;
      const base = { key, code, windowsVirtualKeyCode: vk, modifiers: mods.reduce((a, m) => a | MOD[m], 0), autoRepeat: repeat };
      await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) });
      if (up) await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
      await sleep(wait);
    }
    let count = 0;
    const scene = (t, s) => fs.writeFileSync(path.join(ctl, `${t.name}.scene`), `${s} ${++count}`);
    const log = (t) => { try { return fs.readFileSync(path.join(ctl, `${t.name}.log`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).text); } catch { return []; } };
    // proc: 'codex' | 'claude' | 'claude.exe' (the name the process shows; never starts the real program).
    async function tile(proc, first, { reuse } = {}) {
      const id = reuse || await js('addPane(cur).then((p) => p.id)');
      if (!reuse) await sleep(1200);
      const t = { id, name: `t${id}` };
      scene(t, first);
      const bin = path.join(tmp, 'bin', proc);
      fs.mkdirSync(path.dirname(bin), { recursive: true });
      if (!fs.existsSync(bin)) fs.symlinkSync(process.execPath, bin);
      await js(`window.term.write(${id}, ${JSON.stringify(`'${bin}' '${__dirname}/agent.js' '${ctl}' ${t.name}\r`)})`);
      await until(() => fs.existsSync(path.join(ctl, `${t.name}.log`)), 8000);
      return t;
    }
    return { js, cdp, press, tile, scene, log, sleep, until: (fn, ms) => until(fn, ms), close, tmp };
  } catch (e) { await close(); throw e; }
}
module.exports = { start, sleep, until };
