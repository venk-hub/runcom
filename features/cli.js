// SPDX-License-Identifier: Apache-2.0
// The CLI side of the module API. A module's features/<name>/cli.js exports (cli) => { cli.registerCli(verb, handler,
// { help }); cli.registerBrief(fn) }. handler(argv, ctx): ctx = { call(verb, args) -> this module's main-process op,
// core(op, args) -> an ordinary runcom operation, parse, fail, readStdin }. Core verbs always win over a module's.
'use strict';
const fs = require('fs');
const path = require('path');
const NAMES = require('./names');

function load(names = NAMES, dir = __dirname) {
  const verbs = new Map();
  const briefs = [];
  const pages = [];
  for (const name of names) {
    const file = path.join(dir, name, 'cli.js');
    if (!fs.existsSync(file)) continue;
    try {
      require(file)({
        registerCli: (verb, handler, { help = '' } = {}) => { if (!verbs.has(verb)) verbs.set(verb, { name, handler, help }); },
        registerBrief: (fn) => briefs.push(fn),
        registerPage: (fn) => pages.push(fn), // text `runcom brief` prints after its own
      });
    } catch (err) { process.stderr.write(`runcom: features/${name}: ${err.message}\n`); }
  }
  return { verbs, briefs, pages };
}
let loaded = null;
const get = () => loaded || (loaded = load());

async function run(verb, argv, ctx) {
  const v = get().verbs.get(verb);
  if (!v) return false;
  await v.handler(argv, { ...ctx, core: ctx.call, call: (op, args, onUnreachable) => ctx.call(`feature:${v.name}.${op}`, args, onUnreachable) });
  return true;
}
const help = () => [...get().verbs.values()].map((v) => v.help).filter(Boolean).map((h) => `  ${h}\n`).join('');
// `runcom start` passes the task through each module's brief hook: fn(task, { agent, cwd }) -> the task to type.
const brief = (task, info) => get().briefs.reduce((t, f) => { try { return String(f(t, info) || t); } catch { return t; } }, task);

const page = (info) => get().pages.map((f) => { try { return String(f(info) || ''); } catch { return ''; } }).join('');

module.exports = { run, help, brief, page, load };
