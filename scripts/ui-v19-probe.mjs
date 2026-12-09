#!/usr/bin/env node
// UI v19 probe: open a lab screen script from argv and print the value of an expression.
//   UI_PUBLIC=<copy> node scripts/ui-v19-probe.mjs '<setup js>' '<probe js>' [width]
import { startLab } from './ui-lab.mjs';
const lab = await startLab();
try { await lab.size(Number(process.argv[4] ?? 1440)); await lab.load(); await lab.ev(process.argv[2]); await lab.sleep(500); console.log(JSON.stringify(await lab.ev(process.argv[3]), null, 1)); }
finally { await lab.close(); }
