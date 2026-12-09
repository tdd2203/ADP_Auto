#!/usr/bin/env node
// UI v23: every screen of the Mac-style window on the scratch lab (fake data only), at 1440x900 and 1920x1080, dark and light; Profile also at 1280 and 2560.
//   UI_PUBLIC=<copy of src/ui/public> node scripts/ui-v23-shots.mjs <out-dir> [screen ...]
import fs from 'node:fs';
import path from 'node:path';
import { startLab } from './ui-lab.mjs';
import { SCREENS as V21 } from './ui-v21-shots.mjs';

const OUT = process.argv[2] ?? 'out/ui-redesign/after-37';
const only = process.argv.slice(3);
const SCREENS = {
  profiles: V21.profiles,
  quality: V21.quality,
  bundles: V21.bundles,
  history: V21.history,
  'settings-proxy': V21['settings-proxy'],
  'settings-config': V21['settings-config'],
  'settings-system': V21['settings-system'],
  'create-1': V21['create-1'],
  'create-3': V21['create-3-auto'],
  'delete-confirm': V21['delete-confirm'],
  removed: async (l) => { await l.ev(`setFilter('stored')`); await l.sleep(500); },
  'tick-bar': V21['tick-bar-top'],
  'job-popup': V21['job-running'],
  'job-bubble': async (l) => { await V21['job-running'](l); await l.ev(`document.querySelector('#btn-tray-close').click()`); await l.sleep(500); },
  'row-menu': async (l) => { await l.click('#rows tr[data-row]:nth-child(3) [data-menu]'); await l.sleep(400); },
};
const BIG = [[1440, 900], [1920, 1080]];
const MATRIX = [];
for (const [w, h] of BIG) for (const theme of ['dark', 'light']) MATRIX.push([w, h, theme, 'all']);
for (const w of [1280, 2560]) for (const theme of ['dark', 'light']) MATRIX.push([w, w === 1280 ? 800 : 1440, theme, 'profiles']);
const lab = await startLab();
let bad = 0;
try {
  for (const [name, run] of Object.entries(SCREENS)) {
    if (only.length && !only.includes(name)) continue;
    for (const [w, h, theme, scope] of MATRIX) {
      if (scope === 'profiles' && name !== 'profiles') continue;
      await lab.size(w, h); await lab.theme(theme); await lab.load();
      try { await run(lab); } catch (err) { console.error(`MISS ${name} ${w}-${theme}: ${err.message}`); bad++; }
      if (process.env.CONTRAST_JS) { // v23 round 2: CONTRAST_JS=<file with the page expression of ui-macos-style's CONTRAST>: print what is under 4.5:1 (switched-off text: under 3:1)
        const c = await lab.ev(fs.readFileSync(process.env.CONTRAST_JS, 'utf8'));
        console.log(`${name} ${w}-${theme}: ${c.n} texts, lowest ${c.min}${c.bad.length ? ' BAD ' + JSON.stringify(c.bad.slice(0, 4)) : ''}`);
      }
      await lab.shot(path.join(OUT, `${name}-${w}x${h}-${theme}.png`));
    }
  }
  if (lab.errors.length) { console.error('page errors:', lab.errors.slice(0, 5)); bad++; }
} finally { await lab.close(); }
process.exit(bad ? 1 : 0);
