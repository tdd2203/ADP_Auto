// The country of a new profile comes from its proxy (ads.proxyCountries), never from the page, .env or a saved choice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createActions, proxyCountryOf, countryReason } from './actions.js';

test('createFor no longer needs a country up front: the job reads it from the proxies', () => {
  const before = process.env.UI_NEW_PROFILE_COUNTRY;
  delete process.env.UI_NEW_PROFILE_COUNTRY;
  try {
    const made = [];
    const actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */, listMailboxes: async () => null, /* never the real email system */ proxyBook: false,   ads: {}, state: {}, persist: () => {}, monitor: { profiles: [], openIds: new Set() },
      jobs: { create: (job) => { made.push(job); return { id: 1 }; } },
      store: { find: (email) => ({ email }), all: () => [], settings: { proxyLimit: 1 } },
    });
    actions.createFor({ emails: ['a@x.com'] });
    assert.equal(made.length, 1);
  } finally {
    if (before !== undefined) process.env.UI_NEW_PROFILE_COUNTRY = before;
  }
});

test('proxyCountryOf: measured and in the language table, else null with a plain reason', () => {
  const m = new Map([
    ['1', { country: 'VN', source: 'open', measuredAt: '2026-12-03T00:00:00Z' }],
    ['2', { error: 'PROXY_COUNTRY_UNMEASURED', message: 'x' }],
    ['3', { error: 'PROXY_COUNTRY_CONFLICT', message: 'x', countries: ['US', 'VN'] }],
    ['4', { country: 'ZZ', source: 'profiles', measuredAt: null }],
  ]);
  assert.equal(proxyCountryOf(m, 1), 'VN');
  for (const id of ['2', '3', '4', '9']) assert.equal(proxyCountryOf(m, id), null, id);
  assert.match(countryReason(m, '2'), /^chưa rõ nước$/);
  assert.match(countryReason(m, '3'), /^nước ghi mâu thuẫn$/);
  assert.match(countryReason(m, '4'), /^ZZ chưa hỗ trợ$/);
});

test('a profile created but not fully set up is linked to the email, so it is not orphaned or made twice', async () => {
  const links = [];
  const jobsMade = [];
  const broken = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */, listMailboxes: async () => null, /* never the real email system */ proxyBook: false, ads: {
      call: async () => ({ list: [{ proxy_id: '7', type: 'http' }] }),
      proxyCountries: async () => new Map([['7', { country: 'VN', source: 'profiles', measuredAt: null }]]),
      listProfiles: async () => [],
      createProfile: async () => { throw Object.assign(new Error('boom'), { profile: { profile_id: 'p1' } }); },
      cfg: { testProxyIds: [] },
    },
    state: {}, persist: () => {}, monitor: { profiles: [], openIds: new Set(), tick: () => {} },
    jobs: { create: (job) => { jobsMade.push(job); return { id: 1 }; } },
    store: { find: (email) => ({ email, proxyId: '7' }), all: () => [], removed: () => [], settings: { proxyLimit: 1 }, link: (...a) => links.push(a) },
  });
  broken.createFor({ emails: ['a@x.com'] });
  const seen = [];
  const ctx = { update: (...a) => seen.push(a), log: (...a) => seen.push(a), checkCancel: () => {} };
  await jobsMade[0].run(ctx).catch((e) => seen.push([e.message]));
  assert.deepEqual(links, [['a@x.com', 'p1', '7']], JSON.stringify(seen));
  const said = JSON.stringify(seen);
  for (const text of [/Chưa lưu đủ cài đặt/, /Đã gắn email/, /Xóa profile #p1 rồi tạo lại/]) assert.match(said, text);
});
