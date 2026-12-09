// Every profile created with an email gets one more start page: the page that reads that email (owner 2026-12-07,
// «dù tạo bằng bất kì cách nào với email nếu nó tồn tại thì trang mở kèm sẽ thêm 1 trang đọc email đó»).
// Fake AdsPower and a fake email system throughout; the link never reaches the job log.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActions } from './actions.js';
import { mailReadLink } from './settings.js';

const PROXIES = [{ proxy_id: '1', type: 'http', host: 'real-a.example', port: '1' }];
const LINK = 'https://mail.example/emailservice/share?id=TOKEN123';
const dirs = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function setup({ readLinkOf, boxes = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-mailtab-'));
  dirs.push(dir);
  const t = { updates: [], rows: [], jobs: [], logs: [], asked: [] };
  const ads = {
    cfg: { testProxyIds: [] },
    call: async (cmd) => ({ list: cmd === 'get-proxy-list' ? PROXIES : [] }),
    proxyCountries: async () => new Map([['1', { country: 'VN', source: 'profiles', measuredAt: null }]]),
    listProfiles: async () => [],
    createProfile: async () => ({ profile_id: 'n1', profile_no: '101', chrome_version: '155' }),
    setNewProfileAppearance: async () => ({}),
    updateProfile: async (id, body) => { t.updates.push(body); return {}; },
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
  const actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }), listMailboxes: async () => boxes, proxyBook: false, ads, state: { gate: {} }, persist: () => {}, store, needsMeasured: false, limitFile: path.join(dir, 'limit.json'),
    ...(readLinkOf ? { readLinkOf: async (e) => { t.asked.push(e); return readLinkOf(e); } } : {}),
    monitor: { profiles: [], raw: [], groups: [], openIds: new Set(), profile: () => null, tick: async () => {}, publish: () => {}, emailFor: () => '' },
    jobs: { create: (job) => { t.jobs.push(job); return { id: t.jobs.length }; }, claims: new Map() },
    runGate: async () => ({ ok: true, passed: 26, total: 26, fails: [], reported: [], identity: null, score: null }),
  });
  t.run = async (request) => {
    await actions.quickCreate(request);
    return t.jobs.at(-1).run({ job: { id: 1 }, update: (...a) => t.rows.push(a), log: (m) => t.logs.push(m), checkCancel: () => {} });
  };
  t.tabs = () => t.updates.find((b) => 'remark' in b)?.tabs;
  return t;
}

test('email list: the read page comes after the start pages', async () => {
  const t = setup({ readLinkOf: async () => LINK });
  await t.run({ mode: 'email', emails: ['a@x.com'], tabs: ['https://claude.ai/'] });
  assert.deepEqual(t.asked, ['a@x.com']);
  assert.deepEqual(t.tabs(), ['https://claude.ai/', LINK]);
  assert.ok(!t.logs.some((m) => m.includes('TOKEN123')), 'the link is never in the job log');
});

test('no start pages typed: the read page alone', async () => {
  const t = setup({ readLinkOf: async () => LINK });
  await t.run({ mode: 'email', emails: ['a@x.com'] });
  assert.deepEqual(t.tabs(), [LINK]);
});

test('an email with its own start pages (file column): those, then the read page', async () => {
  const t = setup({ readLinkOf: async () => LINK });
  await t.run({ mode: 'email', emails: ['b@x.com'], rowTabs: { 'b@x.com': ['https://own.example/'] } });
  assert.deepEqual(t.tabs(), ['https://own.example/', LINK]);
});

test('"Tạo nhanh" with an existing email as the name gets it too', async () => {
  const t = setup({ readLinkOf: async () => LINK, boxes: [{ email: 'c@x.com' }] });
  await t.run({ mode: 'count', count: 1, prefix: 'c@x.com', tabs: ['https://claude.ai/'] });
  assert.deepEqual(t.asked, ['c@x.com']);
  assert.deepEqual(t.tabs(), ['https://claude.ai/', LINK]);
});

test('the link already typed as a start page is not doubled', async () => {
  const t = setup({ readLinkOf: async () => LINK });
  await t.run({ mode: 'email', emails: ['a@x.com'], tabs: [LINK, 'https://claude.ai/'] });
  assert.deepEqual(t.tabs(), ['https://claude.ai/', LINK]);
});

test('no email: the email system is not asked', async () => {
  const t = setup({ readLinkOf: async () => LINK });
  await t.run({ mode: 'count', count: 1, prefix: 'P', tabs: ['https://claude.ai/'] });
  assert.deepEqual(t.asked, []);
  assert.deepEqual(t.tabs(), ['https://claude.ai/']);
});

test('the email system fails: the profile is still made, the row log says it, without the error text', async () => {
  const t = setup({ readLinkOf: async () => { throw new Error('Email API POST /export/adspower: 500 secret-detail'); } });
  await t.run({ mode: 'email', emails: ['a@x.com'], tabs: ['https://claude.ai/'] });
  assert.deepEqual(t.tabs(), ['https://claude.ai/']);
  assert.ok(t.logs.includes('Chưa lấy được trang đọc thư'));
  assert.ok(!t.logs.some((m) => m.includes('secret-detail')));
});

test('mailReadLink takes the share link from the export answer, nothing else', async () => {
  const calls = [];
  const mail = { _req: async (...a) => { calls.push(a); return { rows: [{ tab: `https://claude.ai/,${LINK}` }], errors: [] }; } };
  assert.equal(await mailReadLink('A@X.com', { mail }), LINK);
  assert.deepEqual(calls[0], ['POST', '/export/adspower', { emails: ['a@x.com'], format: 'json', check_proxy: false }]);
  const none = { _req: async () => ({ rows: [], errors: ['a@x.com: not found'] }) };
  assert.equal(await mailReadLink('a@x.com', { mail: none }), null);
  const http = { _req: async () => ({ rows: [{ tab: 'https://claude.ai/,http://mail.example/share?id=T' }] }) };
  assert.equal(await mailReadLink('a@x.com', { mail: http }), null, 'only https');
  assert.equal(await mailReadLink('not-an-email', { mail }), null);
  assert.equal(await mailReadLink('a@x.com', { mail: null }), null);
});
