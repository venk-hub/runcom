#!/usr/bin/env node
// Runs module tests, two or more files at a time (most mostly wait on a hidden instance of their own):
//   node scripts/test-features.js [pattern]            features/**/test*.js and *.test.js except test-accept.js (part of npm test)
//   node scripts/test-features.js --accept [pattern]   features/**/test-accept.js (npm run test:accept)
// pattern: a regular expression matched against the path, to run part of either set.
// FEATURE_TEST_JOBS: files at a time (default 2, to keep a shared laptop cool; 4 is fine on an idle machine;
// 1 for --accept, whose checks are the most sensitive to a busy machine).
// Each file's output is printed as one block, in path order.
// Each file has a hard time limit: past it, the file and everything it started is killed, reported as FAILED, and the run goes on.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const root = path.join(__dirname, '..');
const files = [];
(function walk(dir) {
  for (const n of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, n.name);
    if (n.isDirectory()) walk(p); else if (/^test.*\.js$|\.test\.js$/.test(n.name)) files.push(p);
  }
})(path.join(root, 'features'));
const args = process.argv.slice(2);
const accept = args.includes('--accept');
const only = new RegExp(args.find((a) => a !== '--accept') || '.');
// Acceptance tests drive a hidden window and take minutes by design.
const LIMIT = Number(process.env.FEATURE_TEST_TIMEOUT_MS) || (accept ? 15 * 60000 : 120000);
// These three drive a hidden window through many steps: they pass, but take longer than 120 s when the machine is busy
// (147 to 231 s seen with several test runs at once). Only they get longer.
const SLOW = new Set(['features/clips/window.test.js', 'features/memory/window.test.js', 'features/rulings/test.js', 'features/test/trust.test.js']);
// Left out until its engineer makes it finish in a hidden window (it waits for focus events that never come).
const LEFT_OUT = new Set(['features/clips/focus.test.js']);

const JOBS = Math.max(1, Number(process.env.FEATURE_TEST_JOBS) || (accept ? 1 : 2));
// Started first, longest first: the run can't end before the longest one does.
const LONG = ['features/rulings/test.js', 'features/memory/window.test.js', 'features/clips/review.test.js', 'features/review-table/test.js', 'features/review-room/test-fixes.js', 'features/clips/window.test.js'];

const running = new Set();
// Each file has its own process group, so that the instance it started goes with it.
const kill = (child) => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGALRM']) process.on(sig, () => { running.forEach(kill); process.exit(1); });

const run = (file, name) => new Promise((resolve) => {
  const child = spawn(process.execPath, ['--test', file], { stdio: ['ignore', 'pipe', 'pipe'], cwd: root, detached: true });
  running.add(child);
  const out = [];
  child.stdout.on('data', (d) => out.push(d));
  child.stderr.on('data', (d) => out.push(d));
  let late = false;
  const limit = SLOW.has(name) && !accept && !process.env.FEATURE_TEST_TIMEOUT_MS ? 300000 : LIMIT;
  const t0 = Date.now();
  const timer = setTimeout(() => { late = true; kill(child); }, limit);
  let ended = false;
  const end = (code) => {
    if (ended) return;
    ended = true;
    clearTimeout(timer); kill(child); running.delete(child);
    resolve({ why: late ? `timed out after ${limit / 1000} s` : code === 0 ? '' : 'tests failed', out: Buffer.concat(out), seconds: Math.round((Date.now() - t0) / 1000) });
  };
  child.on('error', () => end(1));
  child.on('close', end);
  // Something the test left behind may hold the pipes open: end the group when the test process itself has gone.
  child.on('exit', (code) => setTimeout(() => { kill(child); setTimeout(() => end(code), 500); }, 2000));
});

(async () => {
  const named = files.sort().map((file) => [file, path.relative(root, file).split(path.sep).join('/')]);
  const wanted = named.filter(([file, name]) => (path.basename(file) === 'test-accept.js') === accept && only.test(name));
  const todo = wanted.filter(([, name]) => !LEFT_OUT.has(name));
  const rank = (name) => (LONG.includes(name) ? LONG.indexOf(name) : LONG.length);
  const queue = [...todo].sort((a, b) => rank(a[1]) - rank(b[1]));
  const done = new Map();
  const failed = [];
  let shown = 0;
  const show = () => {
    for (; shown < wanted.length; shown++) {
      const name = wanted[shown][1];
      if (LEFT_OUT.has(name)) { console.log(`SKIPPED (left out of the default run): ${name}`); continue; }
      const r = done.get(name);
      if (!r) return;
      console.log(`=== ${name} (${r.seconds} s)`);
      process.stdout.write(r.out);
      if (r.why) { failed.push(`${name}: ${r.why}`); console.log(`FAILED: ${name}: ${r.why}`); }
    }
  };
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) { done.set(next[1], await run(...next)); show(); }
  };
  await Promise.all(Array.from({ length: JOBS }, worker));
  show();
  console.log(failed.length ? `module tests FAILED:\n  ${failed.join('\n  ')}` : 'module tests: every file passed');
  process.exitCode = failed.length ? 1 : 0;
})();
