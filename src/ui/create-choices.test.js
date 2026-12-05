// "Tạo profile": a domain and a name for each new mailbox as the hostmail page picks them, and a proxy for each profile
// by hand (owner 2026-12-03: «cho chọn domain như trong dự án hostmail», «profile đó thì dùng cho proxy nào»). Fake
// AdsPower and a fake email system; nothing here calls the real ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActions } from './actions.js';
import { domainView, createMailboxes } from './settings.js';

const RAW = { domains: ['alno.org', 'abc.alno.org', 'xyz.alno.org', 'box1.alno.org', 'solo.net'], flags: { 'solo.net': 'long reason' }, points: { 'alno.org': 1 } };
const PROXIES = [{ proxy_id: '1', type: 'http', host: 'a', port: '1' }, { proxy_id: '2', type: 'http', host: 'b', port: '1' }, { proxy_id: '3', type: 'http', host: 'c', port: '1' }, { proxy_id: '7', type: 'http', host: 't', port: '1' }];
const dirs = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-choices-'));
  dirs.push(dir);
  const t = { made: [], mail: [], jobs: [], accounts: [], rows: [] };
  let n = 0;
  let box = 0;
  const store = {
    find: (e) => t.accounts.find((a) => a.email === String(e).toLowerCase()) ?? null,
    all: () => t.accounts, removed: () => [], byProfile: (id) => t.accounts.find((a) => a.profileId === id) ?? null, settings: { proxyLimit: 1 },
    link: (email, id, proxyId) => Object.assign(t.accounts.find((a) => a.email === email) ?? {}, { profileId: id, proxyId }),
    add: (list) => {
      const added = list.map((email) => ({ email, profileId: null, proxyId: null }));
      t.accounts.push(...added);
      return { added, existing: [], invalid: [] };
    },
  };
  t.actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */,
    ads: {
      cfg: { testProxyIds: ['7'] }, call: async (cmd) => ({ list: cmd === 'get-proxy-list' ? PROXIES : [] }),
      proxyCountries: async () => new Map(PROXIES.map((p) => [p.proxy_id, { country: 'VN' }])), listProfiles: async () => [],
      createProfile: async (body) => { t.made.push(body); n++; return { profile_id: `n${n}`, profile_no: String(n) }; },
      updateProfile: async () => ({}), deleteFreshProfiles: async () => {}, getActive: async () => ({ active: false }),
    },
    proxyBook: false, listMailboxes: async () => null, listDomains: async () => domainView(RAW),
    makeMailboxes: async (count, opts) => { t.mail.push([count, opts]); return { emails: Array.from({ length: count }, () => `m${++box}@alno.org`) }; },
    state: { gate: {} }, persist: () => {}, store, needsMeasured: false, limitFile: path.join(dir, 'plan.json'),
    monitor: { profiles: [], raw: [], groups: [], openIds: new Set(), profile: () => null, tick: async () => {}, publish: () => {}, emailFor: () => '' },
    jobs: { create: (job) => { t.jobs.push(job); return { id: t.jobs.length }; }, claims: new Map() },
    runGate: async () => ({ ok: true, passed: 1, total: 1, fails: [], reported: [], identity: null, score: null }),
  });
  t.run = () => t.jobs.at(-1).run({ job: { id: 1 }, update: (...a) => t.rows.push(a), log: () => {}, checkCancel: () => {} });
  return t;
}
const mailRefused = async (body, text) => {
  const t = setup();
  await assert.rejects(t.actions.quickCreate({ mode: 'email', emails: [], ...body }), (e) => e.status === 400 && e.message === text, text);
  assert.deepEqual([t.mail, t.jobs], [[], []], `${text}: no mailbox, no job`);
};

test('domains as hostmail lists them: roots, letters-only subdomains, a warning without its text', () => {
  assert.deepEqual(domainView(RAW), { roots: [{ name: 'alno.org', warn: false, subs: ['abc.alno.org', 'xyz.alno.org'] }, { name: 'solo.net', warn: true, subs: [] }] });
});

test('createMailboxes: what each mailbox is asked for', async () => {
  const sent = [];
  const mail = { async createMailbox(body) { sent.push(body); return { email: `${body.local_part ?? 'rand'}${sent.length}@${body.domain ?? 'any.org'}` }; } };
  await createMailboxes(1, {}, { mail });
  await createMailboxes(2, { domain: 'alno.org', localParts: ['an.le', ''], tag: 'VN' }, { mail });
  await createMailboxes(1, { domain: 'alno.org', subs: ['abc.alno.org'] }, { mail, pick: (l) => l[0] });
  assert.deepEqual(sent, [{}, { local_part: 'an.le', domain: 'alno.org', tag: 'VN' }, { random_local_part: true, domain: 'alno.org', tag: 'VN' }, { random_local_part: true, domain: 'abc.alno.org' }]);
  await assert.rejects(createMailboxes(1, {}, { mail: { async createMailbox() { throw new Error('Email API POST /mailboxes: 502 x'); } } }), (e) => e.message === 'Không tạo được hộp thư nào');
});

test('new email: domain, random subdomain, names and tag reach the email system', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'count', count: 2, newEmail: { domain: 'alno.org', sub: '*', names: ['An.Le', ''], tag: ' VN ' } });
  assert.deepEqual(t.mail, [[2, { tag: 'VN', domain: 'alno.org', subs: ['abc.alno.org', 'xyz.alno.org'], localParts: ['an.le', ''] }]]);
});

test('new email: what cannot be is refused before any mailbox exists', async () => {
  await mailRefused({ newEmail: { names: ['a b'] } }, 'Tên email không hợp lệ');
  await mailRefused({ newEmail: { names: ['x@y.z'] } }, 'Tên email không hợp lệ');
  await mailRefused({ mode: 'count', count: 2, newEmail: { names: ['an', 'an'] } }, 'Tên email bị trùng');
  await mailRefused({ newEmail: { domain: 'gone.org' } }, 'Tên miền không còn');
  await mailRefused({ newEmail: { domain: 'solo.net', sub: '*' } }, 'Không có tên miền phụ');
  await mailRefused({ newEmail: { sub: '*' } }, 'Chọn tên miền trước');
  await mailRefused({ newEmail: { tag: 'x'.repeat(41) } }, 'Tag tối đa 40 ký tự');
  await mailRefused({ newEmail: {}, proxyIds: ['7'] }, 'Proxy t: chỉ cho email TEST');
  await mailRefused({ newEmail: {}, proxyIds: ['9'] }, 'Proxy đã chọn: không còn nữa');
  await mailRefused({ mode: 'count', count: 2, newEmail: {}, proxyIds: ['1', '1'] }, 'Mỗi proxy chỉ một profile');
});

test('a proxy picked for each profile, with and without new email; the others are picked automatically', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'count', count: 3, proxyIds: ['3', '', '1'] });
  await t.run();
  assert.deepEqual(t.made.map((b) => b.proxyid), ['3', '2', '1']);
  const m = setup();
  await m.actions.quickCreate({ mode: 'email', emails: [], newEmail: {}, proxyIds: ['2'] });
  await m.run();
  assert.deepEqual(m.made.map((b) => b.proxyid), ['2']);
});

test('one profile, no email: the picked proxy, checked first', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'email', emails: [], name: 'Shop', proxyIds: ['2'] });
  await t.run();
  assert.deepEqual(t.made.map((b) => [b.name, b.proxyid]), [['Shop', '2']]);
  await assert.rejects(t.actions.quickCreate({ mode: 'email', emails: [], proxyIds: ['x'] }), /Danh sách proxy không hợp lệ/);
});
