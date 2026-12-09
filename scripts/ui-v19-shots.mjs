#!/usr/bin/env node
// UI v19: Profile table at many widths on the scratch lab (scripts/ui-lab.mjs): one PNG per width + a report of cut text.
//   UI_PUBLIC=<copy of src/ui/public> node scripts/ui-v19-shots.mjs <out-dir> <prefix> [width ...]
import path from 'node:path';
import { startLab } from './ui-lab.mjs';

const OUT = process.argv[2] ?? 'out/ui-redesign/after-33/profiles';
const prefix = process.argv[3] ?? 'sau';
const widths = process.argv.slice(4).map(Number).filter(Boolean);
const W = widths.length ? widths : [1181, 1280, 1401, 1440, 2000, 2560];
const CUT = `(() => { const out = []; const t = document.querySelector('.grid.accounts');
  for (const el of t.querySelectorAll('th, td, td *, th *')) { if (el.closest('.sr-only') || getComputedStyle(el).visibility === 'hidden') continue; const r = el.getBoundingClientRect(); if (!r.width) continue;
    const cut = el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline'; const ell = cut && /ellipsis/.test(getComputedStyle(el).textOverflow);
    if (cut && el.textContent.trim()) out.push((ell ? 'ELL ' : 'CUT ') + (el.closest('td,th')?.className || '') + ' ' + el.className + ' "' + el.textContent.trim().slice(0, 40) + '" ' + el.scrollWidth + '>' + el.clientWidth); }
  return out.slice(0, 40); })()`;
const lab = await startLab();
let bad = 0;
try {
  for (const w of W) for (const theme of w === 1440 ? ['light', 'dark'] : ['dark']) {
    await lab.size(w); await lab.theme(theme); await lab.load();
    const cuts = await lab.ev(CUT);
    const hdr = await lab.ev(`[...document.querySelectorAll('.grid.accounts th')].filter(h=>h.getBoundingClientRect().width>0).map(h=>h.textContent.trim()+':'+Math.round(h.getBoundingClientRect().width)).join(' | ')`);
    console.log(`${w} ${theme}: ${cuts.length ? cuts.join('\n   ') : 'no cut text'}\n   ${hdr}`);
    if (cuts.some((c) => c.startsWith('CUT') || /Đăng nhập|198\./.test(c))) bad++;
    await lab.shot(path.join(OUT, `${prefix}-${w}-${theme}.png`));
  }
  if (lab.errors.length) { console.error('page errors:', lab.errors.slice(0, 5)); bad++; }
} finally { await lab.close(); }
process.exit(bad ? 1 : 0);
