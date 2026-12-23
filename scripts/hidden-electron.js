#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// The Electron that HIDDEN development copies (GRIDTERM_HIDDEN=1) are started with. On macOS it is a second copy of
// Electron.app whose Info.plist says LSUIElement: an agent app never has a Dock icon. main.js hiding itself is too late
// for that: macOS shows the icon at launch, before any JavaScript runs.
//   require('./hidden-electron')     the program to spawn
//   node scripts/hidden-electron.js  prints the folder for ELECTRON_OVERRIDE_DIST_PATH
// The copy is made on first use in node_modules/.cache (shared by every worktree that links node_modules, never committed
// or packaged). The bundle that `npm start` and the builds use is not touched.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const pkg = fs.realpathSync(path.join(__dirname, '..', 'node_modules', 'electron'));
const exe = fs.readFileSync(path.join(pkg, 'path.txt'), 'utf8').trim(); // Electron.app/Contents/MacOS/Electron

function hiddenDist() {
  const version = require(path.join(pkg, 'package.json')).version;
  const dist = path.join(path.dirname(pkg), '.cache', 'electron-hidden', version);
  if (fs.existsSync(path.join(dist, exe))) return dist;
  // Built beside and renamed into place: a half-made or unsigned bundle is never used, also when several runs start at once.
  fs.mkdirSync(path.dirname(dist), { recursive: true });
  const tmp = fs.mkdtempSync(`${dist}.making-`);
  try {
    const app = path.join(tmp, 'Electron.app');
    execFileSync('/bin/cp', ['-cR', path.join(pkg, 'dist', 'Electron.app'), app]);
    execFileSync('/usr/bin/plutil', ['-replace', 'LSUIElement', '-bool', 'true', path.join(app, 'Contents', 'Info.plist')]);
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'pipe' });
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', app], { stdio: 'pipe' });
    try { fs.renameSync(tmp, dist); } catch (err) { if (!fs.existsSync(path.join(dist, exe))) throw err; } // another run was first
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  return dist;
}

// No fallback to the ordinary bundle on a failure: that would be the Dock icon again, unnoticed.
const program = () => (process.platform === 'darwin' ? path.join(hiddenDist(), exe) : require(pkg));

if (require.main === module) console.log(process.platform === 'darwin' ? hiddenDist() : path.join(pkg, 'dist'));
else module.exports = program();
