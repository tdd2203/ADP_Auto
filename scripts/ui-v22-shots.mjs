#!/usr/bin/env node
// UI v22: the Profile table with REALISTIC fixtures (ui-lab.mjs v22) at the eight widths: screenshots + the cut-text measure + column widths.
//   UI_PUBLIC=<copy of src/ui/public> node scripts/ui-v22-shots.mjs <out-dir> <prefix> [widths e.g. 1280,1440] [themes e.g. dark,light]
import path from 'node:path';
import { startLab } from './ui-lab.mjs';
import { CUT_MEASURE } from './ui-width-lib.mjs';

const OUT = process.argv[2] ?? 'out/ui-redesign/after-36';
const prefix = process.argv[3] ?? 'sau';
const widths = (process.argv[4] ?? '1181,1280,1401,1440,1600,2000,2560,3840').split(',').map(Number);
const themes = (process.argv[5] ?? 'dark').split(',');
const lab = await startLab({ profileCount: 26 });
let bad = 0;
try {
  for (const theme of themes) for (const w of widths) {
    await lab.size(w, w >= 2560 ? 1300 : 900); await lab.theme(theme); await lab.load();
    if (process.env.FILTER) { await lab.ev(`document.querySelector('[data-filter="${process.env.FILTER}"]').click()`); await lab.sleep(500); }
    const m = await lab.ev(CUT_MEASURE);
    console.log(`${w} ${theme}: cols ${m.cols.join(' · ')} | table ${m.table} | rowH ${m.heights.join('/')} | gap ${m.gapMax}px ${m.gapPct}% ${JSON.stringify(m.gaps)} | cut ${m.cut.length}${m.cut.length ? ' ' + JSON.stringify(m.cut.slice(0, 8)) : ''}`);
    if (m.cut.length) bad++;
    await lab.shot(path.join(OUT, process.env.DIR ?? 'profile', `${prefix}-${w}-${theme}.png`));
  }
} finally { await lab.close(); }
process.exit(bad ? 1 : 0);
