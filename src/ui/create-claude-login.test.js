// A profile made with an email whose start pages open Claude logs in right after the create (owner 2026-12-07:
// «nếu chưa đăng nhập thì nó sẽ điền email vào box sau đó lấy link dán vào trình duyệt như trước»).
// Fake AdsPower throughout: this checks that the create hands the new profile to the login job, not the login itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActions, opensClaude } from './actions.js';

const PROXIES = [{ proxy_id: '1', type: 'http', host: 'real-a.example', port: '1' }];
const dirs = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function setup({ failUpdate = false, gone = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-claude-login-'));
  dirs.push(dir);
  const t = { jobs: [], logs: [], errors: [] };
  const ads = {
    cfg: { testProxyIds: [] },
    call: async (cmd) => ({ list: cmd === 'get-proxy-list' ? PROXIES : [] }),
    proxyCountries: async () => new Map([['1', { country: 'VN', source: 'profiles', measuredAt: null }]]),
    listProfiles: async () => [],
    createProfile: async () => ({ profile_id: 'n1', profile_no: '101', chrome_version: '155' }),
    setNewProfileAppearance: async () => ({}),
    updateProfile: async () => { if (failUpdate) throw new Error('refused'); return {}; },
    getActive: async () => ({ active: false }),
    closeAndConfirm: async () => ({}),
    deleteFreshProfiles: async () => {},
  };
  const accounts = [];
  const store = {
    find: (e) => accounts.find((a) => a.email === e) ?? null, all: () => accounts, removed: () => [], byProfile: () => null,
    settings: { proxyLimit: 1 }, setStartTabs: () => {}, link: () => {},
    add: (list) => { const added = list.map((email) => ({ email, profileId: null, proxyId: null })); accounts.push(...added); return { added, existing: [], invalid: [] }; },
  };
  const made = { id: 'n1', name: 'a@x.com', no: '101' };
  const actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }), listMailboxes: async () => null, readLinkOf: async () => null, proxyBook: false, ads, state: { gate: {}, emails: {} }, persist: () => {}, store, needsMeasured: false, limitFile: path.join(dir, 'limit.json'),
    monitor: { profiles: [made], raw: [], groups: [], openIds: new Set(), profile: (id) => (id === 'n1' && !gone ? made : null), tick: async () => {}, publish: () => {}, emailFor: () => '' },
    jobs: { create: (job) => { t.jobs.push(job); return { id: t.jobs.length }; }, claims: new Map(), addLog: (_job, m) => t.errors.push(m) },
    runGate: async () => ({ ok: true, passed: 26, total: 26, fails: [], reported: [], identity: null, score: null }),
  });
  t.run = async (request) => {
    await actions.quickCreate(request);
    const job = t.jobs.at(-1);
    await job.run({ job: { id: 1 }, update: () => {}, log: (m) => t.logs.push(m), checkCancel: () => {}, info: () => {} });
    job.after?.(job);
    await new Promise((r) => setTimeout(r, 0));
    return job;
  };
  t.login = () => t.jobs.find((j) => j.kind === 'login');
  return t;
}

test('opensClaude: claude.ai and its subdomains, nothing else', () => {
  assert.equal(opensClaude(['https://claude.ai/']), true);
  assert.equal(opensClaude(['https://example.com/', 'https://claude.ai/new']), true);
  assert.equal(opensClaude(['https://www.claude.ai/']), true);
  assert.equal(opensClaude(['https://notclaude.ai/', 'https://claude.ai.evil.example/']), false);
  assert.equal(opensClaude([]), false);
  assert.equal(opensClaude(undefined), false);
  assert.equal(opensClaude(['not a url']), false);
});

test('email + Claude start page: one login job for the new profile, with its email, in the visible window', async () => {
  const t = setup();
  await t.run({ mode: 'email', emails: ['a@x.com'], tabs: ['https://claude.ai/'] });
  const login = t.login();
  assert.ok(login, 'a login job follows the create');
  assert.deepEqual(login.items.map((i) => i.key), ['n1']);
  assert.ok(login.title.includes('claude.ai'));
  assert.ok(t.logs.includes('Tiếp theo: đăng nhập Claude'));
  assert.deepEqual(t.errors, []);
});

test('no Claude start page: no login', async () => {
  const t = setup();
  await t.run({ mode: 'email', emails: ['a@x.com'], tabs: ['https://example.com/'] });
  assert.equal(t.login(), undefined);
});

test('no email: no login (nothing to type)', async () => {
  const t = setup();
  await t.run({ mode: 'count', count: 1, prefix: 'P', tabs: ['https://claude.ai/'] });
  assert.equal(t.login(), undefined);
});

test('start pages not written: no login', async () => {
  const t = setup({ failUpdate: true });
  await t.run({ mode: 'email', emails: ['a@x.com'], tabs: ['https://claude.ai/'] });
  assert.equal(t.login(), undefined);
});

test('the new profile is gone before the login starts: skipped, no error', async () => {
  const t = setup({ gone: true });
  await t.run({ mode: 'email', emails: ['a@x.com'], tabs: ['https://claude.ai/'] });
  assert.equal(t.login(), undefined);
  assert.deepEqual(t.errors, []);
});
