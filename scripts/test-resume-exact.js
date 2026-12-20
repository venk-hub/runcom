// A running Claude Code is resumed by the exact conversation it was in, taken from the record Claude Code itself keeps
// for each process (~/.claude/sessions/<pid>.json), not worked out from file times.
// The case that went wrong: an agent started with a bare "claude --resume" in a folder where many other agents had
// conversations was journalled as a guess and offered "claude --continue", which resumes the latest conversation in the
// folder, whoever's it is.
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
  // what the old way concluded for a bare "claude --resume" among other agents' newer files: a guess
  const old = jr.pickConversation('claude', { start: jr.parseLstart(START), args: ['claude', '--resume'] }, [{ start: 1 }], [{ id: OTHER, birth: 5, mtime: 9e15 }, { id: ID, birth: 1, mtime: 8e15 }]);
  assert.strictEqual(old.how, 'guess');
  assert.strictEqual(jr.resumeCommand('claude', old), 'claude --continue');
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
