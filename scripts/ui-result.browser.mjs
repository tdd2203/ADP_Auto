#!/usr/bin/env node
// "Kết quả tạo profile" in a real headless Chrome with invented jobs of 1, 10 and 100 profiles and one running at 7/50
// (no profile is made, nothing reaches AdsPower): one line per profile with trouble first, a count of zero not said,
// "Thử lại" posted once and its row replaced, tab "Thông số" (shared values once, the rest a table, "Không có thông
// số"), the dialog itself never scrolls, at 800 / 1440 / 2000 / 2560 / 3840 light and dark. Not part of `npm test`.
//   node scripts/ui-result.browser.mjs [--shots <dir>]     exit 0 pass, 1 fail, 2 no Chrome (CHROME_BIN overrides)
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
const SHOTS = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!CHROME) {
  console.log('SKIP: no Chrome on this machine');
  process.exit(2);
}

// ---- invented runs ----
const now = Date.now();
function run(id, n, { running = null } = {}) {
  const items = Array.from({ length: n }, (_, i) => {
    const key = i % 3 ? `k${i}` : `blank:run:${i}`; // every third profile has no name
    const base = { key, label: `Profile ${i + 1}`, status: 'done', detail: 'kiểm tra đạt 26/26', info: { name: i % 3 ? `shop.an${i}@example.com` : '', no: String(1000 + i), proxy: { id: String(1 + (i % 40)), country: 'VN' }, score: 93.3, why: '' } };
    if (running != null) {
      if (i === running) return { key, label: base.label, status: 'checking', detail: '', info: { proxy: base.info.proxy } };
      if (i > running) return { key, label: base.label, status: 'pending', detail: '' };
      return base;
    }
    if (n >= 10 && i === 4) return { ...base, status: 'error', detail: 'Thiếu 1 proxy trống. Thêm proxy rồi tạo lại.', info: { why: 'Thiếu proxy trống', retry: true } };
    if (n >= 10 && i === 7) return { ...base, status: 'gate-failed', detail: 'Không đạt kiểm tra (25/26)', info: { ...base.info, score: 71, why: 'Không đạt kiểm tra', retry: true } };
    if (n >= 10 && i === 2) return { ...base, status: 'warn', info: { ...base.info, why: 'Chưa lưu đủ' } };
    return base;
  });
  return { id, kind: 'create', lane: 'long', title: `Tạo ${n} profile`, status: running != null ? 'running' : 'done', createdAt: now, startedAt: now, endedAt: running != null ? null : now, items };
}
const RUNS = { one: run('one', 1), ten: run('ten', 10), many: run('many', 100), live: run('live', 50, { running: 7 }), old: run('old', 3) };
const KEYS = [['kernel_version', 'Phiên bản Chrome'], ['host_os', 'Hệ điều hành'], ['hardware_preset', 'Máy'], ['webrtc', 'WebRTC'], ['canvas', 'Canvas'], ['webgl', 'WebGL'], ['audio', 'Âm thanh'], ['fonts', 'Phông chữ'], ['languages', 'Ngôn ngữ'], ['timezone', 'Múi giờ'], ['launch_args', 'Tham số khởi chạy'], ['proxy', 'Proxy'], ['screen', 'Màn hình'], ['dpr', 'Tỉ lệ điểm ảnh']];
const sent = (i) => KEYS.map(([key, label]) => ({
  key, group: 'g', label, state: 'fixed',
  value: key === 'proxy' ? `#${1 + (i % 40)}` : key === 'screen' ? ['1920x1080', '2560x1440'][i % 2] : key === 'hardware_preset' ? ['Mac Studio', 'MacBook Pro'][i % 3 ? 0 : 1] : key === 'launch_args' ? '--window-size=1440,900 --force-device-scale-factor=2' : 'Bật',
}));
const appliedOf = (id) => (id === 'old' ? null : Object.fromEntries((RUNS[id]?.items ?? [{ key: 'k4' }]).filter((x) => x.info?.no).map((x, i) => [x.key, sent(i)])));

const posted = [];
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
  console.error('FAIL: over 90 s');
  cleanup();
  process.exit(1);
}, 90_000);
const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };

let code = 0;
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
      sse.add(res);
      req.on('close', () => sse.delete(res));
      const snapshot = { api: { up: true, port: 50325 }, profiles: [], groups: [], openIds: [], busy: {}, profilesAt: now };
      return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot, jobs: Object.values(RUNS), sites: [], config: { mail: true, testPrefix: 'TEST-', planLimit: 200, maxCreate: 100, maxTabs: 20, startTabs: [], warnDays: 5 } })}\n\n`);
    }
    if (url.pathname === '/api/vault') return json(res, 200, { vault: { accounts: [], unlinked: [], proxies: [], proxyLimit: 1, limit: 200, used: 0, mail: { configured: true, mailboxes: 0 }, warnDays: 5 } });
    const m = url.pathname.match(/^\/api\/jobs\/(\w+)\/applied$/);
    if (m) return json(res, 200, { applied: appliedOf(m[1]) });
    if (url.pathname === '/api/actions/retry-create') {
      let s = '';
      for await (const c of req) s += c;
      const body = JSON.parse(s);
      posted.push(body);
      return json(res, 202, { job: { id: 'again', kind: 'create', lane: 'long', title: 'Tạo lại 1 profile', status: 'done', createdAt: now, items: [{ key: body.key, label: 'x', status: 'done', detail: '', info: { name: 'thu.lai@example.com', no: '2001', proxy: { id: '9', country: 'VN' }, score: 95, why: '' } }] } });
    }
    return json(res, 404, { error: 'fake: no such api' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = 9300 + Math.floor(Math.random() * 600);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-result-'));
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
    for (let i = 0; i < 80; i++) { if (await ev(expr).catch(() => false)) return; await sleep(50); }
    throw new Error(`timed out: ${what}`);
  };
  await send('Runtime.enable');
  const size = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await size(1440, 900);
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await until('typeof S !== "undefined" && S.jobs.size === 5', 'page loaded');

  const open = async (job, tab = 'rows') => {
    await ev(`(() => { if (document.querySelector('#dlg').open) document.querySelector('#dlg').close(); RES.retry.clear(); RES.applied.clear(); RES.asked.clear(); progressDialog('${job}'); })()`);
    if (tab === 'params') {
      await ev(`document.querySelector('[data-rs-tab="params"]').click()`);
      await until(`!document.querySelector('.rs-body .skeleton')`, `params of ${job}`);
    }
    await sleep(80);
  };
  const FIT = `(() => { const d = document.querySelector('#dlg'); const b = d.querySelector('.dlg-body'); const r = d.getBoundingClientRect(); const list = d.querySelector('.rs-body');
    const hs = [...d.querySelectorAll('.rs-t tbody tr')].map((x) => Math.round(x.getBoundingClientRect().height));
    return { w: Math.round(r.width / innerWidth * 100), h: Math.round(r.height / innerHeight * 100), dlg: d.scrollHeight - d.clientHeight, body: b.scrollHeight - b.clientHeight, inside: r.bottom <= innerHeight + 1,
      oneLine: !hs.length || Math.max(...hs) - Math.min(...hs) <= 2, rows: hs.length, sideways: list.scrollWidth - list.clientWidth, tab: list.dataset.tab }; })()`;
  const title = `document.querySelector('#dlg-title').textContent`;
  const summary = `[...document.querySelectorAll('.rs-sum span')].map((x) => x.textContent).join(' · ')`;

  await open('one');
  assert.equal(await ev(`${title} + '|' + ${summary} + '|' + document.querySelectorAll('.rs-t tbody tr').length`), 'Đã tạo profile|1 đạt|1');
  await open('ten');
  assert.equal(await ev(summary), '7 đạt · 1 cần xem · 2 lỗi', 'zero counts are not said');
  assert.deepEqual(await ev(`[...document.querySelectorAll('.rs-t tbody tr')].slice(0, 3).map((x) => x.querySelector('.rs-state .pill').textContent.trim() + (x.querySelector('[data-rs-retry]') ? ' +' : ''))`), ['Thiếu proxy trống +', 'Không đạt kiểm tra +', 'Chưa lưu đủ']);
  await open('live');
  assert.equal(await ev(`${title} + '|' + !document.querySelector('#progress progress').hidden + '|' + !!document.querySelector('#progress [data-cancel]')`), 'Đang tạo profile|true|true');
  await open('many');
  assert.equal(await ev(`document.querySelectorAll('.rs-t tbody tr').length + '|' + (document.querySelector('.rs-body').scrollHeight > document.querySelector('.rs-body').clientHeight)`), '100|true');

  // Thông số: shared values once, differing ones a table; one profile: all shared; a run no longer held: said.
  await open('ten');
  assert.equal(await ev(`[...document.querySelectorAll('.rs-t tbody tr .rs-name')].filter((x) => x.querySelector('.sr-only') && x.querySelector('.sr-only').textContent === x.textContent).length + '|' + /không tên/.test(document.querySelector('#dlg').textContent)`), '4|false', 'an unnamed profile: nothing to see, never "không tên"');
  assert.deepEqual(await ev(`[...document.querySelectorAll('.rs-t [data-rs-retry]')].map((b) => b.getAttribute('aria-label'))`), ['Thử lại dòng 5', 'Thử lại profile 1007'], 'each button names its row: its number, else its place in the run');
  assert.ok(await ev(`[...document.querySelectorAll('.rs-name .sr-only')].every((x) => /^Profile \\d+$/.test(x.textContent) && x.getBoundingClientRect().width <= 1)`), 'the unnamed rows are named for a screen reader only');
  await open('ten', 'params');
  assert.deepEqual(await ev(`[...document.querySelectorAll('.rs-d thead th')].map((x) => x.textContent)`), ['Profile', 'Máy', 'Proxy', 'Màn hình']);
  assert.equal(await ev(`document.querySelectorAll('.rs-same > div').length + '|' + document.querySelector('.rs-h').textContent`), '11|Chung cho cả lượt');
  await open('one', 'params');
  assert.equal(await ev(`document.querySelectorAll('.rs-same > div').length + '|' + !!document.querySelector('.rs-d')`), '14|false');
  await open('old', 'params');
  assert.equal(await ev(`document.querySelector('.rs-body').textContent.trim()`), 'Không có thông số');

  const lines = [];
  for (const [w, h] of [[800, 900], [1440, 900], [2000, 1100], [2560, 1300], [3840, 2000]]) {
    await size(w, h);
    for (const theme of ['light', 'dark']) {
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
      for (const [job, tab] of [['one', 'rows'], ['ten', 'rows'], ['many', 'rows'], ['live', 'rows'], ['ten', 'params'], ['many', 'params']]) {
        await open(job, tab);
        const f = await ev(FIT);
        const tag = `${w} ${theme} ${job} ${tab}`;
        assert.ok(f.dlg <= 0 && f.body <= 0 && f.inside, `${tag}: the dialog does not scroll (${f.dlg}, ${f.body}, ${f.inside})`);
        assert.ok(f.oneLine, `${tag}: one line per profile (${await ev(`[...document.querySelectorAll('.rs-t tbody tr')].map((x) => Math.round(x.getBoundingClientRect().height) + ':' + [...x.cells].map((c) => Math.round(c.getBoundingClientRect().height) + ' ' + c.textContent.trim().slice(0, 12)).join(',')).slice(0, 4).join(' / ')`)})`);
        if (tab === 'rows') assert.ok(f.sideways <= 0, `${tag}: no sideways scroll (${f.sideways})`);
        if (theme === 'light') lines.push(`${w} ${job} ${tab}: rộng ${f.w} % cao ${f.h} %`);
        if (SHOTS && (w === 1440 || w === 2560 || (w === 800 && theme === 'light'))) fs.writeFileSync(path.join(SHOTS, `${tab}-${job}-${w}-${theme}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
      }
    }
  }
  console.log(lines.join('\n'));

  // Thử lại: posted once with the row's job and key; its row is replaced and the counts follow.
  await size(1440, 900);
  await open('ten');
  await ev(`(() => { const b = document.querySelector('[data-rs-retry="k4"]'); b.click(); b.click(); })()`);
  await until(`${summary} === '8 đạt · 1 cần xem · 1 lỗi'`, 'retried row replaced');
  assert.deepEqual(posted, [{ jobId: 'ten', key: 'k4' }]);

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS: kết quả 1 / 10 / 100 / 7 of 50, trouble first, zero counts hidden, Thử lại once, Thông số shared + table + none; the dialog never scrolls at 800-3840 light and dark');
} catch (err) {
  console.error(`FAIL: ${err.message}`);
  code = 1;
} finally {
  clearTimeout(limit);
  cleanup();
}
process.exit(code);
