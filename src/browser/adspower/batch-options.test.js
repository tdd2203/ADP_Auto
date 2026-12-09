import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBatchArgs, configOptions, kernelOption, BATCH_HELP, MIN_WRITE_INTERVAL_MS } from './batch-options.js';

const parse = (...argv) => parseBatchArgs(['t.csv', 'grp', ...argv]);
const code = (c) => (e) => e.code === c || assert.fail(`${e.code}: ${e.message}`);
const config = (data) => configOptions('c.json', () => (typeof data === 'string' ? data : JSON.stringify(data)));
const KERNELS = { versions: [{ version: '155', weight: 1 }, { version: '156', weight: 0 }, { version: '158', weight: 2 }] };

test('defaults and the options that existed before', () => {
  assert.deepEqual(parse(), {
    concurrency: 8, maxRetries: 10, noiseMode: 'clean', noiseModeDefaulted: true, offset: 0, limit: 0, verify: true, headless: true, langMode: 'country',
    file: 't.csv', group: 'grp', groupRemark: '',
  });
  const a = parse('note', '--dry-run', '--no-verify', '--headed', '--allow-duplicate-names', '--limit', '3', '--offset', '2', '--concurrency', '0',
    '--max-retries', '0', '--noise-mode', 'clean', '--country', 'VN', '--languages', 'vi-VN, vi', '--report', 'r.json', '--inject-fail', '1', '--os', 'mac');
  assert.deepEqual([a.groupRemark, a.dryRun, a.verify, a.headless, a.allowDuplicateNames, a.limit, a.offset, a.concurrency, a.maxRetries],
    ['note', true, false, false, true, 3, 2, 1, 0]);
  assert.equal(a.noiseModeDefaulted, false);
  assert.deepEqual([a.noiseMode, a.country, a.languages, a.report, a.injectFail, a.os], ['clean', 'vn', ['vi-VN', 'vi'], 'r.json', 1, 'mac']);
  assert.throws(() => parse('--nope'), code('UNKNOWN_OPTION'));
  assert.throws(() => parse('--limit'), code('BAD_VALUE'));
  for (const v of ['x', '-1', '1.5', '']) assert.throws(() => parse('--limit', v), code('BAD_VALUE'));
});

test('--write-interval-ms: rule 3 is the floor', () => {
  assert.equal(MIN_WRITE_INTERVAL_MS, 200);
  for (const v of [200, 250, 5000]) assert.equal(parse('--write-interval-ms', String(v)).writeIntervalMs, v);
  for (const v of ['0', '1', '199']) assert.throws(() => parse('--write-interval-ms', v), (e) => code('TOO_FAST')(e) && /5 requests per second.*200 ms/.test(e.message));
  for (const v of ['abc', '', '-200', '250.5', '1e3', '999999999999999999999', '600001']) assert.throws(() => parse('--write-interval-ms', v), code('BAD_VALUE'), v);
  assert.equal(parse().writeIntervalMs, undefined);
});

test('--kernel: only a version with a weight above 0', () => {
  assert.equal(kernelOption(undefined, KERNELS), null);
  for (const v of ['155', '158']) assert.equal(kernelOption(parse('--kernel', v).kernel, KERNELS), v);
  for (const v of ['156', '157', '149']) assert.throws(() => kernelOption(v, KERNELS), (e) => code('KERNEL_REFUSED')(e) && /rule 7.*155, 158/.test(e.message));
  for (const v of ['latest', 'ua_auto', '155.0', '']) assert.throws(() => parse('--kernel', v), code('BAD_VALUE'));
  assert.throws(() => kernelOption('155', { versions: [{ version: '155', weight: 0 }] }), /now none/);
});

test('--lang-mode: country is the only working mode, ip is refused and says why', () => {
  assert.equal(parse('--lang-mode', 'country').langMode, 'country');
  assert.equal(parse('--lang-mode', 'clean').langMode, 'country');
  assert.throws(() => parse('--lang-mode', 'ip'), (e) => code('LANG_MODE_IP')(e) && /fr-FR/.test(e.message));
  for (const v of ['auto', 'IP', '']) assert.throws(() => parse('--lang-mode', v), code('BAD_VALUE'));
});

test('--config: every option, the command line wins', () => {
  const all = {
    dryRun: true, headless: false, allowDuplicateNames: true, limit: 4, offset: 1, concurrency: 2, maxRetries: 3, writeIntervalMs: 300,
    kernel: '155', noiseMode: 'batch', langMode: 'clean', country: 'VN', languages: ['vi-VN', 'vi'], report: 'x.json',
  };
  assert.deepEqual(config(all), { ...all, langMode: 'country', country: 'vn' });
  assert.deepEqual(config({ kernel: 155, languages: 'vi-VN,vi' }), { kernel: '155', languages: ['vi-VN', 'vi'] });
  assert.deepEqual(config('﻿{"limit":1}'), { limit: 1 });
  const read = () => JSON.stringify({ limit: 4, country: 'us', headless: false });
  for (const name of ['-c', '--config']) {
    const a = parseBatchArgs(['t.csv', 'grp', '--limit', '9', name, 'c.json'], read);
    assert.deepEqual([a.limit, a.country, a.headless, a.concurrency], [9, 'us', false, 8]);
  }
  assert.throws(() => parse('-c'), code('BAD_VALUE'));
  assert.throws(() => parse('-c', path.join(os.tmpdir(), 'no-such-config.json')), code('CONFIG_UNREADABLE'));
});

test('--config: the same refusals as the command line', () => {
  assert.throws(() => config({ writeIntervalMs: 100 }), code('TOO_FAST'));
  assert.throws(() => config({ langMode: 'ip' }), (e) => code('LANG_MODE_IP')(e) && /fr-FR/.test(e.message));
  assert.throws(() => kernelOption(config({ kernel: '156' }).kernel, KERNELS), code('KERNEL_REFUSED'));
  for (const bad of [{ verify: false }, { verify: true }, { injectFail: 1 }, { os: 'mac' }, { file: 'x' }, { apiUrl: 'x' }, { toString: 1 }]) assert.throws(() => config(bad), code('CONFIG_UNKNOWN'));
  for (const bad of [{ headless: 'false' }, { limit: -1 }, { limit: null }, { country: 5 }, { report: { a: 1 } }, { languages: [] }]) assert.throws(() => config(bad), code('BAD_VALUE'));
  for (const bad of ['[]', 'null', '1', '{', '']) assert.throws(() => config(bad), code('CONFIG_UNREADABLE'));
});

test('--config: a secret is refused by name, and no value or file text is ever echoed', () => {
  for (const key of ['apiKey', 'api_key', 'ADS_API_KEY', 'ADS_TEST_API_KEY', 'proxy', 'proxyid', 'proxyUser', 'proxy_password', 'user_proxy_config',
    'token', 'cookie', 'password', 'username', 'secret', 'fakey']) {
    assert.throws(() => config({ limit: 1, [key]: 'S3CRET' }), (e) => code('CONFIG_SECRET')(e) && e.message.includes(key) && /\.env/.test(e.message) && !e.message.includes('S3CRET'), key);
  }
  for (const text of ['{"apiKey": S3CRET', 'S3CRET', '{"country": 1, "kernel": "S3CRET"}', '{"limit": "S3CRET"}', '{"langMode": "S3CRET"}',
    '{"report": {"x": "S3CRET"}}', '{"x": "S3CRET"}', '{"writeIntervalMs": "S3CRET"}']) {
    assert.throws(() => config(text), (e) => !e.message.includes('S3CRET') && !e.cause, text);
  }
});

test('--help names every option and limit; the driver refuses before it plans or sends anything', () => {
  for (const o of ['--write-interval-ms', '--kernel', '--lang-mode', '-c, --config', '-h, --help', '--dry-run', '--limit', '--offset', '--concurrency',
    '--max-retries', '--noise-mode', '--country', '--languages', '--no-verify', '--headed', '--allow-duplicate-names', '--report', '--inject-fail',
    '--os', 'fr-FR', 'rule 7', 'rule 3', '.env']) assert.ok(BATCH_HELP.includes(o), o);
  const driver = fileURLToPath(new URL('../../../scripts/browser/adspower-batch-create.mjs', import.meta.url));
  // A CLI path that does not exist: reaching AdsPower would fail loudly.
  const run = (...a) => spawnSync(process.execPath, [driver, ...a], { encoding: 'utf8', env: { ...process.env, ADS_CLI_PATH: 'no-such-cli' } });
  const help = run('-h');
  assert.deepEqual([help.status, help.stdout.trim()], [0, BATCH_HELP]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bo-'));
  try {
    const t = path.join(dir, 't.csv');
    fs.writeFileSync(t, 'name,proxyid,countrycode\nTEST-x,5,vn\n');
    for (const [args, re] of [[['--write-interval-ms', '50'], /rule 3/], [['--lang-mode', 'ip'], /fr-FR/], [['--kernel', '149'], /rule 7/]]) {
      const r = run(t, 'g', '--dry-run', ...args);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stdout, re);
      assert.ok(!/machine plan/.test(r.stdout));
    }
    const ok = run(t, 'g', '--dry-run', '--write-interval-ms', '250', '--lang-mode', 'country');
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /dry run: nothing was sent/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--noise-mode: middle, batch and clean; nothing else; a default is told apart from a choice', () => {
  for (const mode of ['middle', 'batch', 'clean']) {
    const a = parse('--noise-mode', mode);
    assert.deepEqual([a.noiseMode, a.noiseModeDefaulted], [mode, false]);
  }
  for (const v of ['mid', 'MIDDLE', '', 'off']) assert.throws(() => parse('--noise-mode', v), code('BAD_VALUE'));
  assert.deepEqual([parse().noiseMode, parse().noiseModeDefaulted], ['clean', true]);
  const fromFile = parseBatchArgs(['t.csv', 'grp', '-c', 'c.json'], () => JSON.stringify({ noiseMode: 'batch' }));
  assert.deepEqual([fromFile.noiseMode, fromFile.noiseModeDefaulted], ['batch', false]);
  assert.match(BATCH_HELP, /--noise-mode middle\|batch\|clean/);
});
