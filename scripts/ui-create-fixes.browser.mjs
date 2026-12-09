#!/usr/bin/env node
// Two faults of the create dialog (owner 2026-12-04, «Còn xấu · Lỗi»), in a real headless Chrome against a small fake
// API (invented data; nothing reaches AdsPower):
//   * the server's token changes mid-way (a restart): the next request goes through with the new one, the event stream
//     reconnects, and no technical word is ever on screen; when the page cannot be read, one sentence and a button;
//   * "Tải file" shows one drop zone and opens no system window; click / Enter / Space on the zone do; a file dragged
//     anywhere on the dialog switches to it and is taken; a wrong kind of file says so inside the zone.
// Not part of `npm test`. Hard limit 85 s.   node scripts/ui-create-fixes.browser.mjs [--shots <dir>]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const PUB = process.env.UI_PUBLIC ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'public');
const SHOTS = arg('--shots');
const CHROME = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));
if (!CHROME) { console.log('SKIP: no Chrome on this machine'); process.exit(2); }
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let token = 'aaaa1111';
let pageBroken = false;
const asked = [];
const snapshot = () => ({ api: { ok: true, up: true, port: 50325 }, profiles: [], groups: [{ id: '1', name: 'Claude' }], openIds: [], busy: {}, profilesAt: Date.now() });
const vault = () => ({ accounts: [], unlinked: [], proxies: [], proxyLimit: 1, limit: 52, used: 0, limitStated: 52, limitSource: 'default', limitMax: 10000, mail: { configured: true, mailboxes: 2 }, warnDays: 5 });
const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/views.js': 'views.js', '/sheet.js': 'sheet.js', '/style.css': 'style.css' };
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
let server = null; let chrome = null; let ws = null; let dir = null;
const sse = new Set();
function cleanup() {
  try { ws?.close(); } catch {}
  try { chrome?.kill('SIGKILL'); } catch {}
  for (const c of sse) try { c.end(); } catch {}
  try { server?.close(); } catch {}
  try { if (dir) fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
const limit = setTimeout(() => { console.error('FAIL: over 85 s'); cleanup(); process.exit(1); }, 85_000);
const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };

let code = 0;
try {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (STATIC[url.pathname]) {
      let text = fs.readFileSync(path.join(PUB, STATIC[url.pathname]), 'utf8');
      if (url.pathname === '/') {
        if (pageBroken) { res.writeHead(500); return res.end(); }
        text = text.replace('__UI_TOKEN__', token);
      }
      res.writeHead(200, { 'Content-Type': `${TYPES[STATIC[url.pathname].split('.').pop()]}; charset=utf-8`, 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' });
      return res.end(text);
    }
    const given = req.headers['x-ui-token'] ?? url.searchParams.get('token');
    asked.push([url.pathname, given === token]);
    if (given !== token) return json(res, 401, { error: 'Mất kết nối: tải lại trang' });
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      sse.add(res); req.on('close', () => sse.delete(res));
      return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot: snapshot(), jobs: [], sites: [], config: { mail: true, testPrefix: 'TEST-', headlessDefault: true, planLimit: 52, planLimitStated: 52, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [] } })}\n\n`);
    }
    if (url.pathname === '/api/vault') return json(res, 200, { vault: vault() });
    if (url.pathname === '/api/mailboxes') return json(res, 200, { mailboxes: [{ email: 'a@example.com', inVault: false }, { email: 'b@example.com', inVault: false }] });
    if (url.pathname === '/api/proxy-countries') return json(res, 200, { proxies: [] });
    return json(res, 404, { error: 'fake: no such api' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = 9300 + Math.floor(Math.random() * 600);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-fix-'));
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
  let id = 0; const pending = new Map(); const errors = []; let choosers = 0;
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) { pending.get(d.id)?.(d); pending.delete(d.id); }
    if (d.method === 'Page.fileChooserOpened') choosers++;
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails?.exception?.description ?? 'exception');
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'eval error');
    return r.result?.result?.value;
  };
  const until = async (expr, what) => {
    for (let i = 0; i < 120; i++) { if (await ev(expr).catch(() => false)) return; await sleep(50); }
    throw new Error(`timed out: ${what}`);
  };
  const centre = (selector) => ev(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const click = async (selector) => {
    const at = await centre(selector);
    for (const t of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type: t, ...at, button: 'left', clickCount: 1 });
    await sleep(120);
  };
  const press = async (key, keyCode, text) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: keyCode, text });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: keyCode });
    await sleep(150);
  };
  const shot = async (name) => {
    if (!SHOTS) return;
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(r.result.data, 'base64'));
  };
  const SAID = 'document.body.innerText';
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.setInterceptFileChooserDialog', { enabled: true }); // counted, never shown
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await until('typeof S !== "undefined" && !!S.vault && !!S.snap', 'page loaded');

  // 1. The server restarts: a new token, the old stream cut.
  await click('#btn-create');
  await until('!!document.querySelector("#q2-m-list")', 'create dialog');
  await click('#q2-m-list');
  token = 'bbbb2222';
  for (const c of sse) c.end();
  sse.clear();
  await click('#q2-s-mb');
  await until('document.querySelectorAll("#q2-mb-list input").length === 2', 'mailboxes read with the new token');
  assert.ok(asked.some(([p, ok]) => p === '/api/mailboxes' && !ok), 'the first try was refused');
  assert.ok(asked.some(([p, ok]) => p === '/api/mailboxes' && ok), 'and asked again');
  assert.doesNotMatch(await ev(SAID), /token|server|tải lại trang/i);
  for (let i = 0; i < 160 && !(sse.size && await ev('S.connected')); i++) await sleep(50);
  assert.ok(sse.size >= 1 && await ev('S.connected'), 'the event stream is open again');
  assert.doesNotMatch(await ev(SAID), /token|server|Mất kết nối/i);

  // 2. "Tải file": the zone, no system window; the zone opens it by click, Enter, Space.
  await click('#q2-s-file');
  await until('!!document.querySelector("#q2-drop")', 'drop zone');
  assert.equal(choosers, 0, '"Tải file" opens no window');
  assert.equal(await ev('document.querySelectorAll(".q2-drop").length'), 1);
  assert.equal(await ev('document.querySelector("#q2-drop span").textContent'), 'Kéo file vào hoặc bấm chọn');
  await shot('vung-tha-1440-dark');
  await click('#q2-drop');
  assert.equal(choosers, 1, 'a click on the zone opens it');
  await ev('document.querySelector("#q2-drop").focus()');
  await press('Enter', 13, '\r');
  assert.equal(choosers, 2, 'Enter');
  await press(' ', 32, ' ');
  assert.equal(choosers, 3, 'Space');

  // 3. A file dragged onto the dialog from "Tạo nhanh".
  await click('#q2-m-quick');
  const drag = async (name, content) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    const at = await centre('#dlg .q2-head');
    const data = { items: [], files: [file], dragOperationsMask: 1 };
    await send('Input.dispatchDragEvent', { type: 'dragEnter', ...at, data });
    await send('Input.dispatchDragEvent', { type: 'dragOver', ...at, data });
    await sleep(150);
    const seen = await ev('[Q.mode, Boolean(document.querySelector("#q2-drop"))]');
    await send('Input.dispatchDragEvent', { type: 'drop', ...at, data });
    await sleep(300);
    return seen;
  };
  assert.deepEqual(await drag('anh.png', 'x'), ['list', true], 'dragging a file switches to the file mode');
  assert.equal(await ev('document.querySelector("#q2-drop-msg").textContent'), 'Chỉ nhận xlsx, csv, txt');
  await shot('file-sai-loai-1440-dark');
  await drag('trong.csv', 'name\n\n');
  assert.equal(await ev('document.querySelector("#q2-drop-msg").textContent'), 'File không có email');
  await drag('ds.csv', 'name\nx@example.com\ny@example.com\n');
  // the file's emails are lines of "Đã chọn"; the zone stays for the next file
  await until('[...document.querySelectorAll("#q2-pk .e")].map((e) => e.textContent).join() === "x@example.com,y@example.com" && !!document.querySelector("#q2-drop")', 'the file taken');
  assert.match(await ev('location.href'), /^http:\/\/127\.0\.0\.1:\d+\/(#create)?$/, 'the browser did not open the file'); // the open screen is in the address (#create) since 2026-12-06

  // 4. The page itself cannot be read any more: one sentence, one button.
  token = 'cccc3333'; pageBroken = true;
  await ev('api("/api/vault").catch(() => 0)');
  await until('!!document.querySelector("dialog[open] .lost button")', 'lost bar');
  assert.equal(await ev('document.querySelector(".lost span").textContent'), 'Mất kết nối: tải lại trang');
  assert.doesNotMatch(await ev(SAID), /token|server/i);
  await shot('mat-ket-noi-1440-dark');

  assert.deepEqual(errors, []);
  console.log('PASS: new token picked up and the stream reopened; drop zone only, window from click / Enter / Space; drag switches and is taken; wrong and empty files said in the zone; lost sentence with a button');
} catch (err) {
  console.error(`FAIL: ${err.message}`);
  code = 1;
} finally {
  clearTimeout(limit);
  cleanup();
}
process.exit(code);
