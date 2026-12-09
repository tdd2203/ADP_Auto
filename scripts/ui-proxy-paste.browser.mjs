#!/usr/bin/env node
// The paste box under "Tự gán" of "Tạo profile", in a real headless Chrome: fields read as pasted, protocol asked,
// a paste saved at once with no "Thêm" (country found, then given first), a saved proxy matched by host and port and
// its login updated, never saved twice, "Tạo" with typed lines still in the box, an older server without the read.
// Behind the page: the real adapter and proxy back end over a fake CLI with invented data. Nothing reaches AdsPower
// and no proxy is connected to. Not part of `npm test`. Hard limit 90 s.
//   node scripts/ui-proxy-paste.browser.mjs [--shots <dir>]        exit 0 pass, 1 fail, 2 no Chrome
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-paste-world-'));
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
    if (command === 'update-proxy') {
      const { proxy_id, ...rest } = params;
      Object.assign(proxies.find((p) => p.proxy_id === proxy_id), rest);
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
const fakeDetect = async (host) => { await sleep(900); return host.endsWith('.59') ? { type: null, error: { code: 'PROXY_UNREACHABLE' } } : { type: 'socks5', error: null }; };
const realAdd = ads.addProxies.bind(ads);
ads.addProxies = (list) => realAdd(list, { allowLocal: true, detect: fakeDetect });
// A country "found" by the job that follows an add.
const measure = async (ids) => jobs.create({ kind: 'probe', title: `Thêm ${ids.length} proxy`, items: ids.map((id) => ({ key: id, label: id })), run: async (ctx) => {
  await sleep(2500);
  const file = JSON.parse(fs.readFileSync(ads.cfg.proxyCountryFile, 'utf8'));
  for (const id of ids) { const p = proxies.find((x) => x.proxy_id === id); p.country = 'VN'; file.proxies[id] = { country: 'VN', measuredAt: new Date().toISOString(), endpoint: digest(ofProxy(p)) }; ctx.update(id, 'done', 'VN'); }
  fs.writeFileSync(ads.cfg.proxyCountryFile, JSON.stringify(file));
} });
let reads = true; // false: a server from before the paste read
const ui = createProxyBookUi({ ads, jobs, monitor, store, on: true, rereadMs: [], detect: fakeDetect, check: measure, reachOf: async () => ({ ok: true, ms: 12 }) });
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
        return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot: snapshot(), jobs: [], sites: [], config: { ...(reads ? { proxyPaste: true } : {}), mail: true, testPrefix: 'TEST-', headlessDefault: true, planLimit: 200, planLimitStated: 200, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [] } })}\n\n`);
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-paste-'));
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
  // A paste, as the browser reports one: the box saves it at once.
  const paste = (sel, value) => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.focus(); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' })); })()`);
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
    return { hp: +(d.height / innerHeight * 100).toFixed(1), w: Math.round(d.width), x: body.scrollWidth - body.clientWidth, scroll: dlg.open ? body.scrollHeight - body.clientHeight : 0, long, numbers: [...base.querySelectorAll('.q2-pname, .cr-px, .pw, .bulk, .q2-det-h')].map((e) => e.innerText).join().match(/#\\d+/g)?.join() ?? '' }; })()`;
  const faults = [];
  const look = async (name) => {
    for (const [w, h, theme] of [[1440, 900, 'dark'], [2560, 1300, 'dark'], [1440, 900, 'light']]) {
      await size(w, h, theme);
      const m = await ev(MEASURE);
      if (theme === 'dark') console.log(`${w} ${name}: rộng ${m.w}, cao ${m.hp} %, cuộn ngang ${m.x}, cuộn dọc ${m.scroll}`);
      if (m.hp > 85.05) faults.push(`${w} ${name}: cao ${m.hp} %`);
      if (m.x > 0) faults.push(`${w} ${name}: cuộn ngang ${m.x}`);
      if (m.scroll > 0 && name !== 'tu-gan-dan-loi') faults.push(`${w} ${name}: thân cuộn ${m.scroll}`);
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

  const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent.trim() ?? ''`);
  const rows = () => ev(`[...document.querySelectorAll('.pp-t tbody tr')].map((r) => [...r.cells].map((c) => c.innerText.trim().replace(/\\s+/g, ' ')).join('|'))`);
  const go = () => ev(`(() => { const b = document.querySelector('#q2-go'); return (b.disabled ? 'off ' : 'on ') + b.title; })()`);
  const openBox = async (n) => { await ev('quickCreateDialog()'); await put('#q2-n', String(n), 'change'); };
  const short = async () => ev(`[...document.querySelectorAll('.pp-t td, .pp-t th, .pw-note, #q2-go')].map((e) => e.innerText.trim()).filter((t) => t.split(/\\s+/).filter((w) => w !== '·').length > 6)`);

  // ---- 1. the box is there at once; fields as pasted ----
  await openBox(2);
  assert.equal(await ev(`document.querySelector('#pw-text').placeholder + '|' + document.querySelector('#pw-text').rows + '|' + !document.querySelector('#pp-add')`), 'Dán proxy: host:port:user:pass|1|true', 'no "Thêm"');
  await look('tu-gan-trong');
  const used = `198.51.100.10:8000:user1:${PASS}-1`;
  const mine = `198.51.100.16:8000:user7:${PASS}-7`;
  const lines7 = [`192.0.2.50:8000:kh01:${PASS}`, `socks5://kh02:${PASS}@192.0.2.51:1080`, '192.0.2.52', used, mine, 'ftp://192.0.2.53:21', '192.0.2.59:8000'];
  await put('#pw-text', lines7.join('\n'));
  await until(`document.querySelectorAll('.pp-t tbody tr').length === 7`, 'seven rows');
  assert.equal(await ev(`!document.querySelector('#pp-add')`), true, 'no "Thêm" while lines wait in the box either');
  assert.equal(await ev(`document.querySelector('#pw-text').rows`), 3, 'three lines at most, then it scrolls');
  assert.match((await rows())[0], /^192\.0\.2\.50:8000\|kh01\|••••••\s*Hiện\|—$/, 'read here at once');
  await until(`!!Q.pp.rows && Q.pp.rows.for === Q.pw.text`, 'the server read');
  assert.match((await rows())[0], /^192\.0\.2\.50:8000\|kh01\|••••••\s*Hiện\|.*đang dò/);
  assert.equal(await ev(`document.querySelector('.pp').textContent.includes('${PASS}')`), false, 'the password is masked');
  await until(`!document.querySelector('.pp-t').textContent.includes('đang dò')`, 'protocols asked');
  const got = await rows();
  assert.match(got[0], /\|SOCKS5/);
  assert.match(got[1], /^192\.0\.2\.51:1080\|kh02\|.*\|SOCKS5/);
  assert.equal(got[2], 'Dòng 3: Thiếu cổng');
  assert.match(got[3], /Đang dùng/);
  assert.match(got[4], /Đã có/);
  assert.equal(got[5], 'Dòng 6: Chỉ nhận HTTP, SOCKS5');
  assert.match(got[6], /Không kết nối được/);
  assert.equal(await go(), 'off Sửa dòng proxy sai');
  await click('#pp-eye-1');
  assert.equal(await ev(`document.querySelector('.pp-t tbody tr .pp-pass').textContent`), `${PASS}Ẩn`);
  await click('#pp-eye-1');
  assert.equal(await ev(`document.querySelector('.pp').textContent.includes('${PASS}')`), false);
  assert.deepEqual(await short(), []);
  await look('tu-gan-dan-loi');

  // ---- 2. "Tạo" with the lines in the box: they go with it, the one in use left out ----
  await put('#pw-text', [lines7[0], used, mine].join('\n'));
  await until(`!document.querySelector('#q2-go').disabled`, 'ready');
  assert.equal(await ev('autoWords(false)'), 'Tự gán · còn 10 trống');
  await look('tu-gan-dan');
  await click('#q2-go');
  await until(`!document.querySelector('#dlg .q2-blk')`, 'sent');
  assert.deepEqual(posted.at(-1).proxyLines.split('\n'), [lines7[0], mine]);
  await ev(`document.querySelector('#dlg').close()`);
  assert.equal(await secretOnPage(), false, 'gone after the send');

  // ---- 3. a paste is saved at once: box emptied, country found, then given first ----
  await openBox(3);
  await paste('#pw-text', `192.0.2.60:8000:kh60:${PASS}\n${mine}`);
  await until(`document.querySelector('#pw-text').value === '' && !Q.pp.adding && Q.pp.added.length === 2`, 'added on paste');
  assert.match((await rows()).join(), /192\.0\.2\.60:8000\|kh60\|••••••\|SOCKS5 · Đã thêm đang đo nước.*Đã có/);
  assert.equal(await go(), 'off Đang kiểm proxy');
  assert.equal(await secretOnPage(), false, 'gone after the paste is saved');
  await look('tu-gan-dang-do');
  await until(`!document.querySelector('#q2-go').disabled`, 'country found');
  assert.equal(await ev('autoWords(false)'), 'Tự gán · còn 11 trống', 'the new one counts as free');
  const added = await ev(`Q.pp.first`);
  assert.deepEqual(added, ['17', '7']);
  await look('tu-gan-da-them');
  await sleep(200);
  await look('tu-gan-tung-profile');
  await click('#q2-go');
  await until(`!document.querySelector('#dlg .q2-blk')`, 'sent');
  assert.deepEqual(posted.at(-1).proxyIds, ['17', '7', '']);
  assert.equal('proxyLines' in posted.at(-1), false);
  await ev(`document.querySelector('#dlg').close()`);

  // ---- 3b. the same host and port again: never saved twice; a new password or user updates the saved one ----
  const before = proxies.length;
  await openBox(1);
  await put('#pw-text', `198.51.100.20:8000:kh-new:${PASS}-n`);
  await until(`document.querySelector('.pp-t')?.innerText.includes('Sẽ cập nhật')`, 'said before it is saved');
  await put('#pw-text', '');
  await paste('#pw-text', [`198.51.100.16:8000:user7:${PASS}-7b`, `198.51.100.20:8000:kh-new:${PASS}-n`, `198.51.100.16:8000:user7:${PASS}-7b`].join('\n'));
  await until(`!Q.pp.adding && Q.pp.added.length === 3`, 'matched on paste');
  assert.equal(proxies.length, before, 'nothing saved twice');
  assert.equal(proxies.find((p) => p.proxy_id === '7').password, `${PASS}-7b`, 'a new password is written into the saved proxy');
  assert.deepEqual([proxies[10].user, proxies[10].password], ['kh-new', `${PASS}-n`], 'a new user and password too');
  assert.match((await rows()).join(), /198\.51\.100\.16:8000\|user7\|.*Đã cập nhật.*198\.51\.100\.20:8000\|kh-new\|.*Đã cập nhật.*198\.51\.100\.16:8000\|user7\|.*Đã có/);
  assert.equal(await secretOnPage(), false);
  await look('tu-gan-cap-nhat');
  await ev(`document.querySelector('#dlg').close()`);

  // ---- 4. a server without the read: the box only adds ----
  reads = false;
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?old` });
  await until('location.search === "?old" && typeof S !== "undefined" && !!S.vault && PXB.on === true', 'reloaded');
  await openBox(1);
  await put('#pw-text', `http://kh70:${PASS}@192.0.2.70:8000`);
  assert.equal(await go(), 'off Enter để thêm proxy');
  assert.equal(await ev(`document.querySelectorAll('.pp-t').length`), 1, 'the fields are read here even without the server');
  await ev(`document.querySelector('#pw-text').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  await until(`document.querySelector('#pw-text').value === '' && !Q.pp.adding`, 'added the old way');
  assert.match((await rows()).join(), /192\.0\.2\.70:8000\|kh70/);
  assert.equal(await secretOnPage(), false);

  assert.deepEqual(faults, []);
  assert.deepEqual(errors, [], 'no page errors');
  assert.ok(!serverLog.join('\n').includes(PASS), 'no password in the server log');
  assert.ok(!JSON.stringify(jobs.list()).includes(PASS), 'no password in the job history');
  console.log('PASS: paste box under "Tự gán": fields and errors as pasted, password masked, protocol asked; "Tạo" sends typed lines; a paste saves itself, waits for the country, gives them first; same host:port updated, never twice; an older server adds on Enter');
} catch (err) {
  quiet.error(`FAIL: ${err.message}\n${String(err.stack).split('\n').filter((l) => l.includes('ui-proxy-paste')).slice(0, 3).join('\n')}`);
  code = 1;
} finally {
  Object.assign(console, quiet);
  clearTimeout(limit);
  cleanup();
}
process.exit(code);
