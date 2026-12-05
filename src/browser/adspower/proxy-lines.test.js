// proxyLines (the copy-accounts button): the only function that returns a proxy password. Fake API only. Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { AdsPower, LINES_MAX, ProxyBookError, ProxyHolds } from './index.js';
import { parseProxyLines } from './proxy-input.js';

let ports = 48000;
const here = path.dirname(fileURLToPath(import.meta.url));

class FakeAds extends AdsPower {
  calls = [];
  constructor(proxies, fail = null) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-plines-'));
    super({ apiKey: 'zzKEY', testApiKey: 'zzTKEY', cliPath: 'unused', port: ports++, minGapMs: 0, slowGapMs: 0, proxyHolds: new ProxyHolds(),
      proxyCountryFile: path.join(dir, 'c.json'), proxyMetaFile: path.join(dir, 'm.json'),
      kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), newProfileSettingsFile: path.join(dir, 'n.json') });
    Object.assign(this, { proxies, fail });
  }
  async assertAccount(a) { return a; }
  async call(command, params, options) {
    this.calls.push([command, params, options?.account]);
    if (command !== 'get-proxy-list') return {};
    if (this.fail) throw this.fail;
    return { list: structuredClone(this.proxies) };
  }
}

const p = (id, extra = {}) => ({ proxy_id: String(id), type: 'http', host: '192.0.2.10', port: '8080', user: 'u1', password: 'p1', ...extra });
const code = (c) => (e) => e instanceof ProxyBookError && e.code === c;

test('http and socks5 lines, with and without a login', async () => {
  const ads = new FakeAds([p(1), p(2, { user: '', password: '' }), p(3, { type: 'socks5' }), p(4, { type: 'socks5', user: '', password: '' })]);
  assert.deepEqual(await ads.proxyLines([1, 2, 3, 4]), [
    { proxyId: '1', line: '192.0.2.10:8080:u1:p1' },
    { proxyId: '2', line: '192.0.2.10:8080' },
    { proxyId: '3', line: 'socks5://u1:p1@192.0.2.10:8080' },
    { proxyId: '4', line: 'socks5://192.0.2.10:8080' },
  ]);
  assert.deepEqual(ads.calls.map(([c]) => c), ['get-proxy-list']); // the saved list is read once per call (one page here)
});

test('order asked, repeats once, a missing id is an item and not a throw', async () => {
  const ads = new FakeAds([p(1), p(2, { port: '9' })]);
  assert.deepEqual(await ads.proxyLines(['2', '99', '1', '2']), [
    { proxyId: '2', line: '192.0.2.10:9:u1:p1' }, { proxyId: '99', error: 'not-found' }, { proxyId: '1', line: '192.0.2.10:8080:u1:p1' }]);
});

test('the account asked keys the read', async () => {
  const ads = new FakeAds([p(1)]);
  await ads.proxyLines('1', { account: 'test' });
  assert.deepEqual(ads.calls.map((c) => c[2]), ['test']);
});

test('bad input throws before any call; 200 is the most', async () => {
  const ads = new FakeAds([p(1)]);
  for (const bad of [[], undefined, [''], ['a1'], ['1 2'], [1.5], [{}], [null], ['1', 'x'], ['-1']]) {
    await assert.rejects(ads.proxyLines(bad), code('PROXY_LIST_INVALID'), inspect(bad));
  }
  const many = Array.from({ length: LINES_MAX + 1 }, (_, i) => String(i + 1));
  await assert.rejects(ads.proxyLines(many), code('PROXY_LIST_TOO_LONG'));
  assert.equal((await ads.proxyLines(many.slice(0, LINES_MAX))).length, LINES_MAX);
  assert.equal((await ads.proxyLines([...many.slice(0, 5), ...many.slice(0, 5)])).length, 5, 'repeats count once');
  assert.equal(ads.calls.length, 2, 'only the two good calls read the list');
});

test('every emitted line reads back through parseProxyLines as the same proxy', async () => {
  const logins = [['u1', 'p1'], ['u1', 'pa:ss'], ['u1', 'pa@ss'], ['u1', 'a:b@c:d'], ['u@x', 'p1'], ['u1', 'p%41'], ['u1', 'p/1'], ['u1', 'p1 '], ['', '']];
  const hosts = ['192.0.2.10', 'gw.example.com', '2001:db8::1'];
  const proxies = [];
  for (const type of ['http', 'socks5']) for (const host of hosts) for (const [user, password] of logins) proxies.push(p(proxies.length + 1, { type, host, user, password }));
  const out = await new FakeAds(proxies).proxyLines(proxies.map((x) => x.proxy_id));
  out.forEach((r, i) => {
    const want = proxies[i];
    assert.ok(r.line, `${want.type} ${want.host} ${want.user}: ${r.error}`);
    const got = parseProxyLines(r.line);
    assert.equal(got.length, 1, 'one line');
    assert.deepEqual(got[0].proxy, { type: want.type === 'socks5' ? 'socks5' : null, host: want.host, port: want.port, ...(want.user ? { user: want.user, pass: want.password } : {}) }, `${want.type} ${want.host} ${want.user}`);
  });
  // The cases the task names, spelled out.
  const byLogin = (type, user, password) => out[proxies.findIndex((x) => x.type === type && x.host === '192.0.2.10' && x.user === user && x.password === password)];
  assert.equal(byLogin('http', 'u1', 'pa:ss').line, '192.0.2.10:8080:u1:pa:ss');
  assert.equal(byLogin('http', 'u1', 'pa@ss').line, '192.0.2.10:8080:u1:pa@ss');
  assert.equal(byLogin('http', 'u1', 'p1 ').line, 'u1:p1 @192.0.2.10:8080'); // the plain form would lose the trailing space
  assert.equal(byLogin('socks5', 'u1', 'a:b@c:d').line, 'socks5://u1:a:b@c:d@192.0.2.10:8080');
});

test('a user holding a colon, a half login or no host is refused, never guessed', async () => {
  const out = await new FakeAds([p(1, { user: 'u:1' }), p(2, { type: 'socks5', user: 'u:1' }), p(3, { user: 'u1', password: '' }), p(4, { host: '' })]).proxyLines([1, 2, 3, 4]);
  assert.deepEqual(out, ['1', '2', '3', '4'].map((proxyId) => ({ proxyId, error: 'unrepresentable' })));
});

test('a failed list read is a coded error that holds no secret and no host', async () => {
  const err = Object.assign(new Error('boom 192.0.2.10 u1:p1 zzKEY'), { apiMessage: 'get-proxy-list 192.0.2.10 u1 p1', stdout: 'p1' });
  const ads = new FakeAds([p(1)], err);
  await assert.rejects(ads.proxyLines(['1']), (e) => {
    assert.ok(code('PROXY_READ_FAILED')(e));
    assert.ok(!/192\.0\.2|u1|p1|zzKEY/.test(inspect(e, { depth: 5 }) + e.message + (e.stack ?? '').split('\n')[0]), e.message);
    assert.equal(e.cause, undefined);
    return true;
  });
  // Bad ids: the message names nothing either.
  await assert.rejects(ads.proxyLines(['u1:p1']), (e) => code('PROXY_LIST_INVALID')(e) && !/u1|p1/.test(e.message));
});

test('no other view, result or error of the layer carries the password (scan of the source)', () => {
  // Covers: the non-test source files of this folder. A saved proxy's password is read by property (.password, .pass,
  // proxy_password) only where listed below; everywhere else it travels inside fieldsOf's key list (a filter, not output).
  // Every allowed place is an input the caller typed (addProxies), a template record or the profile's own settings.
  const files = fs.readdirSync(here).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'));
  const reads = [];
  for (const f of files) {
    fs.readFileSync(path.join(here, f), 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      if (/[\w\])]\??\.(password|pass)\b|proxy_password/.test(line)) reads.push(`${f}:${line.trim()}`);
    });
  }
  // Elsewhere, the password is a profile's own login (template.js, batch-create.js) or the word "pass" (score-forecast.js).
  const allowed = new Set(['batch-create.js', 'template.js', 'score-forecast.js']);
  const outside = reads.filter((r) => !allowed.has(r.split(':')[0]));
  const src = fs.readFileSync(path.join(here, 'proxy-book.js'), 'utf8');
  const from = src.indexOf('function lineOf(');
  const to = src.indexOf('function found(');
  assert.ok(from > 0 && to > from);
  const mine = src.slice(from, to);
  // proxy-book.js outside proxyLines: the typed input of addProxies, the own-login filter lists (never output).
  const known = [/^const inlineLogin = /, /const pass = String\(p\.pass/, /password: proxy\.pass/, /secretsOf\(\[\.\.\.saved, \{ user: own\.proxy_user/, /^export const PROXY_SECRET_FIELDS = /];
  const stray = outside.filter((r) => !mine.includes(r.replace(/^[^:]+:/, '')) && !known.some((k) => k.test(r.replace(/^[^:]+:/, ''))));
  assert.deepEqual(stray, [], 'a password property is read where no output is meant to carry it');
  assert.ok(/String\(proxy\.password/.test(mine), 'proxyLines reads it');
  // proxyLines is called nowhere in this folder but index.js (the method) and its own file.
  for (const f of files.filter((x) => !['proxy-book.js', 'index.js'].includes(x))) {
    assert.ok(!/proxyLines/.test(fs.readFileSync(path.join(here, f), 'utf8')), `${f} refers to proxyLines`);
  }
  assert.equal((fs.readFileSync(path.join(here, 'index.js'), 'utf8').match(/proxyLines\(/g) ?? []).length, 2);
});

test('only http and socks5 (any case) have a line; every other or empty type is unrepresentable', async () => {
  const types = ['socks4', 'https', 'ssh', '', undefined, 'HTTP', ' Socks5 '];
  const out = await new FakeAds(types.map((type, i) => p(i + 1, { type }))).proxyLines(types.map((_, i) => i + 1));
  assert.deepEqual(out.map((x) => x.error ?? x.line), [
    'unrepresentable', 'unrepresentable', 'unrepresentable', 'unrepresentable', 'unrepresentable',
    '192.0.2.10:8080:u1:p1', 'socks5://u1:p1@192.0.2.10:8080']);
});

test('the host is never rewritten: "@", spaces, "/" and bracketed hosts are unrepresentable', async () => {
  const hosts = ['a@b.example', 'u1:p1@192.0.2.10', 'a b.example', 'a/b.example', '[2001:db8::1]', 'a:b', '192.0.2.999'];
  const out = await new FakeAds(hosts.map((host, i) => p(i + 1, { host }))).proxyLines(hosts.map((_, i) => i + 1));
  assert.deepEqual(out, hosts.map((_, i) => ({ proxyId: String(i + 1), error: 'unrepresentable' })));
});

test('unbracketed IPv6 is written in brackets; ports 1 and 65535 round-trip; a bad port is refused', async () => {
  const out = await new FakeAds([p(1, { host: '2001:db8::1', port: '1' }), p(2, { type: 'socks5', host: '2001:db8::1', port: '65535' }),
    p(3, { port: '0' }), p(4, { port: '65536' }), p(5, { port: '08080' })]).proxyLines([1, 2, 3, 4, 5]);
  assert.deepEqual(out, [
    { proxyId: '1', line: '[2001:db8::1]:1:u1:p1' }, { proxyId: '2', line: 'socks5://u1:p1@[2001:db8::1]:65535' },
    { proxyId: '3', error: 'unrepresentable' }, { proxyId: '4', error: 'unrepresentable' }, { proxyId: '5', error: 'unrepresentable' }]);
});

test('a password with a newline or a tab never makes a line that reads back wrong', async () => {
  const out = await new FakeAds([p(1, { password: 'a\nb' }), p(2, { password: 'a\tb' })]).proxyLines([1, 2]);
  assert.deepEqual(out[0], { proxyId: '1', error: 'unrepresentable' }); // a newline would split the line in two
  assert.equal(out[1].line, '192.0.2.10:8080:u1:a\tb'); // inner tab: reads back exactly
});

test('a sparse array is rejected before any call', async () => {
  const ads = new FakeAds([p(1)]);
  // eslint-disable-next-line no-sparse-arrays
  await assert.rejects(ads.proxyLines([1, , 2]), code('PROXY_LIST_INVALID'));
  assert.equal(ads.calls.length, 0);
});

test('250 saved proxies (two pages) still return the asked ids', async () => {
  const ads = new FakeAds(Array.from({ length: 250 }, (_, i) => p(i + 1, { port: String(1000 + i) })));
  ads.call = async function call(command, params, options) {
    this.calls.push([command, params, options?.account]);
    return { list: this.proxies.slice((params.page - 1) * params.limit, params.page * params.limit) };
  };
  assert.deepEqual(await ads.proxyLines([250, 1, 201]), [
    { proxyId: '250', line: '192.0.2.10:1249:u1:p1' }, { proxyId: '1', line: '192.0.2.10:1000:u1:p1' }, { proxyId: '201', line: '192.0.2.10:1200:u1:p1' }]);
  assert.equal(ads.calls.length, 2);
});
