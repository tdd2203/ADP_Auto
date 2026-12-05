#!/usr/bin/env node
// View only, on the running dashboard (http://127.0.0.1:8790): opens Tạo profile ("Tạo nhanh", five pasted entries of
// every kind, "Email mới", 100 emails), Cài đặt (Proxy · Cấu hình profile ·
// Hệ thống), the row menu and Đổi proxy, types into boxes, never clicks Tạo / Lưu / Thêm / Đổi. Screens at 1440x900 and
// 800x900, light and dark; dialog widths and heights at 1440, 2560 and 3840. "sample-on" shots inject a proxy-book
// sample into the page (PXB, nothing sent) to show the switch-on look. Exit 1 on a page error or a missed target.
//   node scripts/ui-redesign-shots.mjs <out-dir>       (hard limit 300 s)
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countWords } from './ui-words.mjs'; // the one definition of a screen's word count
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = process.argv[2] ?? 'out/ui-redesign/after-8';
mkdirSync(OUT, { recursive: true });
const PORT = 9300 + Math.floor(Math.random() * 600);
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'cdp-'))}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const hard = setTimeout(() => { console.error('FAIL: over 300 s'); chrome.kill('SIGKILL'); process.exit(1); }, 300_000);
let ws; let id = 0; const pending = new Map(); let errors = [];
for (let i = 0; i < 60 && !ws; i++) { try { const p = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page'); if (p) ws = new WebSocket(p.webSocketDebuggerUrl); } catch {} if (!ws) await sleep(200); }
await new Promise((r) => (ws.onopen = r));
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { pending.get(d.id)?.(d); pending.delete(d.id); }
  if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails?.exception?.description?.split('\n')[0]);
  if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error' && !/proxy-book/.test(d.params.entry.url ?? '')) errors.push(`${d.params.entry.text} ${d.params.entry.url ?? ''}`); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'eval error'); return r.result?.result?.value; };
await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
async function load(theme, w, h) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
  await send('Page.navigate', { url: 'http://127.0.0.1:8790/' });
  for (let i = 0; i < 160; i++) { await sleep(250); if (await ev('typeof S !== "undefined" && !!S.vault && !!S.snap?.profilesAt && !!document.querySelector("#rows tr[data-row]")').catch(() => false)) { await sleep(800); return true; } }
  return false;
}
const shot = async (name) => { await sleep(350); const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(OUT, `${name}.png`), Buffer.from(r.result.data, 'base64')); };
const FIT = `(() => { const d = document.querySelector('#dlg'); const r = d.getBoundingClientRect(); const b = d.querySelector('.q2-body');
  const page = parseFloat(getComputedStyle(document.querySelector('.nav-item')).fontSize); const inside = parseFloat(getComputedStyle(d.querySelector('.q2-body')).fontSize);
  return { w: +(r.width / innerWidth * 100).toFixed(1), h: +(r.height / innerHeight * 100).toFixed(1), scroll: (b ? b.scrollHeight - b.clientHeight : 0) + (d.classList.contains('q2-create') ? d.scrollHeight - d.clientHeight : 0), sameFont: page === inside }; })()`;
const SAMPLE = `(() => { loadProxyBook = () => Promise.resolve(); PXB.on = true; PXB.at = Date.now();
  PXB.proxies = Array.from({ length: 16 }, (_, i) => ({ proxyId: String(i + 1), name: i < 6 ? 'VN-' + String(i + 1).padStart(2, '0') : '', type: i % 3 ? 'http' : 'socks5', country: i > 13 ? 'US' : 'VN', tags: i % 2 ? ['VN'] : ['VN', 'mobile'], usedBy: i < 4 ? 1 : 0, test: false }));
  PXB.tags = ['VN', 'mobile']; return true; })()`;
// The create dialog's states. Two invented vault accounts are added to the page's copy only (nothing is sent), so the
// five pasted entries show every kind whatever the real vault holds.
const SEED = `(() => { const p = S.snap.profiles[0]; S.vault.accounts.push({ email: 'kho@example.com', profile: null }, { email: 'co@example.com', profile: { id: p?.id } }); return true; })()`;
const paste = (text) => `(() => { document.querySelector('#q2-m-list').click(); document.querySelector('#q2-s-paste').click(); const t = document.querySelector('#q2-emails'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;
const STATES = {
  default: '',
  entries: paste('moi@example.com\nkho@example.com\nco@example.com\nmoi@example.com\nnguyen van a'),
  newmail: `(() => { document.querySelector('#q2-m-list').click(); return true; })()`,
  hundred: paste(Array.from({ length: 100 }, (_, i) => `so${i + 1}@example.com`).join('\n')),
};
const lines = [];
let bad = 0;
const check = (ok, text) => { lines.push(`${ok ? '' : 'MISS '}${text}`); if (!ok) bad++; };
/** Shots and limits of every state of Tạo profile at the size now loaded (wide: the height limit and no body scroll). */
async function createStates(tag, wide) {
  for (const [name, setup] of Object.entries(STATES)) {
    await ev('quickCreateDialog()'); await sleep(700);
    if (name === 'entries') await ev(SEED);
    if (setup) { await ev(setup); await sleep(300); }
    const c = await ev(FIT);
    if (wide) check(c.h <= 85.05 && c.scroll === 0, `${tag} create ${name}: ${c.w}% wide, ${c.h}% high (<= 85), inner scroll ${c.scroll}px`);
    if (name === 'default') { const n = await ev(countWords('#dlg')); check(n.words <= 60, `${tag} create default: ${n.words} words visible (<= 60), ${n.placeholders} in placeholders`); }
    if (name === 'entries') { const k = await ev(`[...document.querySelectorAll('#q2-pk li .st')].map((s) => s.textContent).join()`); check(k === 'Mới,Mới,Đã có,Bỏ,Bỏ', `${tag} five entries: ${k}`); }
    if (name === 'hundred') check(await ev(`(() => { const l = document.querySelector('#q2-pk'); return l.scrollHeight > l.clientHeight && document.querySelector('#q2-pk-h').getBoundingClientRect().height > 0; })()`), `${tag} 100 emails: the list scrolls on its own, "Đã chọn" stays`);
    await shot(`create-${name}-${tag}`);
    await ev(`document.querySelector('#dlg').close()`);
  }
}
try {
  for (const theme of ['light', 'dark']) for (const [w, h] of [[1440, 900], [800, 900]]) {
    errors = [];
    const tag = `${theme}-${w}`;
    if (!await load(theme, w, h)) { check(false, `${tag}: not loaded`); continue; }
    await shot(`page-${tag}`);
    if (w === 800) await createStates(tag, false);
    await ev('quickCreateDialog()'); await sleep(900);
    await ev(paste('xin chào'));
    check(await ev(`document.querySelector('#q2-go').disabled`), `${tag} text without email disables Tạo`);
    await ev(`document.querySelector('#q2-to-set').click()`); await sleep(1500);
    await shot(`settings-proxy-off-${tag}`);
    await ev(`document.querySelector('[data-q2-sect=config]').click()`);
    for (let i = 0; i < 60; i++) { await sleep(250); if (await ev('!!document.querySelector("#cfg .cfg-card")')) break; }
    await sleep(600);
    const cw = (await ev(countWords('#q2-sb'))).words;
    check(cw <= 150, `${tag} config section: ${cw} words`);
    await shot(`settings-config-${tag}`);
    await ev(`document.querySelector('[data-cfg=more]')?.click()`); await sleep(300);
    await shot(`settings-config-detail-${tag}`);
    await ev(`document.querySelector('[data-cfg=more][aria-expanded=true]')?.click()`);
    // unsaved change -> leaving asks (the switch is only flipped in the draft, never saved)
    await ev(`(() => { const s = document.querySelector('#cfg [role=switch]:not([aria-disabled=true])'); s?.click(); return !!s; })()`); await sleep(400);
    await ev(`document.querySelector('[data-q2-sect=proxy]').click()`); await sleep(300);
    check(await ev(`!!document.querySelector('#q2-ask-yes')`), `${tag} unsaved config asks Lưu / Bỏ`);
    await shot(`settings-unsaved-ask-${tag}`);
    await ev(`document.querySelector('#q2-ask-no').click()`); await sleep(500);
    check(await ev(`SET.section === 'proxy' && dirtyItems().length === 0`), `${tag} Bỏ drops the draft and moves on`);
    check(await ev(`!document.querySelector('[data-q2-sect=system]')`), `${tag} from Tạo profile: no Hệ thống section`);
    await ev(`document.querySelector('#q2-back').click()`); await sleep(400);
    check(await ev(`document.querySelector('#q2-emails').value === 'xin chào'`), `${tag} back to Tạo profile keeps the typing`);
    await ev(`document.querySelector('#dlg').close()`);
    await ev(`settingsDialog('system')`); await sleep(500);
    await shot(`settings-system-${tag}`);
    await ev(`document.querySelector('#dlg').close()`);
    // sample with the switch on (page only)
    await ev(SAMPLE);
    await ev(`settingsDialog('proxy')`); await sleep(700);
    const rows = await ev(`(() => { const b = document.querySelector('#q2-sb').getBoundingClientRect(); return [...document.querySelectorAll('.q2-prow')].filter((r) => r.getBoundingClientRect().bottom <= b.bottom + 1).length; })()`);
    if (w === 1440) check(rows >= 12, `${tag} sample-on proxy rows visible without scroll: ${rows}`);
    await ev(`(() => { const t = document.querySelector('#q2-paste'); t.value = 'host:port'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await shot(`sample-on-settings-proxy-${tag}`);
    await ev(`(() => { const t = document.querySelector('#q2-paste'); t.value = ''; return true; })()`);
    await ev(`document.querySelector('#dlg').close()`);
    await ev(`quickCreateDialog()`); await sleep(500);
    await shot(`sample-on-create-${tag}`);
    await ev(`document.querySelector('#dlg').close()`);
    await ev(`(() => { const b = document.querySelector('#rows [data-menu]'); b.click(); return true; })()`); await sleep(300);
    await shot(`row-menu-${tag}`);
    await ev(`(() => { closeMenu(); const r = allRows().find((x) => x.p && !isOpen(x.p.id)); changeProxyDialog(r); return true; })()`); await sleep(400);
    await ev(`(() => { const i = document.querySelector('input[name="px-new"]'); if (i) { i.checked = true; i.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()`); await sleep(200);
    await shot(`sample-on-change-proxy-${tag}`);
    await ev(`document.querySelector('#dlg').close()`);
    check(!errors.length, `${tag} console errors: ${errors.length ? errors.join(' | ') : 0}`);
  }
  // Very wide screens: the dialogs step up with the page (same zoom), fonts equal the page's.
  for (const theme of ['light', 'dark']) for (const [w, h, sMin] of [[1440, 900, 0], [2560, 1300, 65], [3840, 2000, 60]]) {
    errors = [];
    if (!await load(theme, w, h)) { check(false, `${theme} ${w}: not loaded`); continue; }
    await createStates(`${theme}-${w}`, true);
    await ev(`settingsDialog('config')`); await sleep(2500);
    const s = await ev(FIT);
    check(s.w >= sMin && s.sameFont, `${theme} ${w} settings: ${s.w}% wide (>= ${sMin}), font as page ${s.sameFont}`);
    await shot(`settings-config-${theme}-${w}`);
    check(!errors.length, `${theme} ${w} console errors: ${errors.length ? errors.join(' | ') : 0}`);
    await ev(`document.querySelector('#dlg').close()`);
  }
} finally {
  writeFileSync(join(OUT, 'measures.txt'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
  clearTimeout(hard);
  ws.close(); chrome.kill('SIGTERM');
}
process.exit(bad ? 1 : 0);
