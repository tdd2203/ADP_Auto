// trashProfiles (rule 1, third exception): what it refuses, what it sends, and that only the list says "trashed".
// Run: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdsPower, ProfileTrashError, TRASH_MAX } from './index.js';

const SECRET = 'zzSTDOUT-proxy-password';
// The only commands trashProfiles (and the older delete paths) may send: checked after every test of this file.
const ALLOWED = new Set(['get-browser-list', 'get-browser-active', 'get-opened-browser', 'delete-browser']);
const runs = [];
test.afterEach(() => {
  for (const sent of runs.splice(0)) for (const { command } of sent()) assert.ok(ALLOWED.has(command), `command not allowed: ${command}`);
});

// A fake `ads` CLI behind the real runner, launcher and queue. It keeps the set of listed profiles in state.json,
// so a delete is seen by the read-back. A plan entry replaces a command's answer.
function fakeCli(dir) {
  const file = path.join(dir, 'cli.cjs');
  fs.writeFileSync(file, `
const fs = require('node:fs'); const path = require('node:path');
const at = (n) => path.join(__dirname, n);
const command = process.argv[2];
const params = process.argv[3].startsWith('--') ? {} : JSON.parse(process.argv[3]);
fs.appendFileSync(at('log.jsonl'), JSON.stringify({ command, params, key: process.env.API_KEY }) + '\\n');
const state = JSON.parse(fs.readFileSync(at('state.json'), 'utf8'));
const seen = state.seen[command] = (state.seen[command] ?? 0) + 1;
const plan = JSON.parse(fs.readFileSync(at('plan.json'), 'utf8'));
const step = plan[command + '#' + seen] ?? plan[command + ':' + params.profile_id] ?? plan[command];
const save = () => fs.writeFileSync(at('state.json'), JSON.stringify(state));
const say = (v) => process.stdout.write(JSON.stringify(v));
const drop = (ids) => { state.listed = state.listed.filter((p) => !ids.includes(p.profile_id)); };
if (step) {
  if (step.drop) drop(step.drop);
  save();
  if (step.hang) setTimeout(() => {}, 60000);
  if (step.stdout) process.stdout.write(step.stdout);
  if (step.stderr) process.stderr.write(step.stderr);
  if (step.json !== undefined) say(step.json);
} else {
  if (command === 'delete-browser') { drop(params.profile_id); save(); say({}); }
  else { save(); }
  if (command === 'get-browser-list') say({ list: state.listed.filter((p) => params.profile_id.includes(p.profile_id)) });
  if (command === 'get-browser-active') say({ status: 'Inactive' });
  if (command === 'get-opened-browser') say({ list: [] });
}
`);
  return file;
}

const profile = (id) => ({ profile_id: id, name: `ten-${id}` });

function setup({ listed = ['a1', 'b2'], plan = {}, options = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ads-trash-'));
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ listed: listed.map(profile), seen: {} }));
  const ads = new AdsPower({ apiKey: 'zzAPIKEY', testApiKey: 'zzTESTKEY', account: 'real', port: '1', cliPath: fakeCli(dir), minGapMs: 0, slowGapMs: 0,
    kernelSettingsFile: path.join(dir, 's.json'), kernelLedgerFile: path.join(dir, 'l.jsonl'), newProfileSettingsFile: path.join(dir, 'p.json'), ...options });
  ads.assertAccount = async () => {};
  const sent = () => {
    const log = path.join(dir, 'log.jsonl');
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  };
  const deletes = () => sent().filter((c) => c.command === 'delete-browser');
  runs.push(sent);
  const forgetLog = () => fs.rmSync(path.join(dir, 'log.jsonl'), { force: true });
  return { ads, sent, deletes, forgetLog };
}

const brief = (results) => results.map((r) => [r.profileId, r.outcome, r.reason]);
const throwsCode = async (promise, code) => {
  const err = await promise.then(() => assert.fail(`expected ${code}`), (e) => e);
  assert.ok(err instanceof ProfileTrashError, String(err));
  assert.equal(err.code, code);
  return err;
};

test('checks each profile, sends one ordinary delete-browser, and answers per profile in the order asked', async () => {
  const { ads, sent, deletes } = setup();
  assert.deepEqual(await ads.trashProfiles(['b2', 'a1', 'b2']), [
    { profileId: 'b2', name: 'ten-b2', outcome: 'trashed', reason: null },
    { profileId: 'a1', name: 'ten-a1', outcome: 'trashed', reason: null },
  ]);
  assert.deepEqual(sent().map((c) => c.command), ['get-browser-list', 'get-browser-active', 'get-browser-active', 'get-opened-browser', 'delete-browser', 'get-browser-list']);
  assert.deepEqual(deletes()[0].params, { profile_id: ['b2', 'a1'] });
});

test('every command goes through the rate-limited queue, keyed for the account asked', async () => {
  const { ads, sent } = setup({ listed: ['a1'] });
  const real = ads.schedule;
  const slow = [];
  ads.schedule = (s, task) => { slow.push(s); return real(s, task); };
  await ads.trashProfiles('a1', { account: 'test' });
  assert.deepEqual(slow, [true, false, false, false, true]);
  assert.deepEqual([...new Set(sent().map((c) => c.key))], ['zzTESTKEY']);
});

test('bad input sends nothing', async () => {
  const { ads, sent } = setup();
  for (const empty of [[], undefined, null]) await throwsCode(ads.trashProfiles(empty), 'NO_PROFILE_ID');
  for (const bad of ['', 'a b', 'a1,b2', 'x'.repeat(65), 7, ['a1']]) await throwsCode(ads.trashProfiles(['a1', bad]), 'INVALID_PROFILE_ID');
  await throwsCode(ads.trashProfiles(Array.from({ length: 51 }, (_, i) => `p${i}`)), 'TOO_MANY_PROFILES');
  assert.equal(sent().length, 0);
});

test('50 profiles are taken in one delete', async () => {
  assert.equal(TRASH_MAX, 50);
  const ids = Array.from({ length: 50 }, (_, i) => `p${i}`);
  const { ads, deletes } = setup({ listed: ids });
  const results = await ads.trashProfiles(ids);
  assert.equal(results.filter((r) => r.outcome === 'trashed').length, 50);
  assert.equal(deletes().length, 1);
});

test('an account that cannot be confirmed stops everything', async () => {
  const { ads, sent } = setup();
  const asked = [];
  ads.assertAccount = async (a) => { asked.push(a); throw new Error(`mismatch ${SECRET}`); };
  const err = await throwsCode(ads.trashProfiles('a1'), 'ACCOUNT_UNCONFIRMED');
  assert.ok(!err.message.includes(SECRET));
  assert.deepEqual(asked, ['real']);
  assert.equal(sent().length, 0);
});

for (const [what, answer] of [['fails', { stderr: `boom ${SECRET}` }], ['is not a list', { stdout: 'success' }]]) {
  test(`a first read that ${what}: nothing is deleted`, async () => {
    const { ads, deletes } = setup({ plan: { 'get-browser-list': answer } });
    const err = await throwsCode(ads.trashProfiles('a1'), 'READ_FAILED');
    assert.ok(!`${err.message}${err.stack}${JSON.stringify(err)}${err.cause}`.includes(SECRET));
    assert.equal(deletes().length, 0);
  });
}

test('an id AdsPower does not list is refused; another profile in the answer is not taken for it', async () => {
  const { ads, deletes } = setup({ plan: { 'get-browser-list#1': { json: { list: [profile('a1'), profile('zz')] } } }, listed: ['a1'] });
  const results = await ads.trashProfiles(['gone', 'a1']);
  assert.deepEqual(brief(results), [['gone', 'refused', 'NOT_FOUND'], ['a1', 'trashed', null]]);
  assert.equal(results[0].name, null);
  assert.deepEqual(deletes()[0].params.profile_id, ['a1']);
});

test('an open profile, or one whose state cannot be read, is refused and not sent', async () => {
  const { ads, deletes } = setup({
    listed: ['a1', 'b2', 'c3', 'd4'],
    plan: { 'get-browser-active:a1': { json: { status: 'Active' } }, 'get-browser-active:b2': { stderr: 'boom' }, 'get-browser-active:c3': { json: {} } },
  });
  assert.deepEqual(brief(await ads.trashProfiles(['a1', 'b2', 'c3', 'd4'])), [
    ['a1', 'refused', 'PROFILE_OPEN'], ['b2', 'refused', 'OPEN_STATE_UNKNOWN'], ['c3', 'refused', 'OPEN_STATE_UNKNOWN'], ['d4', 'trashed', null],
  ]);
  assert.deepEqual(deletes()[0].params.profile_id, ['d4']);
});

test('nothing left to send: no delete-browser at all', async () => {
  const { ads, deletes } = setup({ plan: { 'get-browser-active': { json: { status: 'Active' } } } });
  await ads.trashProfiles(['a1', 'b2', 'gone']);
  assert.equal(deletes().length, 0);
});

test('a profile opened while the others were being checked is caught by the last look', async () => {
  const { ads, deletes } = setup({ plan: { 'get-opened-browser': { json: { list: [{ user_id: 'a1' }] } } } });
  assert.deepEqual(brief(await ads.trashProfiles(['a1', 'b2'])), [['a1', 'refused', 'PROFILE_OPEN'], ['b2', 'trashed', null]]);
  assert.deepEqual(deletes()[0].params.profile_id, ['b2']);
});

for (const [what, answer] of [['fails', { stderr: 'boom' }], ['is not a list', { stdout: 'success' }], ['names no profile', { json: { list: [{ ws: {} }] } }]]) {
  test(`a last look that ${what}: nothing is deleted`, async () => {
    const { ads, deletes } = setup({ plan: { 'get-opened-browser': answer } });
    assert.deepEqual(brief(await ads.trashProfiles(['a1'])), [['a1', 'refused', 'OPEN_STATE_UNKNOWN']]);
    assert.equal(deletes().length, 0);
  });
}

test('success from AdsPower with the profile still listed is "failed"; the others are judged one by one', async () => {
  const { ads } = setup({ plan: { 'delete-browser': { drop: ['b2'], json: {} } } });
  assert.deepEqual(brief(await ads.trashProfiles(['a1', 'b2'])), [['a1', 'failed', 'STILL_LISTED'], ['b2', 'trashed', null]]);
});

test('a failed command: the list still decides, and nothing the CLI printed comes back', async () => {
  const { ads } = setup({ plan: { 'delete-browser': { drop: ['b2'], stdout: `Executing command: x\n${SECRET}\n`, stderr: `bad ${SECRET} zzAPIKEY` } } });
  const results = await ads.trashProfiles(['a1', 'b2']);
  assert.deepEqual(brief(results), [['a1', 'failed', 'COMMAND_FAILED'], ['b2', 'trashed', null]]);
  const all = JSON.stringify(results);
  assert.ok(!all.includes(SECRET) && !all.includes('zzAPIKEY'), all);
});

test('a command that times out with the profile still listed is "unknown": AdsPower may yet finish', async () => {
  const { ads } = setup({ plan: { 'delete-browser': { drop: ['b2'], hang: true } }, options: { timeoutMs: 1500 } });
  assert.deepEqual(brief(await ads.trashProfiles(['a1', 'b2'])), [['a1', 'unknown', 'COMMAND_TIMEOUT'], ['b2', 'trashed', null]]);
});

test('a command that fails without timing out, with the profile still listed, stays "failed"', async () => {
  const { ads } = setup({ plan: { 'delete-browser': { stderr: 'nope' } } });
  assert.deepEqual(brief(await ads.trashProfiles('a1')), [['a1', 'failed', 'COMMAND_FAILED']]);
});

// A fresh profile made through createProfile itself, so the registry is the real one.
async function withFresh(plan = {}) {
  const t = setup({ listed: ['a1'], plan: { 'create-browser': { json: { profile_id: 'a1', profile_no: '1' } }, 'update-browser': { stdout: 'success' }, ...plan }, options: { kernelBuild: () => '158.0.8127.37' } });
  t.ads.assertChromeKernelDownloaded = async () => {};
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ status: 200, text: async () => '{"code":0,"data":{}}' });
  try {
    await t.ads.createProfile({ name: 'TEST-auto-xoa-duoc-trash', proxyid: '16' }, { country: 'VN', os: 'mac', fresh: true, settings: null });
  } finally {
    globalThis.fetch = realFetch;
  }
  t.forgetLog(); // the creation is the setup: the white list is about what comes after
  assert.equal(t.ads.isFresh('a1'), true);
  return t;
}

for (const [what, plan, outcome] of [['trashed', {}, 'trashed'], ['sent but still listed', { 'delete-browser': { json: {} } }, 'failed']]) {
  test(`a profile that was ${what} leaves the fresh registry`, async () => {
    const { ads } = await withFresh(plan);
    assert.equal((await ads.trashProfiles('a1'))[0].outcome, outcome);
    assert.equal(ads.isFresh('a1'), false);
  });
}

test('a refused profile stays in the fresh registry', async () => {
  const { ads } = await withFresh({ 'get-browser-active': { json: { status: 'Active' } } });
  assert.deepEqual(brief(await ads.trashProfiles('a1')), [['a1', 'refused', 'PROFILE_OPEN']]);
  assert.equal(ads.isFresh('a1'), true);
});

for (const [what, answer] of [['fails', { stderr: `boom ${SECRET}` }], ['is not a list', { stdout: 'success' }]]) {
  test(`a read-back that ${what} is "unknown", never "trashed"`, async () => {
    const { ads } = setup({ plan: { 'get-browser-list#2': answer } });
    const results = await ads.trashProfiles(['a1', 'gone']);
    assert.deepEqual(brief(results), [['a1', 'unknown', 'READBACK_FAILED'], ['gone', 'refused', 'NOT_FOUND']]);
    assert.ok(!JSON.stringify(results).includes(SECRET));
  });
}

test('the older delete paths are as strict as before: a profile with another name is still refused there', async () => {
  const { ads, deletes } = setup();
  await assert.rejects(ads.deleteProfiles('a1'), { code: 'DELETE_REFUSED' });
  await assert.rejects(ads.deleteTestProfiles('a1'), { code: 'DELETE_REFUSED' });
  await assert.rejects(ads.deleteFreshProfiles('a1'), { code: 'DELETE_REFUSED' });
  assert.equal(deletes().length, 0);
});
