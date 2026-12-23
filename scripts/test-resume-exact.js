// A running Claude Code is resumed by the exact conversation it was in, taken from the record Claude Code itself keeps
// for each process (~/.claude/sessions/<pid>.json), not worked out from file times.
// The case that went wrong: an agent started with a bare "claude --resume" in a folder where many other agents had
// conversations was journalled as a guess and offered "claude --continue", which resumes the latest conversation in the
// folder, whoever's it is.
require('./temp-clean');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const jr = require('../journal.js');

const ID = '7dfac346-f1f2-4c72-8a35-e787d05222a2';
const OTHER = 'ada79bbf-d7c5-4721-ae6b-586f0db225a7';
const START = 'Sun Dec 20 21:06:57 2026';
// The shape Claude Code 2.1.353 writes (fields this app does not use are left out).
const record = (over = {}) => ({ pid: 31488, sessionId: ID, cwd: '/Users/x/Projects/app', startedAt: 1797800817372, procStart: START, version: '2.1.353', kind: 'interactive', name: 'A title', status: 'busy', ...over });

function home(files) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-live-'));
  fs.mkdirSync(path.join(h, '.claude', 'sessions'), { recursive: true });
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(h, '.claude', 'sessions', name), typeof body === 'string' ? body : JSON.stringify(body));
  return h;
}

test('the record of the running process gives the exact conversation', () => {
  const h = home({ '31488.json': record() });
  assert.deepStrictEqual(jr.claudeLive(h, 31488, jr.parseLstart(START)), { id: ID, how: 'live' });
  assert.strictEqual(jr.resumeCommand('claude', jr.claudeLive(h, 31488, jr.parseLstart(START))), `claude --resume ${ID}`);
});

test('it is resumed by id, never as "the latest in this folder", however the agent was started', () => {
  const h = home({ '31488.json': record() });
  const live = jr.claudeLive(h, 31488, jr.parseLstart(START));
  // what file times alone conclude for a bare "claude --resume": with one agent a guess, among several no match at all
  const me = { start: jr.parseLstart(START), args: ['claude', '--resume'] };
  const files = [{ id: OTHER, birth: 5, mtime: 9e15 }, { id: ID, birth: 1, mtime: 8e15 }];
  const alone = jr.pickConversation('claude', me, [], files);
  assert.strictEqual(alone.how, 'guess');
  assert.strictEqual(jr.resumeCommand('claude', alone), 'claude --continue');
  const shared = jr.pickConversation('claude', me, [{ start: 1 }], files);
  assert.strictEqual(shared.how, 'unmatched');
  assert.strictEqual(jr.resumeCommand('claude', shared), 'claude');
  assert.strictEqual(jr.resumeCommand('claude', live), `claude --resume ${ID}`);
});

test('a record that is not this process is not used', () => {
  const t = jr.parseLstart(START);
  assert.strictEqual(jr.claudeLive(home({}), 31488, t), null, 'no record');
  assert.strictEqual(jr.claudeLive(home({ '31488.json': record({ pid: 999 }) }), 31488, t), null, 'another pid inside');
  assert.strictEqual(jr.claudeLive(home({ '31488.json': record({ procStart: 'Sat Dec 19 08:00:00 2026' }) }), 31488, t), null, 'a reused pid: started at another time');
  assert.strictEqual(jr.claudeLive(home({ '31488.json': record({ sessionId: 'not-an-id' }) }), 31488, t), null, 'no conversation id');
  assert.strictEqual(jr.claudeLive(home({ '31488.json': '{ broken' }), 31488, t), null, 'unreadable');
  assert.strictEqual(jr.claudeLive(home({ '31488.json': record() }), 0, t), null, 'no pid');
  assert.strictEqual(jr.claudeLive(home({ '31488.json': record() }), '31488; rm -rf', t), null, 'pid must be a number');
});

test('start times within a few seconds agree (ps shows whole seconds); an unknown start time does not block', () => {
  const h = home({ '31488.json': record() });
  assert.ok(jr.claudeLive(h, 31488, jr.parseLstart(START) + 1000));
  assert.ok(jr.claudeLive(h, 31488, 0));
  assert.ok(jr.claudeLive(home({ '31488.json': record({ procStart: undefined }) }), 31488, jr.parseLstart(START)));
});

// The Resume buttons. "Resume all" is the person's confirmation: an exact conversation is run; anything less sure is typed,
// not run, and its pane says what to do. A hidden copy with a stand-in claude in the shell, which writes down how it was run.
test('Resume all runs exact conversations; a guess is typed, not run, and the pane says to press Return', { timeout: 90000 }, async () => {
  const { runApp } = require('./ux-harness');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rc-run-')));
  const ran = path.join(dir, 'ran');
  fs.writeFileSync(path.join(dir, '.zshrc'), `claude() { print -r -- "$*" >> '${ran}'; }\n`);
  const rec = (typed, how, extra = {}) => ({ agent: 'claude', label: 'Claude Code', typed, how, title: how, ...extra });
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    await sleep(1500);
    if (frCard) frCard.close(true);
    while (cur.panes.length < 4) await addPane(cur);
    await sleep(2500);
    const [a, b, c, d] = cur.panes;
    const note = (p) => (p.el.querySelector('.type-note') || {}).textContent || '';
    setResume(a, ${JSON.stringify(rec(`claude --resume ${ID}`, 'cmdline'))});
    setResume(b, ${JSON.stringify(rec('claude --continue', 'guess'))});
    setResume(c, ${JSON.stringify(rec(`claude --resume ${OTHER}`, 'matched', { shared: true }))});
    setResume(d, ${JSON.stringify(rec(`claude --resume ${ID}`, 'matched'))});   // a record from before "shared" was kept
    showResumeSheet();
    const will = [...document.querySelectorAll('#resume-sheet .rs-cmd')].map((e) => e.textContent);
    document.getElementById('rs-all').click();
    await sleep(2500);
    const notes = [note(a), note(b), note(c), note(d)];
    clearTyped(d);
    setWas(d, 'echo typed-only');                               // "Type them again": never run, so it says so too
    runWas(d);
    await sleep(500);
    const wasNote = note(d);
    b.term.input('\\\\r', true);                                  // the person checks it and presses Return
    await sleep(1500);
    return JSON.stringify({ will, notes, wasNote, after: note(b) }); })()`.replace("'\\\\r'", "'\\r'");
  const r = await runApp({ profile: 'existing', js, delay: 40000, timeout: 60000, env: { ZDOTDIR: dir, SHELL: '/bin/zsh' } });
  const lines = fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8').trim().split('\n') : [];
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  const SAY = 'Check this command, then press Return';
  assert.deepEqual(v.will, [`will run: claude --resume ${ID}`, 'will type, not run: claude --continue', `will type, not run: claude --resume ${OTHER}`, `will type, not run: claude --resume ${ID}`]);
  assert.deepEqual(v.notes, ['', SAY, SAY, SAY]);
  assert.equal(v.wasNote, SAY);
  assert.equal(v.after, '', 'the note goes once Return is pressed');
  assert.deepEqual(lines, [`--resume ${ID}`, '--continue'], 'the exact one ran by itself, the guess only when Return was pressed');
});
