// One rule for every restore (bin, saved bundle, renew): the outcome says whether the profile's data folder WAS copied back.
// Copied = "Đã khôi phục"; not copied (no saved copy, a bundle without data, or the copy failed after the profile came back) =
// "Đã khôi phục · mất đăng nhập", the reason in the job log. Fake AdsPower; the data folders go to a temp root, never AdsPower's.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-truth-'));
process.env.ADS_CACHE_DIR = path.join(tmp, 'cache');
fs.mkdirSync(process.env.ADS_CACHE_DIR, { recursive: true });
const { createActions, RESTORED, RESTORED_LOST, restoreSummary, savedOn } = await import('./actions.js');
const { JobManager } = await import('./jobs.js');
const { BUNDLE_DIR, saveBundle } = await import('../browser/session/index.js');

const until = async (fn) => { for (let i = 0; i < 400 && !fn(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(fn(), 'timed out'); };
const limitFile = path.join(tmp, 'limit.json');
fs.writeFileSync(limitFile, JSON.stringify({ limit: 50 }));
const made = [];
test.after(() => {
  for (const f of made) fs.rmSync(f, { force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** A saved bundle of source `id`; withData: its data folder backup exists (backupOk) or is gone (!backupOk). */
function save(id, { withData = false, backupOk = true, at = '2026-01-01T00:00:00.000Z', tag = '' } = {}) {
  const backup = path.join(tmp, `backup-${id}${tag}`);
  if (withData && backupOk) {
    fs.mkdirSync(path.join(backup, 'Default'), { recursive: true });
    fs.writeFileSync(path.join(backup, 'Default', 'Local State'), 'x');
  }
  const file = saveBundle({
    format: 'adspower-session-bundle', version: 1, exported_at: at,
    source: { profile_id: id, profile_no: id.slice(2), name: `n-${id}`, group_id: '0' },
    layers: ['cookie', 'config'], cookies: [], config: { ua: 'x', user_proxy_config: {}, fingerprint_config: {} },
    fingerprint: null, settings: null, noise: null,
    ...(withData ? { cache: { backup_dir: backup, folder: `${id}_abc`, bytes: 10, files: 1 } } : {}),
  }, path.join(BUNDLE_DIR, `uitest-truth-${id}${tag}.json`));
  made.push(file);
  return path.basename(file);
}

function setup(ids, { restore = null, name = (id) => `n-${id}` } = {}) {
  const t = { restored: [], calls: [] };
  const here = new Set();
  const alive = [];
  const monitor = { profiles: alive, groups: [{ id: '0', name: 'g' }], openIds: new Set(), profile: (id) => alive.find((p) => p.id === id) ?? null, forget() {}, tick() {}, publish() {}, raw: [] };
  const ads = {
    async call(command, args) {
      t.calls.push(command);
      if (command === 'get-recycle-bin-list') return { list: ids.filter((id) => !here.has(id)).map((id) => ({ profile_id: id, profile_no: id.slice(2), name: name(id), group_name: 'g', delete_time: String(Math.floor(Date.now() / 1000) - 86400) })) };
      if (command === 'restore-recycle-bin') { t.restored.push(args.profile_id[0]); await restore?.(args.profile_id[0]); here.add(args.profile_id[0]); return {}; }
      return { list: [] };
    },
    async getProfile(id) { return here.has(id) ? { profile_id: id, profile_no: id.slice(2), name: name(id) } : null; },
    async getCookies() { return '[]'; },
    async listProfiles() { return []; },
  };
  const jobs = new JobManager({ hub: { send() {} }, state: { jobs: [] }, persist() {} });
  const actions = createActions({ ads, jobs, monitor, state: { gate: {}, scores: [], jobs: [], fidelity: {} }, persist() {}, store: { byProfile: () => null }, proxyBook: false, limitFile });
  return { t, actions, jobs, here, alive };
}
const finished = (job) => until(() => !['queued', 'running'].includes(job.status));
const rows = (job) => job.items.map((i) => [i.status, i.detail]);
const logOf = (job, key) => (job.log ?? []).filter((l) => l.key === key).map((l) => l.msg ?? l.text ?? '').join('\n');
const cacheDirs = () => fs.readdirSync(process.env.ADS_CACHE_DIR);

test('bin restore: a saved data folder is copied back and the row says "Đã khôi phục"; no copy says "· mất đăng nhập"', async () => {
  save('tb1', { withData: true });
  const { actions } = setup(['tb1', 'tb2']);
  const job = await actions.renew({ profileIds: ['tb1', 'tb2'], deleteAgain: false });
  await finished(job);
  assert.deepEqual(rows(job), [['done', RESTORED], ['done', RESTORED_LOST]], 'both in ONE job, each told by its own copy');
  assert.ok(cacheDirs().some((d) => d.startsWith('tb1_')), 'the data folder is back under the profile');
  assert.ok(!cacheDirs().some((d) => d.startsWith('tb2_')));
});

test('bin restore: the copy failing after the profile came back is "mất đăng nhập", not an error, and the reason is logged', async () => {
  save('tb3', { withData: true, backupOk: false });
  const { actions, t } = setup(['tb3']);
  const job = await actions.renew({ profileIds: ['tb3'], deleteAgain: false });
  await finished(job);
  assert.deepEqual(t.restored, ['tb3']);
  assert.deepEqual(rows(job), [['done', RESTORED_LOST]]);
  assert.match(logOf(job, 'tb3'), /Chép lỗi: bản sao mất/);
});

test('saved bundle: with data = "Đã khôi phục"; without data, or the copy failing = "· mất đăng nhập" (reason in the log)', async () => {
  const withData = save('tb4', { withData: true });
  const without = save('tb5');
  const broken = save('tb6', { withData: true, backupOk: false });
  const { actions, t } = setup(['tb4', 'tb5', 'tb6']);
  const job = await actions.restore({ files: [withData, without, broken], verify: false });
  await finished(job);
  assert.deepEqual(t.restored, ['tb4', 'tb5', 'tb6']);
  assert.deepEqual(rows(job), [['done', RESTORED], ['done', RESTORED_LOST], ['done', RESTORED_LOST]]);
  assert.match(logOf(job, withData), /./);
  assert.match(logOf(job, broken), /Chép lỗi: bản sao mất/);
  assert.match(logOf(job, without), /Bản lưu không có dữ liệu/);
  assert.equal(job.title, 'Khôi phục 3 profile');
});

test('saved bundle: the write is announced before it goes out (a dead server leaves "Chưa rõ"), the slots are asked per row, a batch over the cap is refused', async () => {
  const a = save('tb7');
  const b = save('tb8');
  const hang = () => new Promise(() => {});
  const { actions, jobs, t } = setup(['tb7', 'tb8'], { restore: hang });
  const job = await actions.restore({ files: [a, b], verify: false });
  await until(() => t.restored.length === 1);
  const again = new JobManager({ hub: { send() {} }, state: JSON.parse(JSON.stringify(jobs.state)), persist() {} });
  assert.deepEqual(again.get(job.id).items.map((i) => i.status), ['unknown', 'cancelled']);
  assert.equal(again.get(job.id).items[0].detail, 'Chưa rõ');
  await assert.rejects(async () => actions.restore({ files: Array.from({ length: 51 }, (_, i) => `f${i}.json`) }), (e) => e.status === 400);

  const full = setup(['tb7', 'tb8']);
  fs.writeFileSync(limitFile, JSON.stringify({ limit: 1 }));
  try {
    await assert.rejects(async () => full.actions.restore({ files: [a, b], verify: false }), (e) => e.status === 409);
    assert.deepEqual(full.t.restored, []);
  } finally {
    fs.writeFileSync(limitFile, JSON.stringify({ limit: 50 }));
  }
});

test('renew: a data folder that cannot be copied back stops before the profile is retired (nothing saved over the copy)', async () => {
  save('tb9', { withData: true, backupOk: false });
  const { actions, t } = setup(['tb9'], { name: (id) => `TEST-auto-xoa-duoc-${id}` });
  const job = await actions.renew({ profileIds: ['tb9'], deleteAgain: true });
  await finished(job);
  assert.deepEqual(t.restored, ['tb9']);
  assert.equal(job.items[0].status, 'error');
  assert.match(job.items[0].detail, /^Mất đăng nhập: chưa xóa lại$/);
  assert.ok(!t.calls.includes('delete-browser'), 'rule 1: no direct delete');
});

test('saved bundle: the slots are asked again before EACH row: the rows that no longer fit are "skipped" (Hết chỗ), not sent, not errors', async () => {
  const files = ['tc1', 'tc2', 'tc3'].map((id) => save(id));
  fs.writeFileSync(limitFile, JSON.stringify({ limit: 5 }));
  try {
    const ctx = setup(['tc1', 'tc2', 'tc3'], { restore: async (id) => { if (id === 'tc1') ctx.alive.push({ id: 'o1', no: 90, name: 'o1' }, { id: 'o2', no: 91, name: 'o2' }, { id: 'o3', no: 92, name: 'o3' }, { id: 'o4', no: 93, name: 'o4' }); } });
    const job = await ctx.actions.restore({ files, verify: false });
    await finished(job);
    assert.deepEqual(ctx.t.restored, ['tc1'], 'only the first command went out');
    assert.deepEqual(rows(job), [['done', RESTORED_LOST], ['skipped', 'Hết chỗ'], ['skipped', 'Hết chỗ']]);
    assert.ok(!job.items[1].sent && !job.items[2].sent);
    assert.equal(job.status, 'done', 'a row that did not fit is not a failure');
    assert.equal(job.result.summary, 'Đã khôi phục 1 · hết chỗ 2');
  } finally {
    fs.writeFileSync(limitFile, JSON.stringify({ limit: 50 }));
  }
});

test('restoreSummary: only the counts that are not zero, in this order', () => {
  const it = (status) => ({ status });
  assert.equal(restoreSummary([it('done'), it('done')]), 'Đã khôi phục 2');
  assert.equal(restoreSummary([it('done'), it('done'), it('skipped')]), 'Đã khôi phục 2 · hết chỗ 1');
  assert.equal(restoreSummary([it('done'), it('skipped'), it('error'), it('unknown'), it('cancelled')]), 'Đã khôi phục 1 · hết chỗ 1 · lỗi 1 · chưa rõ 1');
  assert.equal(restoreSummary([it('warn'), it('mismatch')]), 'Đã khôi phục 2');
});

test('two saved bundles with data for one profile: the NEWEST one is copied back, one newer without data is passed over', async () => {
  const older = save('td1', { withData: true, at: '2026-01-01T00:00:00.000Z', tag: '-old' });
  fs.rmSync(path.join(tmp, 'backup-td1-old', 'Default', 'Local State'));
  fs.writeFileSync(path.join(tmp, 'backup-td1-old', 'Default', 'Old Marker'), 'old');
  save('td1', { withData: true, at: '2026-03-01T00:00:00.000Z', tag: '-new' });
  fs.writeFileSync(path.join(tmp, 'backup-td1-new', 'Default', 'New Marker'), 'new');
  save('td1', { withData: false, at: '2026-05-01T00:00:00.000Z', tag: '-nodata' }); // newest of all, but nothing to copy
  assert.ok(older);
  const { actions } = setup(['td1']);
  const job = await actions.renew({ profileIds: ['td1'], deleteAgain: false });
  await finished(job);
  assert.deepEqual(rows(job), [['done', RESTORED]]);
  const dir = path.join(process.env.ADS_CACHE_DIR, cacheDirs().find((d) => d.startsWith('td1_')), 'Default');
  assert.ok(fs.existsSync(path.join(dir, 'New Marker')), 'the newest copy with data');
  assert.ok(!fs.existsSync(path.join(dir, 'Old Marker')), 'not the older one');
});

test('the outcome of a profile whose data came from a saved copy tells the date of that copy in the detail only', async () => {
  save('te1', { withData: true, at: '2026-12-02T12:00:00.000Z' });
  const { actions } = setup(['te1']);
  const job = await actions.renew({ profileIds: ['te1'], deleteAgain: false });
  await finished(job);
  assert.equal(job.items[0].detail, RESTORED, 'the row text stays');
  assert.equal(job.items[0].info.saved, savedOn('2026-12-02T12:00:00.000Z'));
  assert.match(job.items[0].info.saved, /^Dữ liệu lưu \d\d\/12$/);
  assert.match(logOf(job, 'te1'), /Dữ liệu lưu 0[23]\/12/);
  assert.equal(savedOn('nonsense'), '');
});
