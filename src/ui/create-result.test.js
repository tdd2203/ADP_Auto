// "Kết quả tạo profile" (owner 2026-12-04): each row of a create carries the few facts the page shows; what was sent to
// AdsPower (`applied`) stays in memory and never reaches the job or the history; "Thử lại" runs the same target again.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { OS_ICON_SOURCE } from './os-icon-source.js';
import { createActions, shortWhy } from './actions.js';
import { JobManager } from './jobs.js';
import { learnLimitFrom } from './vault.js';

const APPLIED = (n) => [{ key: 'kernel_version', group: 'a', label: 'Phiên bản Chrome', value: 'Chrome 155', state: 'fixed' }, { key: 'proxy', group: 'b', label: 'Proxy', value: `#${n}`, state: 'fixed' }];
const dirs = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function setup({ proxies = ['1', '2'], failFirst = false, readFails = false, gate = null, kept = false, createError = null, book = false, busy = [], persist = () => {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-result-'));
  dirs.push(dir);
  let n = 0;
  const state = { gate: {}, jobs: [], login: {} };
  const jobs = new JobManager({ hub: { send() {} }, state, persist() {} });
  let first = failFirst;
  let firstRead = readFails;
  const limitFile = path.join(dir, 'plan.json');
  const held = [];
  const profiles = [];
  const sentTo = [];
  const actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */,
    ads: {
      cfg: { testProxyIds: [] }, call: async (cmd) => ({ list: cmd === 'get-proxy-list' ? proxies.map((id) => ({ proxy_id: id, type: 'http', host: `h${id}`, port: '1' })) : [] }),
      proxyCountries: async () => new Map(proxies.map((id) => [id, { country: 'VN' }])),
      listProfiles: async () => { if (firstRead) { firstRead = false; throw new Error('timeout'); } return []; },
      pickFreeProxies: async (n_, { exclude = [] } = {}) => {
        const id = proxies.find((p) => !exclude.includes(p) && !held.includes(p) && !busy.includes(p));
        if (!id) throw Object.assign(new Error('short'), { name: 'ProxyBookError', code: 'PROXY_FREE_SHORT', short: 1 });
        held.push(id);
        return [{ proxyId: id, country: 'VN' }];
      },
      releaseProxies: (ids) => ids.forEach((x) => held.splice(held.indexOf(x), 1)), listProxies: async () => [],
      setNewProfileAppearance: async () => ({}),
      createProfile: async (body) => {
        sentTo.push(body.proxyid);
        if (first) { first = false; throw createError ?? new Error('AdsPower: bận'); }
        n++;
        return { profile_id: `n${n}`, profile_no: String(900 + n), chrome_version: '155', applied: APPLIED(n) };
      },
      updateProfile: async () => ({}), closeAndConfirm: async () => {}, deleteFreshProfiles: async () => { if (kept) throw new Error('refused'); }, getActive: async () => ({ active: false }),
    },
    proxyBook: book, listMailboxes: async () => null, state, persist, needsMeasured: false, limitFile,
    store: { find: () => null, all: () => [], removed: () => [], byProfile: () => null, settings: { proxyLimit: 1 } },
    monitor: { profiles, raw: [], groups: [], openIds: new Set(), profile: () => null, tick: async () => {}, publish: () => {}, emailFor: () => '' },
    jobs, runGate: async () => gate ?? { ok: true, passed: 1, total: 1, fails: [], reported: [], identity: null, score: { score: 93.3 } },
  });
  const ended = (job) => new Promise((r) => { const look = () => (['done', 'failed'].includes(job.status) ? r(job) : setTimeout(look, 5)); look(); });
  return { actions, jobs, state, ended, held, limitFile, profiles, sentTo };
}

test('rows carry number, proxy and score; what was sent is read apart and is on no job and in no history', async () => {
  const t = setup();
  const job = await t.ended(await t.actions.quickCreate({ mode: 'count', count: 2 }));
  assert.deepEqual(job.items.map((i) => [i.status, i.info.no, i.info.proxy.country, i.info.score, i.info.why]), [['done', '901', 'VN', 93.3, ''], ['done', '902', 'VN', 93.3, '']]);
  const { applied } = t.actions.appliedOf(job.id);
  assert.deepEqual(Object.values(applied).map((a) => a[1].value), ['#1', '#2']);
  assert.doesNotMatch(JSON.stringify([t.jobs.list(), t.state.jobs]), /Phiên bản Chrome|kernel_version/);
  assert.deepEqual(t.actions.appliedOf('khong-co'), { applied: null });
});

test('a row that left nothing behind says why in a few words and can be tried again, once', async () => {
  const t = setup({ readFails: true });
  const job = await t.ended(await t.actions.quickCreate({ mode: 'count', count: 2 }));
  const bad = job.items.find((i) => i.status === 'error');
  assert.deepEqual([bad.info.why, bad.info.retry], ['Chưa đọc được AdsPower', true]);
  const again = await t.ended(t.actions.retryCreate({ jobId: job.id, key: bad.key }));
  assert.deepEqual(again.items.map((i) => [i.key, i.status]), [[bad.key, 'done']]);
  assert.throws(() => t.actions.retryCreate({ jobId: job.id, key: bad.key }), /Đã thử lại rồi/);
  const good = job.items.find((i) => i.status === 'done');
  assert.throws(() => t.actions.retryCreate({ jobId: job.id, key: good.key }), /Không thử lại được/);
  assert.throws(() => t.actions.retryCreate({ jobId: 'cu', key: bad.key }), /Không thử lại được/);
});

test('every short reason is at most 6 words; a locked or half-made profile is not retried', () => {
  const all = ['chưa lưu đủ cài đặt', 'đã gắn profile p1', 'đã có profile tên x: không tạo', 'Thiếu 1 proxy trống. Thêm proxy', 'Proxy #12: đang được dùng', 'Chưa đọc được profile', 'bất kỳ'].map(shortWhy);
  for (const x of all) assert.ok(x.why.split(/\s+/).length <= 6, x.why);
  assert.deepEqual(all.map((x) => x.retry), [false, false, false, true, true, true, false]);
  assert.equal(all[4].ownProxy, true);
  const long = shortWhy('Proxy #12: đã đủ ba tài khoản đang dùng chung rồi. Chưa tạo.');
  assert.deepEqual(long, { why: 'Proxy #12 không dùng được', retry: true, ownProxy: true });
});

test('an unknown error after the create call gets no "Thử lại": the profile may exist', async () => {
  for (const createError of [new Error('AdsPower: bận'), new Error('Chưa đọc được profile'), new Error('Proxy #1: lạ')]) {
    const t = setup({ failFirst: true, createError });
    const job = await t.ended(await t.actions.quickCreate({ mode: 'count', count: 1 }));
    assert.equal(job.items[0].info.retry, false, createError.message);
    assert.throws(() => t.actions.retryCreate({ jobId: job.id, key: job.items[0].key }), /Không thử lại được/);
  }
});

test('a half-made profile shows its number on its row and is not tried again', async () => {
  const t = setup({ failFirst: true, createError: Object.assign(new Error('languages'), { profile: { profile_id: 'h1', profile_no: '777' } }) });
  const job = await t.ended(await t.actions.quickCreate({ mode: 'count', count: 1 }));
  assert.deepEqual([job.items[0].info.no, job.items[0].info.why, job.items[0].info.retry], ['777', 'Tạo dở, đã khóa', false]);
});

test('failed the check: deleted loses its number and settings and may be tried again; kept shows it, locked', async () => {
  const fail = { ok: false, passed: 25, total: 26, fails: ['cores'], reported: [], identity: null, score: { score: 70 } };
  const gone = setup({ gate: fail });
  const a = await gone.ended(await gone.actions.quickCreate({ mode: 'count', count: 1 }));
  assert.deepEqual([a.items[0].info.no, a.items[0].info.why, a.items[0].info.retry], ['', 'Đã xóa, thử lại', true]);
  assert.deepEqual(gone.actions.appliedOf(a.id).applied, {});
  const stays = setup({ gate: fail, kept: true });
  const b = await stays.ended(await stays.actions.quickCreate({ mode: 'count', count: 1 }));
  assert.deepEqual([b.items[0].info.no, b.items[0].info.why, b.items[0].info.retry], ['901', 'Không đạt, đã khóa', false]);
});

test('"Thử lại" is refused while the plan is full, and stays possible once there is room', async () => {
  const t = setup({ readFails: true });
  const job = await t.ended(await t.actions.quickCreate({ mode: 'count', count: 1 }));
  const again = () => t.actions.retryCreate({ jobId: job.id, key: job.items[0].key });
  t.profiles.push({ id: 'x', no: '1', name: 'x', proxy: {} });
  learnLimitFrom('exceeds the limit of 1', { file: t.limitFile });
  assert.throws(again, /Không đủ chỗ/);
  t.profiles.length = 0;
  assert.equal((await t.ended(again())).items[0].status, 'done');
});

test('a full plan with no profile left behind may be tried again; the held proxy is given back', async () => {
  for (const said of ['after restoration the number of profiles exceeds the package limit', 'exceeds the limit of 5']) {
    const t = setup({ book: true, failFirst: true, createError: new Error(said) });
    const job = await t.ended(await t.actions.quickCreate({ mode: 'count', count: 1 }));
    assert.deepEqual([job.items[0].info.why, job.items[0].info.retry, t.held], ['Gói đã đầy', true, []], said);
  }
});

test('the plan words from a step after the create offer no other try: the profile exists', async () => {
  for (const said of ['after restoration the number of profiles exceeds the package limit', 'exceeds the limit of 5']) {
    let broke = false;
    const t = setup({ book: true, persist: () => { if (!broke && t.sentTo.length) { broke = true; throw new Error(said); } } });
    const job = await t.ended(await t.actions.quickCreate({ mode: 'count', count: 1 }));
    assert.deepEqual([broke, t.sentTo.length, job.items[0].info.retry], [true, 1, false], said);
    assert.notEqual(job.items[0].info.why, 'Gói đã đầy', said);
    assert.throws(() => t.actions.retryCreate({ jobId: job.id, key: job.items[0].key }), /Không thử lại được/);
  }
});

test('a full-plan error that carries a half-made profile is never tried again, and keeps its number', async () => {
  for (const said of ['after restoration the number of profiles exceeds the package limit', 'exceeds the limit of 5']) {
    const createError = Object.assign(new Error(said), { profile: { profile_id: 'h5', profile_no: '555' } });
    const t = setup({ book: true, failFirst: true, createError });
    const job = await t.ended(await t.actions.quickCreate({ mode: 'count', count: 1 }));
    assert.deepEqual([job.items[0].info.no, job.items[0].info.why, job.items[0].info.retry], ['555', 'Tạo dở, đã khóa', false], said);
    assert.throws(() => t.actions.retryCreate({ jobId: job.id, key: job.items[0].key }), /Không thử lại được/);
    assert.equal(t.sentTo.length, 1);
  }
});

test('"Thử lại" after a hand-picked proxy was the trouble: another proxy, given back when it fails again', async () => {
  const t = setup({ book: true, busy: ['1'], failFirst: true, createError: new Error('AdsPower: bận') });
  const job = await t.ended(await t.actions.quickCreate({ mode: 'count', count: 1, proxyIds: ['1'] }));
  assert.deepEqual([job.items[0].info.why, job.items[0].info.ownProxy, job.items[0].info.retry, t.sentTo], ['Proxy h1: đang được dùng', true, true, []]);
  const again = await t.ended(t.actions.retryCreate({ jobId: job.id, key: job.items[0].key }));
  assert.equal(again.items[0].status, 'error');
  assert.deepEqual([t.sentTo, t.held], [['2'], []]);
});

test('a deleted gate failure leaves nothing: no lock record, and it holds neither a slot nor its proxy', async () => {
  const fail = { ok: false, passed: 25, total: 26, fails: ['cores'], reported: [], identity: null, score: null };
  const t = setup({ proxies: ['1'], gate: fail });
  learnLimitFrom('exceeds the limit of 1', { file: t.limitFile });
  const job = await t.ended(await t.actions.quickCreate({ mode: 'count', count: 1 }));
  assert.deepEqual(t.state.gate, {});
  const again = await t.ended(t.actions.retryCreate({ jobId: job.id, key: job.items[0].key }));
  assert.deepEqual([again.items[0].status, t.sentTo], ['gate-failed', ['1', '1']]);
  const kept = setup({ proxies: ['1', '2'], gate: fail, kept: true });
  learnLimitFrom('exceeds the limit of 1', { file: kept.limitFile });
  await kept.ended(await kept.actions.quickCreate({ mode: 'count', count: 1 }));
  assert.equal(kept.state.gate.n1.status, 'fail');
  assert.throws(() => kept.actions.createByCount({ count: 1 }), /Không đủ chỗ/, 'a kept one holds its slot');
});

test('GET /api/jobs/:id/applied is behind the token like every /api route', () => {
  const server = fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8');
  assert.match(server, /startsWith\('\/api\/'\)\) \{\n\s+if \(!tokenOk\(req, url\)\) throw new HttpError\(401/);
  assert.match(server, /\/api\\\/jobs\\\/\(\[\\w-\]\+\)\\\/applied/);
});

// The page side: public/views.js between "// result start" and "// result end".
const src = fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8');
const ctx = { RUNNING_ITEM: new Set(['working', 'checking']) };
vm.runInNewContext(`${src.slice(src.indexOf('// result start'), src.indexOf('// result end'))}\nthis.f = { rsSorted, rsCounts, rsWord, rsParams, rsStep, rsPercent };`, ctx);
const { rsSorted, rsCounts, rsWord, rsParams, rsStep, rsPercent } = ctx.f;
const plain = (x) => JSON.parse(JSON.stringify(x));

test('trouble first; a count of zero is not said', () => {
  const rows = [{ k: 1, status: 'done' }, { k: 2, status: 'pending' }, { k: 3, status: 'error' }, { k: 4, status: 'checking' }, { k: 5, status: 'warn' }, { k: 6, status: 'gate-failed' }];
  assert.deepEqual(plain(rsSorted(rows)).map((r) => r.k), [3, 6, 5, 4, 2, 1]);
  assert.deepEqual(plain(rsCounts([{ status: 'done' }, { status: 'done' }, { status: 'error' }])).map((x) => `${x[1]} ${x[2]}`), ['2 đạt', '1 lỗi']);
  assert.equal(rsWord({ status: 'error', info: { why: 'Thiếu proxy trống' }, detail: 'câu rất dài' }), 'Thiếu proxy trống');
  assert.equal(rsWord({ status: 'skipped', detail: 'một câu dài hơn sáu chữ thì không hiện ra' }), 'Bỏ qua');
});

test('shared values are said once, differing ones per profile; none sent: nothing', () => {
  const view = plain(rsParams([{ name: 'a', applied: APPLIED(1) }, { name: 'b', applied: APPLIED(2) }, { name: 'c', applied: null }]));
  assert.deepEqual(view.same.map((x) => [x.key, x.value]), [['kernel_version', 'Chrome 155']]);
  assert.deepEqual(view.differ.map((x) => x.key), ['proxy']);
  assert.deepEqual(view.rows.map((r) => r.values), [['#1'], ['#2'], null]);
  assert.equal(view.without, 1);
  assert.equal(rsParams([{ name: 'a', applied: null }]), null);
});

test('a key only one system sends (Mac only) is a difference, said as "—" where it is absent', () => {
  const view = plain(rsParams([{ name: 'a', applied: [...APPLIED(1), { key: 'screen', label: 'Màn hình', value: '3440x1440' }] }, { name: 'b', applied: APPLIED(1) }]));
  assert.deepEqual(view.differ.map((x) => x.key), ['screen']);
  assert.deepEqual(view.rows.map((r) => r.values), [['3440x1440'], ['—']]);
});

// resultTable and paramsView, with the few page helpers they use.
const part = (from, to) => src.slice(src.indexOf(from), src.indexOf(to));
function page() {
  const c = {
    RUNNING_ITEM: new Set(['working', 'checking']), NIL: '—', S: { snap: { groups: [], profiles: [] } }, RES: { sending: new Set(), applied: new Map() },
    esc: (v) => String(v ?? ''), say: (v) => String(v ?? ''), countryFlag: () => '', skeleton: () => 'đang đọc',
  };
  vm.runInNewContext(`${OS_ICON_SOURCE}\n${part('// result start', '// result end')}\nconst rsName = (r) => (String(r.key).startsWith('blank:') ? '' : r.info?.name || r.label);\n${part('function resultTable(', 'function renderProgress(')}\nthis.f = { resultTable, paramsView, rsWord };`, c);
  return c;
}

test('every "Thử lại" and every unnamed row can be told apart by a screen reader', () => {
  const { f } = page();
  const bad = (key, info = {}) => ({ key, jobId: 'j', label: key, status: 'error', info: { why: 'Thiếu proxy trống', retry: true, ...info } });
  const html = f.resultTable([bad('blank:r:1'), bad('blank:r:2', { no: '1036' }), bad('blank:r:3'), bad('a@x.org')]);
  assert.deepEqual([...html.matchAll(/aria-label="(Thử lại[^"]*)"/g)].map((m) => m[1]), ['Thử lại dòng 1', 'Thử lại profile 1036', 'Thử lại dòng 3', 'Thử lại dòng 4']);
  assert.deepEqual([...html.matchAll(/class="rs-name"[^>]*>(.*?)<\/td>/g)].map((m) => m[1]), ['<span class="sr-only">Dòng 1</span>', '<span class="sr-only">Profile 1036</span>', '<span class="sr-only">Dòng 3</span>', 'a@x.org']);
});

test('a failed row of a run whose new group stayed says so next to the reason', () => {
  const { f } = page();
  assert.equal(f.rsWord({ status: 'error', info: { why: 'Không tạo được', note: 'Nhóm đã tạo' } }), 'Không tạo được · Nhóm đã tạo');
  assert.equal(f.rsWord({ status: 'gate-failed', info: { note: 'Nhóm đã tạo' } }), 'Không đạt kiểm tra · Nhóm đã tạo');
});

test('"Thông số" says out of how many when some rows have nothing held', () => {
  const c = page();
  const rows = Array.from({ length: 10 }, (_, i) => ({ key: `k${i}`, jobId: 'j', label: `r${i}`, status: 'done', info: { no: String(i + 1) } }));
  c.RES.applied.set('j', Object.fromEntries(rows.map((r, i) => [r.key, i < 7 ? APPLIED(i) : null])));
  assert.match(c.f.paramsView(rows), /<h3 class="rs-h">Chung \(7\/10 profile\)<\/h3>/);
  c.RES.applied.set('j', Object.fromEntries(rows.map((r, i) => [r.key, APPLIED(i)])));
  assert.match(c.f.paramsView(rows), /Chung cho cả lượt/);
});

test('the step of a row follows what the server reported; a stopped run never reads 100%', () => {
  const at = (r) => { const s = rsStep(r); return `${s.at}${s.end ? ` ${s.end}` : ''}`; };
  const P = { id: '6', country: 'VN' };
  assert.equal(at({ status: 'pending' }), '-1');
  assert.equal(at({ status: 'working', startedAt: 1, info: { proxy: P } }), '1');
  assert.equal(at({ status: 'checking', startedAt: 1, info: { proxy: P, no: '7' } }), '2');
  assert.equal(at({ status: 'working', startedAt: 1, info: { proxy: P, no: '7' } }), '3');
  assert.equal(at({ status: 'done', info: {} }), '4 done');
  assert.equal(at({ status: 'warn', info: {} }), '3 warn');
  assert.equal(at({ status: 'gate-failed', info: {} }), '2 fail');
  assert.equal(at({ status: 'error', startedAt: 1, info: {} }), '0 fail'); // no proxy free
  assert.equal(at({ status: 'error', startedAt: 1, info: { proxy: P, no: '7' } }), '1 fail'); // made half
  assert.equal(at({ status: 'skipped', info: {} }), '-1 stop'); // never started
  assert.equal(at({ status: 'working', startedAt: 1, info: { proxy: { ...P, testing: true } } }), '0'); // trying the proxy
  assert.equal(at({ status: 'error', startedAt: 1, info: { proxy: { ...P, testing: true } } }), '0 fail'); // it did not connect
  assert.equal(rsPercent([{ status: 'done' }, { status: 'pending' }]), 50);
  assert.equal(rsPercent([{ status: 'cancelled', info: {} }, { status: 'cancelled', info: {} }]), 0);
  assert.equal(rsPercent([{ status: 'checking', startedAt: 1, info: { proxy: P, no: '7' } }]), 50);
});
