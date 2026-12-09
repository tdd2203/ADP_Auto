#!/usr/bin/env node
// The email pickers when the mail API is down (owner 2026-12-05, grader D0/D3): a failed renewal or a failed read never
// shows "no mailboxes" or an empty domain list. The picker keeps the rows it has and says "Email không trả lời" with
// "Đọc lại" (which asks the server for a fresh read). Fake data only; nothing reaches AdsPower or the email system.
//   node scripts/ui-mail-down.browser.mjs [--shots <dir>]    (default out/ui-redesign/after-29)    exit 0 pass, 1 fail, 2 no Chrome
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUB = process.env.UI_PUBLIC ?? path.join(ROOT, 'src', 'ui', 'public');
const SHOTS = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : path.join(ROOT, 'out', 'ui-redesign', 'after-29');
fs.mkdirSync(SHOTS, { recursive: true });
const CHROME = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TOKEN = 'tok-' + Math.random().toString(16).slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!CHROME) {
  console.log('SKIP: no Chrome on this machine');
  process.exit(2);
}

const profiles = [{ id: 'p1', no: '7', name: 'an@example.com', remark: '', groupId: '0', groupName: '', ip: '', country: 'VN', lastOpen: null, created: 1, proxy: { soft: 'other', type: 'http', host: '192.0.2.1', port: '80', auth: false }, tags: [], isTest: false, email: 'an@example.com', linked: true, login: {}, gate: null, score: null }];
const vault = () => ({ accounts: [{ email: 'an@example.com', isTest: false, addedAt: 1, status: 'active', profile: { id: 'p1', no: '7', name: 'an@example.com', groupName: '', open: false }, nameMismatch: false, proxy: null, bundle: null, fidelity: null, gate: null, score: null, login: {}, mailbox: null }], unlinked: [], proxies: [], removed: [], limit: 10, used: 1, limitStated: 10, limitSource: 'default', limitMax: 10000, mail: { configured: true, mailboxes: 3 }, warnDays: 5, recycleDays: 30, proxyLimit: 1, graceDays: 7 });
const BOXES = ['a1@example.com', 'a2@example.com', 'a3@example.com'].map((email) => ({ email, expiresAt: null, suspended: false, lastMessageAt: null, tag: 't1', category: '', note: '', inVault: false }));
const ROOTS = { roots: [{ name: 'example.com', warn: false, subs: ['ab.example.com'] }] };
// what the fake mail API does now: ok | stale (a copy with the failed renewal flagged) | empty-stale (an empty copy, renewal failed) | down (502)
let mode = 'stale';
const asked = [];
const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
const hubClients = new Set();
const snapshot = () => ({ api: { up: true, ok: true, port: 50325 }, profiles, groups: [], openIds: [], busy: {}, profilesAt: Date.now() });
const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/views.js': 'views.js', '/sheet.js': 'sheet.js', '/style.css': 'style.css' };
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (STATIC[url.pathname]) {
      let text = fs.readFileSync(path.join(PUB, STATIC[url.pathname]), 'utf8');
      if (url.pathname === '/') text = text.replace('__UI_TOKEN__', TOKEN);
      res.writeHead(200, { 'Content-Type': `${TYPES[STATIC[url.pathname].split('.').pop()]}; charset=utf-8`, 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' });
      return res.end(text);
    }
    if (!url.pathname.startsWith('/api/')) { res.writeHead(404); return res.end(); }
    if ((req.headers['x-ui-token'] ?? url.searchParams.get('token')) !== TOKEN) return json(res, 401, { error: 'token' });
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      hubClients.add(res);
      req.on('close', () => hubClients.delete(res));
      return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot: snapshot(), jobs: [], sites: [], config: { mail: true, proxyEdit: true, testPrefix: 'TEST-', headlessDefault: true, planLimit: 10, planLimitStated: 10, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [] } })}\n\n`);
    }
    if (url.pathname === '/api/vault') return json(res, 200, { vault: vault(), stale: false, age: 0, error: false });
    if (url.pathname === '/api/proxy-book') return json(res, 200, { on: false });
    if (url.pathname === '/api/mailboxes' || url.pathname === '/api/mail/domains') {
      const fresh = url.searchParams.has('fresh');
      asked.push(`${url.pathname}${fresh ? '?fresh' : ''}`);
      const boxes = url.pathname === '/api/mailboxes';
      if (mode === 'down' && !fresh) return json(res, 502, { error: 'Chưa đọc được hộp thư' });
      if (mode === 'ok' || fresh) return json(res, 200, boxes ? { mailboxes: BOXES, stale: false, age: 0, error: false } : { ...ROOTS, stale: false, age: 0, error: false });
      if (mode === 'empty-stale') return json(res, 200, boxes ? { mailboxes: [], stale: true, age: 600000, error: true } : { roots: [], stale: true, age: 600000, error: true });
      return json(res, 200, boxes ? { mailboxes: BOXES, stale: true, age: 600000, error: true } : { ...ROOTS, stale: true, age: 600000, error: true });
    }
    if (url.pathname === '/api/proxy-countries') return json(res, 200, { proxies: [], stale: false });
    if (url.pathname === '/api/kernels' || url.pathname === '/api/new-profile' || url.pathname === '/api/settings') return json(res, 200, {});
    return json(res, 404, { error: 'fake: no such api' });
  } catch (err) {
    return json(res, 500, { error: err.message });
  }
});
let chrome = null;
let ws = null;
let dir = null;
function cleanup() {
  try { ws?.close(); } catch {}
  try { chrome?.kill('SIGKILL'); } catch {}
  for (const c of hubClients) try { c.end(); } catch {}
  try { server.close(); } catch {}
  try { if (dir) fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
const limit = setTimeout(() => { console.error('FAIL: over 90 s'); cleanup(); process.exit(1); }, 90_000);
let code = 0;
try {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = 9300 + Math.floor(Math.random() * 600);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-maildown-'));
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
  const until = async (expr, what) => { for (let i = 0; i < 80; i++) { if (await ev(expr).catch(() => false)) return; await sleep(100); } throw new Error(`timed out: ${what}`); };
  const shot = async (name) => {
    for (const theme of ['light', 'dark']) {
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
      await sleep(150);
      fs.writeFileSync(path.join(SHOTS, `${name}-${theme}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
    }
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await until('typeof S !== "undefined" && !!S.vault && !!S.snap', 'page loaded');
  const closeDialog = () => ev(`(() => { const d = document.querySelector('dialog[open]'); if (d) d.close(); return true; })()`);
  const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);

  // 1. the create dialog, "Từ hộp thư": a stale copy keeps its rows and says it; "Đọc lại" asks for a fresh read
  mode = 'stale';
  await ev(`document.querySelector('#btn-create').click(); true`);
  await until(`!!document.querySelector('#q2-m-list')`, 'create dialog');
  await ev(`document.querySelector('#q2-m-list').click(); true`);
  await until(`!!document.querySelector('#q2-s-mb')`, 'list mode');
  await ev(`document.querySelector('#q2-s-mb').click(); true`);
  await until(`document.querySelectorAll('#q2-mb-list input').length === 3`, 'mailboxes listed');
  assert.match(await text('#q2-mb-warn'), /Email không trả lời/, 'the old rows are shown with the notice');
  assert.equal(await ev(`document.querySelectorAll('#q2-mb-list input').length`), 3, 'the rows stay');
  await shot('hop-thu-email-khong-tra-loi');
  mode = 'ok';
  await ev(`document.querySelector('#q2-mb-again').click(); true`);
  await until(`document.querySelector('#q2-mb-warn').innerText.trim() === ''`, 'notice gone after a fresh read');
  assert.ok(asked.includes('/api/mailboxes?fresh'), '"Đọc lại" asks for a fresh read');
  await closeDialog();

  // 2. an empty copy with a failed renewal is NOT "no mailboxes"
  mode = 'empty-stale';
  await ev(`document.querySelector('#btn-create').click(); true`);
  await until(`!!document.querySelector('#q2-m-list')`, 'create dialog again');
  await ev(`document.querySelector('#q2-m-list').click(); true`);
  await until(`!!document.querySelector('#q2-s-mb')`, 'list mode');
  await ev(`document.querySelector('#q2-s-mb').click(); true`);
  await until(`/Email không trả lời/.test(document.querySelector('#q2-mb-list .cr-state')?.innerText ?? '')`, 'failure state shown (the loading state is also a .cr-state: wait for the words, not the box)');
  const emptyText = await text('#q2-mb-list');
  assert.match(emptyText, /Email không trả lời/);
  assert.match(emptyText, /Đọc lại/);
  assert.ok(!/Chưa có hộp thư nào/.test(emptyText), 'never "no mailboxes" when the read failed');
  await shot('hop-thu-trong-khong-tra-loi');
  await closeDialog();

  // 3. the read itself fails (502): the same words
  mode = 'down';
  await ev(`document.querySelector('#btn-create').click(); true`);
  await until(`!!document.querySelector('#q2-m-list')`, 'create dialog a third time');
  await ev(`document.querySelector('#q2-m-list').click(); true`);
  await until(`!!document.querySelector('#q2-s-mb')`, 'list mode');
  await ev(`document.querySelector('#q2-s-mb').click(); true`);
  await until(`/Đọc lại/.test(document.querySelector('#q2-mb-list')?.innerText ?? '')`, 'failure shown');
  assert.match(await text('#q2-mb-list'), /Email không trả lời/);
  await closeDialog();

  // 4. the domain picker ("Tạo email mới"): the roots stay, the notice and "Đọc lại" stand beside it
  mode = 'stale';
  await ev(`document.querySelector('#btn-create').click(); true`);
  await until(`!!document.querySelector('#q2-m-list')`, 'create dialog, new emails');
  await ev(`document.querySelector('#q2-m-list').click(); true`);
  await until(`!!document.querySelector('#q2-s-new')`, 'list mode');
  await ev(`document.querySelector('#q2-s-new').click(); true`);
  await until(`/Email không trả lời/.test(document.querySelector('#q2-dom-msg')?.innerText ?? '')`, 'domain notice');
  assert.match(await text('#q2-dom-msg'), /Đọc lại/);
  assert.equal(await ev(`typeof MAILD !== 'undefined' ? MAILD.roots.length : -1`), 1, 'the domain list is kept');
  await shot('ten-mien-khong-tra-loi');
  mode = 'ok';
  await ev(`document.querySelector('#q2-dom-again').click(); true`);
  await until(`document.querySelector('#q2-dom-msg').innerText.trim() === ''`, 'domain notice gone');
  assert.ok(asked.includes('/api/mail/domains?fresh'));
  await closeDialog();

  // 5. the account box ("Thêm email vào kho")
  mode = 'stale';
  await ev(`addEmailsDialog(); true`);
  await until(`document.querySelectorAll('#f-mb-list input[data-mb]').length === 3`, 'account mailboxes');
  assert.match(await text('#f-mb-warn'), /Email không trả lời/);
  await shot('them-email-khong-tra-loi');
  mode = 'ok';
  await ev(`document.querySelector('#f-mb-again').click(); true`);
  await until(`document.querySelector('#f-mb-warn').innerText.trim() === ''`, 'notice gone');
  await closeDialog();
  mode = 'empty-stale';
  await ev(`addEmailsDialog(); true`);
  await until(`/Email không trả lời/.test(document.querySelector('#f-mb-list')?.innerText ?? '')`, 'empty copy, failed renewal');
  assert.ok(!/Không có hộp thư nào khớp/.test(await text('#f-mb-list')), 'not "nothing matches" either');
  await closeDialog();
  assert.deepEqual(errors, [], 'no script error');
  console.log(`PASS (screenshots in ${path.relative(ROOT, SHOTS)})`);
} catch (err) {
  console.error('FAIL:', err.stack ?? err.message);
  code = 1;
} finally {
  clearTimeout(limit);
  cleanup();
  process.exit(code);
}
