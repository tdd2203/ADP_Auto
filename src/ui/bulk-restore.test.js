// Restore many from the AdsPower bin in ONE job (owner 2026-12-05): one at a time, refused up front when there are fewer
// free slots than rows, a missing row says why, the outcome says "mất đăng nhập" (the data folder went with the delete and
// no copy exists), a dead server leaves "unknown" rows, and a second press does not restore twice. Fake AdsPower only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActions, MAX_RESTORE } from './actions.js';
import { JobManager } from './jobs.js';

const until = async (fn) => { for (let i = 0; i < 300 && !fn(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(fn(), 'timed out'); };
const limitFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bulk-restore-')), 'limit.json');
test.after(() => fs.rmSync(path.dirname(limitFile), { recursive: true, force: true }));

function setup({ bin = ['b1', 'b2', 'b3'], used = 2, limit = 10, restore = null } = {}) {
  const t = { restored: [], ticks: 0 };
  const alive = Array.from({ length: used }, (_, i) => ({ id: `live${i}`, no: i + 1, name: `x${i}@example.com`, isTest: false }));
  const monitor = { profiles: alive, groups: [{ id: '5', name: 'Claude' }], openIds: new Set(), profile: (id) => alive.find((p) => p.id === id) ?? null, forget() {}, tick() { t.ticks++; }, publish() {}, raw: [] };
  const ads = {
    async call(command, args) {
      if (command === 'get-recycle-bin-list') return { list: bin.map((id) => ({ profile_id: id, profile_no: id.slice(1), name: `n-${id}`, group_name: 'Claude', delete_time: String(Math.floor(Date.now() / 1000) - 86400) })) };
      if (command === 'restore-recycle-bin') { t.restored.push(args.profile_id[0]); await restore?.(args.profile_id[0]); return {}; }
      return { list: [] };
    },
    async getProfile(id) { return { profile_id: id, profile_no: id.slice(1), name: `n-${id}` }; },
    async listProfiles() { return alive.map((p) => ({ profile_id: p.id })); },
  };
  const jobs = new JobManager({ hub: { send() {} }, state: { jobs: [] }, persist() {} });
  const state = { gate: {}, scores: [], jobs: [] };
  const actions = createActions({ ads, jobs, monitor, state, persist() {}, store: { byProfile: () => null }, proxyBook: false, limitFile });
  return { t, actions, jobs, monitor };
}
fs.writeFileSync(limitFile, JSON.stringify({ limit: 10 }));

test('three rows, one job, one at a time, each says "Đã khôi phục · mất đăng nhập"', async () => {
  const { t, actions, jobs } = setup();
  const job = await actions.renew({ profileIds: ['b1', 'b2', 'b3'], deleteAgain: false });
  await until(() => job.status === 'done');
  assert.deepEqual(t.restored, ['b1', 'b2', 'b3']);
  assert.deepEqual(job.items.map((i) => [i.status, i.detail]), Array(3).fill(['done', 'Đã khôi phục · mất đăng nhập']));
  assert.equal(job.kind, 'restore');
  assert.equal([...jobs.jobs.values()].length, 1);
  assert.ok(t.ticks > 0, 'the list is read again after');
});

test('fewer free slots than rows: refused before anything starts', async () => {
  const { t, actions, jobs } = setup({ used: 9 });
  await assert.rejects(async () => actions.renew({ profileIds: ['b1', 'b2', 'b3'], deleteAgain: false }), (e) => e.status === 409 && /Không đủ chỗ: còn 1\/10/.test(e.message));
  assert.deepEqual(t.restored, []);
  assert.equal(jobs.jobs.size, 0);
});

test('an id that is not in the bin refuses the whole batch before anything is sent', async () => {
  const { t, actions, jobs } = setup({ bin: ['b1', 'b3'] });
  await assert.rejects(async () => actions.renew({ profileIds: ['b1', 'b2', 'b3'], deleteAgain: false }), (e) => e.status === 404 && /b2 không còn trong thùng rác/.test(e.message));
  assert.deepEqual(t.restored, []);
  assert.equal(jobs.jobs.size, 0);
});

test('a row that leaves the bin after the check says so and does not stop the others', async () => {
  const bin = ['b1', 'b2', 'b3'];
  const { t, actions } = setup({ bin, restore: async (id) => { if (id === 'b1') bin.splice(bin.indexOf('b2'), 1); } });
  const job = await actions.renew({ profileIds: ['b1', 'b2', 'b3'], deleteAgain: false });
  await until(() => job.status !== 'running' && job.status !== 'queued');
  assert.deepEqual(t.restored, ['b1', 'b3']);
  assert.deepEqual(job.items.map((i) => i.status), ['done', 'error', 'done']);
  assert.equal(job.items[1].detail, 'Không còn trong thùng rác');
});

test('a profile that is already here is refused; the same ids twice are one row', async () => {
  const { t, actions } = setup();
  await assert.rejects(async () => actions.renew({ profileIds: ['live0'], deleteAgain: false }), (e) => e.status === 400);
  const job = await actions.renew({ profileIds: ['b1', 'b1'], deleteAgain: false });
  await until(() => job.status === 'done');
  assert.deepEqual(t.restored, ['b1'], 'restored once');
  assert.equal(job.items.length, 1);
});

test('the server dies after the write was sent: the row is unknown ("Chưa rõ") after a restart, and the next row was not sent', async () => {
  const hang = () => new Promise(() => {});
  const { t, actions, jobs } = setup({ restore: hang });
  const job = await actions.renew({ profileIds: ['b1', 'b2'], deleteAgain: false });
  await until(() => t.restored.length === 1);
  assert.deepEqual(t.restored, ['b1'], 'b2 waits behind b1');
  assert.ok(job.status === 'running');
  // The history is written before the command goes out: a new server reading it finds the row unknown, never "cancelled".
  const again = new JobManager({ hub: { send() {} }, state: JSON.parse(JSON.stringify(jobs.state)), persist() {} });
  const seen = again.get(job.id);
  assert.equal(seen.status, 'interrupted');
  assert.deepEqual(seen.items.map((i) => [i.status, i.detail]), [['unknown', 'Chưa rõ'], ['cancelled', '']]);
});

test('an empty list, a list over the cap and an id the page already shows are refused before anything is sent', async () => {
  const { t, actions, jobs } = setup();
  await assert.rejects(async () => actions.renew({ profileIds: [], deleteAgain: false }), (e) => e.status === 400);
  await assert.rejects(async () => actions.renew({ profileIds: ['', null, undefined], deleteAgain: false }), (e) => e.status === 400);
  await assert.rejects(async () => actions.renew({ deleteAgain: false }), (e) => e.status === 400);
  await assert.rejects(async () => actions.renew({ profileIds: Array.from({ length: MAX_RESTORE + 1 }, (_, i) => `x${i}`), deleteAgain: false }), (e) => e.status === 400 && /Tối đa 50/.test(e.message));
  assert.deepEqual(t.restored, []);
  assert.equal(jobs.jobs.size, 0);
});

test('a second request for the same ids while the first runs is refused (the job holds them)', async () => {
  const hang = () => new Promise(() => {});
  const { t, actions } = setup({ restore: hang });
  const job = await actions.renew({ profileIds: ['b1', 'b2'], deleteAgain: false });
  assert.deepEqual([...job._claims].sort(), ['b1', 'b2']);
  await until(() => t.restored.length === 1);
  await assert.rejects(async () => actions.renew({ profileIds: ['b2'], deleteAgain: false }), (e) => e.status === 409);
  assert.deepEqual(t.restored, ['b1'], 'nothing was sent twice');
});

test('slots are asked again before EACH command: when another job takes them the rest end "Hết chỗ" and are not sent', async () => {
  const ctx = setup({
    used: 7, limit: 10,
    restore: async (id) => { if (id === 'b1') ctx.monitor.profiles.push({ id: 'o1', no: 90, name: 'o1' }, { id: 'o2', no: 91, name: 'o2' }); },
  });
  const job = await ctx.actions.renew({ profileIds: ['b1', 'b2', 'b3'], deleteAgain: false });
  await until(() => job.status !== 'running' && job.status !== 'queued');
  assert.deepEqual(ctx.t.restored, ['b1'], 'only the first command was sent');
  assert.deepEqual(job.items.map((i) => [i.status, i.detail]), [['done', 'Đã khôi phục · mất đăng nhập'], ['skipped', 'Hết chỗ'], ['skipped', 'Hết chỗ']]);
  // Rows that were never sent are not errors: the job is "done", and its ONE line says so (the footer and the pills agree).
  assert.equal(job.status, 'done');
  assert.equal(job.result.summary, 'Đã khôi phục 1 · hết chỗ 2');
  assert.ok(!job.items[1].sent && !job.items[2].sent, 'the rows that were not sent are not marked sent');
});

test('a row is named by its number and name, the title says "profile"', async () => {
  const { actions } = setup();
  const job = await actions.renew({ profileIds: ['b1', 'b2'], deleteAgain: false });
  assert.deepEqual(job.items.map((i) => i.label), ['#1 n-b1', '#2 n-b2']);
  assert.equal(job.title, 'Khôi phục từ thùng rác · 2 profile');
});

test('the phrase is one: "mất đăng nhập" (not "mất dữ liệu") in actions and the page', () => {
  const a = fs.readFileSync(new URL('./actions.js', import.meta.url), 'utf8');
  assert.ok(!/mất dữ liệu/.test(a));
  assert.match(a, /Đã khôi phục · mất đăng nhập/);
  const p = fs.readFileSync(new URL('./public/app.js', import.meta.url), 'utf8');
  assert.ok(!/mất dữ liệu/.test(p));
  assert.match(p, /Mất đăng nhập, vẫn khôi phục\?/);
  assert.match(p, /Chỉ còn \$\{Math\.max\(0, free\)\} chỗ trống/);
});
