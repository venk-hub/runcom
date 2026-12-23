#!/usr/bin/env node
// node-pty 1.1.0 on macOS leaks one /dev/ptmx per spawn: pty_posix_spawn opens a spare to keep the low descriptors
// busy and its clean-up loop never closes index 0; it keeps its copy of the slave too. macOS has 511 ptys in all, so after enough tiles nothing on the
// machine can open a terminal. This corrects the source; postinstall runs it before electron-rebuild compiles it.
'use strict';
const fs = require('fs');
const path = require('path');

const OWN = path.join(__dirname, '..', 'node_modules', 'node-pty');
// [what node-pty 1.1.0 has, what it should be]
const fixes = [
  // the spare /dev/ptmx (index 0, the only one there normally is) was never closed
  ['  for (; count > 0; count--) {\n    close(low_fds[count]);\n  }\n',
    '  for (size_t i = 0; i <= count && i < 3; i++) {\n    close(low_fds[i]);\n  }\n'],
  // nor was this process's copy of the slave end: the child has its own
  ['  posix_spawnattr_destroy(&attrs);\n\n  for (',
    '  posix_spawnattr_destroy(&attrs);\n  close(slave);\n\n  for ('],
  // nor the kqueue that watches for each shell's exit
  ['          HANDLE_EINTR(waitpid(pid, &stat_loc, 0));\n        }\n      }\n    }\n#else',
    '          HANDLE_EINTR(waitpid(pid, &stat_loc, 0));\n        }\n      }\n    }\n    close(kq);\n#else'],
];
// Why the compiled module of `dir` cannot be trusted to hold these fixes; '' if it can. The build asks before packaging.
function stale(dir = OWN) {
  const cc = path.join(dir, 'src', 'unix', 'pty.cc');
  const bin = path.join(dir, 'build', 'Release', 'pty.node');
  if (!fs.existsSync(bin) || !fs.existsSync(path.join(dir, 'build', 'Release', 'spawn-helper'))) return 'node-pty has not been compiled here (node_modules/node-pty/build/Release): run npm run postinstall';
  if (!fixes.every(([, good]) => fs.readFileSync(cc, 'utf8').includes(good))) return 'node-pty is not patched: run npm run postinstall';
  if (fs.statSync(bin).mtimeMs < fs.statSync(cc).mtimeMs) return 'node-pty was patched after it was last compiled: run npm run postinstall';
  return '';
}
module.exports = { stale };

if (require.main === module) {
  const file = path.join(process.argv[2] || OWN, 'src', 'unix', 'pty.cc');
  let src = fs.readFileSync(file, 'utf8');
  const was = src;
  for (const [bad, good] of fixes) {
    if (src.includes(good)) continue;
    if (!src.includes(bad)) {
      console.error(`patch-node-pty: ${file} is not the code this patch was written for. Check that node-pty no longer leaks (node scripts/test-pty-leak.js), then update or remove the patch.`);
      process.exit(1);
    }
    src = src.replace(bad, good);
  }
  if (src !== was) {
    fs.writeFileSync(file, src);
    console.log('patch-node-pty: fixed the macOS terminal leaks');
  }
}
