import test from 'node:test';
import assert from 'node:assert/strict';
import { createProxyShelf, shelfAds } from './proxy-shelf.js';
import { createProxyBookUi } from './proxy-book-ui.js';

class FakeAds {
  #calls = [];
  constructor() { this.views = [{ proxyId: '1', host: 'pw1.x', test: false }, { proxyId: '2', host: 'pw2.x', test: false }, { proxyId: '9', host: 't.x', test: true }]; }
  get calls() { return this.#calls; }
  async listProxies() { return this.views.map((v) => ({ ...v, tags: [], profiles: [], usedBy: 0 })); }
  async pickFreeProxies(n, options) { this.#calls.push(['pick', options]); return []; }
  async deleteProxies() { this.#calls.push(['delete']); return []; }
  async proxyTags() { return []; }
  async call(command) { return command === 'get-proxy-list' ? { list: this.views.map((v) => ({ proxy_id: v.proxyId })) } : { other: true }; }
}

test('hide and show: ids only, kept once', () => {
  const shelf = createProxyShelf(null);
  assert.equal(shelf.hide(['1', 1, '2']), 2);
  assert.equal(shelf.hide(['1']), 0);
  shelf.show(['2']);
  assert.deepEqual([...shelf.hidden()], ['1']);
});

test('the question is answered once; "Không" takes every proxy off', () => {
  const shelf = createProxyShelf(null);
  assert.equal(shelf.decide(false, ['1', '2']), true);
  assert.equal(shelf.decide(true, []), false);
  assert.deepEqual([...shelf.hidden()].sort(), ['1', '2']);
  assert.equal(shelf.state().asked, true);
});

test('shelfAds: a hidden proxy is never listed nor picked; private fields still work', async () => {
  const ads = new FakeAds();
  const shelf = createProxyShelf(null);
  shelf.hide(['2']);
  const seen = shelfAds(ads, shelf);
  assert.deepEqual((await seen.listProxies()).map((v) => v.proxyId), ['1', '9']);
  await seen.pickFreeProxies(1, { exclude: ['5'] });
  assert.deepEqual(seen.calls[0][1].exclude, ['5', '2']);
  assert.ok(seen instanceof FakeAds);
  assert.deepEqual((await seen.call('get-proxy-list')).list.map((p) => p.proxy_id), ['1', '9']);
  assert.deepEqual(await seen.call('get-profile-list'), { other: true });
});

test('Xóa never calls AdsPower; a test proxy stays; the list asks until answered', async () => {
  const ads = new FakeAds();
  const shelf = createProxyShelf(null);
  const book = createProxyBookUi({ ads: shelfAds(ads, shelf), shelf, jobs: null, monitor: { profile: () => null, tick: async () => {} }, on: true });
  assert.equal((await book.list()).syncAsk, true);
  assert.deepEqual(await book.hide({ proxyIds: ['1', '9'] }), { hidden: 1, kept: 1 });
  assert.ok(!ads.calls.some(([c]) => c === 'delete'));
  assert.deepEqual((await book.list()).proxies.map((p) => p.proxyId), ['2', '9']);
  const after = await book.sync({ sync: true });
  assert.equal(after.syncAsk, undefined);
  await assert.rejects(book.sync({ sync: false }), /Đã chọn rồi/);
});
