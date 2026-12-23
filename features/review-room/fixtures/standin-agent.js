#!/usr/bin/env node
// Stand-in for a coding agent in a tile. Raw mode: every byte that reaches it is appended to <log> as one JSON line,
// so a test can prove what was typed and that Enter (\r) never arrived.
//   node standin-agent.js <log> [idle|working|blocked|done] [--quiet-exit]
// State is reported the way agents do it (OSC 7501). "blocked" also shows a question. Ctrl-D or "q\x04" ends it.
'use strict';
const fs = require('fs');
const [log, state = 'idle'] = process.argv.slice(2);
const report = (s, extra = '') => process.stdout.write(`\x1b]7501;state=${s}${extra}\x07`);
fs.writeFileSync(log, '');
process.stdin.setRawMode(true);
process.stdin.resume();
if (state === 'blocked') {
  process.stdout.write('Allow this edit to config.js?\r\n  1. Yes\r\n  2. No\r\n');
  report('blocked', ':kind=permission');
} else {
  if (state === 'done') process.stdout.write('Result: forecast is ready.\r\n');
  process.stdout.write('stand-in ready\r\n> ');
  report(state);
}
process.stdin.on('data', (d) => {
  fs.appendFileSync(log, JSON.stringify(d.toString('utf8')) + '\n');
  if (d.includes(4)) process.exit(0);
  process.stdout.write(d.toString('utf8').replace(/\r/g, '\r\n> '));
});
