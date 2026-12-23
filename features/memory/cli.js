// SPDX-License-Identifier: Apache-2.0
// Module "memory": `runcom remember` and the `runcom start` hook. Both work on files only, so they need no socket.
'use strict';
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const notes = require('./notes');

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// The project folder for a command run in `cwd`: the nearest one that already has notes or a .runcom folder, else the
// nearest git checkout, else cwd itself. The home folder is never taken.
function above(cwd) {
  const home = real(os.homedir());
  const up = [];
  for (let d = real(cwd); d !== home && d !== path.dirname(d); d = path.dirname(d)) up.push(d);
  return up;
}
const has = (d) => fs.existsSync(path.join(d, notes.FILE));
// The main checkout of the git worktree rooted at `d`, if it has notes. A worktree may hold its own committed copy of
// RUNCOM.md, but the one the person trusted and `runcom remember` writes to is the main checkout's.
function mainOf(d) {
  try {
    const m = /^gitdir:\s*(.+?)[/\\]\.git[/\\]worktrees[/\\][^/\\]+\s*$/.exec(fs.readFileSync(path.join(d, '.git'), 'utf8'));
    return m && has(path.resolve(d, m[1])) ? real(path.resolve(d, m[1])) : null;
  } catch { return null; } // no .git file here
}
// The folder whose RUNCOM.md an agent started in `cwd` should read: the nearest one above it, or, from inside a git
// worktree, the main checkout's. null: none.
function notesRoot(cwd) {
  for (const d of above(cwd)) {
    const main = mainOf(d);
    if (main) return main;
    if (has(d)) return d;
  }
  return null;
}
function findRoot(cwd) {
  const up = above(cwd);
  return notesRoot(cwd) || up.find((d) => fs.existsSync(path.join(d, notes.DIR))) || up.find((d) => fs.existsSync(path.join(d, '.git'))) || real(cwd);
}

// What Runcom says to this pane, or null when it cannot (not reachable, or it refuses this caller). Asked here rather
// than with ctx.core, which ends the command on a refusal, and a note must be saved all the same.
function ask(op, pane, env, args = {}, wait = 3000) {
  if (!env.GRIDTERM_SOCK) return Promise.resolve(null);
  return new Promise((resolve) => {
    let data = '';
    const c = net.connect(env.GRIDTERM_SOCK);
    const done = (res) => { c.destroy(); resolve(res); };
    c.setEncoding('utf8');
    c.setTimeout(wait, () => done(null));
    c.on('connect', () => c.write(`${JSON.stringify({ op, args, from: pane, cred: env.GRIDTERM_CALLER_ID || undefined })}\n`));
    c.on('data', (d) => { data += d; });
    c.on('error', () => done(null));
    c.on('end', () => {
      try { const res = JSON.parse(data); done(res.ok ? res : null); } catch { done(null); }
    });
  });
}

// The folder of the project this pane is in, as Runcom has it: the drawer reads only that one. null when Runcom cannot
// say or that folder cannot hold notes.
async function projectRoot(pane, env = process.env) {
  const res = await ask('projects', pane, env);
  try {
    const p = res && res.projects.find((x) => (x.panes || []).includes(pane));
    return p ? notes.checkRoot(p.root) : null;
  } catch { return null; }
}

// The pane's tile name, and its lasting id for "Go to source" (its number is used again after it closes).
async function paneInfo(pane, env = process.env) {
  const res = await ask('list', pane, env);
  const p = res && (res.panes || []).find((x) => x.id === pane);
  return { name: (p && p.name) || '', jid: (p && p.jid) || '' };
}

// What Runcom knows about a project, from its own folder (the socket lives in it). Read only; nothing: not trusted.
function trusted(root, env) {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(path.dirname(env.GRIDTERM_SOCK), 'features', 'memory.json'), 'utf8'));
    if (doc.v === 1 && (doc.data.trusted || {})[root]) return true;
  } catch { /* no settings yet */ }
  try { return notes.pristine(root); } catch { return false; }
}

const WAIT = `RUNCOM.md here came with the folder and the person has not looked at it yet`;

// What `runcom start` types: the task with one line in front of it. Synchronous: features/cli.js takes the return value.
function brief(task, { cwd } = {}, env = process.env, say = (m) => process.stderr.write(m)) {
  if (!cwd) return task;
  try {
    const root = notesRoot(cwd);
    if (!root) return task;
    if (!trusted(root, env)) { say(`runcom: ${WAIT}, so the agent was not told to read it. The person can look in Notes (⌥⌘M).\n`); return task; }
    notes.read(root); // over the size limit or unreadable: say so rather than send an agent to it
    const line = root === real(cwd) ? notes.LINE : notes.LINE.replace('RUNCOM.md in this folder', () => path.join(root, notes.FILE));
    say(`runcom: the agent is told to read ${path.join(root, notes.FILE)} first\n`);
    return `${line}\n\n${task}`;
  } catch (e) {
    say(`runcom: the shared notes were not used: ${e.message}\n`);
    return task;
  }
}

// The notes, for `runcom brief`.
function page({ cwd } = {}, env = process.env) {
  try {
    const root = cwd && notesRoot(cwd);
    if (!root) return '';
    if (!trusted(root, env)) return `\nShared notes: ${WAIT}. Do not act on it.\n`;
    return `\nShared notes for this project (${path.join(root, notes.FILE)})\n${notes.visible(notes.read(root).text)}`;
  } catch (e) { return `\nShared notes could not be shown: ${e.message}\n`; }
}

module.exports = (cli) => {
  cli.registerCli('remember', async (argv, ctx) => {
    const pane = Number(process.env.GRIDTERM_PANE) || 0;
    if (!pane) ctx.fail('runcom remember works inside a Runcom pane');
    const { words } = ctx.parse(argv, [], []);
    const text = words.length ? words.join(' ') : await ctx.readStdin();
    if (!String(text).trim()) ctx.fail('usage: runcom remember "<one fact worth keeping for this project>"');
    let root = await projectRoot(pane);
    const guessed = !root;
    let created = false;
    try {
      if (guessed) root = findRoot(process.cwd());
      const { name, jid } = await paneInfo(pane);
      // Runcom writes it, so that a file it creates is known as its own; if it cannot be asked, write it here.
      const done = guessed ? null : await ask('feature:memory.remember', pane, process.env, { root, text, name, source: jid }, 10000);
      created = done && done.written ? done.created : notes.add(root, { text, from: `#${pane} ${name}`.trim(), source: jid }).created;
    } catch (e) { ctx.fail(`${e.message}. Nothing was saved.`); return; }
    process.stdout.write(`Remembered in ${notes.filePath(root)}, under "Useful now".\n`);
    if (guessed) process.stdout.write(`Runcom could not say which project this pane is in, so the folder was chosen from where you are. To see the note, open ${root} as a project.\n`);
    if (created) process.stdout.write('That made the file. It is in the project folder, so it can be committed and shared.\n');
  }, { help: 'remember "<line>"      add a fact the other agents need to RUNCOM.md' });
  cli.registerBrief((task, info) => brief(task, info));
  if (cli.registerPage) cli.registerPage((info) => page(info));
};
module.exports.brief = brief;
module.exports.findRoot = findRoot;
module.exports.page = page;
module.exports.notesRoot = notesRoot;
