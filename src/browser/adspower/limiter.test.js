import test from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter, urgently, unhurried, isUrgent } from './limiter.js';

test('an urgent call runs before background calls that were already waiting', async () => {
  const schedule = createLimiter({ minGapMs: 0, slowGapMs: 0 });
  const order = [];
  let release;
  const first = schedule(false, () => new Promise((r) => { release = r; order.push('bg0'); }));
  const bg = [1, 2, 3].map((i) => schedule(true, async () => { order.push(`bg${i}`); }));
  const hot = urgently(() => schedule(true, async () => { order.push('urgent'); return 'u'; }));
  await new Promise((r) => setImmediate(r));
  release();
  assert.equal(await hot, 'u');
  await Promise.all([first, ...bg]);
  assert.deepEqual(order, ['bg0', 'urgent', 'bg1', 'bg2', 'bg3']);
});

test('the gaps hold across lanes: slow calls stay slowGapMs apart', async () => {
  const schedule = createLimiter({ minGapMs: 0, slowGapMs: 60 });
  const at = [];
  const a = schedule(true, async () => at.push(Date.now()));
  const b = urgently(() => schedule(true, async () => at.push(Date.now())));
  await Promise.all([a, b]);
  assert.ok(at[1] - at[0] >= 55, `gap ${at[1] - at[0]} ms`);
});

test('a failed task rejects its own call only; the queue goes on', async () => {
  const schedule = createLimiter({ minGapMs: 0, slowGapMs: 0 });
  const bad = schedule(false, async () => { throw new Error('x'); });
  const good = schedule(false, async () => 1);
  await assert.rejects(bad, /x/);
  assert.equal(await good, 1);
});

test('urgency follows async work it starts, and ends after its time', async () => {
  let t = 1000;
  const now = () => t;
  await urgently(async () => {
    await new Promise((r) => setTimeout(r, 1));
    assert.equal(isUrgent(now()), true);
    t += 5000;
    assert.equal(isUrgent(now()), false);
  }, { forMs: 1000, now });
  assert.equal(isUrgent(), false);
});

test('a background call is not let in between two urgent calls that follow each other', async () => {
  const schedule = createLimiter({ minGapMs: 0, slowGapMs: 80 });
  const order = [];
  const push = (name) => async () => { order.push(name); };
  let bg;
  await urgently(async () => {
    await schedule(false, push('u1'));
    bg = unhurried(() => schedule(true, push('bg')));
    await new Promise((r) => setTimeout(r, 20));
    await schedule(true, push('u2'));
  });
  await bg;
  assert.deepEqual(order, ['u1', 'u2', 'bg']);
});
