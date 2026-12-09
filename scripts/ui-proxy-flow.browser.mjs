#!/usr/bin/env node
// The "Tạo profile" / "Cài đặt" / "Đổi proxy" flow in a real headless Chrome with the proxy book switched ON, against
// a stand-in AdsPower that has the method signatures of src/browser/adspower (listProxies, addProxies, renameProxy,
// setProxyTags, proxyTags, pickFreeProxies, releaseProxies, changeProfileProxy, createGroup) behind the real adapter
// (src/ui/proxy-book-ui.js) and a real JobManager. The page files are the dashboard's own, served with its CSP and a
// token; the rest of the API is a small fake with invented data (example.com, 203.0.113.x). Nothing reaches AdsPower.
// Not part of `npm test` (it starts Chrome). Hard limit 80 s; Chrome and the server are always closed.
//   node scripts/ui-proxy-flow.browser.mjs [--shots <dir>]        exit 0 pass, 1 fail, 2 no Chrome (CHROME_BIN overrides the path)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createProxyBookUi } from '../src/ui/proxy-book-ui.js';
import { JobManager } from '../src/ui/jobs.js';
import { createRemarkEditor } from '../src/ui/remark.js';

const PUB = process.env.UI_PUBLIC ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'public');
const CHROME = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TOKEN = 'tok-' + Math.random().toString(16).slice(2);
const FAKE_PASSWORD = 'FAKE-Pw-5521xq';
const SHOTS = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!CHROME) {
  console.log('SKIP: no Chrome on this machine');
  process.exit(2);
}

// ---- the stand-in AdsPower (same signatures as the proxy book) ----
const LONG_USER = 'customer-session-98765-country-vn-city-hanoi-sessionlength-30';
const book = Array.from({ length: 16 }, (_, i) => ({
  proxyId: String(i + 1), name: i < 3 ? `VN-0${i + 1}` : '', type: i % 3 ? 'http' : 'socks5', host: `203.0.113.${10 + i}`, port: '8080',
  country: i === 13 ? 'US' : 'VN', tags: i % 2 ? ['VN'] : ['VN', 'mobile'], usedBy: i < 2 ? 1 : 0, test: false,
  exitIp: i < 2 ? `198.51.100.${i + 1}` : null, appTags: [], profiles: i < 2 ? [{ profileId: 'p1', no: 7, name: 'an@example.com' }] : [],
  user: i === 1 ? null : i === 2 ? LONG_USER : `px-user-${i + 1}`, // shown on the Proxy screen (owner: «Hiện cả user proxy»)
  password: 'FAKE-saved-Pw-7710', // what the real back end never returns: the adapter must not pass it on
}));
book[4].tags = ['mobile', 'app-tag'];
book[4].appTags = ['app-tag'];
book[3].type = 'ssh'; // saved, of a kind that is never given out
const calls = [];
const ads = {
  async listProxies() { return book.map((p) => ({ ...p })); },
  async proxyTags() { return [...new Set(book.flatMap((p) => p.tags))].sort(); },
  async addProxies(list) {
    calls.push(['addProxies', JSON.stringify(list)]);
    return list.map((it) => {
      if (it.error) return it;
      const id = String(book.length + 1);
      book.push({ proxyId: id, name: '', type: it.proxy.type ?? 'socks5', host: it.proxy.host, port: it.proxy.port, country: null, tags: [], appTags: [], profiles: [], exitIp: null, usedBy: 0, test: false });
      return { line: it.line, proxyId: id, type: 'socks5', host: it.proxy.host, port: it.proxy.port, existed: false };
    });
  },
  async renameProxy(id, name) { calls.push(['renameProxy', id, name]); book.find((p) => p.proxyId === id).name = name.trim(); return { proxyId: id, name: name.trim() }; },
  async setProxyTags(id, tags) { calls.push(['setProxyTags', id, tags]); book.find((p) => p.proxyId === id).tags = tags; return { proxyId: id, tags }; },
  async pickFreeProxies() { return []; },
  releaseProxies() {},
  // Takes a moment, as the real one does: a job that ends before its POST answers is shown as still running by the page.
  async changeProfileProxy(profileId, proxyId, o) { calls.push(['changeProfileProxy', profileId, proxyId, o.acceptCountryChange]); await sleep(300); return { changed: true }; },
  async createGroup(name) { calls.push(['createGroup', name]); return { group_id: '900', created: true }; },
};
const parse = (text) => text.split('\n').filter((l) => l.trim()).map((l, i) => {
  const [host, port, user, pass] = l.trim().split(':');
  return port ? { line: i + 1, proxy: { type: null, host, port, user, pass } } : { line: i + 1, error: { code: 'X', message: `Dòng ${i + 1}: sai định dạng.` } };
});
const hub = { clients: new Set(), send(type, data) { for (const c of this.clients) c.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); } };
const jobs = new JobManager({ hub, state: { jobs: [] }, persist() {} });
const profile = { id: 'p1', no: 7, name: 'an@example.com', remark: '', groupId: '0', groupName: '', ip: '', country: 'VN', lastOpen: null, created: Date.now(), proxy: { soft: 'other', type: 'http', host: '203.0.113.10', port: '8080', auth: true }, tags: [], isTest: false, email: 'an@example.com', linked: true, login: {}, gate: null, score: null };
const monitor = { profile: (id) => (id === 'p1' ? profile : null), async tick() {}, profiles: [profile], raw: [], publish() { profile.remark = this.profiles[0].remark; this.profiles[0] = profile; hub.send('snapshot', snapshot()); } };
// Ghi chú (src/ui/remark.js, the real one) over a stand-in profile whose remark holds a pasted proxy line.
const kept = { profile_id: 'p1', profile_no: '7', name: 'an@example.com', remark: `Khách A\n203.0.113.5:8080:userx:${FAKE_PASSWORD}`, user_proxy_config: { proxy_password: FAKE_PASSWORD } };
const remarkWrites = [];
const saveRemark = createRemarkEditor({ jobs, monitor, ads: { async getProfile() { return structuredClone(kept); }, async updateProfile(id, fields) { remarkWrites.push([id, fields]); kept.remark = fields.remark; } } });
profile.remark = `Khách A\n203.0.113.5:8080:***`;
// The job that finds the country of added proxies (actions.probeProxies in the dashboard): here it just takes a moment.
const check = async (ids) => jobs.create({ kind: 'probe', lane: 'quick', title: `Thêm ${ids.length} proxy`, items: ids.map((id) => ({ key: `proxy:${id}`, label: `Proxy #${id}` })), run: async (ctx) => {
  for (const id of ids) ctx.update(`proxy:${id}`, 'working');
  await sleep(1200);
  for (const id of ids) { book.find((p) => p.proxyId === id).country = 'VN'; ctx.update(`proxy:${id}`, 'done', 'VN'); }
} });
const proxyBook = createProxyBookUi({ ads, jobs, monitor, on: true, parse, check });
const snapshot = () => ({ api: { ok: true, port: 50325 }, profiles: [profile], groups: [{ id: '11', name: 'Claude' }], openIds: [], busy: {}, profilesAt: Date.now() });
const vault = () => ({
  accounts: [{ email: 'an@example.com', status: 'active', profile: { id: 'p1', no: 7, name: 'an@example.com' }, isTest: false }], unlinked: [],
  proxies: book.map((p) => ({ id: p.proxyId, type: p.type, host: p.host, port: p.port, test: false, used: p.usedBy, accounts: [], others: [], users: [], removed: [], needsChange: false })),
  proxyLimit: 1, limit: 52, used: 1, limitStated: 52, limitSource: 'default', limitMax: 10000, mail: { configured: true, mailboxes: 0 }, warnDays: 5,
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
  try { if (dir) fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
const limit = setTimeout(() => {
  console.error('FAIL: over 80 s');
  cleanup();
  process.exit(1);
}, 80_000);

const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
async function body(req) {
  let s = '';
  for await (const c of req) s += c;
  return s ? JSON.parse(s) : {};
}

let code = 0;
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
      if ((req.headers['x-ui-token'] ?? url.searchParams.get('token')) !== TOKEN) return json(res, 401, { error: 'token' });
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        hub.clients.add(res);
        req.on('close', () => hub.clients.delete(res));
        return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot: snapshot(), jobs: [], sites: [{ site: 'claude.ai', canLogin: true }], config: { mail: true, testPrefix: 'TEST-', headlessDefault: true, planLimit: 52, planLimitStated: 52, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [] } })}\n\n`);
      }
      if (url.pathname.startsWith('/api/proxy-book')) return await proxyBook.handle(req, res, url, { readJson: body, sendJson: json });
      if (url.pathname === '/api/vault') return json(res, 200, { vault: vault() });
      if (url.pathname === '/api/proxy-countries') return json(res, 200, { proxies: book.map((p) => ({ id: p.proxyId, country: p.country, reason: null })) });
      if (url.pathname === '/api/mailboxes') return json(res, 200, { mailboxes: [] });
      if (url.pathname === '/api/mail/domains') return json(res, 200, { roots: [{ name: 'alno.org', warn: false, subs: ['abc.alno.org', 'xyz.alno.org'] }, { name: 'solo.net', warn: true, subs: [] }] });
      if (url.pathname === '/api/profiles/remark') return json(res, 200, await saveRemark(await body(req)));
      if (url.pathname === '/api/actions/quick-create') {
        const b = await body(req);
        posted.push(b);
        const job = jobs.create({ kind: 'create', lane: 'quick', title: 'Tạo profile (thử)', items: [{ key: 'x', label: 'x' }], run: async (ctx) => ctx.update('x', 'done') });
        return json(res, 202, { job: jobs.summary(job) });
      }
      return json(res, 404, { error: 'fake: no such api' });
    } catch (err) {
      return json(res, err.status ?? 500, { error: err.message });
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = 9300 + Math.floor(Math.random() * 600);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-flow-'));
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
  const key = async (k, code = k, kc = 27) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: kc });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: kc });
    await sleep(150);
  };
  const realClick = async (selector) => {
    const [x, y] = await ev(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    await sleep(150);
  };
  const until = async (expr, what) => {
    for (let i = 0; i < 80; i++) { if (await ev(expr).catch(() => false)) return; await sleep(100); }
    throw new Error(`timed out: ${what}`);
  };
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await until('typeof S !== "undefined" && !!S.vault && PXB.on === true', 'page loaded, proxy book on');

  // 1. Create: type, go to Cài đặt with the gear, come back: the typing is intact.
  await ev(`document.querySelector('#btn-create').click()`);
  await until(`!!document.querySelector('#q2-m-list')`, 'create dialog');
  assert.equal(await ev(`['#q2-n', '#q2-name', '#q2-group', '#q2-tabs'].every((x) => document.querySelector(x)) + '|' + !!document.querySelector('[data-q2-src]') + '|' + document.querySelector('#q2-px').getClientRects().length`), 'true|false|1', 'quick way: number, name, group, pages; no emails; the proxy block is always there');
  // Every disabled button says why, in at most 6 words.
  const mute = `[...document.querySelectorAll('#dlg button:disabled')].filter((b) => !b.title || b.title.split(/\\s+/).length > 6).map((b) => b.id || b.textContent)`;
  assert.deepEqual(await ev(mute), [], 'default: disabled buttons have a short title');
  // Every label left of its control.
  assert.equal(await ev(`[...document.querySelectorAll('#dlg .cr-form .q2-r:not(:has(textarea.textarea:not(#q2-tabs)))')].every((r) => r.querySelector('.q2-rlab').getBoundingClientRect().right <= r.querySelector('.q2-rc').getBoundingClientRect().left)`), true, 'labels stand left (round 2: a box of lines, the emails, is under its label)');
  // "Theo email" starts at new mailboxes: number, domain as hostmail picks it, random names that can be typed over, a tag.
  await ev(`document.querySelector('#q2-m-list').click()`);
  await until(`!!MAILD.roots`, 'domains listed');
  assert.equal(await ev(`/^[a-z]+(\\.[a-z]+)?\\d+(\\.[a-z]+)?$/.test(document.querySelector('#q2-names').value) + '|' + !!document.querySelector('#q2-mk-tag') + '|' + !!document.querySelector('#q2-emails') + '|' + document.querySelector('#q2-sub').disabled`), 'true|true|false|true');
  assert.deepEqual(await ev(mute), [], 'new email: disabled buttons have a short title');
  await ev(`document.querySelector('#q2-s-paste').click()`);
  assert.equal(await ev(`!!document.querySelector('#q2-emails') + '|' + document.querySelector('#q2-go').disabled`), 'true|true', 'nothing pasted yet');
  const type = (text) => ev(`(() => { const t = document.querySelector('#q2-emails'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const rows = `[...document.querySelectorAll('#q2-pk li:not(.none)')].map((li) => li.className + ':' + li.querySelector('.st').textContent + ':' + li.title.split(' · ').slice(1).join(' · '))`;
  // Five entries, one per kind this stand-in can show; only the number of an existing profile is said.
  await type('b@example.com, an@example.com;b@example.com\nnguyen van a\nc@example.com');
  assert.deepEqual(await ev(rows), [':Mới:', 'has:Đã có:đã có profile #7 — bỏ qua', 'out:Bỏ:trùng — bỏ', 'bad:Bỏ:không phải email — bỏ', ':Mới:']);
  assert.equal(await ev(`document.querySelector('#q2-pk-n').textContent + '|' + document.querySelector('#q2-go').textContent`), '2|Tạo 2 profile');
  assert.equal(await ev(`!!document.querySelector('#q2-n')`), false, 'the emails decide the number: no stepper');
  assert.deepEqual(await ev(mute), [], 'emails: disabled buttons have a short title');
  await type('an@example.com\nxin');
  assert.equal(await ev(`document.querySelector('#q2-go').disabled + '|' + document.querySelector('#q2-go').title`), 'true|Không có email cần tạo');
  await type(Array.from({ length: 51 }, (_, i) => `n${i}@example.com`).join('\n'));
  assert.equal(await ev(`document.querySelector('#q2-go').title`), 'Tối đa 50 email');
  assert.equal(await ev(`DLG().scrollHeight - DLG().clientHeight + '|' + (document.querySelector('#dlg .q2-body').scrollHeight > document.querySelector('#dlg .q2-body').clientHeight) + '|' + (document.querySelector('#q2-pk').scrollHeight > document.querySelector('#q2-pk').clientHeight)`), '0|false|true', 'many emails (v26 F, owner: the "Đã chọn" list is what scrolls, nothing is pushed under the footer): the dialog does not scroll, the body fits, the list scrolls inside');
  await type('x@example.com');
  await ev(`document.querySelector('[data-q2-drop="paste:0"]').click()`);
  assert.equal(await ev(`document.querySelector('#q2-emails').value + '|' + document.querySelector('#q2-pk-n').textContent`), '|0', 'a line dropped leaves the box too');
  await ev(`(() => { const t = document.querySelector('#q2-emails'); t.value = 'b@example.com\\nc@example.com'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  assert.equal(await ev(`document.querySelector('#q2-to-set').getAttribute('aria-label') + '|' + document.querySelector('#q2-to-set').title`), 'Cài đặt|Cài đặt');
  assert.match(await ev(`document.querySelector('#q2-px').innerText`), /Tự gán/, 'the proxy block says how a proxy is chosen (owner 2026-12-04: always shown)');
  assert.equal(await ev(`document.querySelector('#q2-go').textContent`), 'Tạo 2 profile');
  await ev(`document.querySelector('#q2-to-set').click()`);
  await until(`document.querySelector('#dlg').dataset.screen === 'settings' && document.querySelectorAll('.q2-prow').length === 16`, 'settings proxy list');
  assert.equal(await ev(`[...document.querySelectorAll('[data-q2-sect]')].map((b) => b.dataset.q2Sect).join()`), 'proxy,config', 'from Tạo profile: no Hệ thống');

  // Only HTTP and SOCKS5 are written, and the placeholder shows the two forms. Over the line limit: kept, not sent.
  assert.deepEqual(await ev(`[...new Set([...document.querySelectorAll('.q2-prow .q2-pty')].map((c) => c.textContent))].sort()`), ['HTTP', 'Loại không dùng', 'SOCKS5']);
  assert.equal(await ev(`[...document.querySelectorAll('.q2-prow')][3].querySelector('.q2-pty').textContent + '|' + [...document.querySelectorAll('.q2-prow')][3].querySelector('.q2-pst').textContent`), 'Loại không dùng|Chưa dùng');
  assert.doesNotMatch(await ev(`DLG().innerText`), /SSH|tự gán|IP ra/, 'no raw kind, no inner note, no "IP ra" label');
  // Every line shows host:port, then the exit IP as it is with the country's flag after it; without an IP only the flag.
  const WAY = (n) => `[...document.querySelectorAll('.q2-prow')][${n}].querySelector('.q2-way')`;
  assert.equal(await ev(`document.querySelector('.q2-prow .q2-phost').textContent + '|' + ${WAY(0)}.textContent`), '203.0.113.10:8080|\u{1F1FB}\u{1F1F3}198.51.100.1');
  assert.equal(await ev(`${WAY(2)}.textContent + '|' + ${WAY(2)}.querySelector('.cc-flag').getAttribute('aria-label') + '|' + ${WAY(2)}.querySelector('.cc-flag').title`), '\u{1F1FB}\u{1F1F3}Chưa đo|Việt Nam|Việt Nam'); // 2026-12-05: no exit IP yet -> "Chưa đo" beside the flag (was the country code)
  assert.equal(await ev(`${WAY(13)}.textContent + '|' + ${WAY(13)}.querySelector('.cc-flag').getAttribute('aria-label')`), '\u{1F1FA}\u{1F1F8}Chưa đo|Hoa Kỳ');
  // The login user of every proxy: shown, "—" when there is none, a long one cut with … and whole in its title.
  const USER = (n) => `[...document.querySelectorAll('.q2-prow')][${n}].querySelector('.q2-puser')`;
  assert.equal(await ev(`${USER(0)}.textContent + '|' + ${USER(1)}.textContent + '|' + ${USER(2)}.title`), `User px-user-1|User —|${LONG_USER}`);
  assert.equal(await ev(`${USER(2)}.scrollWidth > ${USER(2)}.clientWidth && getComputedStyle(${USER(2)}).textOverflow === 'ellipsis'`), true, 'a long user is cut with …');
  // Each entry names the account on it: the email of its profile, no click needed.
  assert.match(await ev(`document.querySelector('.q2-prow').innerText`), /VN-01[\s\S]*(HTTP|SOCKS5)\s*·\s*1 profile/);
  assert.equal(await ev(`(document.documentElement.outerHTML + JSON.stringify(PXB) + JSON.stringify([...S.jobs.values()]) + JSON.stringify(S.snap)).includes('FAKE-saved-Pw')`), false, 'no saved password on the page');
  assert.equal(await ev(`(document.querySelector('#tab-accounts').outerHTML + JSON.stringify(S.snap) + JSON.stringify([...S.jobs.values()]) + location.href).includes('px-user-')`), false, 'the user is on the Proxy screen only: not in the table, snapshot, jobs or URL');
  assert.match(await ev(`document.querySelector('#q2-sf').innerText`), /16 proxy · 13 trống/);
  // Layout (1440x900, 2560x1300, 3840x2000): opening a detail never makes the dialog body scroll, the list scrolls in
  // its own frame, the footer stays; at 1440 the dialog is at most 85 % of the window with 12 entries or more in view.
  const LAYOUT = `(() => { const box = (s) => document.querySelector(s).getBoundingClientRect(); const sb = document.querySelector('#q2-sb'); const list = document.querySelector('.q2-plist'); const l = list.getBoundingClientRect();
    const d = DLG().getBoundingClientRect(); const f = box('#q2-sf');
    return { body: sb.scrollHeight - sb.clientHeight, dialog: DLG().scrollHeight - DLG().clientHeight, seen: [...list.querySelectorAll('.q2-prow')].filter((r) => { const b = r.getBoundingClientRect(); return b.top >= l.top - 1 && b.bottom <= Math.min(l.bottom, f.top) + 1; }).length,
      h: +(document.querySelector('dialog').matches(':modal') ? d.height / innerHeight * 100 : 0).toFixed(1), w: +(d.width / innerWidth * 100).toFixed(1), foot: [Math.round(f.top), Math.round(f.bottom)], inside: f.bottom <= innerHeight + 1, listX: list.scrollWidth - list.clientWidth, row: Math.round(list.querySelector('.q2-prow').getBoundingClientRect().height),
      det: document.querySelector('.q2-det') ? [document.querySelector('.q2-det').scrollHeight - document.querySelector('.q2-det').clientHeight, getComputedStyle(document.querySelector('.q2-det')).overflowY, box('.q2-det').bottom <= f.top + 6 * (parseFloat(getComputedStyle(document.documentElement).zoom) || 1)] : null }; })()`;
  for (const [w, h] of [[1440, 900], [2560, 1300], [3840, 2000]]) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    const closed = await ev(LAYOUT);
    await ev(`openProxy('1')`);
    await sleep(150);
    const open = await ev(LAYOUT);
    if (SHOTS) {
      for (const theme of ['light', 'dark']) {
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
        await sleep(150);
        fs.writeFileSync(path.join(SHOTS, `proxy-${w}-${theme}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
      }
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    }
    console.log(`${w}x${h}: dialog ${open.w} % wide, ${open.h} % high; entries in view ${closed.seen} (detail open ${open.seen}), row ${open.row} px; body overflow ${closed.body}/${open.body}; footer ${closed.foot}/${open.foot}; detail overflow ${open.det[0]} (${open.det[1]})`);
    for (const [tag, m] of [['closed', closed], ['detail open', open]]) {
      assert.ok(m.body <= 0 && m.dialog <= 0, `${w} ${tag}: the dialog body does not scroll (${m.body}, ${m.dialog})`);
      assert.ok(m.inside, `${w} ${tag}: footer on screen`);
      assert.ok(m.listX <= 0, `${w} ${tag}: no horizontal scroll`);
    }
    assert.deepEqual(open.foot, closed.foot, `${w}: the footer does not move`);
    assert.equal(open.det[1], 'auto');
    assert.equal(open.det[2], true, `${w}: the detail stays above the footer`);
    if (w === 1440) assert.ok(open.h <= 85 && closed.seen >= 11 && open.seen >= 11, `1440 (v26 B: the head has two rows, 44 px, so 11 entries instead of 12): ${open.h} % high, ${closed.seen} entries`);
    if (w === 2560) assert.ok(open.w >= 48, `2560: ${open.w} % wide`); // round 2: no page zoom, so the 1280 px Settings is half of 2560 (was >= 65 with the zoom)
    // a long list keeps its own scroll through a redraw
    await ev(`document.querySelector('.q2-plist').scrollTop = 40; renderSettings()`);
    assert.equal(await ev(`(() => { const l = document.querySelector('.q2-plist'); return l.scrollHeight - l.clientHeight < 40 || l.scrollTop === 40; })()`), true);
    await ev(`document.querySelector('.q2-plist').scrollTop = 0; closeProxy()`);
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  assert.equal(await ev(`document.querySelector('#q2-paste').placeholder`), 'host:port:user:pass\nsocks5://user:pass@host:port');
  await ev(`(() => { const t = document.querySelector('#q2-paste'); t.value = '203.0.113.7:80\\n'.repeat(201); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  assert.equal(await ev(`document.querySelector('#q2-px-add').disabled + '|' + document.querySelector('#q2-px-add').title`), 'true|Tối đa 200 dòng');

  // 2. Add proxies: the box is emptied at once and the password is nowhere on the page, in state or in history.
  await ev(`(() => { const t = document.querySelector('#q2-paste'); t.value = '203.0.113.90:1080:u9:${FAKE_PASSWORD}\\nnot-a-proxy'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  assert.match(await ev(`document.querySelector('#q2-px-add').className`), /btn-primary/, 'Thêm turns primary with text');
  await ev(`document.querySelector('#q2-px-add').click()`);
  await until(`document.querySelectorAll('.q2-prow').length === 17`, 'new proxy listed');
  assert.equal(await ev(`document.querySelector('#q2-paste').value`), '');
  assert.equal(await ev(`!!document.querySelector('.q2-rl .spin')`), true, 'a spinner while the country is on its way');
  assert.doesNotMatch(await ev(`DLG().innerText`), /(^|[^\p{L}])(dò|(?<!chưa )đo|đang đọc)($|[^\p{L}])/iu);
  await until(`/SOCKS5 · VN/.test(document.querySelector('.q2-res').innerText)`, 'the line ends as SOCKS5 · VN');
  assert.match(await ev(`document.querySelector('.q2-res').innerText`), /Dòng 1:[\s\S]*SOCKS5 · VN[\s\S]*Dòng 2: không thêm được/);
  const leak = await ev(`[document.documentElement.outerHTML, JSON.stringify({ PXB, SET, Q: Q && { ...Q, mb: [...Q.mb] } }), location.href, String(history.state), localStorage.length ? JSON.stringify(localStorage) : ''].join('\\n').includes('${FAKE_PASSWORD}')`);
  assert.equal(leak, false, 'no password in DOM, state, URL, history or storage');
  assert.ok(calls.some((c) => c[0] === 'addProxies' && c[1].includes(FAKE_PASSWORD)), 'the server got it');

  // 3. A row opens its detail in the add box's place (the list does not move); rename, add and remove a tag.
  const at = `JSON.stringify(document.querySelector('.q2-plist').getBoundingClientRect())`;
  const before = await ev(at);
  await realClick('.q2-prow[data-q2-row="5"] .q2-phost');
  await until(`!!document.querySelector('.q2-det')`, 'detail of proxy 5');
  assert.equal(await ev(at), before, 'opening a row moves nothing in the list');
  assert.match(await ev(`document.querySelector('.q2-det').innerText`), /203\.0\.113\.14:8080[\s\S]*User[\s\S]*px-user-5[\s\S]*Profile đang dùng/);
  assert.doesNotMatch(await ev(`document.querySelector('.q2-det').innerText`), /IP ra|Nước/, 'no IP label, no separate country fact');
  assert.equal(await ev(`document.querySelector('.q2-det .q2-exit').textContent + '|' + document.querySelector('.q2-det .q2-exit .cc-flag').title`), '\u{1F1FB}\u{1F1F3}Chưa đo|Việt Nam');
  assert.equal(await ev(`!!document.querySelector('[data-q2-untag="5"][data-q2-t="app-tag"]') + '|' + document.querySelector('.q2-dtags .px-tag.app').title`), 'false|Tag của AdsPower: chỉ đọc');
  await ev(`(() => { const i = document.querySelector('#q2-dname'); i.focus(); i.value = 'Nhà 5'; i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await until(`PXB.proxies.find((x) => x.proxyId === '5').name === 'Nhà 5'`, 'rename');
  await sleep(200);
  await ev(`(() => { const t = document.querySelector('#q2-tagin'); t.focus(); t.value = 'shop'; })()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await until(`PXB.proxies.find((x) => x.proxyId === '5').tags.includes('shop')`, 'tag added');
  assert.deepEqual(calls.findLast((c) => c[0] === 'setProxyTags')[2], ['mobile', 'shop'], "AdsPower's own tag is not written");
  await until(`!!document.querySelector('[data-q2-untag="5"][data-q2-t="mobile"]')`, 'chips drawn');
  await ev(`document.querySelector('[data-q2-untag="5"][data-q2-t="mobile"]').click()`);
  await until(`!PXB.proxies.find((x) => x.proxyId === '5').tags.includes('mobile')`, 'tag removed');
  await realClick('.q2-prow[data-q2-row="1"] .q2-phost');
  assert.match(await ev(`document.querySelector('.q2-users').innerText`), /#7 an@example\.com/);
  assert.equal(await ev(`document.querySelector('.q2-det .q2-exit').textContent + '|' + document.querySelector('.q2-det .q2-duser').textContent`), '\u{1F1FB}\u{1F1F3}198.51.100.1|px-user-1');
  assert.equal(await ev(`document.documentElement.outerHTML.includes('FAKE-saved-Pw')`), false);

  // 4. Esc steps back once: the detail -> the screen as it was; then Esc returns to Tạo profile with the typing intact.
  await ev(`document.querySelector('#q2-tagin').focus()`);
  await key('Escape');
  assert.equal(await ev(`document.querySelector('#dlg').dataset.screen + '|' + !!document.querySelector('.q2-det') + '|' + !!document.querySelector('#q2-paste')`), 'settings|false|true', 'first Esc closes the detail only');
  await key('Escape');
  await until(`document.querySelector('#dlg').dataset.screen === 'create'`, 'back to create');
  assert.equal(await ev(`document.querySelector('#q2-emails').value`), 'b@example.com\nc@example.com', 'typing kept');

  // 4b. Unsaved changes: Esc asks, a second Esc only takes the question back; the dialog never closes by force.
  await ev(`(() => { DLG().close(); settingsDialog('system'); })()`);
  await until(`!!document.querySelector('#q2-plan')`, 'Hệ thống from the top bar');
  await ev(`(() => { SET.sysDirty = true; document.querySelector('#q2-plan').focus(); })()`);
  await key('Escape');
  await until(`!!document.querySelector('#q2-ask-yes')`, 'Esc asks Lưu / Bỏ');
  await key('Escape');
  await key('Escape');
  await key('Escape');
  assert.equal(await ev(`DLG().open + '|' + DLG().dataset.screen`), 'true|settings', 'repeated Esc never forces the dialog closed');
  await ev(`(() => { SET.sysDirty = false; DLG().close(); quickCreateDialog(); })()`);
  await until(`!!document.querySelector('#q2-group')`, 'create again');

  // 4c. Emails: every pasted entry goes to the server as it is (it classifies again).
  await ev(`document.querySelector('#q2-m-list').click(); document.querySelector('#q2-s-paste').click()`);
  await type('b@example.com; an@example.com\nxin chao');
  await ev(`document.querySelector('#q2-go').click()`);
  await until(`document.querySelector('#dlg-title')?.textContent?.includes('profile')`, 'progress dialog (emails)');
  assert.deepEqual([posted[0].mode, posted[0].emails], ['email', ['b@example.com', 'an@example.com', 'xin chao']]);
  await ev(`document.querySelector('#dlg').close(); quickCreateDialog()`);
  await until(`!!document.querySelector('#q2-group')`, 'create once more');

  // 4c. A box scrolled by a few pixels settles on a whole line; a row's create never carries a kept draft.
  await ev(`(() => { const t = document.querySelector('#q2-tabs'); t.value = 'https://a.example\\nhttps://b.example\\nhttps://c.example\\nhttps://d.example'; t.dispatchEvent(new Event('input', { bubbles: true })); t.scrollTop = 7; })()`);
  await until(`document.querySelector('#q2-tabs').scrollTop % 22 === 0`, 'whole lines');
  await ev(`(() => { Q.keep = true; Q.src = 'new'; DLG().close(); quickCreateDialog({ emails: ['an@example.com'] }); })()`);
  assert.equal(await ev(`Q.src + '|' + Q.emails`), 'paste|an@example.com', 'a row create holds only its email');
  await ev(`(() => { DLG().close(); Q.keep = false; quickCreateDialog(); })()`);
  assert.equal(await ev(`Q.src + '|' + Q.tabs.split('\\n').length`), 'new|4', 'the kept draft comes back at the plain create');
  await ev(`(() => { Q = null; KEPT.clear(); DLG().close(); quickCreateDialog(); })()`);
  await until(`!!document.querySelector('#q2-group')`, 'clean create');

  // 4d. Typing in a row's create comes back to that row only.
  await ev(`(() => { DLG().close(); quickCreateDialog({ emails: ['an@example.com'] }); Q.tabs = 'https://row.example'; Q.keep = true; DLG().close(); quickCreateDialog(); })()`);
  assert.equal(await ev(`Q.tabs.includes('row.example')`), false, 'the plain create does not get the row draft');
  await ev(`(() => { DLG().close(); quickCreateDialog({ emails: ['an@example.com'] }); })()`);
  assert.equal(await ev(`Q.tabs`), 'https://row.example', 'the row draft comes back to its row');
  await ev(`(() => { Q = null; KEPT.clear(); DLG().close(); quickCreateDialog(); })()`);
  await until(`!!document.querySelector('#q2-group')`, 'clean create 2');

  // 4e. A typed name survives a visit to Cài đặt; the real Esc key steps back, then closes.
  await ev(`(() => { const t = document.querySelector('#q2-name'); t.value = 'Shop An'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await realClick('#q2-to-set'); // a person's click: Chrome counts it, so the Esc that follows can be answered
  await until(`DLG().dataset.screen === 'settings'`, 'settings from create');
  await key('Escape');
  await until(`DLG().dataset.screen === 'create'`, 'real Esc: back to create').catch(async (e) => { throw new Error(`${e.message} (${await ev(`DLG().open + ' ' + DLG().dataset.screen + ' ' + document.activeElement?.id`)})`); });
  assert.equal(await ev(`document.querySelector('#q2-name').value`), 'Shop An', 'typed name kept after settings');
  await key('Escape');
  await until(`!DLG().open`, 'real Esc closes the create dialog');
  await ev(`(() => { Q = null; KEPT.clear(); quickCreateDialog(); })()`);
  await until(`!!document.querySelector('#q2-group')`, 'clean create 3');

  // 5. Create with a new group typed in place: the group is made first; the body says nothing about proxies.
  assert.equal(await ev(`!!document.querySelector('#q2-ptag') + '|' + /Proxy theo tag|Sắp có|tự gán/.test(DLG().innerText)`), 'false|false', 'no proxy row in the create dialog');
  const put = (sel, value, ev2 = 'input') => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('${ev2}', { bubbles: true })); })()`);
  await put('#q2-group', 'Khách mới');
  assert.equal(await ev(`document.querySelector('#q2-gnew').hidden`), false, 'said to be new');
  await put('#q2-group', 'claude');
  assert.equal(await ev(`document.querySelector('#q2-gnew').hidden + '|' + groupChoice().id`), 'true|11', 'a known name, any case, is that group');
  await put('#q2-group', 'Khách mới');
  const setCount = (n) => put('#q2-n', String(n), 'change');
  await setCount(50);
  assert.match(await ev(`document.querySelector('#q2-foot').innerText`), /1 proxy khác HTTP và SOCKS5/, 'the other kinds are said in the foot');
  assert.match(await ev(`document.querySelector('#q2-px-warn').innerText`), /Thiếu \d+ proxy[\s\S]*Thêm proxy/, 'round 2: the shortage and its button are one card in the Proxy panel, not the foot');
  assert.equal(await ev(`!!document.querySelector('#q2-add-px') + '|' + document.querySelector('#q2-go').disabled`), 'true|true');
  await setCount(3);
  assert.equal(await ev(`document.querySelector('#q2-n').value + '|' + document.querySelector('#q2-go').textContent`), '3|Tạo 3 profile');
  await ev(`document.querySelector('#q2-go').click()`);
  await until(`document.querySelector('#dlg-title')?.textContent?.includes('profile')`, 'progress dialog');
  assert.ok(!calls.some((c) => c[0] === 'createGroup'), 'the page makes no group of its own: the server does, after every refusal');
  assert.equal(posted[1].groupName, 'Khách mới');
  assert.equal(await ev(`DLG().outerHTML.includes('px-user-')`), false, 'the create result dialog names no proxy user');
  assert.equal(posted.length, 2);
  assert.equal(posted[1].groupId, '0');
  assert.equal(posted[1].mode, 'count');
  assert.equal(posted[1].count, 3);
  assert.ok(!('proxies' in posted[1]) && !('proxyIds' in posted[1]) && !('proxyTag' in posted[1]), 'no picks unless made');
  await ev(`document.querySelector('#dlg').close()`);

  // 5b. The proxy block: one choice for all by the heading; a row per profile under it; a proxy is offered once.
  await ev(`(() => { Q = null; KEPT.clear(); quickCreateDialog(); })()`);
  await setCount(2);
  assert.equal(await ev(`document.querySelectorAll('#q2-pxl li').length + '|' + [...document.querySelectorAll('#q2-pxl [data-q2-px]')].map((x) => x.dataset.value).join() + '|' + DLG().querySelectorAll('.q2-blk select').length + '|' + !!document.querySelector('#q2-px-new')`), '2|,|0|false');
  const open = (n) => ev(`(() => { popClose(); document.querySelectorAll('#q2-pxl [data-q2-px]')[${n}].click(); })()`);
  const values = `POP.rows.map((r) => r.value)`;
  await open(0);
  const offered = await ev(values);
  assert.ok(offered[0] === '' && offered.length > 3 && !offered.includes('1') && !offered.includes('4'), 'only unused proxies of a usable kind');
  await open(1);
  await ev(`document.querySelector('#gp-pop [data-opt="1"]').click()`);
  await open(0);
  assert.equal(await ev(`${values}.includes('${offered[1]}')`), false, 'taken by the other row');
  assert.equal(await ev(`(popClose(), DLG().scrollHeight - DLG().clientHeight) + '|' + (document.querySelector('#dlg .q2-body').scrollHeight - document.querySelector('#dlg .q2-body').clientHeight)`), '0|0');
  await ev(`document.querySelector('#q2-go').click()`);
  await until(`document.querySelector('#dlg-title')?.textContent?.includes('profile')`, 'progress dialog (picks)');
  assert.deepEqual(posted[2].proxyIds, ['', offered[1]]);
  await ev(`document.querySelector('#dlg').close()`);

  // 5c. New email: domain, subdomain, a typed name and the tag go as chosen.
  await ev(`(() => { Q = null; KEPT.clear(); quickCreateDialog(); })()`);
  await ev(`document.querySelector('#q2-m-list').click()`);
  await until(`!!MAILD.roots`, 'domains');
  const choose = (box, label) => ev(`(() => { document.querySelector('${box}').click(); [...document.querySelectorAll('#gp-pop [role=option]')].find((o) => o.textContent.startsWith('${label}')).click(); })()`);
  await choose('#q2-domain', 'alno.org');
  await choose('#q2-sub', 'Ngẫu nhiên');
  await setCount(2);
  await put('#q2-names', 'shop.an\nshop an');
  assert.equal(await ev(`document.querySelector('#q2-go').title`), 'Tên email không hợp lệ');
  await put('#q2-names', 'Shop.An\nshop.binh');
  await put('#q2-mk-tag', 'VN');
  await ev(`document.querySelector('#q2-go').click()`);
  await until(`document.querySelector('#dlg-title')?.textContent?.includes('profile')`, 'progress dialog (new email)');
  assert.deepEqual(posted[3].newEmail, { tag: 'VN', domain: 'alno.org', sub: '*', names: ['shop.an', 'shop.binh'] });
  assert.deepEqual([posted[3].mode, posted[3].count], ['count', 2]);
  await ev(`document.querySelector('#dlg').close()`);

  // 6. Đổi proxy from the row menu: free proxies only, one-line confirm, a job (Lịch sử).
  await until(`!!document.querySelector('[data-menu="acc:an@example.com"], [data-menu]')`, 'row menu button');
  await ev(`rowAction('change-proxy', allRows().find((r) => r.p?.id === 'p1').key)`);
  await until(`!!document.querySelector('input[name="px-new"]')`, 'change dialog');
  const opts = await ev(`[...document.querySelectorAll('input[name="px-new"]')].map((i) => i.value)`);
  assert.ok(!opts.includes('1') && !opts.includes('2'), 'used proxies are not offered');
  assert.ok(!opts.includes('4'), 'a proxy of another kind is not offered');
  await ev(`(() => { const i = document.querySelector('input[name="px-new"][value="14"]'); i.checked = true; i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  assert.match(await ev(`document.querySelector('#px-sum').innerText`), /→ .*Nước đổi VN → US/);
  await ev(`document.querySelector('#dlg [data-ok]').click()`);
  await until(`[...S.jobs.values()].some((j) => j.kind === 'change-proxy' && j.status === 'done')`, 'change job done');
  assert.deepEqual(calls.find((c) => c[0] === 'changeProfileProxy'), ['changeProfileProxy', 'p1', '14', true]);
  await ev(`S.tab = 'history'; renderTabs();`);
  await until(`document.querySelector('#history')?.innerText.includes('Đổi proxy')`, 'in Lịch sử');

  {
  // 7. Ghi chú: edited in the cell, Enter saves, Esc drops; nothing moves; the hidden password stays.
  await ev(`(() => { S.tab = 'accounts'; renderTabs(); S.filter = 'all'; renderRows(); })()`);
  const PLACE = `(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return [r('#rows tr[data-row]').height, r('.grid.accounts thead th.col-nt').left, r('.grid.accounts thead th.col-nt').width, r('#rows td.col-actions').left].map(Math.round).join(); })()`;
  const field = `document.querySelector('#rows .rmk-in')`;
  const retype = (t) => ev(`(() => { const i = ${field}; i.value = ${JSON.stringify(t)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const enter = () => key('Enter', 'Enter', 13);
  const before = await ev(PLACE);
  await realClick('#rows [data-rmk="p1"]');
  await until(`document.activeElement === ${field}`, 'editor focused');
  assert.equal(await ev(PLACE), before, 'opening the editor moves nothing');
  await retype('bỏ đi');
  await ev(`(() => { S.lastTableKey = ''; renderRows(); })()`);
  assert.equal(await ev(`${field}.value + '|' + (document.activeElement === ${field})`), 'bỏ đi|true', 'typing survives a rebuild of the rows');
  await key('Escape');
  await until(`!${field}`, 'Esc closes');
  assert.equal(remarkWrites.length, 0, 'Esc writes nothing');
  await realClick('#rows [data-rmk="p1"]');
  await retype(await ev(`${field}.value.replace('Khách A', 'Khách B')`));
  await enter();
  await until(`!${field} && document.querySelector('#rows [data-rmk="p1"]').textContent.includes('Khách B')`, 'saved and shown');
  assert.deepEqual(remarkWrites, [['p1', { remark: `Khách B\n203.0.113.5:8080:userx:${FAKE_PASSWORD}` }]]);
  assert.equal(await ev(`document.documentElement.outerHTML.includes(${JSON.stringify(FAKE_PASSWORD)})`), false, 'the password never reaches the page');
  await realClick('#rows [data-rmk="p1"]');
  await retype('Khách B\n203.0.113.5:9999:***');
  await enter();
  // Enter saves at once (owner 2026-12-05): the server's refusal puts the old note back and says so in one toast.
  await until(`document.querySelector('#toasts .toast.bad')?.textContent.includes('Chưa lưu ghi chú') && document.querySelector('#rows [data-rmk="p1"]').textContent.includes('Khách B') && !document.querySelector('#rows [data-rmk="p1"]').textContent.includes('9999')`, 'altered hidden line refused');
  assert.equal(remarkWrites.length, 1);
  await key('Escape');
  // In the details dialog: Esc closes the editor only.
  await ev(`rowAction('details', allRows().find((r) => r.p?.id === 'p1').key)`);
  await realClick('#dlg [data-rmk="p1"]');
  await until(`!!document.querySelector('#dlg .rmk-in')`, 'editor in details');
  await key('Escape');
  assert.equal(await ev(`DLG().open + '|' + !!document.querySelector('#dlg .rmk-in')`), 'true|false', 'Esc steps back once');
  await ev(`DLG().close()`);
  // A locked remark has no editor; an untouched new profile reads "Chưa mở".
  await ev(`(() => { const p = S.snap.profiles[0]; p.remarkLocked = true; p.unopened = true; S.lastTableKey = ''; renderRows(); })()`);
  assert.equal(await ev(`!!document.querySelector('#rows [data-rmk]') + '|' + document.querySelector('#rows td.col-lo').textContent.trim()`), 'false|Chưa mở');

  }

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS: proxy screen shows the user, never the password, IP + flag, layout at 1440/2560/3840; email sources, entry kinds, disabled titles, raw entries sent; create ↔ settings keeps typing; add (box emptied, no password kept), rename, tag, untag; Esc one step; new group + count create without per-email picks; real Esc back to create with the typed name; other proxy kind marked, not offered; change proxy job in Lịch sử; Ghi chú in place (Enter saves, Esc drops, nothing moves, hidden password kept, locked has no editor), Chưa mở');
} catch (err) {
  console.error(`FAIL: ${err.message}\n${String(err.stack).split("\n").filter((l) => l.includes("ui-proxy-flow")).slice(0, 3).join("\n")}`);
  code = 1;
} finally {
  clearTimeout(limit);
  cleanup();
}
process.exit(code);
