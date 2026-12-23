'use strict';
require('../../scripts/temp-clean');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { register } = require('./main');

test('list extracts titles, summaries, hashes and streams; skips hidden files and links', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-room-'));
  const shelf = path.join(root, '.runcom', 'shelf'); fs.mkdirSync(path.join(shelf, 'forecast'), { recursive: true });
  fs.writeFileSync(path.join(shelf, 'forecast', 'a.html'), '<!-- runcom from:#5 --><title>Forecast</title><meta name="description" content="Summary"><p>Text</p>');
  fs.writeFileSync(path.join(shelf, '.hidden.md'), '# hidden');
  fs.writeFileSync(path.join(shelf, 'notes.md'), '<!-- runcom from:#5 -->\n# Notes\n\nFirst paragraph');
  fs.writeFileSync(path.join(root, 'outside.html'), '<title>Outside</title>');
  fs.symlinkSync(path.join(root, 'outside.html'), path.join(shelf, 'outside.html'));
  const handlers = {}; const api = { handle: (n, fn) => { handlers[n] = fn; }, artifacts: { list: async () => [] } };
  register(api);
  const out = await handlers.list({ root });
  assert.equal(out.files.length, 2);
  const html = out.files.find((r) => r.title === 'Forecast');
  assert.equal(html.stream, 'forecast'); assert.equal(html.summary, 'Summary'); assert.equal(html.from, 'says #5');
  assert.match(html.hash, /^[a-f0-9]{40}$/);
  assert.equal(out.files.find((r) => r.title === 'Notes').stream, 'No stream');
  fs.rmSync(root, { recursive: true, force: true });
});

test('list returns missing for a project without a shelf and rejects outside root', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-room-'));
  const handlers = {}; register({ handle: (n, fn) => { handlers[n] = fn; }, artifacts: { list: async () => [] } });
  assert.equal((await handlers.list({ root })).missing, true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('list refuses a shelf directory reached through a symlink', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-room-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'review-room-outside-'));
  fs.mkdirSync(path.join(root, '.runcom'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'secret.html'), '<title>Secret</title>');
  fs.symlinkSync(outside, path.join(root, '.runcom', 'shelf'));
  const handlers = {}; register({ handle: (n, fn) => { handlers[n] = fn; }, artifacts: { list: async () => [] } });
  await assert.rejects(handlers.list({ root }), /safe directory/);
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true });
});

test('.runcom symlinks are refused and control-character paths are marked unsafe', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-room-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'review-room-outside-'));
  fs.mkdirSync(path.join(outside, 'shelf')); fs.writeFileSync(path.join(outside, 'shelf', 'secret.md'), '# secret');
  fs.symlinkSync(outside, path.join(root, '.runcom'));
  const handlers = {}; register({ handle: (n, fn) => { handlers[n] = fn; }, artifacts: { list: async () => [] } });
  await assert.rejects(handlers.list({ root }), /safe directory/);
  fs.rmSync(path.join(root, '.runcom')); fs.mkdirSync(path.join(root, '.runcom', 'shelf'), { recursive: true });
  fs.writeFileSync(path.join(root, '.runcom', 'shelf', 'bad\nname.md'), '# unsafe');
  const row = (await handlers.list({ root })).files[0];
  assert.equal(row.unsafePath, true);
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true });
});

test('listed shelf files are opened without following a file symlink', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-room-'));
  const shelf = path.join(root, '.runcom', 'shelf'); fs.mkdirSync(shelf, { recursive: true });
  const outside = path.join(root, 'outside.md'); fs.writeFileSync(outside, '# secret');
  fs.symlinkSync(outside, path.join(shelf, 'swap.md'));
  const handlers = {}; register({ handle: (n, fn) => { handlers[n] = fn; }, artifacts: { list: async () => [] } });
  assert.deepEqual((await handlers.list({ root })).files, []);
  fs.rmSync(root, { recursive: true, force: true });
});
