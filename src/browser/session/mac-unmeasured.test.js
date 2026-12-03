// A bundle without measurements on a Mac host (round 4). Measured in round 3: `export` without --measure, then
// `import`, gave a profile reporting 800x600 dpr 1, x86, 4 cores, with fr-FR; the gate could only say not-measured.
// On macOS nothing is created from such a bundle. Windows accepts it as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundle } from './import.js';
import { restoreProfile } from './lifecycle.js';
import { newBundle } from './bundle.js';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.8059.40 Safari/537.36';
const bundle = (fingerprint) => newBundle({
  exported_at: '2026-12-03T00:00:00.000Z',
  source: { profile_id: 'abc1', profile_no: '9', name: 'TEST-unmeasured', group_id: '0', remark: '' },
  layers: ['cookie', 'config'], cookies: [],
  config: { ua: UA, engine_version: '155.0.8059.40', fingerprint_config: {}, user_proxy_config: { proxy_soft: 'other', proxy_host: 'h' } },
  ...(fingerprint === undefined ? {} : { fingerprint }),
});

/** Records every call that could create or change something. */
function fakeAds({ bin = [] } = {}) {
  const calls = [];
  const rec = (name, result = {}) => async (...a) => { calls.push([name, ...a]); return result; };
  return {
    calls,
    getKernelSettings: () => ({ versions: [{ version: '155', weight: 1 }] }), testProxy: () => ({ proxyid: '1' }),
    createProfile: rec('create', { profile_id: 'new1', profile_no: '2', chrome_version: '155' }),
    writeNoiseSeeds: rec('seeds'), readNoiseSeeds: async () => null, writeClientHints: rec('hints'), writeLanguages: rec('languages'),
    updateProfile: rec('update'), getCookies: async () => [], withProfile: rec('open'),
    getProfile: async () => (calls.some(([n]) => n === 'restore') ? { profile_id: 'abc1', profile_no: '9', name: 'TEST-unmeasured' } : null),
    call: async (cmd) => {
      if (cmd === 'get-recycle-bin-list') return { list: bin };
      calls.push([cmd === 'restore-recycle-bin' ? 'restore' : cmd]);
      return {};
    },
  };
}

const refused = (err) => {
  assert.equal(err.code, 'UNMEASURED_BUNDLE');
  assert.match(err.message, /macOS/);
  assert.match(err.message, /800x600/);
  assert.match(err.message, /node src\/cli\/index\.js export <profile_id> --measure/);
  assert.match(err.message, /Nothing was created/);
  return true;
};

test('Mac: import refuses a bundle without measurements and creates nothing', async () => {
  for (const fingerprint of [undefined, null, { measured: null, gaps: [] }]) {
    for (const options of [{ os: 'mac' }, { os: 'mac', test: true }]) {
      const ads = fakeAds();
      await assert.rejects(importBundle(ads, bundle(fingerprint), options), refused);
      assert.deepEqual(ads.calls, []);
    }
  }
});

test('Mac: restore that has to recreate (--recreate, or not in the recycle bin) refuses and creates nothing', async () => {
  for (const options of [{ os: 'mac', recreate: true }, { os: 'mac' }]) {
    const ads = fakeAds();
    await assert.rejects(restoreProfile(ads, bundle(null), options), refused);
    assert.deepEqual(ads.calls, []);
  }
});

test('Mac: a recycle-bin restore of such a bundle still works (the same profile, nothing is built)', async () => {
  const ads = fakeAds({ bin: [{ profile_id: 'abc1', delete_time: Math.floor(Date.now() / 1000) }] });
  const r = await restoreProfile(ads, bundle(null), { os: 'mac' });
  assert.equal(r.method, 'recycle-bin');
  assert.deepEqual(ads.calls.map(([n]) => n), ['restore']);
});

test('Windows: a bundle without measurements is imported as before', async () => {
  const ads = fakeAds();
  const r = await importBundle(ads, bundle(null), { os: 'windows', test: true });
  assert.equal(r.profile_id, 'new1');
  assert.ok(ads.calls.some(([n]) => n === 'create'));
});
