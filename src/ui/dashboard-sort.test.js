// The profile list sorts by a column header. The comparator lives in public/app.js between "// sort start" and
// "// sort end" (a plain browser script, no module); this test runs that block alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'public', 'app.js'), 'utf8');
const block = src.slice(src.indexOf('// sort start'), src.indexOf('// sort end'));
const ctx = {};
vm.runInNewContext(`${block}\nthis.compareFacts = compareFacts; this.loginFact = loginFact; this.proxyFact = proxyFact; this.SORT_KEYS = SORT_KEYS;`, ctx);
const { compareFacts, loginFact, proxyFact, SORT_KEYS } = ctx;

const rows = [
  { id: 'a', account: 'binh@example.com', opened: 3, score: 92, login: loginFact('ok', 1000), saved: 500 },
  { id: 'b', account: 'An@example.com', opened: 2, score: null, login: loginFact('logged-out', 900), saved: null },
  { id: 'c', account: 'chi@example.com', opened: null, score: 64, login: null, saved: 900 },
  { id: 'd', account: 'an@example.com', opened: 5, score: 100, login: loginFact('logged-in', 2000), saved: 100 },
];
const order = (key, dir) => [...rows].sort((x, y) => compareFacts(x, y, key, dir)).map((r) => r.id).join('');

test('the block defines the sortable columns', () => {
  assert.deepEqual([...SORT_KEYS], ['no', 'account', 'proxy', 'score', 'login', 'saved', 'opened']);
});

test('text sorts in Vietnamese order, ignoring case, and keeps ties in their order', () => {
  assert.equal(order('account', 'asc'), 'bdac');
  assert.equal(order('account', 'desc'), 'cabd');
});

test('numbers sort both ways; a missing value is last in both directions', () => {
  assert.equal(order('score', 'asc'), 'cadb');
  assert.equal(order('score', 'desc'), 'dacb');
  assert.equal(order('saved', 'asc'), 'dacb');
  assert.equal(order('saved', 'desc'), 'cadb');
});

test('last opened sorts by time both ways; never opened is last; there is no state column to sort', () => {
  assert.equal(order('opened', 'asc'), 'badc');
  assert.equal(order('opened', 'desc'), 'dabc');
});

test('login ascending: lost logins first, then fine ones newest first; never checked last', () => {
  assert.equal(order('login', 'asc'), 'bdac');
  assert.equal(order('login', 'desc'), 'adbc');
});

test('proxy sorts problems first, then country, then proxy number as a number; no proxy last', () => {
  const px = [
    { id: 'a', proxy: proxyFact('vn', 10) },
    { id: 'b', proxy: proxyFact('US', 2) },
    { id: 'c', proxy: proxyFact('', null) },
    { id: 'd', proxy: proxyFact('VN', 2) },
    { id: 'e', proxy: proxyFact('VN', 1, true) },
  ];
  const by = (dir) => [...px].sort((x, y) => compareFacts(x, y, 'proxy', dir)).map((r) => r.id).join('');
  assert.equal(proxyFact('', null), null);
  assert.equal(by('asc'), 'ebdac');
  assert.equal(by('desc'), 'adbec');
});

// Job titles: the block between "// titles start" and "// titles end" in public/app.js.
const tblock = src.slice(src.indexOf('// titles start'), src.indexOf('// titles end'));
const tctx = {};
vm.runInNewContext(`${tblock}\nthis.jobTitle = jobTitle;`, tctx);

test('old stored job titles read in today\'s wording; new ones pass through', () => {
  const { jobTitle } = tctx;
  assert.equal(jobTitle('Mở #886 TEST-auto-xoa-duoc-abc'), 'Mở profile #886');
  assert.equal(jobTitle('Chạy login claude.ai · #12 mau@example.com'), 'Đăng nhập lại profile #12 · claude.ai');
  assert.equal(jobTitle('Kiểm đăng nhập claude.ai · 3 profile'), 'Kiểm tra đăng nhập 3 profile · claude.ai');
  assert.equal(jobTitle('Lưu dữ liệu rồi xóa · #7 x'), 'Xóa profile #7 (lưu dữ liệu trước)');
  assert.equal(jobTitle('Đối chiếu · #7 x'), 'So với bản gốc profile #7');
  assert.equal(jobTitle('Gắn a@b.c ↔ #7 x'), 'Gắn a@b.c với profile #7');
  assert.equal(jobTitle('Nạp 2 bản dữ liệu thành profile mới (TEST)'), 'Tạo profile từ 2 bản dữ liệu (TEST)');
  for (const t of ['Mở profile #886', 'Tạo 6 profile', 'Xóa email a@b.c', '']) assert.equal(jobTitle(t), t);
  assert.equal(jobTitle(undefined), '');
});
