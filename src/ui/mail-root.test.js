// The root domain that lets emails share a proxy (owner 2026-12-08), one file for the page and the server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mailRoot, IP_CROWD } from './accounts.js';
import { checkLine } from './proxy-batch.js';

test('root domain: subdomains fold, country second levels are kept, public providers and non-emails are none', () => {
  assert.equal(mailRoot('adhin@tddat.org'), 'tddat.org');
  assert.equal(mailRoot('A@Mail.TDDAT.org'), 'tddat.org');
  assert.equal(mailRoot('x@shop.com.vn'), 'shop.com.vn');
  assert.equal(mailRoot('x@a.shop.co.uk'), 'shop.co.uk');
  for (const e of ['x@gmail.com', 'x@outlook.com', 'x@icloud.com', 'tddat.org', '', null, 'x@localhost']) assert.equal(mailRoot(e), null, String(e));
  assert.equal(IP_CROWD, 6);
});

// Owner 2026-12-10 («không cấm sử dụng»): a proxy in use is taken unless the caller says the row may not share it.
test('a pasted line on a proxy in use: taken, unless the caller says the row may not share it', () => {
  const views = [{ proxyId: '1', host: 'h.example', port: '1', user: '', type: 'http', test: false, usedBy: 3, profiles: [] }];
  const back = { waiting: new Set(), holders: new Map() };
  const item = { line: 1, proxy: { host: 'h.example', port: '1', user: '' } };
  const row = { email: 'n@shop.example', test: false };
  assert.equal(checkLine(item, row, views, back).proxyId, '1');
  assert.throws(() => checkLine(item, row, views, back, () => false), /proxy đang dùng/);
  const held = { waiting: new Set(), holders: new Map([['1', { email: 'a@shop.example', profileId: 'p1' }]]) };
  assert.throws(() => checkLine(item, row, views, held, () => false), /dành sẵn/, 'held by another email, sharing refused by the caller');
  assert.equal(checkLine(item, row, views, held, () => true).proxyId, '1', 'held by a mate: shared');
});
