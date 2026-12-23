// SPDX-License-Identifier: Apache-2.0
'use strict';
// Park: `runcom park` and `runcom wake`. main.js does the work; this resolves which tiles and says what happened.

const WAKE_WAIT = 35000; // main.js gives a wake 30 s before it records why it failed
const WAKE_POLL = 500;

// names and reasons come from outside: one tile, one line, no control bytes
const line = (s) => String(s == null ? '' : s).replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').trim();

// "3", "#3", a name, "2,api,5" or "others", as core verbs take them (control.js targets()). All of them are
// resolved before anything is done, so one bad name means nothing happens.
async function targets(words, ctx) {
  const specs = words.join(',').split(',').map((w) => w.trim()).filter(Boolean);
  if (!specs.length) ctx.fail('which pane? give an id or name from: runcom list');
  const numeric = (w) => /^#?\d+$/.test(w);
  const rows = specs.every(numeric) ? [] : (await ctx.core('list', {})).panes;
  const ids = [];
  for (const w of specs) {
    if (numeric(w)) { ids.push(Number(w.replace('#', ''))); continue; }
    if (w === 'others') {
      const me = rows.find((x) => x.self);
      if (!me) ctx.fail('"others" only works from inside a Runcom pane');
      const rest = rows.filter((x) => !x.self && x.tabIndex === me.tabIndex && x.window === me.window).map((x) => x.id);
      if (!rest.length) ctx.fail('there are no other panes in this tab');
      ids.push(...rest);
      continue;
    }
    const named = rows.filter((x) => x.name === w);
    if (!named.length) ctx.fail(`no pane is named "${w}" (see: runcom list)`);
    if (named.length > 1) ctx.fail(`the name "${w}" is used by more than one pane (${named.map((x) => `#${x.id}`).join(', ')}); use a pane id (see: runcom list). Nothing was done.`);
    ids.push(named[0].id);
  }
  return [...new Set(ids)];
}

const say = (text) => process.stdout.write(text + '\n');

// One line per asked tile; a tile main.js says nothing about counts as refused. Returns the ones that worked.
function report(ids, results, verb, good) {
  const done = [];
  for (const id of ids) {
    const r = (results || []).find((x) => x.pane === id);
    if (r && r.ok) { done.push(r); if (good) say(`pane ${id}: ${good(r)}`); continue; }
    say(`pane ${id}: not ${verb}: ${line(r && (r.reason || r.code)) || 'Runcom gave no answer for it'}`);
    process.exitCode = 1;
  }
  return done;
}

const parked = (r) => (r.freedMB > 0 ? `parked, ${Math.round(r.freedMB)} MB freed` : 'parked');

async function park(argv, ctx) {
  const { flags, words } = ctx.parse(argv, [], ['finished']);
  const usage = 'usage: runcom park <pane…>   or: runcom park --finished';
  if (words.some((w) => w.startsWith('-'))) ctx.fail(usage);
  if (!flags.finished) {
    if (!words.length) ctx.fail(usage);
    const ids = await targets(words, ctx);
    report(ids, (await ctx.call('park', { panes: ids })).results, 'parked', parked);
    return;
  }
  if (words.length) ctx.fail(usage);
  const found = await ctx.call('finished', {});
  const ids = found.panes || [];
  if (ids.length) report(ids, (await ctx.call('park', { panes: ids })).results, 'parked', parked);
  for (const s of found.skipped || []) say(`pane ${s.pane}: left running: ${line(s.reason || s.code)}`);
  if (!ids.length) say('nothing to park: no finished agent among the tiles you can park');
}

// wake only types the resume command: wait until the agent is back (record gone) or main.js says why not, so that
// a `runcom send` right after this is not refused.
async function awake(ids, ctx, { wait, poll }) {
  const left = new Set(ids);
  const until = Date.now() + wait;
  while (left.size) {
    const records = (await ctx.call('list', {})).records || [];
    for (const id of [...left]) {
      const r = records.find((x) => x.pane === id);
      if (r && (r.state === 'waking' || !r.error)) continue; // an error while waking is from an earlier try
      left.delete(id);
      if (!r) say(`pane ${id}: awake`);
      else { say(`pane ${id}: not woken: ${line(r.error)}`); process.exitCode = 1; }
    }
    if (!left.size || Date.now() >= until) break;
    await new Promise((res) => setTimeout(res, poll));
  }
  for (const id of left) { say(`pane ${id}: still waking, not confirmed (look: runcom read ${id})`); process.exitCode = 1; }
}

async function wake(argv, ctx, timing) {
  const usage = 'usage: runcom wake <pane…>';
  if (!argv.length || argv.some((w) => w.startsWith('-'))) ctx.fail(usage);
  const ids = await targets(argv, ctx);
  const done = report(ids, (await ctx.call('wake', { panes: ids })).results, 'woken');
  await awake(done.map((r) => r.pane), ctx, timing);
}

const PAGE = `
Finished helpers can be parked. "runcom park <pane>" (or "runcom park --finished") ends the agent in a tile you opened
and frees its memory; the tile and the conversation are kept. "runcom wake <pane>" resumes it; wake it before you send
it anything. An agent that is working, waiting on a question or running a background command is refused.
`;

module.exports = (cli, { wait = WAKE_WAIT, poll = WAKE_POLL } = {}) => {
  cli.registerCli('park', park, { help: 'park <panes> | --finished            end finished agents to free memory; the tile and conversation stay' });
  cli.registerCli('wake', (argv, ctx) => wake(argv, ctx, { wait, poll }), { help: 'wake <panes>                         resume parked agents' });
  if (cli.registerPage) cli.registerPage(() => PAGE);
};
