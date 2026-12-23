// SPDX-License-Identifier: Apache-2.0
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function register(api) {
  api.handle('list', async ({ root } = {}) => {
    if (!root) return { files: [], total: 0 };
    const project = fs.realpathSync(root);
    const runcom = path.join(project, '.runcom');
    const shelf = path.join(runcom, 'shelf');
    let realShelf;
    try {
      const runStat = fs.lstatSync(runcom);
      const shelfStat = fs.lstatSync(shelf);
      if (runStat.isSymbolicLink() || shelfStat.isSymbolicLink() || !runStat.isDirectory() || !shelfStat.isDirectory()) throw new Error('results folder is not a safe directory');
      realShelf = fs.realpathSync(shelf);
      if (!realShelf.startsWith(`${project}${path.sep}`)) throw new Error('results folder is outside the project');
    }
    catch (err) { if (err.code === 'ENOENT') return { files: [], total: 0, missing: true }; throw err; }
    const files = [];
    async function walk(dir) {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (ent.name.startsWith('.')) continue;
        const p = path.join(dir, ent.name);
        if (ent.isSymbolicLink()) continue;
        try {
          const st = fs.lstatSync(p);
          const resolved = fs.realpathSync(p);
          if (st.isSymbolicLink() || (resolved !== realShelf && !resolved.startsWith(`${realShelf}${path.sep}`))) continue;
        } catch (_) { continue; }
        if (ent.isDirectory()) { await walk(p); continue; }
        if (!ent.isFile() || !/\.(html?|md)$/i.test(ent.name)) continue;
        let fd;
        let st;
        try {
          fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
          st = fs.fstatSync(fd);
          const resolved = fs.realpathSync(p);
          if (!st.isFile() || (resolved !== realShelf && !resolved.startsWith(`${realShelf}${path.sep}`))) { fs.closeSync(fd); continue; }
        } catch (_) { if (fd !== undefined) fs.closeSync(fd); continue; }
        if (st.size > 2 * 1024 * 1024) {
          fs.closeSync(fd);
          files.push({ path: p, stream: path.relative(shelf, path.dirname(p)) || 'No stream', title: ent.name, summary: '', from: 'maker not known', mtime: st.mtimeMs, size: st.size, hash: '', tooBig: true });
          continue;
        }
        let bytes; let after;
        try { bytes = fs.readFileSync(fd); after = fs.fstatSync(fd); }
        finally { fs.closeSync(fd); }
        if (st.size !== after.size || st.mtimeMs !== after.mtimeMs) continue;
        const raw = bytes.toString('utf8').replace(/^\uFEFF/, '');
        const clean = raw.replace(/<!--[\s]*runcom\b[\s\S]*?-->/i, '');
        const title = ((clean.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || (clean.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || (clean.match(/^\s*#\s+(.+)$/m) || [])[1] || ent.name).replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').trim();
        const summary = ((clean.match(/<meta\s+name=["']description["']\s+content=["']([^"']*)/i) || [])[1] || (clean.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || (clean.match(/^(?!\s*#)(.+)$/m) || [])[1] || '').replace(/<[^>]*>/g, '').trim();
        const report = (await api.artifacts.list({ projectRoot: project })).find((a) => (a.files || []).some((f) => { try { return path.resolve(project, f.path) === p; } catch (_) { return false; } }) && a.who === 'verified');
        const comment = raw.slice(0, 2048).match(/<!--[\s]*runcom\s+from:#?(\d+)[\s]*-->/i);
        let from = report ? `#${report.pane} ${report.agent || 'helper'}` : comment ? `says #${comment[1]}` : 'maker not known';
        files.push({ path: p, stream: path.relative(shelf, path.dirname(p)) || 'No stream', title: title || ent.name, summary, from, verified: !!report, unsafePath: /[\x00-\x1f\x7f-\x9f]/.test(p), mtime: st.mtimeMs, size: st.size, hash: crypto.createHash('sha1').update(bytes).digest('hex') });
      }
    }
    await walk(realShelf);
    files.sort((a, b) => b.mtime - a.mtime);
    const total = files.length;
    return { files: files.slice(0, 200), total };
  });
}
module.exports = { register };
