// The Delete box (owner 2026-12-04): one click, `save` an explicit boolean. Unticked goes straight to the back end's
// trashProfiles (rule 1, third exception), ticked goes to retire. Fake back end and fake retire: nothing real is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createActions } from './actions.js';
import { JobManager } from './jobs.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const until = async (fn) => {
  for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(fn(), 'timed out');
};
const prof = (id, no, name = `shop${no}@example.com`) => ({ id, no, name, isTest: name.startsWith('TEST-'), email: name, linked: true });
/** The records AdsPower gave for these profiles. */
const rawOf = (list) => list.map((p) => ({ profile_id: p.id, profile_no: String(p.no), name: p.name, user_proxy_config: { proxy_host: `192.0.2.${p.no}`, proxy_port: '80' } }));

function setup({ profiles, open = [], trash, retire, testDelete, trashBook } = {}) {
  const t = { trashed: [], retired: [], testDeleted: [], forgotten: [], noted: [] };
  const list = profiles ?? [prof('a1', 1), prof('a2', 2), prof('a3', 3)];
  const monitor = { profiles: list, openIds: new Set(open), profile: (id) => list.find((p) => p.id === id) ?? null, forget: (id) => t.forgotten.push(id), tick() {}, publish() {}, raw: rawOf(list) };
  const jobs = new JobManager({ hub: { broadcast() {}, send() {} }, state: { jobs: [] }, persist() {} });
  const ads = {
    getProfile: async (id) => ({ profile_id: id, name: list.find((p) => p.id === id)?.name }),
    getActive: async () => ({ active: false }),
    trashProfiles: async (ids, o) => { t.trashed.push([ids, o]); return trash ? trash(ids) : ids.map((id) => ({ profileId: id, name: 'x', outcome: 'trashed', reason: null })); },
    deleteTestProfiles: async (ids) => { t.testDeleted.push(ids); return testDelete?.(ids); },
  };
  const state = { gate: {}, scores: [{ profileId: 'a1', deleted: false }] };
  t.state = state;
  t.jobs = jobs;
  t.monitor = monitor;
  t.actions = createActions({ ads, jobs, monitor, state, persist() {}, store: {}, proxyBook: false, trashBook: trashBook ?? { record: (records) => t.noted.push({ ids: records.filter(Boolean).map((r) => r.profile_id), before: t.trashed.length + t.retired.length === 0 }), read: () => [] }, retire: async (_a, id) => { t.retired.push(id); if (retire) return retire(id); return { file: 'x.json', bundle: { cookies: [1, 2] } }; } });
  t.run = async (body) => { const job = t.actions.deleteProfiles(body); await until(() => ['done', 'failed', 'cancelled'].includes(job.status)); return job; };
  return t;
}
const rowOf = (job, id) => job.items.find((i) => i.key === id);

test('save missing or not a boolean: refused, nothing called', () => {
  for (const save of [undefined, null, 'false', 0, 1, 'true', [], {}]) {
    const t = setup();
    assert.throws(() => t.actions.deleteProfiles({ profileIds: ['a1'], save }), (e) => e.status === 400, String(save));
    assert.deepEqual([t.trashed, t.retired, t.testDeleted], [[], [], []]);
    assert.equal(t.jobs.jobs.size, 0, 'no job either');
  }
  const t = setup();
  assert.throws(() => t.actions.deleteProfiles({ profileIds: ['a1'] }), (e) => e.status === 400);
  assert.throws(() => t.actions.deleteProfiles(), (e) => e.status === 400);
});

test('ids: array of known strings, at most 50', () => {
  const t = setup();
  for (const ids of [undefined, [], 'a1', [1], [{}], ['nope']]) assert.throws(() => t.actions.deleteProfiles({ profileIds: ids, save: false }), (e) => e.status >= 400, JSON.stringify(ids));
  const many = Array.from({ length: 51 }, (_, i) => `x${i}`);
  assert.throws(() => t.actions.deleteProfiles({ profileIds: many, save: false }), (e) => e.status === 400 && /50/.test(e.message));
  assert.deepEqual([t.trashed, t.retired], [[], []]);
});

test('exactly 50 are accepted', async () => {
  const list = Array.from({ length: 50 }, (_, i) => prof(`p${i}`, i + 1));
  const t = setup({ profiles: list });
  const job = await t.run({ profileIds: list.map((p) => p.id), save: false });
  assert.equal(job.status, 'done');
  assert.equal(t.trashed.length, 1, 'one back-end call');
  assert.equal(t.trashed[0][0].length, 50);
});

test('unticked: real profiles go to trashProfiles with the real account, rows leave the list', async () => {
  const t = setup();
  const job = await t.run({ profileIds: ['a1', 'a2'], save: false });
  assert.deepEqual(t.trashed, [[['a1', 'a2'], { account: 'real' }]]);
  assert.deepEqual(t.retired, []);
  assert.deepEqual(job.items.map((i) => i.status), ['done', 'done']);
  assert.deepEqual(t.forgotten, ['a1', 'a2']);
  assert.equal(t.state.scores[0].deleted, true, 'the same bookkeeping as a retire');
  assert.equal(job.status, 'done');
});

test('ticked: retire for every profile, trashProfiles never called', async () => {
  const t = setup();
  const job = await t.run({ profileIds: ['a1', 'a2'], save: true });
  assert.deepEqual(t.retired, ['a1', 'a2']);
  assert.deepEqual(t.trashed, []);
  assert.deepEqual(t.testDeleted, []);
  assert.match(rowOf(job, 'a1').detail, /^Đã xóa · đã lưu dữ liệu$/);
  assert.deepEqual(t.forgotten, ['a1', 'a2']);
});

test('which proxy each profile is on is written down before it is deleted, ticked or not', async () => {
  for (const save of [false, true]) {
    const t = setup();
    await t.run({ profileIds: ['a1', 'a2'], save });
    assert.deepEqual(t.noted, [{ ids: ['a1', 'a2'], before: true }], String(save));
  }
});

test('a refused retire stops that row and deletes nothing', async () => {
  const t = setup({ retire: () => { throw Object.assign(new Error('no'), { name: 'RetireRefused' }); } });
  const job = await t.run({ profileIds: ['a1'], save: true });
  assert.equal(rowOf(job, 'a1').status, 'error');
  assert.deepEqual([t.trashed, t.forgotten], [[], []]);
});

test('an open profile is refused with a reason, the others go on', async () => {
  const t = setup({ open: ['a2'] });
  const job = await t.run({ profileIds: ['a1', 'a2', 'a3'], save: false });
  assert.deepEqual(t.trashed[0][0], ['a1', 'a3']);
  assert.deepEqual(job.items.map((i) => [i.status, i.detail.split(/\s+/).length <= 6]), [['done', true], ['error', true], ['done', true]]);
  assert.match(rowOf(job, 'a2').detail, /mở/);
  assert.deepEqual(t.forgotten, ['a1', 'a3']);
});

test('a profile under a running job is refused and that job is left alone', async () => {
  const t = setup();
  let release;
  const other = t.jobs.create({ kind: 'open', lane: 'quick', title: 'Mở profile #2', items: [{ key: 'a2', label: 'x' }], claims: ['a2'], run: () => new Promise((r) => { release = r; }) });
  await until(() => other.status === 'running');
  const job = await t.run({ profileIds: ['a1', 'a2'], save: false });
  assert.deepEqual(t.trashed[0][0], ['a1']);
  assert.equal(rowOf(job, 'a2').status, 'error');
  assert.match(rowOf(job, 'a2').detail, /việc/);
  assert.equal(t.jobs.claims.get('a2'), other.id, 'the other job keeps its claim');
  release();
});

test('only refused rows: nothing is sent at all', async () => {
  const t = setup({ open: ['a1'] });
  const job = await t.run({ profileIds: ['a1'], save: false });
  assert.deepEqual(t.trashed, []);
  assert.equal(rowOf(job, 'a1').status, 'error');
});

test('mixed outcomes are reported per row; unknown is never shown as deleted', async () => {
  const t = setup({
    profiles: [prof('a1', 1), prof('a2', 2), prof('a3', 3), prof('a4', 4), prof('a5', 5)],
    trash: (ids) => ids.map((id, i) => ({ profileId: id, name: 'x', ...[
      { outcome: 'trashed', reason: null }, { outcome: 'refused', reason: 'PROFILE_OPEN' }, { outcome: 'failed', reason: 'STILL_LISTED' },
      { outcome: 'unknown', reason: 'READBACK_FAILED' }, { outcome: 'refused', reason: 'NOT_FOUND' }][i] })),
  });
  const job = await t.run({ profileIds: ['a1', 'a2', 'a3', 'a4', 'a5'], save: false });
  assert.deepEqual(job.items.map((i) => i.status), ['done', 'error', 'error', 'unknown', 'error']);
  assert.equal(rowOf(job, 'a4').detail, 'Chưa rõ: Làm mới');
  assert.deepEqual(t.forgotten, ['a1'], 'only the confirmed one leaves the list');
  assert.ok(job.items.every((i) => i.detail.split(/\s+/).length <= 6));
  assert.ok(!JSON.stringify(job).includes('READBACK_FAILED'), 'no code reaches the page');
});

test('a back end that sent nothing marks every row, nothing is forgotten', async () => {
  const t = setup({ trash: () => { throw Object.assign(new Error('Chưa đọc được danh sách profile: chưa xóa gì.'), { name: 'ProfileTrashError', code: 'READ_FAILED' }); } });
  const job = await t.run({ profileIds: ['a1', 'a2'], save: false });
  assert.deepEqual(job.items.map((i) => i.status), ['error', 'error']);
  assert.deepEqual(t.forgotten, []);
});

test('TEST profiles keep their direct path (deleteTestProfiles), never trashProfiles', async () => {
  const t = setup({ profiles: [prof('t1', 9, 'TEST-auto-xoa-duoc-1'), prof('a1', 1)] });
  const job = await t.run({ profileIds: ['t1', 'a1'], save: false });
  assert.deepEqual(t.testDeleted, [['t1']]);
  assert.deepEqual(t.trashed, [[['a1'], { account: 'real' }]]);
  assert.deepEqual(job.items.map((i) => i.status), ['done', 'done']);
});

test('trashProfiles is reachable from the Delete action only', () => {
  const root = path.join(HERE, '..', '..');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const files = ['src', 'scripts'].flatMap((d) => walk(path.join(root, d))).filter((f) => /\.[cm]?js$/.test(f));
  assert.ok(files.some((f) => f.includes(`${path.sep}scripts${path.sep}`)) && files.length > 100, `the scan sees both trees (${files.length})`);
  const users = files.filter((f) => /trashProfiles/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f).split(path.sep).join('/')).sort();
  // The definition and its own tests, the one caller, and the caller's tests (this file, and the proxy-freed one with its fake back end).
  assert.deepEqual(users, ['src/browser/adspower/index.js', 'src/browser/adspower/recycle-bin.test.js', 'src/browser/adspower/trash-profiles.test.js', 'src/ui/actions.js', 'src/ui/delete-direct.test.js', 'src/ui/proxy-freed.test.js']);
  const src = fs.readFileSync(path.join(HERE, 'actions.js'), 'utf8');
  assert.equal([...src.matchAll(/\.trashProfiles\(/g)].length, 1, 'one call site');
  assert.equal([...src.matchAll(/\[\s*['"`]trashProfiles/g)].length, 0, 'never by a computed name');
  const start = src.indexOf('    deleteProfiles({ profileIds, save, keepProxy = false } = {}) {');
  const end = src.indexOf('\n    },\n  };\n  return api;', start);
  assert.ok(start > 0 && end > start);
  assert.ok(src.slice(start, end).includes('.trashProfiles('), 'inside deleteProfiles');
  assert.ok(src.slice(start, end).includes("typeof save !== 'boolean'"), 'the boolean check is in the same function');
  // The server wires it to one route and tells the page it exists.
  const server = fs.readFileSync(path.join(HERE, 'server.js'), 'utf8');
  assert.match(server, /'delete-profiles': actions\.deleteProfiles/);
  assert.match(server, /directDelete: true/);
});

// ---- a delete nobody got the answer of (E2, E4) and the same delete asked twice -------------------------------------

const quiet = async (fn) => {
  const { warn, error } = console;
  console.warn = console.error = () => {};
  try {
    return await fn();
  } finally {
    Object.assign(console, { warn, error });
  }
};
const rows = (job) => job.items.map((i) => [i.status, i.detail]);
const UNSURE_ROW = ['unknown', 'Chưa rõ: Làm mới'];

test('an unexpected error while deleting leaves the rows unknown, never "not deleted"; the list is read again', async () => {
  const boom = () => { throw new Error('socket hang up'); };
  for (const [body, profiles, extra] of [
    [{ profileIds: ['a1', 'a2'], save: false }, undefined, { trash: boom }],
    [{ profileIds: ['t1'], save: false }, [prof('t1', 9, 'TEST-auto-xoa-duoc-1')], { testDelete: boom }],
    [{ profileIds: ['a1'], save: true }, undefined, { retire: boom }],
  ]) {
    const t = setup({ profiles, ...extra });
    let read = 0;
    t.monitor.tick = () => { read++; };
    const job = await quiet(() => t.run(body));
    assert.deepEqual(rows(job), body.profileIds.map(() => UNSURE_ROW), JSON.stringify(body));
    assert.equal(job.status, 'done');
    assert.deepEqual(t.forgotten, [], 'nothing is taken as deleted');
    assert.ok(read > 0);
  }
});

test('a back end that answers for only some rows leaves the others unknown', async () => {
  const t = setup({ trash: (ids) => [{ profileId: ids[0], outcome: 'trashed' }] });
  const job = await t.run({ profileIds: ['a1', 'a2'], save: false });
  assert.deepEqual(job.items.map((i) => i.status), ['done', 'unknown']);
  assert.equal(job.items[1].detail, 'Chưa rõ: Làm mới');
  assert.ok(job.log.some((l) => l.key === 'a2' && l.msg === 'Chưa rõ kết quả xóa'), 'and it is watched like any unknown one');
});

/** actions over a recycle bin that lists `bin()`; the bookkeeping is seen in forgotten and scores. */
function over({ jobs, state, bin, settleMs = [1, 1, 1] }) {
  const t = { forgotten: [], reads: 0, saves: 0 };
  const monitor = { profiles: [], openIds: new Set(), profile: () => null, forget: (id) => t.forgotten.push(id), tick() {}, publish() {} };
  const ads = { call: async (command) => { assert.equal(command, 'get-recycle-bin-list'); t.reads++; return { list: bin().map((profile_id) => ({ profile_id })) }; } };
  createActions({ ads, jobs, monitor, state, persist: () => { t.saves++; }, store: {}, proxyBook: false, settleMs });
  return t;
}
const pause = (ms = 30) => new Promise((r) => setTimeout(r, ms));

test('the server dies mid-delete: sent rows come back unknown, and the books are written once the bin shows the profile', async () => {
  for (const save of [false, true]) {
    let onDisk = '';
    const hang = () => new Promise(() => {});
    const list = [prof('a1', 1), prof('a2', 2), prof('a3', 3)];
    const state = { gate: {}, jobs: [], scores: [] };
    const persist = () => {};
    persist.flush = () => { onDisk = JSON.stringify(state); };
    const jobs = new JobManager({ hub: { send() {} }, state, persist });
    const monitor = { profiles: list, raw: rawOf(list), openIds: new Set(['a3']), profile: (id) => list.find((p) => p.id === id) ?? null, forget() {}, tick() {}, publish() {} };
    const ads = { getProfile: async (id) => ({ profile_id: id, name: 'x' }), getActive: async () => ({ active: false }), trashProfiles: hang };
    const job = createActions({ ads, jobs, monitor, state, persist, store: {}, proxyBook: false, retire: hang }).deleteProfiles({ profileIds: ['a1', 'a2', 'a3'], save });
    assert.equal(job.kind, save ? 'retire' : 'delete');
    await until(() => onDisk.includes('"sent":true'));

    const after = JSON.parse(onDisk);
    after.scores = [{ profileId: 'a1', deleted: false }, { profileId: 'a2', deleted: false }];
    const back = new JobManager({ hub: { send() {} }, state: after, persist() {} });
    const expected = save ? [['unknown', 'Chưa rõ'], ['cancelled', ''], ['error', 'Đang mở. Đóng trước.']] : [['unknown', 'Chưa rõ'], ['unknown', 'Chưa rõ'], ['error', 'Đang mở. Đóng trước.']];
    assert.deepEqual(rows(back.get(job.id)), expected, `save ${save}`);
    const t = over({ jobs: back, state: after, bin: () => ['a1'] }); // only a1 made it into the bin
    await pause();
    assert.deepEqual(t.forgotten, ['a1']);
    assert.deepEqual(after.scores.map((s) => s.deleted), [true, false]);
    assert.equal(back.get(job.id).items[0].settled, true);
    assert.ok(t.saves > 0);
    // After one more restart the settled row is not booked again.
    const again = over({ jobs: new JobManager({ hub: { send() {} }, state: JSON.parse(JSON.stringify(after)), persist() {} }), state: { scores: [] }, bin: () => ['a1'] });
    await pause();
    assert.deepEqual(again.forgotten, []);
  }
});

test('the recycle bin is read a few times and no more; with nothing unknown it is never read', async () => {
  const none = over({ jobs: new JobManager({ hub: { send() {} }, state: { jobs: [] }, persist() {} }), state: {}, bin: () => [] });
  const stuck = { jobs: [{ id: 'j', kind: 'delete', status: 'running', items: [{ key: 'a1', status: 'working', sent: true }], log: [] }] };
  const never = over({ jobs: new JobManager({ hub: { send() {} }, state: stuck, persist() {} }), state: stuck, bin: () => [] });
  await pause(60);
  assert.deepEqual([none.reads, never.reads, never.forgotten], [0, 3, []]);
});

test('an unknown outcome in a running server is booked once the bin shows it', async () => {
  const list = [prof('a1', 1)];
  const forgotten = [];
  const state = { gate: {}, jobs: [], scores: [{ profileId: 'a1', deleted: false }] };
  const jobs = new JobManager({ hub: { send() {} }, state, persist() {} });
  const monitor = { profiles: list, raw: rawOf(list), openIds: new Set(), profile: (id) => list.find((p) => p.id === id) ?? null, forget: (id) => forgotten.push(id), tick() {}, publish() {} };
  const ads = { trashProfiles: async () => [{ profileId: 'a1', outcome: 'unknown' }], call: async () => ({ list: [{ profile_id: 'a1' }] }) };
  const job = createActions({ ads, jobs, monitor, state, persist() {}, store: {}, proxyBook: false, settleMs: [1] }).deleteProfiles({ profileIds: ['a1'], save: false });
  await until(() => forgotten.length);
  assert.equal(state.scores[0].deleted, true);
  assert.deepEqual(rows(job), [UNSURE_ROW], 'the row keeps what was known then');
});

test('the same id twice in one request is one row and is sent once', async () => {
  const t = setup();
  const job = await t.run({ profileIds: ['a1', 'a1', 'a2', 'a1'], save: false });
  assert.deepEqual(t.trashed, [[['a1', 'a2'], { account: 'real' }]]);
  assert.deepEqual(job.items.map((i) => i.key), ['a1', 'a2']);
});

test('save ticked on a TEST profile: retire, never a direct delete', async () => {
  const t = setup({ profiles: [prof('t1', 9, 'TEST-auto-xoa-duoc-1')] });
  const job = await t.run({ profileIds: ['t1'], save: true });
  assert.deepEqual([t.retired, t.testDeleted, t.trashed], [['t1'], [], []]);
  assert.equal(job.items[0].status, 'done');
});

test('pressed twice: while the first delete runs, the second sends nothing', async () => {
  for (const save of [false, true]) {
    let free;
    const wait = () => new Promise((r) => { free = r; });
    const t = setup({
      trash: (ids) => wait().then(() => ids.map((id) => ({ profileId: id, outcome: 'trashed' }))),
      retire: () => wait().then(() => ({ file: 'x.json', bundle: { cookies: [] } })),
    });
    const first = t.actions.deleteProfiles({ profileIds: ['a1'], save });
    const second = t.actions.deleteProfiles({ profileIds: ['a1'], save });
    await until(() => free);
    free(); // the second job waits its turn behind the first
    await until(() => first.status === 'done' && second.status === 'failed');
    assert.deepEqual(rows(second), [['error', 'Đang có việc chạy.']]);
    assert.equal(t.trashed.length + t.retired.length, 1, `save ${save}`);
  }
});

test('no delete without its note: a note that cannot be written keeps every profile, to be asked again', async () => {
  const broken = { record: () => { throw new Error('disk'); }, read: () => [] };
  for (const save of [false, true]) {
    const t = setup({ profiles: [prof('a1', 1), prof('t1', 9, 'TEST-auto-xoa-duoc-1'), prof('a2', 2)], trashBook: broken });
    const job = await quiet(() => t.run({ profileIds: ['a1', 't1', 'a2'], save }));
    assert.deepEqual(rows(job), Array(3).fill(['error', 'Chưa ghi sổ: giữ']), `save ${save}`);
    assert.ok(job.items.every((i) => i.info.retry && !i.sent));
    assert.deepEqual([t.trashed, t.retired, t.testDeleted, t.forgotten], [[], [], [], []]);
    assert.equal(job.status, 'failed');
  }
});

test('a profile whose AdsPower record is not at hand is kept; the others are deleted', async () => {
  for (const save of [false, true]) {
    const t = setup();
    t.monitor.raw = t.monitor.raw.filter((p) => p.profile_id !== 'a2');
    const job = await t.run({ profileIds: ['a1', 'a2', 'a3'], save });
    assert.deepEqual(job.items.map((i) => i.status), ['done', 'error', 'done'], `save ${save}`);
    assert.deepEqual([rowOf(job, 'a2').detail, rowOf(job, 'a2').info.retry], ['Chưa ghi sổ: giữ', true]);
    assert.deepEqual(save ? t.retired : t.trashed[0][0], ['a1', 'a3']);
    assert.deepEqual(t.noted.map((n) => n.ids), [['a1', 'a3']]);
  }
  const none = setup();
  none.monitor.raw = undefined;
  await none.run({ profileIds: ['a1'], save: false });
  assert.deepEqual(none.trashed, []);
});

test('removing an email keeps the profile and the email when the note cannot be written', async () => {
  let retired = 0;
  const acc = { email: 'a@example.com', profileId: 'a1', proxyId: '1' };
  const store = { find: () => acc, remove: () => assert.fail('the email stays'), all: () => [acc], removed: () => [], byProfile: () => acc };
  const monitor = { profiles: [], openIds: new Set(), profile: () => null, forget() {}, tick() {}, publish() {} };
  const jobs = new JobManager({ hub: { send() {} }, state: { jobs: [] }, persist() {} });
  const ads = { call: async () => ({ list: [] }), cfg: { testProxyIds: [] }, getProfile: async () => ({ profile_id: 'a1', profile_no: '1', name: acc.email }), getActive: async () => ({ active: false }) };
  const actions = createActions({ ads, jobs, monitor, state: {}, persist() {}, store, proxyBook: false, retire: async () => { retired++; }, trashBook: { record: () => { throw new Error('disk'); }, read: () => [] } });
  const job = await quiet(async () => { const j = actions.removeEmail({ email: acc.email, confirm: acc.email }); await until(() => ['done', 'failed'].includes(j.status)); return j; });
  assert.deepEqual([rows(job), job.items[0].info.retry, retired], [[['error', 'Chưa ghi sổ: giữ']], true, 0]);
});

test('the job says which delete it is: "retire" when saved first, "delete" when not (a restart reads it)', async () => {
  for (const [save, kind] of [[true, 'retire'], [false, 'delete']]) assert.equal((await setup().run({ profileIds: ['a1'], save })).kind, kind);
});
