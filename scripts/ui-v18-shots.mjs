#!/usr/bin/env node
// UI v18: dialogs and tabs on the scratch lab (scripts/ui-lab.mjs), 1440 light + dark, 2560 dark.
//   UI_PUBLIC=<copy of src/ui/public> node scripts/ui-v18-shots.mjs <out-dir> [screen ...]
import path from 'node:path';
import { startLab } from './ui-lab.mjs';

const OUT = process.argv[2] ?? 'out/ui-redesign/after-32/x';
const only = process.argv.slice(3);
const open = (l) => l.ev(`document.querySelector('#btn-create').click()`).then(() => l.until('!!document.querySelector("#q2-n")', 'create dialog'));
const setN = (l, n) => l.ev(`(() => { const i = document.querySelector('#q2-n'); i.value = '${n}'; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`).then(() => l.sleep(300));

const RJOB = `(() => { const now = Date.now(); const base = (i) => ({ key: 'k' + i, label: 'Profile ' + (i + 1), status: 'done', detail: 'kiểm tra đạt 26/26', info: { name: i % 3 ? 'shop.an' + i + '@example.com' : '', no: String(1000 + i), proxy: { id: String(1 + i), country: 'VN' }, score: 93.3, why: '' } });
  const items = Array.from({ length: 6 }, (_, i) => i === 4 ? { ...base(i), status: 'error', detail: 'Thiếu 1 proxy trống.', info: { why: 'Thiếu proxy trống', retry: true } } : i === 2 ? { ...base(i), status: 'gate-failed', detail: 'Không đạt kiểm tra (25/26)', info: { ...base(i).info, score: 71, why: 'Không đạt kiểm tra', retry: true } } : base(i));
  const j = { id: 'jr1', kind: 'create', title: 'Tạo 6 profile', lane: 'quick', status: 'done', createdAt: now - 20000, startedAt: now - 19000, endedAt: now - 1000, claims: [], result: { summary: 'Đã tạo 5' }, items };
  S.jobs.set(j.id, j); progressDialog(j.id); return true; })()`;
const SCREENS = {
  'result-rows': { run: async (l) => { await l.ev(RJOB); await l.sleep(500); } },
  'result-params': { run: async (l) => { await l.ev(RJOB); await l.sleep(400); await l.ev(`document.querySelector('#rs-tabs button:nth-child(2)').click()`); await l.sleep(500); } },
  'delete-confirm': { run: async (l) => { await l.ev(`deleteDialog(['p1','p2','p3'])`); await l.sleep(400); } },
  'restore-confirm': { run: async (l) => { await l.ev(`recreateDialog({ profile: { no: '41', name: 'xoa1@example.com' }, email: 'xoa1@example.com', bundle: { file: 's1.json', exportedAt: new Date().toISOString(), cookieCount: 52, cache: { mb: 9, files: 200 }, measured: true, seeds: true, hints: true, gaps: [] } })`); await l.sleep(400); } },
  'create-1': { run: async (l) => { await open(l); await l.sleep(500); } },
  'create-3-auto': { run: async (l) => { await open(l); await setN(l, 3); } },
  'create-3-all': { run: async (l) => { await open(l); await setN(l, 3); await l.click('[data-px-mode="batch"]').catch(() => {}); await l.sleep(300); } },
  'create-3-each': { run: async (l) => { await open(l); await setN(l, 3); await l.click('[data-px-mode="each"]'); await l.sleep(300); } },
  'create-email-new': { run: async (l) => { await open(l); await l.click('#q2-m-list'); await l.sleep(500); await l.click('#q2-s-new').catch(() => {}); await l.sleep(400); } },
  'create-email-paste': { run: async (l) => { await open(l); await l.click('#q2-m-list'); await l.sleep(500); await l.click('#q2-s-paste').catch(() => {}); await l.sleep(400); } },
  'create-email-file': { run: async (l) => { await open(l); await l.click('#q2-m-list'); await l.sleep(500); await l.click('#q2-s-file').catch(() => {}); await l.sleep(400); } },
  'create-email-box': { run: async (l) => { await open(l); await l.click('#q2-m-list'); await l.sleep(500); await l.click('#q2-s-mb').catch(() => {}); await l.sleep(400); } },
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
