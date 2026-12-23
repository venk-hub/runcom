// Stand-in agent for K01 tests. Usage (inside a test tile): <dir-with-symlink>/codex agent.js <dir> <name>   (run as a child of the shell, never with exec)
// Reads <dir>/<name>.scene (a key of scenes.js), draws it, reports state by OSC 7501, and appends every
// byte it receives to <dir>/<name>.log (one JSON line per chunk). No dependencies.
'use strict';
const fs = require('fs');
const path = require('path');
const scenes = require('./scenes');
const [dir, name] = process.argv.slice(2);
const sceneFile = path.join(dir, `${name}.scene`);
const log = path.join(dir, `${name}.log`);
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const report = (state, o = {}) => process.stdout.write(`\x1b]7501;state=${state}${o.kind ? `:kind=${o.kind}` : ''}${o.msg ? `:msg=${b64(o.msg)}` : ''}\x07`);
let shown = '', cur = null;
function show(key) {
  cur = scenes[key];
  if (!cur) { process.stdout.write(`NO SCENE ${key}\r\n`); return; }
  process.stdout.write('\x1b[2J\x1b[3J\x1b[H' + cur.lines.join('\r\n').replace('{ROOT}', process.cwd()) + '\r\n');
  if (cur.bell !== undefined) process.stdout.write(`\x1b]9;${cur.bell}\x07`);
  else if (cur.state) report(cur.state, cur);
}
// The test changes the scene by writing the file ("<sceneKey> <anything>"): a new content redraws.
function poll() {
  let s = '';
  try { s = fs.readFileSync(sceneFile, 'utf8').trim(); } catch { return; }
  if (s && s !== shown) { shown = s; show(s.split(' ')[0]); }
}
fs.writeFileSync(log, '');
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on('data', (d) => {
  const text = d.toString('utf8');
  // the terminal's own replies (cursor position, focus, protocol query) are not keys from a person
  if (/^\x1b(\[[\d;?]*[RcnIO]|\]7501;)/.test(text)) return;
  fs.appendFileSync(log, JSON.stringify({ at: Date.now(), text }) + '\n');
  // scene.on: { key: nextScene }, scene.stay: true = the key changes nothing (still blocked)
  if (cur && cur.stay) return;
  const next = cur && cur.on && cur.on[text];
  if (next) show(next);
  else if (cur && cur.state === 'blocked') { process.stdout.write('\x1b[2J\x1bHanswered\r\n'); report('working'); }
});
poll();
setInterval(poll, 100);
