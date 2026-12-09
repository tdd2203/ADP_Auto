// The proxy-book adapter of the dashboard (proxy-book-ui.js): off = nothing calls AdsPower and nothing fake is shown;
// on, against a stand-in with the method signatures of src/browser/adspower (listProxies, addProxies, renameProxy,
// setProxyTags, proxyTags, changeProfileProxy, createGroup): the page gets host, port and login user, never a
// password; pasted text is not kept, errors come back as short text, and a proxy change is a quick job (Lịch sử) with the country latch.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createProxyBookUi, bookError, freeShortText, protocolName, PROXY_BOOK_ON, OFF_TEXT, publicProxy } from './proxy-book-ui.js';
import { errorReply, safeText, SERVER_ERROR_TEXT } from './error-reply.js';
import { LIST_MAX, ProbeError, ProxyBookError, ProxyCountryError, parseProxyLines } from '../browser/adspower/index.js';
import { HttpError, JobManager } from './jobs.js';

const SECRET = 'FAKE-pw-9921';

class FakeBookError extends Error {
  constructor(code, message) { super(message); this.name = 'ProxyBookError'; this.code = code; }
}

function fakeAds() {
  const calls = [];
  const book = [
    { proxyId: '1', name: 'VN-01', type: 'http', host: '203.0.113.10', port: '8080', user: 'khach-user-01', password: SECRET, country: 'VN', tags: ['VN'], usedBy: 1, test: false },
    { proxyId: '2', name: '', type: 'socks5', host: '203.0.113.11', port: '1080', country: 'US', tags: [], usedBy: 0, test: false },
  ];
  return {
    calls, book,
    async listProxies(options) { calls.push(['listProxies', options]); return book.map((p) => ({ ...p })); },
    async proxyTags(options) { calls.push(['proxyTags', options]); return [...new Set(book.flatMap((p) => p.tags))].sort(); },
    async addProxies(list, options) {
      calls.push(['addProxies', list.length, options]);
      return list.map((item) => (item.error ? { line: item.line, error: item.error }
        : { line: item.line, proxyId: String(10 + item.line), type: item.proxy.type ?? 'http', host: item.proxy.host, port: item.proxy.port, existed: false }));
    },
    async renameProxy(proxyId, name, options) {
      calls.push(['renameProxy', proxyId, name, options]);
      if (name.includes(SECRET)) throw new FakeBookError('PROXY_SECRET_IN_TEXT', 'Tên chứa user hoặc mật khẩu của một proxy: đặt chữ khác.');
      return { proxyId: String(proxyId), name: name.trim() };
    },
    async setProxyTags(proxyId, tags, options) { calls.push(['setProxyTags', proxyId, tags, options]); return { proxyId: String(proxyId), tags }; },
    async pickFreeProxies(n, options) { calls.push(['pickFreeProxies', n, options]); return []; },
    releaseProxies(ids) { calls.push(['releaseProxies', ids]); },
    async changeProfileProxy(profileId, proxyId, { acceptCountryChange = false } = {}) {
      calls.push(['changeProfileProxy', profileId, proxyId, acceptCountryChange]);
      if (proxyId === '2' && !acceptCountryChange) return { changed: false, warning: { from: 'VN', to: 'US' } };
      return { changed: true, ...(proxyId === '2' ? { warning: { from: 'VN', to: 'US' } } : {}) };
    },
    async createGroup(name) {
      calls.push(['createGroup', name]);
      if (!name) throw new FakeBookError('GROUP_NAME_INVALID', 'Tên nhóm đang trống.');
      return { group_id: '777', created: true };
    },
  };
}

const parse = (text) => text.split('\n').filter(Boolean).map((l, i) => {
  const [host, port, user, pass] = l.split(':');
  return port ? { line: i + 1, proxy: { type: null, host, port, user, pass } } : { line: i + 1, error: { code: 'PROXY_LINE_INVALID', message: `Dòng ${i + 1}: sai định dạng.` } };
});

function setup(on = true) {
  const ads = fakeAds();
  const jobs = new JobManager({ hub: { send() {} }, state: { jobs: [] }, persist() {} });
  let ticks = 0;
  const monitor = { profile: (id) => (id === 'p1' ? { id: 'p1', no: 5, name: 'an@example.com' } : null), tick: async () => { ticks++; } };
  const ui = createProxyBookUi({ ads, jobs, monitor, on, parse });
  return { ads, jobs, ui, ticks: () => ticks };
}

const waitJob = async (jobs, id) => {
  for (let i = 0; i < 100; i++) {
    const j = jobs.get(id);
    if (!['queued', 'running'].includes(j.status)) return j;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('job did not end');
};

test('the switch is one boolean, and the adapter follows it by default', () => {
  assert.equal(typeof PROXY_BOOK_ON, 'boolean');
  assert.equal(createProxyBookUi({ ads: {}, jobs: {}, monitor: {} }).on, PROXY_BOOK_ON);
});

test('off: the list says off, every write is 503 "Chưa dùng được", AdsPower is never called', async () => {
  const { ads, ui } = setup(false);
  assert.deepEqual(await ui.list(), { on: false });
  for (const [fn, body] of [['add', { text: '203.0.113.1:80' }], ['rename', { proxyId: '1', name: 'x' }], ['tags', { proxyId: '1', tags: [] }], ['group', { name: 'G' }]]) {
    await assert.rejects(ui[fn](body), (e) => e.status === 503 && e.message === OFF_TEXT, fn);
  }
  assert.throws(() => ui.change({ profileId: 'p1', proxyId: '2' }), (e) => e.status === 503);
  assert.deepEqual(ads.calls, []);
});

test('on: the list shows host, port and login user on purpose, and never a password', async () => {
  const { ui } = setup();
  const r = await ui.list();
  assert.equal(r.on, true);
  assert.deepEqual(r.tags, ['VN']);
  for (const p of r.proxies) assert.deepEqual(Object.keys(p).sort(), ['appTags', 'country', 'exitIp', 'host', 'name', 'note', 'otherType', 'port', 'profiles', 'proxyId', 'tags', 'test', 'type', 'unsupported', 'usedBy', 'user']);
  assert.deepEqual([r.proxies[0].host, r.proxies[0].port, r.proxies[0].user, r.proxies[1].user], ['203.0.113.10', '8080', 'khach-user-01', ''], 'no user given: empty');
  assert.ok(!JSON.stringify(r).includes(SECRET));
  const raw = { proxyId: 3, host: `u7:${SECRET}@203.0.113.9`, port: 1, user: 'u7', password: SECRET, proxy_password: SECRET, proxy_user: 'u7', profiles: [{ profileId: 'a', no: 5, name: 'n', password: SECRET }] };
  const out = publicProxy(raw);
  assert.equal(out.host, '203.0.113.9');
  assert.equal(out.user, 'u7');
  assert.doesNotMatch(JSON.stringify(out), new RegExp(`${SECRET}|password`));
  assert.equal(publicProxy({ proxyId: 4, user: { name: 'x' } }).user, '', 'only a string is a user');
  assert.deepEqual(out.profiles, [{ id: 'a', no: '5', name: 'n' }]);
});

test('on: add parses the text, answers per line without host or login, then the fresh list', async () => {
  const { ads, ui } = setup();
  const r = await ui.add({ text: `203.0.113.31:1080:u1:${SECRET}\nnot a proxy\n203.0.113.32:8080` });
  assert.deepEqual(r.results, [
    { line: 1, proxyId: '11', type: 'HTTP', existed: false },
    { line: 2, error: 'Dòng 2: không thêm được' },
    { line: 3, proxyId: '13', type: 'HTTP', existed: false },
  ]);
  assert.doesNotMatch(JSON.stringify(r), new RegExp(`${SECRET}|u1"`));
  assert.equal(ads.calls.find((c) => c[0] === 'addProxies')[1], 3);
  await assert.rejects(ui.add({ text: '  ' }), (e) => e.status === 400);
  await assert.rejects(ui.add({ text: 'x'.repeat(200_001) }), (e) => e.status === 413);
});

test('on: rename and tags pass through; a ProxyBookError comes back as its own short text with a status', async () => {
  const { ads, ui } = setup();
  assert.deepEqual(await ui.rename({ proxyId: '1', name: ' Nhà ' }), { proxyId: '1', name: 'Nhà' });
  assert.deepEqual(await ui.tags({ proxyId: '2', tags: ['US', 'mobile'] }), { proxyId: '2', tags: ['US', 'mobile'] });
  await assert.rejects(ui.rename({ proxyId: '1', name: `x ${SECRET}` }), (e) => e.status === 400 && /đặt chữ khác/.test(e.message) && !e.message.includes(SECRET));
  await assert.rejects(ui.rename({ proxyId: '../1', name: 'x' }), (e) => e.status === 400);
  assert.ok(ads.calls.some((c) => c[0] === 'setProxyTags' && c[1] === '2'));
});

test('on: a new group is created by name and the page list is read again', async () => {
  const { ui, ticks } = setup();
  assert.deepEqual(await ui.group({ name: ' Khách miền Nam ' }), { groupId: '777', created: true });
  assert.equal(ticks(), 1);
  await assert.rejects(ui.group({ name: '' }), (e) => e.status === 400 && e.message === 'Đặt lại tên nhóm');
});

test('on: change proxy is a quick job on the profile; another country stops at the latch, accepted it goes through', async () => {
  const { ads, jobs, ui } = setup();
  const same = await waitJob(jobs, ui.change({ profileId: 'p1', proxyId: '3' }).id);
  assert.equal(same.status, 'done');
  assert.equal(same.kind, 'change-proxy');
  assert.equal(same.title, 'Đổi proxy · an@example.com'); // no "#N" for a proxy
  const held = await waitJob(jobs, ui.change({ profileId: 'p1', proxyId: '2' }).id);
  assert.equal(held.status, 'failed');
  assert.match(held.items[0].detail, /nước US.*chưa đổi/);
  const ok = await waitJob(jobs, ui.change({ profileId: 'p1', proxyId: '2', acceptCountryChange: true }).id);
  assert.equal(ok.status, 'done');
  assert.deepEqual(ads.calls.filter((c) => c[0] === 'changeProfileProxy').map((c) => c[3]), [false, false, true]);
  assert.throws(() => ui.change({ profileId: 'nope', proxyId: '2' }), (e) => e.status === 404);
});

test('routes: GET and POSTs under /api/proxy-book only; others are not handled', async () => {
  const { ui } = setup();
  const sent = [];
  const deps = { readJson: async (req) => req.body, sendJson: (res, status, data) => sent.push([status, data]) };
  assert.equal(await ui.handle({ method: 'GET' }, {}, new URL('http://x/api/vault'), deps), false);
  assert.equal(await ui.handle({ method: 'GET' }, {}, new URL('http://x/api/proxy-book'), deps), true);
  assert.equal(await ui.handle({ method: 'POST', body: { profileId: 'p1', proxyId: '3' } }, {}, new URL('http://x/api/proxy-book/change'), deps), true);
  assert.equal(sent[0][0], 200);
  assert.equal(sent[1][0], 202);
  assert.equal(sent[1][1].job.kind, 'change-proxy');
  await assert.rejects(ui.handle({ method: 'POST', body: {} }, {}, new URL('http://x/api/proxy-book/nothing'), deps), (e) => e.status === 404);
});

test('on: moving a linked profile also moves the proxy its email holds', async () => {
  const set = [];
  let run;
  const ui = createProxyBookUi({
    on: true,
    ads: { changeProfileProxy: async () => ({ changed: true }) },
    jobs: { create: (job) => { run = job.run; return { id: 1 }; } },
    monitor: { profile: () => ({ id: 'p1', no: 7, name: 'an@example.com' }), tick: async () => {} },
    store: { byProfile: (id) => (id === 'p1' ? { email: 'an@example.com' } : null), setProxy: (...a) => set.push(a) },
  });
  ui.change({ profileId: 'p1', proxyId: '5' });
  await run({ update: () => {} });
  assert.deepEqual(set, [['an@example.com', '5']]);
});

// Owner 2026-12-10: a proxy another account keeps is taken all the same («không cấm sử dụng»).
test('on: a proxy another account keeps is taken; a test proxy for a real profile, or one waiting to be changed, is refused', async () => {
  const moved = [];
  let run;
  const accounts = [{ email: 'cu@x.com', profileId: 'in-the-bin', proxyId: '1' }];
  const ui = createProxyBookUi({
    on: true,
    ads: {
      listProxies: async () => [{ proxyId: '2', type: 'http', host: 'b', port: '1', test: true }, { proxyId: '3', type: 'http', host: 'c', port: '1', test: false }],
      changeProfileProxy: async (...a) => { moved.push(a); return { changed: true }; },
    },
    jobs: { create: (job) => { run = job.run; return { id: 1 }; } },
    monitor: { profile: () => ({ id: 'p1', no: 7, name: 'an', isTest: false }), tick: async () => {} },
    store: { byProfile: () => null, setProxy: () => {}, all: () => accounts, removed: () => [{ email: 'bo@x.com', removedAt: 1, proxy: { id: '3', host: 'c', port: '1' }, proxyId: '3', proxyKey: 'c:1' }] },
  });
  assert.doesNotThrow(() => ui.change({ profileId: 'p1', proxyId: '1' }));
  ui.change({ profileId: 'p1', proxyId: '2' });
  await assert.rejects(run({ update: () => {} }), /Proxy thử: chỉ cho TEST/);
  assert.equal(moved.length, 0);
});

test('every code of the back end table: its status, an own sentence of at most 6 words, none about measuring', () => {
  const readme = fs.readFileSync(new URL('../browser/adspower/README.md', import.meta.url), 'utf8');
  const classes = { ProxyBookError, ProxyCountryError, ProbeError };
  const seen = new Set();
  for (const row of readme.split('\n').filter((l) => /^\| `PRO(XY|BE|FILE)_|^\| `GROUP_/.test(l))) {
    const cells = row.split('|').map((c) => c.trim());
    const codes = [...cells[1].matchAll(/`([A-Z_0-9]+)`/g)].map((m) => m[1]);
    const statuses = cells.at(-2).match(/\b\d{3}\b/g)?.map(Number);
    if (!codes.length || !statuses) continue;
    const kind = cells[2];
    const name = /ProbeError/.test(kind) ? 'ProbeError' : /ProxyCountryError/.test(kind) ? 'ProxyCountryError' : 'ProxyBookError';
    for (const [i, code] of codes.entries()) {
      if (code === 'PROBE_KEPT') continue; // not thrown: why a probe run stopped
      const e = bookError(new classes[name](code, 'dò đo probe /Users/x một câu rất dài của nền không được tới trang'));
      const status = statuses.length === 1 ? statuses[0] : statuses[i] ?? statuses.at(-1);
      if (!(code === 'PROXY_META_UNWRITABLE' || code === 'PROXY_META_BROKEN')) assert.equal(e.status, status, `${name} ${code}`);
      for (const part of e.message.split(/\.\s+/)) assert.ok(part.split(/\s+/).length <= 6, `${code}: ${e.message}`);
      assert.doesNotMatch(e.message.toLowerCase(), /(^|[^\p{L}])(dò|đo|probe)($|[^\p{L}])|users/u, `${code}: ${e.message}`);
      seen.add(code);
    }
  }
  assert.ok(seen.size >= 35, `codes read from the table: ${seen.size}`);
  assert.deepEqual(['PROXY_META_BROKEN', 'PROXY_META_UNWRITABLE'].map((c) => bookError(new ProxyBookError(c, 'x')).status), [500, 502]);
});

test('a failed read keeps which kind it was; the local address has one sentence', () => {
  const said = (code, text) => bookError(new ProxyBookError(code, text)).message;
  assert.equal(said('PROXY_READ_FAILED', 'Không đọc được danh sách từ AdsPower: quá thời gian chờ.'), 'AdsPower trả lời chậm: thử lại');
  assert.equal(said('PROXY_READ_FAILED', 'Không đọc được danh sách từ AdsPower: API key không khớp tài khoản.'), 'Kiểm lại API key AdsPower');
  assert.equal(said('PROXY_ADDRESS_LOCAL', 'x'), 'Dùng proxy ngoài máy này');
  assert.equal(bookError(new ProbeError('PROXY_ADDRESS_LOCAL', 'x')).message, 'Dùng proxy ngoài máy này');
});

test('on: "Đổi proxy" refuses a saved proxy of another kind', async () => {
  let run;
  const moved = [];
  const ui = createProxyBookUi({
    on: true,
    ads: { listProxies: async () => [{ proxyId: '4', type: 'ssh', host: 'd', port: '1', test: false }], changeProfileProxy: async (...a) => { moved.push(a); return { changed: true }; } },
    jobs: { create: (job) => { run = job.run; return { id: 1 }; } },
    monitor: { profile: () => ({ id: 'p1', no: 7, name: 'an', isTest: false }), tick: async () => {} },
    store: { byProfile: () => null, all: () => [], removed: () => [] },
  });
  ui.change({ profileId: 'p1', proxyId: '4' });
  await assert.rejects(run({ update: () => {} }), /Chọn proxy HTTP hoặc SOCKS5/);
  assert.equal(moved.length, 0);
});

test('short of proxies: the shortage and the unsupported countries are said apart', () => {
  const e = bookError(new ProxyBookError('PROXY_FREE_SHORT', 'còn 1 proxy chưa đo nước', { short: 3, noLanguage: 2, unmeasured: 1, otherType: 4 }));
  assert.deepEqual([e.status, e.message], [409, 'Thiếu 3 proxy trống. 2 proxy nước chưa hỗ trợ. 4 proxy khác HTTP và SOCKS5']);
  assert.equal(freeShortText(3, 0), 'Thiếu 3 proxy trống');
  assert.equal(freeShortText(1, 0, 1), 'Thiếu 1 proxy trống. 1 proxy khác HTTP và SOCKS5');
});

test('country and probe errors: a status and a sentence of at most 6 words, none about measuring', () => {
  const country = { PROXY_COUNTRY_UNMEASURED: 409, PROXY_COUNTRY_CONFLICT: 409, PROFILE_NO_PROXY: 409, PROFILE_HAS_COUNTRY: 409, PROFILE_OPEN: 409, PROXY_NOT_FOUND: 404, PROFILE_NOT_FOUND: 404 };
  const probe = {
    PROBE_NOT_OURS: 409, PROBE_NAME: 409, PROBE_NOT_EMPTY: 409, PROBE_WRITTEN: 409, PROBE_OPEN_COUNT: 409, PROBE_OPEN_OPTIONS: 409,
    PROBE_OPEN_FAILED: 409, PROBE_OPENED_ELSEWHERE: 409, PROBE_STILL_OPEN: 502, PROBE_NOT_FOUND: 409, PROBE_DELETE_FAILED: 502,
    PROBE_NO_SLOT: 409, PROBE_CREATE_FAILED: 502, PROBE_KEPT: 409, PROXY_IN_USE: 409, PROXY_ADDRESS_LOCAL: 400,
  };
  const all = [
    ...Object.entries(country).map(([c, s]) => [new ProxyCountryError(c, 'đo dò /Users/x'), s]),
    ...Object.entries(probe).map(([c, s]) => [new ProbeError(c, 'đo dò probe /Users/x'), s]),
    [new ProxyBookError('PROXY_COUNTRY_UNMEASURED', 'đo trước rồi đổi'), 409],
  ];
  for (const [err, status] of all) {
    const e = bookError(err);
    assert.equal(e.status, status, err.code);
    assert.ok(e.message.split(/\s+/).length <= 6, e.message);
    assert.doesNotMatch(e.message.toLowerCase(), /(^|[^\p{L}])(dò|đo|probe)($|[^\p{L}])|users/u, e.message);
  }
});

test('a 500 says one fixed sentence; the detail goes to the log only, without logins', () => {
  const logged = [];
  const log = (t) => logged.push(t);
  const err = new Error(`ENOENT /Users/x/data/a.json socks5://u1:${SECRET}@203.0.113.1:80 {"password":"${SECRET}"}`);
  assert.deepEqual(errorReply(err, { translate: bookError, log, where: 'GET /api/vault' }), { status: 500, body: { error: SERVER_ERROR_TEXT } });
  assert.match(logged[0], /GET \/api\/vault.*\/Users\/x\/data\/a\.json/);
  assert.doesNotMatch(logged[0], new RegExp(SECRET));
  assert.equal(errorReply(Object.assign(new Error('mail 401 detail'), { status: 401 }), { log }).body.error, SERVER_ERROR_TEXT);
  assert.deepEqual(errorReply(new ProxyBookError('PROXY_READ_FAILED', 'Không đọc được danh sách từ AdsPower.'), { translate: bookError, log }),
    { status: 502, body: { error: 'Chưa đọc được AdsPower: thử lại' } });
  for (const line of [`203.0.113.1:80:u1:${SECRET}`, `u1:${SECRET}@203.0.113.1:80`, `proxy_password=${SECRET}`]) assert.ok(!safeText(line).includes(SECRET), line);
  assert.equal(safeText('key abcd-1234 refused', { secrets: ['abcd-1234'] }), 'key *** refused');
});

test('on: an https line is refused, a local address gets a short line, more than the limit is refused', async () => {
  const given = [];
  const ads = {
    listProxies: async () => [{ proxyId: '4', type: 'https', country: 'ZZ' }],
    proxyTags: async () => [],
    addProxies: async (list) => {
      given.push(list);
      return list.map((i) => (i.error ? { line: i.line, error: i.error } : { line: i.line, error: { code: 'PROXY_ADDRESS_LOCAL', message: 'x' } }));
    },
  };
  const ui = createProxyBookUi({ ads, jobs: {}, monitor: {}, on: true, parse: parseProxyLines });
  const r = await ui.add({ text: `https://u1:${SECRET}@203.0.113.5:443\n127.0.0.1:80\nssh://203.0.113.6:22` });
  assert.deepEqual(r.results.map((x) => x.error), ['Dòng 1: chỉ HTTP, SOCKS5', 'Dòng 2: địa chỉ máy này', 'Dòng 3: chỉ HTTP, SOCKS5']);
  assert.equal(given[0][0].proxy, undefined, 'the parser refuses an https line: no proxy in it');
  assert.ok(!JSON.stringify(r).includes(SECRET));
  assert.deepEqual([r.proxies[0].type, r.proxies[0].otherType, r.proxies[0].unsupported, r.maxLines], ['HTTPS', true, true, LIST_MAX], 'a saved proxy of another kind keeps its own name');
  await assert.rejects(ui.add({ text: '203.0.113.7:80\n'.repeat(LIST_MAX + 1) }), (e) => e.status === 413 && e.message === `Tối đa ${LIST_MAX} dòng mỗi lần`);
  assert.deepEqual(['http', 'HTTPS', 'socks5', 'ssh', ''].map(protocolName), ['HTTP', 'HTTPS', 'SOCKS5', 'SSH', '']);
});

test('on: an unexpected error inside a change job shows the fixed sentence', async () => {
  let run;
  const ui = createProxyBookUi({
    on: true,
    ads: { changeProfileProxy: async () => { throw new Error('/Users/x/secret-path'); } },
    jobs: { create: (job) => { run = job.run; return { id: 1 }; } },
    monitor: { profile: () => ({ id: 'p1', name: 'an' }), tick: async () => {} },
  });
  ui.change({ profileId: 'p1', proxyId: '5' });
  const { error } = console;
  console.error = () => {};
  try {
    await assert.rejects(run({ update: () => {} }), (e) => e.message === SERVER_ERROR_TEXT);
  } finally {
    console.error = error;
  }
});

test('the server answers thrown errors through errorReply, with the proxy translator', () => {
  const server = fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8');
  assert.match(server, /errorReply\(err, \{ translate: bookError, where \}\)/);
  assert.doesNotMatch(server, /error: err\.message/);
});

test('on: every line error is 2-4 words after the line number', () => {
  const src = fs.readFileSync(new URL('./proxy-batch.js', import.meta.url), 'utf8');
  const table = src.slice(src.indexOf('const LINE_TEXT'), src.indexOf('const lineText'));
  const texts = [...table.matchAll(/: '([^']+)'/g)].map((m) => m[1]);
  assert.ok(texts.length >= 13);
  for (const t of texts) assert.ok(t.split(/\s+/).length >= 2 && t.split(/\s+/).length <= 4, t);
});

test('on: added proxies with no country start one job for exactly those; a refusal is 2-4 words and keeps them', async () => {
  const asked = [];
  const ads = fakeAds();
  const jobs = { create: () => ({}) };
  const ok = createProxyBookUi({ ads, jobs, monitor: {}, on: true, parse, check: async (ids) => { asked.push(ids); return { id: 'job1' }; } });
  const r = await ok.add({ text: '203.0.113.31:1080\n203.0.113.32:8080' });
  assert.deepEqual([r.job, asked], ['job1', [['11', '12']]]);
  const known = createProxyBookUi({ ads: { ...ads, addProxies: async () => [{ line: 1, proxyId: '1', type: 'http', existed: true }] }, jobs, monitor: {}, on: true, parse, check: async () => assert.fail('known country: no job') });
  assert.equal((await known.add({ text: '203.0.113.31:1080' })).job, undefined);
  const full = createProxyBookUi({ ads: fakeAds(), jobs, monitor: {}, on: true, parse, check: async () => { throw new HttpError(409, 'Không đủ chỗ: còn 0/3'); } });
  const out = await full.add({ text: '203.0.113.31:1080' });
  assert.deepEqual([out.countryError, out.results.length], ['Gói đã đầy', 1]);
});

test('on: add answers right after the save, from the copy with the new lines in; the full re-read runs behind', async () => {
  const ads = fakeAds();
  let slow = null;
  const list = ads.listProxies;
  ads.listProxies = async (o) => { if (slow) await slow; return list(o); };
  const ui = createProxyBookUi({ ads, jobs: { create: () => ({}) }, monitor: {}, on: true, parse, check: async () => ({ id: 'job9' }) });
  assert.equal(await ui.warm(), true);
  let open;
  slow = new Promise((r) => { open = r; }); // AdsPower's list now takes as long as it likes
  const builds = ui.builds;
  const r = await Promise.race([ui.add({ text: `203.0.113.31:1080:u1:${SECRET}` }), new Promise((r) => setTimeout(r, 500, 'waited'))]);
  assert.notEqual(r, 'waited', 'the answer does not wait for the list');
  const added = r.proxies.find((p) => p.proxyId === '11');
  assert.deepEqual([added.host, added.port, added.user, added.country, r.job], ['203.0.113.31', '1080', 'u1', null, 'job9']);
  assert.ok(r.proxies.some((p) => p.proxyId === '1'), 'the proxies already known stay');
  assert.doesNotMatch(JSON.stringify(r), new RegExp(SECRET));
  assert.equal(ui.builds, builds + 1, 'one re-read started behind');
  open();
});

test('on: a saved proxy pasted again with a new login shows the new user at once', async () => {
  const ads = fakeAds();
  ads.addProxies = async (list) => list.map((i) => ({ line: i.line, proxyId: '1', type: 'http', host: i.proxy.host, port: i.proxy.port, existed: true, updated: true }));
  const ui = createProxyBookUi({ ads, jobs: { create: () => ({}) }, monitor: {}, on: true, parse });
  await ui.warm();
  const r = await ui.add({ text: `203.0.113.10:8080:moi-user:${SECRET}` });
  assert.equal(r.proxies.find((p) => p.proxyId === '1').user, 'moi-user');
  assert.doesNotMatch(JSON.stringify(r), new RegExp(SECRET));
});
