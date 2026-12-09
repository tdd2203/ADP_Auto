#!/usr/bin/env node
// UI v21: the v20 screens plus the Quality tab and the job popup, on the scratch lab. MATRIX env: "1440:light,1440:dark" (default those two).
//   UI_PUBLIC=<copy of src/ui/public> node scripts/ui-v21-shots.mjs <out-dir> <prefix> [screen ...]
import path from 'node:path';
import { startLab } from './ui-lab.mjs';
import { SCREENS as V20 } from './ui-v20-shots.mjs';
import { ELLIPSIS_ALL } from './ui-width-lib.mjs';

const OUT = process.argv[2] ?? 'out/ui-redesign/after-35/x';
const prefix = process.argv[3] ?? 'sau';
const only = process.argv.slice(4);
const tab = (name, wait) => async (l) => { await l.ev(`document.querySelector('.nav-item[data-tab="${name}"]').click()`); await l.until(wait, `tab ${name}`); await l.sleep(500); };
const JOB = (st) => `(() => { const now = Date.now(); const items = Array.from({ length: 5 }, (_, i) => ({ key: 'k' + i, label: ['rafael.ortiz.marketing@example.org', 'Tài khoản dự phòng số 7', 'olivia.stanton.ops@example.org', 'yuki.tanaka.research@example.org', 'k.lindqvist92@mail.example.org'][i], status: ${JSON.stringify(st)} === 'running' ? (i < 2 ? 'done' : i === 2 ? 'working' : 'pending') : ${JSON.stringify(st)} === 'attention' && i === 3 ? 'error' : 'done', detail: ${JSON.stringify(st)} === 'attention' && i === 3 ? 'Thiếu 1 proxy trống.' : '', info: { why: ${JSON.stringify(st)} === 'attention' && i === 3 ? 'Thiếu proxy trống' : '', retry: ${JSON.stringify(st)} === 'attention' && i === 3 } }));
  const j = { id: 'jp1', kind: 'create', title: 'Tạo 5 profile', lane: 'quick', status: ${JSON.stringify(st)} === 'running' ? 'running' : 'done', createdAt: now - 60000, startedAt: now - 58000, endedAt: ${JSON.stringify(st)} === 'running' ? null : now - 2000, claims: [], log: [], logCount: 0, items };
  S.jobs.set(j.id, j); renderAll(); return true; })()`;
export const SCREENS = {
  ...V20,
  quality: tab('quality', '!!document.querySelector("#quality tr, #quality .q-row, #tab-quality tr")'),
  'job-running': async (l) => { await l.ev(JOB('running')); await l.sleep(600); await l.click('#tray-bubble').catch(() => {}); await l.sleep(500); },
  'job-done': async (l) => { await l.ev(JOB('done')); await l.sleep(600); await l.click('#tray-bubble').catch(() => {}); await l.sleep(500); },
  'job-attention': async (l) => { await l.ev(JOB('attention')); await l.sleep(600); await l.click('#tray-bubble').catch(() => {}); await l.sleep(500); },
};
const MATRIX = (process.env.MATRIX ?? '1440:light,1440:dark').split(',').map((m) => { const [w, t] = m.split(':'); return [Number(w), t, `${w}-${t}`]; });
if (process.argv[1].endsWith('ui-v21-shots.mjs')) { // v23: importable (ui-v23-shots.mjs takes its screens)
const lab = await startLab();
let bad = 0;
try {
  for (const [name, run] of Object.entries(SCREENS)) {
    if (!only.includes(name)) continue;
    for (const [w, theme, tag] of MATRIX) {
      await lab.size(w, Number(process.env.H ?? 900)); await lab.theme(theme); await lab.load();
      try { await run(lab); } catch (err) { console.error(`MISS ${name} ${tag}: ${err.message}`); bad++; }
      if (process.env.CUTS) { const cut = await lab.ev(ELLIPSIS_ALL); console.log(`${name} ${tag}: ${cut.length} cut${cut.length ? ' ' + JSON.stringify(cut.slice(0, 10)) : ''}`); }
      await lab.shot(path.join(OUT, process.env.DIR ?? name, `${prefix}-${name}-${tag}.png`));
    }
  }
  if (lab.errors.length) { console.error('page errors:', lab.errors.slice(0, 5)); bad++; }
} finally { await lab.close(); }
  process.exit(bad ? 1 : 0);
}
