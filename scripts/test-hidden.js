#!/usr/bin/env node
// Tests that need the real window: they start Runcom HIDDEN (never shown, never focused: GRIDTERM_HIDDEN=1) with a
// temporary data folder, shim folder and home, and drive its page through the DevTools port of THAT instance only
// (the port is the one the instance prints for itself; nothing else is attached to). The panes are real shells; the
// runcom CLI is run inside them, as an agent would. No UI automation: no clicks on the screen, no System Events.
//   node scripts/test-hidden.js        (npm run test:hidden)      about 40 s. Quits the instance it starts.
'use strict';
require('./temp-clean');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync('/tmp/gth-');
const dirs = { ud: path.join(tmp, 'ud'), shim: path.join(tmp, 'shim'), home: path.join(tmp, 'home') };
Object.values(dirs).forEach((d) => fs.mkdirSync(d));
// The first-launch notice (control.js) refuses every driving command until accepted: these tests are about other things, so it is accepted
// the way a person's click is stored (the same file); scripts/test-legal.js tests the notice itself.
fs.writeFileSync(path.join(dirs.ud, 'notice.json'), JSON.stringify({ version: require('../control').NOTICE.version, acceptedAt: new Date().toISOString() }) + '\n');
const env = {};
for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GRIDTERM_') && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
Object.assign(env, { HOME: dirs.home, GRIDTERM_HIDDEN: '1', GRIDTERM_USER_DATA: dirs.ud, GRIDTERM_SHIM_DIR: dirs.shim, GRIDTERM_PANES: '2', GRIDTERM_FRESH: '1', GRIDTERM_AUTO_CONFIRM: 'no' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : `  ${detail}`}`); if (!cond) failed++; };

let child;
let ws;
let nextId = 0;
const waiting = new Map();
async function start() {
  child = require('./ux-harness').stopWithMe(spawn(require('./hidden-electron'), ['--remote-debugging-port=0', root], { env, stdio: ['ignore', 'pipe', 'pipe'] }));
  const port = await new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => reject(new Error('no DevTools port from the hidden instance')), 30000);
    child.stderr.on('data', (d) => { buf += d; const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(buf); if (m) { clearTimeout(t); resolve(Number(m[1])); } });
    child.on('exit', () => reject(new Error('the hidden instance exited early')));
  });
  const getPage = () => new Promise((resolve) => http.get(`http://127.0.0.1:${port}/json`, (r) => { let d = ''; r.on('data', (c) => { d += c; }); r.on('end', () => { try { resolve(JSON.parse(d).find((p) => p.type === 'page')); } catch { resolve(null); } }); }).on('error', () => resolve(null)));
  const page = await until(getPage, 30000);
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  ws.onmessage = (m) => { const j = JSON.parse(m.data); const w = waiting.get(j.id); if (w) { waiting.delete(j.id); w(j); } };
}
const js = (expression) => new Promise((resolve, reject) => {
  const id = ++nextId;
  waiting.set(id, (j) => (j.result.exceptionDetails ? reject(new Error(JSON.stringify(j.result.exceptionDetails.exception || j.result.exceptionDetails).slice(0, 300))) : resolve(j.result.result.value)));
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
});
const until = async (fn, ms = 15000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t0 > ms) return v; await sleep(100); } };
// Run a runcom command inside pane `id` (a real shell), as an agent there would; returns what it printed.
let seq = 0;
async function inPane(id, args) {
  const out = path.join(tmp, `o${++seq}.txt`);
  await js(`window.term.write(${id}, ${JSON.stringify(`node "$GRIDTERM_CLI" ${args} > ${out} 2>&1; echo done >> ${out}\r`)})`);
  const done = await until(() => fs.existsSync(out) && /(^|\n)done\n$/.test(fs.readFileSync(out, 'utf8')), 20000);
  if (!done) throw new Error(`"runcom ${args}" in pane ${id} did not finish in 20 s; it printed: ${fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '(nothing)'}`);
  return fs.readFileSync(out, 'utf8').replace(/\n?done\n$/, '');
}
const where = () => js('JSON.stringify({ shown: curProject.name, panes: allPanes().map((p) => [p.id, p.tab.project.name, p.tab.name]) })').then(JSON.parse);
const place = (w, id) => w.panes.find((p) => p[0] === id);

(async () => {
  await start();
  // A tile is in allPanes() before its shell exists: wait for the ids, not the count (a busy machine takes longer).
  if (!await until(async () => { try { return await js('allPanes().length >= 2 && allPanes().every((p) => p.id)'); } catch { return false; } }, 60000)) throw new Error('the first two tiles got no shell in 60 s');
  await sleep(1500); // shells up
  // Two projects: Home (panes 1, 2; tab "grid 1") and "other" (tabs "btab" and "btab2"), with "other" on screen.
  await js(`(async () => { const B = addProject({ name: 'other', root: HOME }); await addTab(1, 'btab', undefined, B); await addTab(1, 'btab2', undefined, B); switchTab(projectTabs(B)[0]); })()`);
  await sleep(1500);
  let w = await where();
  check('setup: two projects, the one the caller is NOT in is showing', w.shown === 'other' && place(w, 1)[1] === 'Home' && place(w, 3)[1] === 'other', JSON.stringify(w));

  // ---- Problem 1: a driver creates a tab; it belongs to the driver's project, not to the one on screen ----
  const out1 = await inPane(1, 'new --tab release-notes --count 3');
  w = await where();
  const ids1 = out1.split('\n').map((l) => Number(l.split(' ')[0])).filter(Boolean);
  check('new --tab from a pane in "Home" while "other" is showing: the new panes are in "Home", in the tab asked for', ids1.length === 3 && ids1.every((id) => place(w, id) && place(w, id)[1] === 'Home' && place(w, id)[2] === 'release-notes'), `${out1} ${JSON.stringify(w)}`);
  check('... and the person\'s view did not move', w.shown === 'other', w.shown);
  const out2 = await inPane(1, 'new --name solo');
  w = await where();
  check('new (no tab) opens in the caller\'s own tab', place(w, Number(out2.split(' ')[0]))[2] === 'grid 1', out2);
  const out3 = await inPane(1, 'new --project other --name nope');
  w = await where();
  check('new --project <other project>: the person is asked (here: "no", as in a hidden instance) and nothing opens there', /did not allow/.test(out3) && !w.panes.some((p) => p[1] === 'other' && p[0] > 4), out3);
  const out4 = await inPane(1, 'save-tab release-notes tpl');
  const out5 = await inPane(1, 'open-tab tpl');
  w = await where();
  const ids5 = (/opened tab \d+ "tpl": ([\d, ]+)/.exec(out5) || [, ''])[1].split(',').map((x) => Number(x.trim())).filter(Boolean);
  check('open-tab opens in the caller\'s project too', ids5.length === 3 && ids5.every((id) => place(w, id)[1] === 'Home'), `${out4} / ${out5}`);
  const out6 = await inPane(1, `move ${ids1[0]} --new-tab moved`);
  const out7 = await inPane(1, 'merge-tab moved release-notes');
  w = await where();
  check('move --new-tab and merge-tab inside the caller\'s project need no question and stay there', /moved pane/.test(out6) && /merged/.test(out7) && place(w, ids1[0])[1] === 'Home' && place(w, ids1[0])[2] === 'release-notes', `${out6} / ${out7}`);
  // pane menu "New Tab": the new tab is in the PANE's project (the menu belongs to a pane), not the one showing
  await js(`(async () => { const p = byId.get(${ids1[1]}); const t = await addTab(0, undefined, undefined, p.tab.project); movePane(p, t, { follow: false }); })()`);

  // ---- Drivers: two drivers in two projects (1 with three workers, 3 with one) ----
  const wk1 = (await inPane(1, 'new --count 3 --name wk')).split('\n').map((l) => Number(l.split(' ')[0])).filter(Boolean);
  if (wk1.length !== 3) throw new Error(`new --count 3 in pane 1 gave ${wk1.length} pane ids`);
  await inPane(1, `send ${wk1.join(',')} --no-enter "task for the workers"`);
  const out8 = await inPane(3, 'new --name solo3');
  const wk3 = out8.split('\n').map((l) => Number(l.split(' ')[0])).filter(Boolean);
  if (wk3.length !== 1) throw new Error(`new in pane 3 gave no pane id; it printed: ${out8}`);
  await inPane(3, `send ${wk3[0]} --no-enter "one job"`);
  const listed = JSON.parse(await inPane(1, 'list --json'));
  const row = (id) => listed.find((x) => x.id === id);
  check('list --json: each worker names its driver, each driver its workers', wk1.every((id) => row(id).driver === 1) && row(1).driving.join() === wk1.join() && row(wk3[0]).driver === 3 && row(3).driving.join() === String(wk3[0]) && row(2).driver === 0, JSON.stringify(listed.map((x) => [x.id, x.driver, x.driving])));
  const plain = await inPane(1, 'list');
  check('list: has DRIVER and DRIVES columns', /DRIVER\s+DRIVES/.test(plain) && new RegExp(`#1\\s+-`).test(plain.split('\n').find((l) => new RegExp(`^\\s*[*+]?${wk1[0]}\\b`).test(l)) || ''), plain);
  await js('setOverview(true)');
  await js("ovState.filter = 'drivers'; renderPanel()");
  const dv = JSON.parse(await js(`JSON.stringify({ counts: overviewCounts(null).drivers, tab: [...document.querySelectorAll('.ov-filters button')].map((b) => b.textContent), rows: [...document.querySelectorAll('#overview .ov-row')].map((r) => [Number(r.dataset.id), r.classList.contains('nested') ? 'worker' : 'driver']), rolls: [...document.querySelectorAll('#overview .ov-roll')].map((r) => r.textContent) })`));
  check('Drivers filter: sits after Done, with its count (two drivers)', dv.tab[dv.tab.length - 1] === 'Drivers 2' && dv.tab[dv.tab.length - 2].startsWith('Done'), JSON.stringify(dv.tab));
  const asList = dv.rows.map((r) => r.join(':')).join(' ');
  check('Drivers filter: each driver is a row with its workers nested under it, in two projects; a pane that drives nobody and is driven by nobody is not listed', dv.rows.length === 6 && dv.rows.filter((r) => r[1] === 'driver').map((r) => r[0]).sort().join() === '1,3' && !dv.rows.some((r) => r[0] === 2) && (() => { const i = dv.rows.findIndex((r) => r[0] === 1); return dv.rows.slice(i + 1, i + 4).every((r) => r[1] === 'worker' && wk1.includes(r[0])); })(), asList);
  check('Drivers filter: a roll-up line per driver (workers, working, need you, done, failed)', dv.rolls.length === 2 && dv.rolls.some((t) => /3 workers: \d+ working · \d+ waiting( \(\d+ failed\))? · \d+ done/.test(t)) && dv.rolls.some((t) => /1 worker: /.test(t)), JSON.stringify(dv.rolls));

  // open-project of a saved project whose folder is already open: a second project; no existing pane becomes the caller's, the view stays
  const shownBefore = (await where()).shown;
  // (saved straight into the store: `save-project` of a project holding the person's panes would ask, and the answer here is no)
  const sv = JSON.stringify(await js("window.term.savedProjectPut('sp', projectSetup(projects.find((x) => x.name === 'Home')), true)"));
  const op = await inPane(1, 'open-project sp');
  const l2 = JSON.parse(await inPane(1, 'list --json'));
  const w2 = await where();
  check('open-project for a project that is already open does not hand over its panes or move the view', !/did not|error/i.test(op) && l2.find((x) => x.id === 2).mine === false && l2.find((x) => x.id === 4).mine === false && w2.shown === shownBefore && (await js('projects.length')) === 3, `${sv} / ${op} ${JSON.stringify(l2.filter((x) => [2, 4].includes(x.id)).map((x) => [x.id, x.mine]))}`);
  // key and send both make the sender the driver, in the list and in the Drivers tab
  const kid = Number((await inPane(1, 'new --name kk')).split(' ')[0]);
  await inPane(1, `key ${kid} ctrl-u`);
  const l3 = JSON.parse(await inPane(1, 'list --json'));
  const viaWindow = JSON.parse(await js("JSON.stringify(ovDrivers().map((e) => [e.d.p.id, e.workers.map((x) => x.p.id).sort((a, b) => a - b)]))"));
  const viaList = Object.entries(l3.filter((x) => x.driving.length).reduce((m, x) => ({ ...m, [x.id]: x.driving }), {})).map(([k, v]) => [Number(k), v]);
  check('the Drivers tab and `runcom list` agree on who drives whom (after send and key)', JSON.stringify(viaWindow.sort((a, b) => a[0] - b[0])) === JSON.stringify(viaList.sort((a, b) => a[0] - b[0])) && l3.find((x) => x.id === kid).driver === 1 && viaWindow.some((e) => e[0] === 1 && e[1].includes(kid)), JSON.stringify([viaWindow, viaList]));

  // ---- Status at a glance: the project strip, three projects in different states ----
  const setState = (id, state) => js(`(() => { const p = byId.get(${id}); p.records.set('t', { state: '${state}', at: Date.now(), msg: 'x' }); renderStatus(p); })()`);
  const clearState = (id) => js(`(() => { const p = byId.get(${id}); p.records.clear(); renderStatus(p); })()`);
  const spPanes = JSON.parse(await js("JSON.stringify(allPanes().filter((p) => p.tab.project.name === 'Home' && p.tab.name !== 'grid 1' ).map((p) => p.id))"));
  const homeIds = JSON.parse(await js("JSON.stringify(allPanes().filter((p) => p.tab.project === projects[0]).map((p) => p.id))"));
  const otherIds = JSON.parse(await js("JSON.stringify(allPanes().filter((p) => p.tab.project === projects[1]).map((p) => p.id))"));
  const thirdIds = JSON.parse(await js("JSON.stringify(allPanes().filter((p) => p.tab.project === projects[2]).map((p) => p.id))"));
  // Home: 2 need you, 1 failed, 1 working; other: 1 need you, 1 done; the third: 1 working. (Everything else at a prompt.)
  // The window drops "working" and "needs you" of a pane that sits at a shell prompt, so these panes really run something.
  const busyIds = [...homeIds.slice(0, 4), ...otherIds.slice(0, 3), thirdIds[0]];
  for (const id of busyIds) await js(`window.term.write(${id}, '\\x15sleep 100\\r')`);
  await sleep(3500);
  await setState(homeIds[0], 'blocked'); await setState(homeIds[1], 'blocked'); await setState(homeIds[2], 'error'); await setState(homeIds[3], 'working');
  await setState(otherIds[0], 'blocked'); await setState(otherIds[1], 'done'); await setState(thirdIds[0], 'working');
  await sleep(700);
  const strip = () => js(`JSON.stringify({ hidden: pjStrip.hidden, h: pjStrip.offsetHeight, chips: [...pjStrip.querySelectorAll('.pj-sc')].map((b) => ({ name: b.querySelector('.sc-name').textContent, cur: b.getAttribute('aria-current') === 'true', counts: [...b.querySelectorAll('.sc-n')].map((n) => n.textContent) })), urgent: (pjStrip.querySelector('.sc-urgent') || {}).textContent || null })`).then(JSON.parse);
  let sg = await strip();
  check('strip: shown with three projects; one chip per project, the current one marked (aria-current), and it is one row of 24 px', !sg.hidden && sg.chips.length === 3 && sg.chips.filter((c) => c.cur).length === 1 && sg.chips.find((c) => c.cur).name === (await js('curProject.name')) && sg.h === 24, JSON.stringify(sg));
  const home = sg.chips.find((c) => c.name === 'Home');
  check('strip: counts are glyph + number + short word, zeros are hidden', home.counts.join('|') === '● 3 waiting (1 failed)|▶ 1 work' && sg.chips.every((c) => c.counts.every((t) => /^(● [1-9]\d* waiting( \([1-9]\d* failed\))?|▶ [1-9]\d* work|✓ [1-9]\d* done)$/.test(t))), JSON.stringify(sg.chips));
  check('strip: the other projects show their own counts', sg.chips.find((c) => c.name === 'other').counts.join('|') === '● 1 waiting|▶ 1 work|✓ 1 done' && sg.chips[2].counts.join('|') === '▶ 1 work', JSON.stringify(sg.chips));
  check('strip: the most urgent item is spelled out once at the right end, project and count only', sg.urgent === '● Home: 3 waiting', String(sg.urgent));
  // ---- ONE rule for "waiting for you": every surface shows the same number, and Cmd-J visits exactly those panes ----
  // Right now (three projects): needs you = homeIds[0], homeIds[1], otherIds[0]; failed = homeIds[2]. Also: a failed pane that was
  // looked at ("mark seen"), a pane that is done (ready to review) and a working one: none of those is waiting.
  await setState(homeIds[4], 'error'); await js(`acknowledge(byId.get(${homeIds[4]}))`);
  await setState(homeIds[5], 'done');
  await sleep(700);
  const expectWaiting = [homeIds[0], homeIds[1], homeIds[2], otherIds[0]].sort((a, b) => a - b);
  const sur = JSON.parse(await js(`(async () => {
    const num = (t) => Number((/(\\d+) waiting/.exec(t) || [])[1] || 0);
    const out = {};
    out.pill = (document.getElementById('pj-attn').textContent || '').replace('⌘J', '').trim();
    out.stripChips = [...pjStrip.querySelectorAll('.pj-sc')].map((b) => num((b.querySelector('.c-need') || {}).textContent || ''));
    out.urgent = (pjStrip.querySelector('.sc-urgent') || {}).textContent;
    out.tabs = tabs.map((t) => Number(t.el.dataset.need || 0));
    ovState.project = null; ovState.filter = 'needs'; setOverview(true); renderPanel();
    out.filterBtn = [...document.querySelectorAll('.ov-filters button')].map((b) => b.textContent).find((t) => /^Waiting/.test(t));
    out.filterRows = [...document.querySelectorAll('#overview .ov-row')].map((r) => Number(r.dataset.id)).sort((a, b) => a - b);
    ovState.filter = 'all'; renderPanel();
    toggleSwitcher();
    out.switcher = [...document.querySelectorAll('.pj-row .pj-need')].map((e) => num(e.textContent));
    closeSwitcher();
    out.elsewhere = document.getElementById('pj-elsewhere').hidden ? '' : document.getElementById('pj-elsewhere').textContent;
    out.waitingPanes = waitingPanes().map((p) => p.id).sort((a, b) => a - b);
    // Cmd-J: the real function, as many presses as there are waiting panes, plus one
    const seen = [];
    for (let i = 0; i < ${expectWaiting.length + 1}; i++) { nextAttention(); seen.push(cur.focused.id); }
    out.cmdJ = seen;
    return JSON.stringify(out); })()`));
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  check('one rule: the pill says "4 waiting (1 failed)": needs you plus failed, nothing else', sur.pill === '● 4 waiting (1 failed)', sur.pill);
  check('one rule: the strip chips add up to the same 4 (a looked-at failed pane, a done pane and a working pane are not in it)', sum(sur.stripChips) === 4, JSON.stringify(sur.stripChips));
  check('one rule: the strip urgent item names the project with the most waiting, in the same word', sur.urgent === '● Home: 3 waiting', sur.urgent);
  check('one rule: the tab counts add up to the same 4', sum(sur.tabs) === 4, JSON.stringify(sur.tabs));
  check('one rule: the Overview Waiting filter says 4 and lists exactly the waiting panes', /^Waiting 4$/.test(sur.filterBtn) && JSON.stringify(sur.filterRows) === JSON.stringify(expectWaiting), JSON.stringify([sur.filterBtn, sur.filterRows, expectWaiting]));
  check('one rule: the project switcher rows add up to the same 4', sum(sur.switcher) === 4, JSON.stringify(sur.switcher));
  check('one rule: "waiting elsewhere" counts only the other projects, in words', /^● \d+ waiting elsewhere$/.test(sur.elsewhere) || sur.elsewhere === '', sur.elsewhere);
  check('one rule: the shared function and the real Cmd-J agree on which panes', JSON.stringify(sur.waitingPanes) === JSON.stringify(expectWaiting), JSON.stringify([sur.waitingPanes, expectWaiting]));
  check('one rule: Cmd-J visits exactly those 4 panes, once each, then comes round to the first again', JSON.stringify(sur.cmdJ.slice(0, 4).slice().sort((a, b) => a - b)) === JSON.stringify(expectWaiting) && new Set(sur.cmdJ.slice(0, 4)).size === 4 && sur.cmdJ[4] === sur.cmdJ[0], JSON.stringify(sur.cmdJ));
  const pj = JSON.parse(await inPane(kid, 'projects --json'));
  check('one rule: runcom projects reports the same panes as waiting for you', sum(pj.map((x) => x.needsYou.length)) === 4, JSON.stringify(pj.map((x) => x.needsYou)));
  await clearState(homeIds[5]);

  // the strip follows a change of state, without a click
  await setState(otherIds[1], 'blocked'); await setState(otherIds[2], 'blocked');
  await sleep(700);
  sg = await strip();
  check('strip: updates when states change (other now has 3 needing you and is the most urgent)', sg.chips.find((c) => c.name === 'other').counts[0] === '● 3 waiting' && sg.urgent === '● other: 3 waiting', JSON.stringify(sg));
  await setState(otherIds[1], 'done'); await clearState(otherIds[2]);
  await sleep(700);
  // click the urgent item: that pane, zoomed
  await js("document.querySelector('#pj-strip .sc-urgent').click()");
  const uz = JSON.parse(await js("JSON.stringify({ zoomedId: cur.zoomed ? cur.zoomed.id : null })"));
  const needyHome = JSON.parse(await js(`JSON.stringify([${homeIds[0]}, ${homeIds[1]}])`));
  check('strip: a click on the urgent item goes to a pane that needs you and zooms it', needyHome.includes(uz.zoomedId) || uz.zoomedId === otherIds[0], JSON.stringify(uz));
  // click a chip: that project, the Overview open and showing only it
  await js("[...document.querySelectorAll('#pj-strip .pj-sc')].find((b) => b.querySelector('.sc-name').textContent === 'other').click()");
  await sleep(300);
  const oc = JSON.parse(await js(`JSON.stringify({ shown: curProject.name, open: ovState.open, project: ovState.project && ovState.project.name, rows: [...document.querySelectorAll('#overview .ov-row')].map((r) => byId.get(Number(r.dataset.id)).tab.project.name), pill: (document.querySelector('.ov-projfilter') || {}).textContent })`));
  check('strip: a click on a chip switches to that project and opens the Overview showing only its panes', oc.shown === 'other' && oc.open && oc.project === 'other' && oc.rows.length > 0 && oc.rows.every((n) => n === 'other') && /Project: other/.test(oc.pill), JSON.stringify(oc));
  await js("document.querySelector('.ov-projfilter').click()");
  const all = JSON.parse(await js("JSON.stringify([...new Set([...document.querySelectorAll('#overview .ov-row')].map((r) => byId.get(Number(r.dataset.id)).tab.project.name))])"));
  check('Overview: the project pill clears the filter', all.length === 3, JSON.stringify(all));
  // one project: nothing extra
  const one = await js("(() => { const keep = projects.slice(); projects.length = 1; renderStrip(); const r = { hidden: pjStrip.hidden, body: document.body.classList.contains('has-strip'), h: pjStrip.offsetHeight }; projects.push(...keep.slice(1)); renderStrip(); return JSON.stringify(r); })()");
  check('strip: with one project it takes no space', JSON.parse(one).hidden && JSON.parse(one).h === 0, one);
  // every appearance: visible (also in ui-min), and the text readable (contrast computed from the real styles)
  await js('loadAppearances()');
  const lum = `const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };`;
  for (const id of ['void', 'phosphor', 'hud', 'aurora', 'blueprint', 'classic']) {
    await js(`applyUiAppearance('${id}')`);
    await sleep(250);
    const res = JSON.parse(await js(`(() => { ${lum}
      const rgb = (s) => { const m = /rgba?\\(([^)]+)\\)/.exec(s); const v = m[1].split(',').map(Number); return { c: v.slice(0, 3), a: v.length > 3 ? v[3] : 1 }; };
      const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const b = rgb(getComputedStyle(e).backgroundColor); if (b.a > 0.99) return b.c; } return [0, 0, 0]; };
      const ratio = (el) => { const f = rgb(getComputedStyle(el).color).c; const b = bgOf(el); const [l1, l2] = [lum(f), lum(b)].sort((x, y) => y - x); return Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100; };
      const out = {};
      const pick = (name, sel) => { const e = document.querySelector(sel); out[name] = e ? ratio(e) : null; };
      pick('name', '#pj-strip .pj-sc:not(.current) .sc-name'); pick('current', '#pj-strip .pj-sc.current .sc-name'); pick('need', '#pj-strip .c-need');
      pick('work', '#pj-strip .c-work'); pick('done', '#pj-strip .c-done'); pick('urgent', '#pj-strip .sc-urgent');
      return JSON.stringify({ vis: pjStrip.offsetHeight, min: document.documentElement.classList.contains('ui-min'), ovHidden: getComputedStyle(document.getElementById('btn-overview')).display === 'none', ratios: out }); })()`));
    const bad = Object.entries(res.ratios).filter(([, v]) => v === null || v < 4.5);
    check(`strip in ${id}: visible (${res.vis} px)${res.min ? ' with the minimal chrome on, where the Overview button stays hidden' : ''}`, res.vis > 0 && (!res.min || res.ovHidden), JSON.stringify(res));
    check(`strip in ${id}: every text is at least 4.5:1 (${Object.entries(res.ratios).map(([k, v]) => `${k} ${v}`).join(', ')})`, bad.length === 0, JSON.stringify(bad));
  }
  await js("applyUiAppearance('void')");
  for (const id of busyIds) { await clearState(id); await js(`window.term.write(${id}, '\\x03')`); }
  await sleep(300);

  // ---- Overview: a click goes to the pane and zooms it ----
  await js("ovState.filter = 'all'; renderPanel()");
  const click = (id, opts = '') => js(`(() => { const r = document.querySelector('#overview .ov-row[data-id="${id}"]'); r.dispatchEvent(new MouseEvent('click', { bubbles: true, ${opts} })); })()`);
  const zoomed = () => js(`JSON.stringify({ shown: curProject.name, tab: cur.name, zoomedId: cur.zoomed ? cur.zoomed.id : null, open: ovState.open, panel: !document.getElementById('overview').hidden })`).then(JSON.parse);
  await click(3);
  let z = await zoomed();
  check('click a row (pane 3, the project on screen): that pane is zoomed and the Overview stays open', z.zoomedId === 3 && z.open && z.panel, JSON.stringify(z));
  await click(1);
  z = await zoomed();
  check('click a pane in ANOTHER project: the window switches project and tab, and that pane is the zoomed one', z.shown === 'Home' && z.tab === 'grid 1' && z.zoomedId === 1 && z.open, JSON.stringify(z));
  await click(2);
  z = await zoomed();
  check('click another row in the same tab: the zoom moves to it', z.zoomedId === 2, JSON.stringify(z));
  await click(wk3[0]);
  z = await zoomed();
  check('click a pane in a third tab of the other project: switched there and zoomed', z.shown === 'other' && z.zoomedId === wk3[0], JSON.stringify(z));
  await click(4, 'altKey: true');
  z = await zoomed();
  check('⌥-click: goes to the pane without zooming it', z.tab === (await js('byId.get(4).tab.name')) && z.zoomedId === null, JSON.stringify(z));
  const key = (id, opts) => js(`(() => { ovState.sel = ovRows.findIndex((r) => r.p.id === ${id}); ovEl.querySelector('.ov-body').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ${opts} })); })()`);
  await js('renderPanel()');
  await key(1, '');
  z = await zoomed();
  check('↵ on a row: go and zoom', z.zoomedId === 1 && z.shown === 'Home', JSON.stringify(z));
  await key(1, 'metaKey: true');
  z = await zoomed();
  check('⌘↵ on the zoomed pane: back to the grid (un-zoom)', z.zoomedId === null, JSON.stringify(z));
  await sleep(300); // the un-zoom refocuses its pane after 30 ms
  await key(2, 'shiftKey: true');
  await sleep(300);
  z = await zoomed();
  check('⇧↵: go to the pane without zooming', z.zoomedId === null && (await js('cur.focused && cur.focused.id')) === 2, JSON.stringify(z));
  // the zoom button un-zooms as before
  await click(2);
  await js(`byId.get(2).el.querySelector('.zoom').click()`);
  z = await zoomed();
  check('the pane\'s zoom button still un-zooms', z.zoomedId === null, JSON.stringify(z));
  // the side list (Overview closed, a pane zoomed)
  await js('setOverview(false)');
  await js('toggleZoom(byId.get(1))');
  await js('renderSide(cur)');
  await js(`document.querySelector('.zoom-side .ov-row[data-id="2"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
  z = await zoomed();
  check('zoom side list: a click on another pane of the tab zooms that one', z.zoomedId === 2, JSON.stringify(z));
  const hints = await js(`JSON.stringify({ foot: (document.querySelector('#overview .ov-keys') || {}).textContent, sheet: COMMAND_LABELS.filter((r) => /Overview: go to/.test(r[1])).map((r) => r[1] + ' ' + r[3]) })`);
  check('footer hint and shortcut sheet name the new keys', /↵ go, full screen/.test(hints) && /⇧↵ go, no zoom/.test(hints) && /⌥-click or ⇧↵/.test(hints), hints);
})().catch((e) => { console.error(e); failed++; }).finally(async () => {
  try { ws && ws.close(); } catch {}
  if (child) { child.kill('SIGTERM'); await sleep(1500); if (child.exitCode === null) child.kill('SIGKILL'); }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `${failed} check(s) FAILED` : 'all checks passed');
  process.exit(failed ? 1 : 0);
});
