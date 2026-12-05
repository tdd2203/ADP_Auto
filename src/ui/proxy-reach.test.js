import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { proxyReach } from './proxy-reach.js';

/** A stand-in proxy on this machine. reply(socket, data, state) answers. */
async function standIn(onData) {
  const server = net.createServer((s) => {
    const state = { step: 0, seen: [] };
    s.on('data', (d) => { state.seen.push(d); onData(s, d, state); });
    s.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, close: () => new Promise((r) => server.close(r)), server };
}
const local = { allowLocal: true, timeoutMs: 1500 };

test('http: 200 to CONNECT is open, with the login sent as Basic; 407 is a wrong login', async () => {
  let auth = null;
  const p = await standIn((s, d) => {
    const head = d.toString();
    auth = head.match(/Proxy-Authorization: Basic (\S+)/)?.[1] ?? null;
    assert.match(head, /^CONNECT www\.gstatic\.com:443 HTTP\/1\.1\r\n/);
    s.write(auth === Buffer.from('u:p').toString('base64') ? 'HTTP/1.1 200 Connection established\r\n\r\n' : 'HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
  });
  const ok = await proxyReach({ type: 'http', host: '127.0.0.1', port: p.port, login: { user: 'u', password: 'p' } }, local);
  assert.equal(ok.ok, true);
  assert.equal(typeof ok.ms, 'number');
  const bad = await proxyReach({ type: 'http', host: '127.0.0.1', port: p.port, login: { user: 'u', password: 'x' } }, local);
  assert.deepEqual(bad, { ok: false, why: 'sai đăng nhập proxy' });
  await p.close();
});

test('socks5: greeting, user/password, CONNECT by name; a refused CONNECT says why', async () => {
  const make = (connectReply) => standIn((s, d, st) => {
    if (st.step === 0) { assert.deepEqual([...d], [5, 2, 0, 2]); s.write(Buffer.from([5, 2])); st.step = 1; return; }
    if (st.step === 1) { assert.equal(d.subarray(2, 2 + d[1]).toString(), 'u'); s.write(Buffer.from([1, 0])); st.step = 2; return; }
    assert.deepEqual([...d.subarray(0, 4)], [5, 1, 0, 3]);
    assert.equal(d.subarray(5, 5 + d[4]).toString(), 'www.gstatic.com');
    s.write(Buffer.from([5, connectReply, 0, 1, 0, 0, 0, 0, 0, 0]));
  });
  const good = await make(0);
  assert.equal((await proxyReach({ type: 'socks5', host: '127.0.0.1', port: good.port, login: { user: 'u', password: 'p' } }, local)).ok, true);
  await good.close();
  const refused = await make(4);
  assert.deepEqual(await proxyReach({ type: 'socks5', host: '127.0.0.1', port: refused.port, login: { user: 'u', password: 'p' } }, local), { ok: false, why: 'không tới máy đích' });
  await refused.close();
});

test('silence is a timeout, a closed port a refusal, this machine refused unless allowed, unknown types not asked', async () => {
  const mute = await standIn(() => {});
  const r = await proxyReach({ type: 'http', host: '127.0.0.1', port: mute.port }, { allowLocal: true, timeoutMs: 300 });
  assert.equal(r.ok, false);
  assert.match(r.why, /^quá/);
  await mute.close();
  const closed = await standIn(() => {});
  const port = closed.port;
  await closed.close();
  assert.deepEqual(await proxyReach({ type: 'http', host: '127.0.0.1', port }, local), { ok: false, why: 'bị từ chối kết nối' });
  assert.deepEqual(await proxyReach({ type: 'http', host: '127.0.0.1', port }), { ok: false, why: 'địa chỉ máy này' });
  assert.equal((await proxyReach({ type: 'ssh', host: '1.2.3.4', port: 22 })).ok, null);
});

test('the login never shows in what is returned', async () => {
  const p = await standIn((s) => s.write('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
  const r = await proxyReach({ type: 'http', host: '127.0.0.1', port: p.port, login: { user: 'secretuser', password: 'secretpass' } }, local);
  assert.doesNotMatch(JSON.stringify(r), /secret/);
  assert.deepEqual(r, { ok: false, why: 'proxy trả 502' });
  await p.close();
});
