// Saved proxies: add, name, tag, hand out, move a profile, groups — against a fake API. Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { AdsCliError, AdsPower, HOLD_MS, LIST_MAX, ProxyBookError, ProxyHolds, parseProxyLines } from './index.js';
import { digest, noteMoved, ofProxy } from './proxy-country.js';
import { runCli } from './runner.js';

// Every login below holds "zz": the scans look for nothing else.
const PROXIES = () => [
  { proxy_id: '1', type: 'http', host: 'gw.example', port: '8001', user: 'zzUSERalice', password: 'zzPASS1-9f8e', remark: 'first', profile_count: '1', related_profile_no: ['5'], proxy_tags: [] },
  { proxy_id: '2', type: 'http', host: 'gw.example', port: '8002', user: 'zzUSERbob', password: 'zzPASS2-7c6b', remark: '', profile_count: '0', proxy_tags: [] },
  { proxy_id: '3', type: 'socks5', host: 'gw.example', port: '8003', user: 'zzUSERcarol', password: 'zzPASS3-5a4d', remark: 'login zzUSERbob zzPASS2-7c6b', profile_count: '0', proxy_tags: ['eu', { name: 'fast' }, 'zzPASS3-5a4d'] },
  { proxy_id: '10', type: 'http', host: 'gw.example', port: '8010', user: 'zzUSERdan', password: 'zzPASS10-3e2f', remark: 'ten', profile_count: '0', proxy_tags: [] },
  { proxy_id: '16', type: 'http', host: 'test.example', port: '9016', user: 'zzUSERtest', password: 'zzPASS16-1b0a', remark: '', profile_count: '0', proxy_tags: [] },
];
const configOf = (p) => ({ proxy_host: p.host, proxy_port: p.port, proxy_user: p.user, proxy_password: p.password });
const profileOn = (id, proxy, ipCountry = 'vn') => ({ profile_id: id, name: `TEST-${id}`, ip_country: ipCountry, user_proxy_config: configOf(proxy) });

let ports = 41000;

/** No test asks the system's DNS: localhost-like names are this machine, every other name a public address. */
const resolveTest = (host) => (host === 'localhost' || host === 'inner.example' ? [{ address: '127.0.0.1', family: 4 }] : [{ address: '192.0.2.10', family: 4 }]);

class FakeAds extends AdsPower {
  calls = [];
  open = new Set();
  groups = [{ group_id: '7', group_name: 'Shops' }];
  constructor({ proxies = PROXIES(), profiles, countries = { 1: 'VN', 2: 'VN', 3: 'VN', 10: 'VN', 16: 'VN' }, fail = {}, wait = {}, createReply, holds = new ProxyHolds(), port = ports++ } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-book-'));
    super({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', port, minGapMs: 0, slowGapMs: 0, testProxyIds: ['16'], kernelBuild: () => '155.0.8059.40',
      proxyCountryFile: path.join(dir, 'proxy-country.json'), proxyMetaFile: path.join(dir, 'proxy-meta.json'),
      kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), newProfileSettingsFile: path.join(dir, 'n.json'),
      ...(holds ? { proxyHolds: holds } : {}), resolveHost: async (host) => resolveTest(host) });
    Object.assign(this, { dir, proxies, fail, wait, createReply });
    this.profiles = profiles ?? [profileOn('used', proxies[0])];
    this.measured(countries);
  }
  measured(countries) {
    const entries = Object.entries(countries).flatMap(([id, country]) => {
      const p = this.proxies.find((x) => x.proxy_id === id);
      return p ? [[id, { country, measuredAt: new Date().toISOString(), endpoint: digest(ofProxy(p)) }]] : [];
    });
    fs.writeFileSync(this.cfg.proxyCountryFile, JSON.stringify({ proxies: Object.fromEntries(entries) }));
  }
  async assertAccount(account) { return account; }
  async assertChromeKernelDownloaded() {}
  async call(command, params, options) {
    this.calls.push([command, structuredClone(params), options?.account]);
    await this.wait[command]?.shift();
    if (this.fail[command]) {
      const thrown = this.fail[command](params, this);
      if (thrown) throw thrown;
    }
    if (command === 'get-proxy-list') return { list: structuredClone(this.proxies) };
    if (command === 'get-browser-list') return { list: structuredClone(params.profile_id ? this.profiles.filter((p) => params.profile_id.includes(p.profile_id)) : this.profiles) };
    if (command === 'create-proxy') {
      const [body] = params;
      const proxy_id = String(100 + this.proxies.length);
      this.proxies.push({ proxy_id, ...body, remark: '', profile_count: '0' });
      return this.createReply ? this.createReply(proxy_id) : { proxy_id: [proxy_id] };
    }
    if (command === 'update-proxy') { const { proxy_id, ...rest } = params; Object.assign(this.proxies.find((p) => p.proxy_id === proxy_id), rest); return {}; }
    if (command === 'get-browser-active') return { status: this.open.has(params.profile_id) ? 'Active' : 'Inactive' };
    if (command === 'update-browser') {
      const profile = this.profiles.find((p) => p.profile_id === params.profile_id);
      if (params.proxyid) profile.user_proxy_config = configOf(this.proxies.find((p) => p.proxy_id === params.proxyid));
      return {};
    }
    if (command === 'create-browser') return { profile_id: 'made1', profile_no: '9' };
    if (command === 'get-group-list') return { list: structuredClone(this.groups) };
    if (command === 'create-group') { const group_id = String(20 + this.groups.length); this.groups.push({ group_id, group_name: params.group_name }); return { group_id }; }
    return {};
  }
  sent(command) { return this.calls.filter(([c]) => c === command).map(([, p]) => p); }
  files() { return fs.readdirSync(this.dir).map((f) => fs.readFileSync(path.join(this.dir, f), 'utf8')).join('\n'); }
}

const SECRET = /zz(user|pass|new)|9f8e|7c6b|5a4d|3e2f|1b0a/i;
/** listProxies items without the one login field they may carry (owner 2026-12-03). */
const noUser = (list) => list.map(({ user, ...rest }) => rest);
/** Nothing of a login in anything handed back, thrown (all of the error) or written. */
const clean = (ads, ...things) => {
  for (const thing of things) {
    assert.doesNotMatch(inspect(thing, { depth: 10, showHidden: false, breakLength: Infinity }), SECRET);
    assert.doesNotMatch(String(JSON.stringify(thing)), SECRET);
  }
  assert.doesNotMatch(ads.files(), SECRET);
};
const fails = async (promise, code) => {
  const err = await promise.then((v) => assert.fail(`expected ${code}, got ${JSON.stringify(v)}`), (e) => e);
  assert.ok(err instanceof ProxyBookError, inspect(err));
  assert.equal(err.code, code, err.message);
  return err;
};
const ids = (list) => list.map((p) => p.proxyId);
const noDetect = async () => assert.fail('nothing to detect');
/** An error the way the CLI throws it, repeating the parameters in every place it has. */
const echo = (command) => (params) => new AdsCliError(command, `invalid params ${JSON.stringify(params)}`, { stdout: `Executing command: ${command}, params: ${JSON.stringify(params)}` });

// ---- list ---------------------------------------------------------------------

test('listProxies: fields, numeric order, country, use, test mark; names and tags that hold a login are hidden', async () => {
  const ads = new FakeAds();
  const list = await ads.listProxies();
  assert.deepEqual(ids(list), ['1', '2', '3', '10', '16']);
  assert.deepEqual(list[0], { proxyId: '1', name: 'first', type: 'http', host: 'gw.example', port: '8001', country: 'VN', tags: [], note: '', appTags: [], usedBy: 1, test: false, profiles: [{ profileId: 'used', no: '', name: 'TEST-used' }], exitIp: null, user: 'zzUSERalice' });
  assert.deepEqual([list[2].name, list[2].tags, list[2].appTags], ['', ['eu', 'fast'], ['eu', 'fast']]);
  assert.equal(list[4].test, true);
  assert.ok(!ads.calls.some(([c]) => !c.startsWith('get-')));
  assert.equal(ads.sent('get-proxy-list').length, 1);
  clean(ads, noUser(list));
});

test('listProxies: the profiles on a proxy, by number; a name holding a login is blanked', async () => {
  const proxies = PROXIES();
  const on = (id, no, name, over = {}) => ({ ...profileOn(id, proxies[0]), profile_no: no, name, ...over });
  const other = on('elsewhere', '3', 'x');
  other.user_proxy_config = { ...other.user_proxy_config, proxy_user: 'zzUSERzed' }; // same gateway, another user
  const own = on('own', '30', 'pw Qd7#kLm9 note');
  own.user_proxy_config = { ...own.user_proxy_config, proxy_password: 'Qd7#kLm9' };
  const ads = new FakeAds({ proxies, profiles: [own, on('b', '10', 'shop zzPASS2-7c6b'), on('a', '2', ' shop A '), other] });
  const [first, second] = await ads.listProxies();
  assert.deepEqual(first.profiles, [{ profileId: 'a', no: '2', name: 'shop A' }, { profileId: 'b', no: '10', name: '' }, { profileId: 'own', no: '30', name: '' }]);
  assert.deepEqual(second.profiles, []);
  clean(ads, noUser([first, second]));
  assert.doesNotMatch(JSON.stringify(first), /Qd7#/);
});

test('listProxies: exitIp only when the recorded ips agree', async () => {
  const proxies = PROXIES();
  const ipOf = async (...ips) => {
    const ads = new FakeAds({ proxies, profiles: ips.map((ip, i) => ({ ...profileOn(`p${i}`, proxies[0]), ip })) });
    return (await ads.listProxies())[0].exitIp;
  };
  assert.equal(await ipOf('203.0.113.7', '', ' 203.0.113.7 ', undefined), '203.0.113.7');
  assert.equal(await ipOf('2001:db8::7'), '2001:db8::7');
  assert.equal(await ipOf('203.0.113.7', '203.0.113.8'), null);
  assert.equal(await ipOf('', ''), null);
  assert.equal(await ipOf(), null);
  assert.equal(await ipOf('zzPASS1-9f8e'), null, 'what is not an address is not handed on');
});

test('listProxies: a moved profile\'s old ip is no exit ip of the new proxy until it shows a new one', async () => {
  const proxies = PROXIES();
  const ads = mover({ proxies, profiles: [{ ...profileOn('used', proxies[0]), ip: '203.0.113.7' }] });
  await ads.changeProfileProxy('used', '2');
  let list = await ads.listProxies();
  assert.deepEqual([list[1].profiles.map((p) => p.profileId), list[1].exitIp], [['used'], null]);
  ads.profiles.push({ ...profileOn('twin', proxies[1]), ip: '198.51.100.4' });
  assert.equal((await ads.listProxies())[1].exitIp, '198.51.100.4', 'the stale one is left out, not counted as disagreeing');
  ads.profiles[0].ip = '198.51.100.4';
  ads.profiles.pop();
  list = await ads.listProxies();
  assert.equal(list[1].exitIp, '198.51.100.4');
  assert.equal(ads.sent('get-proxy-list').length, 4);
});

test('listProxies: appTags with no tag file; a damaged tag file is reported, never read as "no tags"', async () => {
  const ads = new FakeAds();
  assert.ok(!fs.existsSync(ads.cfg.proxyMetaFile));
  const list = await ads.listProxies();
  assert.deepEqual([list[2].appTags, list[2].tags, list[0].appTags], [['eu', 'fast'], ['eu', 'fast'], []]);
  assert.ok(!fs.existsSync(ads.cfg.proxyMetaFile), 'reading makes no file');
  fs.writeFileSync(ads.cfg.proxyMetaFile, 'not json');
  await fails(ads.listProxies(), 'PROXY_META_BROKEN');
  assert.equal(fs.readFileSync(ads.cfg.proxyMetaFile, 'utf8'), 'not json');
});

test('listProxies alone returns the user of a login; never a password, in any key', async () => {
  const proxies = PROXIES();
  delete proxies[1].user;
  proxies[3] = { ...proxies[3], user: 'sameAsPass-91', password: 'sameAsPass-91' };
  proxies[4] = { ...proxies[4], user: 'who zzPASS1-9f8e', password: 'other-pw-77' }; // a password typed into the user field
  const ads = new FakeAds({ proxies });
  const list = await ads.listProxies();
  assert.deepEqual(list.map((p) => p.user), ['zzUSERalice', null, 'zzUSERcarol', null, null]);
  assert.doesNotMatch(JSON.stringify(list), /zzPASS|9f8e|7c6b|5a4d|sameAsPass|other-pw/i);
  assert.ok(list.every((p) => !('password' in p) && !('pass' in p)));
  assert.deepEqual([list[2].name, list[2].tags], ['', ['eu', 'fast']], 'names and tags holding a login stay hidden');
  // a password written only into a profile is a password too
  const own = { ...profileOn('own', proxies[2]) };
  own.user_proxy_config = { ...own.user_proxy_config, proxy_password: 'zzUSERcarol' };
  assert.equal((await new FakeAds({ proxies, profiles: [own] }).listProxies())[2].user, null);
  // nowhere else: not a pick, not a file
  const picked = await ads.pickFreeProxies(1);
  assert.ok(!('user' in picked[0]));
  await ads.setProxyTags('3', ['vip']);
  clean(ads, picked, await ads.proxyTags());
});

test('names and tags: only a password hides or refuses; a user is shown there too', async () => {
  const proxies = PROXIES();
  proxies[2] = { ...proxies[2], remark: 'zzUSERcarol line', proxy_tags: ['zzUSERcarol', 'zzPASS3-5a4d'] };
  const ads = new FakeAds({ proxies, profiles: [{ ...profileOn('p', proxies[2]), name: 'shop zzUSERcarol' }] });
  await ads.renameProxy('2', 'zzUSERbob gateway');
  assert.deepEqual((await ads.setProxyTags('2', ['zzUSERbob', 'zzUSERalice'])).tags, ['zzUSERbob', 'zzUSERalice']);
  const list = await ads.listProxies();
  assert.deepEqual([list[1].name, list[1].tags], ['zzUSERbob gateway', ['zzUSERbob', 'zzUSERalice']]);
  assert.deepEqual([list[2].name, list[2].tags, list[2].appTags, list[2].profiles[0].name], ['zzUSERcarol line', ['zzUSERcarol'], ['zzUSERcarol'], 'shop zzUSERcarol']);
  assert.ok((await ads.proxyTags()).includes('zzUSERbob'));
  // a password is still refused and hidden
  await fails(ads.renameProxy('2', 'x zzPASS2-7c6b'), 'PROXY_SECRET_IN_TEXT');
  const err = await fails(ads.setProxyTags('2', ['zzPASS3-5a4d']), 'PROXY_SECRET_IN_TEXT');
  assert.match(err.message, /chứa mật khẩu/);
  // a password written only into a profile hides a proxy's name too
  const own = { ...profileOn('own', proxies[0]) };
  own.user_proxy_config = { ...own.user_proxy_config, proxy_password: 'Wq8!onlyHere' };
  const other = PROXIES();
  other[1].remark = 'note Wq8!onlyHere';
  assert.equal((await new FakeAds({ proxies: other, profiles: [own] }).listProxies())[1].name, '');
  ads.proxies[1].remark = 'pw zzPASS2-7c6b';
  assert.equal((await ads.listProxies())[1].name, '');
  assert.doesNotMatch(JSON.stringify(await ads.listProxies()), /zzPASS/);
});

test('listProxies: a login typed into the host field is cut off', async () => {
  const proxies = PROXIES();
  proxies[1].host = 'zzUSERbob:zzPASS2-7c6b@gw.example';
  const ads = new FakeAds({ proxies });
  const list = await ads.listProxies();
  assert.equal(list[1].host, 'gw.example');
  clean(ads, noUser(list));
});

test('usedBy: whichever record says most; an unreadable count counts as used', async () => {
  const proxies = PROXIES();
  Object.assign(proxies[1], { profile_count: '2' }); // AdsPower says 2, no profile listed
  Object.assign(proxies[2], { related_profile_no: ['8', '9', '11'] });
  Object.assign(proxies[3], { profile_count: 'many' });
  const ads = new FakeAds({ proxies, profiles: [profileOn('a', proxies[0]), profileOn('b', proxies[0]), profileOn('c', proxies[4])] });
  assert.deepEqual((await ads.listProxies()).map((p) => p.usedBy), [2, 2, 3, 1, 1]);
});

test('PROXY_READ_FAILED: a list that fails with the lists in its output hands none of it on', async () => {
  for (const command of ['get-proxy-list', 'get-browser-list']) {
    const ads = new FakeAds({ fail: { [command]: () => new AdsCliError(command, 'broke', { stdout: JSON.stringify(PROXIES()) }) } });
    const err = await fails(ads.listProxies(), 'PROXY_READ_FAILED');
    assert.doesNotMatch(err.message, /broke/);
    clean(ads, err, await fails(ads.pickFreeProxies(1), 'PROXY_READ_FAILED'), await fails(ads.changeProfileProxy('used', '2'), 'PROXY_READ_FAILED'));
  }
  // nothing the other side said is copied, only which known kind of failure
  for (const [thrown, kind] of [[new AdsCliError('x', 'bad zzPASS2-7c6b'), /AdsPower\.$/], [new AdsCliError('x', 'API Key mismatch zzUSERbob'), /API key/], [new AdsCliError('x', 'Too many request per second'), /quá nhanh/], [new AdsCliError('x', 'zz', { timedOut: true }), /quá thời gian/]]) {
    const one = new FakeAds({ fail: { 'get-proxy-list': () => thrown } });
    const err = await fails(one.listProxies(), 'PROXY_READ_FAILED');
    assert.match(err.message, kind);
    clean(one, err);
  }
  const ads = new FakeAds({ fail: { 'get-proxy-list': () => new AdsCliError('get-proxy-list', 'broke', { stdout: JSON.stringify(PROXIES()) }) } });
  for (const run of [() => ads.addProxies([]), () => ads.renameProxy('2', 'x'), () => ads.setProxyTags('2', []), () => ads.proxyTags()]) clean(ads, await fails(run(), 'PROXY_READ_FAILED'));
});

// ---- add ----------------------------------------------------------------------

test('addProxies: create-proxy per line, params as the CLI takes them; protocol detected when the line names none', async () => {
  const ads = new FakeAds();
  const asked = [];
  const out = await ads.addProxies(parseProxyLines('socks5://zzNEWu:zzNEWpw@new.example:1\nnew.example:2:zzNEWu:zzNEWpw\n\nnew.example:3'), {
    account: 'real', detect: async (host, port, ...more) => { asked.push([host, port, more.length]); return { type: 'http', error: null }; },
  });
  assert.deepEqual(out, [
    { line: 1, proxyId: '105', type: 'socks5', host: 'new.example', port: '1', existed: false },
    { line: 2, proxyId: '106', type: 'http', host: 'new.example', port: '2', existed: false },
    { line: 4, proxyId: '107', type: 'http', host: 'new.example', port: '3', existed: false },
  ]);
  assert.deepEqual(asked.sort(), [['new.example', '2', 0], ['new.example', '3', 0]], 'detection gets no login');
  assert.deepEqual(ads.sent('create-proxy'), [
    [{ type: 'socks5', host: 'new.example', port: '1', user: 'zzNEWu', password: 'zzNEWpw' }],
    [{ type: 'http', host: 'new.example', port: '2', user: 'zzNEWu', password: 'zzNEWpw' }],
    [{ type: 'http', host: 'new.example', port: '3' }],
  ]);
  assert.ok(ads.calls.filter(([c]) => c === 'create-proxy').every(([, , account]) => account === 'real'));
  clean(ads, out);
});

test('addProxies: nothing is saved twice; a new password of the same user is written into the saved one', async () => {
  const ads = new FakeAds();
  const out = await ads.addProxies(parseProxyLines([
    'GW.example:8002:zzUSERbob:zzNEWother', 'http://new.example:1', 'new.example:1', 'gw.example:8002:zzNEWsomeone:zzNEWpw',
  ].join('\n')), { detect: async () => ({ type: 'http', error: null }) });
  assert.deepEqual(out.map((r) => [r.proxyId, r.existed, r.updated ?? false]), [['2', true, true], ['105', false, false], ['105', true, false], ['106', false, false]]);
  assert.equal(ads.sent('create-proxy').length, 2, 'a second user of one host and port in one paste is another proxy (a gateway)');
  assert.deepEqual(ads.sent('update-proxy'), [{ proxy_id: '2', password: 'zzNEWother' }]);
  assert.equal(ads.proxies.find((p) => p.proxy_id === '2').password, 'zzNEWother');
  clean(ads, out);
});

test('addProxies: the one saved proxy of a host and port takes a new user and password; a line without a login changes nothing', async () => {
  const ads = new FakeAds();
  const out = await ads.addProxies(parseProxyLines('gw.example:8010:zzNEWuser:zzNEWpass\nhttp://gw.example:8003'), { detect: async () => ({ type: 'http', error: null }) });
  assert.deepEqual(out.map((r) => [r.proxyId, r.existed, r.updated ?? false]), [['10', true, true], ['3', true, false]]);
  assert.equal(ads.sent('create-proxy').length, 0);
  assert.deepEqual(ads.sent('update-proxy'), [{ proxy_id: '10', user: 'zzNEWuser', password: 'zzNEWpass' }]);
  const ten = ads.proxies.find((p) => p.proxy_id === '10');
  assert.deepEqual([ten.user, ten.password], ['zzNEWuser', 'zzNEWpass']);
  assert.equal(ads.proxies.find((p) => p.proxy_id === '3').password, 'zzPASS3-5a4d', 'no login on the line: the saved one stays');
  clean(ads, out);
});

test('addProxies: several saved proxies on one host and port and none of this user: a new one, none overwritten', async () => {
  const ads = new FakeAds({ proxies: [...PROXIES(), { proxy_id: '20', type: 'http', host: 'gw.example', port: '8010', user: 'zzUSERerin', password: 'zzPASS20-aa', remark: '', profile_count: '0', proxy_tags: [] }] });
  const out = await ads.addProxies(parseProxyLines('gw.example:8010:zzNEWuser:zzNEWpass'), { detect: async () => ({ type: 'http', error: null }) });
  assert.equal(out[0].existed, false);
  assert.equal(ads.sent('update-proxy').length, 0);
  clean(ads, out);
});

test('addProxies: an update AdsPower refuses is that line\'s error, without the password', async () => {
  const ads = new FakeAds({ fail: { 'update-proxy': () => new AdsCliError('update-proxy', 'no: zzNEWpass', { stdout: 'zzNEWpass' }) } });
  const out = await ads.addProxies(parseProxyLines('gw.example:8010:zzNEWuser:zzNEWpass\nhttp://new.example:1'), { detect: async () => ({ type: 'http', error: null }) });
  assert.equal(out[0].error.code, 'PROXY_UPDATE_FAILED');
  assert.doesNotMatch(out[0].error.message, /zzNEWpass/);
  assert.equal(out[1].existed, false, 'the other lines go on');
  assert.equal(ads.proxies.find((p) => p.proxy_id === '10').user, 'zzUSERdan');
  clean(ads, out);
});

test('addProxies: parse errors and detection errors stay per line, the others go on; nothing guessed', async () => {
  const ads = new FakeAds();
  const out = await ads.addProxies(parseProxyLines('broken\nsilent.example:1:zzNEWu:zzNEWpw\nhttp://new.example:2'), {
    detect: async () => ({ type: null, error: { code: 'PROXY_TYPE_UNKNOWN', message: 'không nhận ra' } }),
  });
  assert.deepEqual(out.map((r) => [r.line, r.error?.code ?? r.proxyId]), [[1, 'PROXY_LINE_FORMAT'], [2, 'PROXY_TYPE_UNKNOWN'], [3, '105']]);
  assert.equal(ads.sent('create-proxy').length, 1);
  clean(ads, out);
});

test('PROXY_ADDRESS_LOCAL: a line that names its protocol is checked too; nothing local is saved', async () => {
  const ads = new FakeAds();
  const text = ['socks5://127.0.0.1:1080', `http://new.example:${ads.cfg.port}`, 'http://localhost:80', 'http://zzNEWu:zzNEWpw@inner.example:443', 'socks5://[::7f00:1]:1', 'http://[64:ff9b::7f00:1]:1', 'http://169.254.169.254:80', 'http://10.1.2.3:80'].join('\n');
  const out = await ads.addProxies(parseProxyLines(text), { detect: noDetect });
  assert.deepEqual(out.map((r) => r.error?.code ?? r.host), [...Array(7).fill('PROXY_ADDRESS_LOCAL'), '10.1.2.3']);
  assert.equal(ads.sent('create-proxy').length, 1);
  clean(ads, out);
});

test('addProxies looks a name up once for the check and the detection; allowLocal is the way out for tests', async () => {
  const ads = new FakeAds();
  const asked = [];
  ads.resolveHost = async (host) => { asked.push(host); return [{ address: '127.0.0.1', family: 4 }]; };
  assert.equal((await ads.addProxies(parseProxyLines('http://once.example:1'), { detect: noDetect }))[0].error.code, 'PROXY_ADDRESS_LOCAL');
  const out = await ads.addProxies(parseProxyLines('http://127.0.0.1:1'), { detect: noDetect, allowLocal: true });
  assert.equal(out[0].existed, false);
  assert.deepEqual(asked, ['once.example']);
  asked.length = 0;
  ads.resolveHost = async (host) => { asked.push(host); return []; }; // resolves to nothing: no connection is tried
  assert.equal((await ads.addProxies(parseProxyLines('twice.example:1')))[0].error.code, 'PROXY_UNREACHABLE');
  assert.deepEqual(asked, ['twice.example'], 'the detection used the answer of the check');
});

test('PROXY_LIST_INVALID and PROXY_ITEM_INVALID', async () => {
  const ads = new FakeAds();
  await fails(ads.addProxies('gw:1'), 'PROXY_LIST_INVALID');
  const out = await ads.addProxies([
    { line: 1, proxy: { type: 'http', host: 'bad host', port: '1' } },
    { line: 2, proxy: { type: 'ssh', host: 'new.example', port: '1' } },
    { line: 3, proxy: { type: 'http', host: 'new.example', port: '1', pass: 'zzNEWpw' } },
    { line: 4 },
    { line: 5, proxy: { type: null, host: '2001:db8::1', port: 8080 } },
  ], { detect: async () => ({ type: 'socks5', error: null }) });
  assert.deepEqual(out.map((r) => r.error?.code ?? r.host), ['PROXY_ITEM_INVALID', 'PROXY_LINE_SCHEME', 'PROXY_ITEM_INVALID', 'PROXY_ITEM_INVALID', '2001:db8::1']);
  clean(ads, out);
});

test('PROXY_CREATE_FAILED: the CLI repeating the login never gets out', async () => {
  const ads = new FakeAds({ fail: { 'create-proxy': echo('create-proxy') } });
  const out = await ads.addProxies(parseProxyLines('http://zzNEWu:zzNEWpw@new.example:1'), { detect: noDetect });
  assert.equal(out[0].error.code, 'PROXY_CREATE_FAILED');
  clean(ads, out);
});

test('PROXY_CREATE_FAILED: a login said plainly, shortened or short is dropped; a harmless reason is kept', async () => {
  const say = async (text, line = 'http://zzNEWu:zzNEWpassword@new.example:1') => {
    const ads = new FakeAds({ fail: { 'create-proxy': () => new AdsCliError('create-proxy', text) } });
    const out = await ads.addProxies(parseProxyLines(line), { detect: noDetect });
    return out[0].error.message;
  };
  for (const text of ['bad password zzNEWpassword', 'bad password zzNEWpa...', 'user ZZNEWU unknown', 'saw zzPASS2-7c6b before']) {
    assert.doesNotMatch(await say(text), SECRET, text);
  }
  assert.doesNotMatch(await say('login q7 refused', 'http://q7:k9@new.example:1'), /q7|k9/);
  assert.match(await say('Proxy limit reached'), /Proxy limit reached/);
  const data = await say('refused {"detail":"abc"}');
  assert.match(data, /refused/);
  assert.doesNotMatch(data, /\{|abc/);
});

test('addProxies: an answer without an id is looked up in the list; no new proxy there is a failure', async () => {
  const found = new FakeAds({ createReply: () => 'Success' });
  assert.equal((await found.addProxies(parseProxyLines('http://new.example:1'), { detect: noDetect }))[0].proxyId, '105');
  const lost = new FakeAds();
  const real = lost.call.bind(lost);
  lost.call = async (command, ...rest) => (command === 'create-proxy' ? {} : real(command, ...rest));
  assert.equal((await lost.addProxies(parseProxyLines('http://new.example:1'), { detect: noDetect }))[0].error.code, 'PROXY_CREATE_FAILED');
});

test('a failed command keeps none of its output on the error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-cli-'));
  const cliPath = path.join(dir, 'fake-cli.js');
  fs.writeFileSync(cliPath, "process.stdout.write('{\"list\":[{\"password\":\"zzPASS2-7c6b\"'); process.stderr.write('broke');");
  const err = await runCli({ cliPath, port: 1, apiKey: 'k', timeoutMs: 20_000 }, 'get-proxy-list').then(() => assert.fail('should fail'), (e) => e);
  assert.equal(err.apiMessage, 'broke');
  assert.doesNotMatch(inspect(err, { depth: 10 }), SECRET);
});

test('addProxies: two calls at once create a proxy once, also through two objects of one process', async () => {
  for (const twice of [false, true]) {
    const first = new FakeAds();
    const second = twice ? new FakeAds({ proxies: first.proxies, port: first.cfg.port }) : first;
    const line = () => parseProxyLines('http://zzNEWu:zzNEWpw@new.example:1');
    const [a, b] = await Promise.all([first.addProxies(line()), second.addProxies(line())]);
    assert.deepEqual([a[0].existed, b[0].existed, a[0].proxyId === b[0].proxyId], [false, true, true]);
    assert.equal(first.sent('create-proxy').length + (twice ? second.sent('create-proxy').length : 0), 1);
  }
});

test('addProxies: a call that fails does not hold up the next', async () => {
  const ads = new FakeAds({ fail: { 'get-proxy-list': () => new AdsCliError('get-proxy-list', 'down') } });
  await fails(ads.addProxies(parseProxyLines('http://new.example:1')), 'PROXY_READ_FAILED');
  delete ads.fail['get-proxy-list'];
  assert.equal((await ads.addProxies(parseProxyLines('http://new.example:1')))[0].existed, false);
});

test('addProxies with its own detection refuses this machine and the Local API port, and creates nothing', async () => {
  const ads = new FakeAds();
  const out = await ads.addProxies(parseProxyLines(`localhost:80\n10.1.2.3:${ads.cfg.port}`));
  assert.deepEqual(out.map((r) => r.error.code), ['PROXY_ADDRESS_LOCAL', 'PROXY_ADDRESS_LOCAL']);
  assert.equal(ads.sent('create-proxy').length, 0);
});

test('PROXY_LIST_TOO_LONG: nothing is read or created', async () => {
  const ads = new FakeAds();
  const lines = (n) => Array.from({ length: n }, (_, i) => ({ line: i + 1, error: { code: 'PROXY_LINE_FORMAT', message: 'x' } }));
  assert.equal(LIST_MAX, 200);
  await fails(ads.addProxies(lines(201)), 'PROXY_LIST_TOO_LONG');
  assert.equal(ads.calls.length, 0);
  assert.equal((await ads.addProxies(lines(200))).length, 200);
});

test('a slow protocol detection holds up no other add', async () => {
  const ads = new FakeAds();
  let go;
  const waiting = new Promise((r) => { go = r; });
  const slow = ads.addProxies(parseProxyLines('slow.example:1'), { detect: async () => { await waiting; return { type: 'http', error: null }; } });
  const quick = await Promise.race([ads.addProxies(parseProxyLines('http://quick.example:2')), new Promise((r) => setTimeout(r, 1000, 'blocked'))]);
  assert.equal(quick[0]?.existed, false);
  go();
  assert.equal((await slow)[0].existed, false);
});

test('detection runs a few hosts at a time', async () => {
  const ads = new FakeAds();
  let now = 0;
  let most = 0;
  const detect = async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 15)); now -= 1; return { type: 'http', error: null }; };
  const out = await ads.addProxies(parseProxyLines(Array.from({ length: 30 }, (_, i) => `h${i}.example:1`).join('\n')), { detect });
  assert.equal(out.filter((r) => r.existed === false).length, 30);
  assert.equal(most, 10);
});

test('PROXY_NOT_CHECKED: the time for the hosts runs out; what was not checked is not saved', async () => {
  const ads = new FakeAds();
  ads.resolveHost = async (host) => (host === 'hang.example' ? new Promise(() => {}) : resolveTest(host));
  const started = Date.now();
  const out = await ads.addProxies(parseProxyLines('http://fast.example:1\nhttp://hang.example:2\nstuck.example:3'), {
    budgetMs: 200, detect: () => new Promise(() => {}),
  });
  assert.ok(Date.now() - started < 3000);
  assert.deepEqual(out.map((r) => r.error?.code ?? r.host), ['fast.example', 'PROXY_NOT_CHECKED', 'PROXY_NOT_CHECKED']);
  assert.equal(ads.sent('create-proxy').length, 1);
  const none = new FakeAds();
  assert.equal((await none.addProxies(parseProxyLines('http://late.example:1'), { budgetMs: 0 }))[0].error.code, 'PROXY_NOT_CHECKED');
  assert.equal(none.sent('create-proxy').length, 0);
});

test('PROXY_NOT_CHECKED: a proxy that was saved when the hosts were checked and is gone at the save', async () => {
  const ads = new FakeAds();
  let reads = 0;
  ads.fail['get-proxy-list'] = () => { if (++reads === 2) ads.proxies = ads.proxies.filter((p) => p.proxy_id !== '2'); return null; };
  const out = await ads.addProxies(parseProxyLines('http://gw.example:8002:zzUSERbob:zzNEWpw'));
  assert.equal(out[0].error.code, 'PROXY_NOT_CHECKED');
  assert.equal(ads.sent('create-proxy').length, 0);
});

test('addProxies: a failure inside the turn does not hold up the next', async () => {
  const ads = new FakeAds();
  let reads = 0;
  ads.fail['get-proxy-list'] = () => (++reads === 2 ? new AdsCliError('get-proxy-list', 'down') : null);
  await fails(ads.addProxies(parseProxyLines('http://new.example:1')), 'PROXY_READ_FAILED');
  assert.equal((await ads.addProxies(parseProxyLines('http://new.example:1')))[0].existed, false);
});

test('only HTTP and SOCKS5: another kind is refused when added, and a saved one is listed but not handed out', async () => {
  const proxies = PROXIES();
  proxies[1].type = 'https';
  proxies[3].type = 'ssh';
  proxies[2].type = 'SOCKS5';
  const ads = new FakeAds({ proxies });
  const out = await ads.addProxies([{ line: 4, proxy: { type: 'https', host: 'new.example', port: '1' } }], { detect: noDetect });
  assert.deepEqual(out, [{ line: 4, error: { code: 'PROXY_LINE_SCHEME', message: 'Dòng 4: chỉ nhận HTTP và SOCKS5.' } }]);
  assert.equal(ads.sent('create-proxy').length, 0);
  assert.deepEqual((await ads.listProxies()).map((p) => p.type), ['http', 'https', 'SOCKS5', 'ssh', 'http']);
  const err = await fails(ads.pickFreeProxies(2), 'PROXY_FREE_SHORT');
  assert.deepEqual([err.free, err.otherType, err.unmeasured, err.noLanguage], [1, 2, 0, 0]);
  assert.match(err.message, /2 proxy không phải HTTP, SOCKS5/);
  assert.deepEqual(ids(await ads.pickFreeProxies(1)), ['3']);
  // moving to one by hand stays possible
  assert.deepEqual(await ads.changeProfileProxy('used', '2'), { changed: true });
});

// ---- name and tags ------------------------------------------------------------

test('renameProxy sends the remark alone; "" clears', async () => {
  const ads = new FakeAds();
  assert.deepEqual(await ads.renameProxy(2, '  Hà Nội 1  '), { proxyId: '2', name: 'Hà Nội 1' });
  await ads.renameProxy('2', '');
  assert.deepEqual(ads.sent('update-proxy'), [{ proxy_id: '2', remark: 'Hà Nội 1' }, { proxy_id: '2', remark: '' }]);
});

test('PROXY_NAME_INVALID, PROXY_NOT_FOUND, PROXY_SECRET_IN_TEXT: nothing is written', async () => {
  const ads = new FakeAds();
  const errors = [
    await fails(ads.renameProxy('2', 'x'.repeat(101)), 'PROXY_NAME_INVALID'),
    await fails(ads.renameProxy('2', 'a\nb'), 'PROXY_NAME_INVALID'),
    await fails(ads.renameProxy('2', undefined), 'PROXY_NAME_INVALID'),
    await fails(ads.renameProxy('99', 'x'), 'PROXY_NOT_FOUND'),
    await fails(ads.renameProxy('2', 'my zzpass10-3E2F'), 'PROXY_SECRET_IN_TEXT'),
    await fails(ads.setProxyTags('2', ['zzPASS1-9f8e']), 'PROXY_SECRET_IN_TEXT'),
    await fails(ads.setProxyTags('99', ['a']), 'PROXY_NOT_FOUND'),
  ];
  assert.equal(ads.sent('update-proxy').length, 0);
  assert.ok(!fs.existsSync(ads.cfg.proxyMetaFile));
  clean(ads, errors);
});

test('PROXY_UPDATE_FAILED: rewritten, without the CLI error or its output', async () => {
  const ads = new FakeAds({ fail: { 'update-proxy': () => new AdsCliError('update-proxy', 'no: zzPASS2-7c6b', { stdout: 'zzPASS2-7c6b' }) } });
  clean(ads, await fails(ads.renameProxy('2', 'x'), 'PROXY_UPDATE_FAILED'));
});

test('tags: replaced per proxy, merged with AdsPower\'s, kept only while the endpoint is the same', async () => {
  const ads = new FakeAds();
  assert.deepEqual(await ads.setProxyTags('3', [' vip ', 'vip', 'eu']), { proxyId: '3', tags: ['vip', 'eu', 'fast'] });
  assert.deepEqual((await ads.listProxies())[2].appTags, ['eu', 'fast'], "the person's tags are not AdsPower's");
  await ads.setProxyTags('2', ['vip']);
  assert.deepEqual(await ads.proxyTags(), ['eu', 'fast', 'vip']);
  const file = JSON.parse(fs.readFileSync(ads.cfg.proxyMetaFile, 'utf8'));
  assert.deepEqual(Object.keys(file.proxies).sort(), ['2', '3']);
  assert.match(file.proxies['2'].endpoint, /^[0-9a-f]{64}$/);
  clean(ads, file);
  ads.proxies[1].port = '9999'; // proxy 2 now points elsewhere
  assert.deepEqual((await ads.listProxies())[1].tags, []);
  await ads.setProxyTags('3', []);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(ads.cfg.proxyMetaFile, 'utf8')).proxies), ['2']);
  assert.ok(!fs.existsSync(`${ads.cfg.proxyMetaFile}.lock`));
});

test('tags written side by side all land', async () => {
  const ads = new FakeAds();
  await Promise.all(['1', '2', '3', '10'].map((id) => ads.setProxyTags(id, [`t${id}`])));
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(ads.cfg.proxyMetaFile, 'utf8')).proxies).sort(), ['1', '10', '2', '3']);
});

test('tags wait for another process that holds the lock', async () => {
  const ads = new FakeAds();
  fs.writeFileSync(`${ads.cfg.proxyMetaFile}.lock`, 'someone');
  const writing = ads.setProxyTags('2', ['a']);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!fs.existsSync(ads.cfg.proxyMetaFile));
  fs.rmSync(`${ads.cfg.proxyMetaFile}.lock`);
  assert.deepEqual((await writing).tags, ['a']);
});

test('PROXY_META_BROKEN / PROXY_META_UNWRITABLE: unreadable or unwritable, without the full path', async () => {
  const unreadable = new FakeAds();
  fs.mkdirSync(unreadable.cfg.proxyMetaFile);
  const a = await fails(unreadable.listProxies(), 'PROXY_META_BROKEN');
  const unwritable = new FakeAds();
  fs.mkdirSync(`${unwritable.cfg.proxyMetaFile}.${process.pid}.tmp`);
  const b = await fails(unwritable.setProxyTags('2', ['a']), 'PROXY_META_UNWRITABLE');
  for (const [err, ads] of [[a, unreadable], [b, unwritable]]) {
    assert.match(err.message, /data\/proxy-meta\.json/);
    assert.ok(!inspect(err).includes(ads.dir));
  }
  assert.ok(!fs.existsSync(`${unwritable.cfg.proxyMetaFile}.lock`));
});

test('usedBy: no count and no related numbers from AdsPower, and none listed, counts as used', async () => {
  const proxies = PROXIES();
  delete proxies[1].profile_count; // nothing at all
  delete proxies[2].profile_count; proxies[2].related_profile_no = []; // AdsPower does say: none
  proxies[3].profile_count = ''; proxies[3].related_profile_no = null;
  const ads = new FakeAds({ proxies });
  assert.deepEqual((await ads.listProxies()).map((p) => p.usedBy), [1, 1, 0, 1, 0]);
  assert.deepEqual(ids(await ads.pickFreeProxies(1)), ['3']);
  await fails(ads.changeProfileProxy('used', '2'), 'PROXY_IN_USE');
});

test('usedBy: when no proxy of the list carries the use fields, the profile list alone judges, with one warning', async (t) => {
  const proxies = PROXIES().map(({ profile_count: _c, related_profile_no: _r, ...p }) => p);
  const warn = t.mock.method(console, 'warn', () => {});
  const ads = new FakeAds({ proxies });
  assert.deepEqual((await ads.listProxies()).map((p) => p.usedBy), [1, 0, 0, 0, 0]);
  assert.deepEqual(ids(await ads.pickFreeProxies(1)), ['2']);
  assert.deepEqual(await ads.changeProfileProxy('used', '3'), { changed: true });
  assert.equal(warn.mock.callCount(), 1);
  assert.doesNotMatch(String(warn.mock.calls[0].arguments[0]), SECRET);
});

test('usedBy: related numbers on one proxy are enough for the list to carry the fields', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const proxies = PROXIES().map(({ profile_count: _c, related_profile_no: _r, ...p }) => p);
  proxies[4].related_profile_no = [];
  assert.deepEqual((await new FakeAds({ proxies }).listProxies()).map((p) => p.usedBy), [1, 1, 1, 1, 0]);
  assert.equal(warn.mock.callCount(), 0);
});

test('PROXY_TAG_INVALID', async () => {
  const ads = new FakeAds();
  for (const bad of ['vip', [''], ['x'.repeat(31)], Array.from({ length: 11 }, (_, i) => `t${i}`), [1], ['a\tb']]) await fails(ads.setProxyTags('2', bad), 'PROXY_TAG_INVALID');
  await ads.setProxyTags('2', Array.from({ length: 10 }, (_, i) => `${i}`.padEnd(30, 'x')));
});

test('PROXY_META_BROKEN: a damaged tag file is reported and never overwritten', async () => {
  const ads = new FakeAds();
  fs.writeFileSync(ads.cfg.proxyMetaFile, '{"proxies":');
  for (const err of [await fails(ads.setProxyTags('2', ['a']), 'PROXY_META_BROKEN'), await fails(ads.listProxies(), 'PROXY_META_BROKEN')]) {
    assert.match(err.message, /data\/proxy-meta\.json/);
    assert.ok(!inspect(err).includes(ads.dir), 'no full path');
  }
  assert.equal(fs.readFileSync(ads.cfg.proxyMetaFile, 'utf8'), '{"proxies":');
});

// ---- handing out --------------------------------------------------------------

test('pickFreeProxies: unused and measured, lowest id first; test proxies only when asked', async () => {
  const ads = new FakeAds({ countries: { 1: 'VN', 2: 'VN', 10: 'VN', 16: 'VN' } });
  const picked = await ads.pickFreeProxies(2);
  assert.deepEqual(ids(picked), ['2', '10']);
  assert.deepEqual(ids(await ads.pickFreeProxies(1, { test: true })), ['16']);
  assert.ok(!ads.calls.some(([c]) => !c.startsWith('get-')));
  clean(ads, picked);
});

test('pickFreeProxies: exclude, tag, a country without a language table', async () => {
  const ads = new FakeAds({ countries: { 2: 'VN', 3: 'ZZ', 10: 'VN' } });
  await ads.setProxyTags('10', ['vip']);
  assert.deepEqual(ids(await ads.pickFreeProxies(1, { tag: 'vip' })), ['10']);
  ads.releaseProxies(['10']);
  assert.deepEqual(ids(await ads.pickFreeProxies(1, { exclude: [2] })), ['10']);
  const err = await fails(ads.pickFreeProxies(2), 'PROXY_FREE_SHORT');
  assert.deepEqual([err.need, err.free, err.short, err.unmeasured, err.noLanguage], [2, 1, 1, 0, 1]);
  assert.match(err.message, /1 proxy ở nước chưa có ngôn ngữ/);
  assert.doesNotMatch(err.message, /chưa đo nước/);
});

test('pickFreeProxies: one of two saved entries of an endpoint; none when its twin is in use or excluded', async () => {
  const proxies = PROXIES();
  proxies.push({ ...proxies[1], proxy_id: '20' }, { ...proxies[0], proxy_id: '21', profile_count: '0', related_profile_no: [] });
  const countries = { 2: 'VN', 20: 'VN', 21: 'VN' };
  const ads = new FakeAds({ proxies, countries });
  assert.equal((await fails(ads.pickFreeProxies(2), 'PROXY_FREE_SHORT')).free, 1);
  assert.deepEqual(ids(await ads.pickFreeProxies(1)), ['2']);
  assert.equal((await fails(ads.pickFreeProxies(1), 'PROXY_FREE_SHORT')).free, 0, 'the twin of a held proxy');
  await fails(new FakeAds({ proxies, countries }).pickFreeProxies(1, { exclude: ['2'] }), 'PROXY_FREE_SHORT');
});

test('PROXY_FREE_SHORT counts as unmeasured only what could be handed out after a measurement', async () => {
  const ads = new FakeAds({ countries: { 2: 'VN' }, profiles: [profileOn('used', PROXIES()[0], '')] }); // 1 is in use, 3 excluded here, 10 could be measured
  const err = await fails(ads.pickFreeProxies(2, { exclude: ['3'] }), 'PROXY_FREE_SHORT');
  assert.deepEqual([err.unmeasured, err.noLanguage], [1, 0]);
  assert.match(err.message, /1 proxy chưa đo nước/);
});

test('PROXY_FREE_SHORT holds nothing; PROXY_COUNT_INVALID', async () => {
  const ads = new FakeAds();
  const err = await fails(ads.pickFreeProxies(4), 'PROXY_FREE_SHORT');
  assert.deepEqual([err.need, err.free, err.short], [4, 3, 1]);
  assert.deepEqual(ids(await ads.pickFreeProxies(3)), ['2', '3', '10']);
  for (const n of [0, -1, 1.5, '2', undefined]) await fails(ads.pickFreeProxies(n), 'PROXY_COUNT_INVALID');
  clean(ads, err);
});

test('two picks at once never share a proxy; releaseProxies gives it back', async () => {
  const ads = new FakeAds();
  const [a, b] = await Promise.all([ads.pickFreeProxies(1), ads.pickFreeProxies(2)]);
  assert.deepEqual([...ids(a), ...ids(b)].sort(), ['10', '2', '3']);
  await fails(ads.pickFreeProxies(1), 'PROXY_FREE_SHORT');
  ads.releaseProxies(ids(a));
  assert.deepEqual(ids(await ads.pickFreeProxies(1)), ids(a));
});

test('a hold released while another pick is still reading its lists still counts for that pick', async () => {
  const ads = new FakeAds();
  assert.deepEqual(ids(await ads.pickFreeProxies(1)), ['2']);
  let go;
  ads.wait['get-browser-list'] = [new Promise((r) => { go = r; })];
  const slow = ads.pickFreeProxies(1);
  await new Promise((r) => setImmediate(r));
  ads.releaseProxies(['2']); // the profile got made after `slow` had asked
  go();
  assert.deepEqual(ids(await slow), ['3']);
  assert.deepEqual(ids(await ads.pickFreeProxies(1)), ['2']);
});

test('a hold ends after 15 minutes', async (t) => {
  const ads = new FakeAds();
  const start = Date.now();
  await ads.pickFreeProxies(3);
  t.mock.method(Date, 'now', () => start + HOLD_MS - 1000);
  await fails(ads.pickFreeProxies(1), 'PROXY_FREE_SHORT');
  t.mock.method(Date, 'now', () => start + HOLD_MS + 60_000);
  assert.equal((await ads.pickFreeProxies(3)).length, 3);
});

test('one program, two AdsPower objects: the picks are shared by default', async () => {
  const port = 40999;
  const a = new FakeAds({ holds: null, port });
  const b = new FakeAds({ holds: null, port });
  assert.deepEqual(ids(await a.pickFreeProxies(1)), ['2']);
  assert.deepEqual(ids(await b.pickFreeProxies(1)), ['3']);
  a.releaseProxies(['2', '3']);
});

test('createProfile ends the hold of its proxy, whether it succeeds or not', async () => {
  const ads = new FakeAds();
  const make = (proxyid) => ads.createProfile({ name: 'TEST-x', proxyid, fingerprint_config: { browser_kernel_config: { version: '155' } } });
  await ads.pickFreeProxies(3);
  await make('3');
  assert.deepEqual(ids(await ads.pickFreeProxies(1)), ['3']);
  ads.fail['create-browser'] = () => new Error('no slot');
  await assert.rejects(make('10'), /no slot/);
  assert.deepEqual(ids(await ads.pickFreeProxies(1)), ['10']);
  await fails(ads.pickFreeProxies(1), 'PROXY_FREE_SHORT');
});

// ---- changing a profile's proxy ------------------------------------------------

const mover = (options = {}) => new FakeAds(options);
const unwritten = (ads) => assert.equal(ads.sent('update-browser').length, 0);

test('changeProfileProxy: proxyid alone is written, with the account asked for; no fingerprint', async () => {
  const ads = mover();
  assert.deepEqual(await ads.changeProfileProxy('used', 2, { account: 'test' }), { changed: true });
  assert.deepEqual(ads.sent('update-browser'), [{ proxyid: '2', profile_id: 'used' }]);
  assert.ok(ads.calls.filter(([c]) => c !== 'get-group-list').every(([, , account]) => account === 'test'));
  assert.equal((await ads.listProxies())[1].usedBy, 1);
});

test('changeProfileProxy: already on it -> nothing written', async () => {
  const ads = mover();
  assert.deepEqual(await ads.changeProfileProxy('used', '1'), { changed: false });
  unwritten(ads);
});

test('changeProfileProxy: another country only warns until accepted', async () => {
  const ads = mover({ countries: { 1: 'VN', 2: 'US' } });
  assert.deepEqual(await ads.changeProfileProxy('used', '2'), { changed: false, warning: { from: 'VN', to: 'US' } });
  unwritten(ads);
  assert.deepEqual(await ads.changeProfileProxy('used', '2', { acceptCountryChange: 'yes' }), { changed: false, warning: { from: 'VN', to: 'US' } });
  assert.deepEqual(await ads.changeProfileProxy('used', '2', { acceptCountryChange: true }), { changed: true, warning: { from: 'VN', to: 'US' } });
  assert.equal(ads.sent('update-browser').length, 1);
});

test('changeProfileProxy: a profile whose country cannot be told, or whose records disagree, is warned too', async () => {
  const blank = mover({ profiles: [{ profile_id: 'used', user_proxy_config: { proxy_soft: 'no_proxy' }, ip_country: '' }] });
  assert.deepEqual(await blank.changeProfileProxy('used', '2'), { changed: false, warning: { from: null, to: 'VN' } });
  const proxies = PROXIES();
  const split = mover({ proxies, profiles: [profileOn('used', proxies[0], 'jp')] });
  assert.deepEqual(await split.changeProfileProxy('used', '2'), { changed: false, warning: { from: 'JP', to: 'VN' } });
  unwritten(blank);
  unwritten(split);
});

test('PROFILE_NOT_FOUND, PROXY_NOT_FOUND', async () => {
  const ads = mover();
  await fails(ads.changeProfileProxy('nobody', '2'), 'PROFILE_NOT_FOUND');
  await fails(ads.changeProfileProxy('used', '99'), 'PROXY_NOT_FOUND');
  unwritten(ads);
});

test('PROFILE_OPEN: open, a status that cannot be read, or opened while being checked', async () => {
  const ads = mover();
  ads.open.add('used');
  clean(ads, await fails(ads.changeProfileProxy('used', '2'), 'PROFILE_OPEN'));
  const odd = mover();
  const real = odd.call.bind(odd);
  odd.call = async (command, ...rest) => (command === 'get-browser-active' ? {} : real(command, ...rest));
  await fails(odd.changeProfileProxy('used', '2'), 'PROFILE_OPEN');
  let asked = 0;
  const late = mover({ fail: { 'get-browser-active': (params, self) => { if (++asked === 2) self.open.add('used'); return null; } } });
  await fails(late.changeProfileProxy('used', '2'), 'PROFILE_OPEN');
  unwritten(ads);
  unwritten(odd);
  unwritten(late);
  assert.equal((await late.pickFreeProxies(3)).length, 3, 'the refused change holds nothing');
});

test('PROXY_IN_USE: another profile on it, AdsPower counts one, or it is held by a pick', async () => {
  const proxies = PROXIES();
  const listed = mover({ proxies, profiles: [profileOn('used', proxies[0]), profileOn('other', proxies[1])] });
  await fails(listed.changeProfileProxy('used', '2'), 'PROXY_IN_USE');
  const counted = PROXIES();
  counted[1].profile_count = '1';
  const ads = mover({ proxies: counted });
  await fails(ads.changeProfileProxy('used', '2'), 'PROXY_IN_USE');
  const held = mover();
  await held.pickFreeProxies(1);
  await fails(held.changeProfileProxy('used', '2'), 'PROXY_IN_USE');
  unwritten(listed);
  unwritten(ads);
  unwritten(held);
});

test('mayShare: the caller lets a profile join the profiles on a proxy; without its yes, PROXY_IN_USE', async () => {
  const proxies = PROXIES();
  const asked = [];
  const yes = (id, others) => { asked.push([id, others]); return true; };
  const ads = mover({ proxies, profiles: [profileOn('used', proxies[0]), profileOn('other', proxies[1])] });
  assert.equal((await ads.changeProfileProxy('used', '2', { mayShare: yes })).changed, true);
  assert.deepEqual(asked, [['used', ['other']]]);
  assert.equal(ads.sent('update-browser').length, 1);
  const no = mover({ proxies: PROXIES(), profiles: [profileOn('used', proxies[0]), profileOn('other', proxies[1])] });
  await fails(no.changeProfileProxy('used', '2', { mayShare: () => false }), 'PROXY_IN_USE');
  unwritten(no);
});

test('mayShare: AdsPower counts a user the list does not name -> moved with a yes, PROXY_IN_USE without', async () => {
  const proxies = PROXIES();
  proxies[1].profile_count = '2'; // one listed profile ('other'), two users
  const profiles = () => [profileOn('used', proxies[0]), profileOn('other', proxies[1])];
  const ads = mover({ proxies, profiles: profiles() });
  assert.equal((await ads.changeProfileProxy('used', '2', { mayShare: () => true })).changed, true);
  assert.equal(ads.sent('update-browser').length, 1);
  const without = mover({ proxies, profiles: profiles() });
  await fails(without.changeProfileProxy('used', '2'), 'PROXY_IN_USE');
  unwritten(without);
  const unlisted = PROXIES();
  unlisted[1].profile_count = '1'; // no listed profile at all
  const alone = mover({ proxies: unlisted });
  assert.equal((await alone.changeProfileProxy('used', '2', { mayShare: () => true })).changed, true);
});

test('mayShare: a held proxy is joined with a yes, and the hold stays with whoever took it', async () => {
  const ads = mover();
  assert.deepEqual(ids(await ads.pickFreeProxies(1)), ['2']);
  await fails(ads.changeProfileProxy('used', '2', { mayShare: () => false }), 'PROXY_IN_USE');
  unwritten(ads);
  assert.equal((await ads.changeProfileProxy('used', '2', { mayShare: () => true })).changed, true);
  assert.equal((await ads.changeProfileProxy('used', '3')).changed, true); // off it again: only the pick's hold is left on 2
  await fails(ads.changeProfileProxy('used', '2'), 'PROXY_IN_USE');
});

test('two changes to one proxy at once: one wins', async () => {
  const proxies = PROXIES();
  const ads = mover({ proxies, profiles: [profileOn('used', proxies[0]), profileOn('other', proxies[0])] });
  const out = await Promise.allSettled([ads.changeProfileProxy('used', '2'), ads.changeProfileProxy('other', '2')]);
  assert.deepEqual(out.map((r) => r.status === 'fulfilled' ? 'changed' : r.reason.code).sort(), ['PROXY_IN_USE', 'changed']);
  assert.equal(ads.sent('update-browser').length, 1);
});

test('PROXY_COUNTRY_UNMEASURED', async () => {
  const ads = mover({ countries: { 1: 'VN' } });
  await fails(ads.changeProfileProxy('used', '2', { acceptCountryChange: true }), 'PROXY_COUNTRY_UNMEASURED');
  unwritten(ads);
});

test('PROFILE_PROXY_FAILED: the login written into the profile itself is filtered too', async () => {
  // shares no four characters with a saved login, so only the profile's own can filter it
  const inline = { profile_id: 'used', user_proxy_config: { proxy_host: 'own.example', proxy_port: '1', proxy_user: 'Kj8mWqLd', proxy_password: 'Vx3#Tn6!Rb' }, ip_country: 'vn' };
  const ads = mover({ profiles: [inline], fail: { 'update-browser': () => new AdsCliError('update-browser', 'old login Vx3#Tn6!Rb refused') } });
  const err = await fails(ads.changeProfileProxy('used', '2'), 'PROFILE_PROXY_FAILED');
  assert.doesNotMatch(inspect(err), /Kj8mWqLd|Vx3#|Tn6!/);
});

test('PROFILE_PROXY_FAILED: the note cannot be written -> no change, no full path, the hold given back', async () => {
  const ads = mover();
  fs.mkdirSync(`${ads.cfg.proxyCountryFile}.${process.pid}.tmp`);
  const err = await fails(ads.changeProfileProxy('used', '2'), 'PROFILE_PROXY_FAILED');
  assert.ok(!inspect(err).includes(ads.dir));
  unwritten(ads);
  assert.equal((await ads.pickFreeProxies(3)).length, 3);
  assert.throws(() => noteMoved(ads.cfg.proxyCountryFile, 'x', '1.2.3.4'), (e) => /data\/proxy-country\.json/.test(e.message) && !inspect(e).includes(ads.dir));
});

test('PROFILE_PROXY_FAILED: rewritten, and the hold is given back', async () => {
  const ads = mover({ fail: { 'update-browser': () => new AdsCliError('update-browser', 'broke zzPASS2-7c6b', { stdout: 'zzPASS2-7c6b' }) } });
  clean(ads, await fails(ads.changeProfileProxy('used', '2'), 'PROFILE_PROXY_FAILED'));
  assert.equal((await ads.pickFreeProxies(3)).length, 3);
});

test('a moved profile: the note survives measurements and ends with a new ip', async () => {
  const proxies = PROXIES();
  const ads = mover({ proxies, profiles: [{ ...profileOn('used', proxies[0], 'jp'), ip: '203.0.113.7' }] });
  await ads.changeProfileProxy('used', '2', { acceptCountryChange: true });
  const note = JSON.parse(fs.readFileSync(ads.cfg.proxyCountryFile, 'utf8')).moved;
  assert.deepEqual(Object.keys(note), ['used']);
  clean(ads, note);
  assert.doesNotMatch(JSON.stringify(note), /203\.0\.113/);
  fs.writeFileSync(ads.cfg.proxyCountryFile, JSON.stringify({ proxies: {}, moved: note }));
  assert.equal((await ads.proxyCountries({ proxyIds: ['2'] })).get('2').error, 'PROXY_COUNTRY_UNMEASURED');
  // another profile's measurement is written: the note stays
  ads.profiles.push({ profile_id: 'fresh', user_proxy_config: configOf(proxies[3]), ip_country: '' });
  const answer = ads.call.bind(ads);
  ads.call = async (command, params, options) => {
    if (command === 'open-browser') Object.assign(ads.profiles.find((p) => p.profile_id === params.profile_id), { ip_country: 'vn' });
    return command === 'open-browser' ? { ws: {} } : answer(command, params, options);
  };
  await ads.measureProfileCountry('fresh', { pollMs: 1 });
  assert.equal((await ads.proxyCountries({ proxyIds: ['2'] })).get('2').error, 'PROXY_COUNTRY_UNMEASURED');
  // reopened with the proxy check: a new ip, and the record counts again
  Object.assign(ads.profiles[0], { ip: '198.51.100.4', ip_country: 'us' });
  assert.equal((await ads.proxyCountries({ proxyIds: ['2'] })).get('2').country, 'US');
});

// ---- groups -------------------------------------------------------------------

test('createGroup: the group of that name, created when missing; two at once make one', async () => {
  const ads = new FakeAds();
  assert.deepEqual(await ads.createGroup(' Shops '), { group_id: '7', created: false });
  const [a, b] = await Promise.all([ads.createGroup('New'), ads.createGroup('New')]);
  assert.deepEqual([a.created, b.created, a.group_id === b.group_id], [true, false, true]);
  assert.equal(ads.sent('create-group').length, 1);
});

test('createGroup: two objects of one process, one group', async () => {
  const first = new FakeAds();
  const second = new FakeAds({ port: first.cfg.port });
  second.groups = first.groups;
  const [a, b] = await Promise.all([first.createGroup('Twin'), second.createGroup('Twin')]);
  assert.equal(a.group_id, b.group_id);
  assert.equal(first.sent('create-group').length + second.sent('create-group').length, 1);
});

test('GROUP_NAME_INVALID; a failure does not block the next one', async () => {
  const ads = new FakeAds();
  for (const bad of ['', '   ', undefined, 5]) await fails(ads.createGroup(bad), 'GROUP_NAME_INVALID');
  assert.equal(ads.sent('create-group').length, 0);
  ads.fail['create-group'] = () => new Error('down');
  await assert.rejects(ads.createGroup('A'), /down/);
  delete ads.fail['create-group'];
  assert.equal((await ads.createGroup('A')).created, true);
});

test('usedBy: a profile that names the proxy by proxyid alone (empty user_proxy_config, no count fields) uses it', async () => {
  const proxies = PROXIES(); // proxy 2 says profile_count 0
  const profiles = [profileOn('used', proxies[0]), { profile_id: 'byid', profile_no: '8', name: 'TEST-byid', proxyid: 2, user_proxy_config: {} }, { profile_id: 'none', name: 'TEST-none', proxyid: '', user_proxy_config: {} }];
  const ads = new FakeAds({ proxies, profiles });
  const list = await ads.listProxies();
  assert.deepEqual(list.map((p) => p.usedBy), [1, 1, 0, 0, 0]);
  assert.deepEqual(list[1].profiles, [{ profileId: 'byid', no: '8', name: 'TEST-byid' }]);
  // shared with the handing out and the move: proxy 2 is no longer free
  assert.deepEqual(ids(await ads.pickFreeProxies(1)), ['3']);
  await fails(ads.changeProfileProxy('used', '2'), 'PROXY_IN_USE');
});

test('usedBy: a proxyid of another proxy, or 0, does not count', async () => {
  const proxies = PROXIES();
  const profiles = [{ profile_id: 'a', name: 'TEST-a', proxyid: '0', user_proxy_config: {} }, { profile_id: 'b', name: 'TEST-b', proxyid: '99', user_proxy_config: {} }];
  const list = await new FakeAds({ proxies, profiles }).listProxies();
  assert.deepEqual(list.map((p) => p.usedBy), [1, 0, 0, 0, 0]); // proxy 1: AdsPower's own count
});

test('a PROBE profile left behind is no user of its proxy: shown free and picked; the delete still keeps the proxy', async () => {
  const proxies = PROXIES();
  // Two probes a restart left on proxy 2, which AdsPower counts and names; proxy 10 has one and a real profile.
  Object.assign(proxies[1], { profile_count: '2', related_profile_no: ['1374', '1375'] });
  Object.assign(proxies[3], { profile_count: '2', related_profile_no: ['1376', '40'] });
  const probe = (id, no, proxy) => ({ ...profileOn(id, proxy, ''), name: `PROBE-p${proxy.proxy_id}-a7b27${no.at(-1)}`, profile_no: no });
  const ads = new FakeAds({ proxies, profiles: [probe('x', '1374', proxies[1]), probe('y', '1375', proxies[1]), probe('z', '1376', proxies[3]), { ...profileOn('real', proxies[3]), profile_no: '40' }] });
  const views = await ads.listProxies();
  const of = (id) => views.find((v) => v.proxyId === id);
  assert.deepEqual([of('2').usedBy, of('2').profiles, of('10').usedBy, of('10').profiles.map((p) => p.profileId)], [0, [], 1, ['real']]);
  assert.deepEqual(ids(await ads.pickFreeProxies(1, { exclude: ['1', '3'] })), ['2']);
  // A profile a person named PROBE-something is a user like any other.
  const own = new FakeAds({ profiles: [{ ...profileOn('mine', PROXIES()[1]), name: 'PROBE-my-shop' }] });
  assert.equal((await own.listProxies()).find((v) => v.proxyId === '2').usedBy, 1);
  const call = ads.call.bind(ads);
  ads.call = async (command, params, options) => (command === 'get-recycle-bin-list' ? { list: [], page: params.page, limit: params.limit } : call(command, params, options));
  const [deleted] = await ads.deleteProxies(['2']);
  assert.equal(deleted.outcome, 'in-use');
});

test('an open probe gives its proxy no country, so nothing picks the proxy meanwhile', async () => {
  const ads = new FakeAds({ countries: {}, profiles: [{ ...profileOn('x', PROXIES()[1], 'vn'), name: 'PROBE-p2-a7b271' }] });
  assert.equal((await ads.listProxies()).find((v) => v.proxyId === '2').country, null);
});
