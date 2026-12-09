#!/usr/bin/env node
// Cài đặt opens at once (owner 2026-12-05, «khi ấn vào cấu hình profile load rất lâu»): click -> real controls, per tab,
// against the real server parts (new-profile-config.js, proxy-book-ui.js, swr-cache.js) over a stand-in AdsPower whose list
// reads take 5 s each. Cold: a placeholder within 100 ms, real controls when the read ends. Warm (the page or the server
// holds the data): real controls within 150 ms. No layout shift when data arrives, unsaved edits survive a background
// refresh. Also the Proxy table's note, tick cell and IP column (same owner round). Fake data only (example.com / 203.0.113.x).
// Not part of `npm test` (it starts Chrome). Hard limit 100 s; Chrome and the server are always closed.
//   node scripts/ui-settings-speed.browser.mjs [--shots <dir>]      exit 0 pass, 1 fail, 2 no Chrome (CHROME_BIN overrides; UI_PUBLIC serves a copy of src/ui/public)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AdsPower } from '../src/browser/adspower/index.js';
import { createNewProfileConfig } from '../src/ui/new-profile-config.js';
import { createProxyBookUi } from '../src/ui/proxy-book-ui.js';
import { JobManager } from '../src/ui/jobs.js';
import { openLocalDb } from '../src/ui/local-db.js';

const PUB = process.env.UI_PUBLIC ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'public');
const CHROME = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TOKEN = 'tok-' + Math.random().toString(16).slice(2);
const READ_MS = 5000; // one AdsPower list read
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!CHROME) {
  console.log('SKIP: no Chrome on this machine');
  process.exit(2);
}

// ---- stand-in AdsPower ----
const book = Array.from({ length: 13 }, (_, i) => ({
  proxyId: String(i + 1), name: i < 3 ? `VN-0${i + 1}` : '', type: i % 3 ? 'http' : 'socks5', host: `203.0.113.${10 + i}`, port: '8080',
  country: 'VN', tags: ['VN'], usedBy: i < 6 ? 1 : 0, test: false, note: i === 2 ? 'cũ' : '', user: `px-user-${i + 1}`, password: 'FAKE-pw',
  exitIp: i < 6 ? `198.51.100.${i + 1}` : null, appTags: [], profiles: [],
}));
let adsDown = false; // AdsPower closed: every read fails at once
let extraCountry = false; // a second country appears after the page opened (phase 5)
const calls = { lists: 0, countries: 0, notes: [] };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-speed-'));
const ads = new AdsPower({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', minGapMs: 0, slowGapMs: 0, hostChip: 'Apple M4 Max',
  kernelSettingsFile: path.join(tmp, 'k.json'), kernelLedgerFile: path.join(tmp, 'l.jsonl'), proxyCountryFile: path.join(tmp, 'pc.json'),
  newProfileSettingsFile: path.join(tmp, 'new-profile-settings.json') });
ads.proxyCountries = async () => {
  calls.countries += 1;
  if (adsDown) throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:50325'), { code: 'ECONNREFUSED' });
  await sleep(READ_MS);
  return new Map(book.map((p) => [p.proxyId, { country: 'VN', source: 'profiles', measuredAt: null }]).concat(extraCountry ? [['99', { country: 'US', source: 'profiles', measuredAt: null }]] : []));
};
ads.call = async () => { throw new Error('no AdsPower call expected'); };
const reachCalls = [];
const reachRequests = [];
const fakeBook = {
  cfg: { testProxyIds: [] },
  async call(command) { return command === 'get-proxy-list' ? { list: book.map((p) => ({ proxy_id: p.proxyId, type: p.type, host: p.host, port: p.port, user: p.user, password: p.password, remark: '', profile_count: '0', proxy_tags: [] })) } : { list: [] }; },
  async listProxies() { calls.lists += 1; if (adsDown) throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:50325'), { code: 'ECONNREFUSED' }); await sleep(READ_MS); return book.map((p) => ({ ...p })); },
  async proxyTags() { return ['VN']; },
  async setProxyNote(id, note) { calls.notes.push([id, note]); book.find((p) => p.proxyId === id).note = note ?? ''; return { proxyId: id, note: note ?? '' }; },
  async renameProxy(id, name) { return { proxyId: id, name }; },
  async setProxyTags(id, tags) { return { proxyId: id, tags }; },
};
const hub = { clients: new Set(), send(type, data) { for (const c of this.clients) c.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); } };
const jobs = new JobManager({ hub, state: { jobs: [] }, persist() {} });
const monitor = { profile: () => null, async tick() {}, profiles: [], raw: [], publish() {} };
let config = null;
const makeConfig = () => createNewProfileConfig({ ads, rawProfiles: () => [], os: 'mac', retryMs: 500 });
const proxyBook = createProxyBookUi({ ads: fakeBook, jobs, monitor, on: true, reachOf: async (p) => { reachCalls.push(String(p.id)); return { ok: true, ms: 1 }; }, onWrite: () => config.forget() });
const snapshot = () => ({ api: { ok: true, port: 50325 }, profiles: [], groups: [], openIds: [], busy: {}, profilesAt: Date.now() });
const vault = () => ({
  accounts: [], unlinked: [], proxies: book.map((p) => ({ id: p.proxyId, type: p.type, host: p.host, port: p.port, test: false, used: p.usedBy, accounts: [], others: [], users: [], removed: [], needsChange: false })),
  proxyLimit: 1, limit: 52, used: 1, limitStated: 52, limitSource: 'default', limitMax: 10000, mail: { configured: true, mailboxes: 0 }, warnDays: 5,
});
const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/views.js': 'views.js', '/sheet.js': 'sheet.js', '/style.css': 'style.css' };
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
async function body(req) {
  let s = '';
  for await (const c of req) s += c;
  return s ? JSON.parse(s) : {};
}
let server = null;
let chrome = null;
let ws = null;
let dir = null;
function cleanup() {
  try { ws?.close(); } catch {}
  try { chrome?.kill('SIGKILL'); } catch {}
  for (const c of hub.clients) try { c.end(); } catch {}
  try { server?.close(); } catch {}
  try { fs.rmSync(tmp, { recursive: true, force: true }); if (dir) fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
const limit = setTimeout(() => { console.error('FAIL: over 100 s'); cleanup(); process.exit(1); }, 100_000);
const results = [];
const note = (what, value) => { results.push(`${what}: ${value}`); console.log(`  ${what}: ${value}`); };

// A server process over a database file. First call: the "previous" process runs (the real screens read, countries read at once)
// and leaves its copies in the file; every call then starts a "new" process: a new config object and a new database handle over
// that file, the countries read slow again (5 s), this computer's screens NOT given (the real system command, as the live server
// has it: about 1.5 s the first time on a Mac, a block of the whole server). Fake proxies only.
const restartFile = path.join(tmp, 'restart.sqlite');
let restartDb = null;
const processAds = (read) => {
  const a = new AdsPower({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', minGapMs: 0, slowGapMs: 0,
    kernelSettingsFile: path.join(tmp, 'k.json'), kernelLedgerFile: path.join(tmp, 'l.jsonl'), proxyCountryFile: path.join(tmp, 'pc.json'),
    newProfileSettingsFile: path.join(tmp, 'new-profile-settings.json') });
  a.proxyCountries = async () => { await sleep(read); return new Map(book.map((p) => [p.proxyId, { country: 'VN', source: 'profiles', measuredAt: null }])); };
  a.call = async () => { throw new Error('no AdsPower call expected'); };
  return a;
};
async function restartedServer() {
  if (!fs.existsSync(restartFile)) {
    const first = openLocalDb({ file: restartFile, log() {} });
    const before = createNewProfileConfig({ ads: processAds(0), rawProfiles: () => [], retryMs: 500, db: first });
    before.get({}); // reads the screens, starts the countries
    await before.proxies();
    before.get({});
    first.close?.();
  }
  try { restartDb?.close?.(); } catch {}
  restartDb = openLocalDb({ file: restartFile, log() {} });
  config = createNewProfileConfig({ ads: processAds(READ_MS), rawProfiles: () => [], retryMs: 500, db: restartDb });
}

let code = 0;
try {
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (STATIC[url.pathname]) {
        let text = fs.readFileSync(path.join(PUB, STATIC[url.pathname]), 'utf8');
        if (url.pathname === '/') text = text.replace('__UI_TOKEN__', TOKEN);
        res.writeHead(200, { 'Content-Type': `${TYPES[STATIC[url.pathname].split('.').pop()]}; charset=utf-8`, 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' });
        return res.end(text);
      }
      if (url.pathname === '/__cold') { config = makeConfig(); config.warm(); return json(res, 200, {}); } // a server just started
      if (url.pathname === '/__restart') { await restartedServer(); return json(res, 200, {}); } // a new server process over the database the last one left
      if (url.pathname === '/__down') { adsDown = url.searchParams.get('on') === '1'; return json(res, 200, {}); }
      if (url.pathname === '/__forget') { extraCountry = url.searchParams.has('us'); config.forget(); proxyBook.invalidate(); return json(res, 200, {}); }
      if (!url.pathname.startsWith('/api/')) { res.writeHead(404); return res.end(); }
      if ((req.headers['x-ui-token'] ?? url.searchParams.get('token')) !== TOKEN) return json(res, 401, { error: 'token' });
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        hub.clients.add(res);
        req.on('close', () => hub.clients.delete(res));
        return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot: snapshot(), jobs: [], sites: [], config: { mail: true, proxyEdit: true, testPrefix: 'TEST-', headlessDefault: true, planLimit: 52, planLimitStated: 52, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [] } })}\n\n`);
      }
      if (url.pathname === '/api/proxy-book/reach') {
        const b = await body(req);
        reachRequests.push({ ids: [...(b.proxyIds ?? [])], force: b.force === true });
        return json(res, 200, await proxyBook.reach(b));
      }
      if (url.pathname.startsWith('/api/proxy-book')) return await proxyBook.handle(req, res, url, { readJson: body, sendJson: json });
      if (url.pathname === '/api/vault') return json(res, 200, { vault: vault() });
      if (url.pathname === '/api/kernels') return json(res, 200, { kernels: { settings: ads.getKernelSettings() } });
      if (url.pathname === '/api/new-profile') return json(res, 200, { view: config.get({ country: url.searchParams.get('country') }) });
      if (url.pathname === '/api/new-profile/forecast') { const b = await body(req); return json(res, 200, { forecast: config.forecast({ country: b.country, settings: b.settings }) }); }
      if (url.pathname === '/api/proxy-countries') return json(res, 200, await config.proxies({ fresh: url.searchParams.has('fresh') }));
      if (url.pathname === '/api/mailboxes') return json(res, 200, { mailboxes: [] });
      return json(res, 404, { error: 'fake: no such api' });
    } catch (err) {
      return json(res, err.status ?? 500, { error: err.message });
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  config = makeConfig();
  config.warm(); // as the real server does at start: the first reads begin now and take 5 s each
  const started = Date.now();
  const port = 9300 + Math.floor(Math.random() * 600);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-speed-chrome-'));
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
  const until = async (expr, what, tries = 150) => {
    for (let i = 0; i < tries; i++) { if (await ev(expr).catch(() => false)) return; await sleep(100); }
    throw new Error(`timed out: ${what}`);
  };
  const click = async (selector, modifiers = 0, at = null) => {
    const [x, y] = await ev(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return ${at ? `[r.x + ${at[0]}, r.y + ${at[1]}]` : '[r.x + r.width / 2, r.y + r.height / 2]'}; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, modifiers });
    await sleep(120);
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) { window.__cls += e.value; (window.__src ??= []).push(e.value.toFixed(4) + ' ' + (e.sources || []).map((x) => (x.node?.className || x.node?.nodeName) + ' ' + JSON.stringify(x.previousRect) + '>' + JSON.stringify(x.currentRect)).join(' | ')); } }).observe({ type: 'layout-shift', buffered: true });
    window.__t = (action, pred, max = 20000) => new Promise((res) => { const t0 = performance.now(); action(); const tick = () => { if (pred()) return res(Math.round(performance.now() - t0)); if (performance.now() - t0 > max) return res(-1); requestAnimationFrame(tick); }; tick(); });` });
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const home = `http://127.0.0.1:${server.address().port}/`;
  const load = async () => {
    await send('Page.navigate', { url: home });
    await until('typeof S !== "undefined" && !!S.vault && typeof openSettings === "function"', 'page loaded');
  };
  const REAL = {
    proxy: `document.querySelectorAll('.q2-prow:not(.sk)').length >= 13`,
    config: `document.querySelectorAll('#cfg .cfg-item:not(.cfg-sk-row)').length >= 12`,
    system: `!!document.querySelector('#q2-plan')`,
  };
  const PLACE = { proxy: `!!document.querySelector('.q2-prow.sk')`, config: `!!document.querySelector('#cfg .cfg-sk')` };
  const timeTo = (action, pred) => ev(`window.__t(() => { ${action} }, () => ${pred})`);
  const tab = (name) => `document.querySelector('[data-q2-sect="${name}"]').click()`;

  // ---- 1. cold: the server has just started, nothing is read yet ----
  console.log('cold (server and page hold nothing):');
  await load();
  const placeP = await timeTo(`openSettings('proxy', false)`, PLACE.proxy);
  note('Proxy, first open: placeholder after ms', placeP);
  assert.ok(placeP >= 0 && placeP <= 100, `placeholder within 100 ms (${placeP})`);
  const place = await timeTo(tab('config'), PLACE.config);
  note('Cấu hình, first open: placeholder after ms', place);
  assert.ok(place >= 0 && place <= 100, `placeholder within 100 ms (${place})`);
  const cold = Date.now() - started;
  await until(REAL.config, 'real controls of Cấu hình after the first read', 200);
  note('Cấu hình, first open: real controls after ms (read 5 s)', Date.now() - started - 0 > 0 ? Date.now() - started : cold);
  assert.ok(Date.now() - started < 12_000, 'real controls come when the one background read ends (no second read waited for)');
  assert.ok(calls.countries <= 2, `one read of the countries, not one per ask (${calls.countries})`);
  const shapeSaved = await ev(`!!localStorage.getItem('adsui.cfgShape')`);
  assert.equal(shapeSaved, true, 'the shape of the cards is remembered');
  await ev(`${'document.querySelector(\'[data-q2-sect="proxy"]\').click()'}`);
  await until(REAL.proxy, 'real rows of Proxy after the first read', 200);
  note('Proxy, first open: real rows after ms (one 5 s list read)', Date.now() - started);
  if (process.env.DEBUG_SHAPE) console.log(await ev(`localStorage.getItem('adsui.cfgShape') + ' real=' + JSON.stringify([...document.querySelectorAll('#cfg .cfg-col')].map((c) => [...c.children].map((k) => Math.round(k.getBoundingClientRect().height))))`));
  await ev(`DLG().close()`);

  // ---- 2. cold again, the placeholder has the remembered height: the real cards move nothing ----
  console.log('cold, second time (shape remembered):');
  await load();
  await send('Runtime.evaluate', { expression: `fetch('/__cold')`, awaitPromise: true });
  await ev(`window.__cls = 0`);
  await timeTo(`openSettings('config', false)`, PLACE.config);
  const before = await ev(`JSON.stringify([...document.querySelectorAll('#cfg .cfg-col')].map((c) => [...c.children].map((k) => Math.round(k.getBoundingClientRect().height))))`);
  const top0 = await ev(`Math.round(document.querySelector('#cfg').getBoundingClientRect().top)`);
  await until(REAL.config, 'real controls (second cold open)', 200);
  const after = await ev(`JSON.stringify([...document.querySelectorAll('#cfg .cfg-col')].map((c) => [...c.children].map((k) => Math.round(k.getBoundingClientRect().height))))`);
  const top1 = await ev(`Math.round(document.querySelector('#cfg').getBoundingClientRect().top)`);
  note('placeholder card heights', before);
  note('real card heights', after);
  assert.equal(top0, top1, 'the grid does not move');
  assert.equal(after, before, 'every card has the height of its placeholder');
  const cls = await ev(`window.__cls`);
  note('layout shift while the data arrived (placeholder -> real)', cls.toFixed(4));
  if (process.env.DEBUG_SHAPE) console.log(JSON.stringify(await ev('window.__src')));
  assert.ok(cls < 0.01, `no layout shift (${cls})`);
  await ev(`DLG().close()`);

  // ---- 3. the data is in the server and the page: every tab switch ----
  await until(`PXB.known && PXB.on && PXB.proxies?.length === 13`, 'the proxy book arrived', 200);
  console.log('warm (the page holds the data):');
  await ev(`openSettings('proxy', false)`);
  await until(REAL.proxy, 'proxy rows');
  const sw = {};
  for (const [from, to] of [['proxy', 'config'], ['config', 'system'], ['system', 'proxy'], ['proxy', 'config'], ['config', 'proxy'], ['proxy', 'system'], ['system', 'config']]) {
    const ms = await timeTo(tab(to), REAL[to]);
    sw[`${from} -> ${to}`] = ms;
    assert.ok(ms >= 0 && ms <= 150, `${from} -> ${to}: ${ms} ms (target 150)`);
  }
  note('tab switch ms', JSON.stringify(sw));
  await ev(`DLG().close()`);

  // ---- 4. the page is new, the server holds the data ----
  console.log('server warm, page new:');
  await load();
  const open = {};
  open.config = await timeTo(`openSettings('config', false)`, REAL.config);
  await ev(`DLG().close()`);
  assert.ok(open.config >= 0 && open.config <= 400, `first open of Cấu hình with the server warm: ${open.config} ms`);
  await load();
  open.proxy = await timeTo(`openSettings('proxy', false)`, REAL.proxy);
  await ev(`DLG().close()`);
  assert.ok(open.proxy >= 0 && open.proxy <= 400, `first open of Proxy with the server warm: ${open.proxy} ms`);
  await load();
  open.system = await timeTo(`openSettings('system', false)`, REAL.system);
  note('page new, server warm: first open ms', JSON.stringify(open));
  // Settings opened on another tab has already asked for the rest: the switch finds it in the page.
  await sleep(300);
  const pre = await timeTo(tab('config'), REAL.config);
  note('Hệ thống -> Cấu hình after a prefetch (ms)', pre);
  assert.ok(pre >= 0 && pre <= 150, `prefetched: ${pre} ms`);

  // ---- 5. unsaved edits survive a background refresh, nothing moves ----
  console.log('background refresh with an edit not saved:');
  const picked = await ev(`(() => { const it = CFG.view.catalog.find((i) => i.editable && i.options.length > 1 && !i.multi); const other = it.options.find((o) => o.value !== it.current); setDraft(it, other.value); return it.key; })()`);
  assert.ok(picked);
  const geom = () => ev(`JSON.stringify([...document.querySelectorAll('#cfg .cfg-card')].map((k) => { const r = k.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.height)]; }))`);
  // the section slides in over 200 ms when it opens (views.js motion()): take the baseline at rest, not mid-slide
  await until(`!document.querySelector('#q2-sb') || document.querySelector('#q2-sb').getAnimations().length === 0`, 'the section slide is over', 60);
  await sleep(50);
  const g0 = await geom();
  await ev(`window.__cls = 0; fetch('/__forget?us=1').then(() => loadConfig())`);
  await sleep(400);
  assert.equal(await ev(`CFG.view.countriesStale`), true, 'the old list was served at once, flagged');
  await until(`CFG.view.countriesStale === false`, 'the refresh arrived', 120);
  assert.equal(await ev(`CFG.view.countries.length`), 2, 'the new list replaced the old one');
  assert.deepEqual(await ev(`Object.keys(CFG.draft)`), [picked], 'the unsaved edit is still there');
  assert.equal(await ev(`!!document.querySelector('#cfg .cfg-item.dirty')`), true, 'and still marked');
  assert.equal(await geom(), g0, 'no card moved');
  assert.ok((await ev(`window.__cls`)) < 0.01, 'no layout shift');
  await ev(`discardSection(); renderSettings()`);
  await ev(`DLG().close()`);

  // ---- 6. Proxy table: note, tick cell, IP column ----
  console.log('Proxy table:');
  await ev(`openSettings('proxy', false)`);
  await until(REAL.proxy, 'proxy rows');
  // the note is typed in
  await click('.q2-prow:nth-of-type(4) .q2-note-in');
  assert.equal(await ev(`document.activeElement.classList.contains('q2-note-in')`), true, 'the caret is in the note');
  await send('Input.insertText', { text: 'abc' });
  assert.equal(await ev(`document.activeElement.value`), 'cũabc'.replace('cũ', book[2].note), 'typed into the note');
  assert.equal(await ev(`!!document.querySelector('.q2-det')`), false, 'the detail panel did not open');
  // a late redraw (a connection test ended) keeps the field, the text and the caret
  await ev(`renderSettings()`);
  assert.equal(await ev(`document.activeElement.classList.contains('q2-note-in') + '|' + document.activeElement.value`), 'true|cũabc');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await until(`${JSON.stringify(true)} && PXB.proxies.find((x) => x.proxyId === '3').note === 'cũabc'`, 'saved');
  assert.deepEqual(calls.notes.at(-1), ['3', 'cũabc'], 'saved through the note route');
  assert.equal(await ev(`document.querySelectorAll('.q2-note-in')[2].value`), 'cũabc', 'the value stays');
  // Esc restores
  await click('.q2-prow:nth-of-type(5) .q2-note-in');
  await send('Input.insertText', { text: 'zzz' });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(150);
  assert.equal(await ev(`document.querySelectorAll('.q2-note-in')[3].value + '|' + DLG().open`), '|true', 'Esc drops the typing and leaves the dialog open');
  // the tick cell
  const hit = JSON.parse(await ev(`JSON.stringify((() => { const r = document.querySelector('.q2-ptick').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })())`));
  note('tick cell size', hit.join('x'));
  assert.ok(hit[0] >= 44 && hit[1] >= 40, `tick cell ${hit}`);
  const gridBefore = await ev(`JSON.stringify([...document.querySelectorAll('.q2-prow')].slice(0, 3).map((r) => [...r.children].map((c) => Math.round(c.getBoundingClientRect().x))))`);
  await click('.q2-prow:nth-of-type(2) .q2-ptick', 0, [3, 3]); // the cell's corner
  assert.equal(await ev(`SET.ticked.has('1')`), true, 'a press on the corner of the cell ticks');
  assert.equal(await ev(`!!document.querySelector('.q2-det')`), false, 'a tick never opens the detail');
  await click('.q2-prow:nth-of-type(5) .q2-ptick', 8); // Shift
  assert.deepEqual(await ev(`[...SET.ticked].sort()`), ['1', '2', '3', '4'], 'Shift selects the range');
  await click('.q2-prow:nth-of-type(2) .q2-ptick', 0, [40, 36]);
  assert.equal(await ev(`SET.ticked.has('1')`), false, 'the other corner unticks');
  await ev(`document.querySelector('[data-q2-tick="2"]').focus()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', text: ' ', windowsVirtualKeyCode: 32 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await sleep(150);
  assert.equal(await ev(`SET.ticked.has('2')`), false, 'Space toggles the focused box (it was ticked)');
  await ev(`document.querySelector('[data-q2-tick="2"]').focus()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', text: ' ', windowsVirtualKeyCode: 32 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await sleep(150);
  assert.equal(await ev(`SET.ticked.has('2')`), true, 'and again: Space ticks it');
  const gridAfter = await ev(`JSON.stringify([...document.querySelectorAll('.q2-prow')].slice(0, 3).map((r) => [...r.children].map((c) => Math.round(c.getBoundingClientRect().x))))`);
  assert.equal(gridAfter, gridBefore, 'columns stay where they are when ticks change');
  const all = JSON.parse(await ev(`JSON.stringify((() => { const r = document.querySelector('.q2-all').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })())`));
  note('select-all cell size', all.join('x'));
  assert.ok(all[1] >= 40 && all[0] >= 44);
  await ev(`SET.ticked.clear(); renderSettings()`);
  await click('.q2-all', 0, [4, 4]); // the corner of the select-all cell, not its box
  assert.equal(await ev(`SET.ticked.size`), 13, 'the select-all cell ticks every row');
  await click('.q2-all', 0, [4, 4]);
  assert.equal(await ev(`SET.ticked.size`), 0, 'and unticks them');
  // the IP column: every proxy says something
  await ev(`REACH.by.set('12', 'lost'); REACH.by.set('13', 'auth'); renderSettings()`);
  const ips = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('.q2-prow .q2-way')].map((e) => e.textContent.replace(/[\\u{1F1E6}-\\u{1F1FF}]/gu, '').trim()))`));
  note('IP column', JSON.stringify(ips));
  assert.equal(ips.length, 13);
  assert.ok(ips.every((t) => t.length > 0), 'no cell is only a flag');
  assert.ok(ips.slice(0, 6).every((t) => /\d+\.\d+\.\d+\.\d+/.test(t)), 'known IPs shown');
  assert.deepEqual(ips.slice(6, 11), ['Chưa đo', 'Chưa đo', 'Chưa đo', 'Chưa đo', 'Chưa đo']);
  assert.deepEqual(ips.slice(11), ['Mất kết nối', 'Sai đăng nhập']);
  const cut = await ev(`[...document.querySelectorAll('.q2-prow .q2-way *')].filter((e) => e.scrollWidth > e.clientWidth + 1).length`);
  assert.equal(cut, 0, 'nothing in the IP column is cut');

  await ev(`DLG().close()`);

  // ---- 6b. connection tests: kept and reused ----
  console.log('Connection tests:');
  const api = (p, b) => fetch(`${home}${p.slice(1)}`, { method: b ? 'POST' : 'GET', headers: { 'x-ui-token': TOKEN, 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then((r) => r.json());
  await ev(`DLG().close()`);
  await api('/api/proxy-book/reach', { proxyIds: book.map((p) => p.proxyId) }); // what the owner's earlier tests / the add flow left behind
  await api('/api/proxy-book?fresh=1'); // the list is built again: it carries them
  reachCalls.length = 0;
  reachRequests.length = 0;
  await load();
  for (let i = 0; i < 5; i++) {
    await ev(`openSettings('proxy', false)`);
    await until(REAL.proxy, 'proxy rows');
    await ev(`DLG().close()`);
  }
  await ev(`openSettings('proxy', false)`);
  await sleep(6500); // longer than the slow drip's first step
  assert.equal(reachRequests.length, 0, 'opening Settings > Proxy six times with kept results: zero reach requests');
  assert.equal(reachCalls.length, 0, 'and zero connection tests');
  note('reach requests / connection tests for 6 opens with 13 kept results', `${reachRequests.length} / ${reachCalls.length}`);
  assert.equal(await ev(`document.querySelectorAll('.q2-prow .q2-pst')[3].textContent.includes('Chưa thử')`), false, 'rows show their kept state, not "Chưa thử"');
  // "Thử" on three ticked rows: one request for those three, forced
  await ev(`SET.ticked = new Set(['2', '3', '4']); renderSettings()`);
  await click('[data-q2-reach="ticked"]');
  await until(`!REACH.busy`, 'the test ended');
  assert.equal(reachRequests.length, 1, 'one request');
  assert.deepEqual(reachRequests[0], { ids: ['2', '3', '4'], force: true });
  assert.deepEqual([...reachCalls].sort(), ['2', '3', '4'], 'three connections');
  // "Thử tất cả" exists in the header and asks for all, in one request
  await ev(`SET.ticked.clear(); renderSettings()`);
  assert.equal(await ev(`document.querySelector('[data-q2-reach="all"]').textContent`), 'Thử tất cả');
  // the age is in the detail panel only
  assert.doesNotMatch(await ev(`document.querySelector('.q2-prow').innerText`), /trước|giờ/);
  await ev(`openProxy('2')`);
  assert.match(await ev(`document.querySelector('.q2-det').innerText`), /Thử\s+\S+/);
  // never tried: a proxy added now is tried once, slowly, then never by itself
  book.push({ ...book[0], proxyId: '14', host: '203.0.113.99', name: '', exitIp: null });
  await api('/api/proxy-book?fresh=1');
  reachCalls.length = 0;
  reachRequests.length = 0;
  await ev(`PXB.at = 0; loadProxyBook().then(() => { REACH.tried.clear(); dripReach(); })`);
  await sleep(4000);
  assert.deepEqual(reachCalls, ['14'], 'the never-tried proxy was tried once, by the drip');
  await sleep(6000);
  assert.deepEqual(reachCalls, ['14'], 'and not again');
  await ev(`DLG().close()`);

  // ---- 7. AdsPower closed ----
  const ctl = (p) => fetch(`${home}${p.slice(1)}`);
  const watch = `window.__bad = []; new MutationObserver(() => { const t = (document.querySelector('#cfg-country')?.textContent ?? ''); if (/Thêm proxy|Chưa rõ nước/.test(t)) window.__bad.push(t); }).observe(document.body, { subtree: true, childList: true, characterData: true });`;
  console.log('AdsPower closed, with a copy:');
  await ctl('/__down?on=1');
  await ctl('/__forget'); // the copy is old and the renewal will fail
  await load();
  await ev(watch);
  const shown = await timeTo(`openSettings('config', false)`, REAL.config);
  note('closed, with a copy: content after ms', shown);
  assert.ok(shown >= 0 && shown <= 400, `content from the copy at once (${shown})`);
  await until(`CFG.view.countriesError === true`, 'the failure is known', 40).catch(async (e) => { throw new Error(e.message + ' ' + (await ev(`JSON.stringify([CFG.view.countriesError, CFG.view.countriesStale, CFG.view.countriesLoading, CFG.polls, SET.section])`))); });
  await until(`/AdsPower không trả lời/.test(document.querySelector('#cfg-country').textContent)`, 'the failure is said');
  assert.match(await ev(`document.querySelector('#cfg-country').textContent`), /VN/, 'the old countries stay');
  assert.equal(await ev(`!!document.querySelector('#cfg-country [data-cfg="reread"]')`), true, 'with "Đọc lại"');
  assert.equal(await ev(`window.__bad.length`), 0, 'never "no proxy country / add proxy" for a copy');
  assert.ok(await ev(`document.querySelectorAll('#cfg .cfg-item').length`) >= 12, 'the settings are still all there');
  await ev(tab('proxy'));
  await until(`/AdsPower không trả lời/.test(document.querySelector('.q2-fchips')?.textContent ?? '')`, 'the Proxy tab says the list could not be renewed', 120);
  assert.equal(await ev(`document.querySelectorAll('.q2-prow:not(.sk)').length`), book.length, 'its rows stay');
  await ev(`DLG().close()`);

  console.log('AdsPower closed, no copy:');
  await ctl('/__cold'); // a server that has just started, AdsPower still closed
  await load();
  await ev(watch);
  const seen = [];
  await ev(`openSettings('config', false)`);
  for (let i = 0; i < 60 && !seen.includes('failure'); i++) {
    seen.push(...(await ev(`(() => { const o = []; if (document.querySelector('#cfg .cfg-sk')) o.push('loading'); if (/AdsPower không trả lời/.test(document.querySelector('#cfg-country').textContent)) o.push('failure'); return o; })()`)).filter((x) => !seen.includes(x)));
    await sleep(100);
  }
  note('closed, no copy: states seen', seen.join(' -> '));
  assert.ok(seen.includes('failure'), 'the failure is said');
  assert.equal(await ev(`window.__bad.length`), 0, 'never "Thêm proxy" / "Chưa rõ nước" without a successful read');
  await ctl('/__down?on=0');
  await click('#cfg-country [data-cfg="reread"]');
  await until(`CFG.view.countries?.length >= 1 && !/AdsPower không trả lời/.test(document.querySelector('#cfg-country').textContent)`, 'recovered after "Đọc lại"', 200);
  assert.equal(await ev(`window.__bad.length`), 0);

  // ---- 8. a new server process over a database that already holds the copies: one click, real controls ----
  console.log('fresh server process, existing database:');
  await ctl('/__down?on=0');
  await ctl('/__restart'); // the previous process leaves its copies, a new one starts over them
  await load();
  const fresh = await timeTo(`openSettings('config', false)`, REAL.config);
  note('fresh process, database held: Cấu hình, click to real controls (ms)', fresh);
  assert.ok(fresh >= 0 && fresh <= 150, `real controls ${fresh} ms after a restart (target 150)`);
  assert.equal(await ev(`SET.kern !== null && !!CFG.view.countries?.length`), true, 'the shares and the countries came from the database');
  await ev(`DLG().close()`);

  assert.deepEqual(errors, [], 'no script error on the page');
  console.log('PASS');
} catch (err) {
  console.error('FAIL:', err.stack ?? err.message);
  code = 1;
} finally {
  clearTimeout(limit);
  cleanup();
  process.exit(code);
}
