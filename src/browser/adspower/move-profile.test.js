// moveProfile: the command it sends, the read-back that decides success, and what a refusal leaks. Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower, AdsCliError, ProfileMoveError } from './index.js';

const ID = 'abc123';
const SECRET = 'zzSTDOUT-proxy-password';

// A fake `ads` CLI: the real runner, launcher, queue and error path run; only AdsPower is replaced.
// cli-launcher.cjs reads stdin itself and puts the params into process.argv before requiring this file.
function fakeCli(dir) {
  const file = path.join(dir, 'cli.cjs');
  fs.writeFileSync(file, `
const fs = require('node:fs'); const path = require('node:path');
const command = process.argv[2];
const input = process.argv[3].startsWith('--') ? '' : process.argv[3];
fs.appendFileSync(path.join(__dirname, 'log.jsonl'), JSON.stringify({ command, input, key: process.env.API_KEY }) + '\\n');
const step = JSON.parse(fs.readFileSync(path.join(__dirname, 'plan.json'), 'utf8'))[command] ?? {};
if (step.hang) setTimeout(() => {}, 60000);
if (step.stdout) process.stdout.write(step.stdout);
if (step.stderr) process.stderr.write(step.stderr);
if (step.json !== undefined) process.stdout.write(JSON.stringify(step.json));
`);
  return file;
}

const listing = (...profiles) => ({ json: { list: profiles } });
const OTHER = { profile_id: 'other9', group_id: '7', group_name: 'Bay' };
const MOVED = { profile_id: ID, group_id: '7', group_name: 'Bay' };

function setup(plan, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-move-'));
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ 'move-browser': { stdout: 'success' }, ...plan }));
  const ads = new AdsPower({ apiKey: 'zzAPIKEY', testApiKey: 'zzTESTKEY', account: 'real', port: '1', cliPath: fakeCli(dir), minGapMs: 0, slowGapMs: 0,
    kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), newProfileSettingsFile: path.join(dir, 'p.json'), ...options });
  const sent = () => {
    const log = path.join(dir, 'log.jsonl');
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  };
  return { ads, sent };
}

const rejectsWith = async (promise, code) => {
  const err = await promise.then(() => assert.fail(`expected ${code}`), (e) => e);
  assert.ok(err instanceof ProfileMoveError, String(err));
  assert.equal(err.code, code);
  return err;
};

test('sends move-browser with user_ids and group_id, then answers what AdsPower lists for that id', async () => {
  const { ads, sent } = setup({ 'get-browser-list': listing(OTHER, MOVED) });
  assert.deepEqual(await ads.moveProfile(ID, '7'), { profileId: ID, groupId: '7', groupName: 'Bay' });
  const calls = sent();
  assert.deepEqual(calls.map((c) => c.command), ['move-browser', 'get-browser-list']);
  assert.deepEqual(JSON.parse(calls[0].input), { user_ids: [ID], group_id: '7' });
  assert.deepEqual(JSON.parse(calls[1].input).profile_id, [ID]);
  assert.ok(!calls[0].input.includes('zzAPIKEY'));
});

test('group "0" moves to Ungrouped', async () => {
  const { ads, sent } = setup({ 'get-browser-list': listing({ profile_id: ID, group_id: '0', group_name: '' }) });
  assert.deepEqual(await ads.moveProfile(ID, '0'), { profileId: ID, groupId: '0', groupName: '' });
  assert.equal(JSON.parse(sent()[0].input).group_id, '0');
});

test('the account option keys both the move and the read-back', async () => {
  const { ads, sent } = setup({ 'get-browser-list': listing(MOVED) });
  await ads.moveProfile(ID, '7', { account: 'test' });
  assert.deepEqual(sent().map((c) => c.key), ['zzTESTKEY', 'zzTESTKEY']);
});

test('both commands go through the rate-limited queue: the move as a normal write, the read as a slow list', async () => {
  const { ads } = setup({ 'get-browser-list': listing(MOVED) });
  const real = ads.schedule;
  const queued = [];
  ads.schedule = (slow, task) => { queued.push(slow); return real(slow, task); };
  await ads.moveProfile(ID, '7');
  assert.deepEqual(queued, [false, true]);
});

test('a bad profile id calls nothing', async () => {
  const { ads, sent } = setup({});
  for (const id of ['', 'a b', 'a,b', 'a/b', undefined, 123, ['abc123'], 'a'.repeat(65)]) await rejectsWith(ads.moveProfile(id, '7'), 'INVALID_PROFILE_ID');
  assert.equal(sent().length, 0);
});

test('a bad group id calls nothing', async () => {
  const { ads, sent } = setup({});
  for (const group of ['', ' 7', '7a', '-1', '1.5', '007', 7, 0, undefined, null, ['7']]) await rejectsWith(ads.moveProfile(ID, group), 'INVALID_GROUP_ID');
  assert.equal(sent().length, 0);
});

test('a profile id of 64 characters is still sent', async () => {
  const long = 'a'.repeat(64);
  const { ads } = setup({ 'get-browser-list': listing({ profile_id: long, group_id: '7', group_name: 'Bay' }) });
  assert.equal((await ads.moveProfile(long, '7')).profileId, long);
});

test('a command that times out says so: AdsPower may still have done it', async () => {
  const { ads } = setup({ 'move-browser': { hang: true } }, { timeoutMs: 1500 });
  const err = await rejectsWith(ads.moveProfile(ID, '7'), 'PROFILE_MOVE_FAILED');
  assert.equal(err.timedOut, true);
});

test('success from AdsPower with the group unchanged is an error, never a success', async () => {
  const { ads } = setup({ 'get-browser-list': listing({ profile_id: ID, group_id: '3', group_name: 'Ba' }) });
  const err = await rejectsWith(ads.moveProfile(ID, '7'), 'PROFILE_MOVE_IGNORED');
  assert.equal(err.groupId, '3');
  assert.equal(err.wantedGroupId, '7');
});

test('another profile in the answer is not taken for the one asked about', async () => {
  const { ads } = setup({ 'get-browser-list': listing(OTHER) });
  await rejectsWith(ads.moveProfile(ID, '7'), 'PROFILE_NOT_FOUND');
});

test('a failed command: coded error, nothing the CLI printed, no key, no read-back', async () => {
  const { ads, sent } = setup({ 'move-browser': { stdout: `Executing command: x\n${SECRET}\n`, stderr: `bad params {"x":"${SECRET}"} zzAPIKEY` } });
  const err = await rejectsWith(ads.moveProfile(ID, '7'), 'PROFILE_MOVE_FAILED');
  const all = `${err.message}\n${err.stack}\n${JSON.stringify(err)}\n${String(err.cause)}`;
  assert.ok(!all.includes(SECRET), all);
  assert.ok(!all.includes('zzAPIKEY'), all);
  assert.deepEqual(sent().map((c) => c.command), ['move-browser']);
});

test('a failed read-back is "unverified", with nothing the CLI printed', async () => {
  const { ads } = setup({ 'get-browser-list': { stderr: `boom ${SECRET}` } });
  const err = await rejectsWith(ads.moveProfile(ID, '7'), 'PROFILE_MOVE_UNVERIFIED');
  assert.equal(err.maybeMoved, true);
  assert.ok(!`${err.message}\n${JSON.stringify(err)}\n${String(err.cause)}`.includes(SECRET));
  assert.ok(!(err instanceof AdsCliError));
});

// A fresh profile made through createProfile itself, so the registry is the real one.
async function withFresh(plan) {
  const { ads, sent } = setup({ 'create-browser': { json: { profile_id: ID, profile_no: '1' } }, 'update-browser': { stdout: 'success' }, ...plan }, { kernelBuild: () => '158.0.8127.37' });
  ads.assertAccount = async () => 'test';
  ads.assertChromeKernelDownloaded = async () => {};
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ status: 200, text: async () => '{"code":0,"data":{}}' });
  try {
    await ads.createProfile({ name: 'TEST-auto-xoa-duoc-move', proxyid: '16' }, { country: 'VN', os: 'mac', fresh: true, settings: null });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(ads.isFresh(ID), true);
  return { ads, sent };
}

test('a moved profile leaves the fresh registry: it can no longer be deleted directly', async () => {
  const { ads, sent } = await withFresh({ 'get-browser-list': listing(MOVED) });
  await ads.moveProfile(ID, '7');
  assert.equal(ads.isFresh(ID), false);
  await assert.rejects(ads.deleteFreshProfiles(ID), { code: 'DELETE_REFUSED' });
  assert.ok(!sent().some((c) => c.command === 'delete-browser'));
});

for (const [code, list] of [
  ['PROFILE_MOVE_UNVERIFIED', { stderr: 'boom' }],
  ['PROFILE_NOT_FOUND', listing(OTHER)],
  ['PROFILE_MOVE_IGNORED', listing({ profile_id: ID, group_id: '3', group_name: 'Ba' })],
]) {
  test(`${code} also leaves the profile out of the fresh registry`, async () => {
    const { ads } = await withFresh({ 'get-browser-list': list });
    await rejectsWith(ads.moveProfile(ID, '7'), code);
    assert.equal(ads.isFresh(ID), false);
  });
}

test('a failed move also leaves the registry (it may have written)', async () => {
  const { ads } = await withFresh({ 'move-browser': { stderr: 'nope' } });
  await rejectsWith(ads.moveProfile(ID, '7'), 'PROFILE_MOVE_FAILED');
  assert.equal(ads.isFresh(ID), false);
});

test('a refused input leaves the registry alone', async () => {
  const { ads } = await withFresh({});
  await rejectsWith(ads.moveProfile(ID, 'x'), 'INVALID_GROUP_ID');
  assert.equal(ads.isFresh(ID), true);
});
