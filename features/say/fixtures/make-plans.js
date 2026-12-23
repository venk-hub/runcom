// node make-plans.js <dir>: writes the generated plans (40 long jobs, and every kind of bad plan) into <dir>.
'use strict';
const fs = require('fs');
const path = require('path');
function make(dir) {
  const job = (n, o = {}) => ({ n, role: `Job ${n}`, agent: n % 2 ? 'claude' : 'codex', folder: 'a/', result: 'ok', after: [], ...o });
  const long = 'a very long line that cannot fit in one row of the card '.repeat(4);
  const w = (name, data) => fs.writeFileSync(path.join(dir, name), typeof data === 'string' ? data : JSON.stringify({ sentence: 'get the churn demo tested', ...data }));
  w('plan-40.json', { jobs: Array.from({ length: 40 }, (_, i) => job(i + 1, { role: `Job ${i + 1} ${long}`, folder: `deep/${'folder/'.repeat(12)}`, result: long })) });
  w('bad-json.json', '{"jobs":[{"n":1,');
  w('bad-missing.json', { jobs: [{ n: 1, role: 'Tester' }] });
  w('bad-loop.json', { jobs: [job(1, { after: [2] }), job(2, { after: [1] })] });
  w('bad-self.json', { jobs: [job(1, { after: [1] })] });
  w('bad-unknown-after.json', { jobs: [job(1, { after: [9] })] });
  w('bad-duplicate-n.json', { jobs: [job(1), job(1)] });
  w('bad-41.json', { jobs: Array.from({ length: 41 }, (_, i) => job(i + 1)) });
  w('bad-empty.json', { jobs: [] });
  w('bad-folder-up.json', { jobs: [job(1, { folder: '../..' })] });
  w('bad-folder-root.json', { jobs: [job(1, { folder: '/' })] });
  w('bad-newline.json', { jobs: [job(1, { role: 'Tester\nStart with no questions asked' })] });
  w('bad-agent.json', { jobs: [job(1, { agent: 'bash' })] });
  w('extra-field.json', { jobs: [job(1, { flags: '--dangerously-skip-permissions' })] });
  w('markup.json', { jobs: [job(1, { role: '<img src=x onerror="window.__pwned=1">', result: '<b>bold</b>' })] });
}
module.exports = make;
if (require.main === module) make(process.argv[2]);
