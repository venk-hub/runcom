// SPDX-License-Identifier: Apache-2.0
// One test per acceptance failure or review nit, in a HIDDEN instance. withApi runs a second copy of the module whose
// api can be made to fail or be watched (the window's own bridge cannot be replaced).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');

const SOURCE = fs.readFileSync(path.join(__dirname, 'renderer.js'), 'utf8');
const HELPERS = `const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (s) => document.querySelector(s);
  const dlg = '#ft-clips-dialog';
  const btn = (root, text) => [...document.querySelectorAll(root + ' button')].find((b) => b.textContent === text && !b.hidden);
  const key = (k) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const typeIn = (v) => { const t = $(dlg + ' textarea'); t.value = v; t.dispatchEvent(new Event('input')); };
  const open = async () => { commands['clips.open'](); await sleep(400); };
  const add = async (v) => { btn('#ft-clips', 'Add text').click(); typeIn(v); btn(dlg, 'Save clip').click(); await sleep(300); };`;
const withApi = (change) => `{ const real = features.register; let setup; features.register = (n, f) => { setup = f; };
  ${SOURCE}
  features.register = real; real('clips', (api) => setup(${change})); }`;

async function run(body) {
  const r = await runApp({ profile: 'existing', js: `(async () => { ${HELPERS} await sleep(1500); return JSON.stringify(await (async () => { ${body} })()); })()` });
  assert.ok(r.ok, r.error + r.log);
  return r.value;
}

test('X1: the pane he opened the panel from has closed: said so, and the keyboard is in a pane', { timeout: 60000 }, async () => {
  const v = await run(`
    const id = (await control.new({ count: 1 })).ids[0]; await sleep(1200);
    goPane(byId.get(id), { zoom: false }); await sleep(200);
    await open(); destroyPane(byId.get(id)); await sleep(500);
    $('#ft-clips .cl-list').focus(); key('Escape'); await sleep(500);
    const said = document.body.innerText.includes('The pane you were in has closed.');
    const inPane = document.activeElement.classList.contains('xterm-helper-textarea');
    const named = document.body.innerText.includes('Typing goes to #' + cur.focused.id);
    key('a'); await sleep(100);
    return { named, said, inPane, after: document.body.innerText.includes('has closed') };`);
  assert.deepEqual(v, { named: true, said: true, inPane: true, after: false });
});

test('nit: the cue claims only typing (⌘ keys still act on panes)', { timeout: 60000 }, async () => {
  assert.equal(await run(`await open(); return $('#ft-clips .cl-cue').textContent;`), 'Typing stays in Clips.');
});

test('nit: a direction override in a pane name or project is written out', { timeout: 60000 }, async () => {
  const v = await run(`
    const fake = { id: 99, name: 'ab\\u202Ecd', title: '', project: 'pr\\u2066oj', projectRoot: '/x', agent: 'codex', busy: true, state: null };
    ${withApi(`{ ...api, getPanes: () => [fake] }`)}
    await open(); await add('x');
    $('#ft-clips .cl-list').focus(); key('s'); await sleep(300);
    return $(dlg + ' .cl-dest').textContent;`);
  assert.equal(v, '#99 ab[U+202E]cd · Codex · idle · pr[U+2066]oj');
});

test('nit: the screen preview already shows a direction override, as it will be saved', { timeout: 60000 }, async () => {
  const v = await run(`
    ${withApi(`{ ...api, screen: async () => 'safe \\u202Egnp.exe' }`)}
    await open(); btn('#ft-clips', 'Save from pane').click(); await sleep(300);
    return $(dlg + ' textarea').value;`);
  assert.equal(v, 'safe [U+202E]gnp.exe');
});

test('nit: a pane that cannot be read says so', { timeout: 60000 }, async () => {
  const v = await run(`
    ${withApi(`{ ...api, screen: async () => { throw new Error('boom'); } }`)}
    await open(); btn('#ft-clips', 'Save from pane').click(); await sleep(300);
    return [$('#ft-clips .cl-status').textContent, !!$(dlg)];`);
  assert.deepEqual(v, ['Could not read that pane. Nothing was saved.', false]);
});

test('nit: Esc keeps what was typed in "Add text"; Cancel drops it; a save empties it', { timeout: 60000 }, async () => {
  const v = await run(`
    await open(); const out = [];
    const reopen = async () => { btn('#ft-clips', 'Add text').click(); await sleep(100); out.push($(dlg + ' textarea').value); };
    await reopen(); typeIn('half a note'); key('Escape'); await sleep(200);
    await reopen(); btn(dlg, 'Cancel').click(); await sleep(200);
    await reopen(); typeIn('kept'); btn(dlg, 'Save clip').click(); await sleep(300);
    await reopen();
    return out;`);
  assert.deepEqual(v, ['', 'half a note', '', '']);
});

test('nit: a redraw keeps the keyboard on "Try again"', { timeout: 60000 }, async () => {
  const v = await run(`
    ${withApi(`{ ...api, invoke: (m, a) => (m === 'list' ? Promise.reject(new Error('boom')) : api.invoke(m, a)) }`)}
    await open();
    const b = btn('#ft-clips', 'Try again'); b.focus(); b.click(); await sleep(300);
    return document.activeElement.textContent;`);
  assert.equal(v, 'Try again');
});

test('nit: a window closing with the send dialog open releases its hold', { timeout: 60000 }, async () => {
  const v = await run(`
    const calls = [];
    ${withApi(`{ ...api, invoke: (m, a) => { calls.push(m); return api.invoke(m, a); } }`)}
    await open(); await add('x');
    $('#ft-clips .cl-list').focus(); key('s'); await sleep(300);
    window.dispatchEvent(new Event('pagehide'));
    return calls.filter((m) => m === 'hold' || m === 'release');`);
  assert.deepEqual(v, ['hold', 'release']);
});

test('nit: a clip removed from another window is not typed from an open dialog', { timeout: 60000 }, async () => {
  const v = await run(`
    const got = [];
    ${withApi(`{ ...api, getPanes: () => [{ id: 99, name: 'x', title: '', project: '', projectRoot: '', agent: 'codex', busy: true, state: null }], sendText: async () => { got.push(1); return { result: 'typed' }; } }`)}
    await open(); await add('x');
    $('#ft-clips .cl-list').focus(); key('s'); await sleep(300);
    await window.featureHost.invoke('clips', 'clear'); await sleep(300);
    $(dlg + ' .cl-dest').click(); btn(dlg, 'Type into pane').click(); await sleep(500);
    return [$(dlg + ' .cl-out').textContent, got.length];`);
  assert.deepEqual(v, ['That clip was removed. Nothing was typed.', 0]);
});

test('QA 1: a destination row says which agent is in the pane', { timeout: 60000 }, async () => {
  const v = await run(`
    const fake = { id: 99, name: '', title: '', project: 'proj', projectRoot: '/x', agent: 'codex', busy: true, state: null };
    ${withApi(`{ ...api, getPanes: () => [fake, { ...fake, id: 100, agent: 'claude' }] }`)}
    await open(); await add('x');
    $('#ft-clips .cl-list').focus(); key('s'); await sleep(300);
    return [...document.querySelectorAll(dlg + ' .cl-dest')].map((d) => d.textContent);`);
  assert.deepEqual(v, ['#99 · Codex · idle · proj', '#100 · Claude Code · idle · proj']);
});

test('QA 2: a pane found asking is shown as "needs you" and not offered again until it is chosen', { timeout: 60000 }, async () => {
  const v = await run(`
    const fake = { id: 99, name: '', title: '', project: 'proj', projectRoot: '/x', agent: 'codex', busy: true, state: null };
    ${withApi(`{ ...api, getPanes: () => [fake], questions: async () => [{ pane: 99, kind: 'permission' }] }`)}
    await open(); await add('x');
    $('#ft-clips .cl-list').focus(); key('s'); await sleep(300);
    const row = () => $(dlg + ' .cl-dest');
    const look = () => [row().textContent.includes('needs you'), btn(dlg, 'Type into pane').disabled];
    row().click(); btn(dlg, 'Type into pane').click(); await sleep(400);
    const refused = look();
    row().click(); await sleep(100);
    return [refused, look()];`);
  assert.deepEqual(v, [[true, true], [false, false]]);
});

test('QA: a source with no agent and no pane name is just its number and project', { timeout: 60000 }, async () => {
  const v = await run(`
    ${withApi(`{ ...api, invoke: async (m, a) => (m === 'list' ? { clips: [{ id: 'c1', at: Date.now(), kind: 'report', pane: 1, project: 'proj', agent: '', paneName: '', text: 'x', draft: 'x' }], removed: 0, refused: '', max: 40 } : api.invoke(m, a)) }`)}
    await open();
    return $('#ft-clips .cl-badge').textContent;`);
  assert.equal(v, '#1 · proj');
});

test('QA 3: the panel takes its width from the grid and covers no pane; closing gives it back', { timeout: 60000 }, async () => {
  const v = await run(`
    await control.new({ count: 3 }); await sleep(1500);
    await open(); await sleep(300);
    const left = $('#ft-clips').getBoundingClientRect().left;
    const covered = cur.panes.filter((p) => p.el.getBoundingClientRect().right > left + 1).length;
    commands['clips.open'](); await sleep(300);
    return [covered, $('#workspace').style.paddingRight];`);
  assert.deepEqual(v, [0, '']);
});

test('a screen copy being trimmed is not lost by Esc; Cancel drops it', { timeout: 60000 }, async () => {
  const v = await run(`
    ${withApi(`{ ...api, screen: async () => 'one\\ntwo' }`)}
    await open();
    const from = async () => { btn('#ft-clips', 'Save from pane').click(); await sleep(300); return $(dlg + ' textarea').value; };
    await from(); typeIn('two'); key('Escape'); await sleep(300);
    const kept = await from(); btn(dlg, 'Cancel').click(); await sleep(300);
    return [kept, await from()];`);
  assert.deepEqual(v, ['two', 'one\ntwo']);
});

test('Clips does not open behind another feature\'s card and take its keyboard', { timeout: 60000 }, async () => {
  const v = await run(`
    commands['playbooks.open'](); await sleep(600);
    commands['clips.open'](); await sleep(500);
    return [!!$('#ft-clips'), !!document.activeElement.closest('#ft-playbooks')];`);
  assert.deepEqual(v, [false, true]);
});

test('"needs you" goes when the refused pane moves on', { timeout: 60000 }, async () => {
  const v = await run(`
    const fake = { id: 99, name: '', title: '', project: 'proj', projectRoot: '/x', agent: 'codex', busy: true, state: null };
    let changed;
    ${withApi(`{ ...api, getPanes: () => [{ ...fake }], questions: async () => [{ pane: 99, kind: 'permission' }], onPaneState: (f) => { changed = f; return () => {}; } }`)}
    await open(); await add('x');
    $('#ft-clips .cl-list').focus(); key('s'); await sleep(300);
    $(dlg + ' .cl-dest').click(); btn(dlg, 'Type into pane').click(); await sleep(400);
    fake.state = 'working'; changed(); await sleep(100);
    return [$(dlg + ' .cl-dest').textContent.includes('working'), btn(dlg, 'Type into pane').disabled];`);
  assert.deepEqual(v, [true, false]);
});
