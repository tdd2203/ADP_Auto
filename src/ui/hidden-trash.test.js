// "Xóa khỏi danh sách" (owner 2026-12-08): hides recycle-bin rows on the dashboard only. Run: node --test src/ui/hidden-trash.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hideTrash, readHiddenTrash } from './hidden-trash.js';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hide-')), 'hidden.json');
const storeWith = (accounts) => ({
  all: () => accounts,
  settings: { proxyLimit: 1 },
  byProfile: (id) => accounts.find((a) => a.profileId === id) ?? null,
  unlink(email) { accounts.find((a) => a.email === email).profileId = null; },
  remove() { throw new Error('a hide never keeps a removed record'); },
  drop(email) { accounts.splice(accounts.findIndex((x) => x.email === email), 1); return true; },
});
const bin = [{ profile_id: 'a1' }, { profile_id: 'b2' }];

test('nothing is hidden without CONFIRM typed exactly', () => {
  const file = tmp();
  for (const confirm of [undefined, '', 'confirm', ' CONFIRM', 'CONFIRMED']) {
    assert.throws(() => hideTrash({ profileIds: ['a1'], confirm, bin, listed: new Set(), store: storeWith([]), file }), /CONFIRM/);
  }
  assert.deepEqual(readHiddenTrash(file), {});
});

test('a profile not in the bin, listed or busy refuses the whole call', () => {
  const file = tmp();
  const base = { confirm: 'CONFIRM', bin, store: storeWith([]), file };
  assert.throws(() => hideTrash({ ...base, profileIds: ['a1', 'zz'], listed: new Set() }), /Chưa xóa gì/);
  assert.throws(() => hideTrash({ ...base, profileIds: ['a1'], listed: new Set(['a1']) }), /Chưa xóa gì/);
  assert.throws(() => hideTrash({ ...base, profileIds: ['a1'], listed: new Set(), busy: new Set(['a1']) }), /Chưa xóa gì/);
  assert.deepEqual(readHiddenTrash(file), {});
});

test('hides the ids and removes an email that pointed at one', () => {
  const file = tmp();
  const accounts = [{ email: 'x@y.org', profileId: 'b2' }, { email: 'k@y.org', profileId: 'zz' }];
  const out = hideTrash({ profileIds: ['a1', 'b2'], confirm: 'CONFIRM', bin, listed: new Set(), store: storeWith(accounts), file, now: 5 });
  assert.deepEqual(out, { ok: true, hidden: 2 });
  assert.deepEqual(readHiddenTrash(file), { a1: 5, b2: 5 });
  assert.deepEqual(accounts.map((a) => a.email), ['k@y.org']);
});

test('the account store drops an email for good: no removed record, a pending one goes too', async () => {
  const { createAccountStore } = await import('./accounts.js');
  const file = tmp();
  const store = createAccountStore({ file });
  store.add(['a@y.org', 'b@y.org']);
  store.remove('b@y.org');
  assert.equal(store.drop('a@y.org'), true);
  assert.equal(store.drop('b@y.org'), true, 'a pending removed record is taken out');
  assert.equal(store.drop('zz@y.org'), false);
  assert.deepEqual([store.all().length, store.removed().length], [0, 0]);
  store.save.flush();
});

test('an email removed earlier and waiting with a hidden profile is dropped too; another casing of it as well', async () => {
  const { createAccountStore } = await import('./accounts.js');
  const store = createAccountStore({ file: tmp() });
  store.add(['w@y.org', 'live@y.org']);
  store.link('w@y.org', 'a1');
  store.remove('w@y.org');
  store.link('live@y.org', 'b2');
  hideTrash({ profileIds: ['a1', 'b2'], confirm: 'CONFIRM', bin, listed: new Set(), store, file: tmp(), now: 1 });
  assert.deepEqual([store.all().length, store.removed().length], [0, 0]);
  store.add(['Case@Y.org']);
  assert.equal(store.drop('  case@y.ORG '), true);
  store.save.flush();
});

test('an email waiting with a hidden profile but back in the list on another profile is kept', async () => {
  const { createAccountStore } = await import('./accounts.js');
  const store = createAccountStore({ file: tmp() });
  store.add(['back@y.org']);
  store.link('back@y.org', 'a1');
  store.remove('back@y.org');
  store.data.accounts.push({ email: 'back@y.org', addedAt: 1, profileId: 'p9', proxyId: null, linkedAt: 1 }); // re-added by hand
  hideTrash({ profileIds: ['a1'], confirm: 'CONFIRM', bin, listed: new Set(), store, file: tmp(), now: 1 });
  assert.deepEqual(store.all().map((a) => a.profileId), ['p9']);
  store.save.flush();
});
