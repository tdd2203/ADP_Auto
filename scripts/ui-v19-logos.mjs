#!/usr/bin/env node
// UI v19: the five OS logos at 16 px and 32 px, 1x and 2x, light and dark, in a strip on the lab page.
//   UI_PUBLIC=<copy> node scripts/ui-v19-logos.mjs <out-dir>
import path from 'node:path';
import fs from 'node:fs';
import { startLab } from './ui-lab.mjs';
const OUT = process.argv[2] ?? 'out/ui-redesign/after-33/os-logos';
const lab = await startLab();
try {
  for (const theme of ['light', 'dark']) for (const dpr of [1, 2]) {
    await lab.send('Emulation.setDeviceMetricsOverride', { width: 520, height: 150, deviceScaleFactor: dpr, mobile: false });
    await lab.theme(theme); await lab.load();
    await lab.ev(`(() => { document.body.innerHTML = '<div id="strip" style="padding:16px;background:var(--bg);color:var(--text-3);font:15px sans-serif"></div>'; const s = document.querySelector('#strip');
      for (const sz of [16, 32]) { const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:24px;align-items:center;margin-bottom:12px'; for (const os of ['macOS','Windows','Linux','Android','iOS']) { row.innerHTML += '<span style="display:inline-flex;align-items:center;gap:8px;color:var(--text-2)">' + osIcon(os) + '<span style="color:var(--text);font-size:15px">' + os + '</span></span>'; } s.appendChild(row); if (sz === 32) row.querySelectorAll('.os-ico').forEach((e) => { e.style.width = '32px'; e.style.height = '32px'; }); } return true; })()`);
    await lab.sleep(300);
    const shot = (await lab.send('Page.captureScreenshot', { format: 'png' })).result.data;
    fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, `${process.argv[3] ?? 'sau'}-${theme}-${dpr}x.png`), Buffer.from(shot, 'base64'));
  }
} finally { await lab.close(); }
