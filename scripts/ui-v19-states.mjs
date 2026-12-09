#!/usr/bin/env node
// UI v19: Profile page states on the scratch lab: ⋯ menu, tick bar, in-place note editor, empty list, stale / error banners.
//   UI_PUBLIC=<copy> node scripts/ui-v19-states.mjs <out-dir> [name ...]
import path from 'node:path';
import { startLab } from './ui-lab.mjs';
const OUT = process.argv[2] ?? 'out/ui-redesign/after-33/states';
const only = process.argv.slice(3);
const SCREENS = {
  'more-menu': async (l) => { await l.click('#rows tr[data-row] .more-btn'); await l.sleep(300); },
  'tick-bar': async (l) => { for (const i of [1, 2, 3]) await l.click(`#rows tr[data-row]:nth-child(${i + 1}) input[type=checkbox]`).catch(() => {}); await l.sleep(300); },
  'note-editor': async (l) => { await l.click('#rows tr[data-row] .rmk').catch(() => {}); await l.sleep(300); },
  'empty': async (l) => { await l.ev(`document.querySelector('#search')?.focus(); const i = document.querySelector('input[type=search], #search'); if (i) { i.value = 'khong-co-gi-nhu-vay'; i.dispatchEvent(new Event('input', { bubbles: true })); } true`); await l.sleep(500); },
  'stale': async (l) => { await l.ev(`S.vaultStale = true; S.snap.api = { up: false, ok: false, port: 50325 }; if (typeof renderAll === 'function') renderAll(); true`).catch(() => {}); await l.sleep(500); },
};
const lab = await startLab();
let bad = 0;
try {
  for (const [name, run] of Object.entries(SCREENS)) {
    if (only.length && !only.includes(name)) continue;
    for (const [w, theme, tag] of [[1440, 'light', '1440-light'], [1440, 'dark', '1440-dark'], [2560, 'dark', '2560-dark']]) {
      await lab.size(w); await lab.theme(theme); await lab.load();
      try { await run(lab); } catch (err) { console.error(`MISS ${name}: ${err.message}`); bad++; }
      await lab.shot(path.join(OUT, `${name}-${tag}.png`));
    }
  }
} finally { await lab.close(); }
process.exit(bad ? 1 : 0);
