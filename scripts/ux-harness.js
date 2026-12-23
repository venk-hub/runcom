// Runs a development copy of Runcom HIDDEN (GRIDTERM_HIDDEN=1, temporary user-data and launcher folders, never shown,
// never focused) with a piece of JavaScript run in its window, and gives back what the script returned (and, if asked,
// a screenshot of the hidden window). Used by scripts/test-ux.js. No UI automation, nothing is clicked on a real screen.
//   const r = await runApp({ profile: 'fresh' | 'existing', appearance: 'void', js: 'async code that returns a JSON-able value', shot: '/path.png', session: {…} })
'use strict';
require('./temp-clean');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');

// An existing profile = one that has a saved session (so no welcome card) and has used the app before.
function existingSession(root) {
  return { v: 2, windows: [{ v: 2, active: 0, tabs: [{ name: 'proj', auto: false, cols: 0, focused: 0, panes: [{ jid: 'p2f0e59745', cwd: root, accent: 0, name: '', cmd: '' }] }],
    projects: [{ name: 'proj', root, accent: 1, tabs: [0], active: 0 }], activeProject: 0 }] };
}

// notice: true stores the first-launch notice as accepted (as a click does), so commands from panes reach the questions these
// tests are about; false leaves it unaccepted (the notice then appears before the first agent drives a pane).
function runApp({ profile = 'fresh', appearance = 'void', js, shot, root, delay = 9000, timeout = 40000, env: extraEnv = {}, notice = true } = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'gtux-ud-'));
  const shim = fs.mkdtempSync(path.join(os.tmpdir(), 'gtux-shim-'));
  const folder = root || fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gtux-proj-')));
  if (profile === 'existing') fs.writeFileSync(path.join(data, 'session.json'), JSON.stringify(existingSession(folder)));
  if (notice) fs.writeFileSync(path.join(data, 'notice.json'), JSON.stringify({ version: require(path.join(ROOT, 'control.js')).NOTICE.version, acceptedAt: new Date().toISOString() }) + '\n');
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GRIDTERM_') && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  Object.assign(env, { GRIDTERM_HIDDEN: '1', GRIDTERM_USER_DATA: data, GRIDTERM_SHIM_DIR: shim, GRIDTERM_APPEARANCE: appearance,
    GRIDTERM_SHOT: shot || path.join(data, 'unused.png'), GRIDTERM_SHOT_DELAY: String(delay), GRIDTERM_JS: js, ...extraEnv });
  const exe = require('./hidden-electron');
  return new Promise((resolve) => {
    let out = '';
    const child = stopWithMe(spawn(exe, [ROOT], { env, stdio: ['ignore', 'pipe', 'pipe'] }));
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    let finished = false;
    const done = (why) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      const line = out.split('\n').find((l) => l.startsWith('JS ') || l.startsWith('JSERR '));
      let value;
      try { if (line && line.startsWith('JS ')) value = JSON.parse(line.slice(3)); } catch { value = line.slice(3); }
      const result = { ok: !!line && line.startsWith('JS '), value, error: line && line.startsWith('JSERR ') ? line.slice(6) : (line ? '' : `no result (${why})`), log: out.slice(-1500), out, folder };
      const clean = () => {
        for (const d of [data, shim, ...(root ? [] : [folder])]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
        resolve(result);
      };
      if (hasExited(child)) return clean();
      child.once('exit', () => setTimeout(clean, 300));
      const hard = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 4000);
      child.once('exit', () => clearTimeout(hard)); // left running, it keeps the test process open 4 s for nothing
      try { child.kill('SIGTERM'); } catch {}
    };
    const timer = setTimeout(() => done('timeout'), timeout);
    child.on('exit', () => done('exit'));
    // the app quits itself after the screenshot delay; as soon as the script's result is printed we have what we need
    // unless a screenshot is wanted
    if (!shot) child.stdout.on('data', () => { if (/^JS /m.test(out)) setTimeout(() => done('result'), 300); });
  });
}

// A child killed by a signal has no exit code, only a signal: waiting for another 'exit' from it would hang.
const hasExited = (child) => child.exitCode !== null || child.signalCode !== null;

// Every hidden instance a test starts is stopped by its own PID if the test process ends first (a failure that skips the
// close, process.exit, a signal). A test process killed outright runs nothing: main.js quits an instance that lost its parent.
const mine = new Set();
const stopMine = () => { for (const c of mine) if (!hasExited(c)) { try { c.kill('SIGKILL'); } catch {} } };
process.on('exit', stopMine);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { stopMine(); process.kill(process.pid, sig); });
function stopWithMe(child) { mine.add(child); child.once('exit', () => mine.delete(child)); return child; }

module.exports = { runApp, existingSession, hasExited, stopWithMe };
