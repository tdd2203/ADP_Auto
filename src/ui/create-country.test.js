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
