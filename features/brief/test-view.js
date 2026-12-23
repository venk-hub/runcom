// SPDX-License-Identifier: Apache-2.0
// The window side of the Dawn brief, in a hidden instance. It runs a temporary COPY of the app whose
// features/brief/main.js is a stand-in that answers from fixture.json and records what the window sends.
// Run: node --test features/brief/test-view.js
// Screenshots to look at: BRIEF_SHOTS=/some/folder node --test features/brief/test-view.js
'use strict';
require('../../scripts/temp-clean');
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

const STAND = `
'use strict';
const fs = require('fs');
exports.register = (api) => {
  const cfg = JSON.parse(fs.readFileSync(process.env.BRIEF_STAND, 'utf8'));
  const log = [];
  let wake = null;
  const rec = (m, fn) => api.handle(m, (a) => { log.push({ m, a, at: Date.now() }); return fn(a); });
  rec('hello', () => ({ offer: cfg.hello }));
  rec('active', () => ({ offer: null }));
  rec('offer', () => { const o = wake; wake = null; return { offer: o }; });
  rec('pane', () => ({}));
  rec('brief', (a) => { if (cfg.fail) throw new Error('stand-in failure'); return cfg.briefs[a.projectRoot] || cfg.empty; });
  api.handle('_log', () => log);
  api.handle('_wake', (a) => { wake = { since: a.since }; api.emit('wake'); return true; });
  api.handle('_input', (events) => {
    const wc = require('electron').BrowserWindow.getAllWindows()[0].webContents;
    for (const e of events) wc.sendInputEvent(e);
    return true;
  });
};
`;

let tmp;
let app;
let runApp;
before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gt-briefv-')));
  app = path.join(tmp, 'app');
  fs.cpSync(ROOT, app, { recursive: true, filter: (from) => !['node_modules', '.git', 'docs'].includes(path.relative(ROOT, from)) });
  fs.symlinkSync(fs.realpathSync(path.join(ROOT, 'node_modules')), path.join(app, 'node_modules'));
  fs.writeFileSync(path.join(app, 'features', 'brief', 'main.js'), STAND);
  ({ runApp } = require(path.join(app, 'scripts', 'ux-harness')));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }));

const HOUR = 3600000;
const EMPTY = { since: Date.now() - 8 * HOUR, now: Date.now(), sinceWhy: 'none', done: [], failed: [], files: [], unknown: [], elsewhere: [] };

// A staged night: a project with two tiles (one "was running" something, so the resume bar is up), and another project.
function stage({ hello = true, running = true } = {}) {
  const base = fs.mkdtempSync(path.join(tmp, 'run-'));
  const shop = path.join(base, 'shop');
  const data = path.join(base, 'data');
  const site = path.join(base, 'site');
  for (const d of [shop, data, site, path.join(shop, 'src')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(shop, 'src', 'checkout.js'), 'const total = 1; // <img src=x onerror="window.pwned=1">\n');
  const pane = (jid, name, cmd) => ({ jid, cwd: shop, accent: 0, name, cmd });
  fs.writeFileSync(path.join(data, 'session.json'), JSON.stringify({ v: 2, windows: [{ v: 2, active: 0, tabs: [{ name: 'Eng', auto: false, cols: 0, focused: 0, panes: [pane('aaaaaa11', 'tests', ''), pane('aaaaaa22', 'docs', running ? 'sleep 100' : '')] }],
    projects: [{ name: 'shop', root: shop, accent: 1, tabs: [0], active: 0 }], activeProject: 0 }] }));
  fs.writeFileSync(path.join(data, 'notice.json'), JSON.stringify({ version: require(path.join(ROOT, 'control.js')).NOTICE.version, acceptedAt: new Date().toISOString() }));

  const now = Date.now();
  const b = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixture.json'), 'utf8'));
  const shift = now - b.now;
  b.since += shift; b.now = now; b.sinceWhy = 'away';
  for (const r of [...b.done, ...b.failed]) r.at += shift;
  b.done[0].claim = 'All 40 tests pass (reports/tests.md) <b>bold</b>';
  b.done[1].jid = 'other999'; b.done[1].open = true; // open, but not in this window
  b.failed[0].open = false;
  Object.assign(b.files[0], { root: shop, total: 9 });
  b.files[0].commits[0].at += shift;
  for (const f of b.files[0].files) if (f.at) f.at += shift;
  b.files[0].files.push({ path: 'gone.txt', change: 'not committed', at: now - HOUR });
  // A second repo BESIDE the project (a worktree): the viewer refuses it, so the brief previews its files itself.
  const beside = path.join(base, 'shop-wt');
  fs.mkdirSync(path.join(beside, 'src'), { recursive: true });
  fs.copyFileSync(path.join(shop, 'src', 'checkout.js'), path.join(beside, 'src', 'checkout.js'));
  b.files.push({ root: beside, label: 'shop-wt', branch: 'fix', commits: [], total: 2,
    files: [{ path: 'src/checkout.js', change: 'committed', at: now - HOUR }, { path: 'gone.txt', change: 'not committed', at: now - HOUR }] });
  b.elsewhere = [{ project: 'site', projectRoot: site, count: 2 }];
  const cfg = path.join(base, 'stand.json');
  fs.writeFileSync(cfg, JSON.stringify({ hello: hello ? { since: now - 9 * HOUR } : null, briefs: { [shop]: b }, empty: { ...EMPTY, sinceWhy: 'none' } }));
  return { shop, env: { GRIDTERM_USER_DATA: data, BRIEF_STAND: cfg } };
}

const HELP = `
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(100); } return null; };
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const stand = async (m, a) => (await window.featureHost.invoke('brief', m, a)).value;
  const calls = async (m) => (await stand('_log')).filter((c) => c.m === m);
  const body = () => $('.brief-overlay .ft-body');
  const key = (keyCode) => stand('_input', [{ type: 'keyDown', keyCode }, ...(keyCode === 'Return' ? [{ type: 'char', keyCode: '\\r' }] : []), { type: 'keyUp', keyCode }]).then(() => wait(250));
  const click = (el) => { const r = el.getBoundingClientRect(); const at = { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), button: 'left', clickCount: 1 };
    return stand('_input', [{ type: 'mouseDown', ...at }, { type: 'mouseUp', ...at }]).then(() => wait(300)); };
  const inTile = () => !!document.activeElement.closest('.pane');
`;

async function run(staged, js, opts = {}) {
  const r = await runApp({ profile: 'existing', root: staged.shop, env: staged.env, delay: 60000, timeout: 70000, ...opts, js: `(async () => { ${HELP}
    const out = {};
    try { ${js} } catch (e) { out.failed = [e.message, e.stack, Object.keys(out)]; }
    return JSON.stringify(out);
  })()` });
  assert.ok(r.ok, `${r.error}\n${r.log}`);
  const v = typeof r.value === 'string' ? JSON.parse(r.value) : r.value;
  assert.strictEqual(v.failed, undefined, JSON.stringify(v.failed));
  return v;
}

test('the offer: one line beside the resume bar, keyboard stays in the tile, Open brief shows the five sections and jumps', { timeout: 120000 }, async () => {
  const s = stage();
  const v = await run(s, `
    out.offer = !!(await until(() => $('.brief-offer')));
    out.offerText = $('.brief-offer').innerText;
    out.bars = !!$('#restore-bar') && $('.brief-offer').getBoundingClientRect().height > 15 && $('#restore-bar').getBoundingClientRect().height > 15
      && $('.brief-offer').getBoundingClientRect().bottom <= $('#restore-bar').getBoundingClientRect().top + 1;
    out.offers = $$('.brief-offer').length;
    const tiles = shownTab(curProject).panes;
    setFocus(tiles[0]); tiles[0].term.focus();
    out.stillInTile = inTile();
    out.panes = (await calls('pane')).map((c) => c.a);
    out.hello = (await calls('hello')).length;

    // scripted input is not the person; a real key is, and only once in 30 s
    const before = (await calls('active')).length;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await wait(200);
    out.scripted = (await calls('active')).length - before;
    await key('Shift'); await key('Shift'); await key('Shift');
    out.real = (await calls('active')).length - before;

    // a question, so that "Waiting on you" has a row
    window.term.write(tiles[1].id, "printf '\\\\033]7501;state=blocked:kind=permission\\\\007'; read -r x\\r");
    await until(async () => (await window.featureHost.invoke('core', 'questions')).value.length);
    setFocus(tiles[0]); tiles[0].term.focus();

    await click($('.brief-offer-open'));
    await until(() => body() && body().querySelector('.brief-files'));
    out.offerGone = !$('.brief-offer');
    out.waiting = $('.brief-waiting').innerText;
    out.headings = $$('.brief-section h3').map((e) => e.textContent);
    out.text = body().innerText;
    out.firstFocused = document.activeElement.classList.contains('brief-row') && document.activeElement.classList.contains('sel');
    await key('Tab');
    out.tabStays = body().contains(document.activeElement);

    // another window's tile: said, not followed
    const rows = () => $$('.brief-done .brief-row');
    rows()[1].click();
    out.otherWindow = rows()[1].innerText;
    out.stillOpen = !!body();
    out.closedRow = [$('.brief-failed .brief-row').tagName, $('.brief-failed .brief-row').innerText];

    // a file preview; Esc goes back, then closes
    const file = () => [...$$('.brief-repo')[1].querySelectorAll('button.brief-file')]; // the repo beside the project
    file().find((e) => e.textContent.includes('gone.txt')).click();
    out.missing = await until(() => /cannot show/.test(body().innerText) && file().find((e) => e.textContent.includes('gone.txt')).innerText);
    file()[0].click();
    out.pre = await until(() => $('.brief-pre') && $('.brief-pre').textContent);
    out.pwned = !!window.pwned || !!body().querySelector('img');
    await key('Escape');
    out.back = !!body() && !!body().querySelector('.brief-files') && !$('.brief-pre');
    await key('Escape');
    out.closed = !body();
    out.keyboardBack = inTile();

    // a file inside the project opens in Runcom's viewer, and the brief gets out of the way
    commands['brief.open']();
    await until(() => body() && body().querySelector('.brief-files'));
    [...$$('.brief-repo')[0].querySelectorAll('button.brief-file')].find((e) => e.textContent.includes('src/checkout.js')).click();
    const viewer = window.features.use('files');
    out.viewed = await until(() => viewer.state().file && viewer.state().file.path);
    out.briefGone = !body();
    viewer.close();
    await wait(300);

    // jump to a tile with Return
    setFocus(tiles[1]); tiles[1].term.focus();
    commands['brief.open']();
    await until(() => body() && body().querySelector('.brief-done'));
    rows()[0].focus();
    await key('Return');
    out.jumped = !body() && curProject && shownTab(curProject).focused === tiles[0] && inTile();

    // another project: its button shows that project's brief, and there is a way back
    commands['brief.open']();
    await until(() => body() && body().querySelector('.brief-other'));
    out.otherLabel = $('.brief-other').textContent;
    $('.brief-other').click();
    out.siteEmpty = await until(() => body().querySelectorAll('.brief-empty').length >= 3 && body().innerText);
    out.backButton = $$('.brief-other').map((e) => e.textContent);
    $(".brief-close").click();
  `);
  assert.ok(v.offer && v.offers === 1, 'one offer line');
  assert.match(v.offerText, /You were away since [\s\S]*⌘⇧P[\s\S]*Open brief[\s\S]*Not now/);
  assert.ok(v.bars, 'the offer and the resume bar are both on screen, one under the other');
  assert.ok(v.stillInTile, 'the keyboard stays in the tile');
  assert.strictEqual(v.hello, 1);
  assert.deepStrictEqual([...new Set(v.panes.map((p) => p.jid))].sort(), ['aaaaaa11', 'aaaaaa22'], 'each tile is told to main at load');
  assert.deepStrictEqual(Object.keys(v.panes[0]).sort(), ['agent', 'cwd', 'id', 'jid', 'kind', 'name', 'project', 'projectRoot', 'state', 'tab', 'text']);
  assert.strictEqual(v.scripted, 0, 'scripted events are not input');
  assert.ok(v.real <= 1, `throttled: ${v.real}`);
  assert.ok(v.offerGone);
  assert.match(v.waiting, /Waiting on you \(1\)[\s\S]*#2 docs/i, 'the waiting tile has a row');
  assert.deepStrictEqual(v.headings.map((t) => t.replace(/ \(\d+\)/, '')), ['Waiting on you', 'Failed or stopped early', 'Done', 'Changed files', 'Cannot tell']);
  assert.match(v.text, /Since .*, when you last pressed a key or clicked in Runcom/);
  assert.match(v.text, /Agent said: “All 40 tests pass \(reports\/tests\.md\) <b>bold<\/b>”/, 'the claim is labelled and stays text');
  assert.match(v.text, /Finished a turn and sent no report/);
  assert.match(v.text, /time unknown/);
  assert.match(v.text, /and 5 more files/);
  assert.match(v.text, /site: 2/);
  assert.ok(v.firstFocused && v.tabStays);
  assert.match(v.otherWindow, /That tile is in another window/);
  assert.ok(v.stillOpen);
  assert.strictEqual(v.closedRow[0], 'DIV');
  assert.match(v.closedRow[1], /tile closed/);
  assert.match(v.missing, /cannot show: it is gone, or outside this folder/);
  assert.match(v.pre, /const total = 1; \/\/ <img/);
  assert.ok(!v.pwned);
  assert.ok(v.back, 'Esc in a preview goes back to the lists');
  assert.ok(v.closed && v.keyboardBack, 'Esc closes and the tile has the keyboard again');
  assert.strictEqual(v.viewed, path.join(s.shop, 'src', 'checkout.js'), 'a file inside the project opens the viewer');
  assert.ok(v.briefGone, 'and the brief is closed');
  assert.ok(v.jumped, 'Return on a row opens its tile');
  assert.strictEqual(v.otherLabel, 'site: 2');
  assert.match(v.siteEmpty, /Nothing is waiting on you[\s\S]*at most the last 24 hours|at most the last 24 hours[\s\S]*Nothing is waiting on you/);
  assert.ok(v.backButton.some((t) => /shop/.test(t)), 'a way back to the first project');
});

test('wake and quiet: nothing during the tour or with nothing to list, Not now by keyboard and click, errors in words', { timeout: 120000 }, async () => {
  const s = stage({ hello: false, running: false });
  const v = await run(s, `
    await wait(2500);
    out.noOffer = !$('.brief-offer');
    const tiles = shownTab(curProject).panes;
    setFocus(tiles[0]); tiles[0].term.focus();

    document.documentElement.classList.add('tour-running');
    await stand('_wake', { since: Date.now() - 7200000 });
    await wait(2000);
    out.quiet = !$('.brief-offer');
    document.documentElement.classList.remove('tour-running');
    out.afterTour = !!(await until(() => $('.brief-offer'), 4000));
    out.wakeAsked = (await calls('offer')).length;
    out.tileKept = inTile();
    await click($('.brief-offer-no'));
    out.dismissed = !$('.brief-offer') && !body();
    out.tileAfterClick = inTile();

    await stand('_wake', { since: Date.now() - 7200000 });
    await until(() => $('.brief-offer'));
    $('.brief-offer-no').focus();
    await key('Escape');
    out.escaped = !$('.brief-offer') && inTile();

    // a closed tile is told to main with what was last known of it
    const jid = tiles[1].jid;
    destroyPane(tiles[1]);
    out.closedView = await until(async () => (await calls('pane')).map((c) => c.a).find((a) => a.state === 'closed' && a.jid === jid));

    // nothing to list: no offer (another project's brief stands for an empty one)
    const real = curProject.root;
    curProject.root = real + '-empty';
    await stand('_wake', { since: Date.now() - 7200000 });
    await wait(2000);
    out.emptyOffer = !$('.brief-offer');
    curProject.root = real;
  `);
  assert.ok(v.noOffer && v.quiet && v.afterTour, JSON.stringify(v));
  assert.ok(v.wakeAsked >= 1);
  assert.ok(v.tileKept && v.dismissed && v.tileAfterClick, 'Not now leaves the keyboard in the tile');
  assert.ok(v.escaped);
  assert.ok(v.closedView && v.closedView.cwd, 'closed tile keeps its last view');
  assert.ok(v.emptyOffer, 'no offer when there is nothing to list');
});

test('a brief that fails says so', { timeout: 60000 }, async () => {
  const s = stage({ hello: false, running: false });
  const cfg = JSON.parse(fs.readFileSync(s.env.BRIEF_STAND, 'utf8'));
  fs.writeFileSync(s.env.BRIEF_STAND, JSON.stringify({ ...cfg, fail: true }));
  const v = await run(s, `
    await wait(2000);
    commands['brief.open']();
    out.text = await until(() => body() && /Could not/.test(body().innerText) && body().innerText);
  `);
  assert.match(v.text, /Could not make the brief: stand-in failure[\s\S]*Esc/);
});

test('screenshots in every appearance', { timeout: 300000, skip: !process.env.BRIEF_SHOTS }, async () => {
  const dir = path.resolve(process.env.BRIEF_SHOTS);
  fs.mkdirSync(dir, { recursive: true });
  for (const look of (process.env.BRIEF_LOOKS || 'classic,void,hud,blueprint,phosphor,aurora').split(',')) {
    for (const what of ['offer', 'brief', 'overview']) {
      const s = stage();
      const shot = path.join(dir, `${look}-${what}.png`);
      await runApp({ profile: 'existing', root: s.shop, env: s.env, appearance: look, shot, delay: 14000, timeout: 40000, js: `(async () => { ${HELP}
        await until(() => $('.brief-offer'));
        ${what === 'brief' ? `
        const tiles = shownTab(curProject).panes;
        await wait(3500); // typed sooner, the shell is not reading yet
        window.term.write(tiles[1].id, "printf '\\\\033]7501;state=blocked:kind=permission\\\\007'; read -r x\\r");
        await until(async () => (await window.featureHost.invoke('core', 'questions')).value.length, 5000);
        commands['brief.open']();
        await until(() => body() && /Waiting on you \\(1\\)/i.test(body().innerText), 5000);` : ''}
        ${what === 'overview' ? `await wait(3500);
        window.term.write(shownTab(curProject).panes[1].id, "printf '\\\\033]7501;state=blocked:kind=permission\\\\007'; read -r x\\r");
        await wait(1500);
        setOverview(true, { focus: true });` : ''}
        return 1; })()` });
      assert.ok(fs.existsSync(shot), shot);
    }
  }
});
