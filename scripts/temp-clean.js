// Test files require this first: every folder they make with fs.mkdtemp* is removed when the process ends, passing,
// failing, throwing or stopped with a signal. (A process killed outright, SIGKILL, can clean nothing.)
'use strict';
const fs = require('fs');

if (!fs.mkdtempSync.cleans) {
  const made = new Set();
  const sync = fs.mkdtempSync;
  const later = fs.promises.mkdtemp;
  fs.mkdtempSync = (...a) => { const d = sync(...a); made.add(d); return d; };
  fs.mkdtempSync.cleans = true;
  fs.promises.mkdtemp = async (...a) => { const d = await later(...a); made.add(d); return d; };
  const clean = () => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {} } };
  process.on('exit', clean);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { clean(); process.kill(process.pid, sig); });
}
