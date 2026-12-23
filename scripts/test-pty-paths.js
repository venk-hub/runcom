#!/usr/bin/env node
// A tile holds one terminal while it is open and none once it is closed, however it is closed. A hidden copy of the app
// (temporary folders), and its own open handles counted with lsof. About 20 tiles in all; the Mac has 511 terminals.
//   node scripts/test-pty-paths.js      (needs a patched node-pty: npm run postinstall)
'use strict';
require('./temp-clean');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const appDir = process.env.RUNCOM_APP_DIR || root; // a packaged app's Resources/app, run by the development Electron
const tmp = fs.mkdtempSync('/tmp/gtp-');
const dirs = { ud: path.join(tmp, 'ud'), shim: path.join(tmp, 'shim'), home: path.join(tmp, 'home') };
Object.values(dirs).forEach((d) => fs.mkdirSync(d));
fs.writeFileSync(path.join(dirs.ud, 'notice.json'), JSON.stringify({ version: require('../control').NOTICE.version, acceptedAt: new Date().toISOString() }) + '\n');
const env = {};
for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GRIDTERM_') && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
Object.assign(env, { HOME: dirs.home, GRIDTERM_HIDDEN: '1', GRIDTERM_USER_DATA: dirs.ud, GRIDTERM_SHIM_DIR: dirs.shim, GRIDTERM_PANES: '2', GRIDTERM_FRESH: '1', GRIDTERM_AUTO_CONFIRM: 'no' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 30000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t0 > ms) return v; await sleep(100); } };
let failed = 0;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : `  ${detail}`}`); if (!cond) failed++; };

let child;
let ws;
let nextId = 0;
const waiting = new Map();
const js = (expression) => new Promise((resolve, reject) => {
  const id = ++nextId;
  const t = setTimeout(() => reject(new Error(`no answer from the window: ${expression.slice(0, 80)}`)), 30000);
  waiting.set(id, (j) => { clearTimeout(t); if (j.result.exceptionDetails) reject(new Error(JSON.stringify(j.result.exceptionDetails).slice(0, 300))); else resolve(j.result.result.value); });
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
});

// Terminal handles the app itself holds: either end of a pty, open or revoked.
const held = () => execFileSync('/usr/sbin/lsof', ['-nP', '-p', String(child.pid)], { timeout: 20000 }).toString().split('\n')
  .filter((l) => /\/dev\/ptmx|\/dev\/ttys\d+$|\(revoked\)/.test(l) && /^\S+\s+\d+\s+\S+\s+([3-9]|\d\d+)[urw]?\s/.test(l)).length;
const shells = () => { try { return execFileSync('/usr/bin/pgrep', ['-P', String(child.pid), 'zsh|bash|sh'], { timeout: 10000 }).toString().split('\n').filter(Boolean).map(Number); } catch { return []; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const ready = () => until(async () => { try { return await js('allPanes().length >= 1 && allPanes().every((p) => p.id)'); } catch { return false; } }, 60000);
const open = async (n, more = '') => {
  if (more === 'byCli') { // only tiles a program opened may it close without a question
    const out = path.join(tmp, 'new.txt');
    await js(`window.term.write(1, ${JSON.stringify(`\x15node "$GRIDTERM_CLI" new --count ${n} > ${out} 2>&1; echo done >> ${out}\r`)})`);
    await until(() => fs.existsSync(out) && /done\n$/.test(fs.readFileSync(out, 'utf8')));
    await sleep(1500);
    return fs.readFileSync(out, 'utf8').split('\n').map((l) => Number(l.split(' ')[0])).filter(Boolean);
  }
  const ids = JSON.parse(await js(`(async () => JSON.stringify((await control.new({ from: 1, count: ${n}, ${more} })).ids))()`));
  await sleep(1500);
  return ids;
};

// Opens tiles, shuts them by one path, and counts.
async function row(name, n, shut, more) {
  const before = held();
  const own = new Set(shells());
  const ids = await open(n, more);
  const mine = shells().filter((p) => !own.has(p));
  const during = held();
  await shut(ids);
  await until(() => js(`${JSON.stringify(ids)}.every((i) => !byId.get(i))`), 20000);
  await until(() => held() === before && !mine.some(alive), 8000);
  const after = held();
  check(`${name}: ${n} tiles held ${during - before} while open, ${after - before} after`, ids.length === n && during - before === n && after === before && !mine.some(alive), JSON.stringify({ ids, before, during, after, shellsLeft: mine.filter(alive) }));
}
const each = (ids, expr) => js(`${JSON.stringify(ids)}.forEach((i) => { ${expr} })`);

(async () => {
  child = require('./ux-harness').stopWithMe(spawn(require('./hidden-electron'), ['--remote-debugging-port=0', appDir], { env, stdio: ['ignore', 'pipe', 'pipe'] }));
  const port = await new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('no DevTools port from the hidden instance')), 30000);
    child.stderr.on('data', (d) => { buf += d; const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(buf); if (m) { clearTimeout(t); resolve(Number(m[1])); } });
  });
  const page = await until(() => new Promise((resolve) => http.get(`http://127.0.0.1:${port}/json`, (r) => { let d = ''; r.on('data', (c) => { d += c; }); r.on('end', () => { try { resolve(JSON.parse(d).find((p) => p.type === 'page')); } catch { resolve(null); } }); }).on('error', () => resolve(null))));
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  ws.onmessage = (m) => { const j = JSON.parse(m.data); const w = waiting.get(j.id); if (w) { waiting.delete(j.id); w(j); } };
  await ready();
  await sleep(2000);
  check(`at start: ${await js('allPanes().length')} tiles, ${held()} handles (one each)`, held() === await js('allPanes().length'));

  await row('closed by the person (the tile\'s ✕)', 2, (ids) => each(ids, 'byId.get(i).el.querySelector(".close").click()'));
  await row('runcom close --force', 2, async (ids) => {
    // as a program in tile 1 would, having opened them itself
    const out = path.join(tmp, 'close.txt');
    await js(`window.term.write(1, ${JSON.stringify(`\x15for i in ${ids.join(' ')}; do node "$GRIDTERM_CLI" close $i --force; done > ${out} 2>&1\r`)})`);
  }, 'byCli');
  await row('program exits by itself', 2, (ids) => each(ids, 'window.term.write(i, "\\x15exit\\r")'));
  await row('exits leaving a background job', 2, (ids) => each(ids, 'window.term.write(i, "\\x15sleep 20 >/dev/null 2>&1 &! exit\\r")'));
  await row('closed while the shell ignores hang-up', 2, async (ids) => {
    await each(ids, 'window.term.write(i, "\\x15exec /bin/sh -c \'trap \\"\\" HUP; while :; do sleep 1; done\'\\r")');
    await sleep(2000);
    await each(ids, 'closePane(byId.get(i))');
  });
  await row('tab closed', 2, () => js('closeTab(tabs.find((t) => t.name === "gone"))'), 'tab: "gone"');
  await row('project closed', 2, () => js('closeProject(projects.find((p) => p.name === "gone"))'), 'project: "gone", tab: "t"');

  const before = held();
  await open(2);
  const old = shells();
  await js('setTimeout(() => location.reload(), 100); 1');
  await sleep(3000);
  await ready();
  await until(() => !old.some(alive), 8000);
  await sleep(3000);
  const tiles = await js('allPanes().length');
  check(`window reload: ${before + 2} tiles before, ${tiles} after, ${held()} handles, the old shells gone`, held() === tiles && !old.some(alive), JSON.stringify({ tiles, held: held(), left: old.filter(alive) }));

  // Programs that ignore the hang-up end with their tile (nohup, trap '' HUP, disown).
  const stubborn = () => execFileSync('/bin/ps', ['-axo', 'command='], { timeout: 10000 }).toString().split('\n').filter((l) => /^sleep 9[0-9]\.31$/.test(l.trim())).length;
  const plant = (i, n) => js(`window.term.write(${i}, ${JSON.stringify(`\x15nohup sleep 9${n}.31 >/dev/null 2>&1 &! sh -c 'trap "" HUP TERM; exec sleep 9${n + 1}.31' & \r`)})`);
  const [a] = await open(1);
  await sleep(2000);
  await plant(a, 1);
  await until(() => stubborn() === 2, 8000);
  const planted = stubborn();
  await js(`closePane(byId.get(${a}))`);
  await until(() => stubborn() === 0, 8000);
  check(`closed tile's nohup and HUP-ignoring programs: ${planted} running before, ${stubborn()} after`, planted === 2 && stubborn() === 0);

  // Everything else the app holds, over tiles opened and closed: kqueues (node-pty's exit watch), and output kept for
  // tiles that are gone.
  const queues = () => execFileSync('/usr/sbin/lsof', ['-nP', '-p', String(child.pid)], { timeout: 20000 }).toString().split('\n').filter((l) => /\sKQUEUE\s/.test(l)).length;
  const q0 = queues();
  for (let round = 0; round < 2; round++) {
    const ids = await open(3);
    await sleep(1500);
    await each(ids, 'window.term.write(i, "\\x15yes\\r")');
    await sleep(500);
    await each(ids, 'closePane(byId.get(i))');
    await sleep(3500);
  }
  await until(() => queues() <= q0, 8000);
  check(`6 tiles opened and closed: ${q0} kqueues before, ${queues()} after`, queues() <= q0);
  const kept = await js('[...pending.values()].reduce((n, s) => n + s.length, 0)');
  check(`late output of closed tiles: ${kept} characters kept`, kept === 0);
  const h0 = held();
  await js('(() => { const p = addPane(cur); closePane(cur.panes[cur.panes.length - 1]); return p.then(() => 1); })()');
  await until(() => held() === h0, 8000);
  check(`tile closed before its shell arrived: ${h0} handles before, ${held()} after`, held() === h0);

  const [z] = await open(1);
  await sleep(2000);
  await plant(z, 3);
  await until(() => stubborn() === 2, 8000);
  const last = shells();
  child.kill('SIGTERM');
  await until(() => child.exitCode !== null || child.signalCode !== null, 10000);
  await until(() => !last.some(alive), 8000);
  await until(() => stubborn() === 0, 8000);
  check(`app quit: ${last.length} shells and their stubborn programs, none left (${stubborn()})`, last.length > 0 && !last.some(alive) && stubborn() === 0, JSON.stringify(last.filter(alive)));
})().catch((e) => { console.error(e); failed++; }).finally(async () => {
  try { ws && ws.close(); } catch {}
  if (child && child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await sleep(1500); if (child.exitCode === null) child.kill('SIGKILL'); }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `${failed} check(s) FAILED` : 'all checks passed');
  process.exit(failed ? 1 : 0);
});
