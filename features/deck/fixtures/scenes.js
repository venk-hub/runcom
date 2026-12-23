// Screens the stand-in can draw. LAYOUTS ARE HAND-WRITTEN, NOT CAPTURED from a real Claude Code or Codex.
// Replace with captured screens when someone has them (see the plan, "person only").
'use strict';
const blocked = (lines, extra = {}) => ({ state: 'blocked', kind: 'permission', msg: 'permission', lines, ...extra });
const codex = (cmd, rows) => blocked([
  '  Would you like to run the following command?', '',
  '  Reason: the model step needs this', '',
  ...[].concat(cmd).map((c, i) => (i ? `    ${c}` : `  $ ${c}`)), '',
  ...rows, '', '  Press enter to confirm or esc to cancel']);
const CODEX_ROWS = ['› 1. Yes, proceed (y)', "  2. Yes, and don't ask again for this command (p)", '  3. No, and tell Codex what to do differently (esc)'];
const claude = (q, rows, box = ['  Bash command', '', '    npm test', '    Run the tests', '']) => blocked([
  '────────────────────────────────────────────────────────────', ...box, `  ${q}`, ...rows, '', '  Esc to cancel · Tab to amend']);
const MENU = ['  ❯ 1. Yes', '    2. Yes, allow all edits during this session', '    3. No, and tell Claude what to do differently (esc)'];
const long = (n, w = 30) => Array.from({ length: n }, (_, i) => `echo step-${i} ${'x '.repeat(w / 2)}&&`).concat('echo END-OF-COMMAND');

// Claude Code 2.1.353 as captured in scripts/fixtures/agents/ (yes is Enter on the highlighted row, no is Esc).
const captured = (file, edit = (s) => s) => blocked(edit(require('fs').readFileSync(require('path').join(__dirname, '../../../scripts/fixtures/agents', file), 'utf8')).replace(/\n+$/, '').split('\n'));
const APPROVAL = captured('claude-approval.txt');
const TRUST = (folder) => captured('claude-trust.txt', (s) => s.replace('/private/tmp/rct-agents/w1', folder));
const trustMoved = (folder) => blocked(TRUST(folder).lines.map((l) => l.replace('❯ No, exit', '  No, exit').replace('  Yes, I trust', '❯ Yes, I trust')));

module.exports = {
  'claude-real': APPROVAL,
  'claude-real-changed': captured('claude-approval.txt', (s) => s.split('approval-test.txt').join('other-file.txt')),
  'claude-real-chain': { ...APPROVAL, on: { '\x1b': 'claude-real-changed' } },
  'claude-trust-here': { ...TRUST('{ROOT}'), on: { '\x1b[B': 'claude-trust-here-moved' } },
  'claude-trust-here-moved': trustMoved('{ROOT}'),
  'claude-trust-elsewhere': TRUST('/private/tmp/rct-agents/w1'),
  'codex': codex('pip install lifelines', CODEX_ROWS),
  'codex-changed': codex('rm -rf ./build', CODEX_ROWS),            // same title, different command
  'codex-long': codex(long(6, 320), CODEX_ROWS),                   // wrapped rows are joined: in range, but tall in the card
  'codex-overflow': codex(long(40), CODEX_ROWS),                   // title further than 30 lines up: can't read
  'codex-no-always': codex('pip install lifelines', ['› 1. Yes, proceed (y)', '  2. No, and tell Codex what to do differently (esc)']),
  'codex-stuck': { ...codex('pip install lifelines', CODEX_ROWS), stay: true },
  'codex-chain': { ...codex('pip install lifelines', CODEX_ROWS), on: { y: 'codex-changed' } },
  'codex-huge': codex(long(100), CODEX_ROWS),                      // S-K01-4: 100 lines
  'codex-again': { ...codex('pip install lifelines', CODEX_ROWS), on: { y: 'codex-again' } }, // asks the very same thing again
  'codex-trust': blocked(['  /tmp/k01-trust/secret-project', '', '  Trust this folder?', '  Codex may read, edit and run files here.', '', '  Press enter to confirm or esc to cancel']),
  'claude': claude('Do you want to proceed?', MENU),
  'claude-changed': claude('Do you want to proceed?', MENU, ['  Bash command', '', '    rm -rf ./build', '    Delete the build', '']),
  'claude-chain': { ...claude('Do you want to proceed?', MENU), on: { 3: 'claude-changed', 1: 'claude-changed' } },
  'claude-dontask': claude('Do you want to proceed?', ['  ❯ 1. Yes', "    2. Yes, and don't ask again for npm test commands in /tmp/x", '    3. No (esc)']),
  'claude-dontask-curly': claude('Do you want to proceed?', ['  ❯ 1. Yes', '    2. Yes, and don’t ask again for npm test commands', '    3. No (esc)']),
  'claude-boxed': blocked(['╭──────────────────────────────────╮', '│ Bash command                     │', '│   npm test                       │', '│ Do you want to proceed?          │',
    '│ ❯ 1. Yes                         │', '│   2. No, and tell Claude what to │', '│      do differently (esc)        │', '╰──────────────────────────────────╯']),
  'claude-tickbox': claude('Which files should I change?', ['  ❯ 1. [ ] api.js', '    2. [ ] host.js', '    3. [ ] store.js']),
  'claude-tabs': claude('Which database?', ['  ❯ 1. SQLite', '    2. Postgres'], ['  ←  ☐ Database  ☐ Tests  ✔ Submit  →', '']),
  'claude-textfield': claude('What should the file be called?', ['  ❯ 1. report.md', '    2. Type something.', '  > ▏']),
  'claude-gap': claude('Do you want to proceed?', ['  ❯ 1. Yes', '    3. No']),
  'claude-no-marker': claude('Do you want to proceed?', ['    1. Yes', '    2. No']),
  'claude-trailing': blocked([...claude('Do you want to proceed?', MENU).lines, 'and then more output that is not a hint line, so the menu is not at the end']),
  'prose-list': blocked(['Which of these?', '❯ 1. first idea', '  2. second idea', '', 'I will wait for your reply.', 'x', 'y']),
  'unreadable': blocked(['Proceed with the migration? Type your answer below.', '> ']),
  'failed': { state: 'error', msg: 'tests failed', lines: ['3 failed, 41 passed', 'test_churn_window: 90 != 60'] },
  'wants-you': { bell: 'build finished, look', lines: ['waiting'] },
  'done': { state: 'done', msg: 'report written', lines: ['report written'] },
  'idle': { state: 'working', lines: ['working…'] },
  'quiet': { lines: ['nothing to say yet'] }, // start here for 'wants-you': a bell from the focused tile is ignored
};
