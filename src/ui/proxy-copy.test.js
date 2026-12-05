// "Sao chép" of Cài đặt › Proxy: the one route that answers with proxy passwords (owner 2026-12-04, «Đủ cả mật khẩu»).
// It skips wire.js's mask, is never cached or logged; every other route stays masked. Fake AdsPower, invented logins.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { AdsPower, ProxyHolds } from '../browser/adspower/index.js';
import { createProxyBookUi } from './proxy-book-ui.js';
import { learnSecrets } from './error-reply.js';
import { sendJson } from './wire.js';
import { readJson } from './read-json.js';
import { HttpError } from './jobs.js';

const PASS = 'FAKEcopyPw#77:x@y';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-copy-'));
const proxies = [
  { proxy_id: '1', type: 'http', host: '192.0.2.10', port: '8000', user: 'u1', password: PASS, remark: '', profile_count: '0', proxy_tags: [] },
  { proxy_id: '2', type: 'socks5', host: '192.0.2.11', port: '1080', user: 'u2', password: PASS, remark: '', profile_count: '0', proxy_tags: [] },
  { proxy_id: '3', type: 'http', host: '192.0.2.12', port: '8080', user: '', password: '', remark: '', profile_count: '0', proxy_tags: [] },
  { proxy_id: '4', type: 'socks4', host: '192.0.2.13', port: '1080', user: '', password: '', remark: '', profile_count: '0', proxy_tags: [] },
];
class FakeAds extends AdsPower {
  constructor() {
    super({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', port: 53999, minGapMs: 0, slowGapMs: 0, testProxyIds: [], kernelBuild: () => '155.0.8059.40',
      proxyCountryFile: path.join(tmp, 'c.json'), proxyMetaFile: path.join(tmp, 'm.json'), kernelSettingsFile: path.join(tmp, 's.json'), kernelLedgerFile: path.join(tmp, 'l.jsonl'), newProfileSettingsFile: path.join(tmp, 'n.json'), proxyHolds: new ProxyHolds() });
  }
  async call(command) { return command === 'get-proxy-list' ? { list: structuredClone(proxies) } : { list: [] }; }
}
const jobs = { summary: (j) => j, list: () => [], create: () => ({}) };
const store = { all: () => [], removed: () => [], byProfile: () => null, find: () => null, setProxy() {} };
const monitor = { openIds: new Set(), profiles: [], raw: [], groups: [], profile: () => null, async tick() {} };
const ui = () => createProxyBookUi({ ads: new FakeAds(), jobs, monitor, store, on: true, rereadMs: [] });

/** One request to /api/proxy-book/lines; the answer as the wire carries it. */
async function ask(body) {
  const req = Object.assign(fs.createReadStream('/dev/null'), { method: 'POST', headers: { 'content-type': 'application/json' } });
  req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(body)); };
  const out = { status: 0, headers: {}, text: '' };
  const res = { writeHead: (s, h) => { out.status = s; out.headers = h; }, end: (t) => { out.text = t; } };
  await ui().handle(req, res, new URL('http://x/api/proxy-book/lines'), { readJson, sendJson });
  return out;
}
const logged = async (work) => {
  const lines = [];
  const keep = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (...a) => lines.push(a.join(' '));
  try { return { value: await work(), lines }; } finally { Object.assign(console, keep); }
};

test('the lines come back in the order asked, with the password, uncached and unmasked', async () => {
  learnSecrets({ password: PASS }); // the mask knows this password: sendJson would hide it
  const { value: r } = await logged(() => ask({ proxyIds: ['2', '1', '3', '4', '9'] }));
  assert.equal(r.status, 200);
  assert.equal(r.headers['Cache-Control'], 'no-store');
  const { lines } = JSON.parse(r.text);
  assert.deepEqual(lines.map((x) => x.proxyId), ['2', '1', '3', '4', '9']);
  assert.equal(lines[0].line, `socks5://u2:${PASS}@192.0.2.11:1080`);
  assert.equal(lines[1].line, `192.0.2.10:8000:u1:${PASS}`);
  assert.equal(lines[2].line, '192.0.2.12:8080');
  assert.equal(lines[3].error, 'unrepresentable');
  assert.equal(lines[4].error, 'not-found');
});

test('more than 200 ids, or ids that are not ids: refused, nothing read', async () => {
  const many = await logged(() => ask({ proxyIds: Array.from({ length: 201 }, (_, i) => String(i + 1)) }).catch((e) => e));
  assert.equal(many.value.code, 'PROXY_LIST_TOO_LONG');
  const bad = await logged(() => ask({ proxyIds: ['1; rm'] }).catch((e) => e));
  assert.equal(bad.value.code, 'PROXY_LIST_INVALID');
  const none = await logged(() => ask({}).catch((e) => e));
  assert.ok(none.value instanceof HttpError && none.value.status === 400);
});

test('nothing of the lines is logged: one line says how many', async () => {
  const { lines } = await logged(() => ask({ proxyIds: ['1', '2'] }));
  assert.deepEqual(lines, ['chép 2 proxy']);
  assert.ok(!lines.join('\n').includes(PASS));
});

test('proxyLines is called in this one route only; the page token guards it; the other routes stay masked', () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const found = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const f = path.join(d, e.name);
    if (e.isDirectory()) walk(f);
    else if (/\.js$/.test(e.name) && !/\.test\.js$/.test(e.name) && /\.proxyLines\(/.test(fs.readFileSync(f, 'utf8'))) found.push(path.relative(dir, f));
  } };
  walk(dir);
  assert.deepEqual(found, ['proxy-book-ui.js']);
  const src = fs.readFileSync(path.join(dir, 'proxy-book-ui.js'), 'utf8');
  assert.equal(src.match(/\.proxyLines\(/g).length, 2, 'two calls: the copy button (lines) and the account column of Cài đặt › Proxy (accounts)');
  assert.equal(src.match(/sendLines\(res, await/g).length, 1, 'one use of the unmasked send');
  assert.equal(src.match(/sendAccounts\(res, await/g).length, 1, 'one use of the second unmasked send, for the account column');
  assert.equal([...src.matchAll(/res\.writeHead\(200[^)]*no-store/g)].length, 2, 'only these two writers skip the mask');
  const server = fs.readFileSync(path.join(dir, 'server.js'), 'utf8');
  assert.ok(server.indexOf("if (!tokenOk(req, url))") < server.indexOf('return await api(req, res, url)'), 'the token is checked before any /api route');
  assert.match(server, /proxyCopy: true/, 'the capability flag is sent');
  assert.match(server, /proxyAccounts: true/, 'the capability flag of the account column is sent');
  assert.match(fs.readFileSync(path.join(dir, 'wire.js'), 'utf8'), /scrub\(data\)/, 'wire.js still masks everything else');
});

/** A request of any method and path to the proxy book's handler: its answer, or the error it throws. */
async function route(method, pathname, body) {
  const req = Object.assign(fs.createReadStream('/dev/null'), { method, headers: { 'content-type': 'application/json' } });
  req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(body ?? {})); };
  const out = { status: 0, text: '' };
  const res = { writeHead: (s) => { out.status = s; }, end: (t) => { out.text = t; } };
  try {
    await ui().handle(req, res, new URL(`http://x${pathname}`), { readJson, sendJson });
    return out;
  } catch (err) {
    return { error: err };
  }
}

test('the route is exactly /api/proxy-book/lines, POST only; GET and look-alike paths give no lines', async () => {
  for (const [method, path] of [['GET', '/api/proxy-book/lines'], ['POST', '/api/proxy-book/lines-x'], ['POST', '/api/proxy-book/lines/'], ['POST', '/api/proxy-book/xlines'], ['PUT', '/api/proxy-book/lines']]) {
    const r = await logged(() => route(method, path, { proxyIds: ['1'] }));
    assert.ok(r.value.error instanceof HttpError && r.value.error.status === 404, `${method} ${path}: 404`);
    assert.ok(!JSON.stringify(r.value).includes(PASS) && r.lines.length === 0, 'no line, nothing logged');
  }
  const ok = await logged(() => route('POST', '/api/proxy-book/lines', { proxyIds: ['1'] }));
  assert.equal(ok.value.status, 200);
});

test('accounts: POST /api/proxy-book/accounts only; the user and password come back for the column, nowhere else', async () => {
  for (const [method, path] of [['GET', '/api/proxy-book/accounts'], ['POST', '/api/proxy-book/accounts-x'], ['POST', '/api/proxy-book/accounts/'], ['PUT', '/api/proxy-book/accounts']]) {
    const r = await logged(() => route(method, path, { proxyIds: ['1'] }));
    assert.ok(r.value.error instanceof HttpError && r.value.error.status === 404, `${method} ${path}: 404`);
    assert.ok(!JSON.stringify(r.value).includes(PASS), 'no password');
  }
  const ok = await logged(() => route('POST', '/api/proxy-book/accounts', { proxyIds: ['1'] }));
  assert.equal(ok.value.status, 200);
  const body = JSON.parse(ok.value.text);
  assert.equal(body.accounts.length, 1);
  assert.deepEqual(Object.keys(body.accounts[0]).sort(), ['password', 'proxyId', 'user']);
  assert.equal(body.accounts[0].password, PASS);
  assert.ok(!ok.lines.join('\n').includes(PASS), 'nothing of it in the log');
  const list = await route('GET', '/api/proxy-book');
  assert.ok(!JSON.stringify(list).includes(PASS), 'the list still never holds a password');
});
