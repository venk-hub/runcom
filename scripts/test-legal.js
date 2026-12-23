#!/usr/bin/env node
// Hidden-window check of the first-launch notice and Help > Legal: node scripts/test-legal.js
//  1. the built-in selftest (hidden) reports "legal": the Help > Legal menu has every item and every file it opens exists;
//  2. a hidden instance with NO test answer set: an agent command from a pane (runcom read) makes the notice appear in the
//     page; its text and its one button are the ones in control.js; Escape does not accept and the command fails; clicking
//     "I understand" accepts, the command then works, and the answer is stored with the text version.
//     A refusal is held: the next command fails at once and raises nothing; after the hold (shortened by GRIDTERM_NOTICE_HOLD_MS) the notice comes back.
// Everything runs hidden (GRIDTERM_HIDDEN=1, temporary HOME, user-data and launcher folders): no window, nothing of the person's.
'use strict';
require('./temp-clean');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const electron = require('./hidden-electron');
const control = require('../control');

const APP = path.join(__dirname, '..');
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'gt-legal-'));
const D = { home: `${root}/home`, ud: `${root}/ud`, shim: `${root}/shim`, t: `${root}/t` };
Object.values(D).forEach((d) => fs.mkdirSync(d, { recursive: true }));
let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail !== undefined ? `   <- ${String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 400)}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 30000) { const end = Date.now() + ms; let last; while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(150); } throw new Error(`timed out: ${what}${last instanceof Error ? ` (${last.message})` : ''}`); }
const env = (extra = {}) => ({ HOME: D.home, USER: process.env.USER || 'x', SHELL: '/bin/zsh', LANG: 'en_US.UTF-8', TMPDIR: os.tmpdir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin', GRIDTERM_HIDDEN: '1', GRIDTERM_USER_DATA: D.ud, GRIDTERM_SHIM_DIR: D.shim, ...extra });
async function page(port, expr) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const t = list.find((p) => p.type === 'page' && p.url.includes('index.html'));
  if (!t) throw new Error('no page yet');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
  const m = await new Promise((r) => ws.addEventListener('message', (e) => { const d = JSON.parse(e.data); if (d.id === 1) r(d); }));
  ws.close();
  if (m.result.exceptionDetails) throw new Error('page error');
  return m.result.result.value;
}

(async () => {
  let proc;
  try {
    console.log('--- Help > Legal (the selftest, hidden)');
    const st = spawnSync(process.execPath, [path.join(__dirname, 'selftest.js'), '--timeout', '90'], { encoding: 'utf8', env: { ...process.env } });
    const line = (st.stdout.split('\n').find((l) => l.startsWith('SELFTEST ')) || 'SELFTEST {}').slice(9);
    let r = {}; try { r = JSON.parse(line); } catch {}
    check('selftest: Help > Legal has Legal notice, Licence, Third-party notices, Privacy, Security policy and "Show the first-launch notice again", and the files they open exist', r.legal && r.legal.ok === true, r.legal || st.stdout.slice(-300));
    check('the whole selftest passed', st.status === 0, st.stdout.slice(-200) + st.stderr.slice(-200));

    console.log('--- the notice in a hidden window (no test answer set)');
    const port = 9300 + Math.floor(Math.random() * 600);
    proc = spawn(electron, [APP, `--remote-debugging-port=${port}`], { env: env({ GRIDTERM_NOTICE_HOLD_MS: '5000' }), stdio: ['ignore', fs.openSync(`${root}/app.log`, 'w'), fs.openSync(`${root}/app.log`, 'a')] });
    await until('a pane', async () => (await page(port, 'allPanes().filter((p) => p.id && p.alive).length')) >= 1, 40000);
    await sleep(1500);
    const id = await page(port, '(allPanes().find((p) => p.alive) || {}).id');
    const typeIn = (t) => page(port, `window.term.write(${id}, ${JSON.stringify(t)})`);
    const overlay = () => page(port, `(() => { const o = document.getElementById('notice-overlay'); return o ? { h: o.querySelector('h2').textContent, text: o.querySelector('#notice-text').textContent, link: o.querySelector('#notice-link').textContent, buttons: o.querySelectorAll('button').length, ok: o.querySelector('#notice-ok').textContent } : null; })()`);
    check('before any agent command: no notice on screen (a person using it as a terminal is never asked)', (await overlay()) === null);
    await typeIn(`runcom read ${id} --lines 1 > ${D.t}/r1.txt 2>&1 &\r`);
    const o = await until('the notice', overlay);
    const N = control.NOTICE;
    check('the notice shows the title, the text, the link and ONE button "I understand"', o.h === N.title && o.text === N.text && o.link === N.link && o.buttons === 1 && o.ok === 'I understand', o);
    check('the notice text is at most 60 words', o.text.trim().split(/\s+/).length <= 60);
    await page(port, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1`);
    await until('the command to be refused', () => fs.existsSync(`${D.t}/r1.txt`) && /first-launch notice/.test(fs.readFileSync(`${D.t}/r1.txt`, 'utf8')));
    check('Escape closes the notice and the agent command fails with the notice message', (await overlay()) === null && !fs.existsSync(`${D.ud}/notice.json`), fs.readFileSync(`${D.t}/r1.txt`, 'utf8'));
    // A declined notice is held (5 s here, a minute in the app): the next command fails at once and the window is left alone.
    await typeIn(`runcom read ${id} --lines 1 > ${D.t}/rh.txt 2>&1 &\r`);
    await until('the held command to fail', () => fs.existsSync(`${D.t}/rh.txt`) && /declined/.test(fs.readFileSync(`${D.t}/rh.txt`, 'utf8')));
    const held = fs.readFileSync(`${D.t}/rh.txt`, 'utf8');
    check('after a refusal the next command fails at once, saying it was declined, for how long, and Help > Legal; no notice is raised', (await overlay()) === null && /more seconds?/.test(held) && /Help > Legal > Show the first-launch notice again/.test(held), held.slice(0, 300));
    await sleep(5500);
    await typeIn(`runcom read ${id} --lines 1 > ${D.t}/r2.txt 2>&1 &\r`);
    await until('the notice again', overlay);
    await page(port, `document.getElementById('notice-ok').click(); 1`);
    await until('the command to work', () => fs.existsSync(`${D.t}/r2.txt`) && fs.readFileSync(`${D.t}/r2.txt`, 'utf8').length > 0);
    const r2 = fs.readFileSync(`${D.t}/r2.txt`, 'utf8');
    const stored = JSON.parse(fs.readFileSync(`${D.ud}/notice.json`, 'utf8'));
    check('"I understand": the command works and the answer is stored with the text version', !/notice/.test(r2) && stored.version === N.version, [r2.slice(0, 120), stored]);
    await typeIn(`runcom read ${id} --lines 1 > ${D.t}/r3.txt 2>&1 &\r`);
    await until('the third command', () => fs.existsSync(`${D.t}/r3.txt`) && fs.readFileSync(`${D.t}/r3.txt`, 'utf8').length > 0);
    check('asked once: the next agent command goes straight through', (await overlay()) === null && !/notice/.test(fs.readFileSync(`${D.t}/r3.txt`, 'utf8')));
  } catch (e) { failed++; console.error('TEST ERROR:', e && e.stack ? e.stack : e); }
  finally {
    if (proc) { try { process.kill(proc.pid, 'SIGTERM'); } catch {} await sleep(1500); try { process.kill(proc.pid, 'SIGKILL'); } catch {} }
    fs.rmSync(root, { recursive: true, force: true });
    console.log(failed ? `${failed} check(s) FAILED` : 'all legal checks passed');
    process.exit(failed ? 1 : 0);
  }
})();
