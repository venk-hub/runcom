// SPDX-License-Identifier: Apache-2.0
// Acceptance checks for K07 "Say it, get a team" (build/spec/K07.md, reviews/K07-spec.md, SECURITY-REVIEW.md S-K07-*),
// written by the test engineer, not by the module's author. Each test starts a HIDDEN development copy
// (scripts/ux-harness.js) with a stand-in lead (fixtures/lead.js): no AI, no network, nothing shown on screen.
'use strict';
require('../../scripts/temp-clean');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');

const FX = path.join(__dirname, 'fixtures');
const made = [];
const temp = (p) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))); made.push(d); return d; };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

// Source put at the top of every script that runs in the hidden window.
const stage = (PROJ) => `
  const FX = ${JSON.stringify(FX)}, PROJ = ${JSON.stringify(PROJ)}, LOG = PROJ + '/lead.log';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (what, f, ms = 8000) => { for (let t = 0; t < ms; t += 100) { const v = await f(); if (v) return v; await sleep(100); } throw new Error('never happened: ' + what); };
  let probe; features.register('probe', (a) => { probe = a; });
  const tiles = () => probe.getPanes();
  const newTile = async () => { const before = new Set(tiles().map((p) => p.id)); await addPane(cur); const v = await until('a new tile', () => tiles().find((p) => !before.has(p.id))); await sleep(800); return v.id; };
  const type = (id, text) => window.term.write(id, text + '\\r');
  const log = async () => { const r = await window.featureHost.invoke('core', 'file.read', { projectRoot: PROJ, path: LOG }); if (!r.ok) return []; return new TextDecoder().decode(Uint8Array.from(atob(r.value.base64), (c) => c.charCodeAt(0))).trim().split('\\n').map((l) => JSON.parse(l)); };
  const got = async () => (await log()).filter((e) => e.got).map((e) => e.got);
  const starts = async () => (await log()).filter((e) => e.start).map((e) => e.start);
  const clis = async () => (await log()).filter((e) => e.cli);
  const startLead = async (id, plan = 'plan-five.json', opts = '', env = '') => { type(id, env + " bash '" + FX + "/claude-lead' --log '" + LOG + "' --proj '" + PROJ + "' " + (plan ? "--plan '" + (plan[0] === '/' ? plan : FX + '/' + plan) + "' " : '') + opts); await until('the stand-in lead is running', () => tiles().find((p) => p.id === id && /^claude/.test(p.cmd)), 12000); return id; };
  const helper = async (id, mode) => { type(id, "sh '" + FX + "/helper.sh' " + mode); await sleep(1200); };
  const CODES = { Enter: 13, Escape: 27, Tab: 9, ArrowUp: 38, ArrowDown: 40, ' ': 32 };
  const key = (k, mods = {}) => { const code = /^[a-z]$/i.test(k) ? 'Key' + k.toUpperCase() : /^\\d$/.test(k) ? 'Digit' + k : k === ' ' ? 'Space' : k; const kc = CODES[k] || k.toUpperCase().charCodeAt(0);
    (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, code, keyCode: kc, which: kc, bubbles: true, cancelable: true, ...mods })); };
  const SAY = () => key('Enter', { metaKey: true, shiftKey: true });
  const inTile = (id) => document.activeElement === byId.get(id).term.textarea;
  const focusTile = async (id) => { setFocus(byId.get(id)); byId.get(id).term.focus(); await sleep(200); };
  const q = (s) => document.querySelector(s);
  const box = () => q('#ft-say-box') || q('[data-say=box]');
  const list = () => q('[data-say=list]');
  const rows = () => { const scope = (box() && box().querySelector('[data-say=row]')) ? box() : document; return [...scope.querySelectorAll('[data-say=row]')]; };
  const rowText = () => rows().map((r) => r.textContent);
  const messages = () => [box(), list()].filter(Boolean).map((e) => e.textContent).join(' | ');
  const sentence = () => q('[data-say=sentence]');
  const ask = async (text = 'get the churn demo tested') => { SAY(); await sleep(500); const t = sentence(); if (!t) return false; t.focus(); t.value = text; t.dispatchEvent(new Event('input', { bubbles: true })); key('Enter'); await sleep(200); return true; };
  // Ask and wait until the plan is on screen (rows), then past the half second in which Return is ignored.
  const plan = async (n = 5) => { if (!(await ask())) throw new Error('no sentence box: ' + messages()); await until(n + ' plan rows', () => rows().length === n, 14000); await sleep(700); };
  // Where the plan's keys go. The spec says the box; if the plan is elsewhere the list is focused, so later checks still run.
  const toPlan = () => { if (box() && box().querySelector('[data-say=row]')) { if (!box().contains(document.activeElement)) (box().querySelector('[data-say=list]') || box().querySelector('.ft-body')).focus(); } else if (list()) list().focus(); };
  const start = async () => { toPlan(); key('Enter'); await sleep(2500); };
  const toList = async () => { if (!list()) { SAY(); await sleep(300); } if (list() && !list().contains(document.activeElement)) { SAY(); await sleep(300); } if (list() && !list().contains(document.activeElement)) list().focus(); };
  const job = (n) => q('[data-say=job][data-n="' + n + '"]') || q('[data-say=list] [data-say=row][data-n="' + n + '"]');
  const jobText = (n) => { const e = job(n); return e ? (e.dataset.status || '') + ' ' + e.textContent : ''; };
  const pill = () => { const e = q('#ft-pill-say') || q('[data-say=pill]'); return e && !e.hidden ? e.textContent : ''; };
  const byLead = async (lead, n, mode) => { const seen = new Set(tiles().map((p) => p.id)); type(lead, '!new ' + n + ' ' + mode); const p = await until('the lead opened a helper', () => tiles().find((x) => !seen.has(x.id)), 14000); await sleep(2500); return p.id; };
  // the usual scene: the first tile is the lead, a second tile has the keyboard
  const scene = async (planFile, opts, env) => { const lead = tiles()[0].id; await startLead(lead, planFile, opts, env); const other = await newTile(); await focusTile(other); return { lead, other }; };
`;

async function hidden(body, { root = temp('k07-'), env, appearance } = {}) {
  require('./fixtures/make-plans')(root);
  const js = `(async () => { ${stage(root)}\n${body}\n})().then((v) => JSON.stringify(v), (e) => JSON.stringify({ __error: e.message }))`;
  const r = await runApp({ profile: 'existing', root, js, env, appearance, delay: 75000, timeout: 85000 });
  assert.ok(r.ok, `${r.error}\n${r.log}`);
  assert.ok(!(r.value && r.value.__error), r.value && r.value.__error);
  return r.value;
}
const T = { timeout: 120000 };
const none = (v, what) => assert.deepEqual(v, [], what);

test('1. from a driven helper the box names its driver, not another Claude, and the tile does not zoom', T, async () => {
  const v = await hidden(`
    const lead = tiles()[0].id; await startLead(lead);
    const second = await newTile(); await startLead(second);
    const before = new Set(tiles().map((p) => p.id));
    type(lead, '!new 1 hold');
    const h = await until('the lead opened a helper', () => tiles().find((p) => !before.has(p.id) && p.driver === lead), 14000);
    await sleep(2000); await focusTile(h.id); const n0 = (await got()).length; SAY(); await sleep(600);
    return { lead, second, header: (q('[data-say=lead]') || {}).textContent, zoomed: !!cur.zoomed, inBox: !!box() && box().contains(document.activeElement), sent: (await got()).slice(n0) };`);
  assert.match(v.header || '', new RegExp(`#${v.lead}\\b`), 'header names the driver');
  assert.equal(v.zoomed, false);
  assert.ok(v.inBox, 'the keyboard is in the box');
  none(v.sent);
});

test('2. with only shell tiles it says to start Claude and types nothing anywhere', T, async () => {
  const v = await hidden(`
    const a = tiles()[0].id; const b = await newTile(); await sleep(800);
    const before = [await probe.screen(a), await probe.screen(b)];
    SAY(); await sleep(600); const said = messages(); const t = sentence(); if (t) { t.value = 'x'; t.focus(); } key('Enter'); await sleep(1200);
    return { said, before, after: [await probe.screen(a), await probe.screen(b)] };`);
  assert.match(v.said, /(No Claude tile found\. )?Start Claude in a (tile|pane), then try again\./);
  assert.deepEqual(v.after, v.before);
});

test('3. Esc keeps the sentence and gives the keyboard back to the tile', T, async () => {
  const v = await hidden(`
    const { other } = await scene('plan-five.json');
    SAY(); await sleep(500); const t = sentence(); const inBox = document.activeElement === t; t.value = 'abc'; t.dispatchEvent(new Event('input', { bubbles: true }));
    key('Escape'); await sleep(400); const gone = !box(), back = inTile(other);
    SAY(); await sleep(500);
    return { inBox, gone, back, text: (sentence() || {}).value, sent: await got() };`);
  assert.ok(v.inBox, 'typing starts in the sentence box');
  assert.ok(v.gone, 'Esc closes the box');
  assert.ok(v.back, 'the keyboard is back in the old tile');
  assert.equal(v.text, 'abc');
  none(v.sent);
});

test('4. five steps show in the box as 3 now and 2 waiting; an immediate Return does nothing', T, async () => {
  const v = await hidden(`
    await scene('plan-five.json'); await ask();
    await until('rows', () => rows().length === 5, 14000);
    toPlan(); key('Enter'); await sleep(2000);
    const b = box();
    return { inBox: !!b && b.querySelectorAll('[data-say=row]').length === 5, focusInBox: !!b && b.contains(document.activeElement), groups: rows().map((r) => r.dataset.group), text: messages(), button: (q('[data-say=start]') || {}).textContent, starts: await starts() };`);
  none(v.starts, 'Return in the first half second must not start');
  assert.deepEqual(v.groups, ['now', 'now', 'now', 'waits', 'waits']);
  assert.match(v.text, /Can start now · 3/i);
  assert.match(v.text, /Waits( for another)? · 2/i);
  assert.equal(v.button, 'Start 3');
  assert.ok(v.inBox && v.focusInBox, `the plan is in the box and the keyboard stays there: ${JSON.stringify({ inBox: v.inBox, focusInBox: v.focusInBox })}`);
});

test('5. leaving out a step others wait for turns Start off with the reason', T, async () => {
  const v = await hidden(`
    await scene('plan-five.json'); await plan();
    toPlan(); key('ArrowDown'); await sleep(100); key(' '); await sleep(400);
    const off = { disabled: q('[data-say=start]').disabled, text: messages(), rows: rowText() };
    key('Enter'); await sleep(1500); const sent = await starts(); key(' '); await sleep(400);
    return { off, sent, on: !q('[data-say=start]').disabled };`);
  assert.equal(v.off.disabled, true);
  assert.match(v.off.text, /Fix 1 (job|step) first/);
  assert.match(v.off.rows.join('\n'), /Tester is left out/);
  none(v.sent);
  assert.ok(v.on, 'putting it back turns Start on');
});

test('6. Start sends pace 1 and only the ticked steps, exactly as shown, and typing stays in the tile (also S-K07-2)', T, async () => {
  const v = await hidden(`
    const { other } = await scene('plan-five.json'); await plan();
    toPlan(); key('ArrowDown'); key('ArrowDown'); await sleep(100); key(' '); await sleep(100); key('1'); await sleep(300);
    const shown = rowText(); key('Enter'); key('Enter'); await sleep(3000);
    return { shown, starts: await starts(), sends: (await got()).join('\\n').split(/Start (?:this )?plan\\b/).length - 1, inTile: inTile(other), box: !!box(), list: !!list(), listHasFocus: !!list() && list().contains(document.activeElement) };`);
  assert.equal(v.sends, 1, 'one Start message, also with Return pressed twice');
  assert.equal(v.starts.length, 1, 'the lead could read the Start message');
  assert.equal(v.starts[0].pace, 1);
  assert.deepEqual(v.starts[0].jobs.map((j) => j.n).sort(), [1, 2, 4, 5]);
  const shown = v.shown.join('\n');
  for (const j of v.starts[0].jobs) for (const f of [j.role, j.folder, j.result]) assert.ok(shown.includes(f), `sent but not shown: ${f}`);
  assert.ok(!v.box, 'the box closes');
  assert.ok(v.list && !v.listHasFocus, 'the list appears without taking the keyboard');
  assert.ok(v.inTile, 'typing goes to the tile that had the keyboard');
});

test('the plan request tells the lead what to send back', T, async () => {
  const v = await hidden(`await scene('', '--silent'); await ask(); await sleep(1500); return (await got()).find((t) => /^Plan request/.test(t)) || '';`);
  for (const word of ['runcom plan set', 'jobs', 'role', 'agent', 'folder', 'result', 'after']) assert.ok(v.includes(word), `the request does not mention "${word}": ${v}`);
});

test('S-K07-4. the Start message leaves permissions, folder trust and helpers’ questions to the person', T, async () => {
  const v = await hidden(`await scene('plan-five.json'); await plan(); await start(); return (await got()).find((t) => /^Start (this )?plan\\b/.test(t)) || '';`);
  assert.ok(v, 'a Start message arrived');
  assert.doesNotMatch(v, /dangerously|bypass|--yolo|--trust/i);
  assert.doesNotMatch(v.replace(/\b(do not|don't|never)\b[^.]*\./gi, ''), /skip permissions|trust folders/i);
  assert.doesNotMatch(v, /questions? (are|is) yours to answer/i, 'said to the lead, "yours to answer" tells the LEAD to answer helpers');
  assert.match(v, /(do not|never)\b[^.]*\banswer\b|(questions?|prompts?)[^.]*(\bmine\b|for me|for the person|the person)/i);
});

test('S-K07-2. a plan replaced under the cursor is not started by the next Return', T, async () => {
  const v = await hidden(`
    const { lead } = await scene('plan-five.json'); await plan();
    type(lead, '!plan ' + FX + '/plan-changed.json');
    let drawn = false; try { await until('the new plan is drawn', () => rows().length === 1, 9000); drawn = true; } catch {}
    const shown = rowText().join('\\n'); toPlan(); key('Enter'); await sleep(2500);
    return { drawn, shown, starts: await starts() };`);
  if (v.drawn) none(v.starts, 'Return just after the redraw is ignored');
  else for (const st of v.starts) for (const j of st.jobs) assert.ok(v.shown.includes(j.role), 'sent but not on screen: ' + j.role);
  assert.ok(v.drawn, 'the lead’s new plan is not drawn, so the screen shows an old plan');
});

test('7. a step whose tile asks says "Needs you" in the list and the pill, and Return goes there', T, async () => {
  const v = await hidden(`
    const { lead } = await scene('plan-five.json'); await plan(); await start();
    const h = await byLead(lead, 2, 'ask-later'); await sleep(8000);
    const out = { h, row: jobText(2), pill: pill(), cli: (await clis()).filter((c) => c.cli[1] === 'job') };
    await focusTile(lead); await toList(); key('ArrowDown'); await sleep(100); key('Enter'); await sleep(600);
    out.focused = cur.focused.id; out.keyboard = inTile(h); return out;`);
  assert.equal(v.cli[0] && v.cli[0].code, 0, `runcom plan job --pane: ${v.cli[0] && v.cli[0].stderr}`);
  assert.match(v.row, /Needs you/i);
  assert.match(v.pill, /needs you/i);
  assert.equal(v.focused, v.h);
  assert.ok(v.keyboard);
});

test('7b. a helper already asking when the lead reports its tile (a trust prompt) says "Needs you" too', T, async () => {
  const v = await hidden(`
    const { lead } = await scene('plan-five.json'); await plan(); await start();
    const h = await byLead(lead, 2, 'ask'); await sleep(2500);
    const out = { h, row: jobText(2), pill: pill(), cli: (await clis()).filter((c) => c.cli[1] === 'job') };
    await focusTile(lead); await toList(); key('ArrowDown'); await sleep(100); key('Enter'); await sleep(600);
    out.focused = cur.focused.id; out.keyboard = inTile(h); return out;`);
  assert.equal(v.cli[0] && v.cli[0].code, 0, `runcom plan job --pane: ${v.cli[0] && v.cli[0].stderr}`);
  assert.match(v.row, /Needs you/i);
  assert.match(v.pill, /needs you/i);
  assert.equal(v.focused, v.h);
  assert.ok(v.keyboard);
});

test('8. Esc typed in a tile reaches the program and the list stays', T, async () => {
  const v = await hidden(`
    const { lead } = await scene('plan-five.json'); await plan(); await start();
    await focusTile(lead); const had = !!list(); const n = (await log()).filter((e) => e.raw === '\\x1b').length; key('Escape'); await sleep(1000);
    return { had, stays: !!list(), reached: (await log()).filter((e) => e.raw === '\\x1b').length - n };`);
  assert.ok(v.had, 'the list is shown after Start');
  assert.equal(v.reached, 1);
  assert.ok(v.stays);
});

test('9. closing a step’s tile says it closed before it finished', T, async () => {
  const v = await hidden(`
    const { lead } = await scene('plan-five.json'); await plan(); await start();
    const h = await byLead(lead, 2, 'hold'); await sleep(3500);
    const before = jobText(2); closePane(byId.get(h)); await sleep(2500);
    return { before, after: jobText(2) };`);
  assert.match(v.before, /Running|Working/i, 'linked and working first');
  assert.match(v.after, /(Tile|Pane) closed before it finished/);
  assert.doesNotMatch(v.after.replace(/before it finished/, ''), /\b(done|running|working)\b/i);
});

const BAD = ['bad-json', 'bad-missing', 'bad-loop', 'bad-self', 'bad-unknown-after', 'bad-duplicate-n', 'bad-41', 'bad-empty', 'bad-folder-up', 'bad-folder-root', 'bad-newline', 'bad-agent'];
test('10. (S-K07-3) every bad plan fails with a reason and shows no rows', { timeout: 120000 }, async () => {
  const v = await hidden(`
    const { lead } = await scene('', '--silent'); await ask(); await sleep(1000);
    const out = []; let again = false;
    for (const name of ${JSON.stringify(BAD)}) {
      const n = (await clis()).length; type(lead, '!plan ' + PROJ + '/' + name + '.json');
      const c = await until('plan set ran', async () => (await clis())[n]);
      if (again) { await ask(); again = false; }
      await sleep(2500);
      out.push({ name, code: c.code, why: c.stderr, rows: rows().length, said: messages() });
      if (rows().length) { commands['say.clear'](); await sleep(500); if (box()) { key('Escape'); await sleep(300); } again = true; } // accepted: start afresh
    }
    return out;`);
  assert.deepEqual(v.filter((x) => x.rows).map((x) => `${x.name} accepted, ${x.rows} rows`), [], 'bad plans shown as rows');
  assert.deepEqual(v.filter((x) => !x.code || /unknown command/.test(x.why) || !x.why.trim()).map((x) => `${x.name}: code ${x.code} ${x.why.trim()}`), [], 'runcom plan set must fail with a reason');
  assert.match(v[0].said, /(I could|Could) not read/);
});

test('S-K07-3. a field the plan may not have is dropped, never sent', T, async () => {
  const v = await hidden(`const { lead } = await scene('', '--silent'); await ask(); await sleep(500); type(lead, '!plan ' + PROJ + '/extra-field.json'); await sleep(5000); const n = rows().length; if (n) await start(); return { n, starts: await starts(), sent: await got() };`);
  assert.doesNotMatch(v.sent.join('\n'), /dangerously|flags/);
});

test('S-K07-1. plan set and plan job from a tile that is not the lead are refused', T, async () => {
  const v = await hidden(`
    const { other } = await scene('', '--silent'); await ask(); await sleep(500);
    key('Escape'); await sleep(300); await focusTile(other);
    type(other, "runcom plan set --pane " + other + " --request x < '" + FX + "/plan-five.json'; echo SET=$?"); await sleep(3000);
    type(other, "runcom plan job 1 --done nope; echo JOB=$?"); await sleep(3000);
    SAY(); await sleep(800);
    return { screen: await probe.screen(other, 40), rows: rows().length };`);
  assert.match(v.screen, /SET=[1-9]/);
  assert.match(v.screen, /JOB=[1-9]/);
  assert.doesNotMatch(v.screen, /unknown command/, 'runcom plan fails as an unknown command, so who may write is not checked');
  assert.equal(v.rows, 0);
});

test('S-K07-5. plan job --pane accepts only tiles that exist and that the lead opened', T, async () => {
  const v = await hidden(`
    const { lead, other } = await scene('plan-five.json'); await plan(); await start();
    let n = (await clis()).length; type(lead, '!job 1 --pane 99'); const a = await until('cli', async () => (await clis())[n]);
    n = (await clis()).length; type(lead, '!job 2 --pane ' + other); const b = await until('cli', async () => (await clis())[n]);
    return { a, b };`);
  for (const [what, r] of [['a tile that does not exist', v.a], ['a tile the person opened', v.b]]) {
    assert.doesNotMatch(r.stderr, /unknown command/, 'runcom plan job fails as an unknown command');
    assert.notEqual(r.code, 0, what);
  }
});

test('S-K07-5. after a restart a running plan sends nothing and says it is not sure', { timeout: 200000 }, async () => {
  const root = temp('k07-'); const data = temp('k07-ud-');
  const { NOTICE } = require('../../control.js');
  fs.writeFileSync(path.join(data, 'notice.json'), JSON.stringify({ version: NOTICE.version, acceptedAt: new Date().toISOString() }) + '\n');
  // a saved session in this folder too, or the second data folder looks like a first launch (welcome card)
  fs.writeFileSync(path.join(data, 'session.json'), JSON.stringify({ v: 2, windows: [{ v: 2, active: 0, tabs: [{ name: 'proj', auto: false, cols: 0, focused: 0, panes: [{ jid: 'p2f0e59745', cwd: root, accent: 0, name: '', cmd: '' }] }],
    projects: [{ name: 'proj', root, accent: 1, tabs: [0], active: 0 }], activeProject: 0 }] }));
  const env = { GRIDTERM_USER_DATA: data };
  await hidden(`const lead = tiles()[0].id; await startLead(lead); await focusTile(lead); await plan(); await start(); await sleep(1500); return 1;`, { root, env });
  fs.rmSync(path.join(root, 'lead.log'), { force: true });
  const kept = JSON.parse(fs.readFileSync(path.join(data, 'features', 'say.json'), 'utf8')).data;
  const v = await hidden(`
    const lead = tiles()[0].id; await sleep(1500); await startLead(lead); await sleep(6000);
    SAY(); await sleep(800);
    return { sent: await got(), shown: messages(), rows: rowText().join('\\n') };`, { root, env });
  none(v.sent);
  assert.match(v.shown, /Not sure\. Runcom restarted/, `saved before the restart: started=${kept.started}, sendState=${kept.sendState}, rows ${(kept.jobs || []).map((j) => j.state).join(',')}\nshown after:\n${v.rows}`);
});

test('11. clearing an unfinished list asks first, keeps the tiles, and leaves an empty box', T, async () => {
  const v = await hidden(`
    await scene('plan-five.json'); await plan(); await start(); const n = tiles().length;
    await toList(); key('c'); await sleep(400); const c = q('[data-say=confirm]'); const words = c ? c.textContent : '';
    const press = (re) => { const b = [...document.querySelectorAll('[data-say=confirm] button')].find((x) => re.test(x.textContent)); if (b) b.click(); };
    press(/^Keep/); await sleep(300); const kept = !!list();
    await toList(); key('c'); await sleep(300); press(/^Clear/); await sleep(800);
    const out = { words, kept, gone: !list(), pill: pill(), tiles: tiles().length - n };
    SAY(); await sleep(500); out.text = (sentence() || {}).value; out.rows = rows().length; return out;`);
  assert.match(v.words, /Clear the (list|plan)\? .*(tiles|Panes) keep running\./i);
  assert.ok(v.kept, '"Keep it" keeps the list');
  assert.ok(v.gone, '"Clear list" removes it');
  assert.equal(v.pill, '');
  assert.equal(v.tiles, 0);
  assert.equal(v.text, '', 'an empty box');
  assert.equal(v.rows, 0);
});

test('12. forty long steps scroll with the footer visible and readable text in all six looks', T, async () => {
  const v = await hidden(`
    const { } = await scene('', '--silent'); await ask(); await sleep(500);
    type(tiles()[0].id, '!plan ' + PROJ + '/plan-40.json'); await until('40 rows', () => rows().length === 40, 14000);
    await loadAppearances();
    const rgb = (s) => { const m = /rgba?\\(([^)]+)\\)/.exec(s); const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return { c: p.slice(0, 3), a: p.length > 3 ? p[3] : 1 }; };
    const lum = (c) => { const [r, g, b] = c.map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const bg = (e) => { for (; e; e = e.parentElement) { const b = rgb(getComputedStyle(e).backgroundColor); if (b.a > 0.9) return b.c; } return rgb(getComputedStyle(document.body).backgroundColor).c; };
    const ratio = (e) => { const [x, y] = [lum(rgb(getComputedStyle(e).color).c), lum(bg(e))].sort((m, n) => n - m); return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100; };
    const out = {};
    for (const id of ['void', 'phosphor', 'hud', 'aurora', 'blueprint', 'classic']) {
      applyUiAppearance(id); await sleep(300);
      const s = q('[data-say=start]'); const r = s.getBoundingClientRect();
      let sc = rows()[0].parentElement; while (sc && !(sc.scrollHeight > sc.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
      out[id] = { scrolls: !!sc, footer: r.height > 0 && r.bottom <= innerHeight && r.right <= innerWidth, row: ratio(rows()[1]), start: ratio(s) };
    }
    return out;`);
  const wrong = Object.entries(v).filter(([, x]) => !(x.scrolls && x.footer && x.row >= 4.5 && x.start >= 4.5));
  assert.deepEqual(wrong.map(([id, x]) => `${id} ${JSON.stringify(x)}`), []);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-f]{3,8}\b/i, 'no hex colours');
});

test('a lead that is asking gets nothing typed into it; the sentence is kept', T, async () => {
  const v = await hidden(`
    const { lead } = await scene('plan-five.json'); type(lead, '!ask'); await sleep(2000);
    await ask('keep me'); await sleep(2000);
    return { sent: await got(), said: messages(), text: (sentence() || {}).value };`);
  none(v.sent);
  assert.match(v.said, new RegExp('#\\d+ (is waiting for your answer|needs you)\\. Answer it first\\.'));
  assert.equal(v.text, 'keep me');
});

test('no plan in time says "No plan yet." with Keep waiting and Go to the lead', T, async () => {
  const v = await hidden(`window.SAY_WAIT_MS = 2000; await scene('', '--silent'); await ask(); await sleep(6000);
    return { said: messages(), buttons: box() ? [...box().querySelectorAll('button')].map((b) => b.textContent) : [] };`);
  assert.match(v.said, /No plan yet\./);
  assert.ok(v.buttons.includes('Keep waiting') && v.buttons.includes('Go to the lead'), JSON.stringify(v.buttons));
});

test('a lead running as claude.exe is found', T, async () => {
  const v = await hidden(`await scene('plan-five.json', '', 'STANDIN_NAME=claude.exe'); SAY(); await sleep(600); return (q('[data-say=lead]') || {}).textContent || messages();`);
  assert.match(v, /#\d+/);
});

test('markup in a plan is shown as text', T, async () => {
  const v = await hidden(`const { lead } = await scene('', '--silent'); await ask(); await sleep(500); type(lead, '!plan ' + PROJ + '/markup.json'); await sleep(5000);
    return { ran: !!window.__pwned, img: !!document.querySelector('[data-say=row] img, [data-say=row] b'), rows: rowText() };`);
  assert.equal(v.ran, false);
  assert.equal(v.img, false);
  assert.match(v.rows.join(), /<img/);
});
