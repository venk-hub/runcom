#!/usr/bin/env node
// The terminal leak tests against a PACKAGED app: what ships, not what is in node_modules here (the two once differed).
//   node scripts/test-pty-packaged.js [Runcom.app] [--leak-only]
// The leak test runs the app's own executable as Node (no window). The per-path test runs the app's files with the
// development Electron, hidden: a packaged Runcom ignores GRIDTERM_HIDDEN.
'use strict';
const path = require('path');
const { execFileSync } = require('child_process');

const args = process.argv.slice(2);
const app = path.resolve(args.find((a) => !a.startsWith('--')) || path.join(__dirname, '..', 'dist', 'Runcom-darwin-arm64', 'Runcom.app'));
const files = path.join(app, 'Contents', 'Resources', 'app');
const exe = path.join(app, 'Contents', 'MacOS', path.basename(app, '.app'));
try {
  execFileSync(exe, [path.join(__dirname, 'test-pty-leak.js')], { stdio: 'inherit', timeout: 60000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', RUNCOM_NODE_PTY: path.join(files, 'node_modules', 'node-pty') } });
  if (!args.includes('--leak-only')) execFileSync(process.execPath, [path.join(__dirname, 'test-pty-paths.js')], { stdio: 'inherit', timeout: 300000, env: { ...process.env, RUNCOM_APP_DIR: files } });
} catch { process.exit(1); }
