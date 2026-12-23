// The list of lessons (features/teach/list.js) in a hidden instance, with stand-ins for main.js and renderer.js.
// Run: node --test features/teach/test-list.js   (TEACHL_SHOTS=<folder> also keeps screenshots in two appearances (the app has no light one))
'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');

const SOURCE = fs.readFileSync(path.join(__dirname, 'list.js'), 'utf8');

// list.js registers a second time with a fake `invoke`; window.teach is a fake that records what it is asked.
const STAND_INS = `
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const calls = [];
  const fake = { lessons: [], problems: [], canUndo: false, fail: '', hold: null };
  const answer = async (method, args) => {
    calls.push([method, args]);
    if (method === 'list') {
      if (fake.hold && args.root === '/slow') await fake.hold;
      if (fake.fail === 'throw') throw new Error('The window could not reach the files.');
      if (fake.fail) return { ok: false, error: fake.fail };
      return JSON.parse(JSON.stringify({ ok: true, lessons: args.root === '/empty' ? [] : fake.lessons, problems: fake.problems, canUndo: fake.canUndo }));
    }
    if (method === 'mark') {
      const l = fake.lessons.find((x) => x.id === args.id);
      if (args.back) l.comeback.push('2026-12-23T10:00:00.000Z'); else l.comeback.pop();
      return { ok: true, count: l.comeback.length };
    }
    if (method === 'undo') { fake.canUndo = false; return { ok: true, messages: ['CLAUDE.md is as it was.'] }; }
  };
  const register = window.features.register;
  window.features.register = (name, setup) => register(name, (api) => setup({ ...api, invoke: answer }));
  ${SOURCE}
  window.features.register = register;
  const edits = [];
  window.teach = { edit: (r, l) => edits.push(['edit', r, l.id]), remove: (r, l) => edits.push(['remove', r, l.id]), folder: () => '/proj' };
  const box = () => document.querySelector('#ft-teach-list .ft-body');
  const text = () => (box() ? box().innerText : null);
  const btn = (label, n = 0) => [...box().querySelectorAll('button')].filter((b) => b.textContent === label)[n];
  const labels = () => [...box().querySelectorAll('button')].map((b) => b.textContent);
  const press = async (label, n) => { btn(label, n).click(); await wait(80); };
  fake.lessons = [
    { id: 'aaa', text: 'Run only the tests for the files you changed.', files: ['CLAUDE.md', 'AGENTS.md', 'RUNCOM.md'], added: '2026-12-23T09:00:00.000Z', said: 'no, do not run the whole suite again', comeback: [] },
    { id: 'bbb', text: '<img src=x onerror="window.pwned=1"> stays as text', files: ['CLAUDE.md'], added: '', said: '', comeback: [] },
  ];
`;

test('the list: lessons, came back, undo, edit and remove, problems, empty, errors, late answers', { timeout: 60000 }, async () => {
  const r = await runApp({ profile: 'existing', delay: 30000, timeout: 40000, js: `(async () => { ${STAND_INS}
    const out = {};
    try {
      await wait(1500);
      await window.teachList.refresh();
      out.closedCalls = calls.length;
      await window.teachList.open();
      out.full = text();
      out.labels = labels();
      out.focus = box().contains(document.activeElement);
      btn('It came back').focus();
      btn('It came back').click(); btn('It came back').click();
      await wait(80);
      out.once = [text(), calls.filter((c) => c[0] === 'mark').length, document.activeElement.textContent];
      await press('It came back');
      out.twice = text();
      await press('Take back');
      out.back = text();
      fake.canUndo = true;
      await window.teachList.refresh();
      await press('Undo last change');
      out.undone = [text(), labels()];
      await press('Edit');
      out.closedByEdit = text();
      await window.teachList.open('/proj');
      await press('Remove', 1);
      out.edits = edits;
      fake.problems = ['CLAUDE.md: one lesson marker is missing, so the file was left alone. <b>x</b>'];
      await window.teachList.open('/proj');
      out.problem = text();
      await window.teachList.open('/empty');
      out.emptyProblem = text();
      fake.problems = [];
      await window.teachList.refresh();
      out.empty = text();
      fake.fail = 'That folder cannot be used.';
      await window.teachList.refresh();
      out.refused = text();
      fake.fail = 'throw';
      await window.teachList.refresh();
      out.threw = text();
      fake.fail = '';
      let release; fake.hold = new Promise((res) => { release = res; });
      const slow = window.teachList.open('/slow');
      await window.teachList.open('/empty');
      release(); await slow;
      out.late = text();
      out.injected = [!!window.pwned, document.querySelectorAll('#ft-teach-list img, #ft-teach-list b').length];
    } catch (e) { out.failed = [e.message, Object.keys(out), text()]; }
    return JSON.stringify(out);
  })()` });
  assert.ok(r.ok, `${r.error}\n${r.log}`);
  const v = r.value;
  assert.strictEqual(v.failed, undefined, JSON.stringify(v.failed));
  assert.strictEqual(v.closedCalls, 0, 'refresh does nothing while the list is closed');
  assert.ok(v.focus);
  for (const t of ['/proj', 'Run only the tests', 'In CLAUDE.md, AGENTS.md, RUNCOM.md', 'Added 23 Dec 2026', 'From: “no, do not run the whole suite again”', 'Has not come back', 'Date added not known', '<img src=x']) assert.ok(v.full.includes(t), t);
  assert.ok(!v.full.includes('Invalid') && !v.full.includes('“”'));
  assert.ok(!v.labels.includes('Take back') && !v.labels.includes('Undo last change'));
  assert.match(v.once[0], /Came back once/);
  assert.strictEqual(v.once[1], 1, 'a double click counts once');
  assert.strictEqual(v.once[2], 'It came back', 'the keyboard stays on the button');
  assert.match(v.twice, /Came back 2 times/);
  assert.match(v.back, /Came back once/);
  assert.match(v.undone[0], /The last change was undone\.[\s\S]*CLAUDE\.md is as it was\./);
  assert.ok(!v.undone[1].includes('Undo last change'));
  assert.strictEqual(v.closedByEdit, null, 'the list gets out of the way of the preview card');
  assert.deepStrictEqual(v.edits, [['edit', '/proj', 'aaa'], ['remove', '/proj', 'bbb']]);
  assert.match(v.problem, /marker is missing[\s\S]*Run only the tests/);
  assert.match(v.emptyProblem, /marker is missing[\s\S]*No lessons could be read/);
  assert.match(v.empty, /No lessons yet\.[\s\S]*⌘⇧P[\s\S]*Make this a lesson/);
  assert.match(v.refused, /That folder cannot be used\./);
  assert.ok(!v.refused.includes('No lessons yet'));
  assert.match(v.threw, /could not reach the files/);
  assert.match(v.late, /\/empty[\s\S]*No lessons yet/);
  assert.deepStrictEqual(v.injected, [false, 0]);
});

test('screenshots in two appearances', { timeout: 60000, skip: !process.env.TEACHL_SHOTS }, async () => {
  for (const appearance of ['void', 'blueprint']) {
    const r = await runApp({ profile: 'existing', appearance, shot: path.join(process.env.TEACHL_SHOTS, `list-${appearance}.png`), delay: 6000, timeout: 25000, js: `(async () => { ${STAND_INS}
      await wait(1500);
      fake.canUndo = true; fake.lessons[0].comeback = ['2026-12-23T10:00:00.000Z'];
      await window.teachList.open('/Users/someone/Projects/app');
      return JSON.stringify(true);
    })()` });
    assert.ok(r.ok, `${r.error}\n${r.log}`);
    await new Promise((res) => setTimeout(res, 500));
  }
});
