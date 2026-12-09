// UI v27: an email typed as the name of "Tạo nhanh" (job C) and the early job with live steps (job G). Fake AdsPower,
// fake email system (example.org) throughout; nothing real is called. The mail client's call log is what proves
// that nothing is written to the mail server before the create call.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActions } from './actions.js';
import { JobManager, HttpError } from './jobs.js';

const PROXIES = [{ proxy_id: '1', type: 'http', host: 'real-a', port: '1' }, { proxy_id: '2', type: 'http', host: 'real-b', port: '1' }];
const countries = () => new Map(PROXIES.map((p) => [p.proxy_id, { country: 'VN', source: 'profiles', measuredAt: null }]));
const PASS = { ok: true, passed: 26, total: 26, fails: [], reported: [], identity: null, score: null };
const dirs = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function setup({ boxes = [], roots = [{ name: 'example.org', subs: ['mail.example.org'] }], slowMs = 0, real = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-early-'));
  dirs.push(dir);
  const t = { log: [], jobs: [], accounts: [], made: [], rows: [], steps: [], phases: [] };
  const wait = () => (slowMs ? new Promise((r) => setTimeout(r, slowMs)) : Promise.resolve());
  const ads = {
    cfg: { testProxyIds: [] }, call: async (cmd) => ({ list: cmd === 'get-proxy-list' ? PROXIES : [] }),
    proxyCountries: async () => countries(), listProfiles: async () => [],
    createProfile: async (body) => { t.made.push(body); return { profile_id: `n${t.made.length}`, profile_no: String(100 + t.made.length), chrome_version: '155' }; },
    updateProfile: async () => ({}), setNewProfileAppearance: async () => ({}), deleteFreshProfiles: async () => {}, getActive: async () => ({ active: false }),
  };
  const store = {
    find: (e) => t.accounts.find((a) => a.email === String(e).toLowerCase()) ?? null, all: () => t.accounts, removed: () => [], byProfile: () => null, settings: { proxyLimit: 1 },
    link: (email, id, proxyId) => Object.assign(t.accounts.find((a) => a.email === email) ?? {}, { profileId: id, proxyId }),
    add: (list) => { const added = list.filter((e) => e.includes('@') && !store.find(e)).map((email) => ({ email, profileId: null, proxyId: null })); t.accounts.push(...added); return { added, existing: [], invalid: [] }; },
  };
  const hub = { send: (type, data) => { if (type === 'job') t.phases.push(data.phase ?? null); } }; // every emit of the job, in order
  const manager = new JobManager({ hub, state: { jobs: [] }, persist() {} });
  t.actions = createActions({
    hostOs: 'mac', reachOf: async () => ({ ok: true, ms: 1 }), proxyBook: false, ads, state: { gate: {} }, persist: () => {}, store, needsMeasured: false, limitFile: path.join(dir, 'plan-limit.json'),
    monitor: { profiles: [], raw: [], groups: [], openIds: new Set(), profile: () => null, tick: async () => {}, publish: () => {}, emailFor: () => '' },
    jobs: real ? manager : { create: (job) => { t.jobs.push(job); return { id: t.jobs.length }; }, claims: new Map() },
    runGate: async () => PASS,
    listMailboxes: async () => { t.log.push('read:mailboxes'); await wait(); return boxes.map((email) => ({ email })); },
    listDomains: async () => { t.log.push('read:domains'); await wait(); return { roots }; },
    makeMailboxes: async (count, opts) => { t.log.push(['WRITE:mailbox', count, opts]); await wait(); return { emails: (opts.localParts ?? []).map((l) => `${l}@${opts.domain}`), tagIgnored: false }; },
  });
  t.manager = manager;
  const ctx = { job: { id: 1 }, update: (...a) => t.rows.push(a), log: () => {}, checkCancel: () => {}, step: (key, phase) => t.steps.push(phase), phase: (p) => t.phases.push(p), adopt: () => {} };
  t.run = (i = -1) => t.jobs.at(i).run(ctx);
  t.writes = () => t.log.filter((x) => Array.isArray(x) && x[0].startsWith('WRITE'));
  return t;
}

// ---- C: an email in the name -----------------------------------------------------------------------------------------
test('C: the mailbox exists: the profile is bound to it, no mailbox is made', async () => {
  const t = setup({ boxes: ['hana@example.org'] });
  await t.actions.quickCreate({ mode: 'email', emails: [], name: ' Hana@Example.org ' });
  assert.equal(t.writes().length, 0, 'nothing written to the mail server');
  assert.deepEqual(t.jobs[0].items.map((i) => i.key), ['hana@example.org']);
  assert.equal(t.accounts[0].email, 'hana@example.org');
});

test('C: a creatable domain (root or subdomain): the mailbox is made with that local part, then the profile', async () => {
  for (const [addr, domain] of [['new.one@example.org', 'example.org'], ['two@mail.example.org', 'mail.example.org']]) {
    const t = setup();
    await t.actions.quickCreate({ mode: 'email', emails: [], name: addr });
    const [w] = t.writes();
    assert.deepEqual([w[1], w[2].localParts, w[2].domain, w[2].tag], [1, [addr.split('@')[0]], domain, ''], addr);
    assert.deepEqual(t.jobs[0].items.map((i) => i.key), [addr]);
  }
});

test('C: a foreign domain, count above 1, a malformed address, no key: refused, nothing made, nothing written', async () => {
  const cases = [
    [{ mode: 'email', emails: [], name: 'x@other.example.net' }, /Tên miền không dùng được/],
    [{ mode: 'count', count: 3, prefix: 'x@example.org' }, /Một email chỉ tạo một profile/],
    [{ mode: 'email', emails: [], name: 'a@b.c' }, /@/],
    [{ mode: 'email', emails: [], name: 'two@@example.org' }, /@/],
  ];
  for (const [req, why] of cases) {
    const t = setup();
    await assert.rejects(() => t.actions.quickCreate(req), why, JSON.stringify(req));
    assert.equal(t.jobs.length, 0);
    assert.equal(t.writes().length, 0);
    assert.equal(t.accounts.length, 0);
  }
});

test('C: a plain name or no name keeps today\'s path and reads nothing from the mail system', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'email', emails: [], name: 'Shop A' });
  assert.deepEqual(t.log, []);
  assert.equal(t.jobs.length, 1);
});

// ---- G: the early job ------------------------------------------------------------------------------------------------
test('G: an early request returns its job before any read, and the mailbox is a phase after every check', async () => {
  const t = setup({ slowMs: 30, real: true });
  const started = Date.now();
  const job = await t.actions.quickCreate({ mode: 'email', emails: [], name: 'new.one@example.org', early: true });
  assert.ok(Date.now() - started < 25, 'returned before the slow reads');
  assert.equal(t.writes().length, 0, 'nothing written yet: the mailbox waits for every check');
  assert.equal(job.phase, 'prepare');
  assert.equal(job.mail, true);
  assert.equal(job.items.length, 1);
  while (!['done', 'failed'].includes(job.status)) await new Promise((r) => setTimeout(r, 5));
  const phases = t.phases.filter((p, i, a) => p && a.indexOf(p) === i);
  assert.deepEqual(phases, ['prepare', 'mail', 'rows'], 'prepare, then the mailbox, then the rows');
  const order = t.log.map((x) => (Array.isArray(x) ? x[0] : x));
  assert.ok(order.indexOf('WRITE:mailbox') > order.indexOf('read:domains') && order.indexOf('WRITE:mailbox') > order.indexOf('read:mailboxes'), order.join());
  assert.equal(job.items[0].key, 'new.one@example.org', 'the rows were adopted');
  assert.equal(job.title, 'Tạo profile · new.one@example.org');
});

test('G: an early request refused by a check ends its job with the reason and creates nothing', async () => {
  const t = setup({ real: true });
  const job = await t.actions.quickCreate({ mode: 'email', emails: [], name: 'x@other.example.net', early: true });
  while (!['done', 'failed'].includes(job.status)) await new Promise((r) => setTimeout(r, 5));
  assert.equal(job.status, 'failed');
  assert.equal(job.error, 'Tên miền không dùng được');
  assert.equal(t.writes().length, 0);
  assert.equal(t.made.length, 0);
  assert.equal(t.accounts.length, 0);
});

test('G: a request that is not early still refuses at once (the old page)', async () => {
  const t = setup();
  await assert.rejects(() => t.actions.quickCreate({ mode: 'email', emails: [], name: 'x@other.example.net' }), (e) => e instanceof HttpError && e.status === 400);
});

test('G: each row reports its steps as they start, in order: proxy, create, gate, after, save', async () => {
  const t = setup({ boxes: ['hana@example.org'] });
  await t.actions.quickCreate({ mode: 'email', emails: ['hana@example.org'] });
  await t.run();
  const order = t.steps.filter((p, i, a) => a.indexOf(p) === i);
  assert.deepEqual(order, ['proxy', 'create', 'gate', 'after', 'save']);
  assert.ok(t.steps.indexOf('create') > t.steps.indexOf('proxy'));
});
