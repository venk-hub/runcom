#!/usr/bin/env node
// A shell that has ended must leave no pty open in the process that started it (see patch-node-pty.js).
'use strict';
const { execFileSync } = require('child_process');
if (process.platform !== 'darwin') process.exit(0);
const pty = require(process.env.RUNCOM_NODE_PTY || 'node-pty');

const held = () => execFileSync('/usr/sbin/lsof', ['-nP', '-p', String(process.pid)], { timeout: 10000 }).toString().split('\n').filter((l) => /\/dev\/ptmx|\/dev\/ttys\d+$|\(revoked\)/.test(l) && /^\S+\s+\d+\s+\S+\s+([3-9]|\d\d+)[urw]?\s/.test(l)).length; // both ends, open or revoked
// node-pty's exit watch: one kqueue per shell, to be closed with it
const queues = () => execFileSync('/usr/sbin/lsof', ['-nP', '-p', String(process.pid)], { timeout: 10000 }).toString().split('\n').filter((l) => /\sKQUEUE\s/.test(l)).length;
const run = () => new Promise((resolve) => { const p = pty.spawn('/bin/sh', ['-c', 'exit 0'], {}); p.onData(() => {}); p.onExit(resolve); });

setTimeout(() => { console.log('FAIL pty leak test timed out'); process.exit(1); }, 20000).unref();
(async () => {
  const before = held();
  const q0 = queues();
  for (let i = 0; i < 4; i++) await run();
  await new Promise((r) => setTimeout(r, 500));
  const left = held() - before;
  console.log(left ? `FAIL 4 shells ran and ended, ${left} terminal handles are still open (rebuild node-pty: npm run postinstall)` : 'ok   4 shells ran and ended, no terminal handle left open');
  const q = queues() - q0;
  console.log(q > 0 ? `FAIL ${q} kqueues are still open (rebuild node-pty: npm run postinstall)` : 'ok   no kqueue left open');
  process.exit(left || q > 0 ? 1 : 0);
})();
