// Owner 2026-12-07: «rất khó để lưu hoặc chờ lâu khi đổi tỉ lệ».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const server = fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8');
const views = fs.readFileSync(new URL('./public/views.js', import.meta.url), 'utf8');

test('saving the shares does not wait for the AdsPower overview', () => {
  const from = server.indexOf("method === 'POST' && pathname === '/api/kernels'");
  const route = server.slice(from, server.indexOf("'/api/accounts/add'", from));
  assert.match(route, /await saveKernels\(ads, versions\)/);
  assert.doesNotMatch(route, /kernelOverview\(/);
});

function load(api) {
  const src = views.slice(views.indexOf('async function saveKernels() {'), views.indexOf('// Hệ thống: plan limit'));
  const SET = { kern: [{ version: '155', weight: 3 }, { version: '158', weight: 1 }], kernAt: [{ version: '155', weight: 0 }, { version: '158', weight: 1 }] };
  const kernDirty = () => SET.kern.some((r, i) => String(r.weight) !== String(SET.kernAt[i].weight));
  const save = new Function('SET', 'api', 'toast', 'renderButtons', 'kernDirty', `${src}; return saveKernels;`)(SET, api, () => {}, () => {}, kernDirty);
  return { SET, kernDirty, save };
}
const echo = (calls) => async (path, body) => { calls.push(body.versions.map((v) => v.weight)); await new Promise((r) => setTimeout(r, 10)); return { kernels: { settings: body } }; };

test('a number typed while saving stays, and a second press saves it', async () => {
  const calls = [];
  const { SET, kernDirty, save } = load(echo(calls));
  const first = save();
  SET.kern[1].weight = 7;
  assert.equal(await first, true);
  assert.deepEqual(SET.kern.map((r) => r.weight), [3, 7]);
  assert.equal(kernDirty(), true);
  await save();
  assert.deepEqual(calls, [[3, 1], [3, 7]]);
  assert.equal(kernDirty(), false);
});

test('two presses send one request', async () => {
  const calls = [];
  const { save } = load(echo(calls));
  assert.deepEqual(await Promise.all([save(), save()]), [true, true]);
  assert.equal(calls.length, 1);
});

test('several waiting saves send one more request, not one each', async () => {
  const calls = [];
  const { SET, save } = load(echo(calls));
  const first = save();
  SET.kern[1].weight = 7;
  assert.deepEqual(await Promise.all([first, save(), save(), save()]), [true, true, true, true]);
  assert.deepEqual(calls, [[3, 1], [3, 7]]);
});

test('a new answer updates the card; only changed numbers stay, also when the list changes', () => {
  const src = views.slice(views.indexOf('function applyKernels('), views.indexOf('let kernLoading'));
  const row = (version, weight) => ({ version, weight });
  const SET = { kernAt: [row('155', 0), row('156', 0), row('158', 1)], kern: [row('155', 0), row('156', 0), row('158', 1)], section: 'proxy' };
  const apply = new Function('SET', 'isScreen', 'renderConfig', `${src}; return applyKernels;`)(SET, () => false, () => {});
  const answer = (...versions) => ({ settings: { versions } });
  apply(answer(row('155', 5), row('156', 0), row('158', 1)));
  assert.deepEqual(SET.kern, SET.kernAt);
  SET.kern[2].weight = 9;
  apply(answer(row('155', 5), row('158', 1)));
  assert.deepEqual(SET.kern, [row('155', 5), row('158', 9)]);
  assert.equal(SET.kern.length, SET.kernAt.length);
});
