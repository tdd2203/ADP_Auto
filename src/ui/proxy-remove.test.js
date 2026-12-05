// "Xóa" of ticked proxies: every outcome of the back end becomes a row of at most six words, a proxy an email keeps
// is never sent, the list is refused as a whole when it is not a list of ids.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KEPT_FOR_EMAIL, UNKNOWN_TEXT, createProxyRemove as makeRemove, createTrashBook, deleteRow } from './proxy-remove.js';
import { createProxyBookUi } from './proxy-book-ui.js';
import { HttpError, JobManager, RowError } from './jobs.js';
import { ProxyBookError } from '../browser/adspower/index.js';

const OUTCOMES = [
  [{ outcome: 'deleted' }, 'done'], [{ outcome: 'not-found' }, 'skipped'], [{ outcome: 'in-use', profiles: [{}, {}] }, 'warn'], [{ outcome: 'in-use', profiles: [] }, 'warn'],
  [{ outcome: 'in-use-trash' }, 'warn'], [{ outcome: 'held' }, 'warn'], [{ outcome: 'refused', reason: 'TEST_PROXY' }, 'warn'], [{ outcome: 'refused', reason: 'TRASH_UNREADABLE_PROXY' }, 'error'],
  [{ outcome: 'failed', reason: 'STILL_LISTED' }, 'error'], [{ outcome: 'unknown', reason: 'COMMAND_TIMEOUT' }, 'unknown'], [{ outcome: 'unknown' }, 'unknown'],
];

test('every outcome is a row of at most six words; an unknown one is never called a failure', () => {
  for (const [r, status] of OUTCOMES) {
    const [s, words] = deleteRow(r);
    assert.equal(s, status, r.outcome);
    assert.ok(words.split(' ').length <= 6, words);
  }
  assert.equal(deleteRow({ outcome: 'unknown' })[1], UNKNOWN_TEXT);
});

function world({ throws = null, results = null } = {}) {
  const sent = [];
  const ads = {
    async listProxies() { return [{ proxyId: '1', name: 'VN-01', host: '192.0.2.1' }, { proxyId: '2', name: '#2', host: 'u:p@192.0.2.2' }, { proxyId: '3', name: '', host: '192.0.2.3' }]; },
    async deleteProxies(ids, options) { sent.push([ids, options]); if (throws) throw throws; return results ?? ids.map((proxyId) => ({ proxyId, outcome: 'deleted' })); },
    async setProxyNote(proxyId, note) { sent.push(['note', proxyId, note]); return { proxyId, note: note.trim() }; },
  };
  const jobs = new JobManager({ hub: { send() {} }, state: { jobs: [] }, persist() {} });
  return { ads, jobs, sent };
}
/** The remover with books of its own: an empty recycle bin, no bundle, an empty vault unless said. */
const createProxyRemove = (deps) => makeRemove({ store: { all: () => [], removed: () => [] }, book: createTrashBook(null), bundles: () => [], readBin: async () => [], ...deps });
const vaultOf = (all, removed = []) => ({ all: () => all, removed: () => removed });
const ended = async (jobs, id) => {
  for (let i = 0; i < 200; i++) {
    const j = jobs.get(id);
    if (!['queued', 'running'].includes(j.status)) return j;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('job did not end');
};

test('a proxy an email keeps is not sent; rows carry names, never "#N" or a login', async () => {
  const { ads, jobs, sent } = world();
  const remove = createProxyRemove({ ads, jobs, store: vaultOf([{ email: 'a@example.com', proxyId: '3' }]), call: (f) => f() });
  const job = await ended(jobs, (await remove({ proxyIds: ['1', 2, '3', '1'] })).id);
  assert.deepEqual(sent, [[['1', '2'], { ignoreTrash: true }]], 'only the ids no book names; never allowTest');
  assert.deepEqual(job.items.map((i) => [i.label, i.status, i.detail]), [['VN-01', 'done', 'Đã xóa'], ['192.0.2.2', 'done', 'Đã xóa'], ['192.0.2.3', 'warn', KEPT_FOR_EMAIL]]);
  assert.deepEqual([job.status, job.result.failed, job.result.kept, job.result.summary], ['done', 0, 1, 'Đã xóa 2 · giữ 1']);
});

const quiet = async (fn) => {
  const { error, warn } = console;
  console.error = console.warn = () => {};
  try {
    return await fn();
  } finally {
    Object.assign(console, { error, warn });
  }
};
/** As the page's: a ProxyBookError becomes its sentence, anything else is left as it is. */
const pageCall = async (f) => {
  try {
    return await f();
  } catch (e) {
    if (e instanceof ProxyBookError) throw new HttpError(502, 'Chưa đọc được AdsPower: thử lại');
    throw e;
  }
};
const rows = (job) => job.items.map((i) => [i.status, i.detail]);

test('refused as a whole: nothing chosen, too many, not ids; nothing is sent', async () => {
  const { ads, jobs, sent } = world();
  const remove = createProxyRemove({ ads, jobs, call: pageCall });
  for (const bad of [{}, { proxyIds: [] }, { proxyIds: 'abc' }, { proxyIds: [{}] }, { proxyIds: [1.5] }, { proxyIds: ['../1'] }, { proxyIds: ['1', 'a b'] }, { proxyIds: [''] }, { proxyIds: ['x'.repeat(65)] }, { proxyIds: Array.from({ length: 51 }, (_, i) => String(i)) }]) {
    await assert.rejects(remove(bad), HttpError, JSON.stringify(bad).slice(0, 60));
  }
  assert.deepEqual([sent.length, jobs.list().length], [0, 0]);
});

test('a read failure of the back end marks the rows that were sent with its sentence; a kept one stays kept', async () => {
  const { ads, jobs, sent } = world({ throws: new ProxyBookError('PROXY_READ_FAILED', 'x') });
  const remove = createProxyRemove({ ads, jobs, store: vaultOf([{ email: 'a@example.com', proxyId: '3' }]), call: pageCall });
  const job = await ended(jobs, (await remove({ proxyIds: ['1', '2', '3'] })).id);
  assert.equal(sent.length, 1, 'deleteProxies was really called');
  assert.deepEqual(rows(job), [['error', 'Chưa đọc được AdsPower: thử lại'], ['error', 'Chưa đọc được AdsPower: thử lại'], ['warn', KEPT_FOR_EMAIL]]);
  assert.deepEqual([job.status, job.error], ['failed', 'Chưa đọc được AdsPower: thử lại']);
});

test('an unexpected exception leaves the sent rows unknown, never "failed to delete"', async () => {
  const { ads, jobs } = world({ throws: new Error('socket hang up') });
  const remove = createProxyRemove({ ads, jobs, call: pageCall });
  const job = await quiet(async () => ended(jobs, (await remove({ proxyIds: ['1', '2'] })).id));
  assert.deepEqual(rows(job), [['unknown', UNKNOWN_TEXT], ['unknown', UNKNOWN_TEXT]]);
  // The run itself says so, without waiting for the job manager to close the rows.
  let spec;
  const said = [];
  await createProxyRemove({ ads, jobs: { create: (s) => (spec = s) }, call: pageCall })({ proxyIds: ['1'] });
  await quiet(() => assert.rejects(spec.run({ update: (...a) => said.push(a), sent: () => {}, info: () => {}, log: () => {}, job: {} }), RowError));
  assert.deepEqual(said.at(-1), ['1', 'unknown', UNKNOWN_TEXT]);
});

test('kept rows are not failures and unknown ones are counted on their own; one short summary', async () => {
  const results = [{ proxyId: '1', outcome: 'deleted' }, { proxyId: '2', outcome: 'in-use', profiles: [{}] }, { proxyId: '3', outcome: 'held' }, { proxyId: '4', outcome: 'refused', reason: 'TEST_PROXY' }, { proxyId: '5', outcome: 'unknown' }];
  const { ads, jobs } = world({ results });
  const remove = createProxyRemove({ ads, jobs, call: pageCall });
  const job = await ended(jobs, (await remove({ proxyIds: ['1', '2', '3', '4', '5'] })).id);
  assert.equal(job.status, 'done');
  assert.deepEqual(job.result, { removed: 1, kept: 3, unknown: 1, failed: 0, summary: 'Đã xóa 1 · giữ 3 · chưa rõ 1', binUnknown: 0 });
  assert.deepEqual(job.items.map((i) => Boolean(i.info?.kept)), [false, true, true, true, false]);
  assert.equal(job.log.at(-1).msg, job.result.summary);

  const bad = world({ results: [{ proxyId: '1', outcome: 'deleted' }, { proxyId: '2', outcome: 'failed' }] });
  const failed = await ended(bad.jobs, (await createProxyRemove({ ads: bad.ads, jobs: bad.jobs, call: pageCall })({ proxyIds: ['1', '2'] })).id);
  assert.deepEqual([failed.status, failed.error], ['failed', 'Đã xóa 1 · lỗi 1']);
});

test('in-use-trash: the row carries the profiles of the recycle bin, number and name', async () => {
  const { ads, jobs } = world({ results: [{ proxyId: '1', outcome: 'in-use-trash', profiles: [{ profileId: 'z', no: '886', name: 'cu@example.com' }, { profileId: 'y', no: '', name: 'Shop' }] }] });
  const job = await ended(jobs, (await createProxyRemove({ ads, jobs, call: pageCall })({ proxyIds: ['1'] })).id);
  assert.deepEqual(job.items[0].info, { kept: true, trash: [{ no: '886', name: 'cu@example.com' }, { no: '', name: 'Shop' }] });
  assert.equal(job.items[0].detail, 'Profile đã xóa còn dùng');
});

test('a second delete of a proxy still being deleted is refused', async () => {
  const { ads, jobs, sent } = world();
  let free;
  ads.deleteProxies = (ids) => { sent.push([ids]); return new Promise((resolve) => (free = () => resolve(ids.map((proxyId) => ({ proxyId, outcome: 'deleted' }))))); };
  const remove = createProxyRemove({ ads, jobs, call: pageCall });
  const first = await remove({ proxyIds: ['1'] });
  await assert.rejects(remove({ proxyIds: ['2', '1'] }), (e) => e.status === 409);
  await new Promise((r) => setTimeout(r, 5));
  free();
  await ended(jobs, first.id);
  assert.equal(sent.length, 1);
});

test('the server dies mid-delete: after the restart the sent rows are unknown, not cancelled', async () => {
  const { ads } = world();
  ads.deleteProxies = () => new Promise(() => {});
  const state = { jobs: [] };
  let onDisk = '';
  const persist = () => {};
  persist.flush = () => (onDisk = JSON.stringify(state));
  const jobs = new JobManager({ hub: { send() {} }, state, persist });
  const remove = createProxyRemove({ ads, jobs, store: vaultOf([{ email: 'a@example.com', proxyId: '3' }]), call: pageCall });
  const job = await remove({ proxyIds: ['1', '2', '3'] });
  await new Promise((r) => setTimeout(r, 10));
  const after = new JobManager({ hub: { send() {} }, state: JSON.parse(onDisk), persist() {} });
  const back = after.get(job.id);
  assert.equal(back.status, 'interrupted');
  assert.deepEqual(rows(back), [['unknown', 'Chưa rõ'], ['unknown', 'Chưa rõ'], ['warn', KEPT_FOR_EMAIL]]);
});

// ---- AdsPower's recycle bin shows no proxy: the dashboard's own books say which one a deleted profile used -----------

const bin = (...ids) => async () => ids.map((profile_id, i) => ({ profile_id, profile_no: String(100 + i), name: `shop-${profile_id}`, delete_time: 1 }));

test('a proxy a profile of the bin used, by any book, is kept with that profile; only the others go, with ignoreTrash', async () => {
  const { ads, jobs, sent } = world();
  const book = createTrashBook(null);
  book.record([{ profile_id: 'led', profile_no: '7', name: 'x', user_proxy_config: { proxy_host: '192.0.2.1', proxy_port: '80', proxy_user: 'u', proxy_password: 'zzSECRET' } }]);
  assert.doesNotMatch(JSON.stringify(book.read()), /zzSECRET/);
  ads.listProxies = async () => ['1', '2', '3', '4'].map((n) => ({ proxyId: n, name: `P${n}`, host: `192.0.2.${n}`, port: '80', user: 'u' }));
  const remove = createProxyRemove({
    ads, jobs, call: pageCall, book, readBin: bin('led', 'tomb', 'bun'),
    store: vaultOf([], [{ email: 'old@example.com', profileIds: ['tomb', 'gone'], proxyId: '2', profileNo: '5' }, { email: 'o2@example.com', profileIds: ['gone'], proxyId: '4' }]),
    bundles: (ids) => { assert.deepEqual(ids, ['led', 'tomb', 'bun']); return [{ profileId: 'bun', host: '192.0.2.3', port: '80', user: 'u', proxyId: '' }]; },
  });
  const job = await ended(jobs, (await remove({ proxyIds: ['1', '2', '3', '4'], ignoreTrash: false, allowTest: true })).id);
  assert.deepEqual(sent, [[['4'], { ignoreTrash: true }]], 'the one whose profile has left the bin goes');
  assert.deepEqual(rows(job), [...Array(3).fill(['warn', 'Profile đã xóa còn dùng']), ['done', 'Đã xóa']]);
  assert.deepEqual(job.items.slice(0, 3).map((i) => i.info.trash), [[{ no: '100', name: 'shop-led' }], [{ no: '101', name: 'shop-tomb' }], [{ no: '102', name: 'shop-bun' }]]);
  assert.deepEqual([job.status, job.result.kept, job.result.removed], ['done', 3, 1]);
});

test('profiles of the bin that no book names are counted, in the result and before a delete', async () => {
  const { ads, jobs } = world();
  const book = createTrashBook(null);
  book.record([{ profile_id: 'led', user_proxy_config: { proxy_host: '198.51.100.9', proxy_port: '1' } }]);
  const deps = {
    ads, jobs, call: pageCall, book,
    store: vaultOf([{ email: 'a@example.com', profileId: 'mail', proxyId: '9' }], [{ email: 'o@example.com', profileIds: ['tomb'], proxyId: '8' }, { email: 'n@example.com', profileIds: ['noproxy'], proxyId: null }]),
    bundles: () => [{ profileId: 'bun', host: '198.51.100.8', port: '1', user: '', proxyId: '' }, { profileId: 'empty', host: '', port: '', user: '', proxyId: '' }],
  };
  const all = bin('led', 'mail', 'tomb', 'bun', 'noproxy', 'empty', 'app');
  const remove = createProxyRemove({ ...deps, readBin: all, recentBin: all });
  assert.deepEqual(await remove.binUnknown(), { binUnknown: 3 }, 'noproxy, empty, app');
  assert.equal((await ended(jobs, (await remove({ proxyIds: ['1'] })).id)).result.binUnknown, 3);
  assert.deepEqual(await createProxyRemove({ ...deps, recentBin: async () => [] }).binUnknown(), { binUnknown: 0 });
  const down = async () => { throw new Error('down'); };
  await quiet(async () => {
    assert.deepEqual(await createProxyRemove({ ...deps, recentBin: down }).binUnknown(), { binUnknown: null });
    const job = await ended(jobs, (await createProxyRemove({ ...deps, readBin: down })({ proxyIds: ['2'] })).id);
    assert.equal(job.result.binUnknown, null);
  });
});

test('another login on the same host:port is another proxy', async () => {
  const { ads, jobs, sent } = world();
  ads.listProxies = async () => [{ proxyId: '1', host: '192.0.2.1', port: '80', user: 'u1' }, { proxyId: '2', host: '192.0.2.1', port: '80', user: 'u2' }];
  const remove = createProxyRemove({ ads, jobs, call: pageCall, readBin: bin('b'), bundles: () => [{ profileId: 'b', host: '192.0.2.1', port: '80', user: 'u1', proxyId: '' }] });
  await ended(jobs, (await remove({ proxyIds: ['1', '2'] })).id);
  assert.deepEqual(sent, [[['2'], { ignoreTrash: true }]]);
});

test('a book or the bin that cannot be read keeps every proxy; nothing is sent, ignoreTrash never used', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-trash-'));
  const file = path.join(dir, 'deleted-proxies.json');
  fs.writeFileSync(file, '{ broken');
  const broken = () => { throw new Error('no'); };
  for (const deps of [{ book: createTrashBook(file), readBin: bin('b') }, { readBin: async () => broken() }, { readBin: bin('b'), bundles: broken }, { readBin: bin('b'), store: { all: () => [], removed: broken } }, { store: null }]) {
    const { ads, jobs, sent } = world();
    const remove = createProxyRemove({ ads, jobs, call: pageCall, ...deps });
    const job = await quiet(async () => ended(jobs, (await remove({ proxyIds: ['1', '2'] })).id));
    assert.deepEqual(rows(job), [['error', 'Chưa rõ thùng rác: giữ'], ['error', 'Chưa rõ thùng rác: giữ']]);
    assert.equal(sent.length, 0);
  }
  assert.throws(() => createTrashBook(file).record([{ profile_id: 'z', user_proxy_config: { proxy_host: 'h' } }]));
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken', 'never overwritten');
  fs.rmSync(file);
  createTrashBook(file).record([{ profile_id: 'z', user_proxy_config: { proxy_host: 'h', proxy_port: '1' } }]);
  assert.equal(createTrashBook(file).read()[0].profileId, 'z', 'kept across a restart');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the adapter: note is written by id; off means nothing is called', async () => {
  const { ads, jobs, sent } = world();
  const ui = createProxyBookUi({ ads, jobs, monitor: {}, on: true });
  assert.deepEqual(await ui.note({ proxyId: '1', note: ' sim 3 ' }), { proxyId: '1', note: 'sim 3' });
  const off = createProxyBookUi({ ads, jobs, monitor: {}, on: false });
  await assert.rejects(off.remove({ proxyIds: ['1'] }), /Chưa dùng được/);
  await assert.rejects(off.note({ proxyId: '1', note: '' }), /Chưa dùng được/);
  assert.equal(sent.length, 1);
});
