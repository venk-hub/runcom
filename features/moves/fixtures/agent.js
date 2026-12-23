#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Stand-in agent for the K03 tests. It renames itself (default "codex") so Runcom treats the tile as that agent,
// shows what it is told to show, and writes down EVERY byte typed into it. No dependencies.
//   node agent.js <dir> <name> [codex|claude]
// <dir>/<name>.keys   every byte received, as JSON strings, one per line (empty or missing = nothing reached it)
// <dir>/<name>.ready  written once it is listening
// <dir>/<name>.cmd    write a line here to make it act: permission [text] | question [text] | working | done [text]
//                     | error [text] | bell | clear | cli <args…>  (runs the runcom command from inside this tile)
//                     | react  (from now on, report "working" when it receives Enter, so a send to it is confirmed)
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const [dir, name, as = 'codex'] = process.argv.slice(2);
process.title = as;
const f = (ext) => path.join(dir, `${name}.${ext}`);
const out = (s) => process.stdout.write(s);
const osc = (state, extra = '') => out(`\x1b]7501;state=${state}${extra}\x07`);
const msg = (t) => (t ? `:msg=${Buffer.from(t).toString('base64')}` : '');
let reacting = false;
const acts = {
  react() { reacting = true; osc('idle'); },
  permission(t) {
    out(`\x1b[2J\x1b[H\r\n  Would you like to run the following command?\r\n\r\n  $ ${t || 'npm test'}\r\n\r\n\u203a 1. Yes, proceed (y)\r\n  2. Yes, and don't ask again (p)\r\n  3. No (esc)\r\n`);
    osc('blocked', `:kind=permission${msg('permission')}`);
  },
  question(t) { out(`\x1b[2J\x1b[H\r\n${t || 'Bars or lines for the churn chart?'}\r\n\u203a `); osc('blocked', `:kind=question${msg(t || 'question')}`); },
  working() { out('\x1b[2J\x1b[Hworking...\r\n'); osc('working'); },
  done(t) { out(`\r\nDone. ${t || ''}\r\n`); osc('done', msg(t)); },
  error(t) { out(`\r\nError: ${t || 'the build failed'}\r\n`); osc('error', msg(t || 'the build failed')); },
  bell() { out('\x07'); },
  clear() { osc('clear'); out('\x1b[2J\x1b[H'); },
  cli(t) {
    // a JSON array of arguments (so that an argument can hold a newline), else words and "quoted words"
    const args = t.startsWith('[') ? JSON.parse(t) : (t.match(/"[^"]*"|\S+/g) || []).map((a) => a.replace(/^"|"$/g, ''));
    execFile(process.env.GRIDTERM_EXE, [process.env.GRIDTERM_CLI, ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
      (e, so, se) => fs.writeFileSync(f('out'), JSON.stringify({ code: e ? e.code : 0, text: `${so}${se}` })));
  },
};
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on('data', (d) => { const t = d.toString('utf8'); fs.appendFileSync(f('keys'), JSON.stringify(t) + '\n'); if (reacting && t.includes('\r')) setTimeout(() => osc('working'), 200); });
setInterval(() => {
  let line;
  try { line = fs.readFileSync(f('cmd'), 'utf8').trim(); fs.unlinkSync(f('cmd')); } catch { return; }
  const i = line.indexOf(' ');
  const verb = i < 0 ? line : line.slice(0, i);
  if (acts[verb]) acts[verb](i < 0 ? '' : line.slice(i + 1));
}, 100);
fs.writeFileSync(f('ready'), '1');
