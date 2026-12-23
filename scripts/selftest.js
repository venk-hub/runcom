#!/usr/bin/env node
// Runs Runcom's built-in selftest (opens 4 shells and checks each answers) with a time limit.
//   node scripts/selftest.js                       the development app (electron .)
//   node scripts/selftest.js --app path/Runcom.app   a packaged app
//   add --rosetta to run an x64 app under Rosetta on Apple Silicon; --timeout <seconds> (default 60)
// Uses a throwaway GRIDTERM_USER_DATA, scrubs GRIDTERM_* variables inherited from a Runcom pane,
// and fails on timeout (the app's own selftest has none) or if any pane did not answer.
'use strict';
require('./temp-clean');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const appPath = opt('--app');
const timeoutMs = Number(opt('--timeout') || 60) * 1000;
const rosetta = args.includes('--rosetta');

const root = path.join(__dirname, '..');
const exe = appPath ? path.join(path.resolve(appPath), 'Contents', 'MacOS', require(path.join(__dirname, '..', 'package.json')).productName) : require('./hidden-electron');
const exeArgs = appPath ? ['--selftest'] : [root, '--selftest'];
const [cmd, cmdArgs] = rosetta ? ['arch', ['-x86_64', exe, ...exeArgs]] : [exe, exeArgs];

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'runcom-selftest-'));
const env = {};
for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GRIDTERM_') && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
env.GRIDTERM_USER_DATA = data;
env.GRIDTERM_HIDDEN = '1'; // a development copy never shows a window or takes focus (a packaged app ignores this: the selftest is always hidden)
env.GRIDTERM_SHIM_DIR = path.join(data, 'shim'); // a development copy then writes launchers there, never into ~/.local/bin (a selftest installs none at all)

let out = '';
const child = spawn(cmd, cmdArgs, { env, stdio: ['ignore', 'pipe', 'pipe'] });
child.stdout.on('data', (d) => { out += d; });
child.stderr.on('data', (d) => { out += d; });
const timer = setTimeout(() => { console.error(`SELFTEST TIMEOUT after ${timeoutMs / 1000}s`); child.kill('SIGKILL'); }, timeoutMs);
child.on('exit', (code, signal) => {
  clearTimeout(timer);
  fs.rmSync(data, { recursive: true, force: true });
  const line = out.split('\n').find((l) => l.startsWith('SELFTEST '));
  console.log(line || out.trim().split('\n').slice(-5).join('\n'));
  let ok = false;
  try { const r = JSON.parse(line.slice(9)); ok = Object.keys(r).length > 0 && Object.values(r).every((v) => v === true /* 1.1 prints true, newer builds {ok} */ || (v && v.ok === true)); } catch { /* no result line */ }
  if (code !== 0 || !ok) { console.error(`selftest FAILED (exit ${code}${signal ? ', ' + signal : ''})`); process.exit(1); }
  console.log('selftest passed');
});
