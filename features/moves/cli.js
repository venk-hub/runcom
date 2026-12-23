// SPDX-License-Identifier: Apache-2.0
'use strict';

module.exports = (cli) => {
  cli.registerCli('foryou', async (argv, ctx) => {
    const words = [...argv];
    const action = words.shift();
    if (action === 'list') {
      const result = await ctx.call('list', {});
      for (const x of (result.entries || []).filter((e) => e.status === 'open')) process.stdout.write(`${x.id}\t${x.title}\t${x.minutes} min\tunblocks ${x.frees} agent${x.frees === 1 ? '' : 's'}\tfrom tile #${x.addedBy}${x.urgent ? '\turgent' : ''}\n`);
      return;
    }
    if (action === 'done') {
      if (!words[0]) return ctx.fail('usage: runcom foryou done <id>');
      await ctx.call('done', { id: words[0] });
      process.stdout.write('Marked done.\n');
      return;
    }
    if (action !== 'add' || !words.length) return ctx.fail('usage: runcom foryou add "<text>" --minutes n --frees n [--pane p]');
    const title = words.shift();
    const opts = {};
    while (words.length) {
      const key = words.shift();
      if (key === '--urgent') { opts.urgent = true; continue; }
      if (!['--minutes', '--frees', '--pane'].includes(key) || !words.length) return ctx.fail(`bad option: ${key}`);
      opts[key.slice(2)] = words.shift();
    }
    if (opts.minutes === undefined || opts.frees === undefined) return ctx.fail('add needs --minutes and --frees');
    if (opts.pane !== undefined) {
      const { panes } = await ctx.core('list', {});
      if (!panes.some((p) => String(p.id) === String(opts.pane).replace(/^#/, ''))) return ctx.fail(`Not added: there is no tile ${opts.pane}.`);
      opts.pane = String(opts.pane).replace(/^#/, '');
    }
    const result = await ctx.call('add', { title, minutes: Number(opts.minutes), frees: Number(opts.frees), pane: opts.pane, urgent: opts.urgent });
    process.stdout.write(`Added to Next up: ${result.count}\n`);
    if (result.removedDone) process.stdout.write('Oldest completed move removed to keep the list within 100.\n');
  }, { help: 'foryou add "<text>" --minutes n --frees n [--pane p] [--urgent] · done <id> · list' });
};
