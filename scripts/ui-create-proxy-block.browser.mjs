#!/usr/bin/env node
// The proxy block of "Tạo profile" in a real headless Chrome (1440x900 and 2560x1440): always shown, paste box there
// at once while every read is still pending, one choice, no layout shift, keyboard path. --before: only the pictures
// of the old screen (same states). Fake CLI with invented data; nothing reaches AdsPower. Not part of `npm test`.
//   node scripts/ui-create-proxy-block.browser.mjs [--shots <dir>] [--tag truoc|sau] [--before]    exit 0 pass, 1 fail, 2 no Chrome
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

const PUB = process.env.UI_PUB ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'public');
const CHROME = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TOKEN = 'tok-' + Math.random().toString(16).slice(2);
const PASS = 'FAKEPw5521xq';
const BEFORE = process.argv.includes('--before');
const TAG = process.argv.includes('--tag') ? process.argv[process.argv.indexOf('--tag') + 1] : BEFORE ? 'truoc' : 'sau';
let slow = 0; // ms every proxy / account read waits (the page must not wait for them)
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
const TABLE = process.argv.includes('--table'); // the Settings › Proxy table: 3 profiles on one proxy, a host-named one, a lost one
if (TABLE) proxies[2].host = 'pw177.example.org';
const configOf = (p) => ({ proxy_soft: 'other', proxy_type: p.type, proxy_host: p.host, proxy_port: p.port, proxy_user: p.user, proxy_password: p.password });
const profiles = NAMES.map((n, i) => ({ profile_id: `p${i + 1}`, profile_no: String(i + 7), name: `${n}.nguyen@example.com`, ip_country: 'vn', group_id: '0', user_proxy_config: configOf(proxies[i]) }));
if (TABLE) for (const i of [1, 2]) profiles[i].user_proxy_config = configOf(proxies[0]);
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
      if (slow && /^\/api\/(proxy-book|proxy-countries|vault)/.test(url.pathname) && req.method === 'GET') await sleep(slow);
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
  const put = (sel, value, type = 'input') => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('${type}', { bubbles: true })); })()`);
  const size = async (w, h, theme = 'dark') => {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await sleep(250);
  };
  const faults = [];
  const shot = async (name, w, theme) => {
    if (SHOTS) fs.writeFileSync(path.join(SHOTS, `${TAG}-${name}-${w}-${theme}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  };
  const SIZES = [[1440, 900, 'light'], [1440, 900, 'dark'], [2560, 1440, 'dark']];
  await send('Runtime.enable');
  await size(1440, 900);
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await until('typeof S !== "undefined" && !!S.vault && PXB.on === true', 'page loaded, proxy book on');
  const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
  const SIX = ['an.tran', 'binh.le', 'chi.vu', 'dung.ho', 'hai.pham', 'lan.ngo'].map((x) => `${x}@example.com`);
  if (TABLE) {
    await ev(`REACH.by.set('15', 'lost'); REACH.at = Date.now()`);
    await ev(`openSettings('proxy', false)`);
    await until(`document.querySelectorAll('.q2-prow').length === 16`, 'the proxy table');
    await sleep(600);
    const grab = async (name, w, theme) => { await ev('document.activeElement?.blur()'); await shot(name, w, theme); };
    for (const [w, h, theme] of SIZES) {
      await size(w, h, theme);
      await ev(`closeProxy?.(); renderSettings()`);
      await sleep(300);
      await grab('bang-proxy', w, theme);
      const m = await ev(`(() => { const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1; const rows = [...document.querySelectorAll('.q2-prow')]; const col1 = rows.map((r) => r.querySelector('.q2-pc').getBoundingClientRect().width / z); return { rowH: [...new Set(rows.map((r) => Math.round(r.getBoundingClientRect().height / z)))], col1: Math.round(Math.max(...col1)), line2: rows.slice(0, 3).map((r) => r.querySelectorAll('.q2-pc')[0].querySelector('.q2-pline').innerText.replace(/\\s+/g, ' ')), name: rows.slice(0, 3).map((r) => r.querySelector('.q2-pname').innerText.trim()) }; })()`);
      console.log(`${w} bảng proxy: dòng ${m.rowH} px, cột 1 ${m.col1} px; tên ${JSON.stringify(m.name)}; dòng 2 ${JSON.stringify(m.line2)}`);
      await ev(`openProxy('1')`);
      await sleep(300);
      await grab('bang-proxy-chi-tiet', w, theme);
    }
    console.log('PASS (table pictures)');
    process.exit(0);
  }
  // Each state: how to get there. The same names for the old and the new screen.
  const OPEN = (emails) => ev(`quickCreateDialog(${emails ? `{ emails: ${JSON.stringify(emails)} }` : ''})`);
  const STATES = BEFORE ? [
    ['1-profile', async () => { await OPEN(); }],
    ['1-profile-chon', async () => { await OPEN(); await click('#q2-px-open'); await ev(`document.querySelector('#q2-px-0').click()`); }],
    ['6-email', async () => { await OPEN(SIX); }],
    ['6-email-chon', async () => { await OPEN(SIX); await click('#q2-px-open'); await click('#q2-pw-rows summary'); await ev(`document.querySelector('#q2-px-1').click()`); }],
    ['dang-loc', async () => { await OPEN(SIX); await click('#q2-px-open'); await click('#q2-pw-rows summary'); await ev(`document.querySelector('#q2-px-0').click()`); }],
    ['quay-lai', async () => { await OPEN(); await click('#q2-to-set'); await sleep(500); }],
  ] : [
    ['1-profile', async () => { await OPEN(); }],
    ['1-profile-chon', async () => { await OPEN(); await click('#q2-px-0'); }],
    ['6-email', async () => { await OPEN(SIX); }],
    ['6-email-chon', async () => { await OPEN(SIX); await click('[data-px-mode="each"]'); await click('#q2-px-1'); }],
    ['dang-loc', async () => { await OPEN(SIX); await click('[data-px-mode="each"]'); await click('#q2-px-0'); await ev(`document.querySelector('#gp-filter').focus()`); await send('Input.insertText', { text: 'mobile' }); }],
    ['quay-lai', async () => { await OPEN(); await click('#q2-to-set'); await sleep(500); }],
  ];
  const MEASURE = `(() => { const dlg = document.querySelector('#dlg'); const d = dlg.getBoundingClientRect(); const body = dlg.querySelector('.q2-body');
    const seen = (e) => e.getClientRects().length > 0;
    const long = [...dlg.querySelectorAll('button, .q2-rlab, h2, h3, .pw-note, .q2-sum span')].filter(seen).filter((e) => !e.closest('.cr-px, .gp-pop, .cr-pk, .pp-t')).map((e) => e.innerText.trim()).filter((t) => t.split(/\\s+/).filter((w) => w !== '·').length > 6);
    const pop = document.querySelector('#gp-pop'); const go = dlg.querySelector('#q2-go').getBoundingClientRect(); const pr = pop?.getBoundingClientRect();
    const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    const rows = pop ? [...pop.querySelectorAll('.gp-item')].map((e) => Math.round(e.getBoundingClientRect().height / z)) : [];
    const bb = body.getBoundingClientRect();
    return { hp: +(d.height / innerHeight * 100).toFixed(1), scroll: body.scrollHeight - body.clientHeight, long, rows,
      overlap: pr ? !(pr.right <= go.left || pr.left >= go.right || pr.bottom <= go.top || pr.top >= go.bottom) : false,
      inBody: pr ? pr.top >= bb.top - 1 && pr.bottom <= bb.bottom + 1 : true, popH: pr ? Math.round(pr.height) : 0, geo: pr ? [pr.top, pr.bottom, bb.top, bb.bottom].map(Math.round).join() : '' }; })()`;
  const SNAP = `[...document.querySelectorAll('#dlg, #dlg .q2-head, #dlg .q2-foot, #dlg .cr-form > *, #dlg .q2-blk > *, #dlg .q2-blk .q2-r > *, #dlg .cr-pick')].map((e) => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(Math.round).join(','); }).join('|')`;
  const KEYS = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27 };
  const key = async (k) => {
    const o = { key: k, code: k, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k] };
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...o });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...o });
    await sleep(80);
  };
  const state = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return e ? { text: e.innerText.trim().replace(/\\s+/g, ' '), disabled: Boolean(e.disabled), hidden: e.getClientRects().length === 0 } : null; })()`);
  const SEEN = {};
  for (const [w, h, theme] of SIZES) {
    await size(w, h, theme);
    for (const [name, setup] of STATES) {
      await ev('DLG().open && DLG().close()');
      await setup();
      await sleep(450);
      if (!BEFORE && name !== 'quay-lai') {
        const m = await ev(MEASURE);
        const at = `${w} ${name}`;
        if (m.hp > 85) faults.push(`${at}: cao ${m.hp} %`);
        if (m.scroll > 0 && !/dang-loc/.test(name)) faults.push(`${at}: thân cuộn ${m.scroll}`);
        if (m.long.length) faults.push(`${at}: quá 6 từ: ${m.long.join(' | ')}`);
        if (m.overlap) faults.push(`${at}: danh sách che nút Tạo`);
        if (!m.inBody) faults.push(`${at}: danh sách ra ngoài thân hộp ${m.geo}`);
        if (m.rows.some((r) => r > 44)) faults.push(`${at}: dòng proxy cao ${Math.max(...m.rows)}`);
        SEEN[at] = { hp: m.hp, scroll: m.scroll, popH: m.popH, rowH: m.rows.length ? Math.max(...m.rows) : 0 };
        console.log(`${at}: cao ${m.hp} %, thân cuộn ${m.scroll}, danh sách ${m.popH} px, dòng ${m.rows.length ? Math.max(...m.rows) : '-'} px`);
      }
      await ev('document.activeElement?.blur()');
      await shot(name, w, theme);
    }
  }
  if (!BEFORE) {
    // ---- the paste box and the create button do not wait for any read (100 ms after opening, reads still pending) ----
    for (const [w, h] of [[1440, 900], [2560, 1440]]) {
      await size(w, h, 'light');
      await ev('DLG().open && DLG().close()');
      await ev('PXB.on = false; PXB.proxies = null; PXB.at = 0; PXC.map = null; PXC.at = 0; S.vault = S.vault');
      slow = 2500;
      const seen = await ev(`new Promise((done) => { quickCreateDialog(); setTimeout(() => { const t = document.querySelector('#pw-text'); const go = document.querySelector('#q2-go');
        done({ box: Boolean(t) && t.getClientRects().length > 0 && !t.disabled, go: go.disabled, spin: document.querySelectorAll('#dlg .spin').length, pending: Boolean(PXB.loading), pick: document.querySelector('#q2-px-0')?.innerText.trim() ?? '', block: Boolean(document.querySelector('#q2-px')) }); }, 100); })`);
      assert.deepEqual(seen, { box: true, go: false, spin: 0, pending: true, pick: 'Tự gán', block: true }, `${w}: 100 ms after opening`);
      console.log(`${w}: 100 ms sau khi mở: ô dán hiện, nút Tạo mở, ${seen.spin} vòng xoay, đọc proxy vẫn chờ`);
      await until(`!PXB.loading && PXB.on && !!PXC.map`, 'reads done');
      slow = 0;
      await until(`document.querySelector('#q2-px-0').innerText.trim() === 'Tự gán · còn 10 trống'`, 'free count shown');
      assert.equal((await state('#q2-go')).disabled, false);
    }
    await size(1440, 900, 'light');
    // ---- the old ways are gone ----
    assert.equal(await ev(`!!document.querySelector('#q2-px-open, #q2-pxp') || /Tùy chọn proxy|Dán danh sách|Xong chọn proxy/.test(DLG().innerText)`), false);
    // ---- keyboard: ↑↓ open, filter, Enter takes, Esc closes the list only; focus is visible; nothing shifts ----
    await ev('DLG().open && DLG().close()');
    await OPEN();
    await ev(`REACH.by.set('9', 'lost'); updateCreate()`);
    await ev(`document.querySelector('#q2-px-0').focus()`);
    const before = await ev(SNAP);
    const ring = await ev(`(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle !== 'none' || s.boxShadow !== 'none'; })()`);
    assert.ok(ring, 'the focused choice shows a ring');
    await key('ArrowDown');
    assert.equal(await ev(`!!document.querySelector('#gp-pop') + '|' + document.activeElement.id + '|' + !!document.querySelector('#gp-filter')`), 'true|gp-filter|true', 'the list opens with the filter in focus (more than 8)');
    const rowsText = await ev(`[...document.querySelectorAll('#gp-pop .gp-item')].map((e) => e.innerText.trim().replace(/\\s+/g, ' '))`);
    assert.equal(rowsText[0], 'Tự gán · còn 9 trống', 'one proxy is lost: 9 left');
    assert.ok(rowsText.some((t) => /Mất kết nối/.test(t)), 'a lost proxy is marked');
    assert.equal(await ev(`document.querySelector('#gp-pop .gp-item[aria-disabled="true"]').closest('#gp-pop') !== null && !!document.querySelector('#gp-pop .gp-item[aria-disabled="true"]')`), true);
    await ev(`document.querySelector('#gp-pop .gp-item[aria-disabled="true"]').click()`);
    assert.equal(await ev(`!!document.querySelector('#gp-pop') + '|' + JSON.stringify(Q.px)`), 'true|{}', 'a lost proxy cannot be taken');
    await key('ArrowDown');
    await key('ArrowDown');
    assert.equal(await ev(`document.querySelector('#gp-pop .gp-item.at')?.dataset.opt`), '2', 'the marker moves');
    await send('Input.insertText', { text: 'mobile' });
    await sleep(120);
    const filtered = await ev(`[...document.querySelectorAll('#gp-pop .gp-item')].map((e) => e.innerText.trim().replace(/\\s+/g, ' '))`);
    assert.ok(filtered.length > 0 && filtered.length < 5 && !filtered.some((t) => /dân cư/.test(t)), `filtered: ${filtered.join(' | ')}`);
    await key('Enter');
    const chosen = await ev(`JSON.stringify(Q.px) + '|' + !!document.querySelector('#gp-pop') + '|' + document.activeElement.id + '|' + DLG().open`);
    assert.match(chosen, /^\{"#0":"\d+"\}\|false\|q2-px-0\|true$/, 'Enter takes it, the list closes, the focus returns');
    assert.equal(await ev(SNAP), before, 'choosing shifts nothing');
    assert.match((await state('#q2-px-0')).text, /^(HTTP|SOCKS5) .*mobile$/);
    await key('ArrowUp');
    assert.equal(await ev(`!!document.querySelector('#gp-pop')`), true);
    await key('Escape');
    assert.equal(await ev(`!!document.querySelector('#gp-pop') + '|' + DLG().open + '|' + document.activeElement.id`), 'false|true|q2-px-0', 'Esc closes the list only');
    assert.equal((await state('#q2-go')).disabled, false);
    // ---- the paste box reads the fields at once; no password shows ----
    await put('#pw-text', `192.0.2.50:8000:kh01:${PASS}\nsocks5://kh02:${PASS}@192.0.2.51:1080\n192.0.2.52`);
    const read = await ev(`[...document.querySelectorAll('.pp-t tbody tr')].map((r) => [...r.cells].map((c) => c.innerText.trim().replace(/\\s+/g, ' ')).join('|'))`);
    assert.match(read[0], /^192\.0\.2\.50:8000\|kh01\|••••••\s*Hiện\|/);
    assert.match(read[1], /^192\.0\.2\.51:1080\|kh02\|••••••\s*Hiện\|SOCKS5/);
    assert.equal(read[2], 'Dòng 3: Thiếu cổng');
    assert.equal(await ev(`DLG().innerHTML.includes('${PASS}') || DLG().innerText.includes('${PASS}')`), false, 'the password is not on the page as text');
    assert.equal((await state('#q2-go')).disabled, true);
    await put('#pw-text', `192.0.2.60:8000:kh60:${PASS}`);
    await until(`!document.querySelector('#q2-go').disabled`, 'ready');
    await ev(`document.querySelector('#pw-text').focus()`);
    await key('Enter');
    await until(`!Q.pp.adding && Q.pp.first.length === 1`, 'added with Enter');
    await until(`!!document.querySelector('#q2-px-0 .px-name') && !document.querySelector('#q2-go').disabled`, 'the new proxy is chosen once its country is known');
    assert.equal(await ev(`document.querySelector('#q2-px-0').innerText.includes('192.0.2.60') || !!PXB.proxies.find((x) => x.host === '192.0.2.60')`), true);
    await ev(`document.querySelector('#q2-px-0').click()`);
    assert.equal(await ev(`document.querySelector('#gp-pop .gp-item[aria-current="true"]')?.innerText.includes('192.0.2.60')`), true, 'the new line is first and chosen');
    await ev('popClose()');
    // ---- six profiles: one choice for all, a short table of rows, a tag way ----
    await ev('DLG().open && DLG().close()');
    await OPEN(SIX);
    assert.equal(await ev(`[...document.querySelectorAll('[data-px-mode]')].map((b) => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')).join()`), 'Tự gán*,Cả lô,Từng profile');
    await click('[data-px-mode="each"]');
    assert.equal(await ev(`document.querySelectorAll('#q2-pxl [data-q2-px]').length + '|' + document.querySelector('#q2-pxl').hidden`), '6|false');
    const many = await ev(`(() => { const l = document.querySelector('#q2-pxl'); return Math.round(l.getBoundingClientRect().height) + '|' + (l.scrollHeight > l.clientHeight); })()`);
    console.log(`6 profile: bảng ${many.split('|')[0]} px, cuộn ${many.split('|')[1]}`);
    const snapMany = await ev(SNAP);
    await click('[data-px-mode="batch"]');
    await sleep(100);
    assert.equal(await ev(`document.querySelectorAll('[data-pw-tag]').length > 0 && !document.querySelector('#q2-px-tagr').hidden`), true);
    await click('[data-pw-tag]');
    assert.match(await ev(`document.querySelector('#pw-note').textContent`), /Cần 6|Thiếu/);
    await click('[data-px-mode="each"]');
    await sleep(100);
    assert.equal(await ev(SNAP), snapMany, 'the way back: the same layout');
    const m6 = await ev(MEASURE);
    assert.ok(m6.hp <= 85 && m6.scroll <= 0, `6 emails: ${m6.hp} %, scroll ${m6.scroll}`);
    // ---- D: "Quay lại" is a wide bordered button with its word; the title is not drawn; nothing typed is lost ----
    await ev('DLG().open && DLG().close()');
    await OPEN();
    await put('#q2-name', 'Shop');
    const press = async (k) => {
      const o = k === ' ' ? { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' } : { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' };
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...o });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: o.key, code: o.code, windowsVirtualKeyCode: o.windowsVirtualKeyCode });
      await sleep(250);
    };
    for (const how of ['click', 'Enter', 'Space', 'Escape']) {
      await click('#q2-to-set');
      await until(`isScreen('settings') && !!document.querySelector('#q2-back')`, 'settings from the create dialog');
      const b = await ev(`(() => { const e = document.querySelector('#q2-back'); const r = e.getBoundingClientRect(); const t = document.querySelector('#q2-title').getBoundingClientRect(); return { h: Math.round(r.height), w: Math.round(r.width), text: e.innerText.replace(/\\s+/g, ' ').trim(), label: e.getAttribute('aria-label'), border: getComputedStyle(e).borderTopWidth, titleW: Math.round(t.width), box: DLG().getAttribute('aria-label'), focus: document.activeElement.id, heading: document.querySelector('.q2-head-l').innerText.replace(/\\s+/g, ' ').trim() }; })()`);
      if (how === 'click') {
        assert.ok(b.h >= 32 && b.h <= 40 && b.w >= 96, `Quay lại ${b.w}x${b.h}`);
        assert.deepEqual([b.text, b.label, b.border, b.box, b.focus], ['‹ Quay lại', 'Quay lại', '1px', 'Cài đặt', 'q2-back'], 'the title is not drawn, the box is named');
        assert.ok(b.titleW <= 1, 'the word Cài đặt is not seen');
        console.log(`Quay lại: ${b.w}x${b.h} px, viền ${b.border}, tiêu đề không hiện`);
      }
      if (how === 'click') await click('#q2-back');
      else if (how === 'Escape') await key('Escape');
      else await press(how === 'Space' ? ' ' : '\r');
      await sleep(300);
      assert.equal(await ev(`isScreen('create') + '|' + document.querySelector('#q2-name').value`), 'true|Shop', `${how}: back to the create dialog with the typing kept`);
    }
    await ev('DLG().close()');
    await ev(`openSettings('proxy', false)`);
    assert.equal(await ev(`!!document.querySelector('#q2-back') + '|' + document.querySelector('#q2-title').innerText + '|' + !document.querySelector('#q2-title').classList.contains('sr-only') + '|' + DLG().hasAttribute('aria-label')`), 'false|Cài đặt|true|false', 'from the top bar the title stays');
    await ev('DLG().close()');
    // ---- no password reached the page, the server log or the jobs ----
    assert.ok(!serverLog.join('\n').includes(PASS), 'no password in the server log');
    assert.ok(!JSON.stringify(jobs.list()).includes(PASS), 'no password in the job history');
  }
  assert.deepEqual(faults, []);
  assert.deepEqual(errors, [], 'no page errors');
  console.log(BEFORE ? 'PASS (before pictures)' : 'PASS: proxy block always shown; paste box and Tạo wait for no read; one choice; list inside the body; keyboard; nothing shifts');
} catch (err) {
  quiet.error(`FAIL: ${err.message}\n${String(err.stack).split('\n').filter((l) => l.includes('ui-create-proxy-block')).slice(0, 3).join('\n')}`);
  code = 1;
} finally {
  Object.assign(console, quiet);
  clearTimeout(limit);
  cleanup();
}
process.exit(code);
