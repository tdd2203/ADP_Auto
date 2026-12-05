// Error messages name data files as "data/…", never by a full path. Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower, PROJECT_ROOT } from './index.js';
import { appendLedger, readKernelSettings, readLedgerVersions, withFileLock, writeKernelSettings } from './kernel-settings.js';
import { appendMachineLedger, readMachineLedger } from './machine-draw.js';
import { readNewProfileSettings, resetNewProfileSettings, writeNewProfileSettings } from './new-profile-settings.js';
import { connectCdp } from './cdp.js';
import { runCli } from './runner.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ads-paths-'));

test('a busy lock', async () => {
  const dir = temp();
  const lock = path.join(dir, 'x.lock');
  fs.writeFileSync(lock, 'someone');
  const err = await withFileLock(lock, async () => {}, { waitMs: 1 }).then(() => assert.fail('busy'), (e) => e);
  assert.match(err.message, /\(data\/x\.lock\)/);
  assert.ok(!err.message.includes(dir));
});

test('settings that cannot be read', () => {
  const dir = temp();
  const file = path.join(dir, 'new-profile-settings.json');
  fs.mkdirSync(file);
  assert.throws(() => readNewProfileSettings(file), (e) => /data\/new-profile-settings\.json/.test(e.message) && !e.message.includes(dir));
});

const clean = (dir, name) => (e) => e.message.includes(`data/${name}`) && !e.message.includes(dir) && typeof e.code === 'string';

test('writing where it is not allowed: a read-only folder', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
  const dir = temp();
  fs.chmodSync(dir, 0o500);
  t.after(() => fs.chmodSync(dir, 0o700));
  const at = (name) => path.join(dir, name);
  await assert.rejects(withFileLock(at('k.lock'), async () => {}), clean(dir, 'k.lock'));
  await assert.rejects(withFileLock(path.join(dir, 'sub', 'k.lock'), async () => {}), clean(dir, 'k.lock'));
  assert.throws(() => writeKernelSettings(at('s.json'), [{ version: '155', weight: 1 }]), clean(dir, 's.json'));
  assert.throws(() => appendLedger(at('l.jsonl'), {}), clean(dir, 'l.jsonl'));
  assert.throws(() => appendMachineLedger(at('m.jsonl'), {}), clean(dir, 'm.jsonl'));
  await assert.rejects(writeNewProfileSettings(at('n.json'), { webrtc: 'proxy' }, { os: 'mac', hostChip: null }), (e) => e.message.includes('data/n.json') && !e.message.includes(dir));
});

test('writing where it is not allowed: the settings file itself, and a reset', async () => {
  const dir = temp();
  const file = path.join(dir, 'n.json');
  fs.mkdirSync(`${file}.${process.pid}.tmp`); // the write has nowhere to go
  await assert.rejects(writeNewProfileSettings(file, { webrtc: 'proxy' }, { os: 'mac', hostChip: null }), clean(dir, 'n.json'));
  const folder = path.join(dir, 'r.json');
  fs.mkdirSync(path.join(folder, 'inside'), { recursive: true });
  await assert.rejects(resetNewProfileSettings(folder), (e) => !e.message.includes(dir));
});

test('data files that cannot be read', () => {
  const dir = temp();
  const at = (name) => { const p = path.join(dir, name); fs.mkdirSync(p); return p; };
  assert.throws(() => readKernelSettings(at('s.json')), clean(dir, 's.json'));
  assert.throws(() => readLedgerVersions(at('l.jsonl')), clean(dir, 'l.jsonl'));
  assert.throws(() => readMachineLedger(at('m.jsonl')), clean(dir, 'm.jsonl'));
});

test('the browser socket address and the path of node are in no message', async (t) => {
  const err = await connectCdp('ws://127.0.0.1:1/devtools/browser/secret-token', { timeoutMs: 2000 }).then(() => assert.fail('no browser'), (e) => e);
  assert.doesNotMatch(err.message, /secret-token|127\.0\.0\.1/);
  const real = process.execPath;
  t.after(() => { process.execPath = real; });
  process.execPath = path.join(temp(), 'no-node-here');
  const failed = await runCli({ cliPath: 'x', port: 1, apiKey: 'k', timeoutMs: 5000 }, 'check-status').then(() => assert.fail('no node'), (e) => e);
  assert.match(failed.apiMessage, /could not start the CLI \(ENOENT\)/);
  assert.doesNotMatch(failed.message, /no-node-here/);
});

test('every refusal about a retire bundle', async (t) => {
  const ads = new AdsPower({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', minGapMs: 0, slowGapMs: 0 });
  ads.assertAccount = async () => 'real';
  ads.call = async () => assert.fail('nothing is sent');
  const bundles = path.join(PROJECT_ROOT, 'data', 'bundles');
  const outside = path.join(temp(), 'b.json');
  const cases = [outside, path.join(bundles, 'TEST-no-such-bundle.json')];
  const read = fs.readFileSync.bind(fs);
  // the bundle's content is faked: nothing is written under the project's data/
  const there = path.join(bundles, 'TEST-faked.json');
  const exists = fs.existsSync.bind(fs);
  let content = '';
  t.mock.method(fs, 'existsSync', (p) => (p === there ? true : exists(p)));
  t.mock.method(fs, 'readFileSync', (p, ...rest) => (p === there ? content : read(p, ...rest)));
  const refusal = async (bundleFile) => {
    const err = await ads.deleteProfiles('abc', { retire: { bundleFile } }).then(() => assert.fail('refused'), (e) => e);
    assert.equal(err.code, 'DELETE_REFUSED');
    assert.ok(!err.message.includes(PROJECT_ROOT) && !err.message.includes(path.dirname(outside)), err.message);
    assert.match(err.message, /\.json/);
    return err.message;
  };
  for (const file of cases) await refusal(file);
  for (content of ['{', '{"source":{"profile_id":"zzz"}}', '{"source":{"profile_id":"abc"},"deleted_at":"x"}']) await refusal(there);
  // the copy of the browser data: none named, and one named that is not on disk
  for (content of ['{"source":{"profile_id":"abc"}}', '{"source":{"profile_id":"abc"},"cache":{"backup_dir":"data/cache-backups/TEST-none"}}']) {
    assert.match(await refusal(there), /has no browser-data backup on disk/);
  }
});
