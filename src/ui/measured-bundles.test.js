// A host that builds only from a measured bundle (src/platform HOST_TRAITS.rebuildNeedsMeasurement)
// must not get an unmeasured one out of the dashboard, and a refusal is told in plain words.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BUNDLE_DIR, saveBundle } from '../browser/session/index.js';
import { HOST_TRAITS } from '../platform/index.js';
import { createActions } from './actions.js';
import { createRetention } from './retention.js';
import { listBundles } from './bundles.js';
import { hostNeedsMeasuredBundle, unmeasuredRefusalText } from './host-needs.js';

const ID = 'uitest-measured';
const PROFILE = { id: ID, no: '1', name: 'TEST-auto-xoa-duoc-unit', isTest: true };

function bundle(fingerprint, { id = ID, exported_at = '2026-01-01T00:00:00.000Z' } = {}) {
  return {
    format: 'adspower-session-bundle', version: 1, exported_at,
    source: { profile_id: id, profile_no: '1', name: PROFILE.name },
    layers: ['cookie', 'config'], cookies: [], config: { ua: 'x', user_proxy_config: {}, fingerprint_config: {} },
    fingerprint, settings: null, noise: null,
  };
}

function withBundle(t, fingerprint, name = `${ID}-unit.json`, options) {
  const file = saveBundle(bundle(fingerprint, options), path.join(BUNDLE_DIR, name));
  t.after(() => fs.rmSync(file, { force: true }));
  return path.basename(file);
}

const bundlesOf = (id) => listBundles().filter((b) => !b.error && b.source.id === id);

function setup({ needsMeasured, open = false } = {}) {
  const t = { calls: [], rows: [], jobs: [] };
  const stop = (name) => async () => { t.calls.push(name); throw new Error(`STOP:${name}`); };
  t.ads = {
    cfg: { testProxyIds: [] },
    getActive: async () => { t.calls.push('getActive'); return { active: open }; },
    getProfileConfig: async () => { t.calls.push('config'); return { profile: {}, ua: 'x' }; },
    withProfile: stop('measure'),
    getCookies: stop('cookies'),
    call: async (cmd) => { t.calls.push(cmd); return { list: [] }; },
  };
  t.actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */,
    ads: t.ads, needsMeasured, state: { gate: {} }, persist: () => {},
    monitor: { profiles: [PROFILE], openIds: new Set(open ? [ID] : []), profile: (id) => (id === ID ? PROFILE : null), tick: () => {} },
    jobs: { create: (job) => { t.jobs.push(job); return { id: 1 }; }, claims: new Map() },
    store: { byProfile: () => ({ email: 'test-unit@example.com' }), all: () => [] },
  });
  const ctx = { job: { id: 1 }, update: (...a) => t.rows.push(a), log: () => {}, checkCancel: () => {} };
  t.run = () => t.jobs.at(-1).run(ctx);
  t.last = () => t.rows.at(-1);
  return t;
}

test('the fact comes from the platform traits', () => {
  assert.equal(hostNeedsMeasuredBundle('mac'), HOST_TRAITS.mac.rebuildNeedsMeasurement);
  assert.equal(hostNeedsMeasuredBundle('windows'), HOST_TRAITS.windows.rebuildNeedsMeasurement);
  assert.equal(hostNeedsMeasuredBundle('linux'), false);
});

test('export measures on a host that needs it, whatever the request says', async () => {
  for (const body of [{}, { measure: false }]) {
    const t = setup({ needsMeasured: true });
    t.actions.export({ profileIds: [ID], ...body });
    await t.run();
    assert.ok(t.calls.includes('measure'), JSON.stringify(body));
    assert.equal(t.last()[2], 'Lỗi. Xem log máy chủ');
  }
});

test('export elsewhere keeps the request: unmeasured unless asked', async () => {
  const t = setup({ needsMeasured: false });
  t.actions.export({ profileIds: [ID] });
  await t.run();
  assert.ok(!t.calls.includes('measure'));
  assert.ok(t.calls.includes('cookies'));
});

test('export of an open profile that must be measured says to close it and reads nothing', async () => {
  const t = setup({ needsMeasured: true, open: true });
  t.actions.export({ profileIds: [ID] });
  await t.run();
  assert.equal(t.last()[1], 'error');
  assert.match(t.last()[2], /đang mở.*Đóng/);
  assert.deepEqual(t.calls, ['getActive']);
});

test('first save of an open profile is put off on a host that needs a measurement', async () => {
  const t = setup({ needsMeasured: true, open: true });
  t.actions.saveFirst({ profileId: ID });
  await t.run();
  assert.equal(t.last()[1], 'warn');
  assert.match(t.last()[2], /CHƯA lưu.*đang mở/);
  assert.ok(!t.calls.includes('config') && !t.calls.includes('cookies'), t.calls.join());
  assert.deepEqual(bundlesOf(ID), []);
});

test('first save of an open profile elsewhere still saves without the measurement', async () => {
  const t = setup({ needsMeasured: false, open: true });
  t.actions.saveFirst({ profileId: ID });
  await t.run();
  assert.ok(t.calls.includes('config') && t.calls.includes('cookies'), t.calls.join());
  assert.ok(!t.calls.includes('measure'));
});

test('the refusal is told in Vietnamese with what to do', () => {
  const err = Object.assign(new Error('Not creating a profile…'), { code: 'UNMEASURED_BUNDLE' });
  const text = unmeasuredRefusalText(err);
  assert.match(text, /Chưa tạo gì/);
  assert.match(text, /chưa đo fingerprint/);
  assert.match(text, /Đóng.*Xuất/);
  assert.match(text, /thùng rác/);
  assert.doesNotMatch(text, /node src\/cli/);
  assert.match(unmeasuredRefusalText(err, { measuredFile: 'a.json' }), /a\.json/);
  assert.equal(unmeasuredRefusalText(new Error('other')), null);
});

for (const kind of ['import', 'restore']) {
  test(`${kind} of an unmeasured bundle: the row carries the plain refusal and nothing is created`, { skip: !hostNeedsMeasuredBundle() }, async (tc) => {
    const file = withBundle(tc, null);
    const t = setup({ needsMeasured: true });
    t.actions[kind]({ files: [file], recreate: true });
    const result = await t.run();
    assert.equal(result.failed, 1);
    assert.equal(t.last()[1], 'error');
    assert.match(t.last()[2], /Chưa tạo gì.*chưa đo fingerprint/s);
    assert.deepEqual(t.calls.filter((c) => /create|measure/.test(c)), []);
  });
}

test('the refusal names a measured bundle of the same profile when there is one', { skip: !hostNeedsMeasuredBundle() }, async (tc) => {
  const bad = withBundle(tc, null);
  const good = withBundle(tc, { measured: { userAgent: 'x' }, gaps: [] }, `${ID}-unit-measured.json`);
  const t = setup({ needsMeasured: true });
  t.actions.import({ files: [bad] });
  await t.run();
  assert.ok(t.last()[2].includes(good), t.last()[2]);
});

async function refresh({ needsMeasured, open = false, saved = false, failed = false, retryMs, tc }) {
  if (saved) {
    withBundle(tc, null);
    assert.equal(bundlesOf(ID).length, 1, 'the fixture lists as a saved bundle');
  }
  const missing = [];
  const retention = createRetention({
    ads: { getCookies: async () => [], getActive: async () => ({ active: open }) },
    store: { byProfile: () => ({}) },
    monitor: { profilesAt: 1, profile: () => PROFILE, openIds: new Set() },
    jobs: { claims: new Map() }, state: {}, persist: () => {},
    needsMeasured, retryMs, onMissing: (id) => missing.push(id),
  });
  if (failed) retention.firstSaveFailed(ID);
  await retention.sync([ID]);
  return missing;
}

test('refresh: a missing first save waits for the close where it must measure (asked live, not from the monitor)', async (tc) => {
  assert.deepEqual(await refresh({ needsMeasured: true, tc }), [ID]);
  assert.deepEqual(await refresh({ needsMeasured: true, open: true, tc }), []);
  assert.deepEqual(await refresh({ needsMeasured: false, open: true, tc }), [ID]);
});

test('refresh: after a failed first save the profile is not reopened again at once', async (tc) => {
  for (const needsMeasured of [true, false]) assert.deepEqual(await refresh({ needsMeasured, failed: true, tc }), []);
  assert.deepEqual(await refresh({ needsMeasured: true, failed: true, retryMs: 0, tc }), [ID]);
});

test('refresh: an unmeasured bundle already saved is left alone (no unasked opening)', async (tc) => {
  assert.deepEqual(await refresh({ needsMeasured: true, saved: true, tc }), []);
});

test('a failed first save tells the refresh', async () => {
  const t = setup({ needsMeasured: true });
  const failed = [];
  t.actions.retention = { firstSaveFailed: (id) => failed.push(id) };
  t.actions.saveFirst({ profileId: ID });
  await t.run();
  assert.equal(t.last()[1], 'warn');
  assert.deepEqual(failed, [ID]);
});

test('restore of an unmeasured bundle gone from the recycle bin does not send the user to recreate it', async (tc) => {
  const file = withBundle(tc, null);
  const t = setup({ needsMeasured: true });
  t.ads.getProfile = async () => null;
  t.actions.restore({ files: [file] });
  await t.run();
  assert.equal(t.last()[1], 'error');
  assert.match(t.last()[2], /Không còn trong thùng rác\. Cookie còn/);
  assert.doesNotMatch(t.last()[2], /Kho tài khoản|sẽ tạo profile mới/);
});

test('closing from the dashboard asks for the save at once: the poll never sees that close', async () => {
  const t = setup({ needsMeasured: true });
  const synced = [];
  t.actions.retention = { sync: (ids) => synced.push(...ids) };
  t.actions.close({ profileIds: [ID] });
  assert.equal(typeof t.jobs.at(-1).after, 'function');
  t.jobs.at(-1).after();
  assert.deepEqual(synced, [ID]);
});

test('closing elsewhere is as before: nothing runs after it', () => {
  const t = setup({ needsMeasured: false });
  t.actions.close({ profileIds: [ID] });
  assert.equal(t.jobs.at(-1).after, undefined);
});

test('deferred save of an open profile: promises the automatic save only when nothing is saved yet', async (tc) => {
  const t = setup({ needsMeasured: true, open: true });
  const cleared = [];
  t.actions.retention = { firstSaveDeferred: (id) => cleared.push(id) };
  t.actions.saveFirst({ profileId: ID });
  await t.run();
  assert.match(t.last()[2], /tự lưu/);
  assert.deepEqual(cleared, [ID]);
  withBundle(tc, null);
  t.actions.saveFirst({ profileId: ID });
  await t.run();
  assert.match(t.last()[2], /CHƯA lưu bản mới.*bấm "Xuất"/);
  assert.doesNotMatch(t.last()[2], /tự lưu/);
  assert.deepEqual(cleared, [ID]);
});

test('refresh: a deferred save lifts the wait left by an earlier failure', async () => {
  const missing = [];
  const retention = createRetention({
    ads: { getActive: async () => ({ active: false }) }, store: { byProfile: () => ({}) },
    monitor: { profilesAt: 1, profile: () => PROFILE }, jobs: { claims: new Map() }, state: {}, persist: () => {},
    needsMeasured: true, onMissing: (id) => missing.push(id),
  });
  retention.firstSaveFailed(ID);
  retention.firstSaveDeferred(ID);
  await retention.sync([ID]);
  assert.deepEqual(missing, [ID]);
});
