// Plan limit follows AdsPower (owner 2026-12-02): env override, else the number from AdsPower's
// last refusal, else unknown. Unknown never blocks on the dashboard's side.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envLimit, learnedLimit, learnLimitFrom, planLimit, planLimitInfo, slotText, PLAN_LIMIT } from './vault.js';
import { createActions, quotaRefusal } from './actions.js';

const REFUSAL = 'If the number of imported accounts exceeds the limit of 52, please delete some accounts and try again';
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-limit-')), 'plan-limit.json');

test('UI_PROFILE_LIMIT wins when it is a positive integer, and is ignored otherwise', () => {
  const file = tmpFile();
  learnLimitFrom(REFUSAL, { file });
  assert.equal(planLimit({ env: { UI_PROFILE_LIMIT: '60' }, file, used: 25 }), 60);
  assert.equal(planLimitInfo({ env: { UI_PROFILE_LIMIT: '60' }, file }).source, 'env');
  for (const bad of ['', '0', '-3', 'abc', '2.5']) assert.equal(envLimit({ UI_PROFILE_LIMIT: bad }), null, bad);
  assert.equal(planLimit({ env: { UI_PROFILE_LIMIT: 'abc' }, file, used: 25 }), 52);
});

test('the limit is learned from an AdsPower refusal and kept in a file', () => {
  const file = tmpFile();
  assert.equal(planLimit({ env: {}, file }), null, 'nothing learned yet: unknown, no default 22');
  assert.equal(learnLimitFrom('network error', { file }), null);
  assert.equal(fs.existsSync(file), false);
  assert.equal(learnLimitFrom(REFUSAL, { file, now: 123 }), 52);
  assert.deepEqual(learnedLimit(file), { limit: 52, at: 123, message: REFUSAL });
  assert.deepEqual(planLimitInfo({ env: {}, file, used: 25 }), { limit: 52, source: 'learned', learnedAt: 123, disproved: null });
  // A newer refusal replaces it.
  learnLimitFrom('... exceeds the limit of 22 ...', { file });
  assert.equal(planLimit({ env: {}, file }), 22);
});

test('a live count above the limit proves it wrong: unknown', () => {
  const file = tmpFile();
  learnLimitFrom('exceeds the limit of 22', { file });
  assert.deepEqual(planLimitInfo({ env: {}, file, used: 25 }), { limit: null, source: null, learnedAt: null, disproved: { limit: 22, source: 'learned' } });
  assert.equal(planLimit({ env: { UI_PROFILE_LIMIT: '22' }, file, used: 25 }), null);
  assert.equal(planLimit({ env: {}, file, used: 22 }), 22, 'full is not wrong');
});

test('display text: known shows free slots, unknown invents no limit', () => {
  assert.equal(slotText(25, 52), '25/52 · 27 chỗ trống');
  assert.equal(slotText(52, 52), '52/52 · 0 chỗ trống');
  assert.equal(slotText(25, null), '25 profile · hạn mức chưa biết (AdsPower không trả qua API)');
  assert.equal(slotText(25, 22), '25 profile · hạn mức chưa biết (AdsPower không trả qua API)');
});

test('PLAN_LIMIT is still exported (snapshot, never the old default 22 unless configured or learned)', () => {
  assert.ok(PLAN_LIMIT === null || Number.isInteger(PLAN_LIMIT));
});

test('quota refusals are reworded and learned; a restore refusal without a number is reworded only', () => {
  const file = tmpFile();
  assert.match(quotaRefusal(REFUSAL, { file }), /chỉ cho 52 profile/);
  assert.equal(planLimit({ env: {}, file }), 52);
  const file2 = tmpFile();
  assert.match(quotaRefusal('after restoration the number of profiles exceeds the package limit', { file: file2 }), /không nêu số/);
  assert.equal(planLimit({ env: {}, file: file2 }), null);
  assert.equal(quotaRefusal('boom', { file: file2 }), null);
});

function actionsWith({ file, used, createProfile }) {
  const made = [];
  const actions = createActions({
    ads: {
      call: async () => ({ list: [{ proxy_id: '7' }] }),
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

test('unknown limit: the dashboard does not block create on its own', () => withCountry(() => {
  const { actions, made } = actionsWith({ file: tmpFile(), used: 25 });
  actions.createFor({ emails: ['a@x.com', 'b@x.com'] });
  assert.equal(made.length, 1);
}));

test('known limit: the pre-check still refuses when full; a disproved limit does not block', () => withCountry(() => {
  const file = tmpFile();
  learnLimitFrom('exceeds the limit of 26', { file });
  const { actions, made } = actionsWith({ file, used: 25 });
  actions.createFor({ emails: ['a@x.com'] });
  assert.throws(() => actions.createFor({ emails: ['a@x.com', 'b@x.com'] }), (e) => e.status === 409 && /còn 1\/26 chỗ trống, cần 2/.test(e.message));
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
  assert.match(err[2], /AdsPower từ chối: tài khoản AdsPower chỉ cho 52 profile/);
  assert.match(err[2], /exceeds the limit of 52/);
  assert.equal(planLimit({ env: {}, file, used: 25 }), 52);
}));
