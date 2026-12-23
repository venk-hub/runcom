#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Stand-in agent or program for K09 tests. No dependencies, no network.
// Run it through a link to node named "claude" or "codex" (see stage.js) so Runcom sees that agent in the tile.
//   <link> stand.js <scene> <logfile>
// Every byte typed into the tile is appended to <logfile> as a JSON string per chunk, after a first line "ready".
// Scenes:
//   idle      reports done, shows an input line; on Enter reports working
//   working   reports working
//   question  Claude-style permission question, reports blocked:permission
//   trust     start-up trust prompt, reports NOTHING (only the screen shows it)
//   trustcx   the same for Codex ("Trust this folder?"), reports nothing
//   failed    reports error
//   unknown   reports blocked, but the screen shows nothing Runcom can read as a question
//   titled    sets its own window title to "claude-pricing" (S-K09-4)
//   silent    an input line, never reports (send answers "unreported")
//   deaf      reports done once and never reacts to Enter (send answers "unconfirmed")
//   cooked    terminal left in line mode: a line over 1000 bytes is refused by Runcom (the bar's "Could not send")
'use strict';
const fs = require('fs');
const [scene = 'idle', log] = process.argv.slice(2);
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const state = (s, msg, extra = '') => process.stdout.write(`\x1b]7501;state=${s}${extra}${msg ? `:msg=${b64(msg)}` : ''}\x07`);
const out = (s) => process.stdout.write(s.replace(/\n/g, '\r\n'));
if (process.stdin.isTTY && scene !== 'cooked') process.stdin.setRawMode(true); // cooked: left in line mode
process.stdin.on('data', (d) => {
  const s = d.toString('utf8');
  if (log) fs.appendFileSync(log, JSON.stringify(s) + '\n');
  if (s === '\x03') process.exit(0);
  // echo like an input box; Enter = the "message was taken"
  if (scene === 'idle') { if (s.includes('\r')) { out('\n'); state('working', 'on it'); out('> '); } else out(s.replace(/\x1b\[20[01]~/g, '')); }
});
const scenes = {
  idle: () => { out('Stand-in agent. Result: the draft is ready.\n> '); state('done', 'the draft is ready'); },
  working: () => { out('Working on the schema...\n'); state('working', 'reading the schema'); },
  question: () => { out('Bash command\n  npm run deploy\n\nDo you want to proceed?\n> 1. Yes\n  2. No, and tell Claude what to do differently (esc)\n'); state('blocked', 'Do you want to run npm run deploy?', ':kind=permission'); },
  trust: () => out('Do you trust the files in this folder?\n> 1. Yes, proceed\n  2. No, exit\n'),
  trustcx: () => out('Trust this folder?\n> Yes\n  No\n'),
  failed: () => { out('Error: build failed\n'); state('error', 'build failed'); },
  silent: () => out('> '),
  unknown: () => { out('Pick one of these:\n  (a) left\n  (b) right\n'); state('blocked', 'choose one'); },
  titled: () => { process.stdout.write('\x1b]0;claude-pricing\x07'); out('> '); state('done', 'claude-pricing'); },
  deaf: () => { out('> '); state('done', 'finished'); },
  cooked: () => { out('> '); state('done', 'finished'); },
};
if (!scenes[scene]) { console.error(`no scene ${scene}`); process.exit(2); }
scenes[scene]();
if (log) fs.writeFileSync(log, '"ready"\n');
setInterval(() => {}, 1000);
