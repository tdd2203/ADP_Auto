// Protocol detection against stand-in proxies on 127.0.0.1 only. Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { detectProxyType, isLocalAddress, localCheck, onceResolver, DETECT_TIMEOUT_MS } from './proxy-detect.js';

/** A server that records what it is sent and answers with reply(first chunk): bytes, null = silence, false = hang up. */
async function serve(t, reply, make = (handler) => net.createServer(handler)) {
  const received = [];
  const sockets = new Set();
  const server = make((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      received.push(chunk);
      const answer = reply(chunk);
      if (answer === false) socket.destroy();
      else if (answer) for (const part of [].concat(answer)) socket.write(part);
    });
  });
  server.on('connection', (socket) => { sockets.add(socket); socket.on('error', () => {}); });
  server.on('tlsClientError', () => {});
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { for (const s of sockets) s.destroy(); server.close(); });
  return { port: server.address().port, received, server };
}

const httpReply = (chunk) => (chunk.toString('latin1').startsWith('OPTIONS * HTTP/1.1\r\n') ? 'HTTP/1.1 400 Bad Request\r\n\r\n' : null);
const socksReply = (chunk) => (chunk[0] === 5 ? Buffer.from([5, 2]) : false);
const quick = { timeoutMs: 300, allowLocal: true }; // the stand-ins live on 127.0.0.1

test('http: "OPTIONS *" answered with HTTP/1.', async (t) => {
  const s = await serve(t, httpReply);
  assert.deepEqual(await detectProxyType('127.0.0.1', s.port, quick), { type: 'http', error: null });
});

test('http: an answer in pieces is read whole', async (t) => {
  const s = await serve(t, (c) => (httpReply(c) ? ['HTT', 'P/1.0 407 x\r\n\r\n'] : null));
  assert.equal((await detectProxyType('127.0.0.1', String(s.port), quick)).type, 'http');
});

test('socks5: the greeting answered with a method; only the greeting and OPTIONS are ever sent', async (t) => {
  const s = await serve(t, socksReply);
  assert.deepEqual(await detectProxyType('127.0.0.1', s.port, quick), { type: 'socks5', error: null });
  for (const chunk of s.received) {
    const text = chunk.toString('latin1');
    assert.ok(chunk.equals(Buffer.from([5, 2, 0, 2])) || text === `OPTIONS * HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nConnection: close\r\n\r\n`, text);
  }
});

test('socks5: a first byte 5 that is no method choice is not enough', async (t) => {
  const s = await serve(t, (c) => (c[0] === 5 ? Buffer.from([5, 0x47]) : false));
  assert.equal((await detectProxyType('127.0.0.1', s.port, quick)).type, null);
});

test('only HTTP and SOCKS5 are asked: two connections, no TLS handshake', async (t) => {
  const s = await serve(t, () => null);
  let connections = 0;
  s.server.on('connection', () => { connections += 1; });
  assert.equal((await detectProxyType('127.0.0.1', s.port, quick)).type, null);
  assert.equal(connections, 2);
  assert.ok(s.received.length === 2 && s.received.every((chunk) => chunk[0] !== 0x16));
});

test('both http and socks5 answer: http wins', async (t) => {
  const s = await serve(t, (c) => httpReply(c) ?? socksReply(c));
  assert.equal((await detectProxyType('127.0.0.1', s.port, quick)).type, 'http');
});

test('PROXY_TYPE_UNKNOWN: something listens and stays silent, within the time limit; never guessed', async (t) => {
  const s = await serve(t, () => null);
  const started = Date.now();
  const out = await detectProxyType('127.0.0.1', s.port, quick);
  assert.deepEqual([out.type, out.error.code], [null, 'PROXY_TYPE_UNKNOWN']);
  assert.ok(Date.now() - started < 2000, 'the questions run side by side');
  assert.equal(DETECT_TIMEOUT_MS, 5000);
});

test('PROXY_UNREACHABLE: nothing listens', async () => {
  const server = net.createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  await new Promise((r) => server.close(r));
  const out = await detectProxyType('127.0.0.1', port, quick);
  assert.deepEqual([out.type, out.error.code], [null, 'PROXY_UNREACHABLE']);
});

const refused = async (host, port, options) => {
  const out = await detectProxyType(host, port, { timeoutMs: 300, apiPort: 50325, ...options });
  assert.deepEqual([out.type, out.error?.code], [null, 'PROXY_ADDRESS_LOCAL'], `${host}:${port}`);
};

test('PROXY_ADDRESS_LOCAL: this machine and link-local are not asked anything, however written', async (t) => {
  const s = await serve(t, httpReply);
  let connected = 0;
  s.server.on('connection', () => { connected += 1; });
  for (const host of ['127.0.0.1', '127.9.8.7', '0.0.0.0', '169.254.169.254', '::1', '[::1]', '::', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', 'localhost', '0x7f.0.0.1']) await refused(host, s.port);
  assert.equal(connected, 0);
});

test('PROXY_ADDRESS_LOCAL: a name that resolves to a local address, among others too', async () => {
  const resolve = async () => [{ address: '192.0.2.10', family: 4 }, { address: '127.0.0.1', family: 4 }];
  await refused('proxy.invalid', 80, { resolve });
});

test('PROXY_ADDRESS_LOCAL: the port of the Local API, on any host; ADS_PORT when none is given', async (t) => {
  const never = async () => assert.fail('not even looked up');
  await refused('proxy.invalid', 50325, { resolve: never });
  await refused('10.1.2.3', '50325', { resolve: never });
  const before = process.env.ADS_PORT;
  t.after(() => { if (before === undefined) delete process.env.ADS_PORT; else process.env.ADS_PORT = before; });
  process.env.ADS_PORT = '41234';
  await refused('proxy.invalid', 41234, { apiPort: undefined, resolve: never });
});

test('local addresses written inside IPv6 in the other ways are local too', async () => {
  const forms = ['::127.0.0.1', '::7f00:1', '::7fff:ffff', '::169.254.1.1', '::ffff:0:127.0.0.1', '::ffff:0:a9fe:101', '::ffff:0:0:1', '64:ff9b::7f00:1', '64:ff9b::169.254.169.254', '64:ff9b::1'];
  for (const ip of forms) {
    assert.equal(isLocalAddress(ip), true, ip);
    await refused(ip, 80);
  }
  for (const ip of ['::808:808', '::ffff:0:8.8.8.8', '64:ff9b::808:808', '64:ff9b::10.0.0.1', '::ffff:8.8.8.8']) assert.equal(isLocalAddress(ip), false, ip);
});

test('localCheck: the API port, a bracketed address; a name that does not resolve is not local', async () => {
  const never = async () => assert.fail('no lookup');
  assert.equal((await localCheck('proxy.invalid', '50325', { apiPort: 50325, resolve: never })).local, true);
  assert.equal((await localCheck('[::1]', 80, { apiPort: 1, resolve: never })).local, true);
  assert.equal((await localCheck('proxy.invalid', 80, { apiPort: 1, resolve: async () => { throw new Error('ENOTFOUND'); } })).local, false);
});

test('onceResolver asks once per name', async () => {
  let asked = 0;
  const once = onceResolver(async () => { asked += 1; return []; });
  await Promise.all([once('a.invalid'), once('a.invalid'), once('b.invalid')]);
  assert.equal(asked, 2);
});

test('private networks and public addresses are not local', () => {
  for (const ip of ['10.0.0.1', '172.16.5.4', '192.168.1.1', '100.64.0.1', '8.8.8.8', '2001:db8::1', 'fd00::1']) assert.equal(isLocalAddress(ip), false, ip);
  for (const ip of ['127.255.255.254', '169.254.0.1', 'fe80::abcd%en0', '::ffff:169.254.1.1']) assert.equal(isLocalAddress(ip), true, ip);
});

test('the connections go to the addresses that were checked: the name is looked up once', async (t) => {
  const s = await serve(t, httpReply);
  let asked = 0;
  const resolve = async () => { asked += 1; return [{ address: '127.0.0.1', family: 4 }]; };
  assert.equal((await detectProxyType('proxy.invalid', s.port, { ...quick, resolve })).type, 'http');
  assert.equal(asked, 1);
});

test('PROXY_UNREACHABLE: a name that does not resolve, or not in time', async () => {
  for (const resolve of [async () => { throw new Error('ENOTFOUND'); }, async () => [], () => new Promise(() => {})]) {
    const started = Date.now();
    assert.equal((await detectProxyType('proxy.invalid', 80, { timeoutMs: 100, apiPort: 1, resolve })).error.code, 'PROXY_UNREACHABLE');
    assert.ok(Date.now() - started < 1500);
  }
});

test('PROXY_ADDRESS_INVALID: no connection is made', async () => {
  for (const [host, port] of [['', 80], ['u:p@gw', 80], ['gw/x', 80], ['127.0.0.1', 0], ['127.0.0.1', 70000], ['127.0.0.1', 'x']]) {
    const out = await detectProxyType(host, port, quick);
    assert.deepEqual([out.type, out.error.code], [null, 'PROXY_ADDRESS_INVALID'], `${host} ${port}`);
    assert.doesNotMatch(out.error.message, /u:p@/);
  }
});
