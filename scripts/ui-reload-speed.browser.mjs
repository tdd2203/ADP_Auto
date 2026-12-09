#!/usr/bin/env node
// F5 -> content (owner 2026-12-05, «mỗi lần f5 nó lấy toàn bộ danh sách email à?»): time from the page's navigation start to
// the profile rows, to the System tab's content, and to the create dialog's pickers (domains, tags from the mailboxes),
// against the real server parts (monitor.js, data-sources.js, local-db.js, proxy-book-ui.js, vault routes of server.js are
// rebuilt here) over a stand-in AdsPower and a stand-in email service whose every read takes 5 s.
//   cold         empty database, nothing in memory          -> the reads themselves (about 5 s)
//   warm         the server holds the copies in memory       -> target <= 200 ms
//   restart      new server process, the database file kept -> target <= 200 ms (served from the file)
//   both down    restart again with AdsPower and the email service closed -> content from the file + the failure markers
// Fake data only (example.com, 192.0.2.x). Not part of `npm test` (starts Chrome). Hard limit 150 s.
//   node scripts/ui-reload-speed.browser.mjs        exit 0 pass, 1 fail, 2 no Chrome (CHROME_BIN overrides; UI_PUBLIC serves a copy of src/ui/public)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openLocalDb } from '../src/ui/local-db.js';
import { createDataSources } from '../src/ui/data-sources.js';
import { createProxyBookUi } from '../src/ui/proxy-book-ui.js';
import { Monitor } from '../src/ui/monitor.js';
import { JobManager } from '../src/ui/jobs.js';

const PUB = process.env.UI_PUBLIC ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'public');
const CHROME = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TOKEN = 'tok-' + Math.random().toString(16).slice(2);
const READ_MS = 5000;
const N_PROFILES = 12;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!CHROME) {
  console.log('SKIP: no Chrome on this machine');
  process.exit(2);
}

const flags = { adsDown: false, mailDown: false };
const down = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:50325'), { code: 'ECONNREFUSED' });
const rawProfiles = Array.from({ length: N_PROFILES }, (_, i) => ({
  profile_id: `p${i + 1}`, profile_no: String(i + 1), name: `an${i + 1}@example.com`, group_id: '1', group_name: 'Claude', ip: '', ip_country: 'VN',
  last_open_time: String(1_700_000_000 + i), created_time: String(1_690_000_000 + i), user_proxy_config: { proxy_soft: 'other', proxy_type: 'http', proxy_host: `192.0.2.${10 + i}`, proxy_port: '8080', proxy_user: `u${i}` },
  profile_tags: [], remark: '',
}));
const proxyRows = Array.from({ length: 13 }, (_, i) => ({ proxy_id: String(i + 1), type: i % 3 ? 'http' : 'socks5', host: `192.0.2.${10 + i}`, port: '8080', user: `u${i}`, password: 'FAKE-pw', remark: '', profile_count: '0', proxy_tags: [] }));
const mailboxList = Array.from({ length: 213 }, (_, i) => ({ email: `box${i}@example.com`, expiresAt: null, suspended: false, lastMessageAt: null, tag: i % 2 ? 'shop' : 'vip', category: '', note: '' }));

function makeBackend(dbFile) {
  const db = openLocalDb({ file: dbFile, log() {} });
  const clients = new Set();
  const hub = { get size() { return clients.size; }, clients, send(type, data) { for (const c of clients) c.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); } };
  const state = { login: {}, emails: {}, fidelity: {}, gate: {}, opens: {}, scores: [], prefs: {}, jobs: [] };
  const ads = {
    cfg: { port: 50325, testProxyIds: [] },
    async status() { return !flags.adsDown; },
    async call(command) {
      if (flags.adsDown) throw down();
      if (command === 'get-proxy-list') return { list: structuredClone(proxyRows) };
      return { list: [] };
    },
    async listProfiles() { if (flags.adsDown) throw down(); await sleep(READ_MS); return structuredClone(rawProfiles); },
    async listGroups() { return [{ group_id: '1', group_name: 'Claude' }]; },
    async listProxies() { if (flags.adsDown) throw down(); await sleep(READ_MS); return proxyRows.map((p) => ({ proxyId: p.proxy_id, name: '', type: p.type, host: p.host, port: p.port, user: p.user, country: 'VN', tags: [], appTags: [], profiles: [], usedBy: 0, test: false, exitIp: null, note: '' })); },
    async proxyTags() { return []; },
  };
  const monitor = new Monitor({ ads, hub, state });
  monitor.fromDisk = db.readProfiles();
  let wrote = 0;
  monitor.onProfilesRead = () => { if (Date.now() - wrote < 15_000) return; wrote = Date.now(); const s = monitor.snapshot(); db.syncProfiles(s.profiles, s.groups); };
  const jobs = new JobManager({ hub, state: { jobs: [] }, persist() {} });
  const proxyBook = createProxyBookUi({ ads, jobs, monitor, db, on: true, reachOf: async () => ({ ok: true, ms: 1 }) });
  const vaultBuild = async () => {
    if (flags.adsDown) throw down();
    if (!monitor.profilesAt) await monitor.tick({ full: true });
    await sleep(READ_MS);
    return {
      accounts: [], unlinked: [], proxies: proxyRows.map((p) => ({ id: p.proxy_id, type: p.type, host: p.host, port: p.port, test: false, used: 0, accounts: 0, others: 0, users: [], removed: [], needsChange: false })),
      removed: [], limit: 52, used: N_PROFILES, limitStated: 52, limitSource: 'default', limitMax: 10000, mail: { configured: true, mailboxes: mailboxList.length }, warnDays: 5, proxyLimit: 1,
    };
  };
  const sources = createDataSources({
    db, retryMs: 500, log() {}, stale: { vault: 1500, mailboxes: 1500, domains: 1500 }, buildVault: () => vaultBuild(),
    mail: {
      mailboxes: async () => { if (flags.mailDown) throw down(); await sleep(READ_MS); return mailboxList; },
      mailDomains: async () => { if (flags.mailDown) throw down(); await sleep(READ_MS); return { roots: [{ name: 'example.com', warn: false, subs: ['ab.example.com'] }] }; },
    },
  });
  const marks = (r) => ({ stale: r.stale, age: r.age, error: r.error });
  const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  async function body(req) {
    let s = '';
    for await (const c of req) s += c;
    return s ? JSON.parse(s) : {};
  }
  const hello = () => ({ snapshot: monitor.snapshot(), jobs: [], sites: [], config: { mail: true, proxyEdit: true, proxyAccounts: false, testPrefix: 'TEST-', headlessDefault: true, planLimit: 52, planLimitStated: 52, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [] } });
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
        clients.add(res);
        req.on('close', () => clients.delete(res));
        res.write(`event: hello\ndata: ${JSON.stringify(hello())}\n\n`);
        if (clients.size === 1) monitor.tick({ full: !monitor.profilesAt });
        return undefined;
      }
      if (url.pathname.startsWith('/api/proxy-book')) return await proxyBook.handle(req, res, url, { readJson: body, sendJson: json });
      if (url.pathname === '/api/vault') { const r = await sources.vault.read({ fresh: url.searchParams.has('fresh') }); return json(res, 200, { vault: r.value, ...marks(r), mailError: Boolean(sources.mailboxes.swr.error) }); }
      if (url.pathname === '/api/mail/domains') { const r = await sources.domains.read({}); return json(res, 200, { ...r.value, ...marks(r) }); }
      if (url.pathname === '/api/mailboxes') { const r = await sources.mailboxes.read({}); return json(res, 200, { mailboxes: r.value.map((m) => ({ ...m, inVault: false })), ...marks(r) }); }
      if (url.pathname === '/api/proxy-countries') return json(res, 200, { proxies: [] });
      return json(res, 404, { error: 'fake: no such api' });
    } catch (err) {
      return json(res, err.status ?? 500, { error: err.message });
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    // what the real server does at start: read the profiles and renew whatever the file held
    monitor.tick({ full: true });
    sources.touchAll();
    proxyBook.warm();
    resolve({
      home: `http://127.0.0.1:${server.address().port}/`,
      db,
      close() { for (const c of clients) try { c.end(); } catch {} server.close(); server.closeAllConnections?.(); db.close(); },
    });
  }));
}

const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-reload-'));
const dbFile = path.join(dbDir, 'ui', 'dashboard.sqlite');
const dbCold = () => path.join(dbDir, `cold-${Math.random().toString(16).slice(2)}`, 'ui', 'dashboard.sqlite');
let chrome = null;
let ws = null;
let userDir = null;
let backend = null;
function cleanup() {
  try { ws?.close(); } catch {}
  try { chrome?.kill('SIGKILL'); } catch {}
  try { backend?.close(); } catch {}
  try { fs.rmSync(dbDir, { recursive: true, force: true }); if (userDir) fs.rmSync(userDir, { recursive: true, force: true }); } catch {}
}
const limit = setTimeout(() => { console.error('FAIL: over 150 s'); cleanup(); process.exit(1); }, 150_000);
let code = 0;
try {
  const port = 9300 + Math.floor(Math.random() * 600);
  userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-reload-chrome-'));
  chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${userDir}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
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
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  // The driver runs inside the page from its first moment: what it waits for, and when (ms since the navigation began).
  const DRIVER = (kind) => `(() => {
    window.__kind = ${JSON.stringify(kind)}; window.__done = null;
    let started = false;
    const ready = () => typeof S !== 'undefined' && S.config && typeof openSettings === 'function';
    const tick = () => {
      let ok = false;
      if (window.__kind === 'rows') ok = document.querySelectorAll('#rows tr[data-row]').length >= ${N_PROFILES};
      else if (window.__kind === 'system') {
        if (!started && ready()) { started = true; openSettings('system', false); }
        ok = !!document.querySelector('#q2-plan');
      } else if (window.__kind === 'pickers') {
        if (!started && ready() && S.vault) { started = true; document.querySelector('#btn-create').click(); setTimeout(() => document.querySelector('#q2-m-list')?.click(), 0); }
        ok = typeof MAILD !== 'undefined' && !!MAILD.roots && typeof Q !== 'undefined' && Q && Array.isArray(Q.tags) && Q.tags.length > 0;
      }
      if (ok) window.__done = Math.round(performance.now()); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  })();`;
  let driverId = null;
  /** F5 against `backend.home`: ms from the navigation start until the thing for `kind` shows. */
  async function f5(kind, maxMs = 20_000) {
    if (driverId) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: driverId });
    driverId = (await send('Page.addScriptToEvaluateOnNewDocument', { source: DRIVER(kind) })).result.identifier;
    await send('Page.navigate', { url: backend.home });
    const t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
      const done = await ev('window.__done').catch(() => null);
      if (done) return done;
      await sleep(20);
    }
    return -1;
  }
  const cases = {};
  const run = async (label, kinds, prep) => {
    cases[label] = {};
    for (const kind of kinds) {
      await prep(kind);
      cases[label][kind] = await f5(kind);
      console.log(`  ${label.padEnd(8)} ${kind.padEnd(8)} ${cases[label][kind]} ms`);
    }
  };
  const KINDS = ['rows', 'system', 'pickers'];

  console.log('cold (empty database, nothing in memory; every read takes 5 s):');
  await run('cold', KINDS, async () => { backend?.close(); backend = await makeBackend(dbCold()); });
  for (const k of KINDS.filter((x) => x !== 'system')) assert.ok(cases.cold[k] >= READ_MS - 300 && cases.cold[k] < 12_000, `cold ${k}: the read itself (${cases.cold[k]})`);
  // Hệ thống needs only what the first stream message holds (limit, count, key set): it does not wait for the vault read.
  assert.ok(cases.cold.system < 150, `cold system: from the page's own data (${cases.cold.system})`);

  console.log('warm (the server holds the copies):');
  backend?.close();
  backend = await makeBackend(dbFile);
  await sleep(READ_MS * 2 + 1500); // the first process fills memory and the file
  await run('warm', KINDS, async () => {});
  for (const k of KINDS) assert.ok(cases.warm[k] >= 0 && cases.warm[k] <= 200, `warm ${k}: ${cases.warm[k]} ms (target 200)`);

  console.log('restart (new server process, the database file kept):');
  await run('restart', KINDS, async () => { backend.close(); backend = await makeBackend(dbFile); });
  for (const k of KINDS) assert.ok(cases.restart[k] >= 0 && cases.restart[k] <= 200, `restart ${k}: ${cases.restart[k]} ms (target 200)`);

  console.log('both down (restart with AdsPower and the email service closed):');
  backend.close();
  flags.adsDown = true;
  flags.mailDown = true;
  await sleep(2000); // the copies in the file are old by now: they are renewed, and the renewal fails
  backend = await makeBackend(dbFile);
  const downRows = await f5('rows');
  console.log(`  down     rows     ${downRows} ms`);
  assert.ok(downRows >= 0 && downRows <= 300, `rows from the file with AdsPower closed: ${downRows} ms`);
  assert.equal(await ev(`document.querySelectorAll('#rows tr[data-row]').length`), N_PROFILES, 'no false empty: every profile row is there');
  const sys = await f5('system');
  console.log(`  down     system   ${sys} ms`);
  assert.ok(sys >= 0 && sys <= 300, `System tab from the file: ${sys} ms`);
  assert.equal(await ev(`S.vault.proxies.length`), 13, 'the vault is the saved one, not an empty one');
  await sleep(2500);
  const notices = await ev(`document.querySelector('#notices').textContent`);
  assert.match(notices, /AdsPower không trả lời/, 'the AdsPower failure is said');
  assert.match(notices, /Email không trả lời/, 'and the email one');
  assert.doesNotMatch(notices, /Chưa nhập khóa|Không đọc được kho/, 'no false "no key" / "cannot read"');
  const pick = await f5('pickers');
  console.log(`  down     pickers  ${pick} ms`);
  assert.ok(pick >= 0 && pick <= 300, `pickers from the file: ${pick} ms`);
  assert.ok((await ev(`Q.tags.length`)) > 0 && (await ev(`MAILD.roots.length`)) > 0, 'tags and domains are the saved ones');
  const size = fs.statSync(dbFile).size + (fs.existsSync(`${dbFile}-wal`) ? fs.statSync(`${dbFile}-wal`).size : 0);
  console.log(`  database after a sync with ${N_PROFILES} profiles, 13 proxies, ${mailboxList.length} mailboxes: ${(size / 1024).toFixed(0)} KB (file + wal)`);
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
