#!/usr/bin/env node
// View only (opens Cài đặt › Cấu hình profile of a running dashboard, clicks only "Chi tiết"): opens every "Chi tiết" in turn at
// each size and theme and fails (exit 1) if one covers another card, leaves its card, makes a card above it move, shows
// more than 6 lines, or shows a path / code / "cổng kiểm"; also prints the visible word count and page height.
//   node scripts/ui-config-measure.mjs <out-dir> [tag] [1440x900,2560x1300,800x900]   (VIEW=<view.json> to inject a catalog)
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { readFileSync } from 'node:fs';
const INJECT = process.env.VIEW ? readFileSync(process.env.VIEW, 'utf8') : null;
const OUT = process.argv[2] ?? 'out/ui-config';
mkdirSync(OUT, { recursive: true }); const tag = process.argv[3] ?? 'x';
const sizes = (process.argv[4] ?? '1440x900,2560x1300,3840x2000,800x900').split(',').map((s) => s.split('x').map(Number));
const b = await open();
const lines = [];
let failed = 0;
// Visible words: text nodes that render (not sr-only, not hidden), a select counts its chosen option only.
const MEASURE = `(()=>{
  const tab=document.querySelector('#q2-sb'); const vh=innerHeight; let text='';
  const w=document.createTreeWalker(tab, NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT, {acceptNode(n){
    if(n.nodeType===1){ if(n.tagName==='SELECT'){ text+=' '+(n.selectedOptions[0]?.textContent||''); return NodeFilter.FILTER_REJECT;}
      const cs=getComputedStyle(n); if(n.classList.contains('sr-only')||cs.display==='none'||cs.visibility==='hidden'||n.hidden) return NodeFilter.FILTER_REJECT;
      if(n.tagName==='DETAILS'&&!n.open){ const s=n.querySelector(':scope>summary'); text+=' '+(s?.textContent||''); return NodeFilter.FILTER_REJECT;}
      return NodeFilter.FILTER_SKIP;}
    return NodeFilter.FILTER_ACCEPT;}});
  let x; while((x=w.nextNode())) if(x.nodeType===3) text+=' '+x.nodeValue;
  const words=(text.match(/[\\p{L}\\p{N}][\\p{L}\\p{N}.,:/×+-]*/gu)||[]).length;
  const d=document.querySelector('#dlg').getBoundingClientRect(); return {words, screens:+(tab.scrollHeight/tab.clientHeight).toFixed(2), dialog:+(d.width/innerWidth*100).toFixed(1)};
})()`;
const CHECK = `(async()=>{
  const out=[]; const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
  const keys=[...document.querySelectorAll('#q2-sb [data-cfg=more]')].map(b=>b.dataset.item);
  for (const k of keys) {
    const btn=()=>document.querySelector('#q2-sb [data-cfg=more][data-item="'+k+'"]');
    btn().scrollIntoView({block:'center'}); await wait(60);
    const cards=()=>[...document.querySelectorAll('#cfg .cfg-card')];
    const before=cards().map(c=>c.getBoundingClientRect().top); const bTop=btn().getBoundingClientRect().top;
    btn().click(); await wait(150);
    const body=document.getElementById('det-'+k); if(!body){out.push({k,missing:1}); continue;}
    const subs=[...body.querySelectorAll('details')];
    const lines0=[...body.querySelectorAll('.cfg-opts > li, details > summary')].filter(e=>e.offsetParent&&e.getClientRects().length).length;
    subs.forEach(d=>d.open=true); await wait(80);
    const r=body.getBoundingClientRect(); const own=body.closest('.cfg-card');
    const hit=cards().filter(c=>c!==own).filter(c=>{const q=c.getBoundingClientRect(); return r.left<q.right-1&&r.right>q.left+1&&r.top<q.bottom-1&&r.bottom>q.top+1;}).length;
    const ownR=own.getBoundingClientRect(); const outside = r.bottom>ownR.bottom+1||r.right>ownR.right+1||r.left<ownR.left-1 ? 1:0;
    const after=cards().map(c=>c.getBoundingClientRect().top);
    const above=cards().filter((c,i)=>before[i]<bTop-1 && Math.abs(after[i]-before[i])>1).length;
    const bJump=Math.round(btn().getBoundingClientRect().top-bTop);
    const text=body.innerText; const code=/src\\/|\\.js\\b|\\.md\\b|check\\(|cổng kiểm/i.test(text);
    out.push({k, hit, outside, above, bJump, lines:lines0, code});
    btn().click(); await wait(80);
  }
  return out;
})()`;
for (const theme of ['light', 'dark']) for (const [w, h] of sizes) {
  if (!await b.load(theme, w, h)) { lines.push(`${theme}-${w}: not loaded`); continue; }
  await b.ev("settingsDialog('config')");
  for (let i = 0; i < 60; i++) { await sleep(250); if (await b.ev('!!document.querySelector("#cfg .cfg-card")')) break; }
  await sleep(800);
  if (INJECT) await b.ev(`(()=>{const v=${INJECT}; CFG.view=v; CFG.forecast=v.forecast; CFG.draft={}; renderConfig(); return true})()`);
  await sleep(300);
  const m = await b.ev(MEASURE);
  await b.shot(`${OUT}/config-${tag}-${theme}-${w}.png`, { full: true });
  const c = await b.ev(CHECK);
  const bad = c.filter((x) => x.missing || x.hit || x.outside || x.above || x.bJump || x.code || x.lines > 6);
  if (m.words > 150) bad.push({ words: m.words });
  failed += bad.length;
  lines.push(`${theme}-${w}: ${JSON.stringify(c.map(x=>x.k+':'+x.lines))} words ${m.words}, section ${m.screens} screens, dialog ${m.dialog}% wide, details ${c.length}, bad ${bad.length}${bad.length ? ' ' + JSON.stringify(bad.slice(0, 4)) : ''}`);
  // the machine item's details open, viewport shot
  await b.ev(`(()=>{const d=document.querySelector('#q2-sb [data-cfg=more][data-item=hardware_preset]'); if(!d) return false; d.scrollIntoView({block:'start'}); d.click(); return true})()`);
  await b.shot(`${OUT}/chitiet-${tag}-${theme}-${w}.png`);
  await b.ev(`(()=>{const d=document.querySelector('#q2-sb [data-cfg=more][aria-expanded=true]'); d?.click(); return true})()`);
  console.log(lines.at(-1));
}
lines.push(`console errors: ${b.errors.length ? b.errors.join(' | ') : 0}`);
writeFileSync(`${OUT}/measures-${tag}.txt`, lines.join('\n') + '\n');
console.log(lines.at(-1));
b.close(); process.exit(failed ? 1 : 0);
