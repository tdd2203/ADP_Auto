#!/usr/bin/env node
// Screens of the dashboard, one by one, on the scratch lab (scripts/ui-lab.mjs): 1440 light + dark, 2560 dark, one PNG each.
//   node scripts/ui-v16-shots.mjs <out-dir> [screen ...]       UI_PUBLIC=<copy of src/ui/public> to look at a copy
import path from 'node:path';
import { startLab } from './ui-lab.mjs';

const OUT = process.argv[2] ?? 'out/ui-redesign/after-30';
const only = process.argv.slice(3);
const job = (n, kind, statuses, running) => `(() => { const now = Date.now(); const j = { id: 'jx${n}', kind: ${JSON.stringify(kind)}, title: 'Khôi phục từ thùng rác · ${n} profile', lane: 'long', status: ${running ? "'running'" : "'done'"}, createdAt: now - 12000, startedAt: now - 12000, endedAt: ${running ? 'null' : 'now - 1000'}, claims: [], result: ${running ? 'null' : "{ summary: 'Đã khôi phục 2 · hết chỗ 1' }"},
  items: Array.from({ length: ${n} }, (_, i) => { const st = ${JSON.stringify(statuses)}[i % ${statuses.length}]; return { key: 'k' + i, label: '#' + (100 + i) + ' xoa' + i + '@example.com', status: st, detail: { done: i % 2 ? 'Đã khôi phục · mất đăng nhập' : '', skipped: 'Hết chỗ', error: 'Không còn trong thùng rác', working: 'khôi phục', pending: '' }[st] ?? '' }; }) };
  S.jobs.clear(); S.jobs.set(j.id, j); S.viewJob = j.id; S.follow = true; S.trayHiddenAt = 0; S.trayFoldedFor = j.id; S.trayOpen = true; S.bubbleGone = null; renderActivity(); return true; })()`;
const SCREENS = {
  'job-running': { run: async (l) => { await l.ev(job(8, 'restore', ['done', 'done', 'working', 'pending'], true)); await l.sleep(200); } },
  'job-attention': { run: async (l) => { await l.ev(job(6, 'restore', ['done', 'done', 'skipped'], false)); await l.sleep(200); } },
  'job-bubble': { run: async (l) => { await l.ev(job(8, 'restore', ['done', 'done', 'working', 'pending'], true)); await l.ev('setTray(false)'); await l.sleep(200); } },
  'job-bubble-attention': { run: async (l) => { await l.ev(job(6, 'restore', ['done', 'skipped'], false)); await l.ev('setTray(false)'); await l.sleep(200); } },
  'job-bubble-done': { run: async (l) => { await l.ev(job(3, 'restore', ['done'], false)); await l.ev('setTray(false)'); await l.sleep(200); } },
  'profiles': { run: async () => {} },
  'settings-system': { run: async (l) => { await l.ev(`openSettings('system', false)`); await l.until('!!document.querySelector("#q2-plan")', 'system'); } },
  'settings-config': { run: async (l) => { await l.ev(`openSettings('config', false)`); await l.until('document.querySelectorAll("#cfg .cfg-item:not(.cfg-sk-row)").length >= 12', 'config', 150); } },
  'settings-proxy': { run: async (l) => { await l.ev(`openSettings('proxy', false)`); await l.until('document.querySelectorAll(".q2-prow:not(.sk)").length >= 10', 'proxy', 150); } },
  'quality': { run: async (l) => { await l.ev(`document.querySelector('[data-tab="quality"]').click()`); await l.sleep(600); } },
  'bundles': { run: async (l) => { await l.ev(`document.querySelector('[data-tab="bundles"]').click()`); await l.sleep(800); } },
  'history': { run: async (l) => { await l.ev(`document.querySelector('[data-tab="history"]').click()`); await l.sleep(600); } },
};
const lab = await startLab();
let bad = 0;
try {
  for (const [name, def] of Object.entries(SCREENS)) {
    if (only.length && !only.includes(name)) continue;
    for (const [w, theme, tag] of [[1440, 'light', '1440-light'], [1440, 'dark', '1440-dark'], [2560, 'dark', '2560-dark']]) {
      await lab.size(w); await lab.theme(theme); await lab.load();
      try { await def.run(lab); } catch (err) { console.error(`MISS ${name}: ${err.message}`); bad++; }
      await lab.shot(path.join(OUT, `${name}-${tag}.png`));
    }
  }
  if (lab.errors.length) { console.error('page errors:', lab.errors.slice(0, 5)); bad++; }
} finally { await lab.close(); }
process.exit(bad ? 1 : 0);
