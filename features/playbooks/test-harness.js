// SPDX-License-Identifier: Apache-2.0
// Shared by the module's tests (named test-* so the app build leaves it out). Windows are HIDDEN instances with stand-in
// agents: shell functions from a temporary ZDOTDIR, checked before anything is started, so no real agent is ever launched.
// Commands are typed at the terminal (window.term.write), as the person would: a module's send is refused at a shell.
'use strict';
require('../../scripts/temp-clean');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');

const job = (o) => ({ name: 'lead', agent: 'claude', brief: 'Review the work.', cwd: '/tmp', lead: true, ...o });
const team = (o) => ({ name: 'Pricing', projectRoot: '/p', jobs: [job()], ...o });

// Stand-in agents. They take a bracketed paste, keep what they were given in <name>.got, and report "working".
function standIns() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pb-stub-')));
  fs.writeFileSync(path.join(dir, 'agent.sh'), `got="${dir}/$1.got"
if [ -e "${dir}/trust" ]; then printf 'Trust this folder?\\n'; printf '\\033]7501;state=blocked:kind=permission\\007'; fi
stty -icanon -echo -icrnl
[ -e "${dir}/silent" ] && { while IFS= read -r -n1 -d '' c; do printf %s "$c" >> "$got"; done; exit; }
printf '\\033[?2004h%s stand-in ready\\nRESULT_MARKER_K08_DO_NOT_SAVE\\n' "$1"
[ -e "${dir}/trust" ] || [ -e "${dir}/mute" ] || printf '\\033]7501;state=idle\\007'
buf=''
while IFS= read -r -n1 -d '' c; do
  printf %s "$c" >> "$got"; buf="$buf$c"
  [[ "$c" == $'\\004' ]] && exit
  case "$buf" in *$'\\033[201~'[$'\\r\\n']) printf '\\033]7501;state=working\\007'; buf='';; esac
done
`);
  // claude fails to start the first time, as a missing or broken program would
  fs.writeFileSync(path.join(dir, '.zshrc'), `codex() { ( exec -a codex /bin/bash "${dir}/agent.sh" codex ); }
claude() { if [[ -e "${dir}/break" ]]; then rm "${dir}/break"; echo boom; return 1; fi; ( exec -a claude /bin/bash "${dir}/agent.sh" claude ); }
`);
  return dir;
}

const PAGE = (dir) => `const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const out = {}; const dir = ${JSON.stringify(dir)};
    let api; features.register('deck', (a) => { api = a; });
    const pb = () => features.use('playbooks');
    pb().wait.done = 600;
    const sheet = () => document.querySelector('#ft-playbooks');
    const q = (k) => sheet() && sheet().querySelector('[data-k="' + k + '"]');
    const until = async (f, ms = 30000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error('timeout: ' + f + ' | ' + (sheet() ? sheet().textContent : 'closed')); await sleep(200); } };
    const type = (k, v) => { const e = q(k); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
    const choose = (k, v) => { const e = q(k); e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); };
    const press = async () => { const b = sheet().querySelector('.ft-body'); b.scrollTop = b.scrollHeight; b.dispatchEvent(new Event('scroll')); await sleep(300); q('start').click(); };
    const key = (k, o = {}) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
    await sleep(2000);
    const first = api.getPanes()[0];
    const run = (id, cmd) => window.term.write(id, cmd + '\\r'); // typed by the person: modules cannot type at a shell
    run(first.id, 'whence -w codex claude');
    await until(async () => /codex: function/.test(await api.screen(first.id, 20)) && /claude: function/.test(await api.screen(first.id, 20)));`;

// ----- from the code review (K08-code.md): one test per finding -----
// Runs `body` in a hidden window with stand-ins. In it: start(pane, 'claude'|'codex'), seed(jobs), openRun().
async function inWindow(body, { delay = 60000, given = false } = {}) {
  const dir = standIns();
  const js = `(async () => { ${PAGE(dir)}
    const start = async (id, cmd) => { run(id, cmd); await until(() => api.getPanes().some((p) => p.id === id && p.busy && p.cmd.includes(cmd.split(' ')[0]))); };
    const root = api.getProjects().find((p) => p.shown).root;
    const seed = (jobs) => api.store('playbooks').set({ teams: [{ id: 't1', name: 'Pricing', projectRoot: root, jobs: jobs.map((j) => ({ cwd: root, ...j })) }] });
    const openRun = async () => { pb().open(); await until(() => q('run:t1')); q('run:t1').click(); await until(() => q('job')); };
    const offered = () => [...q('leadpane').options].map((o) => Number(o.value)).filter(Boolean);
    const LEAD = { name: 'lead', agent: 'claude', brief: 'Coordinate.', lead: true };
    const HELPER = { name: 'analyst', agent: 'codex', brief: 'Check the numbers.' };
    ${body}
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', js, env: { ZDOTDIR: dir, SHELL: '/bin/zsh' }, delay, timeout: delay + 10000 });
  let got = '';
  if (given) { try { got = fs.readFileSync(path.join(dir, 'claude.got'), 'utf8'); } catch {} }
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(r.ok, r.error + r.log);
  return given ? { ...r.value, got } : r.value;
}

// ----- after core/api: the brief only ever reaches the agent that was picked -----
// Picks the stand-in lead, does `meanwhile`, presses Start at once (the window's list of panes is still the old one).
const pickThen = (meanwhile, extra = '') => inWindow(`
    pb().wait.done = 600000; // the card stays up, so what it says can be read
    ${extra}
    await start(first.id, 'claude'); await sleep(2500);
    await seed([LEAD]); await openRun(); type('job', 'Go.'); choose('leadpane', String(first.id));
    ${meanwhile}
    await press(); await sleep(4000);
    out.sent = sheet().textContent.includes('Sent');
    out.why = (sheet().querySelector('.pb-why') || {}).textContent || '';
    out.echoed = (await api.screen(first.id, 30)).includes('This time'); // at a shell prompt it would show`, { delay: 60000, given: true });

module.exports = { job, team, standIns, PAGE, inWindow, pickThen };
