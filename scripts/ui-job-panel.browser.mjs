#!/usr/bin/env node
// The job popup (floating, bottom right, folds into a bubble) and "Khôi phục" of many (owner 2026-12-05: «bị vỡ UI khi khôi phục»): the panel is docked at the bottom of the
// window on the page's full width (24 px margins), a 48 px strip, one scroller of 35 % of the window at most, and the page's
// bottom padding follows it (--dock-h) so the last rows of the table are never under it; a finished row is a quiet check; the restore bar restores the ticked rows of "Đã xóa" in one job, refuses when there are too few free slots, and
// says "Mất đăng nhập, vẫn khôi phục?" once. Fake data only; nothing reaches AdsPower.
//   node scripts/ui-job-panel.browser.mjs [--shots <dir>]    (default out/ui-redesign/after-29)    exit 0 pass, 1 fail, 2 no Chrome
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
const gone = [1, 2, 3].map((i) => ({ id: `s${i}`, no: String(40 + i), name: `xoa${i}@example.com`, copy: false }));
const profiles = Array.from({ length: 40 }, (_, i) => ({ id: `p${i + 1}`, no: String(7 + i), name: i === 0 ? 'an@example.com' : `acc${i}@example.com`, remark: '', groupId: '0', groupName: '', ip: '', country: 'VN', lastOpen: null, created: 1, proxy: { soft: 'other', type: 'http', host: `192.0.2.${i + 1}`, port: '80', auth: false }, tags: [], isTest: false, email: i === 0 ? 'an@example.com' : `acc${i}@example.com`, linked: i === 0, login: {}, gate: null, score: null }));
let used = 8;
const vault = () => ({
  accounts: [
    { email: 'an@example.com', isTest: false, addedAt: 1, status: 'active', profile: { id: 'p1', no: '7', name: 'an@example.com', groupName: '', open: false }, nameMismatch: false, proxy: null, bundle: null, fidelity: null, gate: null, score: null, login: {}, mailbox: null },
  ],
  // the bin: profiles no email claims (what the owner meets most): their name is the bin record's `name`, the bundle with data
  // (cache) or without decides "Mất đăng nhập"
  unlinked: gone.map((g, i) => ({ status: 'stored', isTest: false, profile: { id: g.id, no: g.no, name: g.name, groupName: 'Claude' }, daysLeft: 20 - i * 6, deletedAt: Date.now() - 864e5 * 10, bundle: g.copy ? { file: `${g.id}.json`, cache: { mb: 1, files: 3 } } : null, fidelity: null, gate: null, score: null })), proxies: [], removed: [], limit: 10, used, limitStated: 10, limitSource: 'default', limitMax: 10000, mail: { configured: true, mailboxes: 0 }, warnDays: 5, recycleDays: 30, proxyLimit: 1, graceDays: 7,
});
const posted = [];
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
      return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot: snapshot(), jobs: [], sites: [], config: { mail: false, proxyEdit: true, testPrefix: 'TEST-', headlessDefault: true, planLimit: 10, planLimitStated: 10, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [] } })}\n\n`);
    }
    if (url.pathname === '/api/vault') return json(res, 200, { vault: vault(), stale: false, age: 0, error: false });
    if (url.pathname === '/api/proxy-book') return json(res, 200, { on: false });
    if (url.pathname === '/api/actions/restore-bin') {
      let b = '';
      for await (const c of req) b += c;
      posted.push(JSON.parse(b));
      return json(res, 202, { job: { id: 'j-restore', kind: 'restore', title: 'Khôi phục từ thùng rác', status: 'queued', items: [], createdAt: Date.now(), claims: [] } });
    }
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-jobpanel-'));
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

  const job = (n, statuses = null, running = false) => ({
    id: `j${n}-${Math.random().toString(16).slice(2, 6)}`, kind: 'restore', title: `Khôi phục từ thùng rác · ${n} profile`, lane: 'quick', status: running ? 'running' : 'done', createdAt: Date.now() - 12_000, startedAt: Date.now() - 12_000, endedAt: running ? null : Date.now() - 1000, claims: [],
    items: Array.from({ length: n }, (_, i) => {
      const st = running ? (i < Math.ceil(n / 3) ? 'done' : i === Math.ceil(n / 3) ? 'working' : 'pending') : statuses?.[i % statuses.length] ?? 'done';
      const detail = { done: i % 2 ? 'Đã khôi phục · mất đăng nhập' : 'Đã khôi phục', error: i % 2 ? 'Hết chỗ' : 'Không còn trong thùng rác', unknown: 'Chưa rõ: Làm mới', working: 'khôi phục' }[st] ?? '';
      return { key: `k${i}`, label: `#${100 + i} xoa${i}@example.com`, status: st, detail };
    }),
  });
  const show = (j) => ev(`(() => { const j = ${JSON.stringify(j)}; S.jobs.clear(); S.jobs.set(j.id, j); S.viewJob = j.id; S.follow = true; S.trayHiddenAt = 0; S.trayFoldedFor = j.id; S.trayOpen = true; renderActivity(); return true; })()`);
  const geom = () => ev(`(() => {
    const t = document.querySelector('#tray').getBoundingClientRect();
    const rows = [...document.querySelectorAll('#rows tr[data-row]')];
    const last = rows.at(-1)?.getBoundingClientRect();
    const item = document.querySelector('#tray .item');
    const scrollers = [...document.querySelectorAll('#tray *')].filter((e) => { const o = getComputedStyle(e).overflowY; return (o === 'auto' || o === 'scroll') && e.scrollHeight > e.clientHeight + 1; }).length;
    return { top: Math.round(t.top), h: Math.round(t.height), w: Math.round(t.width), left: Math.round(t.left), right: Math.round(document.documentElement.clientWidth - t.right), header: Math.round(document.querySelector('#tray .job-strip').getBoundingClientRect().height),
      body: Math.round(document.querySelector('#tray-panel').getBoundingClientRect().height), rowH: item ? Math.round(item.getBoundingClientRect().height) : 0, items: document.querySelectorAll('#tray .item').length,
      lastBottom: last ? Math.round(last.bottom) : 0, dock: getComputedStyle(document.documentElement).getPropertyValue('--dock-h').trim(), padBottom: parseFloat(getComputedStyle(document.querySelector('#main')).paddingBottom), scrollers,
      atEnd: Math.abs(scrollY + innerHeight - document.documentElement.scrollHeight) < 2 }; })()`);
  const toEnd = async () => { await ev(`window.scrollTo(0, document.documentElement.scrollHeight)`); await sleep(160); };
  const VH = 900;

  const rowsTop = () => ev(`document.querySelector('#rows tr[data-row]').getBoundingClientRect().top + scrollY`);
  const closed = await geom();
  assert.equal(closed.dock, '0px', 'no popup: no dock padding');
  assert.equal(closed.padBottom, 96, 'the page padding does not depend on a job');
  const still = await rowsTop();
  for (const [name, n, st, running] of [['1-dang-chay', 1, null, true], ['1-xong', 1, null, false], ['3-lan', 3, ['done', 'error', 'unknown'], false], ['50-dang-chay', 50, null, true], ['50-xong', 50, null, false], ['50-lan', 50, ['done', 'error', 'unknown', 'done'], false]]) {
    await show(job(n, st, running));
    await sleep(160);
    const g = await geom();
    console.log(`  ${name}: popup ${g.h} px (header ${g.header}, body ${g.body}), ${g.items} rows of ${g.rowH} px, right ${g.right}, bottom gap ${VH - g.top - g.h}`);
    assert.equal(await rowsTop(), still, `${name}: the table did not move`);
    assert.ok(g.padBottom >= Math.max(96, g.h + 48), `${name}: the page keeps room under the popup, at its bottom only (${g.padBottom})`);
    assert.ok(g.header >= 42 && g.header <= 48, `${name}: the header is one line of about 44 px (${g.header})`);
    assert.ok(g.h <= VH * 0.6 + 2, `${name}: the popup is at most 60 % of the window (${g.h})`);
    assert.ok(g.right === 24 && VH - g.top - g.h === 24, `${name}: 24 px from the right and the bottom (${g.right}/${VH - g.top - g.h})`);
    assert.ok(g.w >= 380 && g.w <= 420, `${name}: 380-420 px wide (${g.w})`);
    if (g.items) assert.ok(g.rowH >= 38 && g.rowH <= 46, `${name}: one line per profile (${g.rowH})`);
    assert.ok(g.scrollers <= 1, `${name}: one scroller inside the popup (${g.scrollers})`);
    assert.equal(await ev(`document.querySelectorAll('#activity .job-bar .pill').length`), 0, `${name}: no second status in the bar`);
    // a finished row has no word of its own: a quiet check; only a row that is not a success has a pill
    const done = await ev(`document.querySelectorAll('#tray .item .item-ok').length`);
    const pills = await ev(`[...document.querySelectorAll('#tray .item .pill')].map((p) => p.textContent.trim())`);
    assert.ok(!pills.includes('Xong'), `${name}: no "Xong" on a row`);
    assert.equal(done + pills.length, n, `${name}: every row says its outcome once (${done} checks + ${pills.length} pills)`);
    assert.equal(await ev(`document.querySelector('#tray').innerText.includes('Không rõ')`), false, `${name}: one word for unknown`);
    assert.equal(await ev(`[...document.querySelectorAll('#tray .item')].filter((i) => (i.innerText.match(/Chưa rõ/g) ?? []).length > 1).length`), 0, `${name}: "Chưa rõ" once per row`);
    await shot(`popup-${name}`);
  }
  // folded: a round bubble 52 px at the bottom right with the count (a ring), nothing else on the page moves
  await show(job(50, null, true));
  await ev(`setTray(false)`);
  await sleep(200);
  const bub = await ev(`(() => { const b = document.querySelector('#tray-bubble').getBoundingClientRect(); return { hidden: document.querySelector('#tray-bubble').hidden, trayHidden: document.querySelector('#tray').hidden, w: Math.round(b.width), right: Math.round(document.documentElement.clientWidth - b.right), bottom: Math.round(innerHeight - b.bottom), text: document.querySelector('#tray-bubble').innerText.trim(), ring: !!document.querySelector('#tray-bubble .ring-fg'), label: document.querySelector('#tray-bubble').getAttribute('aria-label') }; })()`);
  console.log(`  bubble: ${JSON.stringify(bub)}`);
  assert.ok(!bub.hidden && bub.trayHidden, 'folded: the bubble, not the popup');
  assert.ok(bub.w >= 48 && bub.w <= 56 && bub.right === 24 && bub.bottom === 24, 'a 48-56 px bubble 24 px from the edges');
  assert.match(bub.text, /^\d+\/50$/, 'the count in it');
  assert.ok(bub.ring, 'a progress ring');
  assert.equal(await rowsTop(), still, 'the table did not move');
  await shot('popup-bubble');
  await ev(`document.querySelector('#tray-bubble').click()`);
  await sleep(150);
  assert.equal(await ev(`document.querySelector('#tray').hidden`), false, 'the bubble opens the popup');
  // Esc folds it again; a dialog on the screen folds it too and gives it back
  await ev(`document.querySelector('#btn-tray-close').focus()`);
  await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(150);
  assert.equal(await ev(`document.querySelector('#tray').hidden`), true, 'Esc folds it');
  await ev(`setTray(true)`);
  await ev(`document.querySelector('#dlg').showModal()`);
  await sleep(150);
  assert.equal(await ev(`[document.querySelector('#tray').hidden, document.querySelector('#tray-bubble').hidden]`).then(String), 'true,false', 'a dialog folds the popup into the bubble');
  await ev(`document.querySelector('#dlg').close()`);
  await sleep(150);
  assert.equal(await ev(`document.querySelector('#tray').hidden`), false, 'the dialog closed: the popup is back');
  assert.equal(await ev(`document.querySelector('#tray-live').getAttribute('aria-live')`), 'polite');
  // a bad end stays (the bubble carries a dot), a good end goes
  await show(job(3, ['done', 'error', 'unknown'], false));
  await ev(`setTray(false)`);
  assert.equal(await ev(`!!document.querySelector('#tray-bubble .bb-dot')`), true, 'something needs the owner: a dot');
  await shot('popup-bubble-attention');
  await show(job(2));
  await ev(`setTray(true)`);
  assert.equal(await ev(`document.querySelector('#log-panel > summary').textContent`), 'Nhật ký');
  assert.equal(await ev(`document.querySelectorAll('#tray [data-cancel]').length`), 0, 'nothing to cancel when done');
  // after a success the panel folds by itself; a failure stays open
  await show(job(1));
  await ev(`(() => { S.trayFoldedFor = null; renderTray(); return true; })()`);
  await sleep(4400);
  assert.equal(await ev(`S.trayOpen`), false, 'a successful job folds to the bubble');
  await show(job(3, ['done', 'error']));
  await ev(`(() => { S.trayFoldedFor = null; S.trayOpen = true; renderTray(); return true; })()`);
  await sleep(4400);
  assert.equal(await ev(`S.trayOpen`), true, 'a job with a failure stays open');
  await ev(`S.jobs.clear(); renderActivity(); window.scrollTo(0, 0)`);
  await sleep(150);
  assert.equal((await geom()).dock, '0px', 'the popup gone: nothing is docked');

  // rows read from the file after a restart carry a quiet age mark until the first real read lands
  await ev(`S.snap.fromDisk = true; S.snap.profilesAt = Date.now() - 12 * 60000; renderNotices(); true`);
  assert.match(await ev(`document.querySelector('#notices .age-mark')?.textContent ?? ''`), /Cũ · 12 phút trước/, 'served from disk: the age is said');
  await shot('dong-tu-dia');
  await ev(`delete S.snap.fromDisk; S.snap.profilesAt = Date.now(); renderNotices(); true`);
  assert.equal(await ev(`document.querySelectorAll('#notices .age-mark').length`), 0, 'a live read: no mark');

  // restore many: the "Đã xóa" list, ticked rows, one bar
  await ev(`S.filter = 'stored'; S.selected.clear(); renderRows(); true`);
  const keys = await ev(`allRows().filter((r) => r.kind === 'stored').map((r) => r.key)`);
  assert.equal(keys.length, 3);
  // the name is on the row (it used to be squeezed to nothing by the marks), the marks stand under it
  const names = await ev(`[...document.querySelectorAll('#rows tr[data-row] .name-line .name')].map((b) => [b.textContent, Math.round(b.getBoundingClientRect().width)])`);
  assert.deepEqual(names.map((x) => x[0]).sort(), gone.map((g) => g.name).sort(), 'the list shows the name of each deleted profile');
  assert.ok(names.every((x) => x[1] > 100), `each name has room (${JSON.stringify(names)})`);
  assert.equal(await ev(`document.querySelectorAll('#rows [data-row-act="restore"]').length`), 3, 'nothing ticked: each row has its own Khôi phục');
  await ev(`S.selected = new Set(${JSON.stringify(keys)}); renderRows(); true`);
  assert.equal(await ev(`document.querySelectorAll('#rows [data-row-act="restore"]').length`), 0, 'rows ticked: the row buttons step aside');
  assert.equal(await ev(`document.querySelector('[data-bulk="restore"]').textContent`), 'Khôi phục 3');
  assert.equal(await ev(`document.querySelector('[data-bulk="restore"]').disabled`), true, 'ticked > free slots: refused up front');
  assert.equal(await ev(`document.querySelector('#bulk .bulk-note').textContent`), 'Chỉ còn 2 chỗ trống', 'the reason stands next to the button');
  assert.match(await ev(`document.querySelector('#rows').innerText`), /Mất đăng nhập/, 'the row says it');
  assert.equal(await ev(`(() => { const r = document.querySelector('#rows tr[data-row]').getBoundingClientRect(); return Math.round(r.height); })()`) <= 64, true, 'a two-line row stays under 64 px');
  await shot('xoa-3-het-cho');
  used = 6;
  await ev(`loadVault().then(() => true)`);
  await until(`!document.querySelector('[data-bulk="restore"]').disabled`, 'enough slots');
  assert.equal(await ev(`document.querySelectorAll('#bulk .bulk-note').length`), 0, 'enough slots: no reason shown');
  await shot('xoa-3-chon');
  // the one test: only a saved copy WITH the browser data counts; cookies alone do not
  assert.deepEqual(await ev(`[willCopyBack({ bundle: null }), willCopyBack({ bundle: { file: 'a.json', cache: null } }), willCopyBack({ bundle: { file: 'a.json', cache: { mb: 1 } } })]`), [false, false, true]);
  await ev(`document.querySelector('[data-bulk="restore"]').click()`);
  await until(`!!document.querySelector('dialog[open]')`, 'confirm dialog');
  const dialogText = await ev(`document.querySelector('dialog[open]').innerText`);
  assert.match(dialogText, /Mất đăng nhập, vẫn khôi phục\?/, 'said once, before');
  assert.ok(!/đăng nhập lại sau|không lưu dữ liệu/.test(dialogText), 'no second explanatory line');
  assert.ok(await ev(`[...document.querySelectorAll('dialog[open] .note')].every((n) => n.innerText.trim().split(/\\s+/).length <= 6)`), 'six words at most');
  await shot('xoa-3-xac-nhan');
  await ev(`document.querySelector('dialog[open] .btn-primary, dialog[open] [data-confirm]')?.click()`);
  await until('true', 'posted');
  await sleep(500);
  assert.equal(posted.length, 1, 'one job for all (and no second request)');
  assert.deepEqual(posted[0].profileIds.sort(), ['s1', 's2', 's3']);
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
