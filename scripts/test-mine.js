#!/usr/bin/env node
// An engineer's quick run: the core tests, then only one module's test files and the shared API tests.
//   npm run test:mine                  the modules changed against `next` (committed or not)
//   npm run test:mine -- <module>...   these modules
// The whole suite stays `npm test`, and is run before a merge.
'use strict';
const path = require('path');
const fs = require('fs');
const { spawnSync, execFileSync } = require('child_process');
const root = path.join(__dirname, '..');
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);

let modules = process.argv.slice(2);
if (!modules.length) {
  const base = git('merge-base', 'HEAD', 'next')[0];
  const changed = [...git('diff', '--name-only', base), ...git('ls-files', '--others', '--exclude-standard')];
  const of = (f) => (/^features\/([^/]+)\//.exec(f) || [])[1];
  modules = [...new Set(changed.map(of).filter((m) => m && m !== 'test'))];
  const shared = changed.filter((f) => !of(f) || of(f) === 'test');
  if (shared.length) console.log(`NOTE: shared or core files changed (${shared.slice(0, 5).join(', ')}${shared.length > 5 ? ', …' : ''}): only the full \`npm test\` covers them.`);
}
const unknown = modules.filter((m) => !fs.existsSync(path.join(root, 'features', m)));
if (unknown.length) { console.error(`test:mine: no such module: ${unknown.join(', ')}`); process.exit(2); }
console.log(`test:mine: core, shared API, ${modules.length ? modules.join(', ') : '(no module changed)'}`);
const step = (cmd, args) => spawnSync(cmd, args, { cwd: root, stdio: 'inherit' }).status === 0;
const core = step('npm', ['run', '--silent', 'test:core']);
const names = modules.map((m) => `${m}/`).concat('test/api.*\\.test\\.js$');
const mods = step(process.execPath, ['scripts/test-features.js', `^features/(${names.join('|')})`]);
console.log(`test:mine: core ${core ? 'passed' : 'FAILED'}, modules ${mods ? 'passed' : 'FAILED'}`);
process.exit(core && mods ? 0 : 1);
