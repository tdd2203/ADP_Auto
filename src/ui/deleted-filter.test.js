// The Profile list shows live profiles and emails without one; what is in the AdsPower bin, expired or lost is listed
// only under "Đã xóa" (owner 2026-12-04, «đừng có show ở phía dưới như này»). The filters live in public/app.js between
// "// filter start" and "// filter end"; this test runs that block alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('./public/app.js', import.meta.url), 'utf8');
const block = src.slice(src.indexOf('// filter start'), src.indexOf('// filter end'));
const ctx = { S: { showTest: false, vault: { warnDays: 5 } }, isOpen: (id) => id === 'a', gateBlocked: (p) => p.gate === 'fail', ATTENTION: new Set(['logged-out']) };
vm.runInNewContext(`${block}\nthis.FILTERS = FILTERS; this.shownRow = shownRow;`, ctx);

const rows = [
  { id: 'live', kind: 'active', email: 'a@example.com', p: { id: 'a', login: {} } },
  { id: 'bad', kind: 'active', email: '', p: { id: 'b', gate: 'fail', login: { x: { status: 'ok' } } } },
  { id: 'mail', kind: 'none', email: 'c@example.com', p: null },
  { id: 'bin', kind: 'stored', email: 'd@example.com', p: null, x: { daysLeft: 1 } },
  { id: 'old', kind: 'expired', email: 'e@example.com', p: null, x: {} },
  { id: 'lost', kind: 'lost', email: '', p: null, x: {} },
  { id: 'test', kind: 'stored', email: '', isTest: true, p: null, x: {} },
  { id: 'testlive', kind: 'active', email: '', isTest: true, p: { id: 't', login: {}, name: 'TEST-auto-xoa-duoc-1' } },
  { id: 'testname', kind: 'active', email: '', p: { id: 'u', login: {}, name: 'TEST-ui-x' } },
];
const under = (id) => rows.filter((r) => ctx.shownRow(r) && ctx.FILTERS.find((f) => f[0] === id)[2](r)).map((r) => r.id);

test('"Tất cả" holds no deleted row; "Đã xóa" holds exactly them', () => {
  assert.deepEqual(under('all'), ['live', 'bad', 'mail']);
  assert.deepEqual(under('stored'), ['bin', 'old', 'lost']);
});

test('"Hiện profile TEST-" unticked hides every TEST- row, a live one too; ticked shows them', () => {
  assert.ok(!under('all').some((x) => x.startsWith('test')));
  ctx.S.showTest = true;
  assert.deepEqual(under('all').filter((x) => x.startsWith('test')), ['testlive', 'testname']);
  ctx.S.showTest = false;
});

test('no other filter counts a deleted row, also not one about to run out', () => {
  for (const [id] of ctx.FILTERS) {
    if (id === 'stored') continue;
    assert.deepEqual(under(id).filter((x) => ['bin', 'old', 'lost'].includes(x)), [], id);
  }
  assert.deepEqual(under('attention'), ['bad']);
});

test('the page starts on "Tất cả", and restoring stays on the rows of "Đã xóa"', () => {
  assert.match(src, /filter: 'all'/);
  assert.match(src, /case 'stored':\s+add\('restore', 'Khôi phục'/);
});
