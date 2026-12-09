// Jobs cut off in the middle: a row whose command went out is unknown afterwards, one that never went out is cancelled.
// A job that ends without running drops what its closure holds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JobManager } from './jobs.js';

const manager = (state = { jobs: [] }, persist = () => {}) => new JobManager({ hub: { send() {} }, state, persist });
const tick = () => new Promise((r) => setTimeout(r, 5));
const items = ['a', 'b', 'c'].map((key) => ({ key, label: key }));

test('interrupted: sent rows are unknown, rows not sent are cancelled, finished ones keep their end', async () => {
  const state = { jobs: [] };
  let onDisk = '';
  const jobs = manager(state, () => (onDisk = JSON.stringify(state)));
  const job = jobs.create({ kind: 'k', title: 't', items, run: (ctx) => { ctx.update('a', 'done', 'xong'); ctx.sent(['b']); return new Promise(() => {}); } });
  const back = manager(JSON.parse(onDisk)).get(job.id);
  assert.equal(back.status, 'interrupted');
  assert.deepEqual(back.items.map((i) => i.status), ['done', 'unknown', 'cancelled']);
  assert.equal(back.items[1].detail, 'Chưa rõ');
});

test('a job cancelled after a command went out leaves that row unknown', async () => {
  const jobs = manager();
  let go;
  const job = jobs.create({ kind: 'k', title: 't', items, run: async (ctx) => { ctx.sent(['a']); await new Promise((r) => (go = r)); ctx.checkCancel(); } });
  await tick();
  jobs.cancel(job.id);
  go();
  await tick();
  assert.deepEqual(job.items.map((i) => i.status), ['unknown', 'cancelled', 'cancelled']);
});

test('forget is called once however the job ends, also when cancelled while queued', async () => {
  const jobs = manager();
  const said = [];
  let free;
  jobs.create({ kind: 'k', title: 't', items: [], run: () => new Promise((r) => (free = r)), forget: () => said.push('first') });
  const queued = jobs.create({ kind: 'k', title: 't', items: [], run: () => assert.fail('never runs'), forget: () => said.push('queued') });
  jobs.cancel(queued.id);
  assert.deepEqual(said, ['queued']);
  free();
  await tick();
  assert.deepEqual(said, ['queued', 'first']);
});

test('an adopted job lets go of a profile its run claimed later (owner 2026-12-07: a done create kept it busy)', async () => {
  const jobs = manager();
  const claims = [];
  const job = jobs.create({ kind: 'create', title: 't', items: [{ key: 'p', label: 'p' }], run: async (ctx) => {
    ctx.adopt({ title: 'T', items: [{ key: 'r', label: 'r' }], claims });
    // createOnProxy's claim(): the new profile is added to the adopted list while the job runs
    jobs.claims.set('new-profile', ctx.job?.id ?? job.id);
    claims.push('new-profile');
    ctx.update('r', 'done', 'xong');
  } });
  for (let i = 0; i < 20 && job.status !== 'done'; i++) await tick();
  assert.equal(job.status, 'done');
  assert.deepEqual(jobs.busyMap(), {});
});
