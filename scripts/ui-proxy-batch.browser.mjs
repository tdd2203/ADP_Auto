#!/usr/bin/env node
// Proxies for many things at once, in a real headless Chrome: "Tạo profile" (one choice for the whole request), the
// table's "Đổi proxy" for ticked profiles, and Cài đặt › Proxy (tag many, tag a whole paste). Behind the page: the
// real adapter (src/ui/proxy-book-ui.js, proxy-batch.js), a real JobManager and the REAL proxy back end over a fake
// CLI with invented data (example.com, 198.51.100.x). Nothing reaches AdsPower.
// Not part of `npm test` (it starts Chrome). Hard limit 90 s; Chrome and the server are always closed.
//   node scripts/ui-proxy-batch.browser.mjs [--shots <dir>]        exit 0 pass, 1 fail, 2 no Chrome
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AdsCliError, AdsPower, ProxyHolds } from '../src/browser/adspower/index.js';
import { digest, ofProxy } from '../src/browser/adspower/proxy-country.js';
import { createProxyBookUi, bookError } from '../src/ui/proxy-book-ui.js';
import { errorReply } from '../src/ui/error-reply.js';
import { sendJson } from '../src/ui/wire.js';
import { readJson } from '../src/ui/read-json.js';
import { JobManager } from '../src/ui/jobs.js';
import { publicProfile } from '../src/ui/monitor.js';

const PUB = process.env.UI_PUBLIC ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'public');
const CHROME = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TOKEN = 'tok-' + Math.random().toString(16).slice(2);
const PASS = 'FAKEPw5521xq';
const SHOTS = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!CHROME) {
  console.log('SKIP: no Chrome on this machine');
  process.exit(2);
}

// ---- invented world: 6 profiles on 6 proxies, 10 free ones ---------------------------------------------------------
const NAMES = ['an', 'binh', 'chi', 'dung', 'giang', 'hoa'];
const proxies = Array.from({ length: 16 }, (_, i) => ({ proxy_id: String(i + 1), type: i % 3 ? 'http' : 'socks5', host: `198.51.100.${10 + i}`, port: '8000', user: `user${i + 1}`, password: `${PASS}-${i + 1}`, remark: i === 6 ? 'Văn phòng' : '', profile_count: '0', proxy_tags: [], country: i === 7 ? 'US' : 'VN' }));
const configOf = (p) => ({ proxy_soft: 'other', proxy_type: p.type, proxy_host: p.host, proxy_port: p.port, proxy_user: p.user, proxy_password: p.password });
const profiles = NAMES.map((n, i) => ({ profile_id: `p${i + 1}`, profile_no: String(i + 7), name: `${n}.nguyen@example.com`, ip_country: 'vn', group_id: '0', user_proxy_config: configOf(proxies[i]) }));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-batch-world-'));
let failUpdate = 'p3';

class FakeAds extends AdsPower {
  constructor() {
    super({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', port: 53999, minGapMs: 0, slowGapMs: 0, testProxyIds: ['99'], kernelBuild: () => '155.0.8059.40',
      proxyCountryFile: path.join(tmp, 'country.json'), proxyMetaFile: path.join(tmp, 'meta.json'), kernelSettingsFile: path.join(tmp, 's.json'), kernelLedgerFile: path.join(tmp, 'l.jsonl'), newProfileSettingsFile: path.join(tmp, 'n.json'),
      proxyHolds: new ProxyHolds(), resolveHost: async () => [{ address: '192.0.2.10', family: 4 }] });
    fs.writeFileSync(this.cfg.proxyCountryFile, JSON.stringify({ proxies: Object.fromEntries(proxies.map((p) => [p.proxy_id, { country: p.country, measuredAt: new Date().toISOString(), endpoint: digest(ofProxy(p)) }])) }));
    const tagged = (ids, tag) => ids.map((id) => [String(id), { endpoint: digest(ofProxy(proxies[id - 1])), tags: [tag] }]);
    fs.writeFileSync(this.cfg.proxyMetaFile, JSON.stringify({ proxies: Object.fromEntries([...tagged([7, 9, 10], 'mobile'), ...tagged([11, 12, 13, 14, 15, 16], 'dân cư')]) }));
  }
  async assertAccount(a) { return a; }
  async call(command, params) {
    if (command === 'get-proxy-list') return { list: structuredClone(proxies) };
    if (command === 'get-browser-list') return { list: structuredClone(params?.profile_id ? profiles.filter((p) => [].concat(params.profile_id).includes(p.profile_id)) : profiles) };
    if (command === 'get-browser-active') { await sleep(40); return { status: 'Inactive' }; }
    if (command === 'update-browser') {
      if (params.profile_id === failUpdate) throw new AdsCliError('update-browser', 'refused');
      const target = profiles.find((p) => p.profile_id === params.profile_id);
      if (params.proxyid) target.user_proxy_config = configOf(proxies.find((p) => p.proxy_id === params.proxyid));
      return {};
    }
    if (command === 'create-proxy') {
      const [body] = params;
      const proxy_id = String(proxies.length + 1);
      proxies.push({ proxy_id, ...body, remark: '', profile_count: '0', proxy_tags: [] });
      return { proxy_id: [proxy_id] };
    }
    return {};
  }
}

const ads = new FakeAds();
const hub = { clients: new Set(), send(type, data) { for (const c of this.clients) c.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); } };
const jobs = new JobManager({ hub, state: { jobs: [] }, persist() {} });
const open = new Set(['p2']);
const listed = () => profiles.map((p) => ({ ...publicProfile(p), email: p.name, linked: true, login: {}, gate: null, score: null, lastOpen: null, created: Date.now() }));
const snapshot = () => ({ api: { up: true, port: 50325 }, profiles: listed(), groups: [], openIds: [...open], busy: jobs.busyMap(), profilesAt: Date.now() });
const monitor = { openIds: open, profiles: [], raw: [], groups: [], profile: (id) => listed().find((p) => p.id === id) ?? null, async tick() { hub.send('snapshot', snapshot()); }, publish() { hub.send('snapshot', snapshot()); } };
jobs.onClaimsChange = () => monitor.publish();
const store = { all: () => [], removed: () => [], byProfile: () => null, find: () => null, setProxy() {} };
const ui = createProxyBookUi({ ads, jobs, monitor, store, on: true, rereadMs: [], reachOf: async (p) => (['3', '13'].includes(p.id) ? { ok: false, why: 'x' } : { ok: true, ms: 12 }), measure: async () => {} });
const vault = () => ({
  accounts: profiles.map((p) => ({ email: p.name, status: 'active', profile: { id: p.profile_id, no: Number(p.profile_no), name: p.name }, isTest: false })), unlinked: [],
  proxies: proxies.map((p) => ({ id: p.proxy_id, type: p.type, host: p.host, port: p.port, test: false, used: profiles.filter((x) => x.user_proxy_config.proxy_host === p.host).length, accounts: [], others: [], users: [], removed: [], needsChange: false })),
  proxyLimit: 1, limit: 200, used: 6, limitStated: 200, limitSource: 'default', limitMax: 10000, mail: { configured: true, mailboxes: 0 }, warnDays: 5,
});
const posted = [];
const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/views.js': 'views.js', '/sheet.js': 'sheet.js', '/style.css': 'style.css' };
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };

let server = null;
let chrome = null;
let ws = null;
let dir = null;
function cleanup() {
  try { ws?.close(); } catch {}
  try { chrome?.kill('SIGKILL'); } catch {}
  for (const c of hub.clients) try { c.end(); } catch {}
  try { server?.close(); } catch {}
  for (const d of [dir, tmp]) try { if (d) fs.rmSync(d, { recursive: true, force: true }); } catch {}
}
const limit = setTimeout(() => { console.error('FAIL: over 90 s'); cleanup(); process.exit(1); }, 90_000);

let code = 0;
const quiet = { warn: console.warn, error: console.error };
const serverLog = [];
console.warn = console.error = (...a) => serverLog.push(a.join(' '));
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
      if ((req.headers['x-ui-token'] ?? url.searchParams.get('token')) !== TOKEN) return sendJson(res, 401, { error: 'token' });
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        hub.clients.add(res);
        req.on('close', () => hub.clients.delete(res));
        return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot: snapshot(), jobs: [], sites: [], config: { mail: true, testPrefix: 'TEST-', headlessDefault: true, planLimit: 200, planLimitStated: 200, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [] } })}\n\n`);
      }
      if (url.pathname.startsWith('/api/proxy-book')) return await ui.handle(req, res, url, { readJson, sendJson });
      if (url.pathname === '/api/vault') return sendJson(res, 200, { vault: vault() });
      if (url.pathname === '/api/proxy-countries') return sendJson(res, 200, { proxies: proxies.map((p) => ({ id: p.proxy_id, country: p.country, reason: null })) });
      if (url.pathname === '/api/mailboxes') return sendJson(res, 200, { mailboxes: [] });
      if (url.pathname === '/api/mail/domains') return sendJson(res, 200, { roots: [{ name: 'example.com', warn: false, subs: [] }] });
      if (url.pathname === '/api/actions/quick-create') {
        posted.push(await readJson(req));
        const job = jobs.create({ kind: 'create', lane: 'quick', title: 'Tạo profile (thử)', items: [{ key: 'x', label: 'x' }], run: async (ctx) => ctx.update('x', 'done') });
        return sendJson(res, 202, { job: jobs.summary(job) });
      }
      return sendJson(res, 404, { error: 'fake: no such api' });
    } catch (err) {
      const r = errorReply(err, { translate: bookError, where: url.pathname });
      return sendJson(res, r.status, r.body);
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = 9300 + Math.floor(Math.random() * 600);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-batch-'));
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
    if (r.result?.exceptionDetails) throw new Error(`${r.result.exceptionDetails.exception?.description ?? 'eval error'}\n  in ${expression.slice(0, 160)}`);
    return r.result?.result?.value;
  };
  const until = async (expr, what) => {
    for (let i = 0; i < 100; i++) { if (await ev(expr).catch(() => false)) return; await sleep(100); }
    throw new Error(`timed out: ${what}`);
  };
  const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
  const put = (sel, value, type = 'input') => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('${type}', { bubbles: true })); })()`);
  const size = async (w, h, theme = 'dark') => {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await sleep(250);
  };
  // Every state is shot and measured at 1440x900 (dark and light) and 2560x1300: dialog height, sideways scroll, words.
  const MEASURE = `(() => { const dlg = document.querySelector('#dlg'); const seen = (e) => e.getClientRects().length > 0;
    const base = dlg.open ? dlg : document.querySelector('#bulk');
    const d = base.getBoundingClientRect(); const body = dlg.open ? dlg.querySelector('.q2-body, .dlg-body') : base;
    const long = [...base.querySelectorAll('button, label > span, .q2-rlab, .q2-lbl, .pw-note, .note, summary, h2, .bulk-count')].filter(seen).filter((e) => !e.closest('.q2-prow, .cr-px, .q2-pxl .q2-rlab, .cr-pk')).map((e) => e.innerText.trim()).filter((t) => t.split(/\\s+/).filter((w) => w !== '·').length > 6);
    return { hp: +(document.querySelector('dialog').matches(':modal') ? d.height / innerHeight * 100 : 0).toFixed(1), w: Math.round(d.width), x: body.scrollWidth - body.clientWidth, scroll: dlg.open ? body.scrollHeight - body.clientHeight : 0, long, numbers: [...base.querySelectorAll('.q2-pname, .cr-px, .pw, .bulk, .q2-det-h')].map((e) => e.innerText).join().match(/#\\d+/g)?.join() ?? '' }; })()`;
  const faults = [];
  const look = async (name) => {
    for (const [w, h, theme] of [[1440, 900, 'dark'], [2560, 1300, 'dark'], [1440, 900, 'light']]) {
      await size(w, h, theme);
      const m = await ev(MEASURE);
      if (theme === 'dark') console.log(`${w} ${name}: rộng ${m.w}, cao ${m.hp} %, cuộn ngang ${m.x}, cuộn dọc ${m.scroll}`);
      if (m.hp > 85.05) faults.push(`${w} ${name}: cao ${m.hp} %`);
      if (m.x > 0) faults.push(`${w} ${name}: cuộn ngang ${m.x}`);
      if (m.scroll > 0 && name !== 'tao-tag-thieu') faults.push(`${w} ${name}: thân cuộn ${m.scroll}`); // round 2: the body is the one region that scrolls, and only with the tag warning of six profiles
      if (m.long.length) faults.push(`${w} ${name}: quá 6 từ: ${m.long.join(' | ')}`);
      if (m.numbers) faults.push(`${w} ${name}: có ${m.numbers}`);
      if (SHOTS) fs.writeFileSync(path.join(SHOTS, `${name}-${w}-${theme}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
    }
    await size(1440, 900);
  };
  await send('Runtime.enable');
  await size(1440, 900);
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await until('typeof S !== "undefined" && !!S.vault && PXB.on === true', 'page loaded, proxy book on');
  const secretOnPage = () => ev(`[document.documentElement.outerHTML, JSON.stringify({ PXB, SET: { ...SET, ticked: [...SET.ticked] }, Q: Q && { ...Q, mb: [...Q.mb] } }), JSON.stringify([...S.jobs.values()]), JSON.stringify(S.snap), location.href, JSON.stringify(localStorage)].join().includes('${PASS}')`);

  // ---- 1. Tạo profile: one choice for the whole request ----
  await ev('quickCreateDialog()');
  await put('#q2-n', '6', 'change');
  assert.equal(await ev(`[...document.querySelectorAll('[data-px-mode]')].map((b) => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')).join() + '|' + document.querySelector('#pw-note').hidden + '|' + document.querySelector('#q2-go').disabled`), 'Tự gán*,Cả lô,Từng profile|true|false', 'no "Dán danh sách" here: the paste box is always there');
  await look('tao-tu-gan');
  await click('[data-px-mode="batch"]'); // round 2: "Cả lô" holds the tag chips; no tag chosen is "Tự gán"
  await click('[data-pw-tag="mobile"]');
  assert.equal(await ev(`document.querySelector('#pw-note').textContent + '|' + document.querySelector('#q2-go').disabled + '|' + document.querySelector('#q2-go').title`), 'Thiếu 3 proxy tag này|true|Thiếu 3 proxy tag này', 'said before anything is made');
  await look('tao-tag-thieu');
  await click('[data-pw-tag="dân cư"]');
  assert.equal(await ev(`document.querySelector('#pw-note').textContent + '|' + document.querySelector('#q2-go').disabled`), 'Cần 6 · còn 6|false');
  await click('#q2-go');
  await until(`document.querySelector('#dlg-title')?.textContent?.includes('profile')`, 'sent by tag');
  assert.deepEqual([posted.at(-1).proxyTag, 'proxyLines' in posted.at(-1), 'proxyIds' in posted.at(-1)], ['dân cư', false, false]);
  await ev('DLG().close()');
  const lines = (n) => Array.from({ length: n }, (_, i) => `203.0.113.${50 + i}:8000:u${i}:${PASS}`).join('\n');
  assert.equal(await secretOnPage(), false, 'sent: nothing secret on the page');

  // ---- 2. The table: tick five profiles, "Đổi proxy", automatic ----
  const tick = (ids) => ev(`(() => { S.selected = new Set(allRows().filter((r) => ${JSON.stringify(ids)}.includes(r.p?.id)).map((r) => r.key)); renderRows(); })()`);
  await tick(['p1', 'p2', 'p3', 'p4', 'p5']);
  assert.equal(await ev(`document.querySelector('[data-bulk="proxy"]').textContent`), 'Đổi proxy…');
  await look('bang-chon');
  await click('[data-bulk="proxy"]');
  await until(`!!document.querySelector('#pw-note')?.textContent`, 'bulk dialog');
  assert.equal(await ev(`document.querySelector('#dlg .note').textContent + '|' + document.querySelector('#dlg [data-ok]').textContent + '|' + document.querySelector('#pw-note').textContent`), '1 đang mở, bận: bỏ qua|Đổi 4 profile|Còn 10 proxy trống');
  await look('doi-tu-gan');
  await click('[data-pw-way="list"]');
  await put('#pw-text', lines(2));
  assert.equal(await ev(`document.querySelector('#pw-note').textContent`), 'Thiếu 2 dòng: giữ nguyên');
  await click('#dlg [data-ok]');
  await until(`!document.querySelector('#bk-ask').hidden`, 'new lines: the one question');
  assert.equal(await ev(`document.querySelector('#bk-ask').textContent + '|' + document.querySelector('#dlg [data-ok]').textContent + '|' + document.querySelector('#dlg [data-ok]').disabled`), 'Chưa rõ nước. Vẫn đổi?|Vẫn đổi cả lô|false');
  assert.equal(proxies.length, 16, 'nothing saved before the answer');
  await look('doi-hoi');
  await put('#pw-text', lines(3));
  assert.equal(await ev(`document.querySelector('#bk-ask').hidden + '|' + document.querySelector('#dlg [data-ok]').textContent`), 'true|Đổi 4 profile', 'changed: asked again');
  await click('[data-pw-way="auto"]');
  const before = profiles.map((p) => p.user_proxy_config.proxy_host);
  await click('#dlg [data-ok]');
  await until(`!DLG().open && S.batches.size === 0 && [...S.jobs.values()].some((j) => j.kind === 'change-proxy' && !['queued', 'running'].includes(j.status))`, 'batch ended');
  await sleep(400);
  const after = profiles.map((p) => p.user_proxy_config.proxy_host);
  assert.deepEqual(before.map((h, i) => (h === after[i] ? '=' : 'x')).join(''), 'x==xx=', 'p2 open and p3 refused keep theirs; p6 was not ticked');
  assert.ok(after.every(Boolean), 'no profile left without a proxy');
  assert.deepEqual(await ev(`allRows().filter((r) => S.selected.has(r.key)).map((r) => r.p.id).sort()`), ['p2', 'p3'], 'failed rows stay ticked');
  assert.deepEqual(await ev(`allRows().filter((r) => S.moveErr.has(r.key)).sort((a, b) => a.p.id.localeCompare(b.p.id)).map((r) => S.moveErr.get(r.key))`), ['Đang mở: đóng trước', 'AdsPower chưa đổi proxy']);
  await look('doi-xong');
  // an unknown outcome waits for a read instead of showing either value
  await ev(`(() => { const r = allRows().find((x) => x.p?.id === 'p6'); S.batches.set('zz', new Map([['p6', r.key]])); endBatch({ id: 'zz', lane: 'quick', status: 'done', items: [{ key: 'p6', status: 'unknown', detail: 'Chưa rõ: Làm mới' }] }); })()`);
  assert.equal(await ev(`!!document.querySelector('#rows td.col-px .unsure')`), true, 'unknown: the proxy cell waits');
  assert.equal(await secretOnPage(), false);

  // ---- 3. Cài đặt › Proxy: tag many at once, and a tag for a whole paste ----
  await ev(`S.selected.clear(); renderRows(); openSettings('proxy', false)`);
  await until(`document.querySelectorAll('[data-q2-tick]').length >= 16`, 'settings list with ticks');
  // Opening the list tests nothing by itself (owner 2026-12-05): "Thử tất cả" asks for it.
  await ev(`document.querySelector('[data-q2-reach="all"]').click()`);
  await until(`!REACH.busy && REACH.by.size >= 16`, 'connections tried');
  const state = (i) => ev(`document.querySelector('.q2-prow[data-q2-row="${i}"] .q2-pst').textContent + '|' + (document.querySelector('.q2-prow[data-q2-row="${i}"] .q2-pst .dot')?.className ?? '')`);
  assert.equal(await state(13), 'Mất kết nối|dot bad', 'free and not connecting: said instead of "Trống"');
  assert.match(await state(3), /^1 profile · Mất kết nối\|dot bad$/, 'in use: the number, with a red dot');
  assert.match(await state(14), /^Trống\|dot good$/);
  const listTop = () => ev(`Math.round(document.querySelector('.q2-plist').getBoundingClientRect().top)`);
  const top = await listTop();
  for (const i of ['7', '8', '9']) await click(`[data-q2-tick="${i}"]`);
  assert.equal(await ev(`document.querySelector('.q2-all').textContent + '|' + !!document.querySelector('.q2-det') + '|' + document.querySelector('[data-q2-tags="add"]').disabled`), 'Đã chọn 3|false|true', 'a tick opens no detail; no tag yet');
  assert.equal(await listTop(), top, 'ticking moves nothing');
  await put('#q2-bulktag', 'lô A');
  await look('cai-dat-tick');
  await click('[data-q2-tags="add"]');
  await until(`!SET.tagging && PXB.proxies.filter((p) => p.tags.includes('lô A')).length === 3`, 'tag on three');
  assert.equal(await ev(`SET.ticked.size`), 3);
  await put('#q2-bulktag', 'lô A');
  await click('[data-q2-tags="remove"]');
  await until(`!SET.tagging && PXB.proxies.every((p) => !p.tags.includes('lô A'))`, 'tag off');
  await click('#q2-tickall');
  assert.equal(await ev(`SET.ticked.size === document.querySelectorAll('[data-q2-tick]').length`), true);
  await click('#q2-untick');
  await put('#q2-paste', `203.0.113.90:8000:u90:${PASS}\n203.0.113.91:8000:u91:${PASS}`);
  await ev(`document.querySelector('#q2-paste').dispatchEvent(new Event('input', { bubbles: true }))`);
  await put('#q2-paste-tag', 'lô B');
  await click('#q2-px-add');
  // lines without a protocol are detected over the network: here they are named, so nothing is asked
  await until(`!SET.adding`, 'paste answered');
  await put('#q2-paste', `http://u92:${PASS}@203.0.113.92:8000\nhttp://u93:${PASS}@203.0.113.93:8000`);
  await put('#q2-paste-tag', 'lô B');
  await click('#q2-px-add');
  await until(`!SET.adding && PXB.proxies.filter((p) => p.tags.includes('lô B')).length === 2`, 'the whole paste tagged');
  await look('cai-dat-them');
  assert.equal(await secretOnPage(), false);

  assert.deepEqual(faults, []);
  assert.deepEqual(errors, [], 'no page errors');
  assert.ok(!serverLog.join('\n').includes(PASS), 'no password in the server log');
  console.log('PASS: one choice for a create (auto / tag with the shortage said first / pasted list, rows folded); bulk change: open and refused rows stay ticked, one question, nothing saved before it, unknown waits; settings: tag many, tag a whole paste; no "#N", no password on the page or in the log');
} catch (err) {
  quiet.error(`FAIL: ${err.message}\n${String(err.stack).split('\n').filter((l) => l.includes('ui-proxy-batch')).slice(0, 3).join('\n')}`);
  code = 1;
} finally {
  Object.assign(console, quiet);
  clearTimeout(limit);
  cleanup();
}
process.exit(code);
