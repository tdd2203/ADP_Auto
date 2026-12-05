// "Tạo profile" with emails (owner 2026-12-03: «nếu nhập đúng email đã tổn tại thì cần phải thể hiện tính hợp lý»):
// the server decides each entry's kind again and the job says it, one row per entry. Fake AdsPower, invented data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActions, classifyEmails } from './actions.js';
import { EMAIL_RE } from './accounts.js';

const names = new Set(['ten@x.com']);
const vault = { 'co@x.com': { email: 'co@x.com', profileId: 'p12' }, 'kho@x.com': { email: 'kho@x.com', profileId: null } };
const known = { find: (e) => vault[e] ?? null, removed: (e) => (e === 'cho@x.com' ? { account: { profileId: 'gone' } } : null), names, numberOf: (id) => (id === 'p12' ? '12' : null) };
const one = (entry) => classifyEmails([entry], known)[0];

test('each kind: new, in the vault, has a profile (number only), named like a profile, repeated, not an email', () => {
  assert.equal(one('Moi@X.com').kind, 'new');
  assert.equal(one('kho@x.com').text, 'trong kho — sẽ tạo');
  assert.equal(one('co@x.com').text, 'đã có profile #12 — bỏ qua');
  assert.equal(one('cho@x.com').text, 'đã có profile — bỏ qua');
  assert.equal(one('ten@x.com').text, 'trùng tên profile — tự gắn');
  assert.deepEqual(classifyEmails(['a@x.com', 'A@x.com'], known).map((r) => r.kind), ['new', 'dup']);
  const bad = one('matkhau-bi-mat 123');
  assert.deepEqual([bad.kind, bad.email, bad.text], ['bad', null, 'không phải email — bỏ']);
  for (const t of Object.values(classifyEmails(['co@x.com'], known)[0])) assert.doesNotMatch(String(t), /p12/);
});

test('quickCreate: the job holds one row per entry; only new and vault emails get a profile; no entry text echoed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-kinds-'));
  const accounts = [{ email: 'co@x.com', profileId: 'p12', proxyId: '9' }, { email: 'kho@x.com', profileId: null, proxyId: null }];
  const jobs = [];
  const rows = [];
  const made = [];
  const store = {
    find: (e) => accounts.find((a) => a.email === String(e).toLowerCase()) ?? null,
    all: () => accounts, removed: () => [], byProfile: (id) => accounts.find((a) => a.profileId === id) ?? null, settings: { proxyLimit: 1 },
    add: (list) => {
      const added = list.filter((e) => !store.find(e)).map((email) => ({ email, profileId: null, proxyId: null }));
      accounts.push(...added);
      return { added, existing: [], invalid: [] };
    },
    link: (email, id, proxyId) => Object.assign(store.find(email), { profileId: id, proxyId }),
  };
  const proxies = ['1', '2', '3'].map((id) => ({ proxy_id: id, type: 'http', host: `p${id}.example`, port: '1' }));
  const actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */, listMailboxes: async () => null, /* never the real email system */ proxyBook: false, ads: {
      cfg: { testProxyIds: [] }, call: async (cmd) => ({ list: cmd === 'get-proxy-list' ? proxies : [] }),
      proxyCountries: async () => new Map(proxies.map((p) => [p.proxy_id, { country: 'VN' }])), listProfiles: async () => [],
      createProfile: async (b) => { made.push(b.name); return { profile_id: `n${made.length}`, profile_no: String(made.length) }; },
      updateProfile: async () => ({}), getActive: async () => ({ active: false }),
    },
    state: { gate: {} }, persist: () => {}, store, needsMeasured: false, limitFile: path.join(dir, 'plan.json'), proxyBook: false,
    monitor: { profiles: [{ id: 'p12', no: '12', name: 'co@x.com', proxy: {} }], raw: [], groups: [], openIds: new Set(), profile: () => null, tick: async () => {}, publish: () => {}, emailFor: () => '' },
    jobs: { create: (job) => { jobs.push(job); return { id: jobs.length }; }, claims: new Map() },
    runGate: async () => ({ ok: true, passed: 1, total: 1, fails: [], reported: [], identity: null, score: null }),
  });
  await actions.quickCreate({ mode: 'email', emails: ['moi@x.com', 'kho@x.com', 'co@x.com', 'MOI@x.com', 'matkhau-bi-mat'] });
  const job = jobs.at(-1);
  await job.run({ job: { id: 1 }, update: (...a) => rows.push(a), log: () => {}, checkCancel: () => {} });
  assert.deepEqual(made, ['moi@x.com', 'kho@x.com']);
  const said = Object.fromEntries(rows.filter((r) => r[1] === 'skipped').map((r) => [r[0], r[2]]));
  assert.deepEqual(said, { 'co@x.com': 'đã có profile #12 — bỏ qua', 'dup:4': 'trùng — bỏ', 'line:5': 'không phải email — bỏ' });
  assert.doesNotMatch(JSON.stringify([job.items, job.title, rows]), /matkhau-bi-mat/);
  await assert.rejects(actions.quickCreate({ mode: 'email', emails: ['co@x.com', 'xin'] }), /Không tạo profile nào/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a vault email without a profile: one constant, creating or skipping; more than 50 is counted on what would be created', async () => {
  assert.equal(classifyEmails(['kho@x.com'], { ...known, createVault: false })[0].text, 'trong kho — bỏ qua');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-kinds2-'));
  const many = Array.from({ length: 60 }, (_, i) => `co${i}@x.com`);
  const accounts = [...many.map((email, i) => ({ email, profileId: `q${i}` })), { email: 'kho@x.com', profileId: null }];
  const make = (createVault) => createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */, listMailboxes: async () => null, /* never the real email system */ proxyBook: false, ads: { cfg: { testProxyIds: [] }, call: async () => ({ list: [] }), listProfiles: async () => [] },
    state: { gate: {} }, persist: () => {}, needsMeasured: false, limitFile: path.join(dir, 'plan.json'), proxyBook: false, createVault,
    store: { find: (e) => accounts.find((a) => a.email === e) ?? null, all: () => accounts, removed: () => [], byProfile: () => null, settings: { proxyLimit: 1 }, add: () => ({ added: [], existing: [], invalid: [] }) },
    monitor: { profiles: [], raw: [], groups: [], openIds: new Set(), profile: () => null, tick: async () => {}, publish: () => {}, emailFor: () => '' },
    jobs: { create: () => ({ id: 1 }), claims: new Map() },
  });
  // 60 that already have a profile do not count; the vault one is skipped, so nothing is left to do.
  await assert.rejects(make(false).quickCreate({ mode: 'email', emails: [...many, 'kho@x.com'] }), /Không tạo profile nào/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an address with a password glued to it is not an email, on the server and on the page', () => {
  const glued = ['x@example.com:Pass123', 'y@example.com|pw2', 'z@example.com----pw3', 'http://u@host.com/x'];
  assert.deepEqual(classifyEmails(glued, known).map((r) => r.kind), ['bad', 'bad', 'bad', 'bad']);
  assert.deepEqual(classifyEmails(['a.b+c@mail.example.co', 'tên@miền.vn', "o'neil@x.com"], known).map((r) => r.kind), ['new', 'new', 'new']);
  const page = (f) => fs.readFileSync(new URL(`./public/${f}`, import.meta.url), 'utf8').match(/const EMAIL_(?:ENTRY|RE) = (\/.+\/iu);/)[1];
  assert.equal(page('views.js'), String(EMAIL_RE));
  assert.equal(page('sheet.js'), String(EMAIL_RE));
  assert.ok(fs.readFileSync(new URL('./public/app.js', import.meta.url), 'utf8').includes(`const EMAIL_RE = ${String(EMAIL_RE)};`));
});
