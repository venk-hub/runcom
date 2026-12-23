'use strict';
// node --test features/teach/test.js : temporary folders only.
require('../../scripts/temp-clean');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const notes = require('../memory/notes');
const init = require('../../bin/init');
const { makeHost } = require('../host');
const lessons = require('./lessons');

const tmp = (p = 'teach-') => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const at = (root, name) => path.join(root, name);
const bytes = (root, name) => { try { return fs.readFileSync(at(root, name)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const put = (root, name, text) => fs.writeFileSync(at(root, name), text);
const eq = (root, name, want) => assert.deepEqual(bytes(root, name), want === null ? null : Buffer.from(want), `${name}: ${JSON.stringify(String(bytes(root, name)))}`);

// main.js through the real host, with a temporary userData
function app() {
  const userData = tmp('teach-ud-');
  const host = makeHost({ userData: () => userData, names: ['teach'] });
  const call = (m, a) => host.invoke('teach', m, a);
  const go = async (root, change) => {
    const p = await call('preview', { root, change });
    assert.ok(p.ok, p.error);
    return call('apply', { root, change, token: p.token });
  };
  return { userData, call, go };
}
const add = (text) => ({ kind: 'add', text });
const LESSON = 'Use tabs, not spaces';
const ID = lessons.idOf(LESSON);

const SHAPES = {
  missing: null,
  empty: '',
  'BOM only': '\uFEFF',
  lf: '# Mine\n\nText.\n',
  'blank line at the end': '# Mine\n\n',
  crlf: '# Mine\r\n\r\nText.\r\n',
  'crlf, no final newline': '# Mine\r\nText.',
  'BOM, crlf': '\uFEFF# Mine\r\n',
  'no final newline': '# Mine\nText.',
  'gridterm block': '# Mine\n\n<!-- gridterm:start sep=1 -->\n## Runcom\n<!-- gridterm:end -->\n',
};

for (const [shape, had] of Object.entries(SHAPES)) {
  test(`exact bytes back, by remove and by undo: ${shape}`, async () => {
    for (const how of ['remove', 'undo']) {
      const root = tmp();
      const a = app();
      if (had !== null) for (const n of lessons.NAMES) put(root, n, had);
      const r = await a.go(root, add(LESSON));
      assert.ok(r.ok, r.error);
      for (const n of ['CLAUDE.md', 'AGENTS.md']) {
        const now = bytes(root, n).toString();
        assert.ok(now.startsWith(had || ''), 'what was there is untouched');
        assert.ok(now.includes(`- ${LESSON}`));
        if (had && had.includes('\r\n')) assert.ok(!/[^\r]\n/.test(now), 'CRLF kept');
      }
      if (how === 'undo') assert.ok((await a.call('undo', { root })).ok);
      else assert.ok((await a.go(root, { kind: 'remove', id: ID })).ok);
      for (const n of ['CLAUDE.md', 'AGENTS.md']) eq(root, n, had);
      // a RUNCOM.md Runcom made stays as the empty template after a remove, and is gone after an undo
      eq(root, 'RUNCOM.md', had === null && how === 'remove' ? notes.template() : had);
      assert.deepEqual(fs.readdirSync(root).filter((f) => /tmp|lock/.test(f)), []);
    }
  });
}

test('preview writes nothing and shows exactly what is added', async () => {
  const root = tmp();
  put(root, 'CLAUDE.md', '# Mine\n');
  const a = app();
  const p = await a.call('preview', { root, change: add(`  ${LESSON}\n`) });
  assert.deepEqual(p.files.map((f) => f.action), ['add', 'create', 'create']);
  assert.deepEqual(p.files[0].added, ['<!-- runcom:lessons:start sep=1 -->', '## Lessons (from corrections the person made)', '', `- ${LESSON}`, lessons.END]);
  assert.deepEqual(fs.readdirSync(root), ['CLAUDE.md']);
  const r = await a.call('apply', { root, change: add(LESSON), token: p.token });
  assert.equal(r.id, ID);
  assert.equal(r.createdNotesHash, notes.read(root).hash);
  eq(root, 'CLAUDE.md', `# Mine\n\n${p.files[0].added.join('\n')}\n`);
  const again = await a.go(root, add('Second lesson'));
  assert.equal(again.createdNotesHash, '');
  assert.match(bytes(root, 'CLAUDE.md').toString(), new RegExp(`- ${LESSON}\n- Second lesson\n`));
});

test('a note added inside the markers by runcom remember survives', async () => {
  const root = tmp();
  const a = app();
  await a.go(root, add(LESSON));
  notes.add(root, { text: 'the port is 8080', section: 'Still open' });
  await a.go(root, add('Second'));
  await a.go(root, { kind: 'remove', id: ID });
  await a.go(root, { kind: 'remove', id: lessons.idOf('Second') });
  const text = bytes(root, 'RUNCOM.md').toString();
  assert.match(text, /the port is 8080/);
  assert.doesNotMatch(text, /runcom:lessons|## Lessons/);
});

test('the gridterm block of init is left as it is', async () => {
  const root = tmp();
  const a = app();
  await a.go(root, add(LESSON));
  assert.ok(init.setUp(root).ok);
  const block = /<!-- gridterm:start[\s\S]*gridterm:end -->/.exec(bytes(root, 'CLAUDE.md').toString())[0];
  await a.go(root, { kind: 'remove', id: ID });
  const now = bytes(root, 'CLAUDE.md').toString();
  assert.ok(now.includes(block));
  assert.doesNotMatch(now, /runcom:lessons/);
});

test('edit: same place, metadata follows, undo puts both back', async () => {
  const root = tmp();
  put(root, 'CLAUDE.md', '# Mine\r\n');
  const a = app();
  await a.go(root, { kind: 'add', text: LESSON, said: 'no, tabs' });
  await a.go(root, add('Second'));
  await a.call('mark', { root, id: ID, back: true });
  const before = lessons.NAMES.map((n) => bytes(root, n));
  const r = await a.go(root, { kind: 'edit', id: ID, text: 'Use tabs' });
  assert.ok(r.ok);
  assert.match(bytes(root, 'CLAUDE.md').toString(), /- Use tabs\r\n- Second\r\n/);
  let l = (await a.call('list', { root })).lessons[0];
  assert.deepEqual([l.text, l.said, l.comeback.length, l.files], ['Use tabs', 'no, tabs', 1, lessons.NAMES]);
  await a.call('undo', { root });
  lessons.NAMES.forEach((n, i) => assert.deepEqual(bytes(root, n), before[i]));
  l = (await a.call('list', { root })).lessons[0];
  assert.deepEqual([l.id, l.said, l.comeback.length], [ID, 'no, tabs', 1]);
  // editing onto a lesson that is there leaves one
  await a.go(root, { kind: 'edit', id: ID, text: 'Second' });
  assert.equal(bytes(root, 'CLAUDE.md').toString().split('- Second').length, 2);
});

test('came back: counted and taken back; a secret quote is dropped', async () => {
  const root = tmp();
  const a = app();
  await a.go(root, { kind: 'add', text: LESSON, said: 'the password is Tiger42!' });
  assert.equal((await a.call('mark', { root, id: ID, back: true })).count, 1);
  assert.equal((await a.call('mark', { root, id: ID, back: false })).count, 0);
  assert.equal((await a.call('list', { root })).lessons[0].said, '');
});

test('refused lessons', async () => {
  const root = tmp();
  const a = app();
  for (const text of ['', '   ', 'x'.repeat(301), 'the password is Tiger42!']) assert.equal((await a.call('preview', { root, change: add(text) })).ok, false, text);
  await a.go(root, add('end <!-- runcom:lessons:end --> here'));
  assert.equal((await a.call('list', { root })).problems.length, 0);
});

test('links: one file written once inside the folder; outside is left alone', async () => {
  const root = tmp();
  const a = app();
  put(root, 'AGENTS.md', 'a\n');
  fs.symlinkSync('AGENTS.md', at(root, 'CLAUDE.md'));
  await a.go(root, add(LESSON));
  assert.ok(fs.lstatSync(at(root, 'CLAUDE.md')).isSymbolicLink());
  assert.equal(bytes(root, 'AGENTS.md').toString().split(`- ${LESSON}`).length, 2);
  assert.deepEqual((await a.call('list', { root })).problems, []);

  const other = tmp();
  put(other, 'secret.md', 'theirs\n');
  const r2 = tmp();
  fs.symlinkSync(at(other, 'secret.md'), at(r2, 'CLAUDE.md'));
  fs.symlinkSync(at(other, 'gone.md'), at(r2, 'AGENTS.md'));
  const p = await a.call('preview', { root: r2, change: add(LESSON) });
  assert.deepEqual(p.files.map((f) => f.action), ['skip', 'skip', 'create']);
  await a.call('apply', { root: r2, change: add(LESSON), token: p.token });
  eq(other, 'secret.md', 'theirs\n');
  eq(other, 'gone.md', null);
});

test('read-only, not UTF-8, a folder, broken markers: skipped with a note, not a byte changed', async () => {
  const a = app();
  const bad = [
    'a\n<!-- runcom:lessons:start -->\n- x\n',
    'a\n<!-- runcom:lessons:end -->\n',
    `<!-- runcom:lessons:end -->\n<!-- runcom:lessons:start -->\n`,
    `<!-- runcom:lessons:start -->\n${lessons.END}\n<!-- runcom:lessons:start -->\n${lessons.END}\n`,
    Buffer.from([0x61, 0xff, 0xfe, 0x0a]),
  ];
  for (const text of bad) {
    const root = tmp();
    put(root, 'CLAUDE.md', text);
    const r = await a.go(root, add(LESSON));
    assert.ok(r.ok);
    eq(root, 'CLAUDE.md', text);
  }
  const root = tmp();
  put(root, 'CLAUDE.md', 'ro\n');
  fs.chmodSync(at(root, 'CLAUDE.md'), 0o444);
  fs.mkdirSync(at(root, 'AGENTS.md'));
  put(root, 'RUNCOM.md', 'n\n');
  fs.chmodSync(at(root, 'RUNCOM.md'), 0o600);
  const p = await a.call('preview', { root, change: add(LESSON) });
  assert.deepEqual(p.files.map((f) => f.action), ['skip', 'skip', 'add']);
  assert.match(p.files[0].note, /read-only/);
  await a.call('apply', { root, change: add(LESSON), token: p.token });
  eq(root, 'CLAUDE.md', 'ro\n');
  assert.equal(fs.statSync(at(root, 'RUNCOM.md')).mode & 0o777, 0o600, 'mode kept');

  const shut = tmp();
  fs.chmodSync(shut, 0o555);
  try { assert.equal((await a.call('preview', { root: shut, change: add(LESSON) })).ok, false); } finally { fs.chmodSync(shut, 0o755); }
});

test('changed since the preview: nothing written', async () => {
  const root = tmp();
  put(root, 'CLAUDE.md', 'a\n');
  const a = app();
  const p = await a.call('preview', { root, change: add(LESSON) });
  put(root, 'CLAUDE.md', 'a\nb\n');
  const r = await a.call('apply', { root, change: add(LESSON), token: p.token });
  assert.deepEqual([r.ok, r.changed], [false, true]);
  eq(root, 'CLAUDE.md', 'a\nb\n');
  assert.deepEqual(fs.readdirSync(root), ['CLAUDE.md']);
});

test('a later file failing puts the earlier ones back', async () => {
  const root = tmp();
  put(root, 'CLAUDE.md', 'c\n');
  put(root, 'AGENTS.md', 'a\n');
  const a = app();
  const p = await a.call('preview', { root, change: add(LESSON) });
  const real = fs.renameSync;
  fs.renameSync = (from, to) => { if (to === at(root, 'AGENTS.md')) throw new Error('disk full'); return real(from, to); };
  let r;
  try { r = await a.call('apply', { root, change: add(LESSON), token: p.token }); } finally { fs.renameSync = real; }
  assert.equal(r.ok, false);
  assert.match(r.error, /Nothing was changed/);
  eq(root, 'CLAUDE.md', 'c\n');
  eq(root, 'AGENTS.md', 'a\n');
  assert.deepEqual(fs.readdirSync(root).sort(), ['AGENTS.md', 'CLAUDE.md']);
});

test('undo after outside edits keeps them', async () => {
  const root = tmp();
  put(root, 'CLAUDE.md', 'c');
  const a = app();
  await a.go(root, add(LESSON));
  fs.appendFileSync(at(root, 'CLAUDE.md'), 'mine, written later\n');
  fs.appendFileSync(at(root, 'AGENTS.md'), 'also mine\n');
  const u = await a.call('undo', { root });
  assert.ok(u.ok);
  assert.equal(u.messages.length, 2);
  eq(root, 'CLAUDE.md', 'c\n\nmine, written later\n');
  eq(root, 'AGENTS.md', 'also mine\n');
  assert.equal((await a.call('undo', { root })).ok, false, 'once');

  // a removed lesson comes back into an edited file
  await a.go(root, add(LESSON));
  await a.go(root, { kind: 'remove', id: ID });
  fs.appendFileSync(at(root, 'CLAUDE.md'), 'more\n');
  await a.call('undo', { root });
  const now = bytes(root, 'CLAUDE.md').toString();
  assert.match(now, /more\n/);
  assert.ok(now.includes(`- ${LESSON}\n`));
});

test('home folder and the top of the disk are refused', async () => {
  const home = tmp('teach-home-');
  const was = process.env.HOME;
  process.env.HOME = home;
  try {
    const a = app();
    for (const root of [home, '/', 'relative', '']) {
      const p = await a.call('preview', { root, change: add(LESSON) });
      assert.equal(p.ok, false, root);
      assert.equal((await a.call('apply', { root, change: add(LESSON), token: 'x' })).ok, false);
    }
    assert.deepEqual(fs.readdirSync(home), []);
  } finally { process.env.HOME = was; }
});
