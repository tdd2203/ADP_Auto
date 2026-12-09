// Every new profile's remark ends with "open only on the computer that made it" (owner 2026-12-08). Fake API.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower, ProxyHolds, hostOnlyLine, withHostOnlyLine } from './index.js';
import { REMARK_UNCHECKED, remarkFailed, markedUnchecked } from './gate-mark.js';

const LINE = 'Chỉ mở máy tạo (Apple M4 Max)';
let ports = 50600;

function setup({ hostChip = 'Apple M4 Max' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-host-only-'));
  const ads = new AdsPower({ apiKey: 'k', testApiKey: 't', cliPath: 'unused', port: String(ports++), minGapMs: 0, slowGapMs: 0, testProxyIds: [], proxyHolds: new ProxyHolds(), hostChip,
    proxyCountryFile: path.join(dir, 'c.json'), proxyMetaFile: path.join(dir, 'm.json'), kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), newProfileSettingsFile: path.join(dir, 'n.json') });
  fs.writeFileSync(ads.cfg.kernelSettingsFile, JSON.stringify({ versions: [{ version: '155', weight: 1 }], updated_at: new Date().toISOString() }));
  const world = { record: null, failUpdate: false };
  const real = ads.call.bind(ads);
  ads.call = (command, params, options) => {
    ads.schedule = async () => {
      if (command === 'get-kernel-list') return { list: [{ kernel_type: 'Chrome', kernel: '155', is_downloaded: true }] };
      if (command === 'create-browser') {
        world.record = { profile_id: 'p1', profile_no: '41', name: params.name, remark: params.remark ?? '', username: '', platform: '', domain_name: '', last_open_time: '0' };
        return { profile_id: 'p1', profile_no: '41' };
      }
      if (command === 'update-browser' && params.remark !== undefined) {
        if (world.failUpdate) throw new Error('no');
        world.record.remark = params.remark;
      }
      if (command === 'get-browser-list') return { list: [{ ...world.record }] };
      if (command === 'get-browser-active') return { status: 'Inactive' };
      return { code: 0 };
    };
    return real(command, params, options);
  };
  ads.assertAccount = async (a) => a;
  const make = (params = {}, options = {}) => ads.createProfile({ name: 'real-a', proxyid: '5', ...params }, { os: 'windows', country: 'VN', ...options });
  return { ads, world, make };
}

test('the line is added last, once, and a chip that is unknown is left out', () => {
  assert.equal(hostOnlyLine('Apple M4 Max'), LINE);
  assert.equal(hostOnlyLine(null), 'Chỉ mở máy tạo');
  assert.equal(withHostOnlyLine('a\nChỉ mở trên máy tạo (Apple M1) — không share', LINE), `a\n${LINE}`); // old long form
  assert.equal(withHostOnlyLine('', LINE), LINE);
  assert.equal(withHostOnlyLine(undefined, LINE), LINE);
  assert.equal(withHostOnlyLine('a\nb\n', LINE), `a\nb\n${LINE}`);
  assert.equal(withHostOnlyLine(`a\r\n${hostOnlyLine('Apple M1')}`, LINE), `a\n${LINE}`); // made again elsewhere
  assert.equal(withHostOnlyLine(withHostOnlyLine('a', LINE).normalize('NFD'), LINE).split('\n').length, 2);
});

test('a new profile is created with the line, under the gate mark', async () => {
  const { world, make } = setup();
  await make({ remark: REMARK_UNCHECKED }, { fresh: true });
  assert.equal(world.record.remark, `${REMARK_UNCHECKED}\n${LINE}`);
  assert.equal(markedUnchecked(world.record), true);
});

test('with no remark, no chip', async () => {
  const { world, make } = setup({ hostChip: null });
  await make();
  assert.equal(world.record.remark, hostOnlyLine(null));
});

test('a recreate with a named Chrome version carries it too (rebuild from a bundle)', async () => {
  const { world, make } = setup();
  await make({ remark: 'Restored from x', fingerprint_config: { browser_kernel_config: { version: '155' } } });
  assert.equal(world.record.remark, `Restored from x\n${LINE}`);
});

test('a proxy probe is created empty: no line', async () => {
  const { ads, world } = setup();
  await ads.createProfile({ name: 'PROBE-1', proxyid: '5', fingerprint_config: { browser_kernel_config: { version: '155' } } });
  assert.equal(world.record.remark, '');
});

for (const [what, next, marked] of [['passed', 'Chưa có email', false], ['failed', remarkFailed(['webgl']), true]]) {
  test(`the gate ${what}: its remark keeps the line; a later edit is left alone`, async () => {
    const { ads, world, make } = setup();
    await make({ remark: REMARK_UNCHECKED }, { fresh: true });
    await ads.updateProfile('p1', { remark: next });
    assert.equal(world.record.remark, `${next}\n${LINE}`);
    assert.equal(markedUnchecked(world.record), marked);
    await ads.updateProfile('p1', { remark: 'của tôi' });
    assert.equal(world.record.remark, 'của tôi');
  });
}

test('a write with no remark, or one that fails, does not use the line up', async () => {
  const { ads, world, make } = setup();
  await make({ remark: REMARK_UNCHECKED });
  await ads.updateProfile('p1', { name: 'b' });
  world.failUpdate = true;
  await assert.rejects(ads.updateProfile('p1', { remark: 'x' }));
  world.failUpdate = false;
  await ads.updateProfile('p1', { remark: 'x' });
  assert.equal(world.record.remark, `x\n${LINE}`);
});

test('an unmarked recreate is not touched by later edits', async () => {
  const { ads, world, make } = setup();
  await make({ remark: 'Restored from x', fingerprint_config: { browser_kernel_config: { version: '155' } } });
  await ads.updateProfile('p1', { remark: 'của tôi' });
  assert.equal(world.record.remark, 'của tôi');
});

test('left alone since the create, a fresh profile may still be deleted', async () => {
  const { ads, make } = setup();
  await make({ remark: REMARK_UNCHECKED }, { fresh: true });
  await ads.deleteFreshProfiles('p1');
});
