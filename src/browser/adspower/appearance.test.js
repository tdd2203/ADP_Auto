// A new profile is made light (appearance.js, AdsPower.setNewProfileAppearance). Fake API, temporary data folders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower, ProxyHolds, AppearanceError } from './index.js';
import { writeLightAppearance } from './appearance.js';
import { GATE_OPEN } from './batch-create.js';

const dirs = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const temp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-look-')); dirs.push(d); return d; };

/** A data folder as AdsPower names it, with a Preferences file holding `text` (null: none). */
function dataFolder(root, text = JSON.stringify({ browser: { theme: { user_color2: -1 }, window_placement: { left: 3 } }, profile: { name: 'x' } })) {
  const dir = path.join(root, 'fresh1_abc123');
  fs.mkdirSync(path.join(dir, 'Default'), { recursive: true });
  if (text !== null) fs.writeFileSync(path.join(dir, 'Default', 'Preferences'), text);
  return dir;
}
const prefsOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'Default', 'Preferences'), 'utf8'));
const code = (c) => (e) => e instanceof AppearanceError && e.code === c;

test('light is written and read back; every other preference is kept; nothing is left beside the file', () => {
  const dir = dataFolder(temp());
  const out = writeLightAppearance(dir);
  assert.deepEqual([out.color_scheme, out.color_scheme2], [1, 1]);
  assert.deepEqual(prefsOf(dir), { browser: { theme: { user_color2: -1, color_scheme: 1, color_scheme2: 1 }, window_placement: { left: 3 } }, profile: { name: 'x' } });
  assert.deepEqual(fs.readdirSync(path.join(dir, 'Default')), ['Preferences']);
});

test('a missing, damaged or unwritable Preferences is reported and left as it was', () => {
  assert.throws(() => writeLightAppearance(dataFolder(temp(), null)), code('PREFERENCES_MISSING'));
  for (const text of ['{"browser":', '[1]', '']) {
    const dir = dataFolder(temp(), text);
    assert.throws(() => writeLightAppearance(dir), code('PREFERENCES_BROKEN'));
    assert.equal(fs.readFileSync(path.join(dir, 'Default', 'Preferences'), 'utf8'), text);
  }
  const dir = dataFolder(temp(), '{"a":1}');
  fs.mkdirSync(path.join(dir, 'Default', `Preferences.appearance-${process.pid}`)); // the file beside it cannot be written
  assert.throws(() => writeLightAppearance(dir), code('PREFERENCES_UNWRITTEN'));
  assert.deepEqual(prefsOf(dir), { a: 1 });
});

let ports = 50300;
/** The real class over a fake API, with one profile created empty by this process ("fresh1"). */
async function setup() {
  const dir = temp();
  const ads = new AdsPower({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', port: String(ports++), minGapMs: 0, slowGapMs: 0, testProxyIds: [], proxyHolds: new ProxyHolds(),
    proxyCountryFile: path.join(dir, 'c.json'), proxyMetaFile: path.join(dir, 'm.json'), kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), newProfileSettingsFile: path.join(dir, 'n.json') });
  fs.writeFileSync(ads.cfg.kernelSettingsFile, JSON.stringify({ versions: [{ version: '155', weight: 1 }], updated_at: new Date().toISOString() }));
  const world = { sent: [], record: null, state: 'Inactive' };
  const real = ads.call.bind(ads);
  ads.call = (command, params, options) => {
    ads.schedule = async () => {
      world.sent.push(command);
      if (command === 'get-kernel-list') return { list: [{ kernel_type: 'Chrome', kernel: '155', is_downloaded: true }] };
      if (command === 'create-browser') {
        world.record = { profile_id: 'fresh1', profile_no: '41', name: params.name, remark: params.remark ?? '', username: '', platform: '', domain_name: '', last_open_time: '0' };
        return { profile_id: 'fresh1', profile_no: '41' };
      }
      if (command === 'get-browser-list') return { list: world.record ? [{ ...world.record }] : [] };
      if (command === 'get-browser-active') return { status: world.state };
      if (command === 'open-browser') return { ws: { puppeteer: 'ws://x' } };
      return { code: 0 };
    };
    return real(command, params, options);
  };
  ads.assertAccount = async (a) => a;
  await ads.createProfile({ name: 'new-a', proxyid: '5' }, { fresh: true, os: 'windows', country: 'VN' });
  await ads.openProfile('fresh1', { ...GATE_OPEN, headless: '1' }); // the gate's one open
  const root = temp();
  const quiet = { root, waitMs: 0, processLine: async () => null };
  return { ads, world, root, quiet };
}

test('a new profile: written once after the gate; from then on it is no longer "empty" (rule 1)', async () => {
  const { ads, world, root, quiet } = await setup();
  const dir = dataFolder(root);
  await ads.setNewProfileAppearance('fresh1', quiet);
  assert.equal(prefsOf(dir).browser.theme.color_scheme2, 1);
  assert.equal(ads.isFresh('fresh1'), false);
  await assert.rejects(ads.deleteFreshProfiles('fresh1'), (e) => e.code === 'DELETE_REFUSED');
  assert.ok(!world.sent.includes('delete-browser'));
});

test('a profile this run did not create empty (rebuilt, restored, already used) is never touched', async () => {
  const { ads, root, quiet } = await setup();
  const dir = dataFolder(root, JSON.stringify({ browser: { theme: { color_scheme: 2, color_scheme2: 2 } } }));
  await ads.updateProfile('fresh1', { remark: 'x' }); // any write: no longer new
  await assert.rejects(ads.setNewProfileAppearance('fresh1', quiet), code('PROFILE_NOT_NEW'));
  await assert.rejects(ads.setNewProfileAppearance('other9', quiet), code('PROFILE_NOT_NEW'));
  assert.equal(prefsOf(dir).browser.theme.color_scheme, 2);
});

test('open, or its browser still running: nothing written, the profile stays new', async () => {
  const { ads, world, root, quiet } = await setup();
  const dir = dataFolder(root, '{}');
  world.state = 'Active';
  await assert.rejects(ads.setNewProfileAppearance('fresh1', quiet), code('PROFILE_OPEN'));
  world.state = 'Inactive';
  await assert.rejects(ads.setNewProfileAppearance('fresh1', { ...quiet, processLine: async () => 'SunBrowser ...' }), code('PROFILE_OPEN'));
  assert.deepEqual(prefsOf(dir), {});
  assert.equal(ads.isFresh('fresh1'), true);
});

test('it waits for the browser process to be gone', async () => {
  const { ads, root, quiet } = await setup();
  dataFolder(root, '{}');
  let looks = 0;
  await ads.setNewProfileAppearance('fresh1', { ...quiet, waitMs: 5000, processLine: async () => (++looks < 3 ? 'running' : null) });
  assert.equal(looks, 3);
});

test('no data folder: reported with the place looked in', async () => {
  const { ads, quiet } = await setup();
  await assert.rejects(ads.setNewProfileAppearance('fresh1', quiet), (e) => code('DATA_DIR_MISSING')(e) && e.message.includes(quiet.root));
});
