// "Mở lần cuối" is about the person (owner 2026-12-03, «mới tạo thì chưa có lần nào ấn vào cả»): the tool's own opens
// of a profile it made read "Chưa mở"; anything the person opens shows its real time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { notOpenedYet, asToolOpen, CLOCK_SLACK_MS } from './tool-opens.js';
import { Monitor } from './monitor.js';

const AT = 1_800_000_000_000;
const sec = (ms) => Math.floor(ms / 1000);
const gate = (status = 'pass') => ({ gate: { p1: { status, at: AT } }, opens: {} });

test('made here, opened only by the check: not opened yet, also when the check failed', () => {
  assert.equal(notOpenedYet(gate(), 'p1', sec(AT - 20_000)), true);
  assert.equal(notOpenedYet(gate('fail'), 'p1', sec(AT - 20_000)), true);
  assert.equal(notOpenedYet(gate(), 'p1', null), true);
});

test('opened later by the person: the real time', () => {
  assert.equal(notOpenedYet(gate(), 'p1', sec(AT + CLOCK_SLACK_MS + 2000)), false);
});

test('a profile not made here is never changed', () => {
  assert.equal(notOpenedYet({ gate: {}, opens: {} }, 'p1', null), false);
  assert.equal(notOpenedYet({}, 'p1', sec(AT)), false);
});

test('a later open by the tool stays the tool\'s; the person\'s own time is never hidden', async () => {
  const state = gate();
  let last = sec(AT - 20_000);
  const ads = { async getProfile() { return { last_open_time: last }; } };
  const deps = { ads, state, persist() {} };
  await asToolOpen(deps, 'p1', async () => { last = sec(AT + 3_600_000); });
  assert.equal(notOpenedYet(state, 'p1', last), true);
  last = sec(AT + 7_200_000); // the person
  assert.equal(notOpenedYet(state, 'p1', last), false);
  await asToolOpen(deps, 'p1', async () => { last = sec(AT + 9_000_000); });
  assert.equal(notOpenedYet(state, 'p1', last), false);
});

test('the page gets no time and a flag, only for the untouched one', () => {
  const monitor = new Monitor({ ads: { cfg: { port: 1 } }, hub: { size: 0, send() {} }, state: { ...gate(), login: {}, emails: {}, scores: [] } });
  monitor.profiles = [{ id: 'p1', lastOpen: sec(AT - 20_000), name: 'a', proxy: {} }, { id: 'p2', lastOpen: sec(AT), name: 'b', proxy: {} }];
  const [a, b] = monitor.snapshot().profiles;
  assert.deepEqual([a.lastOpen, a.unopened], [null, true]);
  assert.deepEqual([b.lastOpen, b.unopened], [sec(AT), undefined]);
});
