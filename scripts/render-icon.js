// Renders assets/icon.svg to PNGs at every size macOS needs, then builds assets/icon.icns.
// Usage: npx electron scripts/render-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const svg = fs.readFileSync(path.join(root, 'assets/icon.svg'), 'utf8');
const sizes = [16, 32, 64, 128, 256, 512, 1024];

app.whenReady().then(async () => {
  if (process.platform === 'darwin') { try { app.setActivationPolicy('prohibited'); app.dock.hide(); } catch {} } // never in the Dock, never the active app
  const win = new BrowserWindow({
    width: 1024, height: 1024, show: false, transparent: true, frame: false,
    webPreferences: { offscreen: true },
  });
  win.webContents.setFrameRate(1);
  const html = `<html><body style="margin:0;background:transparent">${svg}</body></html>`;
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 500));
  const full = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });

  const set = path.join(root, 'assets/icon.iconset');
  fs.rmSync(set, { recursive: true, force: true });
  fs.mkdirSync(set, { recursive: true });
  fs.writeFileSync(path.join(root, 'assets/icon.png'), full.toPNG());
  for (const s of sizes) {
    const png = full.resize({ width: s, height: s, quality: 'best' }).toPNG();
    if (s <= 512) fs.writeFileSync(path.join(set, `icon_${s}x${s}.png`), png);
    if (s >= 32) fs.writeFileSync(path.join(set, `icon_${s / 2}x${s / 2}@2x.png`), png);
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(root, 'assets/icon.icns')]);
  fs.rmSync(set, { recursive: true, force: true });
  console.log('wrote assets/icon.png and assets/icon.icns');
  app.exit(0);
});
