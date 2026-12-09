// The page side of a shared proxy (owner 2026-12-08, 2026-12-10): the list offers one in use while under the limit of
// Cài đặt (1; 5 for one email root domain), a picked or pasted one is taken whatever the count (with a warning), 6 or more on one IP warn. public/views.js
// and public/mail-root.js in a Node vm, as the page loads them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function page() {
  const noop = () => {};
  const S = { config: { maxCreate: 50, planLimit: 200 }, snap: { profiles: [], groups: [] }, vault: { accounts: [], proxies: [] }, vaultError: null, jobs: new Map() };
  const ctx = { S, document: { addEventListener: noop }, window: { addEventListener: noop }, console, knownLimit: () => 200, EmailFile: { tabSecret: () => false } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('./public/mail-root.js', import.meta.url), 'utf8'), ctx);
  vm.runInContext(`${fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8')}\n;globalThis.__t = { shareRows, handPicks, liveProxyPicks, shareWarning, proxyState, pastedChangeWhy, sharedWith, get Q() { return Q; }, set Q(v) { Q = v; }, newQ, PXB };`, ctx);
  const t = ctx.__t;
  t.Q = t.newQ();
  t.PXB.on = true;
  return { t, S };
}
// A proxy in the book with `n` profiles of `emails` on it (profile ids p<id>-<i>), all on one exit IP.
const row = (id, emails, extra = {}) => ({ proxyId: id, name: '', type: 'HTTP', host: `h${id}.example`, port: '1', country: 'VN', test: false, tags: [], appTags: [], exitIp: `203.0.113.${id}`, usedBy: emails.length, profiles: emails.map((_, i) => ({ id: `p${id}-${i}`, no: String(i), name: '' })), ...extra });
function book(S, t, rows) {
  t.PXB.proxies = rows;
  S.snap.profiles = rows.flatMap((r, k) => r.profiles.map((p, i) => ({ id: p.id, email: (r.emails ?? [])[i] })));
}

// Owner 2026-12-10 («mặc định là 1, nhưng nếu cùng domain thì sử dụng chung tối đa cho 5 profile, quá thì sẽ cảnh báo lúc tạo
// profile thôi nhưng vẫn cho sử dụng. không cấm sử dụng»): the limits come from Cài đặt (S.config), defaults 1 and 5.
test('the list offers a proxy in use while under the limit: 5 for one root domain, 1 (the setting) otherwise', () => {
  const { t, S } = page();
  const mates = (n) => Array.from({ length: n }, (_, i) => `u${i}@tddat.org`);
  const rows = [row('1', mates(4)), row('2', mates(5)), row('3', ['x@other.example']), row('4', ['', 'y@tddat.org'])];
  rows.forEach((r) => { r.emails = r.proxyId === '4' ? ['', 'y@tddat.org'] : r.proxyId === '3' ? ['x@other.example'] : mates(r.usedBy); });
  book(S, t, rows);
  const slot = { key: 'adhin@tddat.org', email: 'adhin@tddat.org', test: false };
  assert.deepEqual(t.shareRows(slot).map((x) => x.proxyId), ['1'], '4 of the domain: shown; 5: full; other domain and unknown: limit 1');
  assert.deepEqual(t.shareRows(slot, true).map((x) => x.proxyId), ['1', '2', '3', '4'], 'picked or pasted: any in use');
  assert.deepEqual(t.shareRows({ ...slot, email: 'a@gmail.com' }), []);
  S.config.proxyLimit = 3;
  assert.deepEqual(t.shareRows({ ...slot, email: 'a@gmail.com' }).map((x) => x.proxyId), ['3', '4'], 'limit 3: up to 2 others on it are offered');
  S.config.proxyShareLimit = 4;
  assert.deepEqual(t.shareRows(slot).map((x) => x.proxyId), ['3', '4'], 'domain limit 4: 4 of the domain on #1 is full');
});

test('rows of any domain may hand-pick the same proxy; over the limit it warns, nothing is refused', () => {
  const { t, S } = page();
  book(S, t, [row('1', [])]); // unused
  t.Q.px = { a: '1', b: '1', c: '1' };
  const slots = [{ key: 'a', email: 'a@tddat.org', test: false }, { key: 'b', email: 'b@mx.tddat.org', test: false }, { key: 'c', email: 'c@other.example', test: false }];
  const picks = t.handPicks(slots);
  assert.deepEqual([...picks.keys()], ['a', 'b', 'c']);
  assert.equal(t.shareWarning(picks, slots), 'Vượt giới hạn proxy: 3/1 profile');
  assert.equal(t.shareWarning(new Map([...picks].slice(0, 2)), slots), '', 'two of one domain: under 5');
});

test('a pasted proxy with 5 profiles of the domain is still taken, with a warning; another domain is taken too', () => {
  const { t, S } = page();
  const r = row('1', ['a@tddat.org', 'b@tddat.org', 'c@tddat.org', 'd@tddat.org', 'e@tddat.org']);
  r.emails = r.profiles.map((_, i) => `${'abcde'[i]}@tddat.org`);
  book(S, t, [r]);
  t.Q.pw.way = 'auto';
  t.Q.pp.first = ['1'];
  const slots = [{ key: 'n', email: 'n@tddat.org', test: false }];
  const picks = t.liveProxyPicks(slots);
  assert.equal(picks.get('n'), '1');
  assert.equal(t.shareWarning(picks, slots), 'Vượt giới hạn proxy: 6/5 profile');
  S.config.proxyShareLimit = 10;
  assert.equal(t.shareWarning(picks, slots), '6 profile chung một IP', 'under the limit: 6 on one IP still warn');
  assert.equal(t.pastedChangeWhy(t.PXB.proxies[0], { name: 'n@tddat.org' }, null, '', 'n@tddat.org'), '');
  assert.equal(t.pastedChangeWhy(t.PXB.proxies[0], { name: 'n@other.example' }, null, '', 'n@other.example'), '');
});

test('the proxy book marks 6 or more profiles on one exit IP', () => {
  const { t, S } = page();
  const many = row('1', Array(6).fill('z@tddat.org'));
  const few = row('2', Array(2).fill('z@tddat.org'));
  book(S, t, [many, few]);
  const [dot, , tip] = t.proxyState(many);
  assert.equal(dot, 'warn');
  assert.equal(tip, '6 profile chung một IP');
  assert.equal(t.proxyState(few)[0], '');
});
