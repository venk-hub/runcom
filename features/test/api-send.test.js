// Sends and questions through the module API, in a real, HIDDEN instance. Apart from api.test.js so that each file
// stays well inside the 120 s limit of scripts/test-features.js.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runApp } = require('../../scripts/ux-harness');

test('a send looks at the tile at that moment: an agent that just left, or another program, gets nothing typed', { timeout: 90000 }, async () => {
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ft-live-'));
  const agent = (name, body) => {
    const file = path.join(dir, `${name}.sh`);
    fs.writeFileSync(file, body);
    return file;
  };
  // ready, then leaves at the first key it gets
  const leaves = agent('leaves', "printf '\\033]7501;state=idle\\007ready\\n'\nstty -icanon -echo\nIFS= read -r -n1 c\nstty sane\n");
  // at its start-up question, having reported no state
  const asks = agent('asks', "printf '  Would you like to run the following command?\\n\\n  $ npm test\\n'\nstty -icanon -echo\nIFS= read -r -n1 c\nstty sane\n");
  const run = (file) => `(exec -a codex /bin/bash '${file}')\n`;
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let api; features.register('deck', (a) => { api = a; });
    await sleep(1500);
    const id = api.getPanes()[0].id;
    const no = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };
    const out = {};
    window.term.write(id, ${JSON.stringify(run(asks))});
    await sleep(4000);
    out.short = await no(api.sendText(id, 'yes'));
    window.term.write(id, 'q');
    await sleep(1000);
    window.term.write(id, ${JSON.stringify(run(leaves))});
    await sleep(4000);
    out.other = await no(api.sendText(id, 'for claude', { expect: 'claude' }));
    out.lines = await no(api.sendText(id, 'one\\ntwo'));
    window.term.write(id, 'q');
    await sleep(300);
    window.term.write(id, 'echo HALF');
    await sleep(200);
    out.stale = api.getPanes()[0].agent;
    out.now = await api.running(id);
    out.reported = out.now.reported;
    out.gone = await no(api.sendText(id, 'from a module', { expect: 'codex' }));
    out.plain = await no(api.sendText(id, 'from a module'));
    out.keys = await no(api.sendKeys(id, 'enter'));
    out.answer = await no(api.answer({ pane: id, excerpt: 'x' }, 'y'));
    await api.sendText(id, '\\x03\\x15 more', { shell: true });
    await sleep(800);
    out.screen = await api.screen(id, 50);
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 40000 });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.match(v.short, /waiting for an answer/, JSON.stringify(v));
  assert.match(v.other, /not "claude"/);
  assert.match(v.lines, /several lines/);
  assert.equal(v.now.shell, true);
  assert.equal(v.reported, false); // at a shell: nothing there has reported
  assert.match(v.gone, /no longer running there/);
  assert.match(v.plain, /shell prompt/);
  assert.match(v.keys, /shell prompt/);
  assert.match(v.answer, /no longer shows/);
  assert.match(v.screen, /echo HALF more/); // the half-typed line survives, the control keys were dropped, nothing ran
  assert.doesNotMatch(v.screen, /from a module|for claude|^HALF/m);
});

test('the same question asked again is a new one: a new id, a new since, and a new event', { timeout: 60000 }, async () => {
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let api; features.register('deck', (a) => { api = a; });
    let needs = 0;
    api.onPaneState((p) => { if (p.state === 'needs') needs++; });
    await sleep(1500);
    const ask = "printf '\\\\033]7501;state=blocked:kind=permission\\\\007'; ";
    window.term.write(api.getPanes()[0].id, ask + 'sleep 2; ' + ask + 'sleep 8\\r');
    await sleep(900);
    const a = (await api.questions())[0];
    await sleep(2500);
    const b = (await api.questions())[0];
    return JSON.stringify({ a, b, needs }); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 20000 });
  assert.ok(r.ok, r.error + r.log);
  const { a, b, needs } = r.value;
  assert.ok(a && b, JSON.stringify(r.value));
  assert.equal(needs, 2);
  assert.ok(b.since > a.since, `${a.since} ${b.since}`);
  assert.notEqual(a.id, b.id);
});

test('a bell again, after an idle report, is a new question with a new id', { timeout: 60000 }, async () => {
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let api; features.register('deck', (a) => { api = a; });
    await sleep(1500);
    const bell = "printf '\\\\a'; ";
    window.term.write(api.getPanes()[0].id, "printf '\\\\033]7501;state=idle\\\\007'; sleep 1; " + bell + 'sleep 2; ' + bell + 'sleep 8\\r');
    await sleep(2000);
    const a = (await api.questions())[0];
    await sleep(2000);
    const b = (await api.questions())[0];
    return JSON.stringify({ a, b }); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 20000 });
  assert.ok(r.ok, r.error + r.log);
  const { a, b } = r.value;
  assert.ok(a && b, JSON.stringify(r.value));
  assert.ok(b.since > a.since, `${a.since} ${b.since}`);
  assert.notEqual(a.id, b.id);
});

test('a send is for the tile and the program that were chosen: another tile or a restarted agent gets nothing', { timeout: 90000 }, async () => {
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ft-chosen-'));
  const file = path.join(dir, 'agent.sh');
  // asks for approval; leaves at "q"
  fs.writeFileSync(file, "printf '  Would you like to run the following command?\\n\\n  $ npm test\\n'\nstty -icanon -echo\nprintf '\\033]7501;state=blocked:kind=permission\\007'\nwhile IFS= read -r -n1 c; do [ \"$c\" = q ] && break; printf 'GOT%s' \"$c\"; done\nstty sane\n");
  const ready = path.join(dir, 'ready.sh');
  fs.writeFileSync(ready, "printf '\\033]7501;state=idle\\007ready\\n'\nstty -icanon -echo\nwhile IFS= read -r -n1 c; do [ \"$c\" = q ] && break; printf %s \"$c\"; done\nstty sane\n");
  const run = (f) => `(exec -a codex /bin/bash '${f}')\n`;
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let api; features.register('deck', (a) => { api = a; });
    await sleep(1500);
    const id = api.getPanes()[0].id;
    const no = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };
    const out = {};
    window.term.write(id, ${JSON.stringify(run(file))});
    await sleep(4500);
    const q = (await api.questions())[0];
    out.q = q;
    out.otherTileAnswer = await no(api.answer({ ...q, jid: 'zzzzzzzz' }, 'y'));
    window.term.write(id, 'q');
    await sleep(500);
    window.term.write(id, ${JSON.stringify(run(ready))});
    await sleep(4500);
    const chosen = api.getPanes()[0];
    out.otherTile = await no(api.sendText(id, 'wrong tile', { jid: 'zzzzzzzz' }));
    window.term.write(id, 'q');
    await sleep(500);
    window.term.write(id, ${JSON.stringify(run(ready))});
    await sleep(1000);
    out.replaced = await no(api.sendText(id, 'for the first one', { jid: chosen.jid, run: chosen.run }));
    out.keys = await no(api.sendKeys(id, 'y', { jid: chosen.jid, run: chosen.run }));
    await sleep(4000);
    const fresh = api.getPanes()[0];
    out.ids = [chosen.jid, fresh.jid, chosen.run, fresh.run];
    out.fresh = await no(api.sendText(id, 'for the second', { jid: fresh.jid, run: fresh.run, enter: false }));
    await sleep(800);
    out.screen = await api.screen(id, 60);
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 45000 });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.ok(v.q && v.q.jid && v.q.run, JSON.stringify(v));
  assert.match(v.otherTileAnswer, /not the pane that was chosen/);
  assert.match(v.otherTile, /not the pane that was chosen/);
  assert.match(v.replaced, /ended or been started again/, JSON.stringify(v));
  assert.match(v.keys, /ended or been started again/);
  assert.equal(v.ids[0], v.ids[1]); // the same tile
  assert.notEqual(v.ids[2], v.ids[3]); // another program in it
  assert.equal(v.fresh, '');
  assert.match(v.screen, /for the second/);
  assert.doesNotMatch(v.screen, /GOTy|wrong tile|for the first one/);
});

test('an agent that is still starting is told apart from a ready one, and gets nothing unless the person insists', { timeout: 90000 }, async () => {
  const fs = require('fs');
  const path = require('path');
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ft-starting-'));
  // prints something, reports nothing until it gets "r", then says it is ready; leaves at "q"
  const file = path.join(dir, 'slow.sh');
  fs.writeFileSync(file, "echo Loading...\nstty -icanon -echo\nwhile IFS= read -r -n1 c; do [ \"$c\" = q ] && break; [ \"$c\" = r ] && printf '\\033]7501;state=idle\\007' && continue; printf %s \"$c\"; done\nstty sane\n");
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let api; features.register('deck', (a) => { api = a; });
    await sleep(1500);
    const id = api.getPanes()[0].id;
    const no = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };
    const start = () => window.term.write(id, ${JSON.stringify(`(exec -a codex /bin/bash '${file}')\n`)});
    const out = {};
    start();
    await sleep(4000);
    out.starting = await api.running(id);
    out.refused = await no(api.sendText(id, 'a brief', { enter: false }));
    await api.sendText(id, 'anyway', { enter: false, starting: true });
    window.term.write(id, 'r');
    await sleep(1500);
    out.ready = await api.running(id);
    out.sent = await no(api.sendText(id, 'sent when set', { enter: false }));
    window.term.write(id, 'q');
    await sleep(1500);
    start(); // the same tile: what the last one reported is not this one's
    await sleep(1200);
    out.again = await api.running(id);
    await sleep(800);
    out.screen = await api.screen(id, 60);
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 40000 });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.deepEqual([v.starting.agent, v.starting.reported, v.starting.ready], ['codex', false, false], JSON.stringify(v));
  assert.match(v.refused, /still starting/);
  assert.equal(v.ready.ready, true);
  assert.equal(v.sent, '');
  assert.deepEqual([v.again.reported, v.again.ready], [false, false], JSON.stringify(v));
  assert.match(v.screen, /anyway/);
  assert.match(v.screen, /sent when set/);
  assert.doesNotMatch(v.screen, /a brief/);
});
