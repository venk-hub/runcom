// Stand-in lead for the K07 tests. No AI, no network. It reads what is typed into its tile, records it, and
// answers with `runcom plan …`. Options: --log <file> (required), --plan <json>, --change <json>, --delay <ms>,
// --silent (never answers a plan request).
// Test commands, typed into its tile as one line:
//   !working !idle !done !ask (readable question) !ask-unknown      report that state
//   !plan <file>                                                    run `runcom plan set` with that file
//   !new <n> <mode>                                                 open a tile, link it to job n, run helper.sh <mode>
//   !job <n> --done "text" | --failed "why" | --pane <id>           run `runcom plan job …`
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(`--${name}`); return i < 0 ? '' : argv[i + 1]; };
const LOG = opt('log');
const log = (o) => fs.appendFileSync(LOG, JSON.stringify(o) + '\n');
const out = (s) => process.stdout.write(s);
const state = (s, extra = '') => out(`\x1b]7501;state=${s}${extra}\x07`);

function cli(args, input) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [process.env.GRIDTERM_CLI, ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    let stdout = ''; let stderr = '';
    c.stdout.on('data', (d) => { stdout += d; });
    c.stderr.on('data', (d) => { stderr += d; });
    c.on('close', (code) => { log({ cli: args, code, stdout, stderr }); out(`\r\n[cli ${args.slice(0, 3).join(' ')} -> ${code}] ${stderr}\r\n`); resolve({ code, stdout, stderr }); });
    c.stdin.end(input || '');
  });
}
// The reviewed protocol is `runcom plan set --pane <lead>`. While that command does not exist, the plan is also left in
// <project>/.runcom/plan.json (BUILD-PLAN section 6), so the other checks can still run. { fallback: true } records it.
async function sendPlan(file) {
  const text = fs.readFileSync(file, 'utf8');
  const r = await cli(['plan', 'set', '--pane', process.env.GRIDTERM_PANE, ...(requestId ? ['--request', requestId] : [])], text);
  if (r.code && /unknown command/.test(r.stderr) && opt('proj')) {
    fs.mkdirSync(path.join(opt('proj'), '.runcom'), { recursive: true });
    let out = text; // what Runcom would have written: the plan with its id and the request it answers
    try { out = JSON.stringify({ ...JSON.parse(text), id: `standin-${Date.now()}`, ...(requestId ? { requestId } : {}) }); } catch {}
    fs.writeFileSync(path.join(opt('proj'), '.runcom', 'plan.json'), out);
    log({ fallback: true });
  }
  return r;
}

async function command(line) {
  const [verb, ...rest] = line.slice(1).match(/"[^"]*"|\S+/g).map((w) => w.replace(/^"|"$/g, ''));
  if (verb === 'working') return state('working');
  if (verb === 'idle') return state('idle');
  if (verb === 'done') return state('done');
  if (verb === 'ask') { out('\r\nDo you trust the files in this folder?\r\n> 1. Yes\r\n  2. No\r\n'); return state('blocked', ':kind=permission'); }
  if (verb === 'ask-unknown') { out('\r\nWhich of the two extracts should I use?\r\n'); return state('blocked', ':kind=question'); }
  if (verb === 'plan') return sendPlan(rest[0]);
  if (verb === 'job') return cli(['plan', 'job', ...rest, ...planFlags]);
  if (verb === 'new') {
    const [n, mode] = rest;
    const r = await cli(['new', '--name', `job${n}`]);
    const id = (r.stdout.match(/\d+/) || [])[0];
    if (!id) return log({ error: 'runcom new gave no tile number', r });
    log({ opened: Number(id), job: Number(n) });
    // the order the Start message gives: open a tile, start and brief it, then report the tile
    await cli(['send', id, `sh '${path.join(__dirname, 'helper.sh')}' ${mode || 'hold'}`]);
    await new Promise((r) => setTimeout(r, 1500));
    return cli(['plan', 'job', n, '--pane', id, ...planFlags]);
  }
  log({ error: `unknown test command ${verb}` });
}

let planFlags = []; // --plan <id> --request <id>, as the Start message gives them for `plan job`
let requestId = ''; // the plan request names it; a real lead copies it from the command it is told to run
async function message(text) {
  if (text.startsWith('!')) return command(text);
  log({ got: text });
  for (const f of ['--plan', '--request']) { const m = new RegExp(f + ' ([\\w.-]*\\w)').exec(text); if (m && /^Start /.test(text)) planFlags = [...planFlags.filter((x, i, a) => x !== f && a[i - 1] !== f), f, m[1]]; }
  if (/^Plan request from Runcom/.test(text)) requestId = (/--request (\S+)/.exec(text) || [])[1] || '';
  state('working');
  out(`\r\nGOT ${text.slice(0, 60).replace(/[\r\n]+/g, ' ')}\r\n`);
  await new Promise((r) => setTimeout(r, Number(opt('delay') || 300)));
  if (/^Plan request from Runcom/.test(text) && !argv.includes('--silent') && opt('plan')) await sendPlan(opt('plan'));
  else if (/^Change the plan:/.test(text) && opt('change')) await sendPlan(opt('change'));
  else if (/^Start (this )?plan\b/.test(text)) {
    const pace = Number((/at most (\d+)/i.exec(text) || [])[1]);
    try { log({ start: { pace, jobs: JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)) } }); } catch (e) { log({ error: `could not read the start message: ${e.message}` }); }
  }
  state('idle');
}

let buf = ''; let pasting = false;
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  log({ raw: d });
  for (let i = 0; i < d.length; i++) {
    if (d.startsWith('\x1b[200~', i)) { pasting = true; i += 5; continue; }
    if (d.startsWith('\x1b[201~', i)) { pasting = false; i += 5; continue; }
    const ch = d[i];
    if (ch === '\x03') process.exit(0);
    if (ch === '\x15') { buf = ''; continue; }
    if (ch === '\r' && !pasting) { const t = buf; buf = ''; if (t) message(t); continue; }
    if (ch === '\x1b') continue; // a lone Esc is visible in the raw record
    buf += ch === '\r' ? '\n' : ch;
    out(ch === '\r' ? '\r\n' : ch);
  }
});
out('\x1b[?2004h'); // bracketed paste, as Claude Code does
out('stand-in lead ready\r\n> ');
state('idle');
log({ ready: true, pane: Number(process.env.GRIDTERM_PANE) });
