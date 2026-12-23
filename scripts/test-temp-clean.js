// Test runs leave no folders behind: ending normally, failing, or stopped. And every test file that makes one is covered.
'use strict';
require('./temp-clean');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const run = (end, dir) => new Promise((resolve) => {
  const code = `require(${JSON.stringify(path.join(__dirname, 'temp-clean'))}); const fs = require('fs'), path = require('path');
    for (let i = 0; i < 3; i++) fs.writeFileSync(path.join(fs.mkdtempSync(path.join(${JSON.stringify(dir)}, 't-')), 'f'), 'x');
    process.stdout.write('made'); ${end}`;
  const c = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 });
  c.stdout.on('data', () => { if (end.includes('setInterval')) c.kill('SIGTERM'); });
  c.on('exit', resolve);
});

test('folders a test makes are gone when it ends, fails or is stopped', async () => {
  for (const end of ['', 'process.exit(1);', 'throw new Error("boom");', 'setInterval(() => {}, 1000);']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-tc-'));
    await run(end, dir);
    assert.strictEqual(fs.readdirSync(dir).length, 0, `left behind after: ${end || 'a normal end'}`);
  }
});

test('every test file that makes temporary folders requires temp-clean', () => {
  const root = path.join(__dirname, '..');
  const files = [...fs.readdirSync(__dirname).map((f) => path.join(__dirname, f)),
    ...fs.readdirSync(path.join(root, 'features'), { recursive: true }).map((f) => path.join(root, 'features', f))]
    .filter((f) => /(^|\/)(test[^/]*|ux-harness|selftest)\.js$/.test(f));
  const bare = files.filter((f) => { const s = fs.readFileSync(f, 'utf8'); return /mkdtemp/.test(s) && !/require\('[^']*temp-clean'\)/.test(s); });
  assert.deepStrictEqual(bare.map((f) => path.relative(root, f)), []);
});
