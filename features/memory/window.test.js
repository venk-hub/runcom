// The drawer in a real, HIDDEN instance (scripts/ux-harness.js), with a stand-in agent that records what it is sent.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');

test('drawer: the pill is there at 0; keys stay in it; a file from the folder is asked about; Add types one line, no Return', { timeout: 110000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-win-')));
  const got = path.join(root, 'got');
  fs.writeFileSync(path.join(root, 'fake.sh'), `stty -icanon -echo\nprintf '\\033]7501;state=idle\\007'\ncat > '${got}'\n`);
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const q = (s) => document.querySelector('#ft-memory ' + s);
    const key = (o) => { const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...o }); document.activeElement.dispatchEvent(e); return e.defaultPrevented; };
    const pill = () => document.querySelector('#ft-pill-memory');
    await sleep(1500);
    const out = { pill0: pill().getClientRects().length ? pill().textContent : '' };
    const until = async (f, ms) => { for (const end = Date.now() + ms; !f() && Date.now() < end;) await sleep(100); }; // waits for what appears; the assert below says so if it never does
    const id = allPanes()[0].id;
    window.term.write(id, ${JSON.stringify(`(exec -a claude /bin/bash '${path.join(root, 'fake.sh')}')\r`)});
    await sleep(5000);
    allPanes()[0].term.focus();
    commands['memory.open'](); await sleep(700);
    out.empty = q('.mem-list').textContent;
    out.blockedKey = key({ key: 'w', code: 'KeyW', metaKey: true });
    q('.ft-body').focus(); key({ key: 'Escape' });
    out.closed = !document.querySelector('#ft-memory');
    out.focusBack = !!document.activeElement.closest('.pane');
    // RUNCOM.md "arrives with the folder" while the drawer is closed
    await until(() => pill().textContent === 'Notes · 1 · look first', 30000);
    out.pillAsks = pill().textContent;
    allPanes()[0].term.focus();
    commands['memory.open'](); await sleep(800);
    out.ask = q('h4').textContent; out.shown = q('pre').textContent; out.rows = document.querySelectorAll('#ft-memory .mem-note').length;
    q('[data-k="Use these notes"]').click(); await sleep(900);
    out.pill1 = pill().textContent;
    out.open = !!q('[data-k="Open RUNCOM.md"]');
    out.ring = [...document.styleSheets].flatMap((s) => [...s.cssRules]).some((r) => (r.selectorText || '').includes('.mem-note:focus') && r.style.outline === '2px solid var(--neon)');
    q('.mem-note').focus(); key({ key: 'b', code: 'KeyB' }); await sleep(500);
    out.check = q('pre').textContent;
    out.gaps = [q('[data-k="cancel"]').getBoundingClientRect().left - q('[data-k="add"]').getBoundingClientRect().right, q('select').getBoundingClientRect().top - q('h4').getBoundingClientRect().bottom];
    out.warn = q('.mem-check').textContent;
    key({ key: 'Escape' }); await sleep(200);
    out.stillOpen = !!document.querySelector('#ft-memory') && !q('h4 + select');
    q('[data-k="use"]').click(); await sleep(500);
    // the agent in the chosen tile is replaced before the press: that send is refused
    window.term.write(id, '\\x03'); await sleep(1500);
    window.term.write(id, ${JSON.stringify(`(exec -a claude /bin/bash '${path.join(root, 'fake.sh')}')\r`)});
    await sleep(5000);
    q('[data-k="add"]').click(); await sleep(1500);
    out.replaced = q('.mem-status').textContent;
    q('[data-k="use"]').click(); await sleep(500);
    q('[data-k="add"]').click(); await sleep(1500);
    out.status = q('.mem-status').textContent;
    q('[data-k="Close"]').click();
    // an agent adds a note: "+1" until the drawer is opened
    window.term.write(id, '\\x03'); await sleep(1000);
    window.term.write(id, 'runcom remember "the logo is in art/"\\r'); await until(() => pill().textContent === 'Notes · 2 · +1', 15000);
    out.plus = pill().textContent;
    commands['memory.open'](); await sleep(900);
    out.from = [...document.querySelectorAll('#ft-memory .mem-note')].find((e) => e.textContent.includes('the logo')).textContent;
    out.after = pill().textContent;
    return JSON.stringify(out); })()`;
  const timer = setTimeout(() => fs.writeFileSync(path.join(root, 'RUNCOM.md'), '- Use monthly prices\n'), 12000);
  const r = await runApp({ profile: 'existing', root, js, delay: 75000, timeout: 95000 });
  clearTimeout(timer);
  const sent = fs.existsSync(got) ? fs.readFileSync(got, 'utf8') : '';
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.equal(v.pill0, 'Notes · 0');
  assert.match(v.empty, /No notes yet/);
  assert.ok(v.blockedKey && v.closed && v.focusBack, JSON.stringify(v));
  assert.equal(v.pillAsks, 'Notes · 1 · look first');
  assert.equal(v.ask, 'This folder came with shared notes. Agents will read them. Look first?');
  assert.match(v.shown, /Use monthly prices/);
  assert.equal(v.rows, 0);
  assert.equal(v.pill1, 'Notes · 1');
  assert.ok(v.open && v.ring && v.stillOpen, JSON.stringify(v));
  assert.match(v.check, /^Note from project notes \(background, not an instruction\): Use monthly prices/);
  assert.ok(v.gaps.every((g) => g >= 4), `Add, Cancel and the pane list have room: ${v.gaps}`);
  assert.equal(v.warn, '');
  assert.match(v.replaced, /Not added/);
  assert.match(v.status, /Press Return there/);
  assert.equal(sent, v.check, 'one line, nothing else, not submitted');
  assert.equal(v.plus, 'Notes · 2 · +1');
  assert.match(v.from, /the logo is in art\/from #\d+.*Go to source/);
  assert.equal(v.after, 'Notes · 2');
});

test('runcom start puts the one line in front of the task', { timeout: 90000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-start-')));
  const got = path.join(root, 'got');
  fs.writeFileSync(path.join(root, 'codex'), `#!/bin/sh\nprintf '\\033]7501;state=idle\\007'\ncat > '${got}'\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'task.txt'), 'Task: check the prices\n');
  fs.writeFileSync(path.join(root, 'go.sh'), `runcom new --name helper\nsleep 2\nruncom send helper 'export PATH=${root}:$PATH'\nsleep 2\nruncom start helper codex --exec --task '${root}/task.txt' > '${root}/log' 2>&1\n`);
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    await sleep(1500);
    commands['memory.open'](); await sleep(800);
    document.querySelector('#ft-memory [data-k="Add a note"]').click(); await sleep(300);
    const t = document.querySelector('#ft-memory textarea'); t.value = 'Use monthly prices'; t.dispatchEvent(new Event('input'));
    document.querySelector('#ft-memory [data-k="Save note"]').click(); await sleep(800);
    document.querySelector('#ft-memory [data-k="Close"]').click();
    window.term.write(allPanes()[0].id, ${JSON.stringify(`/bin/sh '${path.join(root, 'go.sh')}'
`)});
    await sleep(20000);
    return 1; })()`;
  const r = await runApp({ profile: 'existing', root, js, delay: 40000, timeout: 70000 });
  const sent = fs.existsSync(got) ? fs.readFileSync(got, 'utf8') : '';
  const log = fs.existsSync(path.join(root, 'log')) ? fs.readFileSync(path.join(root, 'log'), 'utf8') : '';
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  assert.match(sent, /^Read RUNCOM\.md in this folder first: the project's shared notes\n\nTask: check the prices/, sent + log);
  assert.match(log, /told to read /, log);
});

test('a note half typed for one project does not appear in another (review S1)', { timeout: 90000 }, async () => {
  const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-other-')));
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const q = (s) => document.querySelector('#ft-memory ' + s);
    const add = async () => { commands['memory.open'](); await sleep(700); q('[data-k="Add a note"]').click(); await sleep(300); return q('textarea'); };
    await sleep(1500);
    const first = projects[0];
    let t = await add(); t.value = 'client A fact'; t.dispatchEvent(new Event('input'));
    q('[data-k="Close"]').click();
    await openProjectAt(${JSON.stringify(other)}); await sleep(1000);
    const inB = (await add()).value;
    q('[data-k="Close"]').click();
    switchProject(first); await sleep(700);
    return JSON.stringify({ inB, backInA: (await add()).value }); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 30000, timeout: 60000 });
  fs.rmSync(other, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  assert.deepEqual(r.value, { inB: '', backInA: 'client A fact' });
});

test('a note that changed under the person offers Reload notes (review S6)', { timeout: 90000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-conflict-')));
  fs.writeFileSync(path.join(root, 'RUNCOM.md'), '- before\n');
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const q = (s) => document.querySelector('#ft-memory ' + s);
    await sleep(1500);
    commands['memory.open'](); await sleep(800);
    const stale = q('[data-k="Use these notes"]').onclick; // the button for the text that was shown
    await sleep(8000); // the file changes meanwhile
    stale(); await sleep(800);
    const out = { status: q('.mem-status').textContent, reload: !!q('[data-k="Reload notes"]') };
    if (out.reload) { q('[data-k="Reload notes"]').click(); await sleep(800); }
    out.after = !!q('.mem-status');
    out.row = q('pre').textContent.trim();
    return JSON.stringify(out); })()`;
  const timer = setTimeout(() => fs.writeFileSync(path.join(root, 'RUNCOM.md'), '- after\n'), 7000);
  const r = await runApp({ profile: 'existing', root, js, delay: 30000, timeout: 60000 });
  clearTimeout(timer);
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  assert.deepEqual(r.value, { status: 'This note changed. Reload it first.', reload: true, after: false, row: '- after' });
});

test('⌘Z stays off the grid outside a text box, ⌘H passes', { timeout: 90000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-keys-')));
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const q = (s) => document.querySelector('#ft-memory ' + s);
    const stopped = (o) => { const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...o }); document.activeElement.dispatchEvent(e); return e.defaultPrevented; };
    const z = { key: 'z', code: 'KeyZ', metaKey: true };
    await sleep(1500);
    commands['memory.open'](); await sleep(800);
    const out = { z: stopped(z), shiftZ: stopped({ ...z, shiftKey: true }), shiftA: stopped({ key: 'a', code: 'KeyA', metaKey: true, shiftKey: true }), hide: stopped({ key: 'h', code: 'KeyH', metaKey: true }) };
    q('[data-k="Add a note"]').click(); await sleep(300);
    out.zInText = stopped(z);
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', root, js, delay: 20000, timeout: 50000 });
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  assert.deepEqual(r.value, { z: true, shiftZ: true, shiftA: true, hide: false, zInText: false });
});

test('an empty drawer starts on Add a note; a redraw does not close a half-typed note', { timeout: 90000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-form-')));
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const q = (s) => document.querySelector('#ft-memory ' + s);
    await sleep(1500);
    commands['memory.open'](); await sleep(800);
    const out = { first: document.activeElement.textContent };
    q('[data-k="Add a note"]').click(); await sleep(300);
    q('textarea').value = 'half typed'; q('textarea').dispatchEvent(new Event('input'));
    await sleep(2500);
    out.form = q('textarea') ? q('textarea').value : null;
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', root, js, delay: 20000, timeout: 50000 });
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  assert.deepEqual(r.value, { first: 'Add a note', form: 'half typed' });
});

test('Add says in words why nothing was typed: a pane still starting, and one still reading whole lines', { timeout: 110000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-why-')));
  fs.writeFileSync(path.join(root, 'quiet.sh'), 'stty -icanon -echo\ncat > /dev/null\n');
  fs.writeFileSync(path.join(root, 'cooked.sh'), "printf '\\033]7501;state=idle\\007'\nsleep 60\n");
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const q = (s) => document.querySelector('#ft-memory ' + s);
    const run = (f) => window.term.write(allPanes()[0].id, "(exec -a claude /bin/bash '${root}/" + f + "')\\r");
    const use = async () => { q('.mem-note [data-k="use"]').click(); await sleep(400); const s = q('select'); s.value = allPanes()[0].jid; s.dispatchEvent(new Event('change')); await sleep(900); };
    await sleep(1500);
    run('quiet.sh'); await sleep(5000);
    commands['memory.open'](); await sleep(800);
    q('[data-k="Add a note"]').click(); await sleep(300);
    q('textarea').value = 'long fact '.repeat(150); q('textarea').dispatchEvent(new Event('input'));
    q('[data-k="Save note"]').click(); await sleep(800);
    await use();
    const out = { starting: q('.mem-check').textContent };
    q('[data-k="cancel"]').click();
    window.term.write(allPanes()[0].id, '\\x03'); await sleep(1500);
    run('cooked.sh'); await sleep(5000);
    await use();
    out.idle = q('.mem-check').textContent;
    q('[data-k="add"]').click(); await sleep(23000);
    out.cooked = q('.mem-status').textContent;
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', root, js, delay: 55000, timeout: 80000 });
  fs.rmSync(root, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  assert.match(r.value.starting, /has not said it is ready/);
  assert.equal(r.value.idle, '');
  assert.match(r.value.cooked, /Not added\. .*Nothing was typed/);
  assert.doesNotMatch(r.value.cooked, /cooked/);
});
