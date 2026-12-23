#!/usr/bin/env node
// The exact words of the three permission questions (beginner revamp), checked twice: the text builder
// on its own, and the questions control.js really raises, captured on their way to the window. Plain Node, no app.
// The native macOS sheet itself cannot be shown in a hidden run; main.js's button order is checked from its source.
'use strict';
require('./temp-clean');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const control = require('../control');
const ct = require('../bin/consent-text');
const { build } = ct;

test('control sheet, one named tile: exact text, buttons, Return on "Not now"', () => {
  const q = build({ level: 'drive', asker: 'Claude 1', targets: ['\u201ctests\u201d'], checkbox: true });
  assert.equal(q.message, 'Let Claude 1 take control of \u201ctests\u201d?');
  assert.equal(q.detail, 'Claude 1 wants to type into \u201ctests\u201d, read what it shows, run commands there, and rename, move or close it, as if you were doing it yourself. '
    + 'This lasts until you quit Runcom. Claude 1 also gets what it has: its messages, the tiles it opened, and anything it is allowed to control.\n\nOnly say yes if you asked Claude 1 to use other tiles as helpers.');
  assert.deepEqual(q.buttons, ['Let it take control', 'Not now']);
  assert.equal(q.checkbox, 'Also let it take control of the other tiles in this tab');
});

test('control sheet, two tiles (the wording a beginner reads)', () => {
  const q = build({ level: 'drive', asker: 'Claude 1', targets: ['\u201ctests\u201d', '\u201cdocs\u201d'] });
  assert.equal(q.message, 'Let Claude 1 take control of \u201ctests\u201d and \u201cdocs\u201d?');
  assert.match(q.detail, /^Claude 1 wants to type into \u201ctests\u201d and \u201cdocs\u201d, read what they show, run commands there, and rename, move or close them, as if you were doing it yourself\. This lasts until you quit Runcom\. Claude 1 also gets what they have: their messages, the tiles they opened, and anything they are allowed to control\./);
  assert.equal(q.checkbox, '');
});

test('read sheet: exact text; it cannot type or run anything', () => {
  const q = build({ level: 'read', asker: 'Tile 4', targets: ['\u201ctests\u201d'], checkbox: true });
  assert.equal(q.message, 'Let Tile 4 look at what \u201ctests\u201d shows?');
  assert.equal(q.detail, 'It can read what it shows, including what scrolled by, what it was last asked and the messages waiting for it, see which folder and program it is in, and save how the tab is laid out. It cannot type or run anything. This lasts until you quit Runcom.');
  assert.match(build({ level: 'read', asker: 'Tile 4', targets: ['Tile 2', 'Tile 3'] }).detail, /^It can read what they show, including what scrolled by, what they were last asked and the messages waiting for them, see which folders and programs they are in, and save how the tab is laid out\. It cannot type or run anything\./);
  assert.deepEqual(q.buttons, ['Let it look', 'Not now']);
  assert.equal(q.checkbox, 'Also let it look at the other tiles in this tab');
  assert.equal(build({ level: 'read', asker: 'Tile 4', targets: ['Tile 2', 'Tile 3'] }).message, 'Let Tile 4 look at what Tile 2 and Tile 3 show?');
});

test('lead sheet: exact text, says who asked, says Runcom sends the target a note at once', () => {
  const q = build({ asDriver: true, askedBy: 'Tile 4', targets: ['Claude 1'], mates: ['\u201ctests\u201d', '\u201cdocs\u201d'] });
  assert.equal(q.message, 'Let Claude 1 lead this tab?');
  assert.equal(q.detail, 'Claude 1 will be able to type into, look at, and run commands in the other tiles of this tab (\u201ctests\u201d and \u201cdocs\u201d) and in tiles it opens, and to rename, move or close them, until you quit Runcom. '
    + 'It also gets what those tiles have: their messages, the tiles they opened, and anything they are allowed to control. Runcom sends it a short note about this now.'
    + '\n\nAsked by Tile 4, which then also controls Claude 1 and everything Claude 1 can control. Only say yes if you asked Claude 1 to run helpers.'
    + '\n\nLead: Claude 1\nAsked by: Tile 4');
  assert.deepEqual(q.buttons, ['Let it lead', 'Not now']);
  assert.match(build({ asDriver: true, askedBy: 'Tile 4', targets: ['Claude 1'], mates: [] }).detail, /\(there are none yet\)/);
});

test('every sheet: two buttons, the second is "Not now"; many tiles are summarised; another tab is said', () => {
  for (const q of [build({ level: 'drive', asker: 'Tile 1', targets: ['Tile 2'] }), build({ level: 'read', asker: 'Tile 1', targets: ['Tile 2'] }), build({ asDriver: true, askedBy: 'Tile 1', targets: ['Tile 2'], mates: [] })]) {
    assert.equal(q.buttons.length, 2);
    assert.equal(q.buttons[1], 'Not now');
  }
  assert.match(build({ level: 'drive', asker: 'Tile 1', targets: ['Tile 2', 'Tile 3', 'Tile 4', 'Tile 5'] }).message, /^Let Tile 1 take control of Tile 2, Tile 3 and 2 more tiles\?$/);
  assert.match(build({ level: 'drive', asker: 'Tile 1', targets: ['Tile 2'], where: ['Tile 2 is in tab "work"'] }).detail, /\n\nTile 2 is in tab "work"\.$/);
});

test('main.js: the sheet uses the sheet\'s two buttons and Return/Esc press the second (the safe) one', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const line = src.split('\n').find((l) => l.includes('type: \'question\', message: q.message'));
  assert.ok(line, 'the dialog call was not found');
  assert.match(line, /buttons: Array\.isArray\(q\.buttons\) && q\.buttons\.length === 2 \? q\.buttons\.map\(String\) : \['Allow', "Don't Allow"\], defaultId: 1, cancelId: 1/);
  assert.match(src, /return \{ ok: r\.response === 0, checked: !!r\.checkboxChecked \};/, 'only the first button allows');
});

// ---- the questions control.js really raises ----
function server(cmds = { 1: 'claude', 2: 'zsh', 3: 'zsh', 4: 'zsh' }, nameOf = { 2: 'tests', 3: 'docs' }) {
  const dir = fs.mkdtempSync('/tmp/gtcs-');
  const sock = path.join(dir, `control-${process.pid}.sock`);
  const wc = { id: 1, isDestroyed: () => false };
  const panes = new Map();
  const creds = {};
  const ids = Object.keys(cmds).map(Number);
  for (const id of ids) { panes.set(id, { p: { process: cmds[id].split(' ')[0], pid: 0, written: '', write() {} }, wc, lastOut: 0, taps: new Set(), cmd: cmds[id] }); creds[id] = control.issueCredential(id); }
  const asked = [];
  const srv = control.start({ notice: control.noticeAccepted, sockPath: sock, panes, shellName: 'zsh', cwdOf: async () => dir, mailDir: path.join(dir, 'mail'), home: dir, peerCheck: async () => true,
    ask: async (_wc, op) => (op === 'state' ? ids.map((id) => ({ id, tab: 'work', tabIndex: 1, pane: id, name: nameOf[id] || '' })) : op === 'bracketed' ? false : op === 'read' ? { text: '' } : {}),
    consent: async (_wc, q) => { asked.push(q); return { ok: false, checked: false }; } });
  const call = (from, op, args) => new Promise((resolve) => {
    const c = net.connect(sock); let d = '';
    c.on('connect', () => c.write(JSON.stringify({ op, args, from, cred: creds[from] }) + '\n'));
    c.on('data', (x) => { d += x; }); c.on('end', () => resolve(JSON.parse(d))); c.on('error', () => resolve({ ok: false }));
  });
  return { asked, call, close: () => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('control.js raises exactly these questions: control (claude asking, two named tiles), read, lead', { timeout: 30000 }, async () => {
  const s = server();
  await s.call(1, 'send', { target: '2,3', text: 'x' });
  await s.call(1, 'read', { target: '4', lines: 5 });
  await s.call(4, 'send', { target: '1', text: 'x', asDriver: true });
  s.close();
  const [ctl, rd, lead] = s.asked;
  assert.equal(ctl.message, 'Let Claude #1 take control of #2 \u201ctests\u201d and #3 \u201cdocs\u201d?');
  assert.match(ctl.detail, /^Claude #1 wants to type into #2 \u201ctests\u201d and #3 \u201cdocs\u201d, read what they show/);
  assert.match(ctl.detail, /\n\nAsked about: #2 \u201ctests\u201d \(zsh in [^)]+\); #3 \u201cdocs\u201d \(zsh in [^)]+\)\.\nAsking: Claude #1 \(claude in [^)]+\)\.$/);
  assert.equal(ctl.checkbox, 'Also let it take control of the other tiles in this tab');
  assert.deepEqual(ctl.buttons, ['Let it take control', 'Not now']);
  assert.equal(rd.message, 'Let Claude #1 look at what Tile #4 shows?');
  assert.deepEqual(rd.buttons, ['Let it look', 'Not now']);
  assert.equal(lead.message, 'Let Claude #1 lead this tab?');
  assert.match(lead.detail, /Asked by Tile #4 \(zsh in [^)]+\), which|Asked by Tile #4, which then also controls Claude #1 and everything Claude #1 can control\./);
  assert.match(lead.detail, /\n\nLead: Claude #1 \(claude in [^)]+\)\nAsked by: Tile #4 \(zsh in [^)]+\)$/);
  assert.deepEqual(lead.buttons, ['Let it lead', 'Not now']);
});

test('"Not now" changes nothing and the refusal still stands for a minute (the same grants as before)', { timeout: 30000 }, async () => {
  const s = server();
  const first = await s.call(1, 'send', { target: '2', text: 'x' });
  const again = await s.call(1, 'send', { target: '2', text: 'x' });
  s.close();
  assert.equal(first.ok, false);
  assert.match(first.error, /the person did not allow pane 1 to type into pane 2; nothing was done/);
  assert.match(again.error, /asked less than a minute ago/);
  assert.equal(s.asked.length, 1, 'the second attempt did not ask again');
});

test('the other-project question: the same words and tile names as the sheets, the refusal is the second (default) button', () => {
  const q = ct.buildProject({ asker: 'Claude #1', askerFull: 'Claude #1 (claude in ~/api)', home: 'api', project: 'docs', verb: 'open tiles' });
  assert.equal(q.message, 'Let Claude #1 work in “docs” too?');
  assert.match(q.detail, /Claude #1 works in “api”\. If you let it, until you quit Runcom it can open tiles in “docs”/);
  assert.match(q.detail, /Asking: Claude #1 \(claude in ~\/api\)\./);
  assert.deepEqual(q.buttons, ['Let it', ct.NOT_NOW]);
  assert.doesNotMatch(q.message + q.detail, /Allow/);
});

test('tiles are identified as the window does: #N, name, program and folder; "Claude" only for a program that really is claude', { timeout: 30000 }, async () => {
  const s = server({ 1: 'claude --resume abc', 2: 'ssh prod', 3: 'vim /home/me/notes/claude/todo', 4: 'node /x/node_modules/@anthropic-ai/claude-code/cli.js' }, { 2: 'prod', 3: '' });
  await s.call(3, 'send', { target: '2', text: 'x' });       // a vim whose file path contains "claude" asks about the ssh tile
  await s.call(4, 'read', { target: '2' });                  // claude-code run through node asks to read it
  s.close();
  const [ctl, rd] = s.asked;
  assert.match(ctl.message, /^Let Tile #3 take control of #2 \u201cprod\u201d\?$/, 'a vim editing a file named claude is not "Claude"');
  assert.match(ctl.detail, /Asked about: #2 \u201cprod\u201d \(ssh prod in [^)]+\)\./, 'the sheet says which tile runs ssh, and where');
  assert.match(ctl.detail, /Asking: Tile #3 \(vim \/home\/me\/notes\/claude\/todo in /);
  assert.match(rd.message, /^Let Claude #4 look at what #2 \u201cprod\u201d shows\?$/, 'claude-code started through node is Claude');
});

test('a tile name cannot smuggle quotes, line breaks or a long text into the sheet', { timeout: 30000 }, async () => {
  const s = server({ 1: 'zsh', 2: 'zsh' }, { 2: 'a\u201d and #9 \u201cb\nLet it' + 'x'.repeat(100) });
  await s.call(1, 'send', { target: '2', text: 'x' });
  s.close();
  const [ctl] = s.asked;
  assert.ok(!/\n.*Let it x/.test(ctl.message), 'no line break in the title');
  assert.ok(ctl.message.length < 160, 'the name is cut: ' + ctl.message.length);
  assert.match(ctl.message, /^Let Tile #1 take control of #2 \u201c[^\u201d]+\u201d\?$/);
});

test('a long folder or name is shortened in the middle with an ellipsis, the last part of a path whole', () => {
  const ct = require('../bin/consent-text');
  assert.equal(ct.shorten('/tmp/short'), '/tmp/short');
  const f = ct.shorten('/private/tmp/a-very-long-folder-name-for-testing-the-sheet');
  assert.ok(f.length <= 40 && f.includes('…') && f.endsWith('/a-very-long-folder-name-for-testing-the-sheet'.slice(-(f.length - f.indexOf('…') - 1))), f);
  const g = ct.shorten('/Users/someone/work/projects/client-name/final');
  assert.ok(g.endsWith('/final') && g.includes('…') && g.length <= 40, g);
  const n = ct.shorten('Abcdefghijklmnopqrstuvwxyz-0123456789-the-end-of-it-all', 24);
  assert.ok(n.length <= 24 && /^Abcdefghijkl….+all$/.test(n) || n.includes('…'), n);
  assert.ok(!/…$/.test(ct.shorten('/tmp/' + 'x'.repeat(60) + '/last')), 'the end of a path is never the cut');
});
