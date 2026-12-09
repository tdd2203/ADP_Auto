import test from 'node:test';
import assert from 'node:assert/strict';
import { createShowWindow } from './show-window.js';

const mk = (show, open = ['p1']) => createShowWindow({ ads: {}, monitor: { openIds: new Set(open) }, show });
const fails = (p, status, text) => assert.rejects(p, (e) => e.status === status && e.message === text);

test('an open profile is shown; the id is checked first, and a profile that is not open never reaches the browser', async () => {
  const seen = [];
  const run = mk(async (_ads, id) => { seen.push(id); return { shown: true }; });
  assert.deepEqual(await run({ profileId: 'p1' }), { shown: true });
  for (const bad of [undefined, {}, { profileId: 7 }, { profileId: '' }, { profileId: '../x' }, { profileId: 'a'.repeat(65) }]) await fails(run(bad), 400, 'Mã không hợp lệ');
  await fails(run({ profileId: 'p2' }), 409, 'Profile chưa mở');
  assert.deepEqual(seen, ['p1']);
});

test('the three outcomes of the browser side are said in short words; a stranger error is only logged', async () => {
  const err = (code) => Object.assign(new Error('secret ws://127.0.0.1:1/x'), { code });
  await fails(mk(async () => { throw err('WINDOW_NOT_OPEN'); })({ profileId: 'p1' }), 409, 'Profile chưa mở');
  await fails(mk(async () => { throw err('WINDOW_HIDDEN_MODE'); })({ profileId: 'p1' }), 409, 'Đang mở ẩn');
  await fails(mk(async () => { throw err('WINDOW_SHOW_FAILED'); })({ profileId: 'p1' }), 500, 'Chưa hiện được');
  await fails(mk(async () => { throw new Error('boom'); })({ profileId: 'p1' }), 500, 'Chưa hiện được');
});
