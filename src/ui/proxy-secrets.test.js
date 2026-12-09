// What the page gets about proxies: GET /api/vault (its "proxies" and each account's "proxy") and
// GET /api/proxy-countries. AdsPower's proxy list carries the login (user / password); none of it may reach the page.
// Fake AdsPower, fake proxy login strings; exact key sets so a new field has to be added here on purpose.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildVault } from './vault.js';
import { proxyCountryList } from './new-profile-config.js';

const USER = 'fakeuser-q81';
const PASSWORD = 'FAKE-proxy-Pw-55x';
const RAW = [
  { proxy_id: '1', type: 'http', host: 'real-a.example', port: '8000', user: USER, password: PASSWORD, proxy_user: USER, proxy_password: PASSWORD, remark: 'r' },
  { proxy_id: '7', type: 'socks5', host: 'test-a.example', port: '9000', user: USER, password: PASSWORD, proxy_user: USER, proxy_password: PASSWORD },
];
const ads = {
  cfg: { testProxyIds: ['7'] },
  call: async (cmd) => ({ list: cmd === 'get-proxy-list' ? RAW : [] }),
  // what the wrapper's map may hold: extra fields (even a login) must not pass through
  proxyCountries: async () => new Map([
    ['1', { country: 'VN', source: 'profiles', measuredAt: null, user: USER, password: PASSWORD }],
    ['7', { error: 'PROXY_COUNTRY_UNMEASURED', message: 'chưa đo', proxy: `${USER}:${PASSWORD}` }],
  ]),
};

test('/api/vault: each proxy has exactly the public keys; no proxy user or password anywhere in the JSON', async () => {
  delete process.env.EMAIL_API_KEY; // no mailbox call from a test
  const accounts = [{ email: 'a@example.com', profileId: null, proxyId: '1', addedAt: 1 }];
  const store = { all: () => accounts, removed: () => [], settings: { proxyLimit: 2 } };
  const monitor = { profilesAt: 1, profiles: [], raw: [], openIds: new Set(), profile: () => null, tick: async () => {} };
  const state = { fidelity: {}, gate: {}, login: {}, scores: [] };
  const v = await buildVault({ ads, monitor, state, store });
  assert.equal(v.proxies.length, 2);
  for (const p of v.proxies) {
    assert.deepEqual(Object.keys(p).sort(), ['accounts', 'host', 'id', 'needsChange', 'others', 'port', 'removed', 'test', 'type', 'used', 'users']);
  }
  assert.deepEqual(Object.keys(v.accounts[0].proxy).sort(), ['host', 'id', 'limit', 'needsChange', 'test', 'type', 'used']);
  const json = JSON.stringify({ vault: v });
  assert.ok(!json.includes(PASSWORD), 'no proxy password');
  assert.ok(!json.includes(USER), 'no proxy user');
});

test('/api/proxy-countries: only id, country, reason; no proxy user or password', async () => {
  const list = await proxyCountryList(ads, []);
  assert.deepEqual(list.map((p) => Object.keys(p).sort()), [['country', 'id', 'reason'], ['country', 'id', 'reason']]);
  assert.equal(list[0].country, 'VN');
  const json = JSON.stringify({ proxies: list });
  assert.ok(!json.includes(PASSWORD) && !json.includes(USER));
});

test('the server sends exactly these two builders for the two routes', () => {
  const server = fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8');
  assert.match(server, /pathname === '\/api\/vault'\) \{\s*if \(!sources\) return sendJson\(res, 200, \{ vault: await buildVault\(/);
  assert.match(server, /pathname === '\/api\/proxy-countries'\) return sendJson\(res, 200, await newProfileConfig\.proxies\(/);
  const cfg = fs.readFileSync(new URL('./new-profile-config.js', import.meta.url), 'utf8');
  assert.match(cfg, /createSwr\(\(\) => proxyCountryList\(ads, rawProfiles\(\)\)/);
});
