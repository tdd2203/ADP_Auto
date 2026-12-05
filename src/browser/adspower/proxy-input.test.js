// Pasted proxy lines. Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProxyLines } from './proxy-input.js';

const one = (text) => {
  const out = parseProxyLines(text);
  assert.equal(out.length, 1);
  return out[0];
};
const proxy = (text) => {
  const read = one(text);
  assert.ok(read.proxy, `${text} -> ${read.error?.code}`);
  return read.proxy;
};
const code = (text) => one(text).error?.code;

test('the four forms', () => {
  assert.deepEqual(proxy('gw.example:8001'), { type: null, host: 'gw.example', port: '8001' });
  assert.deepEqual(proxy('10.0.0.7:08001:alice:pw'), { type: null, host: '10.0.0.7', port: '8001', user: 'alice', pass: 'pw' });
  assert.deepEqual(proxy('alice:pw@gw.example:8001'), { type: null, host: 'gw.example', port: '8001', user: 'alice', pass: 'pw' });
  assert.deepEqual(proxy('SOCKS5://alice:pw@gw.example:1080'), { type: 'socks5', host: 'gw.example', port: '1080', user: 'alice', pass: 'pw' });
  assert.deepEqual(proxy('http://gw.example:80/'), { type: 'http', host: 'gw.example', port: '80' });
  assert.deepEqual(proxy('socks5h://gw.example:443:alice:pw'), { type: 'socks5', host: 'gw.example', port: '443', user: 'alice', pass: 'pw' });
  assert.deepEqual(proxy('  gw:1  '), { type: null, host: 'gw', port: '1' });
});

test('IPv6 goes in brackets and comes back without them', () => {
  assert.deepEqual(proxy('[2001:db8::1]:8080'), { type: null, host: '2001:db8::1', port: '8080' });
  assert.deepEqual(proxy('[::1]:8080:u:p'), { type: null, host: '::1', port: '8080', user: 'u', pass: 'p' });
  assert.deepEqual(proxy('socks5://u:p@[2001:db8::1]:1080'), { type: 'socks5', host: '2001:db8::1', port: '1080', user: 'u', pass: 'p' });
  assert.equal(code('2001:db8::1:8080'), 'PROXY_LINE_HOST');
  assert.equal(code('[not-v6]:8080'), 'PROXY_LINE_HOST');
});

test('a password may hold ":" and "@"', () => {
  assert.equal(proxy('gw.example:80:alice:a:b').pass, 'a:b');
  assert.equal(proxy('gw.example:80:alice:a@b').pass, 'a@b');
  assert.deepEqual(proxy('alice:a:b@c@gw.example:80'), { type: null, host: 'gw.example', port: '80', user: 'alice', pass: 'a:b@c' });
  assert.equal(proxy('alice:123:x@gw.example:80').pass, '123:x');
  assert.equal(proxy('alice:pw/@gw.example:80').pass, 'pw/');
  assert.equal(proxy('http://gw.example:80:alice:pw/').pass, 'pw/');
  assert.deepEqual(proxy('http://alice:pw@gw.example:80/'), { type: 'http', host: 'gw.example', port: '80', user: 'alice', pass: 'pw' });
});

test('empty lines are skipped; line numbers are those of the pasted text', () => {
  const out = parseProxyLines('\r\ngw:1\r\n\n   \nbad\rgw:2\n');
  assert.deepEqual(out.map((x) => [x.line, x.proxy?.port ?? x.error.code]), [[2, '1'], [5, 'PROXY_LINE_FORMAT'], [6, '2']]);
  assert.deepEqual(parseProxyLines(''), []);
  assert.deepEqual(parseProxyLines(undefined), []);
});

test('PROXY_LINE_FORMAT', () => {
  for (const text of ['gw.example', 'gw:80:alice', 'alice:pw@gw.example', 'just some text']) assert.equal(code(text), 'PROXY_LINE_FORMAT', text);
});

test('PROXY_LINE_SCHEME: only HTTP and SOCKS5', () => {
  for (const scheme of ['https', 'HTTPS', 'socks4', 'socks', 'ssh', 'ftp']) {
    const read = one(`${scheme}://alice:pw@gw:80`);
    assert.deepEqual([read.error?.code, read.error?.message], ['PROXY_LINE_SCHEME', 'Dòng 1: chỉ nhận HTTP và SOCKS5.'], scheme);
  }
});

test('PROXY_LINE_HOST', () => {
  for (const text of [':80', 'g w:80', '999.1.1.1:80', 'gw/x:80', 'u:p@:80']) assert.equal(code(text), 'PROXY_LINE_HOST', text);
});

test('PROXY_LINE_PORT', () => {
  for (const text of ['gw:0', 'gw:65536', 'gw:abc', 'gw:', 'u:p@gw:70000']) assert.equal(code(text), 'PROXY_LINE_PORT', text);
  assert.equal(proxy('gw:65535').port, '65535');
});

test('PROXY_LINE_AUTH: a login needs both parts', () => {
  for (const text of ['gw:80::pw', 'gw:80:alice:', 'alice@gw:80', ':pw@gw:80', 'alice:@gw:80']) assert.equal(code(text), 'PROXY_LINE_AUTH', text);
});

test('PROXY_LINE_AMBIGUOUS: both readings are addresses', () => assert.equal(code('gw.example:80:alice:x@other.example:90'), 'PROXY_LINE_AMBIGUOUS'));

test('an error never copies the line: no part of a pasted login in any message', () => {
  const lines = ['zzUSERzz:zzPASSzz@gw.example', 'gw:99999:zzUSERzz:zzPASSzz', 'zzSCHEMEzz://zzUSERzz:zzPASSzz@gw:1', 'zzHOST zz:80:zzUSERzz:zzPASSzz', 'gw:80::zzPASSzz', 'gw.example:80:zzUSERzz:zzPASSzz@other.example:90'];
  const out = parseProxyLines(lines.join('\n'));
  assert.equal(out.filter((x) => x.error).length, lines.length);
  assert.doesNotMatch(JSON.stringify(out), /zz/i);
});
