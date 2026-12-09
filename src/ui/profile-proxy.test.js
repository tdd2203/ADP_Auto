// What the profile table says about a row's proxy. The functions live in public/app.js between "// proxy start" and
// "// proxy end" (a plain browser script, no module); this test runs that block alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { publicProfile } from './monitor.js';

const src = readFileSync(new URL('./public/app.js', import.meta.url), 'utf8');
const block = src.slice(src.indexOf('// proxy start'), src.indexOf('// proxy end'));
const ctx = {};
vm.runInNewContext(`${block}\nthis.proxyOfRow = proxyOfRow; this.savedProxyOf = savedProxyOf;`, ctx);
const { proxyOfRow, savedProxyOf } = ctx;
const plain = (v) => JSON.parse(JSON.stringify(v));

const profile = (extra = {}) => ({ id: 'k1', country: '', proxy: { soft: 'other', type: 'http', host: 'pw186.example.org', port: '13016', auth: true }, ...extra });
const book = [
  { proxyId: '5', name: '', country: 'VN', host: 'pw186.example.org', port: '13016', profiles: [{ id: 'k1' }] },
  { proxyId: '6', name: 'VN-06', country: 'VN', host: 'pw188.example.org', port: '13018', profiles: [] },
];

test('a profile with a proxy, no ip_country and no email still shows its saved proxy and that proxy\'s country', () => {
  const x = proxyOfRow(profile(), undefined, book, []);
  assert.deepEqual(plain([x.has, x.country, x.id, x.way, x.label, x.address]), [true, 'VN', '5', 'HTTP', 'pw186.example.org', 'HTTP pw186.example.org:13016']);
});

test('a short saved name stands in the cell; a long one leaves the host there and goes to the tooltip', () => {
  const at = (name) => proxyOfRow(profile(), null, [{ ...book[0], name }], []).label;
  assert.equal(at('VN-05'), 'VN-05');
  assert.equal(at('TEST proxy pw114 (owner)'), 'pw186.example.org');
});

test('two saved proxies at one gateway: only the one that lists the profile counts, else none', () => {
  const two = [{ ...book[0], proxyId: '8', profiles: [] }, { ...book[0], proxyId: '9' }];
  assert.equal(savedProxyOf(profile(), two, []).proxyId, '9');
  const x = proxyOfRow(profile({ id: 'other' }), null, two, []);
  assert.deepEqual(plain([x.has, x.id, x.way, x.label]), [true, null, 'HTTP', 'pw186.example.org']);
});

test('a proxy that is not saved shows protocol and host apart; no login typed into the host field comes along', () => {
  const x = proxyOfRow(profile({ proxy: { soft: '', type: 'socks5', host: 'u1:secret-9@10.0.0.1', port: '1080' } }), null, [], []);
  assert.equal(x.has, true);
  assert.deepEqual([x.way, x.label], ['SOCKS5', '10.0.0.1']);
  assert.doesNotMatch(JSON.stringify(x), /secret-9|u1:/);
  assert.equal(publicProfile({ user_proxy_config: { proxy_host: 'u1:secret-9@10.0.0.1', proxy_user: 'u1', proxy_password: 'secret-9' } }).proxy.host, '10.0.0.1');
});

test('while the book is not read the vault\'s saved list names it; its country comes from the countries read', () => {
  const x = proxyOfRow(profile(), null, null, [{ id: '5', host: 'PW186.example.org', port: 13016 }], (id) => (id === '5' ? 'VN' : null));
  assert.deepEqual(plain([x.id, x.country]), ['5', 'VN']);
});

test('no proxy at all stays empty; a stored account without a profile shows the proxy it keeps', () => {
  assert.equal(proxyOfRow(profile({ proxy: { soft: 'no_proxy', host: '', port: '' } }), null, book, []).has, false);
  const x = proxyOfRow(null, { id: '6', type: 'http', host: 'pw188.example.org' }, book, []);
  assert.deepEqual(plain([x.has, x.id, x.way, x.label]), [true, '6', 'HTTP', 'pw188.example.org']);
});

test('the cell puts the protocol before both lines and writes no saved number', () => {
  const cell = src.slice(src.indexOf('function proxyCore('), src.indexOf('/** A faint dash or a short muted word'));
  assert.match(cell, /<div class="px"\$\{t\}>\$\{way\}<div class="two px-two">/);
  assert.doesNotMatch(cell, /#\$\{/);
});

test('the table, its sort, its column and the details all read the proxy from the one function', () => {
  for (const re of [/proxy: proxyFact\(px\.country, px\.id/, /const px = rowProxy\(r\);\n  const vp/]) assert.match(src, re);
});

test('a proxy line pasted into a remark or a name never takes its password to the page; the rest of the note stays', () => {
  const remark = 'https://mail.example.org/share?id=abc\n\npw1.example.org:13007:u4tmFAKE:Pw-FAKE-77\nu1:Pw-FAKE-77@pw2.example.org:80\nsocks5://u1:Pw-FAKE-77@10.0.0.1:1080\npassword: Pw-FAKE-77\nhẹn 12:30 gọi lại';
  const out = publicProfile({ name: 'x pw1.example.org:13007:u:Pw-FAKE-77', remark, user_proxy_config: { proxy_password: 'Pw-FAKE-77' } });
  assert.doesNotMatch(JSON.stringify(out), /Pw-FAKE-77|u4tmFAKE/);
  assert.match(out.remark, /^https:\/\/mail\.example\.org\/share\?id=abc\n\npw1\.example\.org:13007:\*\*\*/);
  assert.match(out.remark, /hẹn 12:30 gọi lại$/);
  assert.equal(publicProfile({ remark: 'Tạo nhanh từ dashboard (chưa gắn email)' }).remark, 'Tạo nhanh từ dashboard (chưa gắn email)');
});
