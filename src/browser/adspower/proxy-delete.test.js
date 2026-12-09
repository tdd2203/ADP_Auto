// deleteProxies and the proxy note, against a fake API. Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { AdsCliError, AdsPower, DELETE_MAX, NOTE_MAX, ProxyBookError, ProxyHolds } from './index.js';
import { digest, ofProxy } from './proxy-country.js';

// Every login below holds "zz": the scans look for nothing else.
const proxy = (id, extra = {}) => ({ proxy_id: String(id), type: 'http', host: 'gw.example', port: String(8000 + Number(id)), user: `zzUSER${id}`, password: `zzPASS${id}-9f8e`, remark: '', profile_count: '0', proxy_tags: [], ...extra });
const profileOn = (id, p, extra = {}) => ({ profile_id: id, profile_no: '5', name: `TEST-${id}`, user_proxy_config: { proxy_host: p.host, proxy_port: p.port, proxy_user: p.user, proxy_password: p.password }, ...extra });

let ports = 47000;

class FakeAds extends AdsPower {
  calls = [];
  constructor({ proxies = [proxy(1), proxy(2), proxy(3)], profiles = [], trash = [], testIds = [], answer = {}, wait = {} } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-pdel-'));
    super({ apiKey: 'zzKEY', testApiKey: 'zzTKEY', cliPath: 'unused', port: ports++, minGapMs: 0, slowGapMs: 0, testProxyIds: testIds, proxyHolds: new ProxyHolds(),
      proxyCountryFile: path.join(dir, 'proxy-country.json'), proxyMetaFile: path.join(dir, 'proxy-meta.json'),
      kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), newProfileSettingsFile: path.join(dir, 'n.json') });
    Object.assign(this, { dir, proxies, profiles, trash, answer, wait, seen: {} });
    fs.writeFileSync(this.cfg.proxyCountryFile, JSON.stringify({ proxies: Object.fromEntries(proxies.map((p) => [p.proxy_id, { country: 'VN', measuredAt: new Date().toISOString(), endpoint: digest(ofProxy(p)) }])), moved: { p9: 'x' } }));
  }
  async assertAccount(a) { return a; }
  async call(command, params, options) {
    this.calls.push([command, structuredClone(params), options?.account]);
    await this.wait[command]?.shift();
    const n = this.seen[command] = (this.seen[command] ?? 0) + 1;
    const given = this.answer[`${command}#${n}`] ?? this.answer[command];
    if (given) return given(params, this);
    if (command === 'get-proxy-list') return { list: structuredClone(this.proxies), total: this.proxies.length };
    if (command === 'get-browser-list') return { list: structuredClone(this.profiles.slice((params.page - 1) * 200, params.page * 200)) };
    if (command === 'get-recycle-bin-list') return { list: structuredClone(this.trash.slice((params.page - 1) * params.limit, params.page * params.limit)), page: params.page, limit: params.limit };
    if (command === 'delete-proxy') { this.proxies = this.proxies.filter((p) => !params.proxy_id.includes(p.proxy_id)); return {}; }
    if (command === 'update-proxy') return {};
    return {};
  }
  sent(command) { return this.calls.filter(([c]) => c === command).map(([, p]) => p); }
  meta() { try { return JSON.parse(fs.readFileSync(this.cfg.proxyMetaFile, 'utf8')).proxies; } catch { return {}; } }
  countries() { return JSON.parse(fs.readFileSync(this.cfg.proxyCountryFile, 'utf8')); }
}

const brief = (r) => r.map((x) => [x.proxyId, x.outcome]);
const code = (c) => (e) => e instanceof ProxyBookError && e.code === c;
const noSecret = (value) => assert.ok(!/zz/i.test(inspect(value, { depth: 9 })), inspect(value, { depth: 9 }));

test('deletes unused proxies with one delete-proxy and confirms by the list, in the order asked', async () => {
  const ads = new FakeAds();
  assert.deepEqual(await ads.deleteProxies(['3', 1, '3', '99']), [{ proxyId: '3', outcome: 'deleted' }, { proxyId: '1', outcome: 'deleted' }, { proxyId: '99', outcome: 'not-found' }]);
  assert.deepEqual(ads.calls.map(([c]) => c), ['get-proxy-list', 'get-browser-list', 'get-recycle-bin-list', 'delete-proxy', 'get-proxy-list']);
  assert.deepEqual(ads.sent('delete-proxy'), [{ proxy_id: ['3', '1'] }]);
});

test('the account asked keys every command', async () => {
  const ads = new FakeAds();
  await ads.deleteProxies('1', { account: 'test' });
  assert.deepEqual([...new Set(ads.calls.map((c) => c[2]))], ['test']);
});

test('bad input and more than 50 send nothing', async () => {
  const ads = new FakeAds();
  for (const bad of [[], undefined, null, [''], ['a b'], ['1,2'], [1.5], [{}], ['1', null]]) await assert.rejects(ads.deleteProxies(bad), code('PROXY_LIST_INVALID'), inspect(bad));
  await assert.rejects(ads.deleteProxies(Array.from({ length: 51 }, (_, i) => String(i + 1))), code('PROXY_LIST_TOO_LONG'));
  assert.equal(ads.calls.length, 0);
  assert.equal(DELETE_MAX, 50);
  assert.equal((await ads.deleteProxies(Array.from({ length: 50 }, (_, i) => String(i + 1)))).length, 50);
});

test('a proxy a profile is on is refused, with the profiles; a proxy written into a profile by hand counts too', async () => {
  const proxies = [proxy(1, { profile_count: '1', related_profile_no: ['5'] }), proxy(2), proxy(3, { profile_count: '2' }), proxy(4)];
  const ads = new FakeAds({ proxies, profiles: [profileOn('a', proxies[0]), profileOn('b', proxies[1], { name: 'login zzPASS2-9f8e' })] });
  const results = await ads.deleteProxies(['1', '2', '3', '4']);
  assert.deepEqual(brief(results), [['1', 'in-use'], ['2', 'in-use'], ['3', 'in-use'], ['4', 'deleted']]);
  assert.deepEqual(results[1].profiles, [{ profileId: 'b', no: '5', name: '' }]);
  assert.deepEqual(results[2].profiles, []);
  assert.deepEqual(ads.sent('delete-proxy'), [{ proxy_id: ['4'] }]);
  noSecret(results);
  assert.equal(ads.sent('update-browser').length, 0);
});

test('a held proxy is refused until it is released', async () => {
  const ads = new FakeAds({ proxies: [proxy(1), proxy(2)] });
  const [picked] = await ads.pickFreeProxies(1);
  assert.deepEqual(brief(await ads.deleteProxies(['1', '2'])), [['1', 'held'], ['2', 'deleted']]);
  ads.releaseProxies([picked.proxyId]);
  assert.deepEqual(brief(await ads.deleteProxies('1')), [['1', 'deleted']]);
});

test('a hold released while the lists were being read still counts', async () => {
  let go;
  const gate = new Promise((done) => { go = done; });
  const ads = new FakeAds({ proxies: [proxy(1)] });
  await ads.pickFreeProxies(1);
  ads.wait['get-browser-list'] = [gate];
  const running = ads.deleteProxies('1');
  await new Promise((done) => setImmediate(done));
  ads.releaseProxies(['1']);
  go();
  assert.deepEqual(brief(await running), [['1', 'held']]);
});

test('a proxy being deleted cannot be picked meanwhile, and the hold is gone afterwards', async () => {
  const picks = [];
  const ads = new FakeAds({ proxies: [proxy(1)], answer: { 'delete-proxy': async (params, self) => { picks.push(await self.pickFreeProxies(1).then(() => 'picked', (e) => e.code)); return {}; } } });
  assert.deepEqual(brief(await ads.deleteProxies('1')), [['1', 'failed']]);
  assert.deepEqual(picks, ['PROXY_FREE_SHORT']);
  assert.equal((await ads.pickFreeProxies(1)).length, 1);
});

test('runs in turn with addProxies', async () => {
  let go;
  const gate = new Promise((done) => { go = done; });
  const ads = new FakeAds({ proxies: [proxy(1)], wait: {} });
  ads.wait['get-proxy-list'] = [gate];
  const first = ads.deleteProxies('1');
  const second = ads.deleteProxies('1');
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(ads.calls.length, 1);
  go();
  assert.deepEqual([brief(await first), brief(await second)], [[['1', 'deleted']], [['1', 'not-found']]]);
  const { inTurn } = await import('./proxy-book.js');
  let release;
  const other = inTurn(`add ${ads.cfg.port}`, () => new Promise((done) => { release = done; }));
  const before = ads.calls.length;
  const third = ads.deleteProxies('1');
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(ads.calls.length, before);
  release();
  await Promise.all([other, third]);
});

for (const [what, broken] of [['fails', () => { throw new AdsCliError('x', 'boom zzPASS1-9f8e'); }], ['is not a list', () => 'success'], ['is not whole', () => ({ list: [], total: 3 })]]) {
  for (const command of ['get-proxy-list', 'get-browser-list', 'get-recycle-bin-list']) {
    test(`a ${command} that ${what} before the delete: nothing is sent`, async () => {
      const ads = new FakeAds({ answer: { [command]: broken } });
      const err = await ads.deleteProxies('1').catch((e) => e);
      assert.equal(err.code, 'PROXY_READ_FAILED');
      noSecret(err);
      assert.equal(ads.sent('delete-proxy').length, 0);
    });
  }
  test(`a read-back that ${what} is "unknown", never "deleted", and nothing is forgotten`, async () => {
    const ads = new FakeAds({ answer: { 'get-proxy-list#2': broken } });
    const results = await ads.deleteProxies('1');
    assert.deepEqual(results, [{ proxyId: '1', outcome: 'unknown' }]);
    assert.ok(ads.countries().proxies['1']);
  });
}

test('success from AdsPower with the proxy still listed is "failed"', async () => {
  const ads = new FakeAds({ answer: { 'delete-proxy': (params, self) => { self.proxies = self.proxies.filter((p) => p.proxy_id !== '2'); return {}; } } });
  assert.deepEqual(await ads.deleteProxies(['1', '2']), [{ proxyId: '1', outcome: 'failed', reason: 'STILL_LISTED' }, { proxyId: '2', outcome: 'deleted' }]);
  assert.ok(ads.countries().proxies['1']);
});

for (const [reason, outcome, extra] of [['COMMAND_FAILED', 'failed', {}], ['COMMAND_TIMEOUT', 'unknown', { timedOut: true }]]) {
  test(`${reason}: the list still decides and nothing the CLI said comes back`, async () => {
    const ads = new FakeAds({ answer: { 'delete-proxy': () => { throw new AdsCliError('delete-proxy', 'gw.example zzUSER1 zzPASS1-9f8e', extra); } } });
    const results = await ads.deleteProxies('1');
    assert.deepEqual(results, [{ proxyId: '1', outcome, reason }]);
    noSecret(results);
    assert.ok(!inspect(results).includes('gw.example'));
  });
}

test('a deleted proxy loses its tags, note and measured country; the others keep theirs', async () => {
  const ads = new FakeAds();
  await ads.setProxyTags('1', ['a']);
  await ads.setProxyNote('1', 'một');
  await ads.setProxyTags('2', ['b']);
  await ads.deleteProxies('1');
  assert.deepEqual(Object.keys(ads.meta()), ['2']);
  assert.deepEqual(Object.keys(ads.countries().proxies), ['2', '3']);
  assert.deepEqual(ads.countries().moved, { p9: 'x' });
});

test('a damaged tag file does not undo the delete: it is said, and the file is left as it is', async () => {
  const ads = new FakeAds();
  fs.writeFileSync(ads.cfg.proxyMetaFile, 'not json');
  assert.deepEqual(await ads.deleteProxies('1'), [{ proxyId: '1', outcome: 'deleted', cleanup: false }]);
  assert.equal(fs.readFileSync(ads.cfg.proxyMetaFile, 'utf8'), 'not json');
  assert.equal(ads.countries().proxies['1'], undefined);
});

test('note: saved, listed, cleared, and kept apart from the tags', async () => {
  const ads = new FakeAds();
  assert.deepEqual(await ads.setProxyNote('1', '  mua tháng 12  '), { proxyId: '1', note: 'mua tháng 12' });
  await ads.setProxyTags('1', ['eu']);
  let [item] = await ads.listProxies();
  assert.deepEqual([item.note, item.tags], ['mua tháng 12', ['eu']]);
  await ads.setProxyTags('1', []);
  [item] = await ads.listProxies();
  assert.deepEqual([item.note, item.tags], ['mua tháng 12', []]);
  await ads.setProxyTags('1', ['eu']);
  await ads.setProxyNote('1', '');
  [item] = await ads.listProxies();
  assert.deepEqual([item.note, item.tags], ['', ['eu']]);
  await ads.setProxyTags('1', []);
  assert.deepEqual(ads.meta(), {});
  assert.equal(ads.sent('update-proxy').length, 0);
});

test('note: too long, several lines or holding a password is refused; one that later matches a password is hidden', async () => {
  const ads = new FakeAds();
  for (const bad of [null, 7, 'a\nb', 'x'.repeat(NOTE_MAX + 1)]) await assert.rejects(ads.setProxyNote('1', bad), code('PROXY_NOTE_INVALID'));
  await assert.rejects(ads.setProxyNote('1', 'mk zzPASS2-9f8e'), code('PROXY_SECRET_IN_TEXT'));
  await assert.rejects(ads.setProxyNote('77', 'x'), code('PROXY_NOT_FOUND'));
  assert.deepEqual(ads.meta(), {});
  await ads.setProxyNote('1', 'doi-sau');
  ads.proxies[1].password = 'doi-sau';
  assert.equal((await ads.listProxies())[0].note, '');
});

test('note: not carried to another endpoint under the same id', async () => {
  const ads = new FakeAds();
  await ads.setProxyNote('1', 'cũ');
  ads.proxies[0].port = '9999';
  assert.equal((await ads.listProxies())[0].note, '');
  await ads.setProxyTags('1', ['moi']);
  assert.equal(ads.meta()['1'].note, undefined);
});

// ---- recycle bin (D1) ---------------------------------------------------------
// These records are made up to pin the rule. The measured real shape (no proxy field) is tested in recycle-bin.test.js.
const trashed = (id, extra = {}) => ({ profile_id: id, name: `gone-${id}`, group_name: 'g', delete_time: '1', ...extra });
const trashOn = (id, p, extra = {}) => trashed(id, { user_proxy_config: { proxy_host: p.host, proxy_port: p.port, proxy_user: p.user, proxy_password: p.password }, ...extra });

test('a proxy only a trashed profile is on is "in-use-trash", with the profile, and is not deleted; free ones go', async () => {
  const proxies = [proxy(1), proxy(2), proxy(3), proxy(4)];
  const ads = new FakeAds({ proxies, trash: [trashOn('t1', proxies[0], { profile_no: '7' }), trashed('t2', { proxyid: 2, name: 'login zzPASS2-9f8e' }), trashed('t3', { proxyid: '99' })] });
  const results = await ads.deleteProxies(['1', '2', '3', '4']);
  assert.deepEqual(brief(results), [['1', 'in-use-trash'], ['2', 'in-use-trash'], ['3', 'deleted'], ['4', 'deleted']]);
  assert.deepEqual(results[0].profiles, [{ profileId: 't1', no: '7', name: 'gone-t1' }]);
  assert.deepEqual(results[1].profiles, [{ profileId: 't2', no: '', name: '' }]);
  assert.deepEqual(ads.sent('delete-proxy'), [{ proxy_id: ['3', '4'] }]);
  noSecret(results);
});

test('a live profile wins over a trashed one: "in-use"', async () => {
  const proxies = [proxy(1)];
  const ads = new FakeAds({ proxies, profiles: [profileOn('a', proxies[0])], trash: [trashOn('t1', proxies[0])] });
  assert.deepEqual(brief(await ads.deleteProxies('1')), [['1', 'in-use']]);
  assert.equal(ads.sent('delete-proxy').length, 0);
});

test('the whole recycle bin is read, page by page (100 each); a match on the last page counts', async () => {
  const proxies = [proxy(1), proxy(2)];
  const trash = Array.from({ length: 250 }, (_, i) => trashed(`t${i}`, { proxyid: '99' }));
  trash.push(trashOn('last', proxies[1]));
  const ads = new FakeAds({ proxies, trash });
  assert.deepEqual(brief(await ads.deleteProxies(['1', '2'])), [['1', 'deleted'], ['2', 'in-use-trash']]);
  assert.deepEqual(ads.sent('get-recycle-bin-list').map((p) => [p.page, p.limit]), [[1, 100], [2, 100], [3, 100], [4, 100]]);
});

test('a short page is not the end: the bin is read to an empty page', async () => {
  const proxies = [proxy(1)];
  const pages = [[trashed('a', { proxyid: '99' })], [trashOn('b', proxies[0])], []];
  const ads = new FakeAds({ proxies, answer: { 'get-recycle-bin-list': (p) => ({ list: pages[p.page - 1] ?? [] }) } });
  assert.deepEqual(brief(await ads.deleteProxies('1')), [['1', 'in-use-trash']]);
});

for (const [what, broken] of [['repeats a page', () => ({ list: [trashed('a', { proxyid: '9' })] })], ['never ends', (p) => ({ list: [trashed(`n${p.page}`, { proxyid: '9' })] })]]) {
  test(`a recycle bin that ${what}: PROXY_READ_FAILED, nothing sent`, async () => {
    const ads = new FakeAds({ answer: { 'get-recycle-bin-list': broken } });
    assert.equal((await ads.deleteProxies('1').catch((e) => e)).code, 'PROXY_READ_FAILED');
    assert.equal(ads.sent('delete-proxy').length, 0);
  });
}

test('a recycle bin that fails on page 2 or has fewer records than its total: PROXY_READ_FAILED, nothing sent', async () => {
  const full = Array.from({ length: 100 }, (_, i) => trashed(`t${i}`, { proxyid: '9' }));
  for (const answer of [(p) => { if (p.page === 2) throw new AdsCliError('x', 'boom zzPASS1-9f8e'); return { list: full }; }, (p) => ({ list: p.page === 1 ? full : [], total: 150 })]) {
    const ads = new FakeAds({ answer: { 'get-recycle-bin-list': answer } });
    const err = await ads.deleteProxies('1').catch((e) => e);
    assert.equal(err.code, 'PROXY_READ_FAILED');
    noSecret(err);
    assert.equal(ads.sent('delete-proxy').length, 0);
  }
});

test('a trashed record that shows no proxy (no proxyid, empty or no config): every proxy is refused, nothing is sent', async () => {
  for (const unknown of [trashed('u'), trashed('u', { user_proxy_config: {} }), trashed('u', { proxyid: '', user_proxy_config: null })]) {
    const ads = new FakeAds({ trash: [unknown] });
    assert.deepEqual(await ads.deleteProxies(['1', '99', '2']), ['1', '99', '2'].map((proxyId) => ({ proxyId, outcome: 'refused', reason: 'TRASH_UNREADABLE_PROXY' })));
    assert.equal(ads.sent('delete-proxy').length, 0);
  }
});

test('a trashed record with a "no proxy" config is a record that shows its proxy', async () => {
  const ads = new FakeAds({ trash: [trashed('u', { user_proxy_config: { proxy_soft: 'no_proxy' } })] });
  assert.deepEqual(brief(await ads.deleteProxies('1')), [['1', 'deleted']]);
});

test('ignoreTrash: true goes on past a record with no proxy, but known records still protect', async () => {
  const proxies = [proxy(1), proxy(2)];
  const ads = new FakeAds({ proxies, trash: [trashed('u'), trashOn('t', proxies[0])] });
  assert.deepEqual(brief(await ads.deleteProxies(['1', '2'], { ignoreTrash: true })), [['1', 'in-use-trash'], ['2', 'deleted']]);
  assert.deepEqual(ads.sent('delete-proxy'), [{ proxy_id: ['2'] }]);
  const again = new FakeAds({ trash: [trashed('u')] });
  assert.deepEqual(brief(await again.deleteProxies('1', { ignoreTrash: 'yes' })), [['1', 'refused']]);
});

test('get-recycle-bin-list goes through the slow queue', async () => {
  const slow = [];
  class Spy extends AdsPower {
    async assertAccount(a) { return a; }
  }
  const ads = new Spy({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', port: ports++, proxyHolds: new ProxyHolds() });
  ads.schedule = async (isSlow) => { slow.push(isSlow); return { list: [] }; };
  await ads.call('get-recycle-bin-list', { page: 1, limit: 100 });
  await ads.call('get-proxy-list', {});
  await ads.call('delete-proxy', {});
  assert.deepEqual(slow, [true, true, false]);
});

// ---- the profile list (D3) ----------------------------------------------------

test('201 profiles, the match on page 2: "in-use"', async () => {
  const proxies = [proxy(1), proxy(2)];
  const profiles = Array.from({ length: 200 }, (_, i) => ({ profile_id: `p${i}`, name: `x${i}`, user_proxy_config: {} }));
  profiles.push(profileOn('last', proxies[0]));
  const ads = new FakeAds({ proxies, profiles });
  const results = await ads.deleteProxies(['1', '2']);
  assert.deepEqual(brief(results), [['1', 'in-use'], ['2', 'deleted']]);
  assert.equal(results[0].profiles[0].profileId, 'last');
  assert.equal(ads.sent('get-browser-list').length, 2);
});

test('a profile list that fails on page 2, or stops short of its total: PROXY_READ_FAILED, nothing sent', async () => {
  const page = Array.from({ length: 200 }, (_, i) => ({ profile_id: `p${i}`, name: `x${i}`, user_proxy_config: {} }));
  for (const answer of [(p) => { if (p.page === 2) throw new AdsCliError('x', 'boom zzPASS1-9f8e'); return { list: page }; }, (p) => ({ list: p.page === 1 ? page : page.slice(0, 10), total: 250 })]) {
    const ads = new FakeAds({ answer: { 'get-browser-list': answer } });
    const err = await ads.deleteProxies('1').catch((e) => e);
    assert.equal(err.code, 'PROXY_READ_FAILED');
    noSecret(err);
    assert.equal(ads.sent('delete-proxy').length, 0);
  }
});

test('a pick that read its lists before a delete does not get the proxy that was deleted meanwhile', async () => {
  let go;
  const gate = new Promise((done) => { go = done; });
  const ads = new FakeAds({ proxies: [proxy(1), proxy(2)] });
  ads.wait['get-browser-list'] = [gate]; // the pick's own read
  const picking = ads.pickFreeProxies(1);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(brief(await ads.deleteProxies('1')), [['1', 'deleted']]);
  go();
  assert.deepEqual((await picking).map((v) => v.proxyId), ['2']);
});

// ---- the note in turn (D4) ----------------------------------------------------

test('note: queued behind a delete of its proxy, it finds the proxy gone and writes nothing', async () => {
  let go;
  const gate = new Promise((done) => { go = done; });
  const ads = new FakeAds();
  ads.wait['get-proxy-list'] = [gate];
  const deleting = ads.deleteProxies('1');
  const noting = ads.setProxyNote('1', 'cũ').then(() => 'noted', (e) => e.code);
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(ads.calls.length, 1); // the note has read nothing yet
  go();
  assert.deepEqual(brief(await deleting), [['1', 'deleted']]);
  assert.equal(await noting, 'PROXY_NOT_FOUND');
  assert.deepEqual(ads.meta(), {});
});

test('note: an invalid text is refused before it waits for anything', async () => {
  const ads = new FakeAds();
  await assert.rejects(ads.setProxyNote('1', 'a\nb'), code('PROXY_NOTE_INVALID'));
  assert.equal(ads.calls.length, 0);
});

// ---- test proxies (D5) --------------------------------------------------------

test('a test proxy is refused (TEST_PROXY), nothing sent for it; allowTest: true deletes it', async () => {
  const ads = new FakeAds({ testIds: ['1', '9'] });
  assert.deepEqual(await ads.deleteProxies(['1', 2, '9']), [{ proxyId: '1', outcome: 'refused', reason: 'TEST_PROXY' }, { proxyId: '2', outcome: 'deleted' }, { proxyId: '9', outcome: 'refused', reason: 'TEST_PROXY' }]);
  assert.deepEqual(ads.sent('delete-proxy'), [{ proxy_id: ['2'] }]);
  assert.deepEqual(brief(await ads.deleteProxies('1', { allowTest: 'yes' })), [['1', 'refused']]);
  assert.deepEqual(brief(await ads.deleteProxies('1', { allowTest: true })), [['1', 'deleted']]);
});

test('only test proxies asked and refused: no delete-proxy at all', async () => {
  const ads = new FakeAds({ testIds: ['1', '2', '3'] });
  assert.deepEqual(brief(await ads.deleteProxies(['1', '2'])), [['1', 'refused'], ['2', 'refused']]);
  assert.equal(ads.sent('delete-proxy').length, 0);
});

test('a proxy being deleted is refused to a change even when the caller allows sharing', async () => {
  let letGo;
  const gate = new Promise((resolve) => { letGo = resolve; });
  const ads = new FakeAds({ profiles: [profileOn('mine', proxy(1))], answer: { 'get-browser-active': () => ({ status: 'Inactive' }) }, wait: { 'delete-proxy': [gate] } });
  const gone = ads.deleteProxies(['2']);
  for (let i = 0; i < 1000 && !ads.sent('delete-proxy').length; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ads.sent('delete-proxy').length, 1);
  await assert.rejects(ads.changeProfileProxy('mine', '2', { mayShare: () => true }), code('PROXY_IN_USE'));
  assert.equal(ads.sent('update-browser').length, 0);
  letGo();
  assert.deepEqual(brief(await gone), [['2', 'deleted']]);
});
