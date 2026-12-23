// The "not asking" mark is the warning: orange text and border in every appearance (real, HIDDEN instances).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runApp } = require('../../scripts/ux-harness');

for (const appearance of ['classic', 'void', 'aurora', 'hud', 'phosphor', 'blueprint']) {
  test(`the mark is orange, with a border, in ${appearance}`, { timeout: 60000 }, async () => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'trust-mark-'));
    fs.writeFileSync(path.join(data, 'trust.json'), '{"v":2,"all":true,"projects":[]}'); // unsealed: a development copy
    try {
      const r = await runApp({ appearance, delay: 25000, timeout: 40000, env: { GRIDTERM_USER_DATA: data }, js: `(async () => {
        await new Promise((r) => setTimeout(r, 2500));
        const m = document.getElementById('btn-trust'); const s = m && getComputedStyle(m);
        return JSON.stringify(s ? [document.documentElement.className, s.color, s.borderTopColor, s.borderTopStyle] : null); })()` });
      assert.ok(r.ok, r.error + r.log);
      assert.ok(r.value, 'no mark: ' + r.log);
      const orange = 'rgb(255, 180, 84)';
      assert.deepEqual(r.value.slice(1), [orange, orange, 'solid'], r.value[0]);
    } finally { fs.rmSync(data, { recursive: true, force: true }); }
  });
}
