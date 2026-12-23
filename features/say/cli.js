// SPDX-License-Identifier: Apache-2.0
'use strict';
module.exports = (cli) => {
  cli.registerCli('plan', async (argv, ctx) => {
    const [action, ...rest] = argv;
    if (action === 'set') {
      let pane, requestId, i = 0;
      while (i < rest.length) { if (rest[i] === '--pane' && rest[i + 1]) { pane = Number(rest[i + 1]); i += 2; } else if (rest[i] === '--request' && rest[i + 1]) { requestId=rest[i+1]; i+=2; } else ctx.fail(`unknown plan set argument ${rest[i]}`); }
      if (!Number.isInteger(pane) || pane < 1) ctx.fail('plan set requires --pane <lead-id>');
      if (!requestId) ctx.fail('plan set requires --request <id> from the current Runcom request');
      let plan, unreadable; try { plan = JSON.parse((await ctx.readStdin()).trim()); } catch (e) { unreadable = String(e.message).replace(/\s+/g, ' ').slice(0, 120); }
      // The main operation is the authority for caller identity and selected lead.
      const result = await ctx.call('plan:set', { pane, requestId, root: process.cwd(), plan, unreadable });
      process.stdout.write(`Accepted plan ${result.id}\n`);
    } else if (action === 'job') {
      const n = Number(rest.shift()); if (!Number.isInteger(n) || n < 1) ctx.fail('plan job requires a positive job number');
      let pane, done, failed, startFailed, planId, requestId;
      for (let i = 0; i < rest.length; i++) { const a = rest[i]; if (a === '--pane') pane = Number(rest[++i]); else if (a === '--done') done = rest[++i]; else if (a === '--failed') failed = rest[++i]; else if (a === '--start-failed') startFailed=rest[++i]; else if (a === '--plan') planId=rest[++i]; else if (a === '--request') requestId=rest[++i]; else ctx.fail(`unknown plan job argument ${a}`); }
      if(!planId||!requestId)ctx.fail('plan job requires --plan <id> and --request <id> from the current plan');
      const result = await ctx.call('plan:job', { n, pane, done, failed, startFailed, planId, requestId });
      process.stdout.write(`Job ${result.n}: ${result.state}\n`);
    } else ctx.fail('use plan set --pane <lead-id> with a JSON plan, or plan job <n> --pane <id> | --done <line> | --failed <line>');
  }, { help: 'plan set --pane <lead-id> --request <id>   accept a JSON plan; plan job <n> --plan <id> --request <id> --pane|--done|--failed|--start-failed   report a job' });
};
