#!/usr/bin/env node
// The macOS look of every screen in a real headless Chrome (own server, invented data, nothing reaches AdsPower):
// pictures of the create dialog (both modes), the profile table, the result, Settings (Proxy, Cấu hình profile, Hệ thống),
// the delete box, an edited cell, menus and a toast, light and dark at 1440 and dark at 2560; and the measures: body-text
// / label / placeholder contrast, a focus ring on every control, dialog heights, side margins at 1440 / 2000 / 2560 / 3840.
//   node scripts/ui-macos-style.browser.mjs [--shots <dir>]      exit 0 measures held, 1 not, 2 no Chrome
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
import { createNewProfileConfig } from '../src/ui/new-profile-config.js';

const PUB = process.env.UI_PUB ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'public');
const CHROME = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TOKEN = 'tok-' + Math.random().toString(16).slice(2);
const PASS = 'FAKEPw5521xq';
const BEFORE = false;
const TAG = process.env.UI_TAG ?? 'sau';
let slow = 0; // ms every proxy / account read waits (the page must not wait for them)
const SHOTS = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!CHROME) {
  console.log('SKIP: no Chrome on this machine');
  process.exit(2);
}

// ---- invented world: 6 profiles on 6 proxies, 10 free ones ---------------------------------------------------------
const NAMES = ['an', 'binh', 'chi', 'dung', 'giang', 'hoa', 'khanh', 'lan', 'minh', 'nam', 'phuong', 'quang'];
const proxies = Array.from({ length: 16 }, (_, i) => ({ proxy_id: String(i + 1), type: i % 3 ? 'http' : 'socks5', host: `198.51.100.${10 + i}`, port: '8000', user: `user${i + 1}`, password: `${PASS}-${i + 1}`, remark: i === 6 ? 'Văn phòng' : '', profile_count: '0', proxy_tags: [], country: i === 7 ? 'US' : 'VN' }));
const TABLE = true; // the Settings › Proxy table: 3 profiles on one proxy, a host-named one, a lost one
if (TABLE) proxies[2].host = 'pw177.example.org';
const configOf = (p) => ({ proxy_soft: 'other', proxy_type: p.type, proxy_host: p.host, proxy_port: p.port, proxy_user: p.user, proxy_password: p.password });
const profiles = NAMES.map((n, i) => ({ profile_id: `p${i + 1}`, profile_no: String(i + 7), name: `${n}.nguyen@example.com`, ip_country: 'vn', group_id: '0', user_proxy_config: configOf(proxies[i]) }));
if (TABLE) for (const i of [1, 2]) profiles[i].user_proxy_config = configOf(proxies[0]);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-paste-world-'));
let failUpdate = 'p3';
let proxyDelay = 0; // ms a proxy list read takes (the slow AdsPower of the first-paint measure)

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
    if (command === 'get-proxy-list') { if (proxyDelay) await sleep(proxyDelay); return { list: structuredClone(proxies) }; }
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
const SCORE_OF = [100, 97, 94, 91, 88];
const listed = () => profiles.map((p, i) => ({ ...publicProfile(p), groupId: '1', groupName: 'Claude', email: p.name, linked: true, login: {}, gate: null, score: SCORE_OF[i] ? { score: SCORE_OF[i], required: { got: 10, max: 10 }, advanced: { got: SCORE_OF[i] - 90 > 0 ? 10 : 6, max: 10 }, groups: [] } : null, lastOpen: i < 3 ? Math.floor(Date.now() / 1000) - i * 86400 : null, created: Date.now() }));
const snapshot = () => ({ api: { up: true, port: 50325 }, profiles: listed(), groups: [{ id: '1', name: 'Claude' }, { id: '2', name: 'Khách hàng A' }], openIds: [...open], busy: jobs.busyMap(), profilesAt: Date.now() });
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
const mkBook = () => createProxyBookUi({ ads, jobs, monitor, store, on: true, rereadMs: [], detect: fakeDetect, check: measure, reachOf: async () => ({ ok: true, ms: 12 }) });
let ui = mkBook();
const vault = () => ({
  accounts: profiles.map((p) => ({ email: p.name, status: 'active', profile: { id: p.profile_id, no: Number(p.profile_no), name: p.name }, isTest: false })), unlinked: [],
  proxies: proxies.map((p) => ({ id: p.proxy_id, type: p.type, host: p.host, port: p.port, test: false, used: profiles.filter((x) => x.user_proxy_config.proxy_host === p.host).length, accounts: [], others: [], users: [], removed: [], needsChange: false })),
  proxyLimit: 1, limit: 200, used: 6, limitStated: 200, limitSource: 'default', limitMax: 10000, mail: { configured: true, mailboxes: 0 }, warnDays: 5,
});
const npc = createNewProfileConfig({ ads, rawProfiles: () => profiles });
const posted = [];
const MAILBOXES = ['hopthu01', 'hopthu02', 'hopthu03', 'hopthu04', 'hopthu05', 'hopthu06', 'hopthu07', 'hopthu08', 'hopthu09'].map((n, i) => ({ email: `${n}@example.com`, tag: ['bán hàng', 'dự phòng', '', 'bán hàng', 'dự phòng', '', 'bán hàng', 'dự phòng', ''][i], inVault: false, category: '', note: '' }));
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
const limit = setTimeout(() => { console.error('FAIL: over 240 s'); cleanup(); process.exit(1); }, 240_000);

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
        return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot: snapshot(), jobs: [], sites: [], config: { ...(reads ? { proxyPaste: true } : {}), directDelete: true, proxyEdit: true, proxyCopy: true, proxyAccounts: true, mail: true, testPrefix: 'TEST-', headlessDefault: true, planLimit: 200, planLimitStated: 200, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [] } })}\n\n`);
      }
      if (slow && /^\/api\/(proxy-book|proxy-countries|vault)/.test(url.pathname) && req.method === 'GET') await sleep(slow);
      if (url.pathname.startsWith('/api/proxy-book')) return await ui.handle(req, res, url, { readJson, sendJson });
      if (url.pathname === '/api/vault') return sendJson(res, 200, { vault: vault() });
      if (url.pathname === '/api/proxy-countries') return sendJson(res, 200, { proxies: proxies.map((p) => ({ id: p.proxy_id, country: p.country, reason: null })) });
      if (url.pathname === '/api/new-profile') return sendJson(res, 200, { view: await npc.get({ country: url.searchParams.get('country') }) });
      if (url.pathname === '/api/kernels') return sendJson(res, 200, { kernels: { settings: { versions: [{ version: '155', weight: 1 }, { version: '156', weight: 0 }] }, kernels: [{ version: '155', downloaded: true }, { version: '156', downloaded: true }], spread: { 155: 1 }, profiles: [{ no: 7 }], mismatched: [], chances: [{ version: '155', pct: 100 }] } });
      if (url.pathname === '/api/mailboxes') return sendJson(res, 200, { mailboxes: MAILBOXES });
      if (url.pathname === '/api/mail/domains') return sendJson(res, 200, { roots: [{ name: 'example.com', warn: false, subs: [] }] });
      if (url.pathname === '/api/actions/quick-create') {
        posted.push(await readJson(req));
        const job = jobs.create({ kind: 'create', lane: 'quick', title: 'Tạo profile (thử)', items: [{ key: 'x', label: 'x' }], run: async (ctx) => ctx.update('x', 'done') });
        return sendJson(res, 202, { job: jobs.summary(job) });
      }
      quiet.error('fake 404 ' + req.method + ' ' + url.pathname); return sendJson(res, 404, { error: 'fake: no such api' });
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
  const put = (sel, value, type = 'input') => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('${type}', { bubbles: true })); })()`);
  let curH = 900;
  const size = async (w, h, theme = 'dark') => {
    curH = h;
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await sleep(250);
  };
  const faults = [];
  const shot = async (name, w, theme) => {
    if (SHOTS) fs.writeFileSync(path.join(SHOTS, `${TAG}-${name}-${w}${curH === 800 ? 'x800' : ''}-${theme}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  };
  const SIZES = process.env.UI_SIZES ? process.env.UI_SIZES.split(',').map((x) => { const [w, h, t] = x.split('x'); return [Number(w), Number(h), t]; }) : [[1440, 900, 'light'], [1440, 900, 'dark'], [2560, 1440, 'dark']];
  const SHOTS_ONLY = process.argv.includes('--shots-only'); // a quick look while editing: the screens of SIZES only, no measures after them
  await send('Runtime.enable');
  await size(1440, 900);
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await until('typeof S !== "undefined" && !!S.vault && PXB.on === true', 'page loaded, proxy book on');
  // v12 proof of «show rõ ip ra»: every saved proxy gets a full recorded exit IPv4 (the page's own copy; a real one has it from the profiles)
  await ev(`(() => { const give = () => PXB.proxies?.forEach((p, i) => { p.exitIp ||= '203.0.113.' + (10 + i); }); give(); const orig = loadProxyBook; loadProxyBook = function () { return orig.apply(this, arguments).then((r) => { give(); return r; }); }; return true; })()`);
  const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
  const SIX = ['an.tran', 'binh.le', 'chi.vu', 'dung.ho', 'hai.pham', 'lan.ngo'].map((x) => `${x}@example.com`);

  // ---- measures: text contrast, focus rings, dialog heights, side margins ----
  const CONTRAST = `(() => {
    const px = (c) => { const n = c.match(/-?[\\d.]+/g).map(Number); return c.startsWith('color(') ? [n[0] * 255, n[1] * 255, n[2] * 255, n[3] ?? 1] : [n[0], n[1], n[2], n[3] ?? 1]; };
    const over = (t, b) => [0, 1, 2].map((i) => t[i] * t[3] + b[i] * (1 - t[3])).concat(1);
    const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const bg = (el) => { const stack = []; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); const g = cs.backgroundImage.startsWith('linear-gradient') ? (cs.backgroundImage.match(/rgba?\\([^)]*\\)/g) ?? []).map(px).sort((x, y) => lum(y) - lum(x))[0] : null; const c = g ?? px(cs.backgroundColor); if (c[3] > 0) { stack.push(c); if (c[3] >= 1) break; } } let base = [255, 255, 255, 1]; if (!stack.length || stack[stack.length - 1][3] < 1) base = px(getComputedStyle(document.body).backgroundColor); for (const c of stack.reverse()) base = over(c, base); return base; };
    const ratio = (fg, b) => { const f = over(fg, b); const [x, y] = [lum(f), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    const seen = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).opacity !== '0' && parseFloat(getComputedStyle(e).fontSize) > 0; /* a 0 px glyph (the rail's red dot) is not text */
    const still = new CSSStyleSheet(); still.replaceSync('*, *::before, *::after { transition: none !important; animation: none !important; }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, still]; // the opening fade of a dialog is not its colour
    void document.body.offsetWidth;
    const out = []; let n = 0;
    const scope = document.querySelector('dialog[open]') ?? document.body;
    const eff = (el) => { let o = 1; for (let e = el; e; e = e.parentElement) o *= parseFloat(getComputedStyle(e).opacity); return o; }; // v23 round 3: the text is read as the eye sees it: its own alpha times the opacity of it and of every ancestor
    const test = (el, color, kind, text) => { if (kind === 'placeholder' && px(color)[3] === 0) return; /* a hint that shows only on hover or focus (the empty note cell) is not text at rest */ const b = bg(el); const fg = px(color); fg[3] *= eff(el); out.push({ kind, text: text.slice(0, 24), r: +ratio(fg, b).toFixed(2), cls: (el.className?.toString?.() || el.tagName).slice(0, 40) }); n++; };
    for (const el of scope.querySelectorAll('*')) {
      if (!seen(el) || el.closest('.sr-only, [hidden]') || el.closest('script,style,svg')) continue;
      const off = Boolean(el.closest('[disabled], [aria-disabled="true"], .disabled, .is-disabled')); // every switched-off element of every screen, found by its state, not picked by hand // v23 round 2: switched-off text is read too, against 3:1 (the others 4.5:1)
      const own = [...el.childNodes].filter((x) => x.nodeType === 3 && x.textContent.trim()).map((x) => x.textContent.trim()).join(' ');
      if (own && !/^[—–·|✓×+\\-]+$/.test(own)) test(el, getComputedStyle(el).color, off ? 'disabled' : el.matches('label, .q2-rlab, dt, th, .q2-lbl') ? 'label' : 'text', own);
      if (off) continue;
      if (el.matches('input, textarea') && el.placeholder && !el.value) test(el, getComputedStyle(el, '::placeholder').color, 'placeholder', el.placeholder);
    }
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((x) => x !== still);
    return { n, min: Math.min(...out.map((x) => x.r)), bad: out.filter((x) => x.r < (x.kind === 'disabled' ? 3 : 4.5)), kinds: Object.fromEntries(['text', 'label', 'placeholder', 'disabled'].map((k) => [k, Math.min(...out.filter((x) => x.kind === k).map((x) => x.r))])) };
  })()`;
  const RING = `(() => { const still = new CSSStyleSheet(); still.replaceSync('*, *::before, *::after { transition: none !important; animation: none !important; }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, still]; /* the page's CSP allows no inline <style>: a constructed sheet it is */ /* v23: the ring is read at its end state, not half way through a 150 ms transition */ const scope = document.querySelector('dialog[open]') ?? document; const miss = []; let n = 0;
    for (const el of scope.querySelectorAll('button, input:not([type=hidden]):not([type=file]), select, textarea, a[href], [role=combobox], [tabindex="0"]')) {
      if (el.disabled || el.getClientRects().length === 0 || el.closest('[hidden]')) continue;
      el.focus({ focusVisible: true }); if (document.activeElement !== el) continue; n++;
      const cs = getComputedStyle(el); const host = el.closest('.q2-step'); const hs = host ? getComputedStyle(host) : cs; const ok = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2) || (host && hs.outlineStyle !== 'none' && parseFloat(hs.outlineWidth) >= 2) || /0px 0px 0px [2-9]px/.test(cs.boxShadow);
      if (!ok) miss.push((el.id || el.className?.toString() || el.tagName).slice(0, 40) + ' [' + (el.matches(':focus-visible') ? 'fv' : 'no-fv') + ' shadow ' + cs.boxShadow.slice(0, 50) + ' outline ' + cs.outlineStyle + ' ' + cs.outlineWidth + ']'); }
    document.activeElement?.blur(); document.adoptedStyleSheets = document.adoptedStyleSheets.filter((x) => x !== still); return { n, miss: [...new Set(miss)] }; })()`;
  const BOX = `(() => { const d = document.querySelector('dialog[open]'); if (!d) return null; const r = d.getBoundingClientRect(); const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1; const b = d.querySelector('.q2-body, .dlg-body'); return { hp: +((document.querySelector('dialog[open]')?.matches(':modal') === false ? 0 : r.height / innerHeight * 100)).toFixed(1), wp: +(r.width / innerWidth * 100).toFixed(1), scroll: b ? Math.max(0, b.scrollHeight - b.clientHeight) : 0, z }; })()`;
  // a label or button that wraps onto two lines, or text cut without an ellipsis
  const TEXTFIT = `(() => { const scope = document.querySelector('dialog[open]'); if (!scope) return { n: 0, wrap: [], clip: [] }; const wrap = []; const clip = []; let n = 0; const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    for (const el of scope.querySelectorAll('label, button, h2, h3, th, .q2-rlab, .seg-btn, .cr-px, .cr-sel, .cr-use dt, .cr-use dd, .q2-sum, .btn, .cr-auto, .cr-pxv span')) {
      if (el.getClientRects().length === 0 || el.closest('[hidden]') || el.classList.contains('sr-only') || el.closest('.sr-only')) continue; n++;
      const cs = getComputedStyle(el); const lh = Math.max(parseFloat(cs.lineHeight) || 20, 20); // a button's line-height:1 at 15 px is 15: its icon and text then land in two 9 px buckets
      const r = document.createRange(); r.selectNodeContents(el); const mids = [...r.getClientRects()].filter((x) => x.width > 0).map((x) => (x.top + x.height / 2) / z).sort((a, b) => a - b); const rows = { size: mids.reduce((n, m, i) => n + (i === 0 || m - mids[i - 1] > lh * 0.6 ? 1 : 0), 0) }; // lines = clusters of centres (a fixed bucket split an icon and its text sitting a pixel apart)
      const text = el.textContent.trim().slice(0, 28);
      if (text && el.getBoundingClientRect().height / z > lh * 1.7 && rows.size > 1 && !el.matches('.cr-use dd, .q2-sum, .cr-pk .e, .q2-drop, .cr-nl, .q2-mbp li label, .cr-px, .cr-pxv, .cr-pxv span')) wrap.push(text);
      if (el.scrollWidth > el.clientWidth + 2 && cs.overflowX !== 'visible' && cs.textOverflow !== 'ellipsis' && !el.matches('.q2-body, .gp-rows')) clip.push(text); }
    return { n, wrap, clip }; })()`;
  // scroll regions: elements that scroll by themselves (the dialog counts); a row of a list cut at the edge of it
  const REGIONS = `(() => { const d = document.querySelector('dialog[open]'); if (!d) return { regions: [], cut: [] }; const regions = []; const cut = [];
    for (const el of [d, ...d.querySelectorAll('*')]) { const cs = getComputedStyle(el); if (!/(auto|scroll)/.test(cs.overflowY) || el.getClientRects().length === 0 || el.closest('.gp-pop')) continue; if (el.scrollHeight <= el.clientHeight + 3) continue;
      regions.push((el.id || el.className?.toString() || el.tagName).slice(0, 30));
      if (el.matches('.q2-body, .dlg-body')) continue; const box = el.getBoundingClientRect();
      for (const r of el.querySelectorAll('li, tr, .q2-prow')) { const b = r.getBoundingClientRect(); if (b.height > 0 && b.top < box.bottom - 2 && b.bottom > box.bottom + 2) cut.push((r.textContent.trim().slice(0, 20))); } }
    return { regions, cut }; })()`;
  const report = { contrast: [], ring: [], box: [], margins: [], fit: [], regions: [] };
  const fails = [];
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
  // ---- the screens ----
  const OPEN = (emails) => ev(`quickCreateDialog(${emails ? `{ emails: ${JSON.stringify(emails)} }` : ''})`);
  const close = () => ev('DLG().open && DLG().close(); closeMenu?.()');
  const RESULT = `(() => { const now = Date.now(); const mk = (i, status, extra = {}) => ({ key: 'k' + i, label: 'P' + i, status, detail: '', info: { name: ['hle945', 'minhvo27', 'sarah.brown51', 'ptran982', 'davidparker166', 'grace.taylor618'][i] + '@example.com', no: status === 'done' ? String(19 + i) : '', proxy: { id: String(1 + i), country: 'VN' }, score: status === 'done' ? [100, 100, 97][i % 3] : null, ...extra } });
    S.jobs.set('res', { id: 'res', kind: 'create', lane: 'long', title: 'Tạo 6 profile', status: 'running', createdAt: now - 42000, startedAt: now - 42000, endedAt: null, items: [mk(0, 'error', { why: 'Proxy lỗi', retry: true }), mk(1, 'checking'), mk(2, 'pending'), mk(3, 'done'), mk(4, 'done'), mk(5, 'done')] }); progressDialog('res'); return true; })()`;
  const SCREENS = [
    ['1-email-moi', async () => { await OPEN(); await click('#q2-m-list'); await ev('setCount(6)'); await sleep(300); }],
    ['2-tao-nhanh', async () => { await OPEN(); }],
    ['3-tai-file', async () => { await OPEN(); await click('#q2-m-list'); await click('#q2-s-file'); await sleep(200); await ev(`readFile(new File(['an.tran@example.com\\nbinh.le@example.com\\nbinh.le@example.com\\nkhong-phai-email\\n'], 'danh-sach.csv'))`); await until('Q.fileList.length === 2', 'file read'); await sleep(300); }],
    ['4-hop-thu', async () => { await OPEN(); await click('#q2-m-list'); await click('#q2-s-mb'); await until(`document.querySelectorAll('#q2-mb-list input').length === 9`, 'mailboxes'); await ev(`['hopthu01', 'hopthu02', 'hopthu04'].forEach((n) => document.querySelector('[data-q2-mb="' + n + '@example.com"]').click())`); await sleep(300); }],
    ['5-proxy-tu-gan', async () => { await OPEN(SIX); await sleep(300); }],
    ['6-proxy-chon', async () => { await OPEN(SIX); await click('[data-px-mode="each"]'); await click('#q2-px-1'); await sleep(300); }],
    ['7-proxy-theo-tag', async () => { await OPEN(SIX); await click('[data-px-mode="batch"]'); await sleep(200); await ev(`document.querySelector('[data-pw-tag="dân cư"]').click()`); await sleep(300); }],
    ['8-proxy-dan', async () => { await OPEN(SIX); await click('[data-px-mode="batch"]'); await put('#pw-text', '192.0.2.50:8000:kh01:pw1\n192.0.2.51:8000:kh02:pw2'); await sleep(300); }],
    ['9-bang-profile', async () => { await ev(`document.querySelectorAll('#rows tr[data-row] input[type=checkbox]').forEach((c, i) => { if (i < 3) c.click(); })`); await sleep(300); }],
    ['10-ket-qua', async () => { await ev(RESULT); await sleep(500); }],
    ['11-cai-dat-proxy', async () => { await ev(`openSettings('proxy', false)`); await until(`document.querySelectorAll('.q2-prow').length === 16`, 'proxy table'); await sleep(300); }],
    ['12-cai-dat-proxy-chi-tiet', async () => { await ev(`openSettings('proxy', false)`); await until(`document.querySelectorAll('.q2-prow').length === 16`, 'proxy table'); await ev(`openProxy('1')`); await sleep(300); }],
    ['13-cai-dat-cau-hinh', async () => { await ev(`settingsDialog('config')`); await sleep(2500); }],
    ['14-cai-dat-he-thong', async () => { await ev(`settingsDialog('system')`); await sleep(1200); }],
    ['15-hop-xoa', async () => { await ev(`deleteDialog(S.snap.profiles.slice(0, 3).map((p) => p.id))`); await sleep(300); }],
    ['16-o-sua', async () => { await ev(`(() => { const b = document.querySelector('#rows [data-rmk]'); b?.click(); return !!b; })()`); await sleep(400); }],
    ['16b-o-nhom', async () => { await ev(`document.querySelector('#rows [data-cell^="group:"]').click()`); await sleep(400); }],
    ['17-menu-dong', async () => { await ev(`document.querySelector('#rows [data-menu]').click()`); await sleep(300); }],
    ['18-thong-bao', async () => { await ev(`toast('Đã lưu 3 profile', '')`); await sleep(400); }],
    ['12b-cai-dat-tu-tao', async () => { await OPEN(SIX); await ev(`openSettings('proxy', true)`); await until(`document.querySelectorAll('.q2-prow').length === 16`, 'proxy table'); await sleep(300); }],
    ['26-ca-lo-rong', async () => { await OPEN(SIX); await click('[data-px-mode="batch"]'); await sleep(300); }],
    ['26b-ca-lo-khoa', async () => { await OPEN(SIX); await click('[data-px-mode="batch"]'); await sleep(200); await ev(`document.querySelector('[data-pw-tag="mobile"]').click()`); await sleep(300); }],
    ['19-dan-co-chu', async () => { await ev(`openSettings('proxy', false)`); await until(`document.querySelectorAll('.q2-prow').length === 16`, 'proxy table'); await put('#q2-paste', '192.0.2.70:8000:kh70:pw70\n192.0.2.71:8000:kh71:pw71'); await put('#q2-paste-tag', 'mới'); await sleep(300); }],
  ];
  // not blurred: the picture is of the open editor
  const KEEP_FOCUS = new Set(['16-o-sua', '16b-o-nhom', '19-dan-co-chu']);
  // 800 px: one column
  const NARROW = [
    ['20-800-tao-email', async () => { await OPEN(SIX); }],
    ['21-800-tao-nhanh', async () => { await OPEN(); }],
    ['22-800-ket-qua', async () => { await ev(RESULT); await sleep(500); }],
    ['23-800-cai-dat', async () => { await ev(`openSettings('proxy', false)`); await until(`document.querySelectorAll('.q2-prow').length === 16`, 'proxy table'); await sleep(300); }],
  ];
  const probe = process.argv.includes('--probe') ? process.argv[process.argv.indexOf('--probe') + 1] : null;
  const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
  for (const [w, h, theme] of SIZES) {
    await size(w, h, theme);
    for (const [name, setup] of SCREENS) {
      if (only && !name.startsWith(only)) continue;
      await ev(`DLG().open && DLG().close(); closeMenu?.(); document.querySelectorAll('.toast').forEach((t) => t.remove()); document.querySelectorAll('#rows input:checked').forEach((c) => c.click()); document.querySelectorAll('.pop, .gp-pop').forEach((e) => e.remove()); if (S.jobs.delete('res')) renderActivity()`);
      await sleep(150);
      await setup();
      if (!KEEP_FOCUS.has(name)) await ev('document.activeElement?.blur()');
      await shot(name, w, theme);
      {
        // contrast and fit at every size (2560 too); the rest at 1440
        const c = await ev(CONTRAST);
        report.contrast.push({ name, theme: w === 1440 ? theme : `${theme} ${w}`, ...c });
        report.fit.push({ name, theme: w === 1440 ? theme : `${theme} ${w}`, ...(await ev(TEXTFIT)) });
      }
      if (w === 1440) {
        const bx = await ev(BOX);
        if (bx && theme === 'light') report.box.push({ name, ...bx });
        report.regions.push({ name, theme, ...(await ev(REGIONS)) });
        if (theme === 'light') report.ring.push({ name, ...(await ev(RING)) });
      }
      if (probe && (w === 1440 || process.env.UI_PROBE_ALL) && theme === 'light') console.log(name, JSON.stringify(await ev(probe)));
    }
  }
  if (SHOTS_ONLY) { console.log('shots only: done'); throw Object.assign(new Error('shots-only'), { quick: true }); }
  // no truncated IP / host:port / user in the proxy table at 1280, 1440 and 2560 (owner 2026-12-04, «show rõ ip ra»)
  for (const w of [1280, 1440, 2560]) {
    await size(w, 900, 'dark');
    await ev(`DLG().open && DLG().close()`);
    await ev(`openSettings('proxy', false)`);
    await until(`document.querySelectorAll('.q2-prow:not(.sk)').length > 0 && [...document.querySelectorAll('[data-q2-acc]')].some((e) => /:FAKE/.test(e.textContent))`, 'proxy rows with logins');
    const cut = await ev(`[...document.querySelectorAll('.q2-prow .q2-pip, .q2-prow .q2-phost, .q2-prow .q2-puser .q2-pu-t, .q2-prow .q2-pcode')].filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().width < 8).map((e) => e.textContent.trim().slice(0, 24))`);
    const flags = await ev(`[...new Set([...document.querySelectorAll('.q2-prow .q2-pcc')].map((e) => Math.round(e.getBoundingClientRect().left)))].length`);
    const rowHs = await ev(`[...new Set([...document.querySelectorAll('.q2-prow')].map((e) => Math.round(e.getBoundingClientRect().height)))].join()`);
    if (cut.length) fails.push(`proxy table ${w}: cut: ${cut.slice(0, 4).join(' | ')}`);
    if (flags !== 1) fails.push(`proxy table ${w}: the flag is at ${flags} different places`);
    if (rowHs !== '42') fails.push(`proxy table ${w}: row heights ${rowHs}`);
    await ev(`DLG().close()`);
  }
  // the page, the create dialog and Settings › Proxy at more widths (dark): nothing scales, the room goes to the columns
  for (const w of [1280, 2000, 3840]) {
    await size(w, 1100, 'dark');
    for (const [name, setup] of SCREENS.filter(([n]) => ['9-bang-profile', '5-proxy-tu-gan', '11-cai-dat-proxy'].includes(n))) {
      if (only && !name.startsWith(only)) continue;
      await ev(`DLG().open && DLG().close(); closeMenu?.(); document.querySelectorAll('#rows input:checked').forEach((c) => c.click())`);
      await sleep(150);
      await setup();
      await ev('document.activeElement?.blur()');
      await shot(name, w, 'dark');
    }
  }
  for (const theme of ['light', 'dark']) {
    await size(1440, 900, theme);
    await ev(`DLG().open && DLG().close()`);
    await sleep(500);
    for (const [kind, n] of [['nhanh', 2], ['nhanh', 6], ['email', 2], ['email', 6]]) {
      for (const mode of ['auto', 'batch', 'each']) {
        if (only && !'25-modes'.startsWith(only)) continue;
        await ev(`DLG().open && DLG().close()`);
        await sleep(100);
        await ev(kind === 'nhanh' ? `quickCreateDialog()` : `quickCreateDialog({ emails: ${JSON.stringify(SIX.slice(0, n))} })`);
        if (kind === 'nhanh') await ev(`setCount(${n})`);
        await sleep(200);
        await click(`[data-px-mode="${mode}"]`);
        if (mode === 'batch') await ev(`document.querySelector('[data-pw-tag="dân cư"]')?.click()`);
        await sleep(250);
        await ev('document.activeElement?.blur()');
        await shot(`25-${kind}-${n}-${mode}`, 1440, theme);
        await sleep(200);
        const f = await ev(TEXTFIT); const r = await ev(REGIONS);
        const bx = await ev(BOX);
        if (r.regions.length > 1) console.log('regions', kind, n, mode, theme, r.regions.join('+'));
        if (f.wrap.length) fails.push(`modes ${kind} ${n} ${mode} ${theme}: wrapped ${f.wrap.join(' | ')}`);
        if (bx && bx.hp > 85.05) fails.push(`modes ${kind} ${n} ${mode} ${theme}: dialog ${bx.hp} % high`);
        if (r.regions.length > 1) fails.push(`modes ${kind} ${n} ${mode} ${theme}: scroll regions ${r.regions.join(' + ')}`);
        if (n <= 6 && kind === 'email' && r.regions.filter((x) => !/q2-pxl/.test(x)).length) fails.push(`modes ${kind} ${n} ${mode} ${theme}: scrolls ${r.regions.join(' + ')}`);
      }
    }
  }
  for (const theme of ['light', 'dark']) {
    await size(800, 900, theme);
    for (const [name, setup] of NARROW) {
      if (only && !name.startsWith(only)) continue;
      await ev(`DLG().open && DLG().close(); closeMenu?.(); if (S.jobs.delete('res')) renderActivity()`);
      await sleep(150);
      await setup();
      await ev('document.activeElement?.blur()');
      await shot(name, 800, theme);
      report.fit.push({ name, theme, ...(await ev(TEXTFIT)) });
      report.regions.push({ name, theme, ...(await ev(REGIONS)) });
    }
  }
  // the body of "Tạo profile" is there when the dialog is (a look at the live page, 1.5 s after the open, saw the foot alone):
  // the picture of the dialog a moment after the open is as full as the one a second later; no animation on the dialog
  await size(1440, 900, 'light');
  const shotLen = async () => {
    const r = await ev(`(() => { const b = DLG().getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height }; })()`);
    return (await send('Page.captureScreenshot', { format: 'png', clip: { ...r, scale: 1 } })).result.data.length;
  };
  report.paint = [];
  for (const ms of [0, 100, 400]) {
    await ev(`DLG().open && DLG().close()`);
    await sleep(150);
    await ev(`quickCreateDialog({ emails: ${JSON.stringify(SIX)} })`);
    await sleep(ms);
    const early = await shotLen();
    await sleep(1500);
    const late = await shotLen();
    report.paint.push({ ms, early, late });
    if (early < late * 0.97) fails.push(`dialog body not yet painted ${ms} ms after the open (${early} / ${late})`);
  }
  report.anim = await ev(`(() => { const d = DLG(); return getComputedStyle(d).animationName + '|' + getComputedStyle(d).transitionDuration + '|' + getComputedStyle(d, '::backdrop').animationName; })()`);
  console.log('paint after open:', report.paint.map((x) => `${x.ms} ms ${x.early}/${x.late}`).join('; '), '· dialog animation / transition:', report.anim);
  // nothing under the table of the Profile page but the table's own foot (owner 2026-12-04, «phần bên dưới có thêm trợ giúp làm gì»)
  await size(1440, 900, 'light');
  await ev(`DLG().open && DLG().close()`);
  await sleep(200);
  report.below = await ev(`(() => { const w = document.querySelector('.list-wrap, .table-wrap'); const out = []; for (let e = w.nextElementSibling; e; e = e.nextElementSibling) if (e.getClientRects().length && e.getBoundingClientRect().height > 0) out.push((e.id || e.className || e.tagName) + ':' + e.textContent.trim().slice(0, 30)); return out; })()`);
  console.log('under the table:', report.below.length ? report.below.join(' | ') : 'nothing');
  if (report.below.length) fails.push(`under the table: ${report.below.join(' | ')}`);

  // ---- one scale at every width (owner 2026-12-04, «khi kéo rộng màn hình thì tỉ lệ UI tự to lên») ----
  // Type sizes and heights are the same from 900 to 3840 px; the page is not zoomed; nothing runs past the window; the side
  // margins stay 24-33 px; the dialogs stay centred and within 85 % of the height at 800 and 900.
  const FEEL = `(() => { const q = (s) => document.querySelector(s); const px = (e, k) => e ? getComputedStyle(e)[k] : null; const h = (e) => e ? Math.round(e.getBoundingClientRect().height * 100) / 100 : null;
    const bad = [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right > innerWidth + 1 && !e.closest('.sr-only, [hidden], .toasts, dialog:not([open])') && getComputedStyle(e).position !== 'fixed' && !e.closest('.table-wrap, .list-wrap'); }).map((e) => (e.id || e.className?.toString() || e.tagName).slice(0, 24));
    const wrap = q('.list-wrap, .table-wrap').getBoundingClientRect();
    return { zoom: getComputedStyle(document.documentElement).zoom, body: px(document.body, 'fontSize'), cell: px(q('#rows td'), 'fontSize'), btn: px(q('#rows .btn'), 'fontSize'), btnH: h(q('#rows .btn')), input: px(q('.search input, input[type=search]'), 'fontSize'), inputH: h(q('.search input, input[type=search]')), rowH: h(q('#rows tr[data-row]')),
      left: Math.round(wrap.left - document.querySelector('.shell').getBoundingClientRect().left), right: Math.round(innerWidth - document.documentElement.clientWidth + (document.documentElement.clientWidth - wrap.right)), sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, bad }; })()`;
  const DLGFEEL = `(() => { const d = DLG(); const r = d.getBoundingClientRect(); const q = (s) => d.querySelector(s); const h = (e) => e ? Math.round(e.getBoundingClientRect().height * 100) / 100 : null;
    return { centred: Math.abs(r.left - (innerWidth - r.right)) <= 20, hp: +((document.querySelector('dialog[open]')?.matches(':modal') === false ? 0 : r.height / innerHeight * 100)).toFixed(1), w: Math.round(r.width), title: getComputedStyle(q('h2')).fontSize, input: h(q('.input')), btn: h(q('.q2-foot .btn, .dlg-foot .btn')), btnFont: getComputedStyle(q('.q2-foot .btn, .dlg-foot .btn')).fontSize }; })()`;
  const WIDTHS = [900, 1024, 1280, 1440, 1700, 1799, 1800, 1801, 2000, 2299, 2300, 2560, 3000, 3440, 3600, 3840];
  report.sweep = [];
  for (const w of WIDTHS) {
    for (const h of [900, 800]) {
      await size(w, h, 'light');
      await ev(`DLG().open && DLG().close()`);
      await sleep(120);
      const page = h === 900 ? await ev(FEEL) : null;
      await ev(`quickCreateDialog({ emails: ${JSON.stringify(SIX)} })`);
      await sleep(250);
      const d = await ev(DLGFEEL);
      await ev(`DLG().close()`);
      report.sweep.push({ w, h, page, dlg: d });
    }
  }
  {
    const base = report.sweep[0];
    for (const g of report.sweep) {
      const at = `${g.w}x${g.h}`;
      if (g.page) {
        if (g.page.zoom !== '1' && g.page.zoom !== 'normal') fails.push(`${at}: page zoom ${g.page.zoom}`);
        for (const k of ['body', 'cell', 'btn', 'btnH', 'input', 'inputH', 'rowH']) if (g.page[k] !== base.page[k]) fails.push(`${at}: ${k} ${g.page[k]} (900 px: ${base.page[k]})`);
        if (g.page.sideways > 0) fails.push(`${at}: sideways scroll ${g.page.sideways}`);
        if (g.page.bad.length) fails.push(`${at}: past the window: ${g.page.bad.slice(0, 3).join(', ')}`);
        if (g.page.left < 24 || g.page.left > 33) fails.push(`${at}: side margin ${g.page.left}`);
      }
      if (!g.dlg.centred) fails.push(`${at}: dialog not centred`);
      if (g.dlg.hp > 85.05) fails.push(`${at}: dialog ${g.dlg.hp} % high`);
      const b = report.sweep.find((x) => x.h === g.h && x.w === 1440);
      for (const k of ['title', 'input', 'btn', 'btnFont']) if (g.w >= 900 && g.dlg[k] !== b.dlg[k]) fails.push(`${at}: dialog ${k} ${g.dlg[k]} (1440: ${b.dlg[k]})`);
    }
    console.log('sweep:', report.sweep.filter((g) => g.page).map((g) => `${g.w}: ${g.page.body}/${g.page.btnH}/${g.page.inputH}/${g.page.rowH} dlg ${g.dlg.w}`).join(' · '));
  }

  // ---- the first paint of Cài đặt › Proxy with an AdsPower that answers in 5 s ----
  const SETTINGS_ROWS = `new Promise((done) => { const t0 = performance.now(); openSettings('proxy', false); const tick = () => { if (document.querySelectorAll('.q2-prow:not(.sk)').length > 0) return done(Math.round(performance.now() - t0)); if (performance.now() - t0 > 12000) return done(-1); requestAnimationFrame(tick); }; tick(); })`;
  const RAIL = `(() => { const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)].join(','); }; return [r('#q2-paste'), r('#q2-paste-tag'), r('#q2-px-add')].join(' | '); })()`;
  const reload = async () => { await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` }); await until('typeof S !== "undefined" && !!S.vault && typeof PXB !== "undefined"', 'page loaded'); };
  await size(1440, 900, 'dark');
  report.first = {};
  // (a) the page holds a list: rows at once, the table never blank, however slow AdsPower is
  proxyDelay = 0; ui = mkBook(); await reload(); await until('PXB.proxies && PXB.proxies.length > 0', 'book read');
  proxyDelay = 5000;
  await ev(`DLG().open && DLG().close()`);
  report.first.page = await ev(SETTINGS_ROWS);
  if (!(report.first.page >= 0 && report.first.page <= 150)) fails.push(`Settings with a list in the page: rows after ${report.first.page} ms (want <= 150)`);
  await ev(`DLG().close()`);
  // (b) a blank page, the server has a warm copy: the first read comes from the copy
  proxyDelay = 0; ui = mkBook(); await ui.warm(); proxyDelay = 5000;
  await reload();
  await ev(`DLG().open && DLG().close()`);
  report.first.warm = await ev(SETTINGS_ROWS);
  if (!(report.first.warm >= 0 && report.first.warm <= 400)) fails.push(`Settings, blank page, warm server: rows after ${report.first.warm} ms (want <= 400)`);
  await ev(`DLG().close()`);
  // (c) nothing anywhere (cold server, AdsPower 5 s): no false numbers, the rail and the table in their places, nothing moves when the rows come
  proxyDelay = 5000; ui = mkBook();
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await until('typeof S !== "undefined" && !!S.vault', 'page up');
  await ev(`openSettings('proxy', false)`);
  const early = [];
  for (const ms of [100, 900]) {
    await sleep(ms === 100 ? 100 : 800);
    early.push({ ms, rail: await ev(RAIL), text: await ev(`DLG().innerText`), skeleton: await ev(`document.querySelectorAll('.q2-prow.sk').length`), head: await ev(`!!document.querySelector('.q2-phead')`) });
    if (SHOTS) fs.writeFileSync(path.join(SHOTS, `${TAG}-24-proxy-dang-tai-${ms}ms-1440-dark.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  }
  for (const e of early) {
    if (/\b0 proxy|Tất cả\s*0|Sắp có/.test(e.text)) fails.push(`loading ${e.ms} ms: false text: ${e.text.match(/\b0 proxy|Tất cả\s*0|Sắp có/)[0]}`);
    if (!e.skeleton || !e.head) fails.push(`loading ${e.ms} ms: no skeleton rows under a head row`);
  }
  await until(`document.querySelectorAll('.q2-prow:not(.sk)').length > 0`, 'rows after the slow read');
  await sleep(300);
  const after = await ev(RAIL);
  if (early[0].rail !== after) fails.push(`the rail moved when the rows came: ${early[0].rail} -> ${after}`);
  report.first.cold = { early: early.map((e) => `${e.ms} ms ${e.skeleton} skeleton rows`), railSame: early[0].rail === after };
  proxyDelay = 0;
  // the logins: user:pass in the account column of Settings › Proxy only, and gone when it closes
  await until(`[...document.querySelectorAll('[data-q2-acc]')].some((e) => /:FAKE/.test(e.textContent))`, 'logins read');
  report.first.accounts = await ev(`[...document.querySelectorAll('[data-q2-acc]')].slice(0, 2).map((e) => e.textContent.replace('User ', '').replace(/FAKEPw[^ ]*/, 'pass')).join(' | ')`);
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, `${TAG}-24-proxy-tai-khoan-1440-dark.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  await ev(`DLG().close()`);
  await sleep(100);
  const leak = await ev(`SET.acc === null || SET.acc === undefined`);
  if (!leak) fails.push('the logins are still in the page after Settings closed');
  await ev(`quickCreateDialog({ emails: ${JSON.stringify(SIX)} })`);
  await sleep(300);
  const inCreate = await ev(`document.documentElement.outerHTML.includes('FAKEPw')`);
  if (inCreate) fails.push('a password is in the page outside Settings › Proxy');
  await ev(`DLG().close()`);
  proxyDelay = 0; ui = mkBook();
  console.log('first paint of Settings: page copy', report.first.page, 'ms · warm server', report.first.warm, 'ms · cold:', report.first.cold.early.join(', '), '· rail same', report.first.cold.railSame, '· logins:', report.first.accounts);
  // side margins of the page at four widths (screen px)
  for (const [w, h] of [[1440, 900], [2000, 1200], [2560, 1440], [3840, 2000]]) {
    await size(w, h, 'light');
    await ev('DLG().open && DLG().close()');
    await sleep(300);
    report.margins.push({ w, ...(await ev(`(() => { const a = document.querySelector('.bar > :first-child').getBoundingClientRect(); const bar = document.querySelector('.bar'); const t = document.querySelector('.list-wrap, .table-wrap').getBoundingClientRect(); const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1; const k = 1; return { z, topLeft: +((a.left - document.querySelector('.shell').getBoundingClientRect().left) * k).toFixed(1), tableLeft: +((t.left - document.querySelector('.shell').getBoundingClientRect().left) * k).toFixed(1), tableRight: +((innerWidth - t.right * k) - 15).toFixed(1), innerWidth, cw: document.documentElement.clientWidth, tr: t.right }; })()`)) });
  }
  // v23: every file the page asks for must be one that the real server serves: src/ui/server.js has a fixed whitelist (STATIC), and the lab and
  // these scripts serve the whole folder, so a new file passes everywhere here and is a 404 on the live page (it happened with three CSS files).
  {
    const serverText = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'server.js'), 'utf8');
    const allowed = new Set([...serverText.slice(serverText.indexOf('const STATIC = {'), serverText.indexOf('};', serverText.indexOf('const STATIC = {'))).matchAll(/'(\/[^']*)'\s*:/g)].map((m) => m[1]));
    const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
    const asked = [...html.matchAll(/<(?:link|script)\b[^>]*?\b(?:href|src)="(\/[^"#]*)"/g)].map((m) => m[1]);
    const missing = asked.filter((u) => !allowed.has(u));
    console.log(`static files: index.html asks for ${asked.join(', ')}; server.js serves ${[...allowed].join(', ')}`);
    if (!asked.length || !allowed.size) fails.push('static whitelist check read nothing');
    for (const u of missing) fails.push(`index.html asks for ${u}, which src/ui/server.js does not serve (404 on the live page)`);
  }
  // v23: the window of a Mac app: sidebar 208 px from 1600 (56 px rail below), one unified toolbar, controls 28 px, Cài đặt a section (not a modal)
  report.window = [];
  for (const [w, h, side] of [[1700, 900, 208], [1440, 900, 56]]) {
    await size(w, h, 'light');
    await ev('DLG().open && DLG().close()');
    await sleep(350);
    const m = await ev(`(() => {
      const r = (s) => document.querySelector(s)?.getBoundingClientRect();
      const hs = (list) => [...document.querySelectorAll(list)].filter((e) => e.getClientRects().length && !e.closest('.grid, #rows, [hidden]')).map((e) => [e.id || e.className, Math.round(e.getBoundingClientRect().height)]);
      return { side: r('#side')?.width, shell: r('.shell')?.left, bar: r('.top')?.height, tabRow: !!document.querySelector('.top .tabs, .top nav, header .nav-item'),
        items: [...document.querySelectorAll('.nav-item')].map((e) => e.closest('#side') ? 1 : 0).join(''), settingsInSide: !!document.querySelector('#side #btn-settings'),
        labels: getComputedStyle(document.querySelector('#side .nav-label')).display, title: document.querySelector('#page-title')?.textContent, titleSize: getComputedStyle(document.querySelector('#page-title')).fontSize,
        controls: hs('.top .btn, .top .icon-btn, .top .search-field .input, #filters.seg').slice(0, 20) , filters: [...document.querySelectorAll('#filters .seg-btn')].map((e) => Math.round(e.getBoundingClientRect().height)) };
    })()`);
    if (m.side !== side) fails.push(`window ${w}: sidebar ${m.side} px, want ${side}`);
    if (m.shell !== side) fails.push(`window ${w}: content starts at ${m.shell}, want ${side}`);
    if (m.bar !== 52) fails.push(`window ${w}: toolbar ${m.bar} px high, want 52`);
    if (m.tabRow) fails.push(`window ${w}: a top tab row is still there`);
    if (m.items !== '1111' || !m.settingsInSide) fails.push(`window ${w}: the four items and Cài đặt belong in the sidebar (${m.items})`);
    if ((side === 208) !== (m.labels !== 'none')) fails.push(`window ${w}: sidebar labels ${m.labels}`);
    if (m.titleSize !== '17px') fails.push(`window ${w}: section title ${m.titleSize}, want 17px`);
    for (const [n, hh] of m.controls) if (hh !== 28) fails.push(`window ${w}: ${n} is ${hh} px high, want 28`);
    // Cài đặt: a section laid beside the sidebar, not a modal: the sidebar stays clickable, there is no backdrop on top
    await ev(`openSettings('proxy', false)`);
    await sleep(350);
    const st = await ev(`(() => { const d = DLG(); const b = d.getBoundingClientRect(); const it = document.querySelector('#side .nav-item[data-tab="quality"]').getBoundingClientRect();
      const hit = document.elementFromPoint(it.left + it.width / 2, it.top + it.height / 2);
      return { modal: d.matches(':modal'), left: Math.round(b.left), right: Math.round(b.right), top: Math.round(b.top), bottom: Math.round(b.bottom), side: !!hit?.closest('#side'), head: Math.round(d.querySelector('.q2-head').getBoundingClientRect().height),
        btn: [...d.querySelectorAll('.btn, .q2-tabs > button')].filter((e) => e.getClientRects().length).map((e) => Math.round(e.getBoundingClientRect().height)) }; })()`);
    if (st.modal) fails.push(`window ${w}: Cài đặt is a modal dialog`);
    if (st.left !== side || st.top !== 0 || st.bottom !== h) fails.push(`window ${w}: Cài đặt covers ${st.left}..${st.right} x ${st.top}..${st.bottom}, want the content area`);
    if (!st.side) fails.push(`window ${w}: the sidebar is covered while Cài đặt is open`);
    if (st.head !== 96) fails.push(`window ${w}: Cài đặt head ${st.head} px, want 96 (toolbar 52 + the three parts + 8)`);
    // the footer is pinned to the bottom of the section in all three parts (a grader saw Cấu hình profile's footer float at 660 of 900)
    const feet = [];
    for (const part of ['proxy', 'config', 'system']) {
      await ev(`openSettings('${part}', false)`);
      await sleep(600);
      feet.push(await ev(`(() => { const f = document.querySelector('#q2-sf').getBoundingClientRect(); const d = DLG().getBoundingClientRect(); return '${part}:' + Math.round(f.top) + '-' + Math.round(f.bottom) + ' of ' + Math.round(d.height); })()`));
    }
    if (new Set(feet.map((x) => x.split(':')[1])).size !== 1 || !feet[0].includes(`-${h} of ${h}`)) fails.push(`window ${w}: Cài đặt footer differs between the parts or floats: ${feet.join(' | ')}`);
    console.log(`footer ${w}: ${feet.join(' | ')}`);
    // Hệ thống: both groups on one row rhythm (36 px) and their tops on one line
    await ev(`openSettings('system', false)`);
    await sleep(500);
    const rhythm = await ev(`(() => { const vis = (e) => e.getClientRects().length > 0; const rows = [...document.querySelectorAll('.sys-row')].filter(vis).map((r) => Math.round(r.getBoundingClientRect().height)); const tops = [...document.querySelectorAll('.sys-card')].filter(vis).map((c) => Math.round(c.getBoundingClientRect().top)); return { rows: [...new Set(rows)], tops: [...new Set(tops)] }; })()`);
    if (rhythm.rows.join() !== '36' || rhythm.tops.length !== 1) fails.push(`window ${w}: Hệ thống rows ${rhythm.rows} px, group tops ${rhythm.tops} (want 36 px and one top)`);
    console.log(`system rhythm ${w}: rows ${rhythm.rows} tops ${rhythm.tops}`);
    report.window.push({ w, ...m, set: st });
    await ev(`DLG().close()`);
    await sleep(150);
  }
  // v26 B: the three parts (Proxy / Cấu hình profile / Hệ thống) start at the left edge of the content, in every part and in the visit from the create box
  for (const w of [1280, 1440, 1920, 2560]) {
    await size(w, 900, 'light');
    await ev('DLG().open && DLG().close()');
    for (const [part, fromCreate] of [['proxy', false], ['config', false], ['system', false], ['proxy', true]]) {
      if (fromCreate) { await ev(`quickCreateDialog()`); await sleep(300); }
      await ev(`openSettings('${part}', ${fromCreate})`);
      await sleep(500);
      const a = await ev(`(() => { const d = DLG(); const t = d.querySelector('.q2-tabs'); const first = [...d.querySelectorAll('#q2-sb > *')].find((e) => e.getClientRects().length); const b = d.querySelector('.q2-tabs button'); return { tabs: t.getBoundingClientRect().left, col: first ? first.getBoundingClientRect().left : null, size: getComputedStyle(b).fontSize, foot: Math.round(d.querySelector('#q2-sf').getBoundingClientRect().top) }; })()`);
      if (a.col === null || Math.abs(a.tabs - a.col) > 1) fails.push(`settings ${w} ${part}${fromCreate ? ' (from create)' : ''}: tabs at x ${a.tabs}, content at ${a.col}`);
      if (a.size !== '15px') fails.push(`settings ${w}: tab text ${a.size}, want 15px`);
      console.log(`settings tabs ${w} ${part}${fromCreate ? ' from-create' : ''}: tabs x ${a.tabs}, content x ${a.col}, foot ${a.foot}`);
    }
    await ev('DLG().open && DLG().close()');
  }
  console.log('window:', report.window.map((x) => `${x.w}: sidebar ${x.side}, toolbar ${x.bar}, title ${x.titleSize}, controls ${[...new Set(x.controls.map((c) => c[1]))].join('/')} px, Cài đặt ${x.set.left}..${x.set.right} modal ${x.set.modal}`).join(' · '));
  // the right edge keeps 15 px for a classic scrollbar (scrollbar-gutter: stable, from before this style); it is taken off here
  for (const c of report.contrast) { if (c.bad.length) fails.push(`contrast ${c.name} ${c.theme}: ${c.min} ${JSON.stringify(c.bad.slice(0, 3))}`); }
  for (const r of report.ring) if (r.miss.length) fails.push(`no focus ring ${r.name}: ${r.miss.join(', ')}`);
  for (const f of report.fit) { if (f.wrap.length) fails.push(`wrapped ${f.name} ${f.theme}: ${f.wrap.join(' | ')}`); if (f.clip.length) fails.push(`clipped ${f.name} ${f.theme}: ${f.clip.join(' | ')}`); }
  // at most one scroll region in a dialog; none for a request of six emails or fewer; no row of a list cut at its edge
  const NONE = /^(1-|2-|3-|5-|7-|8-|10-|15-)/;
  for (const g of report.regions) {
    if (g.regions.length > 1) fails.push(`scroll regions ${g.name} ${g.theme}: ${g.regions.join(' + ')}`);
    if (NONE.test(g.name) && g.regions.filter((r) => !/^q2-(names|pk)$/.test(r)).length && !/^20|^21|^22/.test(g.name)) fails.push(`scrolls ${g.name} ${g.theme}: ${g.regions.join(' + ')}`) /* v26 F: the names field and the "Đã chọn" list scroll inside by design */;
    if (g.cut.length && !/^8-/.test(g.name)) fails.push(`row cut ${g.name} ${g.theme}: ${g.cut.slice(0, 3).join(' | ')}`);
  }
  for (const b of report.box) { if (b.hp > 85.05) fails.push(`dialog ${b.name} ${b.hp}% high`); }
  for (const m of report.margins) { if (m.tableLeft < 23.5 || m.tableLeft > 33.5 || m.tableRight < 23.5 || m.tableRight > 33.5) fails.push(`side margin ${m.w}: ${m.tableLeft} / ${m.tableRight}`); }
  const minOf = (t) => Math.min(...report.contrast.map((c) => c.kinds[t] ?? 99));
  console.log(`contrast min: text ${minOf('text')}, label ${minOf('label')}, placeholder ${minOf('placeholder')}, switched off (>= 3) ${minOf('disabled')}; screens ${report.contrast.length}`);
  console.log(`text fit: ${report.fit.reduce((a, f) => a + f.n, 0)} labels/buttons checked, ${report.fit.reduce((a, f) => a + f.wrap.length, 0)} wrapped, ${report.fit.reduce((a, f) => a + f.clip.length, 0)} cut`);
  console.log('focus rings:', report.ring.map((r) => `${r.name} ${r.n - r.miss.length}/${r.n}`).join('; '));
  console.log('scroll regions:', report.regions.filter((g) => g.theme === 'light').map((g) => `${g.name} ${g.regions.length}`).join('; '));
  console.log('dialogs (1440x900, light):', report.box.map((b) => `${b.name} ${b.hp}% high ${b.wp}% wide scroll ${b.scroll}`).join('; '));
  console.log('side margins:', report.margins.map((m) => `${m.w}: z${m.z} left ${m.tableLeft} right ${m.tableRight} (bar ${m.topLeft}; iw ${m.innerWidth} cw ${m.cw} tr ${m.tr})`).join('; '));
  if (fails.length) { console.log('FAIL:\n  ' + fails.join('\n  ')); code = 1; } else console.log('PASS: measures held');
  console.log('shots done');
} catch (err) {
  if (err.quick) { code = 0; } else quiet.error(`FAIL: ${err.message}\n${String(err.stack).split('\n').slice(0, 4).join('\n')}`);
  if (!err.quick) code = 1;
} finally {
  Object.assign(console, quiet);
  clearTimeout(limit);
  cleanup();
}
process.exit(code);
