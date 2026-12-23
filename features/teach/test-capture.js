// "Make this a lesson" in a hidden instance (no visible window, temporary data folders): what is prefilled, what is shown,
// and that nothing is asked of main.js to write before the press. main.js is stood in for (window.teach.invoke).
// Run: node --test features/teach/test-capture.js   (TEACH_SHOTS=<folder> also saves two screenshots)
'use strict';
require('../../scripts/temp-clean');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');

const HELP = `
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms = 12000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(100); } throw new Error('never: ' + fn); };
  const card = () => document.querySelector('.teach-card');
  const q = (s) => card() && card().querySelector(s);
  const input = () => q('.teach-input');
  const go = () => q('.teach-go');
  const ready = () => until(() => go() && !go().disabled);
  const esc = () => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const set = (v) => { input().value = v; input().dispatchEvent(new Event('input')); };
  const calls = []; const trusted = []; const next = {};
  window.teach.invoke = async (method, args) => {
    calls.push([method, args]);
    if (method === 'list') return { ok: true, lessons: [{}, {}] };
    if (method === 'undo') return { ok: true, messages: ['Put back as it was.'] };
    const c = args.change;
    if (method === 'preview') {
      if (/slow/.test(c.text || '')) await wait(900);
      const added = c.kind === 'remove' ? [] : ['- ' + c.text];
      return { ok: true, token: 'tok:' + (c.text || c.id), files: [
        { name: 'CLAUDE.md', action: 'add', added: ['<!-- runcom:lessons:start -->', '## Lessons (from corrections the person made)', '', ...added, '<!-- runcom:lessons:end -->'], removed: [], note: '' },
        { name: 'AGENTS.md', action: 'skip', added: [], removed: [], note: 'It is read-only, so it is left alone.' },
        { name: 'RUNCOM.md', action: 'create', added, removed: c.kind === 'remove' ? ['- old'] : [], note: '' }] };
    }
    if (next.fail) { next.fail = false; return { ok: false, error: 'The disk is full.' }; }
    if (next.changed) { next.changed = false; return { ok: false, changed: true, error: 'changed' }; }
    return { ok: true, id: 'abc', createdNotesHash: next.hash || '' };
  };
  window.teach.trust = async (root, hash) => { trusted.push([root, hash]); return { ok: true, value: { conflict: false } }; };
  const applies = () => calls.filter((c) => c[0] === 'apply').map((c) => c[1]);
`;

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gt-teach-')));
const AGENT = "printf '\\033[?2004h\\033]7501;state=idle\\007'; while read -r x; do :; done\n";
const START = `
  await wait(3000);
  const pane = shownTab(curProject).panes[0];
  setFocus(pane); pane.term.focus();
  const type = async (s) => { pane.term.input(s, true); await wait(30); };
  const startAgent = async () => { window.term.write(pane.id, '(exec -a claude /bin/bash fake.sh)\\r'); await until(() => /claude/.test(pane.info && pane.info.cmd)); await wait(500); };
  const open = async () => { commands['teach.make'](); await until(input); };
  const prefill = async () => { await open(); const v = input().value; esc(); await wait(150); return v; };
`;

test('the typed line: only in an agent tile; the card writes nothing before the press; Esc returns the keyboard', { timeout: 120000 }, async () => {
  const root = temp();
  fs.writeFileSync(path.join(root, 'fake.sh'), AGENT);
  try {
    const r = await runApp({ profile: 'existing', root, delay: 80000, timeout: 90000, js: `(async () => { ${HELP}
      const out = {};
      try {
        ${START}
        await type('echo typed at the shell\\r');
        await startAgent();
        out.shell = await prefill();
        out.focusBack = document.activeElement === pane.term.textarea;

        await type('Never use npm here, use pnpmm'); await type('\\x7f'); await type('\\x1b[D'); await type('\\x1b[I'); await type('\\r');
        await type('y\\r');
        out.typed = await prefill();
        await type('throw this away'); await type('\\x15'); await type('Keep the '); pane.term.paste('tests\\nsmall'); await wait(50); await type('\\x1b\\r'); await type('always'); await type('\\x1b'); await type(' ok\\r');
        out.pasted = await prefill();
        await type('the token=abcdefgh12345678 is in the file\\r');
        out.secret = await prefill();

        await type('Run the linter before you commit\\r');
        pane.term.write('\\r\\nPICKED words on screen\\r\\n'); await wait(300);
        const b = pane.term.buffer.active;
        for (let i = 0; i < b.length; i++) if (b.getLine(i).translateToString(true) === 'PICKED words on screen') pane.term.select(0, i, 12);
        out.selected = await prefill();
        pane.term.clearSelection();

        window.teachList = { open: (dir) => { out.listed = dir; }, refresh: () => { out.refreshed = (out.refreshed || 0) + 1; } };
        await open();
        await ready();
        out.folder = q('.teach-folder').textContent;
        out.link = await until(() => !q('.teach-link').hidden && q('.teach-link').textContent);
        set('slow one'); await wait(400); set('<img src=x> is only text');
        out.disabledWhileStale = go().disabled;
        go().click();
        await ready(); await wait(900);
        out.shownLines = [...card().querySelectorAll('pre')].map((p) => p.textContent).join('\\n');
        out.note = q('.teach-note').textContent;
        out.img = !!card().querySelector('img');
        out.beforePress = applies().length;

        next.changed = true; next.hash = 'h1';
        go().click();
        await until(() => /have changed|files changed/.test(q('.teach-problem').textContent) && !go().disabled);
        out.afterChanged = [applies().length, !!q('.teach-undo'), trusted.length];
        go().click();
        await until(() => q('.teach-undo'));
        out.applied = applies()[1];
        out.result = card().innerText;
        out.trusted = trusted.slice();
        q('.teach-undo').click();
        await until(() => /Undone/.test(card().textContent));
        out.undone = card().innerText;
        esc(); await wait(150);
        out.closed = !card() && document.activeElement === pane.term.textarea;

        next.hash = '';
        window.teach.edit(${JSON.stringify(root)}, { id: 'abc', text: 'old words' });
        set('new words'); await wait(400); await ready();
        next.fail = true; go().click(); await until(() => /disk is full/.test(q('.teach-problem').textContent));
        out.retry = !go().disabled;
        go().click(); await until(() => q('.teach-undo'));
        out.keys = applies().length;
        out.edit = applies()[3].change;
        window.teach.remove(${JSON.stringify(root)}, { id: 'abc', text: 'new words' });
        await ready(); out.removeButton = go().textContent; go().click(); await until(() => q('.teach-undo'));
        out.remove = applies()[4].change;
        out.trustedAfter = trusted.length;
        await open(); q('.teach-link').hidden = false; q('.teach-link').click();

        await wait(200);
        await type('\\x04'); await until(() => !/claude/.test(pane.info && pane.info.cmd)); await wait(500);
        out.agentGone = await prefill();
      } catch (e) { out.failed = [e.message, Object.keys(out), card() && card().innerText]; }
      return JSON.stringify(out);
    })()` });
    assert.ok(r.ok, `${r.error}\n${r.log}`);
    const v = r.value;
    assert.strictEqual(v.failed, undefined, JSON.stringify(v.failed));
    assert.strictEqual(v.shell, '', 'what was typed to a shell is never offered');
    assert.ok(v.focusBack, 'Esc gives the keyboard back to the tile');
    assert.strictEqual(v.typed, 'Never use npm here, use pnpm');
    assert.strictEqual(v.pasted, 'Keep the tests small always ok');
    assert.strictEqual(v.secret, '', 'a line that looks secret is dropped');
    assert.strictEqual(v.selected, 'PICKED words');
    assert.strictEqual(v.folder, root);
    assert.strictEqual(v.link, 'Lessons in this project (2)');
    assert.ok(v.disabledWhileStale);
    assert.ok(v.shownLines.includes('- <img src=x> is only text') && v.shownLines.includes('## Lessons'), v.shownLines);
    assert.ok(!v.shownLines.includes('slow one'), 'a late answer does not replace a newer one');
    assert.match(v.note, /read-only/);
    assert.strictEqual(v.img, false);
    assert.strictEqual(v.beforePress, 0);
    assert.deepStrictEqual(v.afterChanged, [1, false, 0], 'files that moved need a second press');
    assert.deepStrictEqual(v.applied, { root, change: { kind: 'add', text: '<img src=x> is only text', said: 'Run the linter before you commit' }, token: 'tok:<img src=x> is only text' });
    assert.match(v.result, /Lesson added\.[\s\S]*Agents already running have not read it\.[\s\S]*Undo/);
    assert.deepStrictEqual(v.trusted, [[root, 'h1']]);
    assert.match(v.undone, /Undone\.[\s\S]*Put back as it was\./);
    assert.ok(v.closed);
    assert.ok(v.retry, 'after a failed write the button works again');
    assert.strictEqual(v.keys, 4, 'the second press writes');
    assert.deepStrictEqual(v.edit, { kind: 'edit', id: 'abc', text: 'new words' });
    assert.strictEqual(v.removeButton, 'Remove lesson');
    assert.deepStrictEqual(v.remove, { kind: 'remove', id: 'abc' });
    assert.strictEqual(v.trustedAfter, 1, 'trust only for a RUNCOM.md just created');
    assert.strictEqual(v.listed, root);
    assert.ok(v.refreshed >= 3);
    assert.strictEqual(v.agentGone, '', 'once the agent has ended, its line is not offered');
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); }
});

test('the home folder is refused with plain words', { timeout: 60000 }, async () => {
  const root = temp();
  try {
    const r = await runApp({ profile: 'existing', root, env: { HOME: root }, delay: 30000, timeout: 40000, js: `(async () => { ${HELP}
      await wait(3000);
      setFocus(shownTab(curProject).panes[0]);
      commands['teach.make']();
      await wait(300);
      return JSON.stringify({ folder: window.teach.folder(), text: card().innerText, calls: calls.length });
    })()` });
    assert.ok(r.ok, `${r.error}\n${r.log}`);
    assert.strictEqual(r.value.folder, '');
    assert.match(r.value.text, /not your home folder/);
    assert.strictEqual(r.value.calls, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); }
});

test('screenshots of the card', { skip: !process.env.TEACH_SHOTS, timeout: 90000 }, async () => {
  for (const appearance of ['void', 'blueprint']) {
    const root = temp();
    try {
      await runApp({ profile: 'existing', root, appearance, shot: path.join(process.env.TEACH_SHOTS, `teach-card-${appearance}.png`), delay: 9000, timeout: 30000, js: `(async () => { ${HELP}
        await wait(3000);
        setFocus(shownTab(curProject).panes[0]);
        window.teachList = { open() {} };
        window.teach.open(curProject.root, 'Use pnpm in this project, never npm.');
        await ready();
        return 1;
      })()` });
    } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); }
  }
});
