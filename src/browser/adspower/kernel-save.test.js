// saveKernelSettings answers from the kernel list already read; the CLI is asked only when that fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower } from './index.js';

const row = (kernel, is_downloaded = true) => ({ kernel_type: 'Chrome', kernel, is_downloaded });
const WEIGHTS = [{ version: '157', weight: 0 }, { version: '158', weight: 1 }];

/** An AdsPower whose get-kernel-list is `answers` in turn (the last one repeats) and whose settings file is a temp one. */
function setup(t, ...answers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kernel-save-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'kernel-settings.json');
  const ads = new AdsPower({ kernelSettingsFile: file, cliPath: path.join(dir, 'no-cli.js') });
  const calls = [];
  ads.call = async (command) => {
    calls.push(command);
    return { list: answers[Math.min(calls.length, answers.length) - 1] };
  };
  const saved = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).versions : null);
  return { ads, calls, saved };
}

test('a fresh list: saving asks the CLI nothing', async (t) => {
  const { ads, calls, saved } = setup(t, [row('157'), row('158')]);
  await ads.chromeKernels();
  await ads.saveKernelSettings({ versions: WEIGHTS });
  assert.equal(calls.length, 1); // the read before the save
  assert.deepEqual(saved(), WEIGHTS);
});

test('no list yet: the save reads it once', async (t) => {
  const { ads, calls } = setup(t, [row('157'), row('158')]);
  await ads.saveKernelSettings({ versions: WEIGHTS });
  assert.equal(calls.length, 1);
});

test('an old list: the save does not wait for the new reading', async (t) => {
  const { ads, calls, saved } = setup(t, [row('157'), row('158')]);
  await ads.chromeKernels();
  ads.kernelCache.at -= 11 * 60_000;
  let asked = 0;
  ads.call = () => { asked += 1; return new Promise(() => {}); }; // never answers
  await ads.saveKernelSettings({ versions: WEIGHTS });
  assert.equal(calls.length, 1);
  assert.equal(asked, 1); // read again in the background
  assert.deepEqual(saved(), WEIGHTS);
});

for (const [code, before] of [['NOT_DOWNLOADED', [row('157'), row('158', false)]], ['NOT_LISTED', [row('157')]]]) {
  for (const [age, ms] of [['fresh', 0], ['old', 11 * 60_000]]) {
    test(`${code} on a list that is ${age}: one new reading, then saved`, async (t) => {
      const { ads, calls, saved } = setup(t, before, [row('157'), row('158')]);
      await ads.chromeKernels();
      ads.kernelCache.at -= ms;
      await ads.saveKernelSettings({ versions: WEIGHTS });
      assert.equal(calls.length, 2);
      assert.deepEqual(saved(), WEIGHTS);
    });
  }

  test(`${code} still true after the new reading: throws, nothing written`, async (t) => {
    const { ads, calls, saved } = setup(t, before);
    await ads.chromeKernels();
    await assert.rejects(ads.saveKernelSettings({ versions: WEIGHTS }), { code, version: '158' });
    assert.equal(calls.length, 2);
    assert.equal(saved(), null);
  });
}

test('other refusals do not ask the CLI again', async (t) => {
  const { ads, calls, saved } = setup(t, [row('157'), row('158')]);
  await ads.chromeKernels();
  for (const [code, versions] of [
    ['EMPTY', []],
    ['ZERO_TOTAL', [{ version: '158', weight: 0 }]],
    ['BAD_WEIGHT', [{ version: '158', weight: -1 }]],
    ['DUPLICATE', [{ version: '158', weight: 1 }, { version: '158', weight: 1 }]],
    ['BAD_VERSION', [{ version: 'latest', weight: 1 }]],
  ]) await assert.rejects(ads.saveKernelSettings({ versions }), { code });
  assert.equal(calls.length, 1);
  assert.equal(saved(), null);
});
