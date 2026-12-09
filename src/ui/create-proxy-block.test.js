// The proxy block of "Tạo profile" (public/views.js in a Node vm): the pasted fields are read by the page at once, a name
// in the table is short, and no read of the proxies holds "Tạo" back. The rendered dialog is measured by
// scripts/ui-create-proxy-block.browser.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function page() {
  const noop = () => {};
  const S = { config: { maxCreate: 50, planLimit: 200 }, snap: { profiles: [], groups: [] }, vault: null, vaultError: null, jobs: new Map() };
  const ctx = { S, document: { addEventListener: noop }, window: { addEventListener: noop }, console, knownLimit: () => 200, EmailFile: { tabSecret: () => false } };
  vm.createContext(ctx);
  vm.runInContext(`${fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8')}\n;globalThis.__t = { localLines, proxyShort, createPlan, pasteSend, copyMessage, get Q() { return Q; }, set Q(v) { Q = v; }, newQ, PXB, PXC, freeProxies, autoWords };`, ctx);
  const plain = (x) => JSON.parse(JSON.stringify(x));
  return { t: ctx.__t, plain, S };
}

test('the fields of a pasted line are read at once, in every form', () => {
  const { t, plain } = page();
  const read = (text) => plain(t.localLines(text));
  assert.deepEqual(read('192.0.2.50:8000:kh01:pw1'), [{ line: 1, host: '192.0.2.50', port: '8000', user: 'kh01', passAt: [21, 24], type: null }]);
  assert.deepEqual(read('socks5://kh02:pw2@192.0.2.51:1080'), [{ line: 1, host: '192.0.2.51', port: '1080', user: 'kh02', passAt: [14, 17], type: 'SOCKS5' }]);
  assert.deepEqual(read('http://192.0.2.52:3128'), [{ line: 1, host: '192.0.2.52', port: '3128', user: '', passAt: null, type: 'HTTP' }]);
  assert.deepEqual(read('proxy.example.org:80'), [{ line: 1, host: 'proxy.example.org', port: '80', user: '', passAt: null, type: null }]);
  const text = '  192.0.2.50:8000:kh01:a:b';
  const [row] = read(text);
  assert.equal(text.slice(...row.passAt), 'a:b', 'a password may hold a colon; its place is in the text as pasted');
});

test('a line that does not read says why, in a few words', () => {
  const { t, plain } = page();
  const err = (text) => plain(t.localLines(text)).map((x) => x.error);
  assert.deepEqual(err('192.0.2.52\n192.0.2.52:8000:user\nftp://192.0.2.53:21\n192.0.2.54:99999\nnot a host:80'), ['Thiếu cổng', 'Thiếu mật khẩu', 'Chỉ nhận HTTP, SOCKS5', 'Sai cổng', 'Sai địa chỉ']);
  assert.deepEqual(plain(t.localLines('\n  \n')), [], 'blank lines are no lines');
  assert.equal(plain(t.localLines('a\n\n192.0.2.5:80'))[1].line, 3, 'the line number is that of the text');
});

test('the table names a proxy by its name, else by the first label of its host; an IP stays whole', () => {
  const { t } = page();
  assert.equal(t.proxyShort({ name: 'Văn phòng Hà Nội', host: 'pw1.example.org' }), 'Văn phòng Hà Nội');
  assert.equal(t.proxyShort({ name: '', host: 'pw177.example.org' }), 'pw177');
  assert.equal(t.proxyShort({ name: '#159', host: 'pw177.example.org' }), 'pw177', 'a name that is only a number gives way');
  assert.equal(t.proxyShort({ name: '', host: '203.0.113.5' }), '203.0.113.5');
  assert.equal(t.proxyShort({ name: '', host: '[2001:db8::1]' }), '[2001:db8::1]');
  assert.equal(t.proxyShort({ name: '', host: 'localhost' }), 'localhost');
});

test('"Tạo" waits for no read of the proxies or of the countries', () => {
  const { t, S } = page();
  t.Q = t.newQ();
  S.vault = null; // nothing read yet
  t.PXB.on = false;
  t.PXB.proxies = null;
  t.PXB.loading = Promise.resolve();
  const plan = t.createPlan();
  assert.equal(plan.why, '', 'quick create, one profile, every read pending: ready');
  assert.equal(plan.short, 0);
  assert.equal(t.autoWords(false), 'Tự gán', 'the free count is said only once it is known');
});

test('lines in the box that cannot be sent say why, without waiting for the server', () => {
  const { t } = page();
  t.Q = t.newQ();
  t.PXB.on = true;
  t.PXB.proxies = [];
  t.Q.pw.text = '192.0.2.5';
  assert.equal(t.pasteSend().why, 'Enter để thêm proxy', 'an older server reads nothing: Enter saves');
  t.PXB.on = false;
  t.PXB.loading = Promise.resolve();
  assert.equal(t.pasteSend().why, 'Đang tải proxy');
});

test('the page reads a pasted line as the server does: IPv6, passwords with ":" "@" "#", both forms', () => {
  const { t, plain } = page();
  const one = (text) => plain(t.localLines(text))[0];
  const pass = (text) => text.slice(...one(text).passAt);
  assert.deepEqual(one('[2001:db8::1]:8080:u:p'), { line: 1, host: '2001:db8::1', port: '8080', user: 'u', passAt: [21, 22], type: null });
  assert.deepEqual(one('u:p@[2001:db8::1]:8080'), { line: 1, host: '2001:db8::1', port: '8080', user: 'u', passAt: [2, 3], type: null });
  assert.equal(one('h.example:80:u:pa@ss').error, undefined, 'an "@" inside the password of the colon form is no "@" form');
  assert.equal(one('h.example:80:u:pa@ss').host, 'h.example');
  assert.equal(pass('h.example:80:u:pa@ss'), 'pa@ss');
  assert.equal(pass('h.example:80:u:a:b#c'), 'a:b#c');
  assert.equal(pass('h.example:80:u:p#1'), 'p#1');
  assert.equal(pass('u:pa:ss@h.example:80'), 'pa:ss');
  assert.equal(pass('u:pa@ss@h.example:80'), 'pa@ss');
  assert.equal(one('socks5://[2001:db8::1]:1080:u:p').type, 'SOCKS5');
  assert.equal(one('socks5://u:p@[2001:db8::1]:1080').host, '2001:db8::1');
  assert.equal(one('socks5://u:p@192.0.2.5:1080').type, 'SOCKS5');
  assert.equal(one('socks5://192.0.2.5:1080:u:p').user, 'u');
  assert.ok(one('2001:db8::1:8080').error, 'an IPv6 without brackets is refused');
});

test('two unnamed proxies of one first label show the whole host', () => {
  const { t } = page();
  const a = { name: '', host: 'pw1.a.example' };
  const b = { name: '', host: 'pw1.b.example' };
  const c = { name: '', host: 'pw2.a.example' };
  assert.equal(t.proxyShort(a), 'pw1');
  assert.equal(t.proxyShort(a, [a, b, c]), 'pw1.a.example');
  assert.equal(t.proxyShort(b, [a, b, c]), 'pw1.b.example');
  assert.equal(t.proxyShort(c, [a, b, c]), 'pw2');
});

test('the proxy block is part of "Tạo nhanh" and of "Theo email", and no tab of a pasted list is', () => {
  const src = fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8');
  const dialog = src.slice(src.indexOf("const dlg = shell('create', 'q2-create');"));
  const formAt = dialog.indexOf('<div class="cr-form">');
  assert.match(dialog.slice(formAt, formAt + 200), /\$\{!list \? proxyBlock\(\) : ''\}/, 'quick create: the block is in the form column, always');
  const rowAt = dialog.indexOf('<div class="cr-px-row">');
  assert.ok(rowAt > dialog.indexOf('<section class="cr-pick"'), 'by email: the block is under the two columns');
  assert.match(dialog.slice(rowAt, rowAt + 60), /proxyBlock\(\)/, 'by email: the block spans the whole width');
  const block = src.slice(src.indexOf('const proxyBlock = ()'), src.indexOf('const proxyBlock = ()') + 1500);
  assert.match(block, /WAYS_HERE/, 'its ways are those of this dialog');
  assert.doesNotMatch(block, /Dán danh sách|Tùy chọn proxy/, 'no tab of a pasted list, no "Tùy chọn proxy"');
});

test('"Sao chép" says it once: all copied, some left out, none written', () => {
  const { t, plain } = page();
  assert.deepEqual(plain(t.copyMessage(3, 0)), { msg: 'Đã chép 3 proxy', tone: '' });
  assert.deepEqual(plain(t.copyMessage(2, 1)), { msg: 'Đã chép 2 · 1 không chép được', tone: 'bad' });
  assert.deepEqual(plain(t.copyMessage(0, 2)), { msg: '2 proxy không chép được', tone: 'bad' });
});
