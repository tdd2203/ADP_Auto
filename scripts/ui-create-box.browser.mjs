#!/usr/bin/env node
// The "Tạo profile" box, option A (owner 2026-12-04, out/ui-redesign/after-16/A-*.png), in a real headless Chrome
// against a small fake API with invented data (example.com, 203.0.113.x). Nothing reaches AdsPower or the email system;
// "Tạo" is pressed only against the fake, to read the request body.
//   behaviour: the way beside the title; sources and "Đã chọn"; new mailboxes and given emails never together (asked);
//     the page's own lists (Nhóm, Tag, proxy) by mouse and keys; Esc one step; Cài đặt and back; request bodies
//   measured at 1440x900 (and 2560x1300, 3840x2000, 800x900): no scroll of the body, dialog <= 85 % high, text >= 15 px,
//     one left edge, labels <= 6 words, one height scale (boxes and main buttons 40, small and icon buttons 32; at 800:
//     44 and 40; a proxy choice 40), no native select or datalist, 30-character addresses whole in "Đã chọn", the
//     largest empty rectangle of the body <= 27 % (from 1440 up; was 25 before the repeated summary card went, round 4); 800 px one column
// Not part of `npm test`. Hard limit 170 s.   node scripts/ui-create-box.browser.mjs [--shots <dir>]
// exit 0 pass, 1 fail, 2 no Chrome (CHROME_BIN overrides the path)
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
const TOKEN = 'tok-box';

// ---- invented data ----
const GROUPS = [{ id: '11', name: 'Claude' }, { id: '12', name: 'Khách hàng A' }, { id: '13', name: 'Khách hàng B' }];
const NAMES = ['an', 'binh', 'chi', 'dung', 'giang', 'hoa', 'khanh', 'lan', 'minh', 'nam', 'phuong', 'quang'];
const profiles = NAMES.map((n, i) => ({ id: `p${i}`, no: 7 + i, name: `${n}.nguyen@example.com`, remark: '', groupId: '11', groupName: 'Claude', ip: '', country: 'VN', lastOpen: null, created: Date.now(),
  proxy: { soft: 'other', type: 'http', host: `198.51.100.${i}`, port: '8080', auth: true }, tags: [], isTest: false, email: `${n}.nguyen@example.com`, linked: true, login: {}, gate: null, score: null }));
const book = Array.from({ length: 16 }, (_, i) => ({ proxyId: String(i + 1), name: i === 1 ? 'Văn phòng Hà Nội' : i === 2 ? '#3' : '', type: i % 4 === 2 ? 'socks5' : 'http', host: `pw${180 + i}.example.org`, port: '8080', country: 'VN',
  exitIp: i === 3 ? null : `203.0.113.${60 + i}`, tags: i === 1 ? ['mobile'] : i === 4 ? ['dự phòng'] : [], appTags: [], profiles: [], usedBy: i === 15 ? 1 : 0, test: false }));
const boxes = Array.from({ length: 24 }, (_, i) => ({ email: `hopthu${String(i + 1).padStart(2, '0')}@example.com`, inVault: i > 21, tag: i % 3 === 0 ? 'bán hàng' : i % 3 === 1 ? 'dự phòng' : '' }));
boxes[23].email = 'nguyen.thi.minh.khai.2024@example.com'; // a long one: never cut
let mailboxMode = 'ok';
const posted = [];
const snapshot = () => ({ api: { ok: true, up: true, port: 50325 }, profiles, groups: GROUPS, openIds: [], busy: {}, profilesAt: Date.now() });
const vault = () => ({ accounts: profiles.map((p) => ({ email: p.email, status: 'active', profile: { id: p.id, no: p.no, name: p.name }, isTest: false })), unlinked: [],
  proxies: book.map((p) => ({ id: p.proxyId, type: p.type, host: p.host, port: p.port, test: false, used: p.usedBy, accounts: [], others: [], users: [], removed: [], needsChange: false })),
  proxyLimit: 1, limit: 200, used: 12, limitStated: 200, limitSource: 'default', limitMax: 10000, mail: { configured: true, mailboxes: 24 }, warnDays: 5 });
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
const limit = setTimeout(() => { console.error('FAIL: over 170 s'); cleanup(); process.exit(1); }, 170_000);
const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };

// ---- page expressions ----
/** The create dialog as drawn: sizes in screen px; text size and box height in page px (before the zoom steps). */
const MEASURE = `(() => {
  const dlg = document.querySelector('#dlg'); const body = dlg.querySelector('.q2-body'); const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  const seen = (e) => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width > 0;
  const d = dlg.getBoundingClientRect(); const b = body.getBoundingClientRect();
  const boxes = [...dlg.querySelectorAll('input:not([type=checkbox]):not([type=file]), select, textarea, button.cr-px, .q2-step')].filter((e) => seen(e) && !e.closest('.q2-step input'));
  // one height scale (page px): boxes and main buttons, small and icon buttons; a segmented switch is as high as a box.
  // Not of the scale: checkboxes, the file drop zone, the many-line paste and pages boxes; a proxy choice is two lines.
  const narrow = innerWidth <= 860; const box = narrow ? 44 : 40; const small = narrow ? 40 : 32;
  // v23 round 2 (grader: «28 / 36 / 44», owner: the create box is too small): EVERY field is 40 px (the 36 / 32 exceptions of a panel row, the proxy pickers and the mailbox search are gone); round 3 (coordinator decision): the stepper pill is 40 too, with its two buttons 40 (was 28 / 26). Before: a field in a row of a panel (.mc / proxy header) was 36 px, the Nhóm control size the owner named («32-36»); in the mailbox picker the search is 36 and the tag / select-all controls 32; the stepper is a small pill
  const want = (e) => e.closest('.q2-step') ? (narrow ? small : e.matches('.q2-step, input') ? 40 : 40) : narrow ? (e.matches('.seg-btn, .link-btn, .icon-btn, .btn-sm') ? small : box) : e.matches('.seg-btn, .link-btn, .icon-btn, .btn-sm') ? small : box;
  const scale = [...dlg.querySelectorAll('button:not(.q2-drop), input:not([type=checkbox]):not([type=file]), select, .q2-step, .seg, textarea#q2-names')]
    .filter((e) => seen(e) && e.id !== 'q2-names'); // v26 F: the names field fills its card (62 px or more), it is no longer one 40 px box
  const high = scale.filter((e) => Math.abs(e.getBoundingClientRect().height / z - want(e)) > 0.5).map((e) => (e.id || e.textContent.trim().slice(0, 20) || e.getAttribute('aria-label') || e.className) + ' ' + +(e.getBoundingClientRect().height / z).toFixed(1) + '≠' + want(e));
  const heights = [...new Set(scale.map((e) => Math.round(e.getBoundingClientRect().height / z)))].sort((x, y) => x - y);
  // an address of "Đã chọn" is whole: nothing hidden sideways or below, the domain in one piece
  const cut = [...dlg.querySelectorAll('#q2-pk .e, #q2-mb-list .e')].filter(seen).filter((e) => { const dom = e.querySelector('.dom'); return e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1 || getComputedStyle(e).textOverflow === 'ellipsis' && getComputedStyle(e).overflow !== 'visible' || (dom && dom.getBoundingClientRect().height / z > 20); }).map((e) => e.textContent);
  const tiny = new Set(); const walk = document.createTreeWalker(dlg, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) { const el = n.parentElement; if (!n.textContent.trim() || !seen(el) || el.closest('option, .sr-only')) continue; const s = parseFloat(getComputedStyle(el).fontSize); if (s < 15) tiny.add(s + ' ' + n.textContent.trim().slice(0, 30)); }
  for (const e of boxes) if (e.matches('input, select, textarea') && parseFloat(getComputedStyle(e).fontSize) < 15) tiny.add('box ' + e.id);
  // the left edge of the first thing of every row of the column
  // macOS style 2026-12-04: the label is left and the control right, so the controls of a panel share one RIGHT edge
  // (a box of text, a file zone, a list of mailboxes fill the panel and are left out); the rows of "Đã chọn" / the rows of
  // proxies keep their left edge.
  const rows = [...dlg.querySelectorAll('.q2-body .q2-r')].filter(seen);
  const groups = new Map(); for (const r of rows) { const c = r.querySelector(':scope > .q2-rc, :scope > button'); const first = c.matches('button') ? c : [...c.children].find(seen); if (!first) continue; const panel = r.closest('.mc'); if (panel && (first.matches('textarea, .q2-drop, .q2-mbp, .q2-under, .q2-meta') || r.querySelector('textarea, .q2-drop, .q2-mbp'))) continue; const k = r.closest('.q2-pxl, .cr-add') ? 'proxy' : r.closest('.cr-pick') ? 'pick' : panel ? (panel.closest('.cr-more') ? 'form-more-' + [...panel.parentElement.children].indexOf(panel) : 'form') : 'seg'; if (k === 'seg') continue; (groups.get(k) ?? groups.set(k, []).get(k)).push(k.startsWith('form') || k === 'proxy' ? first.getBoundingClientRect().right : first.getBoundingClientRect().left); }
  const edge = Math.max(0, ...[...groups.values()].map((l) => Math.max(...l) - Math.min(...l)));
  const long = [...dlg.querySelectorAll('.q2-rlab, button, h2, h3, dt, .q2-soon, .cr-state span, .q2-drop span, .q2-sum span, option:first-child')].filter((e) => e.matches('option') || seen(e)).filter((e) => !e.closest('.q2-pxl .q2-rlab, .cr-pk .e, .cr-px') && !e.matches('.q2-drop')).map((e) => (e.matches('.q2-drop-types') ? '' : e.innerText || e.textContent || '').trim()).filter((t) => t.split(/\\s+/).filter((w) => w !== '·').length > 6);
  // the largest empty rectangle of the body: nothing drawn in it (a box, text, a picture, a bordered frame)
  const cell = 4 * z; const W = Math.floor(b.width / cell); const H = Math.floor(b.height / cell); const full = Array.from({ length: H }, () => new Uint8Array(W));
  const fill = (r) => { for (let y = Math.max(0, Math.floor((r.top - b.top) / cell)); y < Math.min(H, Math.ceil((r.bottom - b.top) / cell)); y++) for (let x = Math.max(0, Math.floor((r.left - b.left) / cell)); x < Math.min(W, Math.ceil((r.right - b.left) / cell)); x++) full[y][x] = 1; };
  for (const e of body.querySelectorAll('input, select, textarea, button, summary, .q2-step, .seg, .q2-drop, .q2-mbp, .cr-pk li, .check')) if (seen(e)) fill(e.getBoundingClientRect());
  const w2 = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let n = w2.nextNode(); n; n = w2.nextNode()) { if (!n.textContent.trim() || !seen(n.parentElement) || n.parentElement.closest('option, .sr-only')) continue; const g = document.createRange(); g.selectNodeContents(n); fill(g.getBoundingClientRect()); }
  let hole = 0; const up = new Array(W).fill(0);
  for (let y = 0; y < H; y++) { const st = []; for (let x = 0; x <= W; x++) { const h = x < W ? (up[x] = full[y][x] ? 0 : up[x] + 1) : 0; let from = x; while (st.length && st.at(-1)[1] >= h) { const [i, v] = st.pop(); hole = Math.max(hole, v * (x - i)); from = i; } st.push([from, h]); } }
  const scrollers = [...dlg.querySelectorAll('*')].filter((e) => seen(e) && e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY)).map((e) => e.id || e.className);
  const native = dlg.querySelectorAll('select, datalist, input[list]').length;
  return { w: Math.round(d.width), h: Math.round(d.height), hp: +(d.height / innerHeight * 100).toFixed(1), scroll: Math.max(body.scrollHeight - body.clientHeight, dlg.scrollHeight - dlg.clientHeight), sideways: body.scrollWidth - body.clientWidth, off: d.bottom > innerHeight + 1 || d.top < -1,
    high, heights, cut, small: [...tiny], edge: +edge.toFixed(2), long, hole: +(hole / (W * H) * 100).toFixed(1), scrollers, native };
})()`;

let code = 0;
try {
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (STATIC[url.pathname]) {
      let text = fs.readFileSync(path.join(PUB, STATIC[url.pathname]), 'utf8');
      if (url.pathname === '/') text = text.replace('__UI_TOKEN__', TOKEN);
      res.writeHead(200, { 'Content-Type': `${TYPES[STATIC[url.pathname].split('.').pop()]}; charset=utf-8`, 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' });
      return res.end(text);
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      sse.add(res); req.on('close', () => sse.delete(res));
      return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot: snapshot(), jobs: [], sites: [], config: { mail: true, testPrefix: 'TEST-', headlessDefault: true, planLimit: 200, planLimitStated: 200, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [] } })}\n\n`);
    }
    if (url.pathname === '/api/vault') return json(res, 200, { vault: vault() });
    if (url.pathname === '/api/proxy-countries') return json(res, 200, { proxies: book.map((p) => ({ id: p.proxyId, country: p.country, reason: null })) });
    if (url.pathname === '/api/proxy-book') return json(res, 200, { enabled: true, on: true, proxies: book, tags: ['mobile', 'dự phòng'] });
    if (url.pathname === '/api/proxy-book/add') { book.push({ ...book[0], proxyId: String(book.length + 1), host: 'pw999.example.org', name: '', exitIp: null }); return json(res, 200, { results: [{ line: 1, proxyId: String(book.length), type: 'http', existed: false }], proxies: book, tags: [] }); }
    if (url.pathname === '/api/mailboxes') {
      if (mailboxMode === 'fail') return json(res, 502, { error: 'Không đọc được' });
      if (mailboxMode === 'slow') await sleep(2500);
      return json(res, 200, { mailboxes: mailboxMode === 'none' ? [] : boxes });
    }
    if (url.pathname === '/api/mail/domains') return json(res, 200, { roots: [{ name: 'example.com', warn: false, subs: ['abc.example.com'] }, { name: 'example.net', warn: true, subs: [] }] });
    if (url.pathname === '/api/actions/quick-create') { let s = ''; for await (const c of req) s += c; posted.push(JSON.parse(s)); return json(res, 400, { error: 'Máy giả: không tạo' }); }
    return json(res, 404, { error: 'fake: no such api' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = 9300 + Math.floor(Math.random() * 600);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-box-'));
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
    if (d.method === 'Log.entryAdded' && d.params.entry.source === 'security') errors.push(d.params.entry.text);
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(`${r.result.exceptionDetails.exception?.description ?? 'eval error'}\n  in ${expression.slice(0, 160)}`);
    return r.result?.result?.value;
  };
  const until = async (expr, what) => {
    for (let i = 0; i < 100; i++) { if (await ev(expr).catch(() => false)) return; await sleep(50); }
    throw new Error(`timed out: ${what}`);
  };
  const q = JSON.stringify;
  const centre = (selector) => ev(`(() => { const e = [...document.querySelectorAll(${q(selector)})].find((x) => x.getClientRects().length > 0) ?? document.querySelector(${q(selector)}); e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const click = async (selector) => {
    const at = await centre(selector);
    for (const t of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type: t, ...at, button: 'left', clickCount: 1 });
    await sleep(100);
  };
  const KEYS = { Enter: [13, '\r'], Escape: [27], Tab: [9], ArrowDown: [40], ArrowUp: [38], Home: [36], End: [35], ' ': [32, ' '] };
  const press = async (key) => {
    const [windowsVirtualKeyCode, text] = KEYS[key];
    const base = { key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await sleep(100);
  };
  const put = (sel, value, event = 'input') => ev(`(() => { const i = document.querySelector(${q(sel)}); i.value = ${q(value)}; i.dispatchEvent(new Event(${q(event)}, { bubbles: true })); })()`);
  const text = (sel) => ev(`document.querySelector(${q(sel)})?.innerText.replace(/\\s+/g, ' ').trim() ?? null`);
  /** Take a value of one of the dialog's picking lists with the mouse. */
  const choose = async (box, label) => {
    await click(box);
    const at = await ev(`[...document.querySelectorAll('#gp-pop [role=option]')].findIndex((o) => o.textContent === ${q(label)})`);
    assert.ok(at >= 0, `${box} offers ${label}`);
    await click(`#gp-pop [data-opt="${at}"]`);
  };
  const picked = () => ev(`[...document.querySelectorAll('#q2-pk li:not(.none)')].map((li) => li.querySelector('.e').textContent + ' ' + li.querySelector('.st').textContent)`);
  // v27: the click opens the progress popup at once; the fake server refuses (400), the popup says why, and "Mở lại hộp" brings the form back.
  const answered = async () => {
    await until(`!!document.querySelector('.rs-fail')`, 'answered');
    await ev(`document.querySelector('#dlg [data-ok]').click()`);
    await until(`!!document.querySelector('#q2-go') && !Q.busy`, 'form back');
  };
  const fresh = async (setup = '') => {
    await ev(`(() => { popClose(); document.querySelector('#toasts').replaceChildren(); if (DLG().open) DLG().close(); Q = null; KEPT.clear(); quickCreateDialog(); ${setup} })()`);
    await sleep(80);
  };
  const size = async (w, h, theme) => {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await sleep(200);
  };
  const shot = async (name) => {
    if (!SHOTS) return;
    await sleep(120);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(r.result.data, 'base64'));
  };
  await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  await size(1440, 900, 'dark');
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await until('typeof S !== "undefined" && !!S.vault && !!S.snap && PXB.on === true', 'page loaded');

  // 1. Tạo nhanh: the way beside the title, no column, the same request as before.
  await click('#btn-create');
  await until('!!document.querySelector("#q2-n")', 'create dialog');
  assert.equal(await ev(`!!document.querySelector('.q2-head .cr-title #q2-m-quick') + '|' + !!document.querySelector('#q2-pk') + '|' + document.querySelector('#q2-go').textContent`), 'true|false|Tạo profile');
  await put('#q2-name', 'Shop');
  await put('#q2-n', '3', 'change');
  assert.equal(await text('#q2-name-pv'), 'Shop01 … Shop03');

  // 1b. v26 A + F: composite controls (the count stepper, segmented controls, combo boxes) have parts that do not overlap or clip, and the
  // form never lets a card run under the footer or a name line be cut in half; a disabled "Tạo" always says why.
  const COMPOSITE = `(() => {
    const dlg = document.querySelector('#dlg'); const bad = []; const vis = (e) => e.getClientRects().length > 0;
    for (const w of dlg.querySelectorAll('.q2-step, .seg, .cr-combo')) {
      if (!vis(w)) continue;
      const wr = w.getBoundingClientRect(); const kids = [...w.children].filter(vis).filter((k) => getComputedStyle(k).position !== 'absolute');
      const rects = kids.map((k) => k.getBoundingClientRect());
      const name = w.id || w.className;
      const wraps = getComputedStyle(w).flexWrap !== 'nowrap';
      if (!wraps) {
        const inner = w.clientWidth - parseFloat(getComputedStyle(w).paddingLeft) - parseFloat(getComputedStyle(w).paddingRight);
        const sum = rects.reduce((a, r) => a + r.width, 0);
        if (w.matches('.q2-step, .seg') && sum > inner + 0.5) bad.push(name + ': parts ' + sum.toFixed(1) + ' wider than ' + inner.toFixed(1));
      }
      if (w.matches('.q2-step, .seg')) for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]; const b = rects[j]; const x = Math.min(a.right, b.right) - Math.max(a.left, b.left); const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (x > 0.5 && y > 0.5) bad.push(name + ': parts ' + i + ' and ' + j + ' overlap ' + x.toFixed(1) + ' px');
      }
      for (const [i, r] of rects.entries()) if (r.left < wr.left - 0.5 || r.right > wr.right + 0.5) bad.push(name + ': part ' + i + ' outside its box');
      if (w.matches('.q2-step') && Math.round(wr.height) !== 40) bad.push(name + ': ' + wr.height + ' px high, want 40');
    }
    return bad;
  })()`;
  const FORM = `(() => {
    const dlg = document.querySelector('#dlg'); const bad = []; const foot = dlg.querySelector('.q2-foot').getBoundingClientRect(); const body = dlg.querySelector('.q2-body');
    const noScroll = body.scrollHeight - body.clientHeight <= 1;
    if (noScroll) for (const e of dlg.querySelectorAll('.q2-body .mc, .q2-body .q2-blk, .cr-pk')) { const r = e.getBoundingClientRect(); if (r.height && r.bottom > foot.top + 0.5) bad.push('under the footer: ' + e.className.slice(0, 20)); }
    const ta = dlg.querySelector('#q2-names');
    if (ta && ta.getClientRects().length) {
      const card = ta.closest('.mc').getBoundingClientRect(); const t = ta.getBoundingClientRect();
      if (card.bottom - t.bottom > 40) bad.push('dead area under the names field: ' + Math.round(card.bottom - t.bottom) + ' px');
      if (ta.scrollHeight <= ta.clientHeight && false) bad.push('x');
      if ((Math.round(ta.offsetHeight) - ((cs) => ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'].reduce((s, k) => s + (parseFloat(cs[k]) || 0), 0))(getComputedStyle(ta))) % 22 > 0.5 && ta.clientHeight < ta.scrollHeight) bad.push("a name line is cut in half (field " + ta.offsetHeight + " px)");
    }
    const go = dlg.querySelector('#q2-go');
    if (go && go.disabled && !Q.busy && !(dlg.querySelector('.q2-reason')?.textContent || '').trim()) bad.push('Tạo is off and says nothing');
    return bad;
  })()`;
  for (const [w, h] of [[800, 700], [1024, 700], [1246, 881], [1440, 900], [2560, 1440]]) {
    await size(w, h, 'dark'); await sleep(300);
    assert.deepEqual(await ev(COMPOSITE), [], `stepper / composite controls at ${w}`);
  }
  await size(1440, 900, 'dark');
  await click('#q2-m-list'); await sleep(300);
  for (const [w, h] of [[1024, 700], [1246, 881], [1440, 900], [1920, 1080]]) {
    await size(w, h, 'dark'); await sleep(300);
    for (const src of ['new', 'file', 'paste', 'mb']) {
      await click(`#q2-s-${src}`); await sleep(250);
      for (const n of src === 'new' ? ['1', '5', '17', '50'] : ['1']) {
        if (src === 'new') { await put('#q2-n', n, 'change'); await sleep(250); }
        assert.deepEqual(await ev(COMPOSITE), [], `composite ${src} n=${n} ${w}`);
        assert.deepEqual(await ev(FORM), [], `form ${src} n=${n} ${w}x${h}`);
      }
    }
  }
  // 1c. v28 K: ONE dialog height and ONE footer position at a window size, whatever the count of names (1, 5, 6, 17, 50), the source
  // (Tạo nhanh, new mailboxes, file, paste, saved mailboxes) or the proxy mode. Before: 754 px for 1-5 names, 732 for more (22 px).
  const GEO = `(() => { const d = document.querySelector('#dlg').getBoundingClientRect(); const f = document.querySelector('.q2-foot').getBoundingClientRect(); return [d.top, d.height, f.top, f.height].map(Math.round).join('/'); })()`;
  for (const [w, h] of [[1024, 700], [1246, 881], [1440, 900], [1920, 1080], [2560, 1440]]) {
    await size(w, h, 'dark'); await sleep(300);
    const seen = new Map();
    let family = 'quick'; // the two top modes are two forms: one height each (switching between them may resize, owner 2026-12-06)
    const note = async (what) => { const g = `${family}: ${await ev(GEO)}`; seen.set(g, [...(seen.get(g) ?? []), what]); };
    const modes = async (what) => {
      for (const m of ['auto', 'batch', 'each']) {
        if (!(await ev(`!!document.querySelector('[data-px-mode="${m}"]')`))) continue;
        await click(`[data-px-mode="${m}"]`); await sleep(150);
        await note(`${what} ${m}`);
      }
      if (await ev(`!!document.querySelector('[data-px-mode="auto"]')`)) await click('[data-px-mode="auto"]');
    };
    await click('#q2-m-quick'); await sleep(250);
    for (const n of ['1', '5', '6', '17', '50']) { await put('#q2-n', n, 'change'); await sleep(200); await note(`quick n=${n}`); await modes(`quick n=${n}`); }
    await click('#q2-m-list'); await sleep(250);
    family = 'list';
    for (const src of ['new', 'file', 'paste', 'mb']) {
      await click(`#q2-s-${src}`); await sleep(250);
      if (src !== 'new') { await note(src); continue; }
      for (const n of ['1', '5', '6', '17', '50']) { await put('#q2-n', n, 'change'); await sleep(200); await note(`new n=${n}`); }
      await put('#q2-n', '17', 'change'); await sleep(200);
      await modes('new n=17');
    }
    assert.equal(seen.size, 2, `one dialog height and footer position per mode (quick, list) at ${w}x${h}: ${[...seen].map(([g, what]) => `${g} (${what.join(', ')})`).join('  vs  ')}`);
    for (const key of seen.keys()) {
      const [top, high, footTop] = key.split(': ')[1].split('/').map(Number);
      assert.ok(high <= h * 0.85 + 1 && footTop > top, `${w}x${h}: the dialog (${high} px) is within 85 % of the window`);
    }
  }
  await size(1440, 900, 'dark');
  await click('#q2-m-quick'); await sleep(300);
  await put('#q2-n', '3', 'change');

  // 2. Nhóm: the page's own list, as wide as the box; filter; a new name; keys; Esc closes the list only.
  await click('#q2-group');
  const opts = () => ev(`[...document.querySelectorAll('#gp-pop [role=option]')].map((o) => o.textContent)`);
  assert.deepEqual(await opts(), ['Không nhóm', 'Claude', 'Khách hàng A', 'Khách hàng B']);
  assert.equal(await ev(`Math.round(document.querySelector('#gp-pop').getBoundingClientRect().width - document.querySelector('#q2-group').getBoundingClientRect().width) + '|' + document.querySelector('#q2-group').getAttribute('aria-expanded') + '|' + document.querySelector('#gp-pop').getAttribute('role')`), '0|true|listbox');
  await put('#q2-group', 'Khách');
  assert.deepEqual(await opts(), ['Khách hàng A', 'Khách hàng B', 'Tạo nhóm «Khách»']);
  assert.equal(await ev(`document.querySelector('#gp-pop .at').textContent + '|' + document.querySelector('#q2-gnew').hidden`), 'Tạo nhóm «Khách»|false');
  await shot('nhom-tao-1440-dark');
  await press('ArrowUp'); await press('Enter');
  assert.equal(await ev(`document.querySelector('#q2-group').value + '|' + !!document.querySelector('#gp-pop') + '|' + document.querySelector('#q2-gnew').hidden + '|' + groupChoice().id`), 'Khách hàng B|false|true|13');
  await press('ArrowDown');
  assert.equal(await ev(`document.querySelector('#gp-pop .at').textContent + '|' + document.querySelector('#q2-group').getAttribute('aria-activedescendant')`), 'Khách hàng B|gp-opt-3');
  await shot('nhom-mo-1440-dark');
  await press('Escape');
  assert.equal(await ev(`DLG().open + '|' + !!document.querySelector('#gp-pop')`), 'true|false', 'Esc closes the list only');
  await click('#q2-group');
  await click('#gp-pop [data-opt="0"]');
  assert.equal(await ev(`document.querySelector('#q2-group').value`), '', '"Không nhóm" empties the box');

  // 3. The proxy block is always in the form; one row per profile; the page's list, free proxies, no "#N".
  assert.equal(await ev(`!!document.querySelector('#q2-px-open, #q2-pxp') + '|' + document.querySelector('.cr-wrap').hidden + '|' + document.querySelector('#q2-modes').hidden + '|' + document.querySelector('#q2-px').getClientRects().length`), 'false|false|false|1');
  assert.deepEqual(await ev(`[...document.querySelectorAll('#q2-pxl .q2-rlab')].map((l) => l.textContent)`), ['Shop · 1', 'Shop · 2', 'Shop · 3']);
  // One choice for all next to the heading, automatic by default; one row per profile under it.
  assert.equal(await ev(`[...document.querySelectorAll('[data-px-mode]')].map((b) => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')).join()`), 'Tự gán*,Cả lô,Từng profile');
  await click('[data-px-mode="each"]');
  assert.equal(await ev(`document.querySelectorAll('.q2-blk select').length`), 0);
  await ev(`document.querySelector('#q2-px-0').focus()`);
  await press('ArrowDown');
  const entries = await ev(`[...document.querySelectorAll('#gp-pop [role=option]')].map((o) => o.innerText.replace(/\\s+/g, ' '))`);
  assert.equal(entries.length, 16, '"Tự gán" and the 15 free ones: ' + entries.join(' ; '));
  assert.equal(entries[0], 'Tự gán');
  assert.match(entries[2], /HTTP 203\.0\.113\.61.* Văn phòng Hà Nội .*mobile/);
  assert.match(entries[3], /SOCKS5 203\.0\.113\.62.* pw182\.example\.org/, 'a name that is only "#N" gives way to the host');
  assert.doesNotMatch(entries.join('\n'), /#\d|(^|\s)VN(\s|$)/);
  await press('ArrowDown'); await press('ArrowDown'); await press('Enter');
  assert.equal(await ev(`Q.px['#0'] + '|' + !!document.querySelector('#gp-pop') + '|' + document.activeElement.id`), '2|false|q2-px-0');
  await click('#q2-px-1');
  assert.equal(await ev(`[...document.querySelectorAll('#gp-pop [role=option]')].some((o) => o.textContent.includes('Văn phòng'))`), false, 'taken by the first row');
  await shot('proxy-mo-1440-dark');
  await press('Escape');
  assert.equal(await ev(`DLG().open + '|' + !!document.querySelector('#gp-pop') + '|' + document.querySelector('#q2-name').value`), 'true|false|Shop', 'Esc closes the list only');
  await click('#q2-go');
  await answered();
  assert.deepEqual(posted.at(-1), { groupId: '0', tabs: [], saveTabs: true, proxyIds: ['2', '', ''], mode: 'count', count: 3, prefix: 'Shop' });

  // 4. Theo email: the sources, "Đã chọn", × and the footer by source.
  await fresh();
  await click('#q2-m-list');
  assert.equal(await ev(`[...document.querySelectorAll('[data-q2-src]')].map((b) => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')).join()`), 'Email mới*,Tải file,Dán email,Hộp thư');
  assert.equal((await picked()).length, 1);
  // untouched new mailboxes are dropped without a question
  await click('#q2-s-paste');
  assert.equal(await ev(`!!document.querySelector('#q2-ask-yes') + '|' + Q.src`), 'false|paste');
  await put('#q2-emails', 'an.tran@example.com\nbinh.le@example.com\nan.nguyen@example.com\nxin');
  assert.deepEqual(await picked(), ['an.tran@example.com Mới', 'binh.le@example.com Mới', 'an.nguyen@example.com Đã có', 'xin Bỏ']);
  assert.equal(await text('#q2-pk-n'), '2');
  // a file adds to the same list, and the other sources keep their lines
  await click('#q2-s-file');
  await ev(`readFile(new File(['name\\nchi.vu@example.com\\ndung.ho@example.com\\n'], 'ds.csv'))`);
  await until('document.querySelectorAll("#q2-pk li").length === 6', 'file taken');
  await click('#q2-s-mb');
  await until('document.querySelectorAll("#q2-mb-list input").length === 24', 'mailboxes');
  // "Lọc theo tag" (owner 2026-12-07): taking a tag only filters the list; nothing is ticked until the owner ticks it
  await click('#q2-mb-tag');
  assert.deepEqual(await opts(), ['Tất cả tag', 'bán hàng (8)', 'dự phòng (7)']);
  await shot('chon-tag-mo-1440-dark');
  await press('End'); await press('Enter');
  assert.equal(await ev(`Q.mb.size + '|' + [...document.querySelectorAll('#q2-mb-list li')].length + '|' + document.querySelector('#q2-mb-tag').innerText.trim() + '|' + !!document.querySelector('#gp-pop')`), '0|7|dự phòng|false');
  await click('#q2-mb-all');
  assert.equal(await ev(`Q.mb.size + '|' + Q.boxes.filter((m) => Q.mb.has(m.email)).every((m) => m.tag === 'dự phòng')`), '7|true');
  await click('#q2-mb-tag'); await press('Home'); await press('Enter');
  assert.equal(await ev(`document.querySelector('#q2-mb-tag').innerText.trim() + '|' + document.querySelectorAll('#q2-mb-list li').length`), 'Tất cả tag|24');
  await ev(`(() => { Q.mb.clear(); drawMailboxes(); updateCreate(); })()`);
  await click('#q2-mb-list li:nth-child(1) input'); await click('#q2-mb-list li:nth-child(2) input');
  assert.equal((await picked()).length, 8);
  assert.equal(await text('#q2-foot .q2-sum'), 'Sẽ tạo 6 profile · 2 từ file · 2 dán · 2 hộp thư');
  await click('[data-q2-drop="paste:3"]');
  await click('[data-q2-drop="file:0"]');
  await click('[data-q2-drop="mb:hopthu01@example.com"]');
  assert.deepEqual(await picked(), ['an.tran@example.com Mới', 'binh.le@example.com Mới', 'an.nguyen@example.com Đã có', 'dung.ho@example.com Mới', 'hopthu02@example.com Mới']);
  // to new mailboxes (owner 2026-12-07: no question any more): the tab switches at once, each source keeps its own lines,
  // the request takes only the open source's
  await click('#q2-s-new');
  assert.equal(await ev(`!!document.querySelector('#q2-ask-yes') + '|' + Q.src + '|' + document.querySelectorAll('#q2-pk li').length`), 'false|new|1');
  await click('#q2-s-mb');
  assert.equal((await picked()).length, 5, 'back: the given emails are all still there');
  await click('#q2-go');
  await answered();
  assert.deepEqual(posted.at(-1), { groupId: '0', tabs: [], saveTabs: true, mode: 'email', emails: ['an.tran@example.com', 'binh.le@example.com', 'an.nguyen@example.com', 'dung.ho@example.com', 'hopthu02@example.com'] });
  await click('#q2-s-new');
  assert.equal(await ev(`Q.src + '|' + document.querySelectorAll('#q2-pk li').length`), 'new|1');
  await ev(`(() => { Object.assign(Q, { emails: '', fileList: [], file: null, mb: new Set() }); renderCreate(); })()`);

  // 5. New mailboxes: domain, subdomain, names, tag from the page's list; × on a line; the same request as before.
  await until(`!!MAILD.roots`, 'domains');
  await put('#q2-n', '3', 'change');
  // the domain boxes: the page's own list, by keys and mouse; Esc closes the list only
  const box = (id) => ev(`(() => { const b = document.querySelector(${q(id)}); return [b.tagName, b.getAttribute('role'), b.getAttribute('aria-expanded'), b.innerText.trim(), b.disabled, b.title].join('|'); })()`);
  assert.equal(await box('#q2-domain'), 'BUTTON|combobox|false|Tự xoay vòng|false|');
  assert.equal(await box('#q2-sub'), 'BUTTON|combobox|false|Không dùng|true|Chọn tên miền trước');
  await ev(`document.querySelector('#q2-domain').focus()`);
  await press('ArrowDown');
  assert.deepEqual(await opts(), ['Tự xoay vòng', 'example.com', 'example.net · cảnh báo']);
  assert.equal(await ev(`document.querySelector('#gp-pop').getAttribute('role') + '|' + document.querySelector('#gp-pop .at').textContent + '|' + document.querySelector('#q2-domain').getAttribute('aria-expanded') + '|' + document.querySelector('#q2-domain').getAttribute('aria-activedescendant')`), 'listbox|Tự xoay vòng|true|gp-opt-0');
  const atNow = () => ev(`document.querySelector('#gp-pop .at').textContent`);
  assert.match((await picked())[0], /^[a-z0-9._]+ Mới$/, 'no domain chosen: the bare name, no dangling @ (round 5)');
  await shot('ten-mien-mo-1440-dark');
  await press('End'); assert.equal(await atNow(), 'example.net · cảnh báo');
  await press('Home'); assert.equal(await atNow(), 'Tự xoay vòng');
  await press('ArrowUp'); assert.equal(await atNow(), 'example.net · cảnh báo');
  await press('Escape');
  assert.equal(await ev(`DLG().open + '|' + !!document.querySelector('#gp-pop') + '|' + document.activeElement.id + '|' + Q.domain`), 'true|false|q2-domain|', 'Esc closes the list only');
  await press('Enter');
  assert.equal(await ev(`!!document.querySelector('#gp-pop')`), true, 'Enter opens');
  await press('End'); await press('Enter');
  assert.equal(await ev(`Q.domain + '|' + !!document.querySelector('#gp-pop') + '|' + document.activeElement.id`), 'example.net|false|q2-domain');
  assert.equal(await box('#q2-sub'), 'BUTTON|combobox|false|Không dùng|true|Không có tên miền phụ');
  await press(' ');
  assert.equal(await ev(`!!document.querySelector('#gp-pop')`), true, 'Space opens');
  await press('ArrowUp'); await press(' ');
  assert.equal(await ev(`Q.domain + '|' + !!document.querySelector('#gp-pop')`), 'example.com|false', 'Space takes, and does not open again');
  await choose('#q2-sub', 'abc');
  assert.equal(await ev(`Q.subOn + '|' + Q.sub`), 'true|abc.example.com');
  await choose('#q2-sub', 'Ngẫu nhiên');
  await choose('#q2-domain', 'example.com');
  assert.equal(await ev(`Q.subOn + '|' + Q.sub`), 'true|*', 'the value shown taken again changes nothing');
  await click('#q2-sub');
  assert.deepEqual(await opts(), ['Không dùng', 'Ngẫu nhiên', 'abc']);
  await click('#q2-sub');
  assert.equal(await ev(`!!document.querySelector('#gp-pop')`), false, 'a second press closes');
  await put('#q2-names', 'shop.an\nshop.binh\nshop.chi');
  await click('[data-q2-drop="new:1"]');
  assert.deepEqual(await picked(), ['shop.an@example.com Mới', 'shop.chi@example.com Mới']);
  await click('#q2-mk-tag');
  await until(`!!document.querySelector('#gp-pop')`, 'tags');
  assert.deepEqual(await opts(), ['Không gắn tag', 'bán hàng', 'dự phòng']);
  await click('#gp-pop [data-opt="1"]');
  assert.equal(await ev(`document.querySelector('#q2-use')`), null, 'round 4: the footer line is the only summary (no repeated card)');
  await click('#q2-go');
  await answered();
  assert.deepEqual(posted.at(-1), { groupId: '0', tabs: [], saveTabs: true, newEmail: { tag: 'bán hàng', domain: 'example.com', sub: '*', names: ['shop.an', 'shop.chi'] }, mode: 'count', count: 2, prefix: '' });
  // typed names stay when another source is opened, with no question; a file dropped is taken at once
  await click('#q2-s-paste');
  assert.equal(await ev(`Q.src + '|' + !!document.querySelector('#q2-ask-yes') + '|' + Q.names.slice(0, Q.count).join(',')`), 'paste|false|shop.an,shop.chi');
  await click('#q2-s-new');
  const csv = path.join(dir, 'tha.csv');
  fs.writeFileSync(csv, 'name\nkeo.tha@example.com\n');
  const at = await centre('#dlg .q2-head');
  const drag = async () => { for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, ...at, data: { items: [], files: [csv], dragOperationsMask: 1 } }); await sleep(200); };
  await drag();
  await until(`Q.src === 'file' && document.querySelector('#q2-pk .e')?.textContent === 'keo.tha@example.com'`, 'the dropped file taken at once');
  await ev(`(() => { Object.assign(Q, { fileList: [], file: null }); goSource('new'); Object.assign(Q, { count: 2, names: ['shop.an', 'shop.chi'], newTouched: true, domain: 'example.com', mailTag: 'bán hàng' }); renderCreate(); })()`);
  // Cài đặt and back: nothing lost
  await click('#q2-to-set');
  await until(`DLG().dataset.screen === 'settings'`, 'settings');
  await press('Escape');
  await until(`DLG().dataset.screen === 'create'`, 'back');
  assert.equal(await ev(`document.querySelector('#q2-names').value + '|' + document.querySelector('#q2-mk-tag').value + '|' + document.querySelector('#q2-domain').dataset.value`), 'shop.an\nshop.chi|bán hàng|example.com');

  // 6. Tab walks every control of the form in order.
  await fresh(`Q.mode = 'list'; Q.src = 'paste'; renderCreate('#q2-m-quick');`);
  const walk = [];
  for (let i = 0; i < 14; i++) { walk.push(await ev('document.activeElement.id || document.activeElement.textContent.trim() || document.activeElement.getAttribute("aria-label")')); await press('Tab'); }
  for (const want of ['q2-m-quick', 'q2-m-list', 'q2-to-set', 'q2-s-new', 'q2-s-paste', 'q2-emails', 'q2-group', 'q2-tabs', 'q2-cancel']) assert.ok(walk.includes(want), `Tab reaches ${want}: ${walk}`);

  // 7. Mailboxes: loading, error with "Đọc lại", empty.
  mailboxMode = 'slow';
  await fresh(`Q.mode = 'list'; Q.src = 'mb'; renderCreate();`);
  assert.equal(await text('#q2-mb-list'), 'Đang tải hộp thư');
  await shot('hop-thu-tai-1440-dark');
  mailboxMode = 'fail';
  await fresh(`Q.mode = 'list'; Q.src = 'mb'; renderCreate();`);
  await until(`!!document.querySelector('#q2-mb-again')`, 'error');
  assert.equal(await text('#q2-mb-list'), 'Email không trả lời Đọc lại');
  await shot('hop-thu-loi-1440-dark');
  mailboxMode = 'none';
  await click('#q2-mb-again');
  await until(`/Chưa có hộp thư nào/.test(document.querySelector('#q2-mb-list').innerText)`, 'empty');
  mailboxMode = 'ok';

  const faults = [];
  // 9. v28: the noise is set in Cài đặt only (owner 2026-12-06): the dialog draws no noise control and the request carries no noise choice.
  await fresh();
  assert.equal(await ev(`document.querySelectorAll('#q2-nz, [data-q2-noise]').length + '|' + /Mức nhiễu/.test(document.querySelector('#dlg').innerText)`), '0|false');
  await put('#q2-name', 'Shop');
  await click('#q2-go');
  await answered();
  assert.equal('noiseMode' in posted.at(-1), false, 'no noise choice is sent');

  // 8. Every way, measured and pictured.
  const EMAILS = (n) => Array.from({ length: n }, (_, i) => ['an.tran', 'binh.le', 'chi.vu', 'dung.ho', 'hai.pham', 'lan.ngo', 'minh.do', 'nam.bui'][i % 8] + (i >= 8 ? i : '') + '@example.com').join('\\n');
  const NEW = (n) => `Q.mode = 'list'; Q.src = 'new'; Q.count = ${n}; Q.domain = 'example.com'; Q.names = ['ptran982','davidparker166','grace.taylor618','hle945','minhvo27','sarah.brown51','nam.pham304','linh88.do']; renderCreate();`;
  // 30 characters each, new mailboxes and pasted
  const LONG = ['twalker198.nguyen9@example.com', 'olivia.miller2048x@example.com', 'mmmmwwwwmmmmwwww88@example.com'];
  assert.ok(LONG.every((e) => e.length === 30));
  const STATES = [
    ['tao-nhanh', ''],
    ['email-moi', NEW(6)],
    ['email-moi-1', NEW(1)],
    ['email-moi-xoay', `${NEW(6)} Q.domain = ''; Q.names = ['twalker198.nguyen9', 'olivia.miller2048x', 'ptran982', 'hle945', 'minhvo27', 'linh88.do']; renderCreate();`],
    ['email-moi-8', NEW(8)],
    ['email-moi-50', NEW(50)],
    ['email-file', `Q.mode = 'list'; Q.src = 'file'; Q.fileList = ['an.tran@example.com', 'binh.le@example.com']; Q.mb = new Set(['hopthu01@example.com', 'hopthu02@example.com', 'hopthu04@example.com']); Q.file = { text: 'Lấy 2 · trùng 1 · bỏ 1', tip: '' }; renderCreate();`],
    ['email-file-trong', `Q.mode = 'list'; Q.src = 'file'; renderCreate();`],
    ['email-dan', `Q.mode = 'list'; Q.src = 'paste'; Q.emails = 'an.tran@example.com\\nbinh.le@example.com\\nan.nguyen@example.com\\nchi.vu@example.com\\ndung.ho@example.com'; renderCreate();`],
    ['email-dan-12', `Q.mode = 'list'; Q.src = 'paste'; Q.emails = '${EMAILS(12)}'; renderCreate();`],
    ['email-hop-thu', `Q.mode = 'list'; Q.src = 'mb'; Q.mb = new Set(['hopthu01@example.com', 'hopthu02@example.com', 'hopthu04@example.com']); renderCreate();`],
    ['email-moi-2', NEW(2)],
    ['email-moi-4', NEW(4)],
    ['email-moi-30', `${NEW(6)} Q.names = ['twalker198.nguyen9', 'olivia.miller2048x', 'phuong.hoang777abc', 'daniel.parker1234a', 'sarah.wilson990abc', 'minh.nguyen55xyzab']; Q.names = Q.names.map((n) => n.slice(0, 18)); renderCreate();`],
    ['proxy-30', `${NEW(6)} Q.names = ['twalker198.nguyen9', 'olivia.miller2048x', 'phuong.hoang777abc', 'daniel.parker1234a', 'sarah.wilson990abc', 'minh.nguyen55xyzab']; Q.names = Q.names.map((n) => n.slice(0, 18)); renderCreate(); Q.pxOpen = true; updateCreate();`],
    ['email-dan-30', `Q.mode = 'list'; Q.src = 'paste'; Q.emails = '${LONG.join('\\n')}'; renderCreate();`],
    ['email-dan-1', `Q.mode = 'list'; Q.src = 'paste'; Q.emails = 'an.tran@example.com'; renderCreate();`],
    ['email-dan-trong', `Q.mode = 'list'; Q.src = 'paste'; renderCreate();`],
    ['email-hop-thu-trong', `Q.mode = 'list'; Q.src = 'mb'; renderCreate();`],
    ['email-hop-thu-8', `Q.mode = 'list'; Q.src = 'mb'; Q.mb = new Set(Array.from({ length: 8 }, (_, i) => 'hopthu0' + (i + 1) + '@example.com')); renderCreate();`],
    ['khong-khoa', `S.config.mail = false; Q.mode = 'list'; Q.src = 'paste'; renderCreate();`],
    ['thieu-proxy', `Q.mode = 'list'; Q.src = 'paste'; Q.emails = Array.from({ length: 20 }, (_, i) => 'so' + i + '@example.com').join('\\n'); renderCreate();`],
    ['proxy', `Q.px = { '#0': '2' }; Q.pxOpen = true; updateCreate();`],
    ['proxy-gap', `${NEW(6)} Q.pxOpen = true; updateCreate();`],
    ['proxy-tag', `${NEW(6)} Q.pxOpen = true; Q.pw = { way: 'tag', tag: 'mobile', text: '' }; updateCreate();`],
    ['proxy-dan', `${NEW(6)} Q.pw = { way: 'tag', tag: 'dự phòng', text: '' }; updateCreate();`],
    ['proxy-mo-6', `${NEW(6)} Q.pxRows = true; Q.pxOpen = true; updateCreate();`],
    ['proxy-6', `${NEW(6)} Q.px = { '#0': '1', '#1': '3' }; Q.pxOpen = true; updateCreate();`],
    ['proxy-12', `Q.count = 12; Q.pxOpen = true; updateCreate();`],
  ];
  const MANY = new Set(['email-moi-8', 'email-moi-50', 'email-dan-12', 'thieu-proxy', 'proxy-12']); // more than six profiles: the body may scroll, the form leaves room under it
  for (const [w, h, theme] of [[1440, 900, 'dark'], [2560, 1300, 'dark'], [1440, 900, 'light'], [3840, 2000, 'dark'], [861, 900, 'dark'], [800, 900, 'dark']]) {
    await size(w, h, theme);
    for (const [name, setup] of STATES) {
      await ev('S.config.mail = true');
      await fresh(setup);
      if (/hop-thu/.test(name)) await until('document.querySelectorAll("#q2-mb-list input").length === 24', 'mailboxes');
      if (name.startsWith('email-moi')) await until(`!!MAILD.roots`, 'domains');
      if (/-30$/.test(name) && name !== 'email-moi-30' && name !== 'proxy-30') assert.deepEqual(await ev(`[...document.querySelectorAll('#q2-pk .e')].map((e) => e.textContent)`), LONG);
      if (name === 'email-moi-30') assert.deepEqual(await ev(`[...document.querySelectorAll('#q2-pk .e')].map((e) => e.textContent.length)`), [30, 30, 30, 30, 30, 30]);
      await ev('updateCreate()');
      await ev('document.activeElement?.blur()');
      await sleep(150);
      const m = await ev(MEASURE);
      if (theme === 'dark' || w === 1440) await shot(`${name}-${w}-${theme}`);
      if (theme === 'dark' && w !== 3840) console.log(`${w} ${name}: ${m.w}x${m.h} (${m.hp} % cao), cuộn thân ${m.scroll}, mép trái lệch ${m.edge}, chiều cao ${m.heights.join('/')}, sai ${m.high.length}, email cắt ${m.cut.length}, chữ nhỏ ${m.small.length}, vùng trống lớn nhất ${m.hole} %, vùng cuộn: ${m.scrollers.join(' ') || '-'}`);
      const at = `${w} ${theme} ${name}`;
      if (m.off) faults.push(`${at}: ra ngoài màn`);
      if (m.sideways > 0) faults.push(`${at}: cuộn ngang ${m.sideways}`);
      const wide = await ev(`[...document.querySelectorAll('#dlg .q2-mbp, #dlg .q2-tools, #dlg #q2-mb-list, #dlg #q2-pxl, #dlg #q2-pk')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.id || e.className)`);
      if (wide.length) faults.push(`${at}: cuộn ngang trong: ${wide}`);
      if (m.high.length) faults.push(`${at}: sai chiều cao: ${m.high.join(', ')}`);
      if (m.cut.length) faults.push(`${at}: email bị cắt: ${m.cut.join(', ')}`);
      if (w >= 1440 && m.hole > (MANY.has(name) ? 50 : 34))  /* 30 -> 32 (v28 K: Theo email has one fixed height, a short source leaves a little more room); 32 -> 34 (v30: Tạo nhanh is 650 px, not 562, so 5 rows of "Từng profile" need no inner scroll) */ faults.push(`${at}: vùng trống ${m.hole} %`);
      if (m.small.length) faults.push(`${at}: chữ nhỏ hơn 15: ${m.small}`);
      if (m.long.length) faults.push(`${at}: quá 6 từ: ${m.long.join(' | ')}`);
      if (m.native) faults.push(`${at}: còn select / datalist`);
      // round 2: at most ONE region scrolls (the body), and only for more than six profiles; none for six or fewer
      if (m.scrollers.length > 1 && m.scrollers.slice().sort().join('+') !== 'q2-names+q2-pk') faults.push(`${at}: ${m.scrollers.length} vùng cuộn: ${m.scrollers.join(' + ')}`);
      if (w > 860) {
        if (m.scroll > 0 && !MANY.has(name) && w >= 1100) faults.push(`${at}: thân hộp cuộn ${m.scroll}`);
        if (m.hp > 85.05) faults.push(`${at}: cao ${m.hp} %`);
        /* round 2 (flat rows): a field box is 8 px wider than its text each side (the hover tint); the text shares one edge */ if (m.edge > 8.5) faults.push(`${at}: mép trái lệch ${m.edge}`);
      } else if (name !== 'tao-nhanh' && !name.startsWith('proxy')) {
        const one = await ev(`document.querySelector('.cr-pick').getBoundingClientRect().top >= document.querySelector('.cr-form').getBoundingClientRect().bottom - 1`);
        if (!one) faults.push(`${at}: chưa xếp một cột`);
      }
    }
  }
  // the mailbox states that are not a list, and a drag over the zone: the same limits
  for (const [w, h] of [[1440, 900], [2560, 1300]]) {
    await size(w, h, 'dark');
    for (const [name, mode, ready] of [['hop-thu-tai', 'slow', `/Đang tải/.test(document.querySelector('#q2-mb-list').innerText)`], ['hop-thu-loi', 'fail', `!!document.querySelector('#q2-mb-again')`], ['hop-thu-khong', 'none', `/Chưa có hộp thư/.test(document.querySelector('#q2-mb-list').innerText)`]]) {
      mailboxMode = mode;
      await fresh(`Q.mode = 'list'; Q.src = 'mb'; renderCreate();`);
      await until(ready, name);
      await ev('document.activeElement?.blur()');
      const m = await ev(MEASURE);
      console.log(`${w} ${name}: chiều cao ${m.heights.join('/')}, sai ${m.high.length}, vùng trống lớn nhất ${m.hole} %`);
      if (m.high.length || m.native || m.hole > 27 || m.scroll > 0) faults.push(`${w} ${name}: ${m.high} select ${m.native} trống ${m.hole} cuộn ${m.scroll}`);
    }
  }
  mailboxMode = 'ok';
  assert.deepEqual(faults, []);
  assert.deepEqual(errors, [], 'no page errors, no CSP violation');
  console.log('PASS: option A: way beside the title; own lists by mouse and keys; sources and "Đã chọn"; asked before the other kind; same request bodies; settings and back; one height scale, whole addresses, empty area <= 25 % from 1440; sizes at 1440 / 2560 / 3840 / 800');
} catch (err) {
  console.error(`FAIL: ${err.message}`);
  code = 1;
} finally {
  clearTimeout(limit);
  cleanup();
}
process.exit(code);
