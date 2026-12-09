#!/usr/bin/env node
// Tên and Nhóm edited in place, in a real headless Chrome against a small fake API (invented data: example.com,
// 203.0.113.x; nothing reaches AdsPower). At 1024, 1440 and 2560, light and dark:
//   * opening the editor (named, unnamed, group, last row, bulk bar), typing in it and closing it with Esc moves no
//     column edge and no row by even 1 px, and the frame stays inside the window;
//   * Enter, or a click outside, saves through the route and the row shows it, still 0 px; a refusal stays in the editor; a linked
//     (email) row opens the details instead; the group list: no group first, current one marked, new name offered;
//   * "Đổi nhóm…" moves the ticked profiles one by one; no page error.
// Not part of `npm test` (it starts Chrome). Hard limit 85 s.
//   node scripts/ui-cell-edit.browser.mjs [--shots <dir>]      exit 0 pass, 1 fail, 2 no Chrome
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

const now = Date.now();
const GROUPS = [{ id: '1', name: 'Claude Admin' }, { id: '2', name: 'Claude Team User' }, { id: '3', name: 'GPT' }, ...Array.from({ length: 9 }, (_, i) => ({ id: String(10 + i), name: `Nhóm ${i + 1}` }))];
const NAMES = ['', 'Admin Claude', 'GPT : Hotmail', '', 'khanh@example.com', 'Tài khoản có tên rất dài để cắt bằng dấu ba chấm ở cuối ô Tên của bảng', 'an@example.com', 'binh@example.com', 'chi@example.com', 'dung@example.com', 'giang@example.com', 'hoa@example.com', 'lan@example.com', 'minh@example.com', 'nam@example.com', 'quang@example.com'];
const profiles = NAMES.map((name, i) => ({ id: `p${i}`, no: String(200 - i), name, remark: '', groupId: i === 3 ? '0' : '1', groupName: i === 3 ? '' : 'Claude Admin', ip: `198.51.100.${100 + i}`, country: 'VN', lastOpen: Math.floor(now / 1000) - i * 5000, created: now,
  proxy: { soft: 'other', type: 'http', host: `203.0.113.${10 + i}`, port: '8080', auth: true }, tags: [], isTest: false, email: i === 4 ? name : '', linked: i === 4, login: {}, gate: null, score: null }));
const snapshot = () => ({ api: { ok: true, up: true, port: 50325 }, profiles, groups: GROUPS, openIds: ['p1'], busy: {}, profilesAt: Date.now() });
const vault = () => ({ accounts: [{ email: profiles[4].name, status: 'active', profile: { id: 'p4', no: '196', name: profiles[4].name }, isTest: false }], unlinked: [], proxies: [], proxyLimit: 1, limit: 52, used: profiles.length, limitStated: 52, limitSource: 'default', limitMax: 10000, mail: { configured: true, mailboxes: 0 }, warnDays: 5 });

const sent = [];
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
const body = async (req) => { let s = ''; for await (const c of req) s += c; return JSON.parse(s || '{}'); };

let code = 0;
const faults = [];
let checks = 0;
const worst = {};
try {
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (STATIC[url.pathname]) {
      let text = fs.readFileSync(path.join(PUB, STATIC[url.pathname]), 'utf8');
      if (url.pathname === '/') text = text.replace('__UI_TOKEN__', 'tok');
      res.writeHead(200, { 'Content-Type': `${TYPES[STATIC[url.pathname].split('.').pop()]}; charset=utf-8`, 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' });
      return res.end(text);
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      sse.add(res); req.on('close', () => sse.delete(res));
      return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot: snapshot(), jobs: [], sites: [], config: { mail: true, testPrefix: 'TEST-', headlessDefault: true, planLimit: 52, planLimitStated: 52, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [] } })}\n\n`);
    }
    if (url.pathname === '/api/vault') return json(res, 200, { vault: vault() });
    if (url.pathname === '/api/profiles/name') {
      const b = await body(req); sent.push(['name', b]);
      if (b.name === 'lỗi') { await sleep(400); return json(res, 502, { error: 'Chưa lưu được tên' }); } // slow: the page is looked at while the write is out
      if (b.name === 'TEST-x') return json(res, 400, { error: 'Tên này cho phép xóa thẳng' });
      if (b.name === 'mờ') return json(res, 504, { error: 'Chưa rõ: Làm mới' });
      profiles.find((p) => p.id === b.profileId).name = b.name.trim();
      return json(res, 200, { changed: true, name: b.name.trim() });
    }
    if (url.pathname === '/api/profiles/remark') {
      const b = await body(req); sent.push(['remark', b]);
      profiles.find((p) => p.id === b.profileId).remark = b.remark;
      return json(res, 200, { changed: true, remark: b.remark });
    }
    if (url.pathname === '/api/profiles/group') {
      const b = await body(req); sent.push(['group', b]);
      if (b.profileId === 'p8' && b.groupId === '2') return json(res, 502, { error: 'AdsPower không đổi nhóm' });
      const g = b.groupName ? GROUPS.find((x) => x.name === b.groupName) ?? { id: '99', name: b.groupName } : GROUPS.find((x) => x.id === b.groupId) ?? { id: '0', name: '' };
      if (!GROUPS.includes(g) && g.id !== '0') GROUPS.push(g);
      Object.assign(profiles.find((p) => p.id === b.profileId), { groupId: g.id, groupName: g.name });
      return json(res, 200, { changed: true, groupId: g.id, groupName: g.name });
    }
    return json(res, 404, { error: 'fake: no such api' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = 9300 + Math.floor(Math.random() * 600);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-cell-'));
  chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 75 && !ws; i++) {
    try {
      const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page');
      if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
    } catch {}
    if (!ws) await sleep(200);
  }
  assert.ok(ws, 'Chrome debugging port answered');
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('websocket error')); });
  let id = 0; const pending = new Map(); const errors = [];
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
    for (let i = 0; i < 80; i++) { if (await ev(expr).catch(() => false)) return; await sleep(50); }
    throw new Error(`timed out: ${what}`);
  };
  const frames = () => ev('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
  const press = async (key, keyCode) => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: keyCode, ...(key === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) });
    await frames();
  };
  const type = async (text) => { await send('Input.insertText', { text }); await frames(); };
  const click = async (selector) => {
    const at = await ev(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    assert.ok(at, `no ${selector}`);
    for (const t of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type: t, x: at.x, y: at.y, button: 'left', clickCount: 1 });
    await frames();
  };
  const shot = async (name) => {
    if (!SHOTS) return;
    await frames();
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(r.result.data, 'base64'));
  };
  /** Left and width of every head cell, then document-relative top and height of every row, and the table's width. */
  const EDGES = `(() => { const t = document.querySelector('.grid.accounts'); const o = t.getBoundingClientRect();
    return [o.width, ...[...t.tHead.rows[0].cells].flatMap((c) => { const r = c.getBoundingClientRect(); return [r.left - o.left, r.width]; }),
      ...[...t.querySelectorAll('tbody tr[data-row]')].flatMap((c) => { const r = c.getBoundingClientRect(); return [r.top - o.top, r.height, ...[...c.cells].map((x) => x.getBoundingClientRect().width)]; })]; })()`;
  const same = async (before, tag) => {
    const after = await ev(EDGES);
    const d = before.length === after.length ? Math.max(0, ...before.map((v, i) => Math.abs(v - after[i]))) : Infinity;
    checks++;
    worst[tag.split(' ')[0]] = Math.max(worst[tag.split(' ')[0]] ?? 0, d);
    if (d !== 0) faults.push(`${tag}: lệch ${d} px ${before.length}/${after.length} ${before.map((v, i) => (v !== after[i] ? `#${i} ${v}->${after[i]}` : '')).filter(Boolean).slice(0, 12).join(' ')}`);
  };
  const FRAMED = `(() => { const b = document.querySelector('.cell-ed'); if (!b) return 'không có khung'; const r = b.getBoundingClientRect(); const w = document.documentElement.clientWidth;
    const probe = b.querySelector('.input').getBoundingClientRect();
    if (r.left < 0 || r.right > innerWidth + 0.5) return 'khung ra ngoài ngang ' + [r.left, r.right, innerWidth];
    const hit = document.elementFromPoint(probe.left + probe.width / 2, probe.top + probe.height / 2); if (!b.contains(hit)) return 'ô nhập bị che';
    const item = b.querySelector('.gp-item'); if (item) { const i = item.getBoundingClientRect(); const at = document.elementFromPoint(i.left + i.width / 2, i.top + i.height / 2); if (!b.contains(at)) return 'danh sách bị che'; }
    return ''; })()`;

  await send('Runtime.enable');
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  for (const [w, h] of [[1024, 800], [1440, 900], [2560, 1300]]) {
    for (const theme of ['light', 'dark']) {
      await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
      await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?v=${w}${theme}` });
      await until('typeof S !== "undefined" && !!S.vault && !!S.snap && !!document.querySelector("#rows td.col-account")', 'page loaded');
      await sleep(150); await frames();
      const tag = `${w} ${theme}`;
      await shot(`bang-${w}-${theme}`);
      for (const [what, selector, text] of [['tên', '[data-cell="name:p1"]', ' thêm chữ dài'.repeat(6)], ['tên trống', '[data-cell="name:p0"]', 'Đặt tên'], ['tên dài', '[data-cell="name:p5"]', 'x'], ['tên dòng cuối', '[data-cell="name:p15"]', 'x'], ['nhóm', '[data-cell="group:p1"]', 'Gp'], ['nhóm trống', '[data-cell="group:p3"]', 'Nhóm hoàn toàn mới tên rất là dài đây'], ['nhóm dòng cuối', '[data-cell="group:p15"]', '']]) {
        await ev(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
        await frames();
        const before = await ev(EDGES);
        await click(selector);
        await same(before, `${tag} mở ${what}`);
        const bad = await ev(FRAMED);
        if (bad) faults.push(`${tag} ${what}: ${bad}`);
        if (what === 'tên' || what === 'nhóm trống' || what === 'tên trống') await shot(`sua-${what.replaceAll(' ', '-')}-${w}-${theme}`);
        if (text) await type(text);
        await same(before, `${tag} gõ ${what}`);
        if (what === 'nhóm trống') await shot(`sua-nhom-moi-${w}-${theme}`);
        if (what === 'nhóm dòng cuối') await shot(`sua-nhom-dong-cuoi-${w}-${theme}`);
        await press('Escape', 27);
        await same(before, `${tag} bỏ ${what}`);
        if (await ev('!!document.querySelector(".cell-ed")')) faults.push(`${tag} ${what}: Esc không đóng`);
      }
    }
  }
  assert.equal(sent.length, 0, 'Esc must send nothing');

  // Behaviour, once at 1440.
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?act=1` });
  await until('typeof S !== "undefined" && !!S.vault && !!document.querySelector("#rows td.col-account")', 'page loaded');
  await sleep(150); await frames();
  let before = await ev(EDGES);
  await click('[data-cell="name:p1"]');
  await type('Tài khoản Đỗ Ý');
  await press('Enter', 13);
  await until('document.querySelector(\'[data-cell="name:p1"]\')?.textContent === "Tài khoản Đỗ Ý" && !document.querySelector(".cell-ed")', 'name saved');
  await same(before, 'lưu tên');
  assert.deepEqual(sent.at(-1), ['name', { profileId: 'p1', name: 'Tài khoản Đỗ Ý', base: 'Admin Claude' }]);
  await click('[data-cell="name:p0"]'); await type('Có tên rồi'); await press('Enter', 13);
  await until('document.querySelector(\'[data-cell="name:p0"]\')?.textContent === "Có tên rồi"', 'unnamed row named');
  await same(before, 'đặt tên ô trống');
  await click('[data-cell="name:p0"]'); await press('Backspace', 8); await press('Enter', 13);
  await until('document.querySelector(\'[data-cell="name:p0"]\')?.classList.contains("name-blank")', 'name cleared');
  await same(before, 'xóa tên');
  // Optimistic (owner 2026-12-05): Enter closes the editor and the cell shows the new text at once; a refused or failed write puts
  // the old text back and says so in ONE toast. No hint line, no "Đang lưu", nothing disabled.
  await click('[data-cell="name:p2"]'); await type('lỗi');
  assert.equal(await ev('document.querySelector(".cell-ed .rmk-hint, .cell-ed .rmk-foot:not(:empty)") === null || getComputedStyle(document.querySelector(".cell-ed .rmk-foot")).display === "none"'), true, 'no hint line under the field');
  await press('Enter', 13);
  assert.equal(await ev('!document.querySelector(".cell-ed") && document.querySelector(\'[data-cell="name:p2"]\')?.textContent'), 'lỗi', 'closed at once, the new text is on the row');
  await until('document.querySelector(\'[data-cell="name:p2"]\')?.textContent === "GPT : Hotmail" && [...document.querySelectorAll(".toast")].some((t) => t.textContent === "Chưa lưu tên")', 'a failed write puts the old text back and says so once');
  assert.equal(await ev('[...document.querySelectorAll(".toast")].filter((t) => t.textContent === "Chưa lưu tên").length'), 1);
  await same(before, 'lỗi lưu tên');
  await shot('loi-ten-1440-dark');
  await click('[data-cell="name:p2"]'); await type('TEST-x'); await press('Enter', 13);
  await until('document.querySelector(\'[data-cell="name:p2"]\')?.textContent === "GPT : Hotmail" && !document.querySelector(".cell-ed")', 'a refused input is put back');
  // two edits to one cell in a row: both reach the server in order, the last one stays
  const before2 = sent.length;
  await click('[data-cell="name:p7"]'); await type('một'); await press('Enter', 13);
  await click('[data-cell="name:p7"]'); await type('hai'); await press('Enter', 13);
  for (let i = 0; i < 60 && sent.length < before2 + 2; i++) await sleep(100);
  assert.deepEqual(sent.slice(before2).map((x) => x[1].name), ['một', 'hai'], 'in order');
  assert.equal(await ev('document.querySelector(\'[data-cell="name:p7"]\').textContent'), 'hai');
  assert.equal(await ev('!!document.querySelector(\'#rows [data-cell="name:p4"]\')'), false, 'a linked row has no name editor');
  // A click anywhere outside saves, as Enter does (owner 2026-12-08); an untouched editor sends nothing.
  await click('[data-cell="name:p8"]'); await type('Tên ngoài'); await click('#page-title');
  await until('!document.querySelector(".cell-ed") && document.querySelector(\'[data-cell="name:p8"]\')?.textContent === "Tên ngoài"', 'name saved by a click outside');
  assert.deepEqual(sent.at(-1), ['name', { profileId: 'p8', name: 'Tên ngoài', base: 'chi@example.com' }]);
  await click('[data-rmk="p9"]'); await type('ghi chú mới'); await click('#page-title');
  await until('!document.querySelector(".rmk-ed") && document.querySelector(\'[data-rmk="p9"]\')?.textContent === "ghi chú mới"', 'remark saved by a click outside');
  assert.deepEqual(sent.at(-1), ['remark', { profileId: 'p9', remark: 'ghi chú mới', base: '' }]);
  const quiet = sent.length;
  await click('[data-cell="name:p8"]'); await click('#page-title');
  await until('!document.querySelector(".cell-ed")', 'untouched editor closed');
  assert.equal(sent.length, quiet, 'an untouched editor sends nothing');

  const count = sent.length;
  await click('[data-cell="group:p1"]');
  assert.equal(await ev('document.querySelector(".gp-item").textContent'), 'Không nhóm');
  assert.equal(await ev('document.querySelector(".gp-item[aria-current]").textContent'), 'Claude Admin');
  await press('Enter', 13);
  assert.equal(sent.length, count, 'Enter with nothing typed saves nothing');
  await click('[data-cell="group:p1"]'); await type('gpt'); await press('Enter', 13);
  await until('document.querySelector(\'[data-cell="group:p1"]\')?.textContent === "GPT"', 'existing group by name');
  assert.deepEqual(sent.at(-1), ['group', { profileId: 'p1', groupId: '3', base: '1' }]);
  await click('[data-cell="group:p1"]'); await click('.gp-item.none');
  await until('document.querySelector(\'[data-cell="group:p1"]\')?.classList.contains("rmk-none")', 'no group');
  assert.deepEqual(sent.at(-1), ['group', { profileId: 'p1', groupId: '0', base: '3' }]);
  await click('[data-cell="group:p1"]'); await type('Hàng mới');
  assert.match(await ev('document.querySelector(".gp-item.at").textContent'), /Tạo nhóm «Hàng mới»/);
  await press('Enter', 13);
  await until('document.querySelector(\'[data-cell="group:p1"]\')?.textContent === "Hàng mới"', 'new group');
  assert.deepEqual(sent.at(-1), ['group', { profileId: 'p1', groupName: 'Hàng mới', base: '0' }]);

  // The bar at the bottom: two ticked profiles, one move each.
  for (const k of ['p:p2', 'p:p3']) await click(`[data-select="${k}"]`);
  await ev('window.scrollTo(0, 0)'); await frames();
  before = await ev(EDGES);
  await click('[data-bulk="regroup"]');
  await same(before, 'mở đổi nhóm hàng loạt');
  const bad = await ev(FRAMED);
  if (bad) faults.push(`thanh chọn: ${bad}`);
  await shot('doi-nhom-hang-loat-1440-dark');
  const n = sent.length;
  await type('GPT'); await press('Enter', 13);
  await until('!document.querySelector(".cell-ed") && S.selected.size === 0', 'bulk move done');
  assert.deepEqual(sent.slice(n).map((x) => x[1]), [{ profileId: 'p2', groupId: '3', base: '1' }, { profileId: 'p3', groupId: '3', base: '0' }]);

  // A move that fails stays ticked and says why on its own row; the others go on.
  for (const k of ['p:p7', 'p:p8', 'p:p9']) await click(`[data-select="${k}"]`);
  await ev('window.scrollTo(0, 0)'); await frames();
  await click('[data-bulk="regroup"]');
  before = await ev(EDGES);
  await type('Claude Team User'); await press('Enter', 13);
  await until('!document.querySelector(".cell-ed") && S.selected.size === 1', 'one row left ticked');
  await same(before, 'hàng lỗi khi đổi nhóm hàng loạt');
  assert.deepEqual(await ev('[[...S.selected], [...document.querySelectorAll("#rows tr")].filter((r) => r.querySelector(\'.col-account .nmark.bad[aria-label="AdsPower không đổi nhóm"]\')).map((r) => r.dataset.row), document.querySelector("#toasts .toast.bad:last-child").textContent]'),
    [['p:p8'], ['p:p8'], '1 profile chưa chuyển']);
  assert.equal(await ev('document.querySelector(\'[data-cell="group:p8"]\').textContent'), 'Claude Admin');
  await shot('doi-nhom-hang-loi-1440-dark');
  await click('[data-bulk="clear"]');

  // A result nobody knows: the typed value stays with a small STILL mark beside it (no spinner), until the next read.
  before = await ev(EDGES);
  await click('[data-cell="name:p10"]'); await type('mờ'); await press('Enter', 13);
  await until('!!document.querySelector(\'#rows [data-ed-slot="name:p10"] .unsure\') && !document.querySelector(".cell-ed")', 'waiting mark');
  await same(before, 'dấu chờ');
  assert.equal(await ev('document.querySelector(\'#rows [data-ed-slot="name:p10"] .spin\')'), null, 'no spinner on the edit path');
  assert.equal(await ev('document.querySelector(\'#rows [data-ed-slot="name:p10"] .name\').textContent.trim()'), 'mờ');
  await shot('chua-ro-1440-dark');

  // The details dialog edits both too (the only way on a narrow screen).
  await click('#rows [data-row="p:p6"] [data-row-act="details"]');
  await click('#dlg [data-cell="group:p6"]');
  const inDlg = await ev(FRAMED);
  if (inDlg) faults.push(`hộp chi tiết: ${inDlg}`);
  await shot('hop-chi-tiet-nhom-1440-dark');
  await type('GPT'); await press('Enter', 13);
  await until('document.querySelector(\'#dlg [data-cell="group:p6"]\')?.textContent === "GPT"', 'group saved from the dialog');
  await click('#dlg [data-cell="name:p6"]'); await type('Tên từ hộp'); await press('Enter', 13);
  await until('document.querySelector(\'#dlg [data-cell="name:p6"]\')?.textContent === "Tên từ hộp"', 'name saved from the dialog');
  assert.equal(await ev('document.querySelector("#dlg").open'), true);

  assert.deepEqual(errors, []);
} catch (err) {
  console.error(`FAIL: ${err.message}`);
  code = 1;
} finally {
  clearTimeout(limit);
  cleanup();
}
console.log(`${checks} phép đo lệch · lớn nhất ${Object.entries(worst).map(([k, v]) => `${k}: ${v} px`).join(', ')}`);
if (faults.length) { console.error(faults.slice(0, 40).join('\n')); code = 1; }
console.log(code ? 'FAIL' : 'PASS');
process.exit(code);
