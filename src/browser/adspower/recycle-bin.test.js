// The kept recycle-bin reading behind deleteProxies, and what a record says about its proxy. Fake API, fake clock.
// Every call goes through the real AdsPower.call: only the queue's task is replaced, so nothing is spawned.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsCliError, AdsPower, ProxyHolds, TRASH_CACHE_MS, showsProxy } from './index.js';
import { readTrash, trashProxy, trashedOn } from './recycle-bin.js';
import { PROBE_PREFIX } from './proxy-probe.js';

const proxy = (id) => ({ proxy_id: String(id), type: 'http', host: `192.0.2.${id}`, port: '8080', user: `u${id}`, password: `zzPASS${id}`, remark: '', profile_count: '0', proxy_tags: [] });
const inline = (p, extra = {}) => ({ proxy_soft: 'other', proxy_type: 'http', proxy_host: p.host, proxy_port: p.port, proxy_user: p.user, ...extra });

let ports = 49000;

/** A fake AdsPower behind the real call(): `schedule` answers instead of running the CLI. */
function setup({ proxies = [proxy(1), proxy(2), proxy(3), proxy(4), proxy(5), proxy(6)], profiles = [], trash = [], port } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-bin-'));
  const world = { proxies, profiles, trash, sent: [], slow: [], fail: null, gate: null, now: 1000 };
  const make = () => {
    const ads = new AdsPower({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', port: world.port, minGapMs: 0, slowGapMs: 0, testProxyIds: [], proxyHolds: new ProxyHolds(), clock: () => world.now,
      proxyCountryFile: path.join(dir, 'c.json'), proxyMetaFile: path.join(dir, 'm.json'), kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), newProfileSettingsFile: path.join(dir, 'n.json') });
    const real = ads.call.bind(ads);
    ads.call = (command, params, options) => {
      ads.schedule = async (slow) => {
        world.sent.push(command);
        world.slow.push([command, slow]);
        const bin = world.trash; // what the bin held when the request was made
        if (command === 'get-recycle-bin-list') await world.gate;
        if (world.fail) await world.fail(command, params);
        if (command === 'get-proxy-list') return { list: structuredClone(world.proxies), total: world.proxies.length };
        if (command === 'get-browser-list') return { list: structuredClone(world.profiles) };
        if (command === 'get-recycle-bin-list') return { list: structuredClone(bin.slice((params.page - 1) * params.limit, params.page * params.limit)) };
        if (command === 'delete-proxy') world.proxies = world.proxies.filter((p) => !params.proxy_id.includes(p.proxy_id));
        return {};
      };
      return real(command, params, options);
    };
    return ads;
  };
  world.port = port ?? String(ports++);
  const binReads = () => world.sent.filter((c) => c === 'get-recycle-bin-list').length;
  return { world, ads: make(), make, binReads };
}

const binned = (id, extra = { proxyid: '99' }) => ({ profile_id: id, name: `gone-${id}`, delete_time: '1', ...extra });
const outcome = async (ads, id) => (await ads.deleteProxies(id))[0].outcome;

test('one reading serves the deletes inside the TTL; after it the bin is read again', async () => {
  const { ads, world, binReads } = setup({ trash: [binned('a')] });
  assert.equal(await outcome(ads, '1'), 'deleted');
  assert.equal(binReads(), 2); // one record page and the empty page
  assert.equal(await outcome(ads, '2'), 'deleted');
  world.now += TRASH_CACHE_MS - 1;
  assert.equal(await outcome(ads, '3'), 'deleted');
  assert.equal(binReads(), 2);
  world.now += 1;
  assert.equal(await outcome(ads, '4'), 'deleted');
  assert.equal(binReads(), 4);
  assert.equal(TRASH_CACHE_MS, 60_000);
});

test('about 1000 trashed profiles: 11 list requests for the first delete, none for the next ones, all in the slow class', async () => {
  const { ads, world, binReads } = setup({ trash: Array.from({ length: 1025 }, (_, i) => binned(`t${i}`)) });
  for (const id of ['1', '2', '3']) assert.equal(await outcome(ads, id), 'deleted');
  assert.equal(binReads(), 12); // 11 pages with records and the empty one
  assert.ok(world.slow.filter(([c]) => c === 'get-recycle-bin-list').every(([, slow]) => slow));
});

const CHANGES = {
  trashProfiles: async (ads, world) => {
    world.profiles = [{ profile_id: 'live1', name: 'x' }];
    const real = world.fail;
    world.fail = async (command) => { if (command === 'delete-browser') world.profiles = []; };
    ads.assertAccount = async () => {};
    const call = ads.call;
    ads.call = async (command, params, options) => {
      const res = await call(command, params, options);
      if (command === 'get-browser-active') return { status: 'Inactive' };
      if (command === 'get-opened-browser') return { list: [] };
      return res;
    };
    assert.equal((await ads.trashProfiles('live1'))[0].outcome, 'trashed');
    ads.call = call;
    world.fail = real;
  },
  'restore-recycle-bin (session/recycle.js)': (ads) => ads.call('restore-recycle-bin', { profile_id: ['a'], group_id: '0' }),
  'delete-browser (retire, TEST and fresh deletes, probe deletes)': (ads) => ads.call('delete-browser', { profile_id: ['zz'] }),
  deleteProfiles: async (ads, world) => {
    world.profiles = [{ profile_id: 'tt', name: 'TEST-x' }];
    ads.assertAccount = async () => {};
    await ads.deleteProfiles('tt');
    world.profiles = [];
  },
  'update-proxy': (ads) => ads.call('update-proxy', { proxy_id: '6', remark: 'x' }),
  'a delete that failed': async (ads, world) => {
    world.fail = () => { throw new AdsCliError('delete-browser', 'boom'); };
    await assert.rejects(ads.call('delete-browser', { profile_id: ['zz'] }));
    world.fail = null;
  },
};

for (const [what, change] of Object.entries(CHANGES)) {
  test(`${what} drops the kept reading`, async () => {
    const { ads, world, binReads } = setup({ trash: [binned('a')] });
    assert.equal(await outcome(ads, '1'), 'deleted');
    await change(ads, world);
    // What went into the bin meanwhile must be seen.
    world.trash = [binned('a'), binned('b', { user_proxy_config: inline(proxy(2)) })];
    const before = binReads();
    assert.equal(await outcome(ads, '2'), 'in-use-trash');
    assert.ok(binReads() > before);
  });
}

test('a change through another AdsPower object on the same port counts too', async () => {
  const { ads, make, binReads } = setup({ trash: [binned('a')] });
  assert.equal(await outcome(ads, '1'), 'deleted');
  await make().call('delete-browser', { profile_id: ['zz'] });
  assert.equal(await outcome(ads, '2'), 'deleted');
  assert.equal(binReads(), 4);
});

test('a probe delete is a delete-browser sent through call(): probe profiles drop the reading like any other', () => {
  const source = fs.readFileSync(new URL('./proxy-probe.js', import.meta.url), 'utf8');
  assert.match(source, /ads\.call\('delete-browser'/);
  assert.ok(PROBE_PREFIX);
});

test('a profile deleted outside this process: gone from the list beside the reading, so the bin is read again', async () => {
  const { ads, world, binReads } = setup({ profiles: [{ profile_id: 'ext', name: 'x', user_proxy_config: inline(proxy(2)) }] });
  assert.equal(await outcome(ads, '1'), 'deleted');
  world.profiles = []; // trashed in AdsPower's own window
  world.trash = [binned('ext', { user_proxy_config: inline(proxy(2)) })];
  assert.equal(await outcome(ads, '2'), 'in-use-trash');
  assert.equal(binReads(), 3);
});

test('also a profile that only a later list showed is watched', async () => {
  const { ads, world } = setup();
  assert.equal(await outcome(ads, '1'), 'deleted');
  world.profiles = [{ profile_id: 'late', name: 'x', user_proxy_config: inline(proxy(2)) }];
  assert.equal(await outcome(ads, '2'), 'in-use');
  world.profiles = [];
  world.trash = [binned('late', { user_proxy_config: inline(proxy(2)) })];
  assert.equal(await outcome(ads, '2'), 'in-use-trash');
});

for (const [what, failure] of [
  ['fails on page 2', (command, params) => { if (command === 'get-recycle-bin-list' && params.page === 2) throw new AdsCliError(command, 'boom'); }],
  ['fails at once', (command) => { if (command === 'get-recycle-bin-list') throw new AdsCliError(command, 'boom'); }],
]) {
  test(`a reading that ${what} refuses the delete and is not kept`, async () => {
    const { ads, world, binReads } = setup({ trash: [binned('a', { user_proxy_config: inline(proxy(1)) })] });
    world.fail = failure;
    await assert.rejects(ads.deleteProxies('1'), { code: 'PROXY_READ_FAILED' });
    assert.ok(!world.sent.includes('delete-proxy'));
    world.fail = null;
    const before = binReads();
    assert.equal(await outcome(ads, '1'), 'in-use-trash'); // not "empty bin"
    assert.equal(binReads() - before, 2);
  });
}

const held = () => {
  let go;
  const gate = new Promise((done) => { go = done; });
  return { gate, go };
};
const tick = () => new Promise((done) => setTimeout(done, 10));

test('two concurrent readers share one read; two concurrent deletes do one read', async () => {
  const one = setup({ trash: [binned('a')] });
  const [x, y] = await Promise.all([readTrash(one.ads, 'real', []), readTrash(one.make(), 'real', [])]);
  assert.equal(x, y);
  assert.equal(one.binReads(), 2);
  const two = setup({ trash: [binned('a')] });
  const results = await Promise.all([two.ads.deleteProxies('1'), two.make().deleteProxies('2')]);
  assert.deepEqual(results.map((r) => r[0].outcome), ['deleted', 'deleted']);
  assert.equal(two.binReads(), 2);
});

test('two accounts do not share a reading', async () => {
  const { ads, binReads } = setup({ trash: [binned('a')] });
  await readTrash(ads, 'real', []);
  await readTrash(ads, 'test', []);
  assert.equal(binReads(), 4);
});

test('a failure reaches every reader that shared the read', async () => {
  const { ads, world, binReads } = setup();
  const h = held();
  world.gate = h.gate;
  world.fail = (command) => { if (command === 'get-recycle-bin-list') throw new AdsCliError(command, 'boom'); };
  const both = Promise.allSettled([readTrash(ads, 'real', []), readTrash(ads, 'real', [])]);
  await tick();
  h.go();
  assert.deepEqual((await both).map((r) => r.status), ['rejected', 'rejected']);
  assert.equal(binReads(), 1);
});

test('a bin changed while it is being read: that reading is not used', async () => {
  const { ads, world, make, binReads } = setup({ trash: [binned('a')] });
  const h = held();
  world.gate = h.gate;
  const reading = readTrash(ads, 'real', []);
  await tick();
  world.gate = null;
  await make().call('restore-recycle-bin', { profile_id: ['q'], group_id: '0' });
  world.trash = [binned('b')];
  h.go();
  assert.deepEqual((await reading).map((r) => r.profile_id), ['b']);
  assert.equal(binReads(), 4); // the dropped reading's two pages, then a whole one
});

test('a reading made while a delete is still on its way is dropped when the delete ends', async () => {
  const { ads, world, make, binReads } = setup({ trash: [binned('a')] });
  const h = held();
  world.fail = (command) => (command === 'delete-browser' ? h.gate : undefined);
  const pending = make().call('delete-browser', { profile_id: ['zz'] });
  await readTrash(ads, 'real', []);
  assert.equal(binReads(), 2);
  h.go();
  await pending;
  await readTrash(ads, 'real', []);
  assert.equal(binReads(), 4);
});

test('while a delete is on its way, the reading kept from before it is not used', async () => {
  const { ads, world, make, binReads } = setup({ trash: [binned('a')] });
  await readTrash(ads, 'real', []);
  const h = held();
  world.fail = (command) => (command === 'delete-browser' ? h.gate : undefined);
  const pending = make().call('delete-browser', { profile_id: ['zz'] });
  await readTrash(ads, 'real', []);
  assert.equal(binReads(), 4);
  h.go();
  await pending;
});

test('a bin that changes during every read is refused', async () => {
  const { ads, world, make } = setup();
  const other = make();
  world.fail = async (command) => {
    if (command === 'get-recycle-bin-list') await other.call('update-proxy', { proxy_id: '6' });
  };
  await assert.rejects(ads.deleteProxies('1'), { code: 'PROXY_READ_FAILED' });
  assert.ok(!world.sent.includes('delete-proxy'));
});

// ---- the record --------------------------------------------------------------

const p1 = proxy(1);
const READABLE = {
  'proxyid text': { proxyid: '1' },
  'proxyid number': { proxyid: 1 },
  proxy_id: { proxy_id: '1' },
  'host, port and user': { user_proxy_config: inline(p1) },
  'port as a number, host in capitals': { user_proxy_config: inline(p1, { proxy_host: ' 192.0.2.1 ', proxy_port: 8080 }) },
  'config as a JSON string': { user_proxy_config: JSON.stringify(inline(p1)) },
  'no user field': { user_proxy_config: { proxy_soft: 'other', proxy_host: p1.host, proxy_port: p1.port } },
  'empty user': { user_proxy_config: inline(p1, { proxy_user: '' }) },
  'masked user': { user_proxy_config: inline(p1, { proxy_user: 'u***' }) },
  'a provider kind with host and port': { user_proxy_config: inline(p1, { proxy_soft: 'brightdata' }) },
  'no_proxy with an address': { user_proxy_config: inline(p1, { proxy_soft: 'no_proxy' }) },
  'an id beside an unreadable config': { proxyid: '1', user_proxy_config: {} },
  'proxy_id beside a useless proxyid': { proxyid: '0', proxy_id: 1 },
};
for (const [what, fields] of Object.entries(READABLE)) {
  test(`record with ${what}: readable, and its proxy is not deleted`, async () => {
    assert.equal(showsProxy(binned('r', fields)), true);
    assert.equal(trashedOn(p1, binned('r', fields)), true);
    const { ads } = setup({ trash: [{ profile_id: 'r', name: 'n', ...fields }] });
    assert.deepEqual((await ads.deleteProxies(['1', '2'])).map((r) => r.outcome), ['in-use-trash', 'deleted']);
  });
}

test('record that says no_proxy and gives no address: readable, on no proxy', () => {
  for (const c of [{ proxy_soft: 'no_proxy' }, '{"proxy_soft":"no_proxy"}']) {
    assert.deepEqual(trashProxy({ user_proxy_config: c }), { ids: [], place: null, none: true });
    assert.equal(showsProxy({ user_proxy_config: c }), true);
  }
});

test('another user, port or host is another proxy', () => {
  for (const extra of [{ proxy_user: 'other' }, { proxy_port: '1' }, { proxy_host: '192.0.2.200' }]) {
    assert.equal(trashedOn(p1, { user_proxy_config: inline(p1, extra) }), false);
  }
});

const UNREADABLE = {
  nothing: {},
  'empty config': { user_proxy_config: {} },
  'null config': { user_proxy_config: null },
  'text that is not JSON': { user_proxy_config: 'proxy' },
  'a list': { user_proxy_config: [inline(p1)] },
  'a kind without an address': { user_proxy_config: { proxy_soft: 'other', proxy_type: 'http' } },
  'a host without a port': { user_proxy_config: { proxy_soft: 'other', proxy_host: p1.host } },
  'a port without a host': { user_proxy_config: { proxy_soft: 'no_proxy', proxy_port: '1' } },
  'a port that is not a number': { user_proxy_config: inline(p1, { proxy_port: '****' }) },
  'only a refresh URL': { user_proxy_config: { proxy_soft: 'other', proxy_url: 'http://192.0.2.9/r' } },
  'proxyid empty': { proxyid: '' },
  'proxyid 0': { proxyid: 0 },
  'proxyid random': { proxyid: 'random' },
  'proxyid an object': { proxyid: { id: 1 } },
  'a field the references do not name': { proxy: { host: p1.host, port: p1.port }, proxy_config: inline(p1) },
};
for (const [what, fields] of Object.entries(UNREADABLE)) {
  test(`record with ${what}: unreadable, every delete refused`, async () => {
    assert.equal(showsProxy(binned('r', fields)), false);
    const { ads, world } = setup({ trash: [{ profile_id: 'r', name: 'n', ...fields }] });
    assert.deepEqual((await ads.deleteProxies(['1', '2'])).map((r) => r.reason), ['TRASH_UNREADABLE_PROXY', 'TRASH_UNREADABLE_PROXY']);
    assert.ok(!world.sent.includes('delete-proxy'));
  });
}

// Key names and types of the one real record measured 2026-12-04; every value here is made up.
test('the measured real record shows no proxy: refused, unless ignoreTrash', async () => {
  const real = { profile_id: 'r', profile_no: '1', name: 'n', group_name: '', remark: 'x', delete_time: '1' };
  assert.equal(showsProxy(real), false);
  const { ads } = setup({ trash: [real] });
  assert.equal((await ads.deleteProxies('1'))[0].reason, 'TRASH_UNREADABLE_PROXY');
  assert.equal((await ads.deleteProxies('1', { ignoreTrash: true }))[0].outcome, 'deleted');
});

test('ignoreTrash skips only unreadable bin records: every other guard holds', async () => {
  const unreadable = { profile_id: 'r', name: 'n' };
  const on = (p) => [{ profile_id: 'live', name: 'x', user_proxy_config: inline(p) }];
  const { ads, world } = setup({ profiles: on(proxy(1)), trash: [unreadable, binned('b', { proxyid: '2' })] });
  ads.cfg.testProxyIds = ['3'];
  ads.proxyHolds.take(`${world.port} ${JSON.stringify([proxy(4).host, '8080', 'u4'])}`, world.port, '4');
  const results = await ads.deleteProxies(['1', '2', '3', '4', '77', '5'], { ignoreTrash: true });
  assert.deepEqual(results.map((r) => r.outcome), ['in-use', 'in-use-trash', 'refused', 'held', 'not-found', 'deleted']);
  const broken = setup({ trash: [unreadable] });
  broken.world.fail = (command) => { if (command === 'get-recycle-bin-list') throw new AdsCliError(command, 'boom'); };
  await assert.rejects(broken.ads.deleteProxies('1', { ignoreTrash: true }), { code: 'PROXY_READ_FAILED' });
});

test('a password inside a JSON-string config stays hidden from the name', async () => {
  // A password no saved proxy has: only the record itself tells it.
  const { ads } = setup({ trash: [{ profile_id: 'r', name: 'login zzOLD-77', user_proxy_config: JSON.stringify(inline(p1, { proxy_password: 'zzOLD-77' })) }] });
  assert.equal((await ads.deleteProxies('1'))[0].profiles[0].name, '');
});
