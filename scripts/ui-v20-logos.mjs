#!/usr/bin/env node
// UI v20: the five OS logos — a sheet (16 / 32 / 64 px, labels under, nothing overlapping) at 1x and 2x, light and dark, and crops of real table rows.
//   UI_PUBLIC=<copy> node scripts/ui-v20-logos.mjs <out-dir> <prefix>
import path from 'node:path';
import fs from 'node:fs';
import { startLab } from './ui-lab.mjs';
const OUT = process.argv[2] ?? 'out/ui-redesign/after-34/os-logos';
const prefix = process.argv[3] ?? 'sau';
const OS = ['macOS', 'Windows', 'Linux', 'Android', 'iOS'];
const lab = await startLab();
const write = (name, data) => { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, `${prefix}-${name}.png`), Buffer.from(data, 'base64')); };
try {
  for (const theme of ['light', 'dark']) for (const dpr of [1, 2]) {
    await lab.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 230, deviceScaleFactor: dpr, mobile: false });
    await lab.theme(theme); await lab.load();
    await lab.ev(`(() => { document.body.innerHTML = ''; const s = document.createElement('div'); s.style.cssText = 'display:grid;grid-template-columns:repeat(5,112px);gap:14px 8px;padding:16px;background:var(--bg);color:var(--text-2);font:13px -apple-system,sans-serif'; document.body.appendChild(s);
      for (const sz of [16, 32, 64]) for (const os of ${JSON.stringify(OS)}) { const c = document.createElement('div'); c.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:6px'; c.innerHTML = osIcon(os); const slot = c.firstChild; slot.style.width = slot.style.height = sz + 'px'; const svg = slot.querySelector('svg'); svg.style.width = svg.style.height = sz + 'px'; if (sz === 16) { const t = document.createElement('span'); t.textContent = os; c.appendChild(t); } s.appendChild(c); } return true; })()`);
    await lab.sleep(300);
    write(`sheet-${theme}-${dpr}x`, (await lab.send('Page.captureScreenshot', { format: 'png' })).result.data);
    // crops of real rows: five rows with five systems (the lab gives the systems in order)
    for (const vw of [1440, 1280]) {
    await lab.send('Emulation.setDeviceMetricsOverride', { width: vw, height: 900, deviceScaleFactor: dpr, mobile: false });
    await lab.load();
    const rect = await lab.ev(`(() => { const r = [...document.querySelectorAll('#rows tr[data-row]')].slice(0, 10); const a = r[0].getBoundingClientRect(), b = r[9].getBoundingClientRect(); return { x: 24, y: a.top - 2, w: 330, h: b.bottom - a.top + 4 }; })()`);
    write(`rows-${vw}-${theme}-${dpr}x`, (await lab.send('Page.captureScreenshot', { format: 'png', clip: { x: rect.x, y: rect.y, width: rect.w, height: rect.h, scale: 1 } })).result.data);
    }
  }
} finally { await lab.close(); }
