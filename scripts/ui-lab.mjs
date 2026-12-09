// A scratch dashboard for looking at screens (owner 2026-12-05, UI v16): the page files of a COPY (UI_PUBLIC / pub), the real
// proxy-book and new-profile parts over a stand-in AdsPower, and made-up profiles, accounts, proxies, bundles and jobs
// (example.com, 192.0.2.x / 203.0.113.x). Its own server on a free port, its own headless Chrome; never 8790, never AdsPower,
// never data/. Used by scripts/ui-v16-shots.mjs; import { startLab } to drive a page from another script.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { AdsPower } from '../src/browser/adspower/index.js';
import { createNewProfileConfig } from '../src/ui/new-profile-config.js';
import { createProxyBookUi } from '../src/ui/proxy-book-ui.js';
import { createProxyShelf, shelfAds } from '../src/ui/proxy-shelf.js';
import { JobManager } from '../src/ui/jobs.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const OSES = ['macOS', 'Windows', 'Linux', 'Android', 'iOS'];

export async function startLab({ pub = process.env.UI_PUBLIC ?? path.join(ROOT, 'src', 'ui', 'public'), profileCount = 26, withOs = true, login = !process.env.LAB_NOLOGIN } = {}) {
  if (!CHROME) throw new Error('no Chrome');
  const TOKEN = 'tok-' + Math.random().toString(16).slice(2);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-lab-'));
  // ---- stand-in AdsPower ----
  // v22: realistic proxy lengths: names of up to 24 characters, hosts of 16-30, users of 14-20, the longest exit IPs (example domains, TEST-NET addresses)
  const BOOK_HOSTS = ['pw109-dgproxy-01.example.org', 'resi-sgp-edge-04.example.net', 'proxy-vn-hcm-0231.example.org', 'gw7.mobile-pool.example.org', 'rot-eu-12.example.org', 'dc-fra-static-03.example.net', 'hn-4g-77.example.org', 'px16.example.org'];
  const BOOK_NAMES = ['VN-Mobile-HCM-0412', 'Residential Singapore 04', 'VN-02', 'Datacenter Frankfurt 03', '', 'Claude team proxy chính', 'HN-4G-77'];
  const book = Array.from({ length: 14 }, (_, i) => ({
    proxyId: String(i + 1), name: BOOK_NAMES[i % BOOK_NAMES.length], type: i % 3 ? 'http' : 'socks5', host: BOOK_HOSTS[i % BOOK_HOSTS.length], port: String(8000 + i * 137 % 1900 + 80),
    country: i === 12 ? 'US' : 'VN', tags: i % 2 ? ['VN'] : ['VN', 'mobile'], usedBy: i < 7 ? 1 : 0, test: false, note: i === 2 ? 'giữ cho Hà, chỉ dùng cho nhóm Claude Team User' : '', user: `user_${(7919 * (i + 3)).toString(16)}ab${i}xk${i + 40}`.slice(0, 20), password: 'FAKE-pw',
    exitIp: i < 7 ? [`198.51.100.${100 + i}`, `203.0.113.${200 + i}`, `192.0.2.${100 + i}`][i % 3] : null, appTags: [], profiles: [],
  }));
  const ads = new AdsPower({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', minGapMs: 0, slowGapMs: 0, hostChip: 'Apple M4 Max',
    kernelSettingsFile: path.join(tmp, 'k.json'), kernelLedgerFile: path.join(tmp, 'l.jsonl'), proxyCountryFile: path.join(tmp, 'pc.json'), newProfileSettingsFile: path.join(tmp, 'new-profile-settings.json') });
  ads.proxyCountries = async () => new Map(book.map((p) => [p.proxyId, { country: p.country, source: 'profiles', measuredAt: null }]));
  ads.call = async () => { throw new Error('no AdsPower call expected'); };
  const fakeBook = {
    cfg: { testProxyIds: [] },
    async call(command) { return command === 'get-proxy-list' ? { list: book.map((p) => ({ proxy_id: p.proxyId, type: p.type, host: p.host, port: p.port, user: p.user, password: p.password, remark: '', profile_count: '0', proxy_tags: [] })) } : { list: [] }; },
    async listProxies() { return book.map((p) => ({ ...p })); },
    async proxyTags() { return ['VN', 'mobile']; },
    async setProxyNote(id, note) { book.find((p) => p.proxyId === id).note = note ?? ''; return { proxyId: id, note: note ?? '' }; },
    async renameProxy(id, name) { return { proxyId: id, name }; },
    async setProxyTags(id, tags) { return { proxyId: id, tags }; },
  };
  const hub = { clients: new Set(), send(type, data) { for (const c of this.clients) c.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); } };
  const jobs = new JobManager({ hub, state: { jobs: [] }, persist() {} });
  const monitor = { profile: () => null, async tick() {}, profiles: [], raw: [], publish() {} };
  let config = null;
  const makeConfig = () => createNewProfileConfig({ ads, rawProfiles: () => [], os: 'mac', retryMs: 500 });
  config = makeConfig();
  const shelf = createProxyShelf(null); // the dashboard's own list, in memory (2026-12-06)
  const proxyBook = createProxyBookUi({ ads: shelfAds(fakeBook, shelf), shelf, jobs, monitor, on: true, reachOf: async () => ({ ok: true, ms: 40 }), onWrite: () => config.forget() });

  // ---- made-up data ----
  const now = Date.now();
  // v22: realistic lengths (the live data is longer than "acc1@example.com"): emails of 24-34 characters, plain names of 20-28,
  // some rows with no name, groups of 6-18 characters, proxy hosts of 16-30, exit IPs of the longest form, notes from empty to 80.
  // Example domains and TEST-NET addresses only.
  const GROUP_NAMES = ['Claude Team User', 'Claude Ultra 20x', 'Claude Admin', 'Mua hàng', 'CNA Copy Nhóm 2', 'Claude'];
  const EMAILS = ['olivia.stanton.ops@example.org', 'k.lindqvist92@mail.example.org', 'sam.okafor@studio.example.org', 'priya.nair.dev@example.org', 'li.wen.accounting@example.org', 'carlos.mendes.1987@example.org',
    'a.kowalski@northwind.example.org', 'ines.duarte.sales@example.org', 'hannah.brooks@lab.example.org', 'to.minh.quan@example.org', 'rafael.ortiz.marketing@example.org', 'yuki.tanaka.research@example.org'];
  const PLAIN = ['Hồ sơ mua hàng Hà Nội 03', 'Tài khoản dự phòng số 7', 'Chạy quảng cáo quý bốn', 'Nhóm bán hàng miền Nam', 'Kho thử nghiệm proxy 12', 'Khách doanh nghiệp lớn số 9'];
  const HOSTS = ['pw109-dgproxy-01.example.org', 'resi-sgp-edge-04.example.net', 'proxy-vn-hcm-0231.example.org', 'gw7.mobile-pool.example.org', 'rot-eu-12.example.org', 'dc-fra-static-03.example.net', 'hn-4g-77.example.org', 'px16.example.org'];
  const NOTES = ['', '', 'đăng nhập từ máy chính', '', '', 'Tài khoản dự phòng, chỉ dùng khi tài khoản chính bị khóa; nhớ đổi proxy sau mỗi tuần.', '', 'chờ xác minh điện thoại', '', '', 'Gói Team, 5 chỗ; chủ là chị Hà (kế toán)', '', ''];
  const exitIp = (i) => (i % 9 === 4 ? '' : [`198.51.100.${100 + (i % 100)}`, `203.0.113.${200 + (i % 50)}`, `192.0.2.${i % 3 ? 100 + i : 7 + i}`][i % 3]);
  const profiles = Array.from({ length: profileCount }, (_, i) => {
    const kind = i % 6 === 3 ? 'plain' : i % 11 === 5 ? 'blank' : 'email'; // some rows are named, some not named at all
    const email = kind === 'email' ? EMAILS[i % EMAILS.length].replace(/^([^@]+)/, (m) => (i < EMAILS.length ? m : `${m.slice(0, -1)}${i % 10}`)) : ''; // same length, still unique
    const name = kind === 'plain' ? PLAIN[i % PLAIN.length] : kind === 'blank' ? '' : email;
    return {
      id: `p${i + 1}`, no: String(900 - i), name, remark: NOTES[i % NOTES.length], groupId: String(1 + (i % GROUP_NAMES.length)), groupName: GROUP_NAMES[i % GROUP_NAMES.length], ip: i === 1 ? '198.51.100.100' : exitIp(i),
      country: i % 7 === 0 ? 'US' : 'VN', lastOpen: Math.floor((now - (i === 7 ? 420 * 24 : i * 7 + 3) * 3_600_000) / 1000), created: now - (60 - i) * 86_400_000,
      proxy: { soft: 'other', type: i % 3 ? 'http' : 'socks5', host: HOSTS[i % HOSTS.length], port: '8080', auth: true }, tags: i % 4 === 0 ? ['VN'] : [], isTest: false,
      ...(withOs ? { os: OSES[[0, 0, 1, 0, 1, 2, 0, 3, 1, 4][i % 10]] } : {}),
      email, linked: kind === 'email', login: !login ? {} : i % 6 === 0 ? { 'claude.ai': { status: 'logged-out', at: now - 3_600_000, href: '' } } : { 'claude.ai': { status: 'ok', at: now - (i + 1) * 1_200_000, href: '' } }, gate: null,
      score: i % 3 === 0 ? { score: 88 - i, verdict: 'pass', at: now, required: { got: 10, max: 10 }, advanced: { got: 8, max: 9 }, groups: [] } : null,
    };
  });
  const account = (p, i) => ({ email: p.email, isTest: false, addedAt: p.created, status: 'active', profile: { id: p.id, no: p.no, name: p.name, groupName: p.groupName, open: i === 1, ...(p.os ? { os: p.os } : {}) }, nameMismatch: false,
    proxy: { id: String(1 + (i % 14)), host: p.proxy.host, port: p.proxy.port, type: p.proxy.type, test: false }, bundle: login && i % 2 ? { file: `b${i}.json`, exportedAt: new Date(now - i * 86_400_000).toISOString(), cookieCount: 40 + i, cache: i % 4 ? { mb: 12, files: 300 } : null, measured: true } : null,
    fidelity: null, gate: null, score: p.score, login: p.login, mailbox: i % 3 ? { found: true, expiresAt: now + 20 * 86_400_000, suspended: false, tag: '', category: '' } : null });
  const gone = [1, 2, 3].map((i) => ({ id: `s${i}`, no: String(40 + i), name: ['hannah.brooks.archive@example.org', 'Tài khoản cũ khách số 4', 'rafael.ortiz.marketing@example.org'][i - 1], os: OSES[i % 5] }));
  const vault = () => ({
    accounts: [...profiles.map(account).filter((a) => a.email), { email: 'chua-co-profile@example.com', isTest: false, addedAt: now, status: 'none', profile: null, nameMismatch: false, proxy: null, bundle: null, fidelity: null, gate: null, score: null, login: {}, mailbox: null }],
    unlinked: gone.map((g, i) => ({ status: 'stored', isTest: false, profile: { id: g.id, no: g.no, name: g.name, groupName: 'Claude', ...(withOs ? { os: g.os } : {}) }, daysLeft: 22 - i * 8, deletedAt: now - 864e5 * (8 + i * 8), bundle: i === 0 ? { file: 's1.json', exportedAt: new Date(now - 9 * 864e5).toISOString(), cookieCount: 52, cache: { mb: 9, files: 200 }, measured: true } : null, fidelity: null, gate: null, score: null })),
    proxies: book.map((p) => ({ id: p.proxyId, type: p.type, host: p.host, port: p.port, test: false, used: p.usedBy, accounts: [], others: [], users: [], removed: [], needsChange: false })),
    removed: [], limit: 52, used: profiles.length, limitStated: 52, limitSource: 'default', limitMax: 10000, mail: { configured: true, mailboxes: 3 }, warnDays: 5, recycleDays: 30, proxyLimit: 1, graceDays: 7,
  });
  const bundles = Array.from({ length: 6 }, (_, i) => ({ file: `b${i}.json`, bytes: 120000, exportedAt: new Date(now - i * 3 * 864e5).toISOString(), deletedAt: i % 3 === 0 ? new Date(now - i * 2 * 864e5).toISOString() : null, source: { id: i === 3 || i === 5 ? `x${i}` : `p${i + 1}`, no: String(900 - i), name: i === 2 ? PLAIN[1] : EMAILS[i % EMAILS.length], groupId: '1', groupName: GROUP_NAMES[i % GROUP_NAMES.length] }, layers: ['cookie', 'config'], cookieCount: 40 + i, domainCount: 4, topDomains: [['claude.ai', 20], ['anthropic.com', 8]], ua: 'Mozilla/5.0', proxy: { soft: 'other', host: HOSTS[i % HOSTS.length], auth: true }, cache: i % 2 ? { mb: 12, files: 300 } : null, measured: true, seeds: true, hints: true, gaps: [] }));
  const qp = profiles.slice(0, 5).map((p, i) => ({ profileId: p.id, no: p.no, name: p.name, source: i % 2 ? 'rebuilt' : 'new', verdict: i === 3 ? 'fail' : 'pass', deleted: false, at: now - i * 3_600_000, score: 96 - i * 7, required: { got: i === 3 ? 6 : 10, max: 10 }, advanced: { got: 8, max: 9 }, groups: i === 3 ? [{ key: 'canvas', label: 'Canvas', state: 'fail', part: 'required' }] : [], exists: true }));
  const quality = { summary: { profiles: 5, scored: 5, average: 82.4, lost: [{ key: 'canvas', label: 'Canvas', part: 'required', weight: 5, failed: 1, measured: 5, pointsLost: 5 }], unmeasured: [{ key: 'audio', label: 'Âm thanh', weight: 3, profiles: 2 }] }, profiles: qp, history: qp.map((p) => ({ profileId: p.profileId, no: p.no, name: p.name, at: p.at, score: p.score, verdict: p.verdict, source: p.source })) };
  const sample = (kind, title, st, extra = {}) => ({ id: `j-${kind}-${Math.random().toString(16).slice(2, 6)}`, kind, title, lane: 'quick', status: st, createdAt: now - 600_000, startedAt: now - 590_000, endedAt: st === 'running' ? null : now - 580_000, claims: [], log: [], logCount: 0, items: [{ key: 'a', label: 'acc1@example.com', status: st === 'running' ? 'working' : 'done', detail: '' }], ...extra });
  let jobNo = 0;
  const mkItems = (n, bad = 0, st = 'done', off = (jobNo += 3)) => Array.from({ length: n }, (_, i) => ({ key: `i${i}`, label: EMAILS[(i + off) % EMAILS.length], status: i < bad ? 'error' : st, detail: '' }));
  const ago = (min) => ({ createdAt: now - min * 60_000, startedAt: now - min * 60_000 + 2000, endedAt: now - min * 60_000 + 2000 + (30 + min) * 1000 });
  const pastJobs = [
    sample('create', 'Tạo 1 profile chưa gắn email', 'done', { ...ago(12), items: mkItems(6, 1) }),
    sample('export', 'Lưu profile #899', 'done', { ...ago(55), items: mkItems(1) }),
    sample('delete', 'Xóa profile #880', 'failed', { ...ago(130), error: '1/1 dòng lỗi', items: mkItems(1, 1) }),
    sample('open', 'Mở profile #890', 'done', { ...ago(300), items: mkItems(1) }),
    sample('export', 'Lưu 12 profile', 'done', { ...ago(900), items: mkItems(12) }),
    sample('restore', 'Khôi phục #41', 'done', { ...ago(2000), items: mkItems(1), result: { summary: 'Đã khôi phục · mất 2 mục' } }),
    sample('change-proxy', 'Đổi proxy 4 profile', 'done', { ...ago(3000), items: mkItems(4) }),
    sample('login', 'Đăng nhập lại 3 profile', 'cancelled', { ...ago(4300), items: mkItems(3, 0, 'pending') }),
    sample('create', 'Khôi phục từ thùng rác · 3 profile', 'done', { ...ago(6000), items: mkItems(2) }),
    sample('delete-proxy', 'Xóa 5 proxy', 'done', { ...ago(9000), items: mkItems(5) }),
  ];
  const state = { jobs: pastJobs };
  const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/views.js': 'views.js', '/sheet.js': 'sheet.js', '/style.css': 'style.css' };
  const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
  const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  async function body(req) { let s = ''; for await (const c of req) s += c; return s ? JSON.parse(s) : {}; }
  const snapshot = () => ({ api: { up: true, ok: true, port: 50325 }, profiles, groups: GROUP_NAMES.map((name, i) => ({ id: String(1 + i), name })), openIds: ['p2'], busy: { p5: { status: 'running', title: 'Đang đổi proxy' } }, profilesAt: Date.now() });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (STATIC[url.pathname]) {
        if (!fs.existsSync(path.join(pub, STATIC[url.pathname]))) { res.writeHead(404); return res.end(); } // the two v23 style files may not exist in an older copy
        let text = fs.readFileSync(path.join(pub, STATIC[url.pathname]), 'utf8');
        if (url.pathname === '/') text = text.replace('__UI_TOKEN__', TOKEN);
        res.writeHead(200, { 'Content-Type': `${TYPES[STATIC[url.pathname].split('.').pop()]}; charset=utf-8`, 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' });
        return res.end(text);
      }
      if (!url.pathname.startsWith('/api/')) { res.writeHead(404); return res.end(); }
      if ((req.headers['x-ui-token'] ?? url.searchParams.get('token')) !== TOKEN) return json(res, 401, { error: 'token' });
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        hub.clients.add(res);
        req.on('close', () => hub.clients.delete(res));
        return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot: snapshot(), jobs: state.jobs, sites: [{ id: 'claude.ai', label: 'Claude' }], config: { showWindow: true, mail: true, proxyEdit: true, proxyPaste: true, directDelete: true, testPrefix: 'TEST-', headlessDefault: true, keepProxy: true, planLimit: 52, planLimitStated: 52, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [] } })}\n\n`);
      }
      if (url.pathname === '/api/proxy-book/reach') return json(res, 200, await proxyBook.reach(await body(req)));
      if (url.pathname.startsWith('/api/proxy-book')) return await proxyBook.handle(req, res, url, { readJson: body, sendJson: json });
      if (/^\/api\/jobs\/[\w-]+\/applied$/.test(url.pathname)) { // v19: made-up sent settings so the result dialog's "Thông số" tab renders
        const mk = (i) => [{ key: 'ua', label: 'Hệ điều hành', value: 'macOS' }, { key: 'kernel', label: 'Bản Chrome', value: '155' }, { key: 'language', label: 'Ngôn ngữ', value: 'vi-VN' }, { key: 'timezone', label: 'Múi giờ', value: 'Asia/Ho_Chi_Minh' }, { key: 'group_id', label: 'Nhóm', value: '0' },
          { key: 'resolution', label: 'Độ phân giải', value: i % 2 ? '1920 x 1080' : '1440 x 900' }, { key: 'cores', label: 'Số nhân', value: String([4, 8, 8, 10, 12][i % 5]) }, { key: 'memory', label: 'RAM', value: `${[8, 16, 16, 8, 32][i % 5]} GB` }];
        return json(res, 200, { applied: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`k${i}`, i === 4 ? null : mk(i)])) });
      }
      if (url.pathname === '/api/vault') return json(res, 200, { vault: vault(), stale: false, age: 0, error: false });
      if (url.pathname === '/api/quality') return json(res, 200, { quality });
      if (url.pathname === '/api/bundles') return json(res, 200, { bundles });
      if (url.pathname === '/api/kernels') return json(res, 200, { kernels: { settings: ads.getKernelSettings(), kernels: [{ version: '155', downloaded: true }, { version: '156', downloaded: true }], chances: [{ version: '155', pct: 100 }], profiles: [], spread: { 155: 20, 156: 6 }, mismatched: [], at: Date.now() } });
      if (url.pathname === '/api/new-profile') return json(res, 200, { view: config.get({ country: url.searchParams.get('country') }) });
      if (url.pathname === '/api/new-profile/settings') { const b = await body(req); return json(res, 200, { view: await config.save({ patch: b.patch, country: b.country, acceptRisk: b.acceptRisk }) }); }
      if (url.pathname === '/api/new-profile/reset') { const b = await body(req); return json(res, 200, { view: await config.reset({ keys: b.keys, country: b.country }) }); }
      if (url.pathname === '/api/new-profile/forecast') { const b = await body(req); return json(res, 200, { forecast: config.forecast({ country: b.country, settings: b.settings }) }); }
      if (url.pathname === '/api/proxy-countries') return json(res, 200, await config.proxies({ fresh: url.searchParams.has('fresh') }));
      if (url.pathname === '/api/mail/domains') return json(res, 200, { roots: [{ name: 'example.org', subs: ['mail.example.org', 'shop.example.org'] }, { name: 'example.net', subs: [] }] }); // the create dialog's Tên miền lists (UI v29: the lab no longer shows the 'mail down' row it used to)
      if (url.pathname === '/api/mailboxes') return json(res, 200, { mailboxes: [{ email: 'moi1@example.com', expiresAt: now + 5 * 864e5 }, { email: 'moi2@example.com', expiresAt: now + 9 * 864e5 }] });
      if (url.pathname === '/api/settings') return json(res, 200, { settings: { emailApiKey: true } });
      return json(res, 404, { error: 'fake: no such api' });
    } catch (err) {
      return json(res, err.status ?? 500, { error: err.message, ...(err.risky ? { risky: err.risky } : {}) });
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  config.warm();
  const port = 9300 + Math.floor(Math.random() * 600);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-lab-chrome-'));
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let ws = null;
  for (let i = 0; i < 75 && !ws; i++) {
    try { const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page'); if (page) ws = new WebSocket(page.webSocketDebuggerUrl); } catch {}
    if (!ws) await sleep(200);
  }
  if (!ws) throw new Error('Chrome debugging port did not answer');
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('websocket error')); });
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) { pending.get(d.id)?.(d); pending.delete(d.id); }
    if (d.method === 'Runtime.exceptionThrown') errors.push((d.params.exceptionDetails?.exception?.description ?? 'exception').split('\n').slice(0, 3).join(' / '));
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'eval error');
    return r.result?.result?.value;
  };
  const until = async (expr, what, tries = 100) => { for (let i = 0; i < tries; i++) { if (await ev(expr).catch(() => false)) return; await sleep(100); } throw new Error(`timed out: ${what}`); };
  await send('Runtime.enable');
  await send('Page.enable');
  const lab = {
    send, ev, until, errors, sleep, profiles, book, gone, state,
    async size(w, h = 900) { await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); },
    async theme(t) { await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: t }] }); },
    async load() { await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` }); await until('typeof S !== "undefined" && !!S.vault && !!S.snap && !!document.querySelector("#rows tr[data-row]")', 'page loaded', 200); await sleep(400); },
    async shot(file) { await sleep(250); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); },
    async click(selector) {
      const [x, y] = await ev(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      await sleep(150);
    },
    push: (type, data) => hub.send(type, data),
    async close() {
      try { ws.close(); } catch {}
      try { chrome.kill('SIGKILL'); } catch {}
      for (const c of hub.clients) try { c.end(); } catch {}
      try { server.close(); } catch {}
      try { fs.rmSync(tmp, { recursive: true, force: true }); fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    },
  };
  return lab;
}
