// The dashboard's "create profile" needs the proxy's country (new profiles are never created without one).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createActions } from './actions.js';

const made = [];
const actions = createActions({
  ads: {}, state: {}, persist: () => {}, monitor: { profiles: [], openIds: new Set() },
  jobs: { create: (job) => { made.push(job); return { id: 1 }; } },
  store: { find: (email) => ({ email }), all: () => [], settings: { proxyLimit: 1 } },
});

test('createFor refuses before anything happens when UI_NEW_PROFILE_COUNTRY is missing or unknown', () => {
  const before = process.env.UI_NEW_PROFILE_COUNTRY;
  try {
    for (const value of [undefined, '', 'SG']) {
      if (value === undefined) delete process.env.UI_NEW_PROFILE_COUNTRY;
      else process.env.UI_NEW_PROFILE_COUNTRY = value;
      assert.throws(() => actions.createFor({ emails: ['a@x.com'] }), (e) => e.status === 400 && /UI_NEW_PROFILE_COUNTRY/.test(e.message));
    }
    assert.equal(made.length, 0);
    process.env.UI_NEW_PROFILE_COUNTRY = 'vn';
    actions.createFor({ emails: ['a@x.com'] });
    assert.equal(made.length, 1);
  } finally {
    if (before === undefined) delete process.env.UI_NEW_PROFILE_COUNTRY;
    else process.env.UI_NEW_PROFILE_COUNTRY = before;
  }
});

test('a profile created but not fully set up is linked to the email, so it is not orphaned or made twice', async () => {
  const links = [];
  const jobsMade = [];
  const broken = createActions({
    ads: {
      call: async () => ({ list: [{ proxy_id: '7' }] }),
      listProfiles: async () => [],
      createProfile: async () => { throw Object.assign(new Error('boom'), { profile: { profile_id: 'p1' } }); },
      cfg: { testProxyIds: [] },
    },
    state: {}, persist: () => {}, monitor: { profiles: [], openIds: new Set(), tick: () => {} },
    jobs: { create: (job) => { jobsMade.push(job); return { id: 1 }; } },
    store: { find: (email) => ({ email, proxyId: '7' }), all: () => [], removed: () => [], settings: { proxyLimit: 1 }, link: (...a) => links.push(a) },
  });
  const before = process.env.UI_NEW_PROFILE_COUNTRY;
  process.env.UI_NEW_PROFILE_COUNTRY = 'VN';
  try {
    broken.createFor({ emails: ['a@x.com'] });
    const seen = [];
    const ctx = { update: (...a) => seen.push(a), log: (...a) => seen.push(a), checkCancel: () => {} };
    await jobsMade[0].run(ctx).catch((e) => seen.push([e.message]));
    assert.deepEqual(links, [['a@x.com', 'p1', '7']], JSON.stringify(seen));
    assert.match(JSON.stringify(seen), /p1 đã tạo và đã gắn/);
  } finally {
    if (before === undefined) delete process.env.UI_NEW_PROFILE_COUNTRY;
    else process.env.UI_NEW_PROFILE_COUNTRY = before;
  }
});
