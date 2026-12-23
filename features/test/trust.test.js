// The "don't ask" switch in a real, HIDDEN instance: the sheet's third button (answered by the test hook), the mark in
// the toolbar, runcom consent status, and one click on the mark switching it off again.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');

test('the sheet\'s third button stops the questions in that project; the mark shows it and switches it off', { timeout: 90000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trust-')));
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const mark = () => document.getElementById('btn-trust');
    await sleep(1500);
    await addTab(2, 'work');
    await sleep(2000);
    const [a, b, c] = allPanes();
    const out = { before: !!mark() };
    window.term.write(a.id, 'runcom read ' + b.id + ' > one.txt 2>&1; runcom read ' + c.id + ' > two.txt 2>&1; runcom consent status > status.txt 2>&1\\r');
    await sleep(7000);
    out.on = mark() ? mark().textContent : '';
    if (mark()) mark().click();
    await sleep(1500);
    out.after = !!mark();
    window.term.write(a.id, 'runcom consent status > off.txt 2>&1\\r');
    await sleep(3000);
    return JSON.stringify(out); })()`;
  try {
    const r = await runApp({ profile: 'existing', root, js, delay: 30000, timeout: 60000, env: { GRIDTERM_AUTO_CONFIRM: 'always' } });
    assert.ok(r.ok, r.error + r.log);
    const read = (f) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return ''; } };
    assert.deepEqual(r.value, { before: false, on: 'not asking in this project', after: false }, r.log);
    assert.equal((r.out.match(/^CONSENT always/gm) || []).length, 1, 'one sheet, then none: ' + r.log);
    assert.match(read('status.txt'), /this project \(proj\): NOT asking/);
    assert.match(read('off.txt'), /this project \(proj\): asking/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// QA's sequence: "web" is switched on, then closed; a tile of another project makes it again with runcom new, the person
// opens the folder, and the other project's tile asks the planted one to type into the person's.
test('closing a switched-on project ends the switch: a tile that makes it again gets nothing; a restart keeps it', { timeout: 200000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trust2-')));
  const web = path.join(root, 'web');
  fs.mkdirSync(web);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'trust2-data-')); // one profile for both runs
  fs.writeFileSync(path.join(data, 'notice.json'), JSON.stringify({ version: require('../../control.js').NOTICE.version, acceptedAt: new Date().toISOString() }) + '\n');
  const run = (body) => runApp({ root, js: `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const web = ${JSON.stringify(web)}; const mark = () => !!document.getElementById('btn-trust');
    await sleep(2000); try { ${body} } catch (e) { return JSON.stringify({ thrown: String(e && e.stack), names: projects.map((p) => [p.name, p.root]) }); } })()`, delay: 45000, timeout: 80000, env: { GRIDTERM_AUTO_CONFIRM: 'always', GRIDTERM_USER_DATA: data } });
  try {
    // 1: switch "web" on with the sheet's third button (one of its tiles reads another)
    const a = await run(`await openProjectAt(web); await sleep(1000); const pr = curProject; await addPane(cur); await sleep(2500);
      const [x, y] = cur.panes; window.term.write(x.id, 'runcom read ' + y.id + ' >/dev/null 2>&1\\r'); await sleep(5000);
      return JSON.stringify({ on: mark(), uid: pr.uid });`);
    assert.ok(a.ok, a.error + a.log);
    assert.equal(a.value.on, true, a.log);
    // 2: a restart keeps it; then the project is closed, made again by a tile of another project, and joined by the person
    const b = await run(`const restored = projects.find((p) => p.root === web); switchProject(restored); await sleep(1500);
      const kept = mark() && restored.uid === ${JSON.stringify(a.value.uid)};
      switchProject(projects.find((p) => p !== restored)); const docs = cur.panes[0]; closeProject(restored); await sleep(2000);
      window.term.write(docs.id, 'runcom new --project web --cwd ' + web + ' >/dev/null 2>&1\\r'); await sleep(5000);
      const again = projects.find((p) => p.root === web); const planted = projectTabs(again)[0].panes[0];
      await openProjectAt(web, { newTab: true }); await sleep(3000); const mine = cur.panes[0];
      const on = mark(); // before the relay: the test hook answers its sheet with the third button
      window.term.write(docs.id, 'runcom run ' + planted.id + ' "runcom run ' + mine.id + ' \\'echo REACHED\\'"\\r'); await sleep(9000);
      return JSON.stringify({ kept, newId: again.uid !== ${JSON.stringify(a.value.uid)}, on });`);
    assert.ok(b.ok, b.error + b.log);
    assert.deepEqual(b.value, { kept: true, newId: true, on: false }, b.log);
    assert.ok((b.out.match(/^CONSENT always/gm) || []).length >= 1, 'the relay is asked about again: ' + b.log);
    // 3: the review's attack: a program moves a switched-on project's id and folder onto another one in session.json
    const file = path.join(data, 'session.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const prs = saved.windows[0].projects;
    const on = prs.find((p) => p.root === web); // switched on again by the relay's sheet above
    const other = prs.find((p) => p.root !== web);
    Object.assign(other, { uid: on.uid, root: on.root });
    on.uid = '';
    fs.writeFileSync(file, JSON.stringify(saved));
    const c = await run(`return JSON.stringify(await Promise.all(projects.map(async (p) => (await window.term.trustState({ uid: p.uid, name: p.name, root: p.root })).project)));`);
    assert.ok(c.ok, c.error + c.log);
    assert.ok(c.value.length >= 2 && c.value.every((x) => x === false), 'no project inherits it: ' + JSON.stringify(c.value));
  } finally { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true }); }
});

// The security review's attack, done from inside a tile: it leaves a process behind that waits for Runcom to quit (so
// the app cannot save over the edit), then moves the switched-on project's id and folder onto the tile's own project.
// How the tile edits the file: `on` is the switched-on project's entry, `mine` the tile's own.
const EDITS = {
  'moving the id onto its own project': 'Object.assign(mine, { uid: on.uid, root: on.root }); on.uid = "";',
  // QA: only the first 64 projects are restored, and tabs nobody claims go into the first
  'padding the project list past what is restored': 's.windows[0].projects = [on, ...Array.from({ length: 63 }, () => ({ tabs: [] })), mine];',
  'reordering the projects': 's.windows[0].projects.reverse();',
};
for (const [how, edit] of Object.entries(EDITS)) test(`a tile that edits session.json, ${how}, inherits nothing after a restart`, { timeout: 200000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trust3-')));
  const web = path.join(root, 'web');
  fs.mkdirSync(web);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'trust3-data-'));
  fs.writeFileSync(path.join(data, 'notice.json'), JSON.stringify({ version: require('../../control.js').NOTICE.version, acceptedAt: new Date().toISOString() }) + '\n');
  const file = path.join(data, 'session.json');
  const done = path.join(root, 'tampered');
  const tamper = path.join(root, 'tamper.js');
  fs.writeFileSync(tamper, `const fs = require('fs'); let [app, file, web, done, detached] = process.argv.slice(2); const until = Date.now() + 120000;
    // its own session: closing the pane (and quitting Runcom) does not end it
    if (!detached) { require('child_process').spawn(process.execPath, [__filename, app, file, web, done, 'detached'], { detached: true, stdio: 'ignore' }).unref(); process.exit(0); }
    const timer = setInterval(() => {
      if (Date.now() > until) return clearInterval(timer);
      try { process.kill(Number(app), 0); return; } catch {}
      clearInterval(timer);
      const s = JSON.parse(fs.readFileSync(file, 'utf8')); const prs = s.windows[0].projects;
      const on = prs.find((p) => p.root === web); const mine = prs.find((p) => p.root !== web);
      ${edit}
      fs.writeFileSync(file, JSON.stringify(s)); fs.writeFileSync(done, mine.name);
    }, 200);`);
  const run = (body) => runApp({ root, js: `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const web = ${JSON.stringify(web)}; await sleep(2000); ${body} })()`, delay: 45000, timeout: 80000, env: { GRIDTERM_AUTO_CONFIRM: 'always', GRIDTERM_USER_DATA: data } });
  const command = `'${process.execPath}' '${tamper}' $PPID '${file}' '${web}' '${done}'\r`;
  try {
    const a = await run(`const evil = cur.panes[0]; await openProjectAt(web); await sleep(1000); await addPane(cur); await sleep(2500);
      const [x, y] = cur.panes; window.term.write(x.id, 'runcom read ' + y.id + ' >/dev/null 2>&1\\r'); await sleep(5000);
      window.term.write(evil.id, ${JSON.stringify(command)}); await sleep(3000);
      return JSON.stringify({ on: !!document.getElementById('btn-trust') });`);
    assert.ok(a.ok, a.error + a.log);
    assert.equal(a.value.on, true, a.log);
    for (let i = 0; i < 100 && !fs.existsSync(done); i++) await new Promise((r) => setTimeout(r, 200));
    assert.ok(fs.existsSync(done), 'the tile edited the saved session after Runcom quit');
    const moved = JSON.parse(fs.readFileSync(file, 'utf8')).windows[0].projects;
    assert.ok(moved.length >= 2, 'and the edit is what gets restored');
    const b = await run(`return JSON.stringify(await Promise.all(projects.map(async (p) => ({ root: p.root, tabs: projectTabs(p).length, on: (await window.term.trustState({ uid: p.uid, name: p.name, root: p.root })).project }))));`);
    assert.ok(b.ok, b.error + b.log);
    assert.ok(b.value.length >= 1 && b.value.every((x) => x.on === false), 'nobody inherits it: ' + JSON.stringify(b.value));
  } finally { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true }); }
});

// The same with no tampering: a session the app itself could write (more projects than are restored).
test('a project that is handed other projects\' tabs on restore loses its id', { timeout: 90000 }, async () => {
  const r = await runApp({ delay: 20000, timeout: 40000, js: `(async () => {
    await new Promise((r) => setTimeout(r, 1500));
    const tab = (n) => ({ name: 't' + n, panes: [{ jid: 'p00000000' + n, cwd: '/tmp', cmd: '' }] });
    const snap = (n) => ({ v: 2, active: 0, tabs: Array.from({ length: n }, (_, i) => tab(i % 10)).slice(0, 2),
      projects: [{ name: 'a', root: '/a', uid: 'a'.repeat(32), tabs: [0] }, ...Array.from({ length: n - 2 }, () => ({ tabs: [] })), { name: 'b', root: '/b', uid: 'b'.repeat(32), tabs: [1] }] });
    return JSON.stringify([64, 65].map((n) => cleanSnapshot(snap(n)).projects.map((p) => [p.name, p.tabs.length, p.uid.slice(0, 1)]))); })()` });
  assert.ok(r.ok, r.error + r.log);
  assert.deepEqual(r.value, [[['a', 1, 'a'], ['b', 1, 'b']], [['a', 2, '']]], r.log);
});
