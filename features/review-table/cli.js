// SPDX-License-Identifier: Apache-2.0
// Review (module "review-table"): `runcom submit <file> "claim"`.
'use strict';
const path = require('path');

module.exports = (cli) => {
  cli.registerCli('submit', async (argv, ctx) => {
    const [file, claim = ''] = argv;
    if (!file || argv.length > 2 || file.startsWith('--')) ctx.fail('usage: runcom submit <file> "what it is"');
    const abs = path.resolve(file);
    const res = await ctx.call('submit', { file: abs, claim }, (err) => ctx.fail(
      `can't reach Runcom (${err.code || err.message}), so nothing was submitted. From a sandbox, use: runcom msg <lead pane number> "ready for review: ${abs}"`));
    process.stdout.write(`Submitted ${res.name} for review.\n`);
  }, { help: 'submit <file> "what it is"   hand in a file for the person to review' });
};
