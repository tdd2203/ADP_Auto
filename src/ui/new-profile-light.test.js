// "Tạo profile" on the dashboard makes the new profile light (owner 2026-12-04) after its gate and before
// anything else is written; a failure is said in the row. Fake AdsPower throughout.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActions } from './actions.js';
import { AdsPower } from '../browser/adspower/index.js';

const PROXIES = [{ proxy_id: '1', type: 'http', host: 'real-a.example', port: '1' }];
const dirs = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function setup({ gateOk = true, appearance = async () => ({}), missing = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-light-'));
  dirs.push(dir);
  const t = { steps: [], rows: [], jobs: [], logs: [] };
  const ads = {
    cfg: { testProxyIds: [] },
    call: async (cmd) => ({ list: cmd === 'get-proxy-list' ? PROXIES : [] }),
    proxyCountries: async () => new Map([['1', { country: 'VN', source: 'profiles', measuredAt: null }]]),
    listProfiles: async () => [],
    createProfile: async () => ({ profile_id: 'n1', profile_no: '101', chrome_version: '155' }),
    setNewProfileAppearance: async (id) => { t.steps.push(`light ${id}`); return appearance(); },
    updateProfile: async (id) => { t.steps.push(`update ${id}`); return {}; },
    getActive: async () => ({ active: false }),
    closeAndConfirm: async () => ({}),
    deleteFreshProfiles: async (ids) => { t.steps.push(`delete ${[].concat(ids)}`); },
  };
  if (missing) delete ads.setNewProfileAppearance;
  const accounts = [];
  const store = {
    find: (e) => accounts.find((a) => a.email === e) ?? null, all: () => accounts, removed: () => [], byProfile: () => null,
    settings: { proxyLimit: 1 }, setStartTabs: () => {}, link: () => {},
    add: (list) => { const added = list.map((email) => ({ email, profileId: null, proxyId: null })); accounts.push(...added); return { added, existing: [], invalid: [] }; },
  };
  const claims = new Map();
  const actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }), listMailboxes: async () => null, proxyBook: false, ads, state: { gate: {} }, persist: () => {}, store, needsMeasured: false, limitFile: path.join(dir, 'limit.json'),
    monitor: { profiles: [], raw: [], groups: [], openIds: new Set(), profile: () => null, tick: async () => {}, publish: () => {}, emailFor: () => '' },
    jobs: { create: (job) => { t.jobs.push(job); return { id: t.jobs.length }; }, claims },
    runGate: async () => ({ ok: gateOk, passed: gateOk ? 26 : 25, total: 26, fails: gateOk ? [] : ['screen'], reported: [], identity: null, score: null }),
  });
  t.create = async () => {
    await actions.quickCreate({ mode: 'email', emails: ['a@x.com'] });
    return t.jobs.at(-1).run({ job: { id: 1 }, update: (...a) => t.rows.push(a), log: (m) => t.logs.push(m), checkCancel: () => {} });
  };
  t.row = () => t.rows.filter((r) => r[0] === 'a@x.com').at(-1);
  return t;
}

test('the class the dashboard runs on has the method the create path calls', () => {
  assert.equal(typeof AdsPower.prototype.setNewProfileAppearance, 'function');
});

test('gate passed: made light first, then the other writes', async () => {
  const t = setup();
  await t.create();
  assert.deepEqual(t.steps.slice(0, 2), ['light n1', 'update n1']);
  // (the row may still warn about the email's first save, which this fake cannot do)
  assert.ok(!String(t.row()[2]).includes('giao diện'));
  assert.ok(!t.logs.some((m) => m.includes('giao diện')));
});

test('light not written: the row warns and says it; the profile is kept', async () => {
  const t = setup({ appearance: async () => { throw new Error('PREFERENCES_BROKEN /somewhere'); } });
  await t.create();
  assert.equal(t.row()[1], 'warn');
  // the save failure (this fake cannot save) is kept, the appearance failure is added
  assert.equal(t.row()[2], 'CHƯA lưu được dữ liệu · CHƯA đặt giao diện sáng');
  assert.ok(t.logs.includes('Chưa đặt giao diện sáng. Đặt trong Chrome'));
  assert.ok(!t.logs.some((m) => m.includes('somewhere')));
  assert.ok(!t.steps.some((s) => s.startsWith('delete')));
});

test('an AdsPower layer without the step is said too, never skipped in silence', async () => {
  const t = setup({ missing: true });
  await t.create();
  assert.equal(t.row()[1], 'warn');
  assert.ok(String(t.row()[2]).includes('CHƯA đặt giao diện sáng'));
});

test('gate failed: nothing is written, so the empty profile can still be deleted', async () => {
  const t = setup({ gateOk: false });
  await t.create().catch(() => {});
  assert.deepEqual(t.steps, ['delete n1']);
});
