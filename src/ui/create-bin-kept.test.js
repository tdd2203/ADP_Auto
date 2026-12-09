// "Tạo profile" with an email that already exists (owner 2026-12-07, «Có, sửa đi»): the whole recycle bin is read only
// when it could change what happens (actions.js KEPT_BIN_MS), and each AdsPower list is read once for the checks.
// Fake AdsPower, invented data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActions, KEPT_BIN_MS } from './actions.js';

const dirs = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function setup({ kept, bin = [], accounts = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-bin-kept-'));
  dirs.push(dir);
  const t = { calls: [], made: [], jobs: [], accounts: [...accounts] };
  const proxies = ['1', '2'].map((id) => ({ proxy_id: id, type: 'http', host: `p${id}.example`, port: '1' }));
  const store = {
    find: (e) => t.accounts.find((a) => a.email === String(e).toLowerCase()) ?? null,
    all: () => t.accounts, removed: () => [], byProfile: (id) => t.accounts.find((a) => a.profileId === id) ?? null, settings: { proxyLimit: 1 },
    add: (list) => {
      const added = list.filter((e) => !store.find(e)).map((email) => ({ email, profileId: null, proxyId: null }));
      t.accounts.push(...added);
      return { added, existing: [], invalid: [] };
    },
    link: (email, id, proxyId) => Object.assign(store.find(email), { profileId: id, proxyId }),
  };
  t.actions = createActions({
    reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */, listMailboxes: async () => null /* never the real email system */, proxyBook: false,
    keptBin: typeof kept === 'function' ? kept : () => kept,
    ads: {
      cfg: { testProxyIds: [] },
      call: async (cmd) => {
        t.calls.push(cmd);
        if (cmd === 'get-proxy-list') return { list: proxies };
        if (cmd === 'get-recycle-bin-list') return { list: bin };
        return { list: [] };
      },
      proxyCountries: async () => new Map(proxies.map((p) => [p.proxy_id, { country: 'VN' }])),
      listProfiles: async () => { t.calls.push('get-browser-list'); return []; },
      createProfile: async (b) => { t.made.push(b.name); return { profile_id: `n${t.made.length}`, profile_no: String(t.made.length) }; },
      updateProfile: async () => ({}), getActive: async () => ({ active: false }),
    },
    state: { gate: {} }, persist: () => {}, store, needsMeasured: false, limitFile: path.join(dir, 'plan.json'),
    monitor: { profiles: [], raw: [], groups: [], openIds: new Set(), profile: () => null, tick: async () => {}, publish: () => {}, emailFor: () => '' },
    jobs: { create: (job) => { t.jobs.push(job); return { id: t.jobs.length }; }, claims: new Map() },
    runGate: async () => ({ ok: true, passed: 1, total: 1, fails: [], reported: [], identity: null, score: null }),
  });
  t.binReads = () => t.calls.filter((c) => c === 'get-recycle-bin-list').length;
  return t;
}
const young = (names) => ({ at: Date.now() - 1000, names: new Set(names) });

test('a new email that the kept copy of the bin does not hold: the bin is not read; each list is read once', async () => {
  const t = setup({ kept: young(['khac@x.com']) });
  await t.actions.quickCreate({ mode: 'email', emails: ['moi@x.com'] });
  assert.equal(t.binReads(), 0);
  assert.equal(t.calls.filter((c) => c === 'get-proxy-list').length, 1, 'saved proxies: one read for every check');
  assert.equal(t.calls.filter((c) => c === 'get-browser-list').length, 1, 'profile list: one read for every check');
  assert.equal(t.jobs.length, 1);
});

test('the kept copy holds the name: the bin is read fresh, and the link is decided on that read', async () => {
  const t = setup({ kept: young(['moi@x.com']), bin: [{ profile_id: 'b1', profile_no: '9', name: 'moi@x.com' }] });
  await t.actions.quickCreate({ mode: 'email', emails: ['moi@x.com'] });
  assert.equal(t.binReads(), 1);
  assert.equal(t.accounts.find((a) => a.email === 'moi@x.com').profileId, 'b1', 'linked to the trashed profile, none made');
  // held by the kept copy, gone from the fresh read (restored or expired since): a new profile, no link to it
  const g = setup({ kept: young(['moi@x.com']), bin: [] });
  await g.actions.quickCreate({ mode: 'email', emails: ['moi@x.com'] });
  assert.equal(g.binReads(), 1);
  assert.equal(g.accounts.find((a) => a.email === 'moi@x.com').profileId, null);
});

test('no kept copy, an old one, or one that throws: the bin is read whole as before', async () => {
  for (const kept of [null, { at: Date.now() - KEPT_BIN_MS - 1, names: new Set() }, { at: NaN, names: new Set() }]) {
    const t = setup({ kept });
    await t.actions.quickCreate({ mode: 'email', emails: ['moi@x.com'] });
    assert.equal(t.binReads(), 1);
  }
  const broken = setup({ kept: () => { throw new Error('tệp bận'); } });
  await broken.actions.quickCreate({ mode: 'email', emails: ['moi@x.com'] });
  assert.equal(broken.binReads(), 1);
});

test('an email already in the vault is never linked by name: the bin is not read at all', async () => {
  const t = setup({ kept: null, accounts: [{ email: 'kho@x.com', profileId: null, proxyId: null }] });
  await t.actions.quickCreate({ mode: 'email', emails: ['kho@x.com'] });
  assert.equal(t.binReads(), 0);
  assert.equal(t.jobs.length, 1);
});

test('server: only a kept copy read after the last job that may change the bin counts', () => {
  const server = fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8');
  assert.match(server, /createActions\(\{[^}]*keptBin \}\)/);
  assert.match(server, /if \(!BIN_KEEPS\.has\(job\.kind\)\) binChangedAt = Date\.now\(\)/);
  assert.match(server, /j\.status === 'running' && !BIN_KEEPS\.has\(j\.kind\)/);
  assert.doesNotMatch(server.match(/const BIN_KEEPS = new Set\(\[([^\]]*)\]\)/)[1], /delete|retire|restore|renew|remove/);
});

test('the kept bin is dated by the start of its build less BIN_TTL_MS, never by when it was written (grader 2026-12-07)', async () => {
  const { createDataSources } = await import('./data-sources.js');
  const { BIN_TTL_MS } = await import('./vault.js');
  let t = 1_000_000;
  const synced = [];
  const db = { source: () => null, kvGet: () => null, kvSet: () => {}, markOk: () => {}, markFail: () => {}, syncBin: (bin, at) => synced.push(at), readMailboxes: () => null, readDomains: () => null };
  const sources = createDataSources({ db, now: () => t, mail: { mailboxes: async () => [], mailDomains: async () => null },
    buildVault: async ({ observe }) => { t += 5_000; observe({ bin: [] }); t += 3_000; return {}; } });
  await sources.vault.read();
  assert.deepEqual(synced, [1_000_000 - BIN_TTL_MS]);
});
