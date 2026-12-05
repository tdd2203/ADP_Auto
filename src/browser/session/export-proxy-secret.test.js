// exportProfile must ask getProfileConfig for the full record (proxy password included): the bundle used by
// retire / restore recreates the profile with it. The real getProfileConfig withholds it unless asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportProfile } from './export.js';

const SECRET = 'pw-secret-for-test';
const WITHHELD = ['proxy_password', 'proxy_url'];

/** Fake ads: like the real one, reading a withheld proxy field throws unless includeProxyPassword === true. */
function fakeAds(calls) {
  const record = {
    profile_id: 'p1', name: 'n',
    user_proxy_config: { proxy_soft: 'other', proxy_type: 'http', proxy_host: 'h', proxy_port: '1', proxy_user: 'u', proxy_password: SECRET },
  };
  return {
    getProfileConfig: async (id, options = {}) => {
      calls.push(options);
      const full = options.includeProxyPassword === true;
      const cfg = Object.fromEntries(Object.entries(record.user_proxy_config).filter(([k]) => full || !WITHHELD.includes(k)));
      return {
        profile: { ...record, user_proxy_config: new Proxy(cfg, {
          get(t, k) {
            if (!full && WITHHELD.includes(k)) throw Object.assign(new Error('withheld'), { code: 'PROXY_SECRET_WITHHELD' });
            return t[k];
          },
        }) },
        ua: 'Mozilla/5.0 Chrome/155.0.1.2',
      };
    },
    getCookies: async () => '[]',
    getKernelSettings: () => ({ versions: [{ version: '155' }] }),
    assertChromeKernelDownloaded: async () => {},
  };
}

test('exportProfile asks getProfileConfig for the proxy password, exactly true', async () => {
  const calls = [];
  await exportProfile(fakeAds(calls), 'p1');
  assert.equal(calls.length, 1);
  assert.strictEqual(calls[0].includeProxyPassword, true);
});

test('with a withholding getProfileConfig the export succeeds and the bundle holds the proxy password', async () => {
  const bundle = await exportProfile(fakeAds([]), 'p1');
  assert.equal(bundle.config.user_proxy_config.proxy_password, SECRET);
});
