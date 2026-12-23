// SPDX-License-Identifier: Apache-2.0
'use strict';
// node features/park/test-cli.js
require('../../scripts/temp-clean');
const assert = require('assert');
const { select } = require('./select');

// ---- select: who --finished covers ----
const t = (pane, o = {}) => ({ pane, agent: 'claude', createdBy: 0, driver: 0, sessionStatus: 'idle', parked: false, refusal: null, ...o });
const tiles = [
  t(1), // the caller
  t(2, { createdBy: 1 }),
  t(3, { createdBy: 1, refusal: { code: 'draft', reason: 'unsent text' } }),
  t(4, { createdBy: 1 }), // a lead: 5 works for it, outside 1's scope
  t(5, { createdBy: 4, sessionStatus: 'busy' }),
  t(6, { createdBy: 1, parked: true }),
  t(7, { createdBy: 1, agent: null }),
  t(8),
  t(9, { sessionStatus: null, reported: 'working', driver: 8 }),
];
{
  const r = select({ from: 1, tiles });
  assert.deepStrictEqual(r.panes, [2]);
  assert.deepStrictEqual(r.skipped.map((s) => [s.pane, s.code]), [[3, 'draft'], [4, 'helpers-working']]);
  const person = select({ from: 0, tiles });
  assert.deepStrictEqual(person.panes, [1, 2, 5, 9]); // 5 and 9 have no refusal here: rules.js would give one
  assert.deepStrictEqual(person.skipped.map((s) => s.pane), [3, 4, 8]);
  for (const from of [undefined, null, '1', -1]) assert.deepStrictEqual(select({ from, tiles }), { panes: [], skipped: [] });
  // a helper that has finished does not hold its lead back
  assert.deepStrictEqual(select({ from: 0, tiles: [t(1), t(2, { createdBy: 1 })] }).panes, [1, 2]);
}

// ---- CLI, through the same loader bin/gridterm.js uses ----
const modules = require('../cli');
const loaded = modules.load(['park'], require('path').join(__dirname, '..'));
assert.deepStrictEqual([...loaded.verbs.keys()], ['park', 'wake']);
assert.ok(/runcom wake/.test(loaded.pages[0]()));

const panes = [
  { id: 1, name: 'lead', self: true, tabIndex: 0, window: 1 },
  { id: 2, name: 'api', tabIndex: 0, window: 1 },
  { id: 3, name: 'dup', tabIndex: 0, window: 1 },
  { id: 4, name: 'dup', tabIndex: 1, window: 1 },
];

async function run(verb, argv, answers = {}, timing = { wait: 40, poll: 5 }) {
  const calls = [];
  let out = '';
  const verbs = new Map();
  require('./cli')({ registerCli: (v, h) => verbs.set(v, h) }, timing);
  const ctx = {
    parse: (a, _v, bool) => ({ flags: Object.fromEntries(bool.filter((b) => a.includes(`--${b}`)).map((b) => [b, true])), words: a.filter((x) => !bool.includes(x.slice(2))) }),
    fail: (m) => { throw new Error(m); },
    core: async (op) => { calls.push([op]); return { panes }; },
    call: async (op, args) => {
      calls.push([op, args]);
      const a = answers[op];
      if (a) return typeof a === 'function' ? a(args) : a;
      if (op === 'list') return { records: [] };
      return { results: args.panes.map((pane) => ({ pane, ok: true, freedMB: 412.4 })) };
    },
  };
  const write = process.stdout.write;
  process.exitCode = 0;
  process.stdout.write = (s) => { out += s; return true; };
  let error = '';
  try { await verbs.get(verb)(argv, ctx); } catch (e) { error = e.message; } finally { process.stdout.write = write; }
  const code = error ? 1 : process.exitCode;
  process.exitCode = 0;
  return { out, calls, code, error };
}

// The real `runcom` against a stand-in socket: real parse, op names and exit code.
async function endToEnd() {
  const fs = require('fs');
  const net = require('net');
  const os = require('os');
  const path = require('path');
  const { execFile } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-'));
  const sock = path.join(dir, 's');
  const seen = [];
  let refuse = false;
  const server = net.createServer((c) => c.once('data', (d) => {
    const req = JSON.parse(String(d));
    seen.push([req.op, req.args]);
    c.end(JSON.stringify({ ok: true, results: req.args.panes.map((pane) => (refuse && pane === 3 ? { pane, ok: false, reason: 'it is working' } : { pane, ok: true })) }) + '\n');
  }));
  await new Promise((res) => server.listen(sock, res));
  const cli = () => new Promise((res) => execFile(process.execPath, [path.join(__dirname, '../../bin/gridterm.js'), 'park', '2', '3'],
    { env: { ...process.env, GRIDTERM_SOCK: sock }, timeout: 10000 }, (err, out) => res({ out, code: err ? err.code : 0 })));
  try {
    assert.deepStrictEqual(await cli(), { out: 'pane 2: parked\npane 3: parked\n', code: 0 });
    refuse = true;
    assert.deepStrictEqual(await cli(), { out: 'pane 2: parked\npane 3: not parked: it is working\n', code: 1 });
    assert.deepStrictEqual(seen[0], ['feature:park.park', { panes: [2, 3] }]);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

(async () => {
  let r = await run('park', ['2', '#3', 'api,lead', '2']);
  assert.deepStrictEqual(r.calls, [['list'], ['park', { panes: [2, 3, 1] }]]);
  assert.strictEqual(r.out, 'pane 2: parked, 412 MB freed\npane 3: parked, 412 MB freed\npane 1: parked, 412 MB freed\n');
  assert.strictEqual(r.code, 0);
  r = await run('park', ['7']);
  assert.deepStrictEqual(r.calls, [['park', { panes: [7] }]]);
  assert.deepStrictEqual((await run('park', ['others'])).calls[1], ['park', { panes: [2, 3] }]);

  for (const bad of [['2', 'nope'], ['dup'], [], ['--finished', '2'], ['--all']]) {
    r = await run('park', bad);
    assert.strictEqual(r.code, 1, bad.join(' '));
    assert.ok(r.error && !r.calls.some(([op]) => op === 'park'), bad.join(' '));
  }
  assert.ok(/#3, #4/.test((await run('park', ['dup'])).error));

  r = await run('park', ['2', '3', '4'], { park: { results: [{ pane: 2, ok: true }, { pane: 3, ok: false, code: 'working', reason: 'it is\nworking\x1b[2J' }] } });
  assert.strictEqual(r.out, 'pane 2: parked\npane 3: not parked: it is working [2J\npane 4: not parked: Runcom gave no answer for it\n');
  assert.strictEqual(r.code, 1);

  r = await run('park', ['--finished'], { finished: { panes: [2], skipped: [{ pane: 3, code: 'draft', reason: 'unsent text' }] } });
  assert.strictEqual(r.out, 'pane 2: parked, 412 MB freed\npane 3: left running: unsent text\n');
  assert.strictEqual(r.code, 0);
  r = await run('park', ['--finished'], { finished: { panes: [], skipped: [] } });
  assert.ok(/nothing to park/.test(r.out) && r.code === 0 && r.calls.length === 1);

  let polls = 0;
  r = await run('wake', ['api'], { list: () => ({ records: ++polls < 3 ? [{ pane: 2, state: 'waking' }] : [] }) });
  assert.strictEqual(r.out, 'pane 2: awake\n');
  assert.ok(r.code === 0 && polls === 3);
  polls = 0;
  r = await run('wake', ['2'], { list: () => ({ records: ++polls < 2 ? [{ pane: 2, state: 'waking', error: 'old' }] : [] }) });
  assert.ok(r.out === 'pane 2: awake\n' && r.code === 0);
  r = await run('wake', ['2', '3'], { list: { records: [{ pane: 2, state: 'parked', error: 'the folder is gone' }, { pane: 3, state: 'waking' }] } });
  assert.strictEqual(r.out, 'pane 2: not woken: the folder is gone\npane 3: still waking, not confirmed (look: runcom read 3)\n');
  assert.strictEqual(r.code, 1);
  r = await run('wake', ['2'], { wake: { results: [{ pane: 2, ok: false, code: 'gone', reason: 'no such pane' }] } });
  assert.strictEqual(r.out, 'pane 2: not woken: no such pane\n');
  assert.ok(r.code === 1 && !r.calls.some(([op]) => op === 'list'));
  for (const bad of [[], ['--finished']]) assert.ok((await run('wake', bad)).error);

  await endToEnd();
  console.log('park cli: ok');
})().catch((e) => { console.error(e); process.exit(1); });
