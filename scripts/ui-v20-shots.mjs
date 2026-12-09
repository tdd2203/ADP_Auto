#!/usr/bin/env node
// UI v20: pages, tabs, states on the scratch lab (scripts/ui-lab.mjs). One PNG per screen x (1440 light, 1440 dark, 1280 dark, 2560 dark).
//   UI_PUBLIC=<copy of src/ui/public> node scripts/ui-v20-shots.mjs <out-dir> <prefix> [screen ...]
import path from 'node:path';
import { startLab } from './ui-lab.mjs';

const OUT = process.argv[2] ?? 'out/ui-redesign/after-34/x';
const prefix = process.argv[3] ?? 'sau';
const only = process.argv.slice(4);
const open = (l) => l.ev(`document.querySelector('#btn-create').click()`).then(() => l.until('!!document.querySelector("#q2-n")', 'create dialog'));
const setN = (l, n) => l.ev(`(() => { const i = document.querySelector('#q2-n'); i.value = '${n}'; i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`).then(() => l.sleep(300));

const RJOB = `(() => { const now = Date.now(); const base = (i) => ({ key: 'k' + i, label: 'Profile ' + (i + 1), status: 'done', detail: 'kiểm tra đạt 26/26', info: { name: i % 3 ? ['rafael.ortiz.marketing@example.org', 'Tài khoản dự phòng số 7', 'olivia.stanton.ops@example.org', 'yuki.tanaka.research@example.org', 'k.lindqvist92@mail.example.org', 'Khách doanh nghiệp lớn số 9'][i % 6] : '', no: String(1000 + i), proxy: { id: String(1 + i), country: 'VN' }, score: 93.3, why: '' } });
  const items = Array.from({ length: 6 }, (_, i) => i === 4 ? { ...base(i), status: 'error', detail: 'Thiếu 1 proxy trống.', info: { why: 'Thiếu proxy trống', retry: true } } : i === 2 ? { ...base(i), status: 'gate-failed', detail: 'Không đạt kiểm tra (25/26)', info: { ...base(i).info, score: 71, why: 'Không đạt kiểm tra', retry: true } } : base(i));
  const j = { id: 'jr1', kind: 'create', title: 'Tạo 6 profile', lane: 'quick', status: 'done', createdAt: now - 20000, startedAt: now - 19000, endedAt: now - 1000, claims: [], result: { summary: 'Đã tạo 5' }, items };
  S.jobs.set(j.id, j); progressDialog(j.id); return true; })()`;
const tab = (name, wait) => async (l) => { await l.ev(`document.querySelector('.nav-item[data-tab="${name}"]').click()`); await l.until(wait, `tab ${name}`); await l.sleep(500); };
const setQ = (l, v) => l.ev(`(() => { const i = document.querySelector('#q'); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`).then(() => l.sleep(500));
export const SCREENS = {
  profiles: async () => {},
  history: tab('history', '!!document.querySelector("#history tr")'),
  'history-filtered': async (l) => { await tab('history', '!!document.querySelector("#history tr")')(l); await l.click('#history-filters [data-list-filter="failed"]'); await l.sleep(300); },
  'history-empty': async (l) => { await tab('history', '!!document.querySelector("#history tr")')(l); await l.ev(`(() => { const i = document.querySelector('#history-q'); i.value = 'zzz'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); await l.sleep(400); },
  'settings-system': async (l) => { await l.ev(`openSettings('system', false)`); await l.until('!!document.querySelector("#q2-plan")', 'system'); },
  'settings-config': async (l) => { await l.ev(`openSettings('config', false)`); await l.until('document.querySelectorAll("#cfg .cfg-item:not(.cfg-sk-row)").length >= 12', 'config', 150); await l.sleep(600); },
  'settings-proxy': async (l) => { await l.ev(`openSettings('proxy', false)`); await l.until('document.querySelectorAll(".q2-prow:not(.sk)").length >= 10', 'proxy', 150); await l.sleep(400); },
  'result-rows': async (l) => { await l.ev(RJOB); await l.sleep(500); },
  'result-rows-os': async (l) => { await l.ev(RJOB.replace("no: String(1000 + i)", "no: String(900 - i)")); await l.sleep(500); },
  'result-params': async (l) => { await l.ev(RJOB); await l.sleep(400); await l.ev(`document.querySelector('#rs-tabs button:nth-child(2)').click()`); await l.sleep(500); },
  'delete-confirm': async (l) => { await l.ev(`deleteDialog(['p1','p2','p3'])`); await l.sleep(400); },
  'restore-confirm': async (l) => { await l.ev(`recreateDialog({ profile: { no: '41', name: 'xoa1@example.com' }, email: 'xoa1@example.com', bundle: { file: 's1.json', exportedAt: new Date().toISOString(), cookieCount: 52, cache: { mb: 9, files: 200 }, measured: true, seeds: true, hints: true, gaps: [] } })`); await l.sleep(400); },
  'create-3-auto': async (l) => { await open(l); await setN(l, 3); },
  'create-1': async (l) => { await open(l); await l.sleep(500); },
  'create-3-all': async (l) => { await open(l); await setN(l, 3); await l.click('[data-px-mode="batch"]').catch(() => {}); await l.sleep(300); },
  'create-3-each': async (l) => { await open(l); await setN(l, 3); await l.click('[data-px-mode="each"]'); await l.sleep(300); },
  'create-email-new': async (l) => { await open(l); await l.click('#q2-m-list'); await l.sleep(500); await l.click('#q2-s-new').catch(() => {}); await l.sleep(400); },
  'create-email-paste': async (l) => { await open(l); await l.click('#q2-m-list'); await l.sleep(500); await l.click('#q2-s-paste').catch(() => {}); await l.sleep(400); },
  'create-email-file': async (l) => { await open(l); await l.click('#q2-m-list'); await l.sleep(500); await l.click('#q2-s-file').catch(() => {}); await l.sleep(400); },
  'create-email-box': async (l) => { await open(l); await l.click('#q2-m-list'); await l.sleep(500); await l.click('#q2-s-mb').catch(() => {}); await l.sleep(400); },
  bundles: tab('bundles', '!!document.querySelector("#bundles tr")'),
  'tick-bar': async (l) => { for (const i of [2, 3, 4]) await l.click(`#rows tr[data-row]:nth-child(${i}) input[type=checkbox]`); await l.ev(`window.scrollTo(0, 99999)`); await l.sleep(600); },
  'tick-bar-top': async (l) => { for (const i of [2, 3, 4]) await l.click(`#rows tr[data-row]:nth-child(${i}) input[type=checkbox]`); await l.sleep(600); },
  // ---- Profile page states (item 9): the page's own state is set, then drawn again; nothing is sent anywhere ----
  'st-loading': async (l) => { await l.ev(`S.vault = null; S.vaultError = ''; S.snap = { ...S.snap, profiles: [], profilesAt: 0 }; S.lastTableKey = ''; renderAll(); true`); await l.sleep(500); },
  'st-stale': async (l) => { await l.ev(`S.snap = { ...S.snap, fromDisk: true, profilesAt: Date.now() - 7 * 60000 }; S.vaultMark = { stale: true, age: 7 * 60000, error: true, mailError: false }; S.lastTableKey = ''; renderAll(); true`); await l.sleep(300); await l.click('#notices details > summary').catch(() => {}); await l.sleep(400); },
  'st-error': async (l) => { await l.ev(`S.vaultError = 'Máy chủ không trả lời'; S.lastTableKey = ''; renderAll(); true`); await l.sleep(300); await l.click('#notices details > summary').catch(() => {}); await l.sleep(400); },
  'st-ads-down': async (l) => { await l.ev(`S.snap = { ...S.snap, profiles: [], api: { up: false, ok: false, port: 50325 } }; S.vault = { ...S.vault, accounts: [], unlinked: [], removed: [], used: 0 }; S.lastTableKey = ''; renderAll(); true`); await l.sleep(500); },
  'st-empty': async (l) => { await l.ev(`S.snap = { ...S.snap, profiles: [] }; S.vault = { ...S.vault, accounts: [], unlinked: [], removed: [], used: 0 }; S.lastTableKey = ''; renderAll(); true`); await l.sleep(500); },
  'ed-name': async (l) => { await l.click('#rows tr[data-row] [data-cell^="name:"]'); await l.sleep(400); },
  'ed-group': async (l) => { await l.click('#rows tr[data-row] [data-cell^="group:"]'); await l.sleep(500); },
  'ed-note': async (l) => { await l.click('#rows tr[data-row] button.rmk[data-rmk]'); await l.sleep(400); },
  'search-empty': async (l) => { await setQ(l, 'khong-co-gi-nhu-vay'); },
};
// the widest empty stretch inside a table, as a share of the table's width: per column, its width minus the widest content in it
export const GAPS = (sel) => `(() => { const t = document.querySelector(${JSON.stringify(sel)}); if (!t) return null; const tw = t.getBoundingClientRect().width; const out = [];
  const heads = [...t.querySelectorAll('thead th')].filter((h) => h.getBoundingClientRect().width > 0);
  heads.forEach((h, ci) => { const idx = [...h.parentNode.children].indexOf(h); const hr = h.getBoundingClientRect(); let right = 0; let any = false;
    for (const td of t.querySelectorAll('tbody tr')) { const c = td.children[idx]; if (!c || !c.getBoundingClientRect().width) continue; const range = document.createRange(); range.selectNodeContents(c); for (const r of range.getClientRects()) { if (r.width > 0) { right = Math.max(right, r.right); any = true; } } }
    const w = hr.width; const used = any ? Math.max(0, right - hr.left) : 0; out.push([h.textContent.trim() || '·', Math.round(w), Math.round(((w - used) / tw) * 1000) / 10]); });
  return out; })()`;
const MATRIX = [[1440, 'light', '1440-light'], [1440, 'dark', '1440-dark'], [1280, 'dark', '1280-dark'], [2560, 'dark', '2560-dark']];
if (process.argv[1].endsWith('ui-v20-shots.mjs')) {
  const lab = await startLab();
  let bad = 0;
  try {
    for (const [name, run] of Object.entries(SCREENS)) {
      if (only.length && !only.includes(name)) continue;
      for (const [w, theme, tag] of MATRIX) {
        await lab.size(w); await lab.theme(theme); await lab.load();
        try { await run(lab); } catch (err) { console.error(`MISS ${name} ${tag}: ${err.message}`); bad++; }
        if (process.env.CARDGAPS) console.log(name, tag, JSON.stringify(await lab.ev(`[...document.querySelectorAll('#cfg .cfg-col')].map((c) => { const k = [...c.children]; return [k.length, Math.round(k.at(-1).getBoundingClientRect().bottom), k.slice(1).map((x, i) => Math.round(x.getBoundingClientRect().top - k[i].getBoundingClientRect().bottom))]; })`)));
        if (process.env.GAPS) console.log(name, tag, JSON.stringify(await lab.ev(GAPS(process.env.GAPS))));
        await lab.shot(path.join(OUT, name, `${prefix}-${name}-${tag}.png`));
      }
    }
    if (lab.errors.length) { console.error('page errors:', lab.errors.slice(0, 5)); bad++; }
  } finally { await lab.close(); }
  process.exit(bad ? 1 : 0);
}
