// "Tạo profile", the page side (public/views.js in a Node vm): pasted entries are split and classified by the same
// rules as the server's classifyEmails, and one constant decides what a vault email without a profile gets.
// The rendered dialog is checked by scripts/ui-create-box.browser.mjs and scripts/ui-proxy-flow.browser.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { classifyEmails, CREATE_VAULT_EMAILS, EMAIL_KIND_TEXT } from './actions.js';

function page({ createVaultEmails } = {}) {
  const noop = () => {};
  const S = {
    config: { createVaultEmails },
    snap: { profiles: [{ id: 'p12', no: 12, name: 'co@x.com', linked: true }, { id: 'p3', no: 3, name: 'Ten@x.com', linked: false }] },
    vault: {
      accounts: [{ email: 'co@x.com', profile: { id: 'p12', no: '12' } }, { email: 'kho@x.com', profile: null }],
      removed: [{ email: 'cho@x.com', profileNo: '99', hasProfile: true, purgedAt: null }],
      unlinked: [{ profile: { name: 'thung@x.com' } }],
    },
  };
  const ctx = { S, document: { addEventListener: noop }, window: { addEventListener: noop }, console };
  vm.createContext(ctx);
  vm.runInContext(`${fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8')}\n;globalThis.__t = { emailEntries, classifyEntries, groupMatches, pickWord };`, ctx);
  const plain = (x) => JSON.parse(JSON.stringify(x)); // arrays of the vm realm
  return { entries: (t) => plain(ctx.__t.emailEntries(t)), classify: (l) => plain(ctx.__t.classifyEntries(l)), groups: (t, g) => plain(ctx.__t.groupMatches(t, g)), word: (x) => ctx.__t.pickWord(x) };
}

test('entries: split by line , ; — each email is one, a piece without an email stays whole', () => {
  const p = page();
  assert.deepEqual(p.entries('a@x.com, b@x.com;c@x.com\nnguyen van a\n\n An <An@X.com>  d@x.com. ;; abc@x'),
    ['a@x.com', 'b@x.com', 'c@x.com', 'nguyen van a', 'An@X.com', 'd@x.com', 'abc@x']);
});

test('the page says of each entry what the server will do with it', () => {
  const list = ['moi@x.com', 'KHO@x.com', 'co@x.com', 'cho@x.com', 'ten@x.com', 'thung@x.com', 'moi@x.com', 'nguyen van a', 'abc@x'];
  const vault = { 'co@x.com': { profileId: 'p12' }, 'kho@x.com': { profileId: null } };
  for (const createVault of [true, false]) {
    const server = classifyEmails(list, {
      find: (e) => vault[e] ?? null, removed: (e) => (e === 'cho@x.com' ? { account: { profileId: 'gone' } } : null),
      names: new Set(['ten@x.com', 'thung@x.com']), numberOf: (id) => (id === 'p12' ? 12 : null), createVault,
    });
    const shown = page({ createVaultEmails: createVault }).classify(list);
    assert.deepEqual(shown.map((r) => r.kind), server.map((r) => r.kind));
    assert.deepEqual(shown.filter((r) => r.kind !== 'new').map((r) => r.text), server.filter((r) => r.kind !== 'new').map((r) => r.text));
    assert.deepEqual(shown.filter((r) => r.goes).map((r) => r.email), createVault ? ['moi@x.com', 'kho@x.com'] : ['moi@x.com']);
  }
  assert.equal(page().classify(['kho@x.com'])[0].kind, CREATE_VAULT_EMAILS ? 'vault' : 'held', 'no config (old server): the default');
});

test('the Nhóm list: "Không nhóm", what matches the text typed, and a new group by that name', () => {
  const p = page();
  const groups = [{ id: '0', name: 'Ungrouped' }, { id: '11', name: 'Claude' }, { id: '12', name: 'Khách hàng A' }];
  assert.deepEqual(p.groups('', groups).map((g) => g.name), ['Không nhóm', 'Claude', 'Khách hàng A']);
  assert.deepEqual(p.groups(' khách ', groups), [{ id: '12', name: 'Khách hàng A' }, { isNew: true, name: 'khách' }]);
  assert.deepEqual(p.groups('CLAUDE', groups), [{ id: '11', name: 'Claude' }], 'a known name, any case, is not offered as new');
  assert.deepEqual(p.groups('không nhóm', groups), [{ id: '0', name: 'Không nhóm' }]);
});

test('"Đã chọn": a line is "Mới", "Đã có" or "Bỏ", the same entries the server would make, link or skip', () => {
  const p = page();
  const rows = p.classify(['moi@x.com', 'kho@x.com', 'co@x.com', 'ten@x.com', 'moi@x.com', 'abc']);
  assert.deepEqual(rows.map((r) => p.word(r)), ['Mới', 'Mới', 'Đã có', 'Đã có', 'Bỏ', 'Bỏ']);
});

test('every reason is at most 6 words', () => {
  for (const t of [...Object.values(EMAIL_KIND_TEXT), 'đã có profile #12 — bỏ qua']) assert.ok(t.split(/\s+/).filter((w) => w !== '—').length <= 6, t);
});

test('the dialog has no "=" wording in its placeholders', () => {
  const views = fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8');
  const create = views.slice(views.indexOf('// ---- create ---'), views.indexOf('// ---- Cài đặt:'));
  assert.doesNotMatch(create, /placeholder\s*=\s*"[^"$]*=|'(Trống|Tên) = /);
  assert.match(create, /placeholder="Không bắt buộc"/);
  assert.match(create, /placeholder="Mặc định: trang AdsPower"/);
});
