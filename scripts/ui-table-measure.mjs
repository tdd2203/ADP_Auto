#!/usr/bin/env node
// View only (opens the four tabs of a running dashboard; nothing else is clicked): the width rules of
// scripts/ui-width-lib.mjs on every tab and the top bar (equal small side margins, no widest width), then the profile
// table with the real rows and with sample score, login and saved data injected into the page (7 columns): same table
// width whatever columns show, Tài khoản at most 40 %. Exit 1 on any break.
//   node scripts/ui-table-measure.mjs [out-dir] [1440x900,2000x1100,2560x1300,3840x2000] [light|dark]
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLIPPED, FRAME, TABS, frameFaults, frameLine } from './ui-width-lib.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function open() {
  const PORT = 9300 + Math.floor(Math.random() * 600);
  const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'cdp-'))}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
  let ws; let id = 0; const pending = new Map(); const errors = [];
  for (let i = 0; i < 60 && !ws; i++) { try { const p = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page'); if (p) ws = new WebSocket(p.webSocketDebuggerUrl); } catch {} if (!ws) await sleep(200); }
  await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { pending.get(d.id)?.(d); pending.delete(d.id); }
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails?.exception?.description?.split('\n')[0]);
    if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errors.push(d.params.entry.text + ' ' + (d.params.entry.url ?? '')); };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (e) => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'eval error'); return r.result?.result?.value; };
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
  let W = 1440, H = 900;
  async function load(theme, w, h, url = 'http://127.0.0.1:8790/') {
    W = w; H = h;
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await send('Page.navigate', { url });
    for (let i = 0; i < 200; i++) { await sleep(250); if (await ev('typeof S !== "undefined" && !!S.vault && !!S.snap?.profilesAt && !!document.querySelector("#rows tr")').catch(() => false)) { await sleep(700); return true; } }
    return false;
  }
  async function shot(file, { full = false } = {}) {
    await sleep(300);
    let params = { format: 'png' };
    if (full) {
      const h = await ev('Math.ceil(document.documentElement.scrollHeight)');
      await send('Emulation.setDeviceMetricsOverride', { width: W, height: Math.min(h, 16000), deviceScaleFactor: 1, mobile: false });
      await sleep(400);
    }
    const r = await send('Page.captureScreenshot', params);
    writeFileSync(file, Buffer.from(r.result.data, 'base64'));
    if (full) { await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false }); await sleep(300); }
  }
  const close = () => { ws.close(); chrome.kill('SIGTERM'); };
  return { load, ev, shot, close, errors, send };
}
const OUT = process.argv[2] ?? 'out/ui-table';
mkdirSync(OUT, { recursive: true });
const THEME = process.argv[4] === 'dark' ? 'dark' : 'light';
const sizes = (process.argv[3] ?? '1440x900,2000x1100,2560x1300,3840x2000').split(',').map((s) => s.split('x').map(Number));
const MEASURE = `(()=>{const t=document.querySelector('.grid.accounts').getBoundingClientRect(); const bar=document.querySelector('#tab-accounts .list-tools').getBoundingClientRect();
  const z=parseFloat(getComputedStyle(document.documentElement).zoom)||1;
  const cols=[...document.querySelectorAll('.grid.accounts col')].map(c=>[c.className.replace('c-',''), Math.round(c.getBoundingClientRect().width)]).filter(([,w])=>w>0);
  const shown=[...document.querySelector('.grid.accounts').tHead.rows[0].cells].filter(c=>c.offsetWidth>1&&c.innerText.trim()).map(c=>c.innerText.trim());
  const acc=cols.find(([k])=>k==='who')?.[1]??0;
  const row=document.querySelector('#rows tr[data-row]'); const btn=row?.querySelector('.col-actions .btn'); const more=row?.querySelector('.col-actions .more-btn, .col-actions [data-menu]');
  return {cssW: Math.round(t.width/ (t.width>0?1:1)), left:Math.round(t.left), right:Math.round(t.right), barLeft:Math.round(bar.left), barRight:Math.round(bar.right), W:innerWidth, zoom:z,
    share:+(acc/t.width).toFixed(2), columns:shown.length, shown:shown.join('|'), cols:cols.map(c=>c.join(':')).join(' '), moreToEdge: more? Math.round(t.right-more.getBoundingClientRect().right):null};})()`;
const INJECT = `(()=>{const now=Date.now(); for(const p of S.snap.profiles){p.lastOpen=Math.floor(now/1000)-600; p.score={score:93.5,required:{got:42,max:42},advanced:{got:5,max:8},groups:[],at:now,source:'new',verdict:'pass'}; p.login={'claude.ai':{status:'ok',at:now-3600e3}};}
  const b={cookieCount:12,exportedAt:new Date(now-7200e3).toISOString(),measured:true,seeds:true,cache:{mb:3},file:'sample.json'};
  for(const x of [...S.vault.accounts,...S.vault.unlinked]) x.bundle=b; S.lastTableKey=''; renderRows(); return true;})()`;
const b = await open();
const lines = [];
let bad = 0;
for (const [w, h] of sizes) {
  if (!await b.load(THEME, w, h)) { lines.push(`${w}: not loaded`); bad++; continue; }
  const real = await b.ev(MEASURE);
  await b.shot(`${OUT}/table-real-${w}${THEME === 'dark' ? '-dark' : ''}.png`);
  // The live list may refresh (every 8 s) and drop the sample: inject and measure again until all 7 columns show.
  let full;
  for (let i = 0; i < 6; i++) {
    await b.ev(INJECT); await sleep(150);
    full = await b.ev(MEASURE);
    if (full.columns === (w > 1400 ? 10 : w > 1100 ? 8 : 7)) break; // Đăng nhập, Đã lưu above 1400; Ghi chú above 1100
  }
  await b.shot(`${OUT}/table-all-sample-${w}${THEME === 'dark' ? '-dark' : ''}.png`);
  for (const [tag, m] of [['real', real], ['sample', full]]) {
    const edge = Math.abs(m.left - m.barLeft) <= 1 && Math.abs(m.right - m.barRight) <= 1;
    const ok = edge && m.share <= 0.305; // owner 2026-12-04: no column over 30 %
    if (!ok) bad++;
    lines.push(`${w} ${tag}: ${m.columns} cột (${m.shown}) table ${m.left}-${m.right} (${m.right - m.left} px) toolbar ${m.barLeft}-${m.barRight} · Tài khoản ${Math.round(m.share * 100)} % · ⋯ cách mép ${m.moreToEdge} px · ${m.cols}${ok ? '' : '  <-- SAI'}`);
  }
  if (real.right - real.left !== full.right - full.left) { bad++; lines.push(`${w}: bề ngang đổi theo số cột: ${real.right - real.left} -> ${full.right - full.left}  <-- SAI`); }
  console.log(lines.slice(-3).join('\n'));
  for (const tab of TABS) {
    await b.ev(`document.querySelector('.nav-item[data-tab="${tab}"]').click()`);
    await sleep(tab === 'accounts' ? 300 : 2500);
    const f = await b.ev(FRAME);
    const faults = [...frameFaults(f), ...(await b.ev(CLIPPED)).map((x) => `chữ bị cắt: ${x}`)];
    bad += faults.length;
    lines.push(frameLine(f), ...faults.map((x) => `  ${x}  <-- SAI`));
    console.log([frameLine(f), ...faults].join('\n  '));
    await b.shot(`${OUT}/${tab}-${w}${THEME === 'dark' ? '-dark' : ''}.png`);
  }
}
lines.push(`console errors: ${b.errors.length ? b.errors.join(' | ') : 0}`);
writeFileSync(`${OUT}/measures${THEME === 'dark' ? '-dark' : ''}.txt`, lines.join('\n') + '\n');
console.log(lines.at(-1));
b.close(); process.exit(bad ? 1 : 0);
