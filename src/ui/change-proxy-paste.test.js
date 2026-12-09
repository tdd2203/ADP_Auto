// "Đổi proxy…" of a row (public/views.js in a Node vm): besides the list of unused saved proxies, one pasted line goes to
// the book by the road of "Tự gán" (POST /api/proxy-book/add), then the profile moves to it (POST /api/proxy-book/change).
// A pasted proxy that another profile uses is refused, never swapped for another. No password is ever sent anywhere else.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const PASSWORD = 'pw-secret-42';

function page(answer) {
  const noop = () => {};
  const S = { config: { maxCreate: 50, planLimit: 200 }, snap: { profiles: [], groups: [] }, vault: null, vaultError: null, jobs: new Map() };
  const calls = [];
  const api = async (path, body) => {
    calls.push([path, JSON.parse(JSON.stringify(body ?? null))]);
    return answer(path, body);
  };
  const ctx = { S, api, EDITS: { read: noop, reapply: noop }, document: { addEventListener: noop }, window: { addEventListener: noop }, console, knownLimit: () => 200, EmailFile: { tabSecret: () => false } };
  vm.createContext(ctx);
  vm.runInContext(`${fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8')}\n;globalThis.__t = { changeLineWhy, pastedChangeWhy, addChangeLine, changeBody, bookRows, PXB };`, ctx);
  ctx.__t.PXB.on = true;
  return { t: ctx.__t, calls };
}

const row = (o) => ({ proxyId: '1', name: '', type: 'HTTP', country: 'VN', host: 'pw191.example.org', port: '8000', user: 'kh', tags: [], appTags: [], profiles: [], usedBy: 0, test: true, otherType: false, unsupported: false, ...o });
const BOOK = [
  row({ proxyId: '1', host: 'pw191.example.org', usedBy: 1 }), // the profile's own
  row({ proxyId: '2', host: 'pw192.example.org' }), // free
  row({ proxyId: '3', host: 'pw193.example.org', usedBy: 1 }), // another profile's
  row({ proxyId: '4', host: 'pw194.example.org', country: null }), // just saved, country not known yet
];
const TEST_PROFILE = { id: 'k1', no: 9, name: 'TEST-a', isTest: true };

test('a line is read by the page before anything is sent: one line, HTTP or SOCKS5', () => {
  const { t } = page(() => assert.fail('nothing is sent'));
  assert.equal(t.changeLineWhy(''), 'Chưa dán proxy');
  assert.equal(t.changeLineWhy('a.example.org:80\nb.example.org:80'), 'Chỉ dán một dòng');
  assert.equal(t.changeLineWhy('ftp://a.example.org:21'), 'Chỉ nhận HTTP, SOCKS5');
  assert.equal(t.changeLineWhy('a.example.org'), 'Thiếu cổng');
  assert.equal(t.changeLineWhy(`socks5://a.example.org:1080:kh:${PASSWORD}`), '');
  assert.equal(t.changeLineWhy('pw192.example.org:8000'), '', 'host:port alone (no password) reads');
});

test('way 2: a pasted line is saved by POST /api/proxy-book/add, then the change asks for that proxy', async () => {
  const { t, calls } = page((path) => {
    if (path === '/api/proxy-book/add') return { results: [{ line: 1, proxyId: '2', type: 'HTTP', existed: false }], proxies: BOOK, tags: [] };
    assert.fail(path);
  });
  const got = await t.addChangeLine(`pw192.example.org:8000:kh:${PASSWORD}`);
  assert.deepEqual(JSON.parse(JSON.stringify(got)), { proxyId: '2', existed: false, job: null, countryError: '' });
  assert.deepEqual(calls, [['/api/proxy-book/add', { text: `pw192.example.org:8000:kh:${PASSWORD}` }]]);
  const to = t.bookRows().find((x) => x.proxyId === got.proxyId);
  assert.equal(t.pastedChangeWhy(to, TEST_PROFILE, '1'), '');
  assert.deepEqual(JSON.parse(JSON.stringify(t.changeBody(TEST_PROFILE, to, 'VN'))), { profileId: 'k1', proxyId: '2', acceptCountryChange: false });
  assert.equal(t.changeBody(TEST_PROFILE, { ...to, country: 'US' }, 'VN').acceptCountryChange, true, 'the country latch, as for a chosen one');
});

test('host:port of a saved proxy (no password) names that proxy', async () => {
  const { t, calls } = page(() => ({ results: [{ line: 1, proxyId: '2', type: 'HTTP', existed: true }], proxies: BOOK, tags: [] }));
  const got = await t.addChangeLine('pw192.example.org:8000');
  assert.equal(got.proxyId, '2');
  assert.equal(got.existed, true);
  assert.deepEqual(calls[0], ['/api/proxy-book/add', { text: 'pw192.example.org:8000' }]);
});

// Owner 2026-12-10: a proxy in use is taken all the same («không cấm sử dụng»); the dialog warns over the limit.
test('a pasted proxy used by another profile is taken; the other refusals have their words', () => {
  const { t } = page(() => ({}));
  t.PXB.proxies = BOOK;
  const find = (id) => t.bookRows().find((x) => x.proxyId === id);
  assert.equal(t.pastedChangeWhy(find('3'), TEST_PROFILE, '1'), '');
  assert.equal(t.pastedChangeWhy(find('1'), TEST_PROFILE, '1'), 'Profile đang dùng proxy này');
  assert.equal(t.pastedChangeWhy(find('4'), TEST_PROFILE, '1'), 'Đang dò nước');
  assert.equal(t.pastedChangeWhy(find('4'), TEST_PROFILE, '1', 'Gói đã đầy'), 'Gói đã đầy');
  assert.equal(t.pastedChangeWhy(find('2'), { id: 'r', name: 'real@x.com', isTest: false }, null), 'Proxy thử: chỉ cho TEST');
  assert.equal(t.pastedChangeWhy({ ...find('2'), otherType: true }, TEST_PROFILE, '1'), 'Chỉ nhận HTTP, SOCKS5');
  assert.equal(t.pastedChangeWhy(null, TEST_PROFILE, '1'), 'Đang đọc sổ proxy');
  for (const why of ['Profile đang dùng proxy này', 'Proxy thử: chỉ cho TEST']) assert.ok(why.split(' ').length <= 6, why);
});

test('a line the book refuses comes back as its error; nothing else is asked', async () => {
  const { t, calls } = page(() => ({ results: [{ line: 1, error: 'Dùng proxy ngoài máy này' }], proxies: BOOK, tags: [] }));
  assert.deepEqual(JSON.parse(JSON.stringify(await t.addChangeLine('pw199.example.org:8000'))), { error: 'Dùng proxy ngoài máy này' });
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(await t.addChangeLine('ftp://x.example.org:21'))), { error: 'Chỉ nhận HTTP, SOCKS5' });
  assert.equal(calls.length, 1, 'a line the page cannot read is not sent');
});

test('the dialog holds both ways and never writes the password into its markup', () => {
  const src = fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('function changeProxyDialog('), src.indexOf('\n}\n', src.indexOf('function changeProxyDialog(')));
  assert.match(fn, /name="px-new"/, 'way 1: the radio list of free saved proxies');
  assert.match(fn, /id="px-line"/, 'way 2: the paste box');
  assert.match(fn, /addChangeLine\(text\)/);
  assert.match(fn, /'\/api\/proxy-book\/change', changeBody\(/);
  assert.match(fn, /box\.value = ''/, 'saved: the line (and its password) leaves the box');
  assert.doesNotMatch(fn, /passAt|\.pass\b|\.password/i, 'the dialog reads no password field');
});

test('an add that comes back after typing or a choice in the list is dropped: the two ways never cross', () => {
  const src = fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('function changeProxyDialog('), src.indexOf('\n}\n', src.indexOf('function changeProxyDialog(')));
  assert.match(fn, /const gen = paste\.gen;[\s\S]*await addChangeLine\(text\)[\s\S]*if \(paste\.gen !== gen\)/, 'the answer is checked against the generation it was asked in');
  assert.match(fn, /dlg\.oninput = [\s\S]*?drop\(\);/, 'typing drops what was pasted before');
  assert.match(fn, /name === 'px-new' && e\.target\.checked\) \{\s*drop\(\);/, 'a choice in the list drops the pasted one');
  assert.match(fn, /if \(!mine\(dlg\)\) return;/, 'a dialog closed or replaced meanwhile is left alone');
  assert.doesNotMatch(fn, /addEventListener/, '#dlg is reused by every dialog: handlers, never listeners');
});
