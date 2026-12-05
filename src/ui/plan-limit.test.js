// Plan limit (owner 2026-12-02: "mặc định 52. có thể sửa được"): env wins, else the newer of the
// owner's number and AdsPower's last refusal, else 52. A count above the number disproves it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envLimit, learnedLimit, ownerLimit, learnLimitFrom, setOwnerLimit, planLimit, planLimitInfo, slotText, PLAN_LIMIT, DEFAULT_PLAN_LIMIT } from './vault.js';
import { createActions, quotaRefusal } from './actions.js';

const REFUSAL = 'If the number of imported accounts exceeds the limit of 52, please delete some accounts and try again';
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-limit-')), 'plan-limit.json');

test('default is 52 when nothing is set or learned', () => {
  const file = tmpFile();
  assert.equal(DEFAULT_PLAN_LIMIT, 52);
  assert.deepEqual(planLimitInfo({ env: {}, file, used: 25 }), { limit: 52, stated: 52, source: 'default', at: null, disproved: false });
  assert.equal(slotText(25, planLimit({ env: {}, file, used: 25 })), '25/52 · 27 chỗ trống');
});

test('UI_PROFILE_LIMIT wins over the owner and AdsPower, and the owner cannot edit over it', () => {
  const file = tmpFile();
  setOwnerLimit(40, { file, env: {}, now: 1 });
  learnLimitFrom(REFUSAL, { file, now: 2 });
  assert.deepEqual(planLimitInfo({ env: { UI_PROFILE_LIMIT: '60' }, file, used: 25 }), { limit: 60, stated: 60, source: 'env', at: null, disproved: false });
  assert.throws(() => setOwnerLimit(70, { file, env: { UI_PROFILE_LIMIT: '60' } }), (e) => e.status === 409 && /khóa bởi cấu hình máy chủ \(60 profile\)/.test(e.message) && !/UI_PROFILE_LIMIT|\.env/.test(e.message));
  assert.equal(ownerLimit(file).limit, 40, 'refused edit wrote nothing');
  for (const bad of ['', '0', '-3', 'abc', '2.5']) assert.equal(envLimit({ UI_PROFILE_LIMIT: bad }), null, bad);
  assert.equal(planLimit({ env: { UI_PROFILE_LIMIT: 'abc' }, file, used: 25 }), 52, 'invalid env falls through');
});

test('the owner sets the number: validated, persisted', () => {
  const file = tmpFile();
  for (const bad of [0, -1, 2.5, 'abc', '', null, undefined, 10_001]) {
    assert.throws(() => setOwnerLimit(bad, { file, env: {} }), (e) => e.status === 400, String(bad));
  }
  assert.equal(fs.existsSync(file), false);
  assert.equal(setOwnerLimit('60', { file, env: {}, now: 5 }), 60);
  assert.deepEqual(ownerLimit(file), { limit: 60, at: 5 });
  assert.deepEqual(planLimitInfo({ env: {}, file, used: 25 }), { limit: 60, stated: 60, source: 'owner', at: 5, disproved: false });
});

test('owner and learned: the newer one wins, and each write keeps the other', () => {
  const file = tmpFile();
  setOwnerLimit(60, { file, env: {}, now: 10 });
  assert.equal(learnLimitFrom('network error', { file }), null);
  assert.equal(learnLimitFrom(REFUSAL, { file, now: 20 }), 52);
  assert.deepEqual(learnedLimit(file), { limit: 52, at: 20, message: REFUSAL });
  assert.deepEqual(planLimitInfo({ env: {}, file, used: 25 }), { limit: 52, stated: 52, source: 'learned', at: 20, disproved: false });
  setOwnerLimit(70, { file, env: {}, now: 30 });
  assert.equal(learnedLimit(file).limit, 52, 'learned value kept');
  assert.equal(planLimitInfo({ env: {}, file }).source, 'owner');
  assert.equal(planLimit({ env: {}, file }), 70);
});

test('the first file format ({limit, at, message}) still reads as a learned value', () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ limit: 22, at: 3, message: 'x' }));
  assert.deepEqual(learnedLimit(file), { limit: 22, at: 3, message: 'x' });
  setOwnerLimit(52, { file, env: {}, now: 4 });
  assert.equal(planLimit({ env: {}, file }), 52);
  assert.equal(learnedLimit(file).limit, 22);
});

test('a live count above the number proves it wrong: not used to block', () => {
  const file = tmpFile();
  learnLimitFrom('exceeds the limit of 22', { file, now: 1 });
  assert.deepEqual(planLimitInfo({ env: {}, file, used: 25 }), { limit: null, stated: 22, source: 'learned', at: 1, disproved: true });
  assert.equal(planLimit({ env: { UI_PROFILE_LIMIT: '22' }, file, used: 25 }), null);
  assert.equal(planLimit({ env: {}, file, used: 22 }), 22, 'full is not wrong');
  assert.equal(planLimit({ env: {}, file: tmpFile(), used: 60 }), null, 'default 52 disproved too');
});

test('display text: free slots, or the count and a hint to fix the number', () => {
  assert.equal(slotText(25, 52), '25/52 · 27 chỗ trống');
  assert.equal(slotText(52, 52), '52/52 · 0 chỗ trống');
  assert.equal(slotText(25, null), '25 profile · hạn mức đang đặt nhỏ hơn số profile đang có: sửa lại số');
  assert.equal(slotText(25, 22), '25 profile · hạn mức đang đặt nhỏ hơn số profile đang có: sửa lại số');
});

test('PLAN_LIMIT is still exported', () => {
  assert.ok(PLAN_LIMIT === null || Number.isInteger(PLAN_LIMIT));
});

test('quota refusals are reworded and learned; a restore refusal without a number is reworded only', () => {
  const file = tmpFile();
  assert.match(quotaRefusal(REFUSAL, { file }), /chỉ cho 52 profile/);
  assert.equal(learnedLimit(file).limit, 52);
  const file2 = tmpFile();
  assert.match(quotaRefusal('after restoration the number of profiles exceeds the package limit', { file: file2 }), /gói đã đầy/);
  assert.equal(learnedLimit(file2), null);
  assert.equal(quotaRefusal('boom', { file: file2 }), null);
});

function actionsWith({ file, used, createProfile }) {
  const made = [];
  const actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */, listMailboxes: async () => null, /* never the real email system */ proxyBook: false, ads: {
      call: async () => ({ list: [{ proxy_id: '7', type: 'http' }] }),
      proxyCountries: async () => new Map([['7', { country: 'VN', source: 'profiles', measuredAt: null }]]),
      listProfiles: async () => [],
      createProfile: createProfile ?? (async () => { throw new Error('not reached'); }),
      cfg: { testProxyIds: [] },
    },
    state: {}, persist: () => {},
    monitor: { profiles: Array.from({ length: used }, (_, i) => ({ id: `p${i}`, no: String(i), name: `p${i}`, proxy: { host: '10.0.0.1', port: String(1000 + i) } })), openIds: new Set(), tick: () => {} },
    jobs: { create: (job) => { made.push(job); return { id: made.length }; } },
    store: { find: (email) => ({ email, proxyId: '7' }), all: () => [], removed: () => [], settings: { proxyLimit: 99 }, link: () => {} },
    limitFile: file,
  });
  return { actions, made };
}

async function withCountry(fn) {
  const before = { c: process.env.UI_NEW_PROFILE_COUNTRY, l: process.env.UI_PROFILE_LIMIT };
  process.env.UI_NEW_PROFILE_COUNTRY = 'VN';
  delete process.env.UI_PROFILE_LIMIT;
  try {
    await fn();
  } finally {
    if (before.c === undefined) delete process.env.UI_NEW_PROFILE_COUNTRY;
    else process.env.UI_NEW_PROFILE_COUNTRY = before.c;
    if (before.l !== undefined) process.env.UI_PROFILE_LIMIT = before.l;
  }
}

test('default 52: create is allowed while there are slots, refused at 52/52', () => withCountry(() => {
  const { actions, made } = actionsWith({ file: tmpFile(), used: 25 });
  actions.createFor({ emails: ['a@x.com', 'b@x.com'] });
  assert.equal(made.length, 1);
  const full = actionsWith({ file: tmpFile(), used: 52 });
  assert.throws(() => full.actions.createFor({ emails: ['a@x.com'] }), (e) => e.status === 409 && /còn 0\/52/.test(e.message));
}));

test('known limit: the pre-check still refuses when full; a disproved limit does not block', () => withCountry(() => {
  const file = tmpFile();
  learnLimitFrom('exceeds the limit of 26', { file });
  const { actions, made } = actionsWith({ file, used: 25 });
  actions.createFor({ emails: ['a@x.com'] });
  assert.throws(() => actions.createFor({ emails: ['a@x.com', 'b@x.com'] }), (e) => e.status === 409 && /còn 1\/26$/.test(e.message));
  assert.equal(made.length, 1);
  const stale = tmpFile();
  learnLimitFrom('exceeds the limit of 22', { file: stale });
  const r = actionsWith({ file: stale, used: 25 });
  r.actions.createFor({ emails: ['a@x.com'] });
  assert.equal(r.made.length, 1);
}));

test('a create refused by AdsPower is reported plainly and its number is learned', () => withCountry(async () => {
  const file = tmpFile();
  const { actions, made } = actionsWith({ file, used: 25, createProfile: async () => { throw new Error(REFUSAL); } });
  actions.createFor({ emails: ['a@x.com'] });
  const seen = [];
  const ctx = { update: (...a) => seen.push(a), log: () => {}, checkCancel: () => {} };
  await made[0].run(ctx);
  const err = seen.find((a) => a[1] === 'error');
  assert.ok(err, JSON.stringify(seen));
  assert.equal(err[2], 'AdsPower chỉ cho 52 profile');
  assert.equal(planLimit({ env: {}, file, used: 25 }), 52);
}));
