#!/usr/bin/env node
// One copy per data folder (main.js, "One copy at a time"): hidden instances only (GRIDTERM_HIDDEN=1, temporary data and shim
// folders, no window, no UI automation). Stops only the processes it started.
//   node scripts/test-instance.js        (npm run test:instance)     about 30 s
'use strict';
require('./temp-clean');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
const electron = require('./hidden-electron');
const tmp = fs.mkdtempSync('/tmp/gti-');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  ${detail}`}`); if (!ok) failed++; };
const procs = new Set();
const baseEnv = () => { const e = {}; for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GRIDTERM_') && k !== 'ELECTRON_RUN_AS_NODE') e[k] = v; return e; };
function dirs(name) { const d = { ud: path.join(tmp, name, 'ud'), shim: path.join(tmp, name, 'shim'), home: path.join(tmp, name, 'home') }; Object.values(d).forEach((x) => fs.mkdirSync(x, { recursive: true })); return d; }
function launch(d) {
  const env = Object.assign(baseEnv(), { HOME: d.home, GRIDTERM_HIDDEN: '1', GRIDTERM_USER_DATA: d.ud, GRIDTERM_SHIM_DIR: d.shim, GRIDTERM_PANES: '1', GRIDTERM_FRESH: '1', GRIDTERM_AUTO_CONFIRM: 'no' });
  const c = spawn(electron, [root], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const r = { c, out: '', exited: null };
  c.stdout.on('data', (x) => { r.out += x; }); c.stderr.on('data', (x) => { r.out += x; });
  c.on('exit', (code) => { r.exited = code; procs.delete(c); });
  procs.add(c);
  return r;
}
const socks = (d) => fs.readdirSync(d.ud).filter((f) => /^control-\d+\.sock$/.test(f));
async function until(fn, ms = 25000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(150); } return false; }
const stop = async (r) => { if (r.exited === null) { r.c.kill('SIGTERM'); await until(() => r.exited !== null, 15000); if (r.exited === null) r.c.kill('SIGKILL'); } };

(async () => {
  // 1. a second copy on the same data folder does not start; the first keeps running
  const A = dirs('a');
  const a1 = launch(A);
  check('the first copy starts and opens its control socket', await until(() => socks(A).length === 1));
  const sockBefore = socks(A)[0];
  const a2 = launch(A);
  check('a second copy on the SAME data folder exits at once', await until(() => a2.exited !== null, 15000), a2.out.slice(-300));
  check('it said why (SECOND-INSTANCE)', /SECOND-INSTANCE exiting/.test(a2.out), a2.out.slice(-300));
  await sleep(800);
  check('the first copy is still running, was told, and kept its own socket', a1.exited === null && /SECOND-INSTANCE refused/.test(a1.out) && socks(A).length === 1 && socks(A)[0] === sockBefore, `${a1.exited} ${socks(A)}`);

  // 2. a copy with its own data folder is not affected (all tests and hidden runs)
  const B = dirs('b');
  const b1 = launch(B);
  check('a copy with a DIFFERENT data folder starts next to it', await until(() => socks(B).length === 1) && b1.exited === null && a1.exited === null, b1.out.slice(-300));
  await stop(b1);

  // 3. after the first copy quits, the folder is free again
  await stop(a1);
  check('the first copy quit', a1.exited !== null);
  const a3 = launch(A);
  check('after that, a copy starts on the same folder again', await until(() => socks(A).length >= 1) && a3.exited === null, a3.out.slice(-300));
  await stop(a3);

  // 4. a copy that predates the lock (GridTerm 1.2: no lock, only a live control socket) is detected
  const C = dirs('c');
  const fake = path.join(C.ud, 'control-99999.sock');
  const server = net.createServer((s) => s.end()); await new Promise((r) => server.listen(fake, r));
  const c1 = launch(C);
  check('a live control socket of an older copy: the new copy exits and says why', await until(() => c1.exited !== null, 15000) && /OTHER-COPY-RUNNING/.test(c1.out), c1.out.slice(-300));
  check('it started nothing (no control socket of its own)', !fs.readdirSync(C.ud).some((f) => /^control-\d+\.sock$/.test(f) && f !== 'control-99999.sock'));
  server.close(); try { fs.unlinkSync(fake); } catch {}

  // 5. a stale socket (nobody listening: the old copy crashed) does not block
  const D = dirs('d');
  const stale = net.createServer(); await new Promise((r) => stale.listen(path.join(D.ud, 'control-88888.sock'), r)); stale.close(); // the file stays; nobody listens
  const d1 = launch(D);
  check('a stale socket file does not block the start', await until(() => socks(D).some((f) => f !== 'control-88888.sock')) && d1.exited === null, d1.out.slice(-300));
  await stop(d1);
})().catch((e) => { failed++; console.error('TEST ERROR', e && e.stack ? e.stack : e); }).finally(async () => {
  for (const c of procs) { try { c.kill('SIGKILL'); } catch {} }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `\n${failed} check(s) FAILED` : '\nall instance checks passed');
  process.exit(failed ? 1 : 0);
});
