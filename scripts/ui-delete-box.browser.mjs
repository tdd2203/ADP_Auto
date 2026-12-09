#!/usr/bin/env node
// The Delete box in a real headless Chrome against a stand-in server (never port 8790, never AdsPower): the dashboard's
// own page files, a fake API with invented profiles. Two servers' worth of behaviour in one run:
//   new  (config.directDelete = true)  one list, one tick, one line, one danger button; posts {profileIds, save:boolean}
//   old  (flag absent)                 today's box: typed names, posts to the old route with the typed names
// Not part of `npm test` (it starts Chrome). Hard limit 60 s.
//   node scripts/ui-delete-box.browser.mjs [--shots <dir>]      exit 0 pass, 1 fail, 2 no Chrome (CHROME_BIN overrides)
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
const SHOTS = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!CHROME) {
  console.log('SKIP: no Chrome on this machine');
  process.exit(2);
}

const mk = (i) => ({ id: `p${i}`, no: i, name: `khach${i}@example.com`, remark: '', groupId: '0', groupName: '', ip: '', country: 'VN', lastOpen: null, created: Date.now(), proxy: { soft: 'other', type: 'http', host: '203.0.113.1', port: '8080', auth: false }, tags: [], isTest: false, email: `khach${i}@example.com`, linked: true, login: {}, gate: null, score: null });
let profiles = Array.from({ length: 12 }, (_, i) => mk(i + 1));
let directDelete = true;
const posted = [];
const clients = new Set();
const send = (type, data) => { for (const c of clients) c.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); };
const snapshot = () => ({ api: { ok: true, up: true, port: 50325 }, profiles, groups: [], openIds: [], busy: {}, profilesAt: Date.now() });
const vault = () => ({ accounts: [], unlinked: [], proxies: [], proxyLimit: 1, limit: 52, used: profiles.length, limitStated: 52, limitSource: 'default', limitMax: 10000, mail: { configured: true, mailboxes: 0 }, warnDays: 5 });
const config = () => ({ ...(directDelete ? { directDelete: true } : {}), mail: true, testPrefix: 'TEST-', headlessDefault: true, planLimit: 52, planLimitStated: 52, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [] });
const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/views.js': 'views.js', '/sheet.js': 'sheet.js', '/style.css': 'style.css' };
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
async function body(req) { let s = ''; for await (const c of req) s += c; return s ? JSON.parse(s) : {}; }

let server = null; let chrome = null; let ws = null; let dir = null;
function cleanup() {
  try { ws?.close(); } catch {}
  try { chrome?.kill('SIGKILL'); } catch {}
  for (const c of clients) try { c.end(); } catch {}
  try { server?.close(); } catch {}
  try { if (dir) fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
const limit = setTimeout(() => { console.error('FAIL: over 60 s'); cleanup(); process.exit(1); }, 60_000);

let code = 0;
try {
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (STATIC[url.pathname]) {
        let text = fs.readFileSync(path.join(PUB, STATIC[url.pathname]), 'utf8');
        if (url.pathname === '/') text = text.replace('__UI_TOKEN__', TOKEN);
        res.writeHead(200, { 'Content-Type': `${TYPES[STATIC[url.pathname].split('.').pop()]}; charset=utf-8`, 'Content-Security-Policy': CSP });
        return res.end(text);
      }
      if (!url.pathname.startsWith('/api/')) { res.writeHead(404); return res.end(); }
      if ((req.headers['x-ui-token'] ?? url.searchParams.get('token')) !== TOKEN) return json(res, 401, { error: 'token' });
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot: snapshot(), jobs: [], sites: [], config: config() })}\n\n`);
      }
      if (url.pathname === '/api/vault') return json(res, 200, { vault: vault() });
      if (url.pathname === '/api/delete-box-state') return json(res, 200, { posted });
      if (url.pathname === '/api/actions/delete-profiles' || url.pathname === '/api/actions/delete') {
        const b = await body(req);
        posted.push({ route: url.pathname.split('/').pop(), ...b });
        const items = b.profileIds.map((id) => ({ key: id, label: id, status: 'pending', detail: '' }));
        const job = { id: 'j' + posted.length, kind: 'delete', title: `Xóa ${b.profileIds.length} profile`, lane: 'long', status: 'running', createdAt: Date.now(), items, logCount: 0 };
        json(res, 202, { job });
        // What a new server reports a moment later: one deleted, one refused, one of unknown outcome.
        setTimeout(() => {
          if (url.pathname.endsWith('delete-profiles')) {
            const [a, bb, c] = b.profileIds;
            items[0].status = 'done'; items[0].detail = 'Đã xóa';
            if (bb) { items[1].status = 'error'; items[1].detail = 'Đang mở. Đóng trước.'; }
            if (c) { items[2].status = 'unknown'; items[2].detail = 'Chưa rõ: Làm mới'; }
            profiles = profiles.filter((p) => p.id !== a);
            send('snapshot', snapshot());
          }
          send('job', { ...job, status: 'done', items });
        }, 400);
        return;
      }
      return json(res, 404, { error: 'fake: no such api' });
    } catch (err) {
      return json(res, err.status ?? 500, { error: err.message });
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = 9300 + Math.floor(Math.random() * 600);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-del-'));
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
  const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'eval error');
    return r.result?.result?.value;
  };
  const click = async (selector) => {
    const [x, y] = await ev(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    await sleep(150);
  };
  const until = async (expr, what) => {
    for (let i = 0; i < 80; i++) { if (await ev(expr).catch(() => false)) return; await sleep(100); }
    throw new Error(`timed out: ${what}`);
  };
  const load = async () => {
    await cdp('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
    await sleep(300);
    await until('typeof S !== "undefined" && !!S.snap && !!S.config && !!S.vault', 'page loaded');
  };
  await cdp('Runtime.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // ---- new server ----
  await load();
  assert.equal(await ev('S.config.directDelete'), true);
  await ev(`deleteDialog(['p1', 'p2', 'p3'])`);
  await until(`document.querySelector('#dlg').open`, 'box open');
  const words = (t) => t.trim().split(/\s+/).length;
  assert.equal(await ev(`document.querySelector('#dlg-title').textContent`), 'Xóa 3 profile');
  assert.equal(await ev(`[...document.querySelectorAll('#dlg li')].map((l) => l.textContent.trim()).join('|')`), '#1 khach1@example.com|#2 khach2@example.com|#3 khach3@example.com');
  assert.equal(await ev(`document.querySelectorAll('#dlg input[type="text"], #dlg input.input, #dlg textarea, #dlg select, #dlg input[type="radio"], #dlg [data-confirm], #dlg .note').length`), 0, 'no typing, no explanation box');
  assert.equal(await ev(`document.querySelectorAll('#dlg input[type="checkbox"]').length + '|' + document.querySelector('#f-del-save').checked`), '1|true', 'one tick, on by default (owner 2026-12-07)');
  const texts = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('#dlg h2, #dlg label, #dlg .del-line, #dlg button')].map((e) => e.textContent.trim()).filter(Boolean))`));
  assert.ok(texts.includes('Lưu rồi mới xóa.') && texts.every((t) => words(t) <= 6), `short texts: ${texts.join(' / ')}`);
  assert.match(await ev(`document.querySelector('#dlg [data-ok]').className`), /btn-danger/);
  assert.equal(await ev(`document.querySelector('#dlg [data-ok]').textContent + '|' + document.querySelector('#dlg [data-ok]').disabled`), 'Xóa 3 profile|false', 'one click is enough');
  await click('#f-del-save');
  assert.equal(await ev(`document.querySelector('#f-del-line').textContent`), 'Đăng nhập sẽ mất.');
  await click('#f-del-save');
  assert.equal(await ev(`document.querySelector('#f-del-line').textContent`), 'Lưu rồi mới xóa.');
  await click('#f-del-save'); // unticked for the request below
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'delete-3.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  // Unticked, one click: the server hears save:false and the three ids, nothing typed.
  await ev(`S.selected.add('p:p1'); S.selected.add('p:p2'); S.selected.add('p:p3'); S.selected.add('p:p4')`);
  await click('#dlg [data-ok]');
  await until(`!document.querySelector('#dlg').open`, 'box closed after the click');
  assert.deepEqual(posted.map(({ route, profileIds, save, ...rest }) => ({ route, profileIds, save, rest })), [{ route: 'delete-profiles', profileIds: ['p1', 'p2', 'p3'], save: false, rest: {} }]);
  await until(`S.moveErr.has('p:p2') && S.moveErr.has('p:p3')`, 'per-row answers');
  assert.equal(await ev(`[...S.selected].sort().join()`), 'p:p2,p:p3,p:p4', 'the deleted row is unticked, refused and unknown stay ticked, others untouched');
  assert.equal(await ev(`S.moveErr.get('p:p2') + '|' + S.moveErr.get('p:p3')`), 'Đang mở. Đóng trước.|Chưa rõ: Làm mới');
  assert.equal(await ev(`!!byId('p1')`), false, 'the deleted row left the list at once');
  assert.equal(await ev(`document.querySelector('#dlg').open`), false);
  // Not remembered: a new box starts ticked even after an unticked one.
  await ev(`deleteDialog(['p4'])`);
  assert.equal(await ev(`document.querySelector('#f-del-line').textContent`), 'Lưu rồi mới xóa.');
  await click('#dlg [data-ok]');
  await until(`!document.querySelector('#dlg').open`, 'second box closed');
  assert.deepEqual([posted[1].profileIds, posted[1].save], [['p4'], true]);
  await ev(`deleteDialog(['p4'])`);
  assert.equal(await ev(`document.querySelector('#f-del-save').checked`), true, 'the tick is not remembered: on again');
  await ev(`document.querySelector('#dlg').close()`);

  // More than 8 profiles: the list scrolls inside itself, the box stays within 85 % of the window.
  await ev(`deleteDialog(S.snap.profiles.map((p) => p.id))`);
  const m = await ev(`(() => { const l = document.querySelector('#dlg .del-list'); const d = document.querySelector('#dlg').getBoundingClientRect(); return { rows: l.children.length, row: l.children[0].getBoundingClientRect().height, scroll: l.scrollHeight > l.clientHeight, h: d.height / innerHeight, foot: document.querySelector('#dlg [data-ok]').getBoundingClientRect().bottom <= innerHeight }; })()`);
  console.log(JSON.stringify(m));
  assert.ok(m.rows > 8 && m.scroll && m.h <= 0.85 && m.foot, JSON.stringify(m));
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'delete-many.png'), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  await ev(`document.querySelector('#dlg').close()`);

  // ---- old server (no flag): today's box, typed names, old route ----
  directDelete = false;
  posted.length = 0;
  await load();
  assert.equal(await ev('S.config.directDelete'), undefined);
  await ev(`deleteDialog(['p2'])`);
  await until(`document.querySelector('#dlg').open`, 'old box open');
  assert.equal(await ev(`document.querySelectorAll('#dlg [data-confirm]').length`), 1, 'the old server still asks for the name');
  assert.equal(await ev(`document.querySelector('#dlg [data-ok]').disabled`), true);
  await ev(`(() => { const i = document.querySelector('#dlg [data-confirm]'); i.value = 'khach2@example.com'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click('#dlg [data-ok]');
  await until(`!document.querySelector('#dlg').open`, 'old box closed');
  assert.deepEqual(posted.map((p) => [p.route, p.mode, p.confirm.p2]), [['delete', 'retire', 'khach2@example.com']]);
  assert.deepEqual(errors, [], 'no script error on the page');
  console.log('PASS: Delete box, new and old server');
} catch (err) {
  console.error('FAIL:', err.message);
  code = 1;
} finally {
  clearTimeout(limit);
  cleanup();
  process.exit(code);
}
