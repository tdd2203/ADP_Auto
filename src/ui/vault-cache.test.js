// "Đã lưu" stuck on its placeholder (2026-12-03): /api/vault read the whole recycle bin every time (732 entries,
// 8 pages of 100, 6 s), then the proxy list, then the mailbox API, one after another. The vault now keeps the bin for
// a minute and the server forgets it whenever a job starts or ends; the three reads run side by side.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { recycleBinCached, forgetRecycleBin } from './vault.js';

test('recycle bin: read once per minute, read again after forgetRecycleBin (a job started or ended)', async () => {
  forgetRecycleBin();
  let pages = 0;
  const ads = { call: async (cmd, { page }) => { assert.equal(cmd, 'get-recycle-bin-list'); pages++; return { list: page === 1 ? Array.from({ length: 100 }, (_, i) => ({ profile_id: i })) : [{ profile_id: 'x' }] }; } };
  assert.equal((await recycleBinCached(ads, { now: 1000 })).length, 101);
  assert.equal(pages, 2);
  await recycleBinCached(ads, { now: 50_000 });
  assert.equal(pages, 2, 'within a minute: no AdsPower call');
  await recycleBinCached(ads, { now: 62_000 });
  assert.equal(pages, 4, 'older than a minute: read again');
  forgetRecycleBin();
  await recycleBinCached(ads, { now: 62_001 });
  assert.equal(pages, 6, 'forgotten: read again at once');
  forgetRecycleBin();
});

test('the server forgets the bin on every job change; checks that decide something still read it fresh', () => {
  const server = fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8');
  assert.match(server, /onClaimsChange = \(\) => \{\s*forgetRecycleBin\(\)/);
  const actions = fs.readFileSync(new URL('./actions.js', import.meta.url), 'utf8');
  assert.doesNotMatch(actions, /recycleBinCached/, 'create / restore decisions never use the cached copy');
  const vault = fs.readFileSync(new URL('./vault.js', import.meta.url), 'utf8');
  assert.match(vault, /await Promise\.all\(\[\s*recycleBinCached\(ads\),\s*savedProxies\(ads\),/);
});
