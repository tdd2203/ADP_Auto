#!/usr/bin/env node
// The old top-bar "Công cụ" menu is gone (owner 2026-12-03); its entries live in Cài đặt. Checks, in a real headless
// Chrome against the dashboard's own page files and a small fake API (invented data, nothing reaches AdsPower):
// the top bar has no tools button; Cài đặt › Hệ thống opens "Thêm email vào kho"; Cài đặt › Cấu hình profile opens
// the full Chrome table; a phone gets "Làm mới dữ liệu" in Hệ thống and it posts /api/refresh; the "Nhập khóa" chip
// opens Hệ thống. Not part of `npm test` (it starts Chrome). Hard limit 60 s; Chrome and the server are always closed.
//   node scripts/ui-settings-tools.browser.mjs        exit 0 pass, 1 fail, 2 no Chrome (CHROME_BIN overrides the path)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PUB = process.env.UI_PUBLIC ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'public');
const CHROME = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TOKEN = 'tok-' + Math.random().toString(16).slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!CHROME) {
  console.log('SKIP: no Chrome on this machine');
  process.exit(2);
}

const profile = { id: 'p1', no: 7, name: 'an@example.com', remark: '', groupId: '0', groupName: '', ip: '', country: 'VN', lastOpen: null, created: Date.now(), proxy: { soft: 'other', type: 'http', host: '203.0.113.10', port: '8080', auth: true }, tags: [], isTest: false, email: 'an@example.com', linked: true, login: {}, gate: null, score: null };
const snapshot = () => ({ api: { ok: true, up: true, port: 50325 }, profiles: [profile], groups: [], openIds: [], busy: {}, profilesAt: Date.now() });
let mailKey = false; // a fake key typed in Cài đặt turns it on
const keys = [];
const vault = () => ({
  accounts: [{ email: 'an@example.com', status: 'active', profile: { id: 'p1', no: 7, name: 'an@example.com' }, isTest: false }], unlinked: [], proxies: [],
  proxyLimit: 1, limit: 52, used: 1, limitStated: 52, limitSource: 'default', limitMax: 10000, mail: { configured: mailKey, mailboxes: 0 }, warnDays: 5,
});
const kernels = { settings: { versions: [{ version: '155', weight: 1 }, { version: '156', weight: 0 }] }, kernels: [{ version: '155', downloaded: true }, { version: '156', downloaded: true }, { version: '157', downloaded: true }], spread: { 155: 1 }, profiles: [{ no: 7 }], mismatched: [], chances: [{ version: '155', pct: 100 }] };
const seen = [];

const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/views.js': 'views.js', '/sheet.js': 'sheet.js', '/style.css': 'style.css' };
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
let server = null;
let chrome = null;
let ws = null;
let dir = null;
const sse = new Set();
function cleanup() {
  try { ws?.close(); } catch {}
  try { chrome?.kill('SIGKILL'); } catch {}
  for (const c of sse) try { c.end(); } catch {}
  try { server?.close(); } catch {}
  try { if (dir) fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
const limit = setTimeout(() => {
  console.error('FAIL: over 60 s');
  cleanup();
  process.exit(1);
}, 60_000);
const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };

let code = 0;
try {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (STATIC[url.pathname]) {
      let text = fs.readFileSync(path.join(PUB, STATIC[url.pathname]), 'utf8');
      if (url.pathname === '/') text = text.replace('__UI_TOKEN__', TOKEN);
      res.writeHead(200, { 'Content-Type': `${TYPES[STATIC[url.pathname].split('.').pop()]}; charset=utf-8`, 'Content-Security-Policy': CSP });
      return res.end(text);
    }
    if (!url.pathname.startsWith('/api/')) { res.writeHead(404); return res.end(); }
    seen.push(`${req.method} ${url.pathname}`);
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      sse.add(res);
      req.on('close', () => sse.delete(res));
      return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot: snapshot(), jobs: [], sites: [{ site: 'claude.ai', canLogin: true }], config: { mail: false, testPrefix: 'TEST-', headlessDefault: true, planLimit: 52, planLimitStated: 52, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [] } })}\n\n`);
    }
    if (url.pathname === '/api/vault') return json(res, 200, { vault: vault() });
    if (url.pathname === '/api/settings' && req.method === 'POST') {
      let text = '';
      req.on('data', (c) => { text += c; });
      return req.on('end', () => { keys.push(JSON.parse(text).emailApiKey); mailKey = true; json(res, 200, { settings: {}, mail: { domains: 2 } }); });
    }
    if (url.pathname === '/api/kernels') return json(res, 200, { kernels });
    if (url.pathname === '/api/mailboxes') return json(res, 200, { mailboxes: [{ email: 'bo@example.com', inVault: false }] });
    if (url.pathname === '/api/refresh') return json(res, 200, { snapshot: snapshot() });
    if (url.pathname === '/api/proxy-book') return json(res, 200, { on: false, proxies: [], tags: [] });
    return json(res, 404, { error: 'fake: no such api' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = 9300 + Math.floor(Math.random() * 600);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-tools-'));
  chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 75 && !ws; i++) {
    try {
      const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page');
      if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
    } catch {}
    if (!ws) await sleep(200);
  }
  assert.ok(ws, 'Chrome debugging port answered');
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('websocket error')); });
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) { pending.get(d.id)?.(d); pending.delete(d.id); }
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails?.exception?.description ?? 'exception');
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'eval error');
    return r.result?.result?.value;
  };
  const until = async (expr, what) => {
    for (let i = 0; i < 80; i++) { if (await ev(expr).catch(() => false)) return; await sleep(100); }
    throw new Error(`timed out: ${what}`);
  };
  const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
  const visible = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none'; })()`;
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await until('typeof S !== "undefined" && !!S.vault && !!S.snap', 'page loaded');

  const bar = await ev(`[...document.querySelectorAll('.top .bar button')].map((b) => b.id)`);
  assert.deepEqual(bar, ['btn-side', 'btn-refresh', 'btn-create'], 'toolbar: sidebar toggle, refresh, Tạo profile (v23: the gear lives at the foot of the sidebar)');

  // Hệ thống: Thêm email vào kho opens the add dialog; the phone-only refresh is hidden on a wide screen.
  await click('#btn-settings');
  await until(`DLG().dataset.screen === 'settings'`, 'Cài đặt open');
  await click('[data-q2-sect="system"]');
  await until(`!!document.querySelector('#q2-sys-add')`, 'Hệ thống section');
  assert.equal(await ev(visible('#q2-sys-refresh')), false, 'wide screen: refresh stays in the top bar');
  await click('#q2-sys-add');
  await until(`document.querySelector('#dlg-title')?.textContent === 'Thêm email vào kho'`, 'add-email dialog');
  await until(`!!document.querySelector('[data-mb="bo@example.com"]')`, 'mailbox list read');
  await click('#dlg [data-close]');
  await until(`DLG().open && DLG().dataset.screen === 'settings' && SET.section === 'system'`, 'closing it steps back to Hệ thống');

  // Cấu hình profile: the Chrome card's button opens the full table (add / remove versions, spread).
  await click('#btn-settings');
  await until(`DLG().dataset.screen === 'settings'`, 'Cài đặt open again');
  await click('[data-q2-sect="config"]');
  await until(`!!document.querySelector('#q2-ker-more') && !!document.querySelector('#q2-k0')`, 'Cấu hình section with weights');
  await click('#q2-ker-more');
  await until(`document.querySelector('#dlg-title')?.textContent === 'Phiên bản Chrome' && !!document.querySelector('#k-add-btn')`, 'Chrome table');
  await ev(`DLG().requestClose ? DLG().requestClose() : DLG().close()`);
  await until(`DLG().open && DLG().dataset.screen === 'settings' && SET.section === 'config'`, 'Esc / close steps back to Cấu hình profile');
  await ev(`exitSettings()`);

  // "Nhập khóa" chip (no email key) opens Hệ thống, where the key is.
  await ev(`vaultAction('settings')`);
  await until(`SET.section === 'system' && !!document.querySelector('#q2-mailkey')`, 'Nhập khóa -> Hệ thống');
  await ev(`exitSettings()`);

  // Phone: top-bar refresh hidden, Hệ thống has one, it posts /api/refresh.
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(200);
  assert.equal(await ev(visible('#btn-refresh')), false, 'phone: top-bar refresh hidden');
  await click('#btn-settings');
  await until(`DLG().dataset.screen === 'settings'`, 'Cài đặt on phone');
  await click('[data-q2-sect="system"]');
  await until(visible('#q2-sys-refresh'), 'phone refresh shown');
  const before = seen.filter((s) => s === 'POST /api/refresh').length;
  await click('#q2-sys-refresh');
  await until(`!document.querySelector('#btn-refresh').disabled`, 'refresh done');
  assert.equal(seen.filter((s) => s === 'POST /api/refresh').length, before + 1, 'refresh posted once');
  assert.equal(await ev(`DLG().dataset.screen`), 'settings', 'Cài đặt stays open');

  // No email key: the create dialog's button opens Cài đặt › Hệ thống and comes back with the draft once a key is saved.
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await ev(`DLG().close()`);
  const set = (sel, value) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click('#btn-create');
  await set('#q2-name', 'Shop An');
  await click('#q2-m-list');
  await until(`!!document.querySelector('#q2-key-set')`, 'create without a key');
  assert.equal(await ev(`document.querySelector('.q2-nokey').innerText.replace(/\\s+/g, ' ').trim()`), 'Chưa có API key email Mở Cài đặt');
  await click('#q2-key-set');
  await until(`DLG().dataset.screen === 'settings' && !!document.querySelector('#q2-mailkey')`, 'Cài đặt › Hệ thống');
  assert.equal(await ev(`SET.section + '|' + !!document.querySelector('#q2-back') + '|' + !!document.querySelector('[data-q2-sect="system"]')`), 'system|false|true', 'top-level settings, not a step of the create flow');
  // Closed without saving: nothing reopens by itself; the draft waits.
  await click('.side-item[data-tab="accounts"]'); // v23: Cài đặt is a section: another item of the sidebar leaves it (the old × is gone)
  await sleep(300);
  assert.equal(await ev(`DLG().open`), false);
  await click('#btn-create');
  await until(`!!document.querySelector('#q2-key-set')`, 'create again');
  assert.equal(await ev(`Q.name + '|' + Q.mode`), 'Shop An|list', 'the draft waited');
  // Saved with the button: back to the create dialog with the draft.
  await click('#q2-key-set');
  await until(`!!document.querySelector('#q2-mailkey')`, 'Hệ thống again');
  await set('#q2-mailkey', 'FAKE-mail-key-0001');
  await click('#q2-sys-save');
  await until(`DLG().open && DLG().dataset.screen === 'create'`, 'create reopened after the key');
  assert.equal(await ev(`Q.name + '|' + !!document.querySelector('#q2-key-set') + '|' + S.config.mail`), 'Shop An|false|true');
  assert.deepEqual(keys, ['FAKE-mail-key-0001']);
  assert.equal(await ev(`document.documentElement.outerHTML.includes('FAKE-mail-key-0001')`), false, 'the key is not left on the page');
  // A row's create, and saving through the Esc question "Lưu": the same way back, with that row's email.
  await ev(`(() => { DLG().close(); Q = null; KEPT.clear(); S.config.mail = false; })()`);
  mailKey = false;
  await ev(`quickCreateDialog({ emails: ['an@example.com'] })`);
  await until(`!!document.querySelector('#q2-key-set')`, 'row create without a key');
  await click('#q2-key-set');
  await until(`!!document.querySelector('#q2-mailkey')`, 'Hệ thống from a row create');
  await set('#q2-mailkey', 'FAKE-mail-key-0002');
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await until(`!!document.querySelector('#q2-ask-yes')`, 'Esc asks');
  await click('#q2-ask-yes');
  await until(`DLG().open && DLG().dataset.screen === 'create'`, 'create reopened after Lưu');
  await sleep(300);
  assert.equal(await ev(`DLG().open + '|' + DLG().dataset.screen + '|' + Q.emails`), 'true|create|an@example.com');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS: no email key -> Mở Cài đặt -> saved key -> create back with draft (button and Lưu); unsaved close keeps the draft; top bar refresh/gear/Tạo profile; Thêm email + Chrome table from Cài đặt; Nhập khóa -> Hệ thống; phone refresh in Hệ thống');
} catch (err) {
  console.error(`FAIL: ${err.message}`);
  code = 1;
} finally {
  clearTimeout(limit);
  cleanup();
}
process.exit(code);
