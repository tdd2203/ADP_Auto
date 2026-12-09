// deleteFreshProfiles' own checks (rule 1, first exception) and what getProfileConfig keeps back. Fake API.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { AdsPower, ProxyHolds, assertProxyComplete } from './index.js';
import { GATE_OPEN } from './batch-create.js';
import { isGateOpen } from './fresh-profile.js';

let ports = 50100;
const REMARK = 'chưa kiểm tra\ndòng hai';

/** A fake AdsPower behind the real call(): `schedule` answers instead of running the CLI. */
async function setup({ remark } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-fresh-'));
  const ads = new AdsPower({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', port: String(ports++), minGapMs: 0, slowGapMs: 0, testProxyIds: [], proxyHolds: new ProxyHolds(),
    proxyCountryFile: path.join(dir, 'c.json'), proxyMetaFile: path.join(dir, 'm.json'), kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), newProfileSettingsFile: path.join(dir, 'n.json') });
  fs.writeFileSync(ads.cfg.kernelSettingsFile, JSON.stringify({ versions: [{ version: '155', weight: 1 }], updated_at: new Date().toISOString() }));
  const world = { sent: [], record: null, state: 'Inactive', during: null };
  const real = ads.call.bind(ads);
  ads.call = (command, params, options) => {
    ads.schedule = async () => {
      world.sent.push(command);
      await world.during?.(command);
      if (command === 'get-kernel-list') return { list: [{ kernel_type: 'Chrome', kernel: '155', is_downloaded: true }] };
      if (command === 'create-browser') {
        world.record = { profile_id: 'fresh1', profile_no: '41', name: params.name, remark: params.remark ?? '', username: '', platform: '', domain_name: '', last_open_time: '0' };
        return { profile_id: 'fresh1', profile_no: '41' };
      }
      if (command === 'get-browser-list') return { list: world.record ? [{ ...world.record }] : [] };
      if (command === 'get-browser-active') return { status: world.state };
      if (command === 'open-browser') return { ws: { puppeteer: 'ws://x' } };
      return { code: 0 }; // also the answer of the direct fingerprint update, which goes through the same queue
    };
    return real(command, params, options);
  };
  ads.assertAccount = async (a) => a;
  await ads.createProfile({ name: 'real-a', proxyid: '5', ...(remark ? { remark } : {}) }, { fresh: true, os: 'windows', country: 'VN' });
  assert.equal(ads.isFresh('fresh1'), true);
  const refused = async (pattern) => {
    await assert.rejects(ads.deleteFreshProfiles('fresh1'), (e) => e.code === 'DELETE_REFUSED' && pattern.test(e.message));
    assert.ok(!world.sent.includes('delete-browser'));
  };
  return { ads, world, refused };
}

const gate = { ...GATE_OPEN, headless: '1' };

test('created, opened once by the gate, closed: deleted', async () => {
  const { ads, world } = await setup({ remark: REMARK });
  await ads.openProfile('fresh1', gate);
  world.record.last_open_time = '1700000000';
  assert.ok(world.record.remark.startsWith(`${REMARK}\n`)); // the "do not share" line follows it
  world.record.remark = world.record.remark.replaceAll('\n', '\r\n');
  await ads.deleteFreshProfiles('fresh1');
  assert.equal(world.sent.at(-1), 'delete-browser');
});

for (const [what, command, params] of [
  ['update-browser by id', 'update-browser', { profile_id: 'fresh1', cookie: '[]' }],
  ['update-browser as a JSON string', 'update-browser', '{"profile_id":"fresh1","remark":"x"}'],
  ['a command naming its number', 'new-fingerprint', { profile_no: ['41'] }],
  ['move-browser', 'move-browser', { user_ids: ['fresh1'], group_id: '0' }],
  ['delete-cache-v2', 'delete-cache-v2', { profile_id: ['fresh1'], type: ['cookie'] }],
  ['a raw open-browser', 'open-browser', { profile_id: 'fresh1', ...GATE_OPEN }],
]) {
  test(`${what} sent through call() ends freshness`, async () => {
    const { ads, world, refused } = await setup();
    await ads.call(command, params);
    assert.equal(ads.isFresh('fresh1'), false);
    world.sent.length = 0;
    await refused(/not freshly-created/);
  });
}

test('reading, closing and a write to another profile leave it fresh', async () => {
  const { ads } = await setup();
  await ads.call('get-profile-cookies', { profile_id: 'fresh1' });
  await ads.closeProfile('fresh1');
  await ads.call('update-browser', { profile_id: 'other', name: 'x' });
  assert.equal(ads.isFresh('fresh1'), true);
});

test('a second gate open ends freshness', async () => {
  const { ads } = await setup();
  await ads.openProfile('fresh1', gate);
  assert.equal(ads.isFresh('fresh1'), true);
  await ads.openProfile('fresh1', gate);
  assert.equal(ads.isFresh('fresh1'), false);
});

for (const [what, options] of [
  ['the proxy check on', { ...gate, proxy_detection: '1' }],
  ['the IP page on', { ...gate, ip_tab: '1' }],
  ['the last tabs on', { ...gate, last_opened_tabs: '1' }],
  ['options left to AdsPower', { gateOpen: true }],
  ['gateOpen that is not exactly true', { ...gate, gateOpen: 'yes' }],
  ['an outside address', { ...gate, launch_args: ['https://example.com/'] }],
  ['an outside address in a switch', { ...gate, launch_args: ['--app=https://example.com/'] }],
  ['a bare host', { ...gate, launch_args: ['example.com'] }],
  ['launch args as text', { ...gate, launch_args: '--x' }],
]) {
  test(`a "gate" open with ${what} ends freshness`, async () => {
    const { ads } = await setup();
    await ads.openProfile('fresh1', options);
    assert.equal(ads.isFresh('fresh1'), false);
  });
}

test('the switches a gate really uses count as local', () => {
  for (const args of [['--window-size=1280,720'], ['--screen-info={1728x1117 devicePixelRatio=2}', '-AppleLanguages', '(vi-VN)'], ['http://localhost:5000/p'], ['--app=http://127.0.0.1:1/']]) {
    assert.equal(isGateOpen({ ...GATE_OPEN, launch_args: args }), true, args.join(' '));
  }
  assert.equal(isGateOpen({ ...GATE_OPEN, launch_args: ['http://localhost.example.com/'] }), false);
});

for (const [what, change, pattern] of [
  ['renamed', { name: 'other' }, /renamed/],
  ['a username', { username: 'someone' }, /written to since creation/],
  ['a platform', { platform: 'example.com' }, /written to since creation/],
  ['a domain', { domain_name: 'example.com' }, /written to since creation/],
  ['another remark', { remark: 'edited' }, /written to since creation/],
  ['an open the gate did not make', { last_open_time: '1700000000' }, /opened outside the gate/],
]) {
  test(`AdsPower shows ${what}: refused`, async () => {
    const { world, refused } = await setup();
    Object.assign(world.record, change);
    await refused(pattern);
  });
}

for (const [state, pattern] of [['Active', /still open/], [undefined, /cannot tell/]]) {
  test(`open state ${state}: refused`, async () => {
    const { world, refused } = await setup();
    world.state = state;
    await refused(pattern);
  });
}

test('an unreadable open state or profile list: refused', async () => {
  const { ads, world, refused } = await setup();
  world.during = (c) => { if (c === 'get-browser-active') throw new Error('boom'); };
  await refused(/cannot tell/);
  const real = ads.call;
  ads.call = async (command, ...rest) => (command === 'get-browser-list' ? 'success' : real(command, ...rest));
  await assert.rejects(ads.deleteFreshProfiles('fresh1'));
  assert.ok(!world.sent.includes('delete-browser'));
});

test('a write that arrives while the checks run: refused', async () => {
  const { ads, world, refused } = await setup();
  const real = ads.call;
  ads.call = async (command, params, options) => {
    const res = await real(command, params, options);
    if (command === 'get-browser-active') await real('update-browser', { profile_id: 'fresh1', name: 'real-a' });
    return res;
  };
  await refused(/meanwhile/);
});

test('a write during the settings createProfile stores itself ends freshness for good', async () => {
  const { ads } = await setup();
  // A foreign write between create-browser and the settings createProfile stores afterwards.
  const real = ads.call;
  ads.call = async (command, params, options) => {
    const res = await real(command, params, options);
    // Right after createProfile's first own write.
    if (command === 'update-browser' && params.launch_args) await real('update-browser', { profile_id: 'fresh1', cookie: '[]' });
    return res;
  };
  await ads.createProfile({ name: 'real-b', proxyid: '5' }, { fresh: true, os: 'windows', country: 'VN' });
  assert.equal(ads.isFresh('fresh1'), false);
});

// ---- getProfileConfig ----------------------------------------------------------

const SECRET = 'zzPROXY-secret';
const URL_SECRET = 'http://192.0.2.9/rotate?token=zzTOKEN';
function configured(proxyConfig) {
  const ads = new AdsPower({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', port: String(ports++) });
  const raw = { profile_id: 'p1', name: 'n', user_proxy_config: proxyConfig };
  ads.getProfile = async () => raw;
  ads.getUAString = async () => 'ua';
  return { ads, raw };
}
const full = () => ({ proxy_soft: 'other', proxy_host: '192.0.2.1', proxy_port: '80', proxy_user: 'u', proxy_password: SECRET, proxy_url: URL_SECRET });

for (const options of [undefined, {}, { includeProxyPassword: false }, { includeProxyPassword: 'yes' }]) {
  test(`getProfileConfig(${JSON.stringify(options)}) returns no proxy password property, anywhere`, async () => {
    const { ads, raw } = configured(full());
    const out = await ads.getProfileConfig('p1', options);
    for (const config of [out.user_proxy_config, out.profile.user_proxy_config]) {
      for (const field of ['proxy_password', 'proxy_url']) {
        assert.ok(!Object.keys(config).includes(field), field);
        assert.ok(!Object.keys({ ...config }).includes(field), field);
        assert.throws(() => config[field], { code: 'PROXY_SECRET_WITHHELD' });
      }
      assert.equal(config.proxy_host, '192.0.2.1');
    }
    for (const printed of [JSON.stringify(out), inspect(out, { depth: 9 })]) assert.ok(!/zz/.test(printed), printed);
    assert.equal(raw.user_proxy_config.proxy_password, SECRET); // the record itself is not changed
  });
}

test('getProfileConfig with includeProxyPassword: true returns the proxy as AdsPower sent it', async () => {
  const { ads } = configured(full());
  const out = await ads.getProfileConfig('p1', { includeProxyPassword: true });
  assert.deepEqual(out.user_proxy_config, full());
  assert.deepEqual(out.profile.user_proxy_config, full());
});

const COPIES = {
  'the object itself': (c) => c,
  spread: (c) => ({ ...c }),
  'Object.assign': (c) => Object.assign({}, c),
  'a JSON round trip': (c) => JSON.parse(JSON.stringify(c)),
  structuredClone: (c) => structuredClone(c),
  'the JSON string': (c) => JSON.stringify(c),
};
for (const [how, copy] of Object.entries(COPIES)) {
  test(`${how}: still marked as incomplete, refused before it is saved or written, and holds no secret`, async () => {
    const { ads } = configured(full());
    const config = copy((await ads.getProfileConfig('p1')).user_proxy_config);
    assert.ok(!/zz/.test(inspect(config, { depth: 9 }) + JSON.stringify(config)));
    assert.match(JSON.stringify(config), /proxy_secrets_withheld/);
    assert.throws(() => assertProxyComplete(config), { code: 'PROXY_SECRET_WITHHELD' });
    const sent = [];
    ads.schedule = async () => sent.push(1);
    for (const command of ['create-browser', 'update-browser']) {
      const body = { profile_id: 'p1', name: 'n', user_proxy_config: config };
      for (const params of [body, JSON.stringify(body)]) await assert.rejects(ads.call(command, params), { code: 'PROXY_SECRET_WITHHELD' });
    }
    assert.equal(sent.length, 0);
  });
}

test('a complete config, a proxy without secrets and no config pass the check and carry no mark', async () => {
  const { ads } = configured(full());
  const complete = (await ads.getProfileConfig('p1', { includeProxyPassword: true })).user_proxy_config;
  const plain = (await configured({ proxy_soft: 'other', proxy_host: '192.0.2.1' }).ads.getProfileConfig('p1')).user_proxy_config;
  for (const config of [complete, plain, null, undefined]) assert.doesNotThrow(() => assertProxyComplete(config));
  assert.ok(!('proxy_secrets_withheld' in complete) && !('proxy_secrets_withheld' in plain));
});

test('a config AdsPower sends as a JSON string keeps host and port, without the secrets', async () => {
  const text = JSON.stringify(full());
  const out = await configured(text).ads.getProfileConfig('p1');
  for (const config of [out.user_proxy_config, out.profile.user_proxy_config]) {
    assert.deepEqual([config.proxy_host, config.proxy_port, config.proxy_secrets_withheld], ['192.0.2.1', '80', true]);
    assert.throws(() => config.proxy_password, { code: 'PROXY_SECRET_WITHHELD' });
  }
  assert.ok(!/zz/.test(inspect(out, { depth: 9 }) + JSON.stringify(out)));
  assert.deepEqual((await configured(text).ads.getProfileConfig('p1', { includeProxyPassword: true })).user_proxy_config, full());
});

test('a broken string stays withheld whole: null by default', async () => {
  const out = await configured(`{"proxy_password":"${SECRET}"`).ads.getProfileConfig('p1');
  assert.deepEqual([out.user_proxy_config, out.profile.user_proxy_config], [null, null]);
});

test('getProfileConfig: a proxy without secrets reads as before; no config stays null', async () => {
  const plain = { proxy_soft: 'other', proxy_host: '192.0.2.1', proxy_port: '80', proxy_password: '' };
  assert.deepEqual((await configured({ ...plain }).ads.getProfileConfig('p1')).user_proxy_config, plain);
  assert.equal((await configured(undefined).ads.getProfileConfig('p1')).user_proxy_config, null);
  assert.equal((await configured(`${SECRET}`).ads.getProfileConfig('p1')).profile.user_proxy_config, null);
});
