#!/usr/bin/env node
// Cài đặt › Proxy as a four-column table, in a real headless Chrome: tick and delete, the note, and in the detail every profile
// on a proxy. "Xóa" is the dashboard's own list since 2026-12-06 (src/ui/proxy-shelf.js; owner: «xoá ở đây chỉ là xoá trên web này
// thôi, không liên quan đến adspower»): it is asked once ("Xóa N proxy khỏi danh sách? AdsPower giữ nguyên"), sends ONE
// request (/api/proxy-book/hide) with the ids, never asks AdsPower to delete (no delete-proxy, no job), leaves the profiles that use
// a proxy as they are, keeps a test proxy, and shows the result (rows gone, toast). Behind the page: the real adapter and proxy
// back end over a fake CLI with invented data. Nothing reaches AdsPower.
// Not part of `npm test`. Hard limit 90 s.
//   node scripts/ui-proxy-delete.browser.mjs [--shots <dir>]        exit 0 pass, 1 fail, 2 no Chrome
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
import { createProxyShelf, shelfAds } from '../src/ui/proxy-shelf.js';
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-del-world-'));
let failUpdate = 'p3';

const deleted = [];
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
    if (command === 'get-recycle-bin-list') return params.page > 1 ? { list: [] } : { list: [{ profile_id: 'old1', profile_no: '3', name: 'cu@example.com', user_proxy_config: configOf(proxies.find((p) => p.proxy_id === '11')) }] };
    if (command === 'delete-proxy') {
      await sleep(900);
      for (const id of params.proxy_id) if (id !== '13') proxies.splice(proxies.findIndex((p) => p.proxy_id === id), 1);
      deleted.push(params.proxy_id);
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
const store = { all: () => [{ email: 'giu@example.com', proxyId: '10' }], removed: () => [], byProfile: () => null, find: () => null, setProxy() {} };
const shelf = createProxyShelf(null); // the dashboard's own list, in memory
shelf.decide(true, []); // the one question is answered: every proxy of AdsPower is on the list
const sent = []; // every proxy-book request the page makes: path and body
const ui = createProxyBookUi({ ads: shelfAds(ads, shelf), shelf, jobs, monitor, store, on: true, rereadMs: [], reachOf: async (p) => (['3', '13'].includes(p.id) ? { ok: false, why: 'x' } : { ok: true, ms: 12 }), measure: async () => {} });
const vault = () => ({
  accounts: [...profiles.map((p) => ({ email: p.name, status: 'active', profile: { id: p.profile_id, no: Number(p.profile_no), name: p.name }, isTest: false })), { email: 'giu@example.com', status: 'saved', profile: null, proxy: { id: '10' }, isTest: false }], unlinked: [],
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
        return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot: snapshot(), jobs: [], sites: [], config: { proxyEdit: true, mail: true, testPrefix: 'TEST-', headlessDefault: true, planLimit: 200, planLimitStated: 200, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [] } })}\n\n`);
      }
      if (url.pathname.startsWith('/api/proxy-book')) return await ui.handle(req, res, url, { readJson: async (r) => { const b = await readJson(r); sent.push({ path: url.pathname, body: b }); return b; }, sendJson });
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
      if (m.scroll > 0) faults.push(`${w} ${name}: thân cuộn ${m.scroll}`);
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

  const row = (i) => ev(`[...document.querySelectorAll('.q2-prow[data-q2-row="${i}"] .q2-pc')].map((c) => c.innerText.replace(/\\s+/g, ' ').trim()).join(' | ')`);
  const bar = () => ev(`document.querySelector('.q2-tickbar')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`);
  await ev(`openSettings('proxy')`);
  await until(`document.querySelectorAll('.q2-prow').length === 16`, 'sixteen proxies');
  assert.equal(await ev(`[...document.querySelectorAll('.q2-phead [role=columnheader]')].map((x) => x.textContent).join()`), ',Proxy,Tài khoản,IP,Chú thích'); // v19: "Thử tất cả" lives at the end of the filter row now, not in the header cell
  // // the quiet "Thử tất cả" sits in the last header cell (2026-12-05)
  assert.match(await row(1), /^198\.51\.100\.10 SOCKS5 · 1 profile \| 198\.51\.100\.10:8000.*user1/);
  await look('proxy-bang');

  // the detail names the profile; the note is written and shows in its column
  await ev(`openProxy('1')`);
  assert.match(await ev(`document.querySelector('.q2-det').innerText`), /Profile đang dùng\s+#7 an\.nguyen@example\.com\s+Đang đóng[\s\S]*Chú thích/i);
  await put('#q2-dnote', 'SIM tầng 3', 'change');
  await until(`PXB.proxies.find((x) => x.proxyId === '1').note === 'SIM tầng 3'`, 'note saved');
  assert.equal(await ev(`document.querySelector('#q2-cn-1').value`), 'SIM tầng 3'); // v12: the note is a cell you type in (an input), not text
  await look('proxy-chi-tiet');
  await click('#q2-det-x');

  // tick: six proxies (one in use by a profile, one kept by an email, one on a binned profile, one AdsPower flags, two free)
  const goIds = ['1', '10', '11', '13', '14', '15'];
  for (const i of goIds) await click(`[data-q2-tick="${i}"]`);
  await look('proxy-chon');
  await click('#q2-del');
  // the question, once: the list only, AdsPower stays as it is, the test proxy is kept
  assert.equal(await bar(), 'Xóa 6 proxy khỏi danh sách? AdsPower giữ nguyên Hủy Xóa');
  await look('proxy-hoi-xoa');
  const askedCalls = sent.length;
  await click('#q2-del-no');
  assert.equal(shelf.hidden().size, 0, 'nothing off the list before the yes');
  assert.equal(sent.filter((r) => /hide|delete/.test(r.path)).length, 0, 'nothing sent before the yes');
  assert.equal(deleted.length, 0);
  await click('#q2-del');
  assert.match(await bar(), /^Xóa 6 proxy khỏi danh sách\? AdsPower giữ nguyên/);
  await click('#q2-del-yes');
  await until(`!SET.delSending && document.querySelectorAll('.q2-prow').length === 10`, 'six rows gone from the list');
  // what was sent: ONE hide request with exactly the six ids (not the test proxy); no delete route, no job, no AdsPower delete
  const hides = sent.filter((r) => /\/hide$/.test(r.path));
  assert.equal(hides.length, 1, 'one hide request');
  assert.deepEqual([...hides[0].body.proxyIds].sort(), [...goIds].sort(), 'exactly the six ticked ones');
  assert.deepEqual(sent.filter((r) => /delete|remove/.test(r.path)), [], 'no delete request');
  assert.ok(sent.length >= askedCalls);
  assert.deepEqual(deleted, [], 'AdsPower was never asked to delete a proxy');
  assert.equal(await ev(`S.jobs.size`), 0, 'no job was started');
  assert.deepEqual([...shelf.hidden()].sort(), [...goIds].sort(), 'the server keeps them off the list');
  assert.ok(proxies.length === 16 && goIds.every((id) => proxies.some((p) => p.proxy_id === id)), 'every proxy is still in AdsPower');
  assert.equal(profiles[0].user_proxy_config.proxy_host, '198.51.100.10', 'a profile on a deleted proxy keeps it');
  // the result is shown: the rows are gone, the test proxy stays (still ticked), the toast says how many, no refusal row
  assert.match(await ev(`document.querySelector('#toast, .toast')?.textContent ?? ''`), /Đã xóa 6 proxy khỏi danh sách/);
  assert.deepEqual(await ev(`[...document.querySelectorAll('.q2-prow')].map((r) => r.dataset.q2Row).filter((i) => ${JSON.stringify(goIds)}.includes(String(i)))`), [], 'the six rows are gone');
  assert.deepEqual(await ev(`[...SET.ticked].sort()`), [], 'nothing stays ticked: every ticked proxy was taken off the list');
  assert.equal(await ev(`document.querySelectorAll('.q2-prow .err-text').length`), 0, 'no refusal in any row');
  assert.deepEqual(await ev(`[...document.querySelectorAll('.q2-prow .err-text')].map((e) => e.textContent).filter((t) => t.split(' ').length > 6)`), []);
  // read again from the server: still gone
  await ev('(PXB.at = 0, loadProxyBook().then(() => renderSettings()), true)');
  await sleep(500);
  assert.equal(await ev(`document.querySelectorAll('.q2-prow').length`), 10, 'still ten after a re-read');
  // a test proxy is kept: the bar says so and the page does not send it (shown only with "Proxy thử" on)
  ads.cfg.testProxyIds = ['16'];
  await ev(`S.showTest = true; PXB.at = 0; loadProxyBook().then(redrawProxies)`);
  await until(`bookRows().find((x) => x.proxyId === '16')?.test === true && document.querySelectorAll('.q2-prow').length === 10`, 'the test proxy is listed as a test proxy');
  for (const i of ['16', '2']) await click(`[data-q2-tick="${i}"]`);
  await click('#q2-del');
  assert.equal(await bar(), 'Xóa 1 proxy khỏi danh sách? AdsPower giữ nguyên Giữ 1 proxy thử Hủy Xóa');
  await click('#q2-del-no');
  // the server keeps the test proxy even when it is asked for it
  const direct = await ev(`api('/api/proxy-book/hide', { proxyIds: ['16', '2'] })`);
  assert.deepEqual(direct, { hidden: 1, kept: 1 });
  assert.ok(!shelf.hidden().has('16'), 'the test proxy is not off the list');
  assert.equal(deleted.length, 0);
  await look('proxy-sau-xoa');
  assert.equal(await secretOnPage(), false);

  assert.deepEqual(faults, []);
  assert.deepEqual(errors, [], 'no page errors');
  assert.ok(!serverLog.join('\n').includes(PASS), 'no password in the server log');
  console.log('PASS: four columns; detail names every profile; note saved; delete takes six proxies off the dashboard list (one hide request, no AdsPower delete, test proxy kept, result shown)');
} catch (err) {
  quiet.error(`FAIL: ${err.message}\n${String(err.stack).split('\n').filter((l) => l.includes('ui-proxy-delete')).slice(0, 3).join('\n')}`);
  code = 1;
} finally {
  Object.assign(console, quiet);
  clearTimeout(limit);
  cleanup();
}
process.exit(code);
