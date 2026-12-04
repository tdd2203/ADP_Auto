// The opens this folder makes by itself pass the options that keep AdsPower's start page from loading.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportProfile } from './export.js';
import { compareWithBundle } from './fingerprint.js';
import { verifyProfile } from './verify.js';
import { NO_START_PAGE } from './open-options.js';

const STOP = new Error('stop at the open');
/** The options each function hands to withProfile; nothing is opened. */
async function openOptionsOf(run) {
  let seen;
  const ads = {
    cfg: { headless: '1' },
    getProfileConfig: async () => ({ profile: {}, ua: 'ua' }),
    getActive: async () => ({ active: false }),
    withProfile: async (id, fn, options) => { seen = options; throw STOP; },
  };
  await assert.rejects(run(ads), (err) => err === STOP);
  return seen;
}

test('NO_START_PAGE turns both of AdsPower\'s own pages off and leaves the tabs alone', () => {
  assert.deepEqual({ ...NO_START_PAGE }, { ip_tab: '0', proxy_detection: '0' });
});

test('export with a measurement opens without the start page, hidden by default and shown on request', async () => {
  assert.deepEqual(await openOptionsOf((ads) => exportProfile(ads, 'p', { measure: true })), { ip_tab: '0', proxy_detection: '0' });
  assert.deepEqual(await openOptionsOf((ads) => exportProfile(ads, 'p', { measure: true, show: true })), { ip_tab: '0', proxy_detection: '0', headless: '0' });
});

test('compare opens without the start page, in the window mode of the source measurement', async () => {
  const run = (mode) => openOptionsOf((ads) => compareWithBundle(ads, 'p', { fingerprint: { measured: { mode } } }));
  assert.deepEqual(await run('hidden'), { ip_tab: '0', proxy_detection: '0', headless: '1' });
  assert.deepEqual(await run('visible'), { ip_tab: '0', proxy_detection: '0', headless: '0' });
});

test('verify opens without the start page; the caller\'s options win', async () => {
  assert.deepEqual(await openOptionsOf((ads) => verifyProfile(ads, 'p', 'example.com')), { ip_tab: '0', proxy_detection: '0' });
  assert.deepEqual(await openOptionsOf((ads) => verifyProfile(ads, 'p', 'example.com', { headless: '0', proxy_detection: '1' })), { ip_tab: '0', proxy_detection: '1', headless: '0' });
});
