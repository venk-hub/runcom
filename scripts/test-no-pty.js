// A machine with no free terminals: a tile that gets no shell says why, and `runcom new` hands back what did open with
// the reason. The hidden copy pretends to run out (GRIDTERM_PTY_LIMIT): the real limit is shared by the whole Mac.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { runApp } = require('./ux-harness');

test('out of terminals: said plainly, no silent empty tile', { timeout: 60000 }, async () => {
  const r = await runApp({ profile: 'existing', env: { GRIDTERM_PTY_LIMIT: '3' }, js: `(async () => {
    await new Promise((ok) => setTimeout(ok, 1500));
    const res = await control.new({ from: allPanes()[0].id, count: 4 });
    const bad = allPanes().filter((p) => !p.id);
    await new Promise((ok) => bad[0] ? bad[0].term.write('', ok) : ok());
    const b = bad[0] && bad[0].term.buffer.active;
    return JSON.stringify({ res, listed: control.state().map((p) => p.id), bad: bad.length, screen: b ? Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true)).join('') : '' }); })()` });
  assert.ok(r.ok, r.error || r.log);
  const v = r.value;
  assert.strictEqual(v.res.ids.length, 2);
  assert.match(v.res.failed, /this Mac has no free terminals/);
  assert.ok(v.res.ids.every((id) => v.listed.includes(id)), JSON.stringify(v));
  assert.strictEqual(v.bad, 1, 'one tile without a shell, not one for every tile asked for');
  assert.match(v.screen, /This tile has no shell: this Mac has no free terminals/);
});
