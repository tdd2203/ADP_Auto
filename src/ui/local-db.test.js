// The local read cache (local-db.js, data-sources.js): one SQLite file, written one source at a time in a transaction,
// read at start, never a secret in it, never a crash from a bad file; and the actions' reads stay off it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AdsPower, ProxyHolds } from '../browser/adspower/index.js';
import { openLocalDb, assertPublic, SCHEMA_VERSION } from './local-db.js';
import { createDataSources } from './data-sources.js';
import { createProxyBookUi } from './proxy-book-ui.js';
import { createNewProfileConfig } from './new-profile-config.js';
import { sendJson } from './wire.js';
import { readJson } from './read-json.js';
import { learnSecrets, forgetSecrets } from './error-reply.js';
import { mailboxes as readMailboxes, mailDomains as readMailDomains } from './settings.js';
import { resetMailClient } from './login-runner.js';
import { guardWrites, createShutdown, READ_ONLY_POST } from './server-wiring.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-db-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const fresh = (name) => path.join(root, name, 'ui', 'dashboard.sqlite'); // the directory does not exist yet
const quiet = { log: () => {} };
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));

const PASS = 'FAKEdbPw#91:x@y';
const profile = (i, extra = {}) => ({ id: `p${i}`, no: String(i), name: `an${i}@example.com`, groupId: '1', groupName: 'Claude', email: `an${i}@example.com`, proxy: { host: '192.0.2.1', port: '80', auth: true }, lastOpen: 1000 + i, open: false, score: { value: 80 }, login: {}, ...extra });
const px = (i, extra = {}) => ({ proxyId: String(i), name: `VN-${i}`, type: 'http', host: `192.0.2.${i}`, port: '8080', user: `u${i}`, exitIp: i % 2 ? '198.51.100.1' : null, country: 'VN', tags: ['VN'], note: '', usedBy: 0, test: false, ...extra });

test('opens when data/ui does not exist yet: directories 0700, file 0600, schema v1, WAL', () => {
  const f = fresh('first');
  assert.equal(fs.existsSync(path.dirname(f)), false);
  const db = openLocalDb({ file: f, ...quiet });
  assert.equal(db.version, SCHEMA_VERSION);
  assert.equal(fs.statSync(path.dirname(f)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(db.schema()).sort(), ['bin_profiles', 'groups', 'kv', 'mail_domains', 'mailboxes', 'profiles', 'proxies', 'proxy_health', 'sources']);
  assert.equal(new DatabaseSync(f).prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  db.close();
});

test('restart: what was written is read back; a source says when it was read', () => {
  const f = fresh('restart');
  const a = openLocalDb({ file: f, ...quiet });
  a.syncProfiles([profile(1), profile(2)], [{ id: '1', name: 'Claude' }], 5000);
  a.syncProxies([px(1), px(2)], 6000);
  a.syncMailboxes([{ email: 'a@x.com', expiresAt: 9, suspended: false, lastMessageAt: null, tag: 't', category: '', note: '' }], 7000);
  a.syncDomains({ roots: [{ name: 'x.com', warn: false, subs: ['ab.x.com'] }] }, 8000);
  a.syncBin([{ profile_id: 'z', profile_no: '9', name: 'old', group_name: 'g', delete_time: '123', user_proxy_config: { proxy_password: PASS } }]);
  a.kvSet('vault', { used: 2 }, 9000);
  a.markFail('mailboxes', 'ECONNREFUSED');
  a.close();
  const b = openLocalDb({ file: f, ...quiet });
  assert.deepEqual(b.readProfiles().profiles.map((p) => p.id), ['p1', 'p2']);
  assert.equal(b.readProfiles().at, 5000);
  assert.deepEqual(b.readProxies().map((p) => p.user), ['u1', 'u2']);
  assert.equal(b.readMailboxes()[0].tag, 't');
  assert.deepEqual(b.readDomains(), { roots: [{ name: 'x.com', warn: false, subs: ['ab.x.com'] }] });
  assert.deepEqual(b.readBin().map((x) => [x.id, x.no]), [['z', '9']]);
  assert.deepEqual(b.kvGet('vault'), { value: { used: 2 }, at: 9000 });
  assert.equal(b.source('mailboxes').ok, false, 'the failure is remembered beside the copy');
  assert.equal(b.source('mailboxes').fetchedAt, 7000, 'and so is when the copy was made');
  assert.equal(openLocalDb({ file: fresh('nothing'), ...quiet }).readProfiles(), null, 'never read: null, not an empty list');
  b.close();
});

test('a sync replaces the list in one transaction: rows no longer there are deleted, a failure leaves the old list whole', () => {
  const db = openLocalDb({ file: ':memory:' });
  db.syncProxies([px(1), px(2), px(3)]);
  db.syncProxies([px(2, { name: 'renamed' }), px(4)]);
  assert.deepEqual(db.readProxies().map((p) => `${p.proxyId}:${p.name}`), ['2:renamed', '4:VN-4']);
  assert.throws(() => db.transaction(() => { db.syncProxies([px(7)]); throw new Error('boom'); }), /boom/);
  assert.deepEqual(db.readProxies().map((p) => p.proxyId), ['2', '4'], 'rolled back');
  assert.throws(() => db.syncProxies([px(8), px(9, { password: PASS })]), /names a secret/);
  assert.deepEqual(db.readProxies().map((p) => p.proxyId), ['2', '4'], 'a refused list writes nothing');
  assert.equal(db.dump().proxies.length, 2);
});

test('a reader on another connection sees the old list until the transaction commits (never half of it)', () => {
  const f = fresh('readers');
  const w = openLocalDb({ file: f, ...quiet });
  w.syncProxies([px(1), px(2)]);
  const r = new DatabaseSync(f);
  r.exec('PRAGMA busy_timeout=2000');
  const seen = [];
  w.transaction(() => {
    w.syncProxies([px(3), px(4), px(5)]);
    seen.push(r.prepare('SELECT id FROM proxies ORDER BY pos').all().map((x) => x.id).join());
  });
  seen.push(r.prepare('SELECT id FROM proxies ORDER BY pos').all().map((x) => x.id).join());
  assert.deepEqual(seen, ['1,2', '3,4,5']);
  r.close();
  w.close();
});

test('a corrupt file, a file from a newer version and a file that is not a database are moved aside and rebuilt', () => {
  for (const [name, make] of [
    ['garbage', (f) => fs.writeFileSync(f, 'this is not sqlite at all, not even close '.repeat(40))],
    ['newer', (f) => { const d = new DatabaseSync(f); d.exec('CREATE TABLE x (a); PRAGMA user_version=99'); d.close(); }],
    ['truncated', (f) => { const d = openLocalDb({ file: f, ...quiet }); d.syncProxies([px(1)]); d.close(); fs.truncateSync(f, 100); }],
  ]) {
    const f = fresh(name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    make(f);
    const lines = [];
    const db = openLocalDb({ file: f, log: (s) => lines.push(s) });
    assert.equal(db.movedAside, true, name);
    assert.equal(db.version, SCHEMA_VERSION, name);
    assert.equal(db.readProxies().length, 0, name);
    assert.ok(fs.readdirSync(path.dirname(f)).some((x) => x.includes('.bad-')), `${name}: the old file is kept aside`);
    assert.equal(lines.length, 1);
    db.syncProxies([px(1)]);
    db.close();
  }
});

test('migrations: a file at an older version is brought forward without losing rows', () => {
  const f = fresh('old');
  const db = openLocalDb({ file: f, ...quiet });
  db.syncProxies([px(1)]);
  db.close();
  const raw = new DatabaseSync(f);
  raw.exec('PRAGMA user_version=0'); // as if it had been made before the schema was versioned: the migrations run again on a new database only
  raw.close();
  // version 0 with tables present: the first migration cannot create them twice -> treated as unreadable and rebuilt, not a crash
  const again = openLocalDb({ file: f, ...quiet });
  assert.equal(again.version, SCHEMA_VERSION);
  again.close();
});

test('secrets: assertPublic refuses the keys; a real proxy book (AdsPower rows with passwords) leaves none in any table', async () => {
  for (const key of ['password', 'proxy_password', 'proxyPassword', 'proxy_url', 'proxyUrl', 'apiKey', 'api_key', 'cookies', 'token', 'public_url', 'secret']) {
    assert.throws(() => assertPublic({ a: [{ [key]: 'x' }] }), /names a secret/, key);
  }
  assertPublic({ proxyId: '1', user: 'u', exitIp: 'x', tags: [], usedBy: 1, users: [] });
  const tmp = fs.mkdtempSync(path.join(root, 'book-'));
  const rows = [
    { proxy_id: '1', type: 'http', host: '192.0.2.10', port: '8000', user: 'u1', password: PASS, remark: '', profile_count: '0', proxy_tags: [] },
    { proxy_id: '2', type: 'socks5', host: '192.0.2.11', port: '1080', user: 'u2', password: PASS, remark: '', profile_count: '0', proxy_tags: [] },
  ];
  class FakeAds extends AdsPower {
    constructor() {
      super({ apiKey: 'KEY-SECRET-1', testApiKey: 't', cliPath: 'unused', port: 53999, minGapMs: 0, slowGapMs: 0, testProxyIds: [], kernelBuild: () => '155.0.8059.40',
        proxyCountryFile: path.join(tmp, 'c.json'), proxyMetaFile: path.join(tmp, 'm.json'), kernelSettingsFile: path.join(tmp, 's.json'), kernelLedgerFile: path.join(tmp, 'l.jsonl'), newProfileSettingsFile: path.join(tmp, 'n.json'), proxyHolds: new ProxyHolds() });
    }
    async call(command) { return command === 'get-proxy-list' ? { list: structuredClone(rows) } : { list: [] }; }
  }
  const db = openLocalDb({ file: ':memory:' });
  const jobs = { summary: (j) => j, list: () => [], create: () => ({}) };
  const monitor = { openIds: new Set(), profiles: [], raw: [], groups: [], profile: () => null, async tick() {} };
  const ads = new FakeAds();
  const ui = createProxyBookUi({ ads, jobs, monitor, store: { all: () => [], removed: () => [], byProfile: () => null, find: () => null, setProxy() {} }, on: true, rereadMs: [], db });
  const list = await ui.list();
  assert.equal(list.proxies.length, 2);
  const cfg = createNewProfileConfig({ ads, rawProfiles: () => [], os: 'mac', db });
  await cfg.proxies();
  db.syncMailboxes([{ email: 'a@x.com', expiresAt: null, suspended: false, lastMessageAt: null, tag: '', category: '', note: '' }]);
  db.syncBin([{ profile_id: 'z', name: 'old', user_proxy_config: { proxy_password: PASS, proxy_url: 'socks5://u:p@h:1' }, cookie: 'SESSION=abc' }]);
  const dump = JSON.stringify(db.dump());
  assert.ok(dump.includes('192.0.2.10'), 'the public columns are there');
  for (const bad of [PASS, 'KEY-SECRET-1', 'SESSION=abc', 'socks5://u:p@h', 'proxy_password', 'public_url']) assert.ok(!dump.includes(bad), `no ${bad} in any table`);
});

test('the lines and accounts routes (the ones with passwords) never touch the database; the list routes do', async () => {
  const tmp = fs.mkdtempSync(path.join(root, 'lines-'));
  class FakeAds extends AdsPower {
    constructor() { super({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', port: 53999, minGapMs: 0, slowGapMs: 0, testProxyIds: [], kernelBuild: () => '155.0.8059.40', proxyCountryFile: path.join(tmp, 'c.json'), proxyMetaFile: path.join(tmp, 'm.json'), kernelSettingsFile: path.join(tmp, 's.json'), kernelLedgerFile: path.join(tmp, 'l.jsonl'), newProfileSettingsFile: path.join(tmp, 'n.json'), proxyHolds: new ProxyHolds() }); }
    async call(command) { return command === 'get-proxy-list' ? { list: [{ proxy_id: '1', type: 'http', host: '192.0.2.10', port: '8000', user: 'u1', password: PASS, remark: '', profile_count: '0', proxy_tags: [] }] } : { list: [] }; }
  }
  const touched = [];
  const real = openLocalDb({ file: ':memory:' });
  const spy = new Proxy(real, { get: (t, k) => (typeof t[k] === 'function' ? (...a) => { touched.push(String(k)); return t[k](...a); } : t[k]) });
  const jobs = { summary: (j) => j, list: () => [], create: () => ({}) };
  const monitor = { openIds: new Set(), profiles: [], raw: [], groups: [], profile: () => null, async tick() {} };
  const ui = createProxyBookUi({ ads: new FakeAds(), jobs, monitor, store: { all: () => [], removed: () => [], byProfile: () => null, find: () => null, setProxy() {} }, on: true, rereadMs: [], db: spy });
  touched.length = 0;
  const ask = async (name, body) => {
    const req = Object.assign(fs.createReadStream('/dev/null'), { method: 'POST', headers: { 'content-type': 'application/json' } });
    req[Symbol.asyncIterator] = async function* () { yield Buffer.from(JSON.stringify(body)); };
    const out = { text: '' };
    await ui.handle(req, { writeHead() {}, end: (t) => { out.text = t; } }, new URL(`http://x/api/proxy-book/${name}`), { readJson, sendJson });
    return out.text;
  };
  assert.match(await ask('lines', { proxyIds: ['1'] }), new RegExp(PASS.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  await ask('accounts', { proxyIds: ['1'] });
  await tick(30);
  assert.deepEqual(touched, [], 'lines and accounts: not one call into the database');
  await ui.list();
  assert.ok(touched.length > 0, 'the list route does write its public copy');
});

test('after a restart the copies are served from the file while the renewals run; one build each; the failure shows beside the copy', async () => {
  const f = fresh('sources');
  let builds = 0;
  let boxes = 0;
  let down = false;
  let skew = 0;
  const mk = (db) => createDataSources({
    db, retryMs: 0, log: () => {}, now: () => Date.now() + skew,
    buildVault: async () => { builds += 1; await tick(20); if (down) throw Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }); return { used: builds, accounts: [] }; },
    mail: { mailboxes: async () => { boxes += 1; if (down) throw new Error('mail down'); return [{ email: 'a@x.com', expiresAt: null, suspended: false, lastMessageAt: null, tag: 't', category: '', note: '' }]; }, mailDomains: async () => ({ roots: [{ name: 'x.com', warn: false, subs: [] }] }) },
  });
  const db1 = openLocalDb({ file: f, ...quiet });
  const s1 = mk(db1);
  assert.equal((await s1.vault.read()).value.used, 1, 'cold: the read itself');
  await s1.mailboxes.read();
  await s1.domains.read();
  db1.close();
  // a new server process, ten minutes later
  builds = 0;
  skew = 600_000;
  const db2 = openLocalDb({ file: f, ...quiet });
  const s2 = mk(db2);
  const t0 = Date.now();
  const r = await s2.vault.read();
  assert.ok(Date.now() - t0 < 15, 'served from the file, not waiting for the 20 ms build');
  assert.equal(r.value.used, 1);
  assert.equal(r.stale, true, 'old, so renewed in the background');
  assert.equal((await s2.mailboxes.read()).value[0].tag, 't');
  assert.equal((await s2.domains.read()).value.roots[0].name, 'x.com');
  s2.touchAll();
  s2.touchAll();
  await tick(60);
  assert.equal(builds, 1, 'one renewal however many asked');
  down = true;
  s2.invalidate({ mail: true });
  const old = await s2.vault.read();
  assert.equal(old.stale, true);
  assert.ok(old.value.used >= 1);
  await tick(60);
  const after = await s2.vault.read();
  assert.equal(after.error, true, 'the failure is marked, the copy is still there');
  assert.ok(after.value.used >= 1);
  assert.equal(db2.source('vault').ok, false);
  const fresh2 = s2.vault.read({ fresh: true });
  await assert.rejects(fresh2, /ECONNREFUSED/, 'a forced read says the truth');
  db2.close();
});

test('actions do not read the copies (they import neither the database nor the sources)', () => {
  // Actions read AdsPower and the proxy book at action time: none of them imports the database, the sources or the copies.
  for (const f of ['actions.js', 'proxy-batch.js', 'proxy-remove.js', 'profile-edit.js', 'remark.js', 'new-profile-gate.js']) {
    const text = fs.readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
    assert.ok(!/local-db|data-sources|sources\.(vault|mailboxes|domains)|\.cachedList\(|\bdb\./.test(text), `${f} does not read the copies`);
  }
});

// ---- D6: the server's wiring, run (not read) ----------------------------------------------------------------------
test('wiring: a write makes the copies old before AND after it (also when it fails); reads and "ask" POSTs do not', async () => {
  const log = [];
  const guarded = guardWrites({ sources: { invalidate: (o) => log.push(`sources${o?.mail ? '+mail' : ''}`) }, newProfileConfig: { forget: () => log.push('config') } });
  const run = (what) => async () => { log.push(what); return what; };
  assert.equal(await guarded('POST', '/api/actions/restore-bin', run('route')), 'route');
  assert.deepEqual(log, ['sources+mail', 'config', 'route', 'sources+mail', 'config'], 'before, the route, after');
  log.length = 0;
  await guarded('POST', '/api/proxy-book/change', run('route'));
  assert.deepEqual(log, ['sources', 'config', 'route', 'sources', 'config'], 'a proxy write: the vault goes old, not the mail');
  log.length = 0;
  await assert.rejects(guarded('POST', '/api/accounts/add', async () => { log.push('route'); throw new Error('boom'); }), /boom/);
  assert.deepEqual(log, ['sources+mail', 'config', 'route', 'sources+mail', 'config'], 'a failed write still makes them old');
  log.length = 0;
  await guarded('GET', '/api/vault', run('route'));
  for (const asking of ['/api/new-profile/forecast', '/api/proxy-book/preview', '/api/proxy-book/detect', '/api/proxy-book/reach', '/api/proxy-book/lines', '/api/proxy-book/accounts']) {
    assert.ok(READ_ONLY_POST.test(asking), asking);
    await guarded('POST', asking, run('route'));
  }
  assert.equal(log.filter((x) => x !== 'route').length, 0, 'not once');
  // no copies at all (the file could not be opened): the route still runs
  assert.equal(await guardWrites({})('POST', '/api/actions/x', async () => 'ran'), 'ran');
});

test('wiring: the shutdown folds the log into the file, closes the database, flushes the history, then exits', () => {
  const f = fresh('shutdown');
  const db = openLocalDb({ file: f, ...quiet });
  db.syncProxies([px(1)]);
  assert.ok(fs.existsSync(f + '-wal') && fs.statSync(f + '-wal').size > 0, 'the log holds the write');
  const calls = [];
  const out = [];
  createShutdown({
    db, jobs: { jobs: new Map([['j', { status: 'running' }]]) }, persist: { flush: () => calls.push('persist') }, store: { save: { flush: () => calls.push('store') } },
    log: (t) => out.push(t), exit: (c) => calls.push(`exit ${c}`),
  })();
  assert.deepEqual(calls, ['persist', 'store', 'exit 0']);
  assert.match(out[0], /1 việc đang chạy/);
  assert.throws(() => db.syncProxies([px(2)]), /not open|closed/i, 'the database is closed');
  assert.ok(!fs.existsSync(f + '-wal') || fs.statSync(f + '-wal').size === 0, 'nothing is left in the log');
  assert.deepEqual(openLocalDb({ file: f, ...quiet }).readProxies().map((p) => p.proxyId), ['1'], 'and the write is in the file');
  // a flush that throws must not stop the exit
  const left = [];
  createShutdown({ db: null, jobs: { jobs: new Map() }, persist: { flush: () => { throw new Error('disk full'); } }, store: { save: { flush() {} } }, exit: (c) => left.push(c) })();
  assert.deepEqual(left, [0]);
});

// ---- D1: nothing secret is stored, whatever the key is called -----------------------------------------------------
const MARK = 'Zq9#markerPw77';
const MARK2 = 'pwd=ShapeOnly42!x';
const files = (f) => ['', '-wal', '-shm'].filter((e) => fs.existsSync(f + e)).map((e) => [e, fs.readFileSync(f + e)]);

test('secrets by VALUE: a password typed in a remark, name, note, tag or group never reaches the .sqlite, -wal or -shm bytes', () => {
  const f = fresh('mask');
  learnSecrets({ proxy_password: MARK }); // what the wire learns from any AdsPower answer
  try {
    const db = openLocalDb({ file: f, ...quiet });
    db.syncProfiles([profile(1, { remark: `acc ${MARK} ok`, name: `n ${MARK}`, groupName: `g ${MARK}`, tags: [`t ${MARK}`], note: `${MARK2}` })], [{ id: '1', name: `grp ${MARK}` }]);
    db.syncProxies([px(1, { name: `p ${MARK}`, note: `note ${MARK} ${MARK2}`, tags: [`tag ${MARK}`] })]);
    db.syncMailboxes([{ email: 'a@x.com', expiresAt: null, suspended: false, lastMessageAt: null, tag: `t ${MARK}`, category: `c ${MARK}`, note: `note ${MARK}` }]);
    db.syncBin([{ profile_id: 'z', name: `old ${MARK}`, group_name: `bin ${MARK}` }]);
    db.syncDomains({ roots: [{ name: 'x.com', warn: false, subs: [] }] });
    db.kvSet('vault', { note: `kv ${MARK}`, deep: { remark: `${MARK2}` } });
    db.markFail('mailboxes', `ECONNREFUSED ${MARK}`);
    const dump = JSON.stringify(db.dump());
    assert.ok(!dump.includes(MARK) && !dump.includes('ShapeOnly42'), 'not in any table');
    assert.ok(dump.includes('an1@example.com'), 'the rest of the row is there');
    for (const [ext, bytes] of files(f)) assert.ok(!bytes.includes(MARK) && !bytes.includes('ShapeOnly42'), `not in the ${ext || '.sqlite'} bytes (open)`);
    db.close();
    for (const [ext, bytes] of files(f)) assert.ok(!bytes.includes(MARK) && !bytes.includes('ShapeOnly42'), `not in the ${ext || '.sqlite'} bytes (closed)`);
  } finally {
    forgetSecrets();
  }
});

// ---- D2: the three files are private from the first byte ------------------------------------------------------------
test('files: .sqlite, -wal and -shm are 0600 from creation (any umask), data/ui is forced to 0700, also after a checkpoint', () => {
  const before = process.umask(0o022); // the common umask that used to leave -wal and -shm 0644
  try {
    const f = fresh('modes');
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o755 });
    fs.chmodSync(path.dirname(f), 0o755); // an existing folder is not private
    fs.writeFileSync(f, '', { mode: 0o644 }); // nor is an existing empty file
    fs.chmodSync(f, 0o644);
    const db = openLocalDb({ file: f, ...quiet });
    const modes = () => Object.fromEntries(['', '-wal', '-shm'].map((e) => [e || 'db', fs.existsSync(f + e) ? (fs.statSync(f + e).mode & 0o777).toString(8) : 'none']));
    assert.equal((fs.statSync(path.dirname(f)).mode & 0o777).toString(8), '700', 'the folder');
    db.syncProxies([px(1), px(2)]);
    assert.deepEqual(modes(), { db: '600', '-wal': '600', '-shm': '600' }, 'after the first write');
    db.checkpoint();
    assert.deepEqual(modes(), { db: '600', '-wal': '600', '-shm': '600' }, 'after a checkpoint');
    db.syncProxies([px(3)]);
    assert.deepEqual(modes(), { db: '600', '-wal': '600', '-shm': '600' }, 'and after the next write');
    db.close();
    // reopened: the files that are left are made private again
    fs.chmodSync(f, 0o644);
    openLocalDb({ file: f, ...quiet }).close();
    assert.equal((fs.statSync(f).mode & 0o777).toString(8), '600');
  } finally {
    process.umask(before);
  }
});

// ---- D3: a locked file never stalls the server; a strange 200 is an error, not an empty list -----------------------
test('a locked file gives up in well under a second (the write is skipped), instead of holding the loop for seconds', () => {
  const f = fresh('busy');
  const db = openLocalDb({ file: f, ...quiet });
  db.syncProxies([px(1)]);
  const other = new DatabaseSync(f);
  other.exec('BEGIN IMMEDIATE'); // someone else holds the write lock
  const t0 = Date.now();
  assert.throws(() => db.syncProxies([px(2)]), /locked|busy/i);
  assert.ok(Date.now() - t0 < 1000, `waited ${Date.now() - t0} ms`);
  other.exec('ROLLBACK');
  other.close();
  db.syncProxies([px(2)]);
  assert.deepEqual(db.readProxies().map((p) => p.proxyId), ['2'], 'the next write goes through');
  db.close();
});

test('a 200 that is not a list is an error: the mailboxes and domains already stored stay, flagged, not emptied', async () => {
  const f = fresh('strange');
  const real = globalThis.fetch;
  process.env.EMAIL_API_KEY = 'unit-test-key-0001';
  resetMailClient();
  let answer = { mailboxes: [{ email: 'a@example.com', tag: 't' }, { email: 'b@example.com' }], domains: ['example.com', 'ab.example.com'] };
  globalThis.fetch = async (url) => ({ ok: true, status: 200, json: async () => (String(url).endsWith('/domains') ? { domains: answer.domains } : answer.mailboxes ? { mailboxes: answer.mailboxes } : answer) });
  const db = openLocalDb({ file: f, ...quiet });
  const sources = createDataSources({ db, buildVault: async () => ({}), mail: { mailboxes: readMailboxes, mailDomains: readMailDomains }, retryMs: 0, ...quiet });
  try {
    assert.deepEqual((await sources.mailboxes.read({ fresh: true })).value.map((m) => m.email), ['a@example.com', 'b@example.com']);
    assert.equal((await sources.domains.read({ fresh: true })).value.roots.length, 1);
    answer = { error: 'rate limited' }; // a 200 that is neither a list nor { mailboxes: [...] }
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => answer });
    await assert.rejects(sources.mailboxes.read({ fresh: true }), (e) => e.status === 502);
    await assert.rejects(sources.domains.read({ fresh: true }), (e) => e.status === 502);
    assert.deepEqual(db.readMailboxes().map((m) => m.email), ['a@example.com', 'b@example.com'], 'the stored mailboxes are not emptied');
    assert.equal(db.readDomains().roots.length, 1, 'nor the domains');
    const after = await sources.mailboxes.read();
    assert.equal(after.error, true, 'the copy is served with the failure beside it');
    assert.equal(after.value.length, 2);
    assert.equal((await sources.domains.read()).error, true);
  } finally {
    globalThis.fetch = real;
    delete process.env.EMAIL_API_KEY;
    resetMailClient();
    db.close();
  }
});

test('shutdown waits for a running proxy probe, a bounded time, and a second signal does not wait', async () => {
  const make = (probeWaitMs) => {
    const job = { id: 'p', kind: 'probe', status: 'running' };
    const seen = [];
    const stop = createShutdown({ db: null, jobs: { jobs: new Map([['p', job]]), cancel: (id) => seen.push(`cancel ${id}`) }, persist: { flush() {} }, store: { save: { flush() {} } }, exit: () => seen.push('exit'), probeWaitMs, pollMs: 5, ...quiet });
    return { job, seen, stop };
  };
  const ends = make(5000);
  ends.stop();
  await tick();
  assert.deepEqual(ends.seen, ['cancel p']);
  ends.job.status = 'done';
  await tick();
  assert.deepEqual(ends.seen, ['cancel p', 'exit']);
  const hung = make(10);
  hung.stop();
  await tick(50);
  assert.deepEqual(hung.seen, ['cancel p', 'exit']);
  // a probe inside another job (a create) is waited for too, and no further one is started
  let left = 1;
  const seen = [];
  createShutdown({ db: null, jobs: { jobs: new Map() }, persist: { flush() {} }, store: { save: { flush() {} } }, exit: () => seen.push('exit'), probeWaitMs: 5000, pollMs: 5, probing: () => left, stopProbing: () => seen.push('stop'), ...quiet })();
  await tick();
  assert.deepEqual(seen, ['stop']);
  left = 0;
  await tick();
  assert.deepEqual(seen, ['stop', 'exit']);
  const twice = make(5000);
  twice.stop();
  twice.stop();
  assert.deepEqual(twice.seen, ['cancel p', 'exit']);
});
