// Editing a remark from the page (remark.js), against a stand-in AdsPower: hidden values are never written over by
// their mask, the check's own mark can neither be removed nor forged, and nothing of a remark reaches a log.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRemarkEditor, restoreMasked, MAX_REMARK } from './remark.js';
import { maskProxyText } from './error-reply.js';
import { publicProfile } from './monitor.js';
import { REMARK_UNCHECKED, remarkFailed } from '../browser/adspower/gate-mark.js';

const SECRET = 'Matkhau-bi-mat-9';
const RAW = `Khách A\n203.0.113.5:8080:userx:${SECRET}\nghi thêm`;

function setup(remark = RAW, { claimed = false, fail = false } = {}) {
  const item = { profile_id: 'p1', profile_no: '7', name: 'TEST-ghi-chu', remark, user_proxy_config: { proxy_password: SECRET } };
  const writes = [];
  const ads = {
    async getProfile(id) { return id === 'p1' ? structuredClone(item) : null; },
    async updateProfile(id, fields) {
      if (fail) throw new Error(`Executing command {"remark":"${fields.remark}"} failed`);
      writes.push([id, fields]);
      item.remark = fields.remark;
    },
  };
  const monitor = { raw: [structuredClone(item)], profiles: [publicProfile(item)], profile: (id) => monitor.profiles.find((p) => p.id === id) ?? null, publish() {}, async tick() {} };
  const jobs = { claims: new Map(claimed ? [['p1', 'j1']] : []) };
  const save = createRemarkEditor({ ads, monitor, jobs });
  const shown = () => monitor.profiles[0].remark;
  return { item, writes, monitor, save, shown };
}
const refused = (status, text) => (err) => err.status === status && err.message === text;

test('a save writes only the remark, and the page gets it back masked', async () => {
  const t = setup('cũ');
  const out = await t.save({ profileId: 'p1', remark: 'mới\ndòng hai', base: 'cũ' });
  assert.deepEqual(t.writes, [['p1', { remark: 'mới\ndòng hai' }]]);
  assert.deepEqual(out, { changed: true, remark: 'mới\ndòng hai' });
  assert.equal(t.shown(), 'mới\ndòng hai');
});

test('an unchanged masked line keeps the real value; the page never sees it', async () => {
  const t = setup();
  assert.doesNotMatch(t.shown(), new RegExp(SECRET));
  const out = await t.save({ profileId: 'p1', remark: t.shown().replace('ghi thêm', 'đã sửa'), base: t.shown() });
  assert.equal(t.item.remark, RAW.replace('ghi thêm', 'đã sửa'));
  assert.doesNotMatch(JSON.stringify([out, t.monitor.profiles]), new RegExp(SECRET));
});

test('a changed masked line is refused: the stars never replace what they hide', async () => {
  const t = setup();
  const shown = t.shown();
  await assert.rejects(t.save({ profileId: 'p1', remark: shown.replace(':8080', ':9090'), base: shown }), refused(400, 'Giữ nguyên hoặc xóa dòng ***'));
  await assert.rejects(t.save({ profileId: 'p1', remark: `${shown}\n***`, base: shown }), refused(400, 'Giữ nguyên hoặc xóa dòng ***'));
  assert.deepEqual(t.writes, []);
});

test('removing the masked line altogether is the person\'s choice', async () => {
  const t = setup();
  await t.save({ profileId: 'p1', remark: 'Khách A\nghi thêm', base: t.shown() });
  assert.equal(t.item.remark, 'Khách A\nghi thêm');
});

test('restoreMasked: two lines that look alike but hide different values are not guessed', () => {
  const raw = '203.0.113.5:80:u:mot\n203.0.113.5:80:u:hai';
  const shown = maskProxyText(raw);
  assert.equal(restoreMasked(raw, shown), raw);
  assert.equal(restoreMasked(raw, shown.split('\n')[0]), null);
});

test('refusals: bad id, too long, strange characters, claimed, stale base, the mark; nothing is written', async () => {
  const t = setup('cũ');
  await assert.rejects(t.save({ profileId: 'khong-co', remark: 'x', base: '' }), refused(404, 'Không thấy profile'));
  await assert.rejects(t.save({ profileId: '../p1', remark: 'x', base: '' }), refused(404, 'Không thấy profile'));
  await assert.rejects(t.save({ profileId: 'p1', remark: 'a'.repeat(MAX_REMARK + 1), base: 'cũ' }), refused(400, `Tối đa ${MAX_REMARK} ký tự`));
  await assert.rejects(t.save({ profileId: 'p1', remark: 'a\u0007', base: 'cũ' }), refused(400, 'Ghi chú có ký tự lạ'));
  await assert.rejects(t.save({ profileId: 'p1', remark: 5, base: 'cũ' }), refused(400, 'Ghi chú không hợp lệ'));
  await assert.rejects(t.save({ profileId: 'p1', remark: 'x', base: 'khác' }), refused(409, 'Ghi chú vừa đổi: bấm Esc'));
  await assert.rejects(t.save({ profileId: 'p1', remark: REMARK_UNCHECKED, base: 'cũ' }), refused(400, 'Chữ này dành cho hệ thống'));
  await assert.rejects(t.save({ profileId: 'p1', remark: `  ${remarkFailed(['x'])}`, base: 'cũ' }), refused(400, 'Chữ này dành cho hệ thống'));
  const busy = setup('cũ', { claimed: true });
  await assert.rejects(busy.save({ profileId: 'p1', remark: 'x', base: 'cũ' }), refused(409, 'Profile đang bận'));
  assert.deepEqual([...t.writes, ...busy.writes], []);
});

test('a remark that carries the mark is locked: shown as locked, never rewritten', async () => {
  for (const mark of [REMARK_UNCHECKED, remarkFailed(['cores'])]) {
    const t = setup(mark);
    assert.equal(t.monitor.profiles[0].remarkLocked, true);
    await assert.rejects(t.save({ profileId: 'p1', remark: 'sạch', base: t.shown() }), refused(409, 'Ghi chú đang khóa'));
    assert.deepEqual(t.writes, []);
  }
});

test('a failed write: a short sentence, and neither it nor the log repeats the remark', async () => {
  const t = setup(RAW, { fail: true });
  const lines = [];
  const was = console.error;
  console.error = (...a) => lines.push(a.join(' '));
  try {
    await assert.rejects(t.save({ profileId: 'p1', remark: t.shown().replace('ghi thêm', 'x'), base: t.shown() }), refused(502, 'Chưa lưu được ghi chú'));
  } finally {
    console.error = was;
  }
  assert.ok(lines.length >= 1);
  assert.doesNotMatch(lines.join('\n'), new RegExp(`${SECRET}|Khách A`));
});

test('every refusal sentence is at most 6 words and holds no inside word', () => {
  const src = fs.readFileSync(new URL('./remark.js', import.meta.url), 'utf8');
  const said = [...src.matchAll(/new HttpError\(\d+, ['`]([^'`]+)['`]\)/g)].map((m) => m[1].replace('${MAX_REMARK}', '500'));
  assert.ok(said.length >= 8);
  for (const s of said) {
    assert.ok(s.split(/\s+/).filter((w) => w !== '***').length <= 6, s);
    assert.doesNotMatch(s, /cổng|retire|dashboard/i, s);
  }
});

test('a read back that fails after the write: nothing sent is shown as stored, the field is marked unknown', async () => {
  const t = setup('cũ');
  let reads = 0;
  const save = createRemarkEditor({
    ads: { async getProfile() { if (reads++) throw new Error('down'); return structuredClone(t.item); }, async updateProfile() {} },
    monitor: t.monitor, jobs: { claims: new Map() }, rereadMs: [],
  });
  await assert.rejects(save({ profileId: 'p1', remark: 'mới', base: 'cũ' }), refused(504, 'Chưa rõ: Làm mới'));
  assert.deepEqual([t.monitor.profiles[0].remark, t.monitor.profiles[0].unsure], ['cũ', { remark: true }]);
});
