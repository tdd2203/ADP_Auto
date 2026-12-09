// Name and group edited from the page (profile-edit.js), against a stand-in AdsPower: only that one field is written,
// a stale or busy profile is left alone, a hidden password is never written over by its mask, and a rename can never
// move a profile into the names that are deleted without retire.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createProfileEditor, MAX_NAME } from './profile-edit.js';
import { cleanGroupName, sameGroup } from './group-name.js';
import { publicProfile } from './monitor.js';
import { RowError } from './jobs.js';
import { ProfileMoveError, AdsCliError } from '../browser/adspower/index.js';

const SECRET = 'Matkhau-bi-mat-9';

function setup({ name = 'Cũ', groupId = '1', claimed = false, fail = false, ignore = false, linked = false, makeFails = false, noMove = false } = {}) {
  const item = { profile_id: 'p1', profile_no: '7', name, group_id: groupId, group_name: groupId === '1' ? 'Claude' : '', remark: 'r', user_proxy_config: { proxy_password: SECRET } };
  const writes = [];
  const made = [];
  const ads = {
    async getProfile(id) { return id === 'p1' ? structuredClone(item) : null; },
    async updateProfile(id, fields) {
      if (fail) throw new Error(`Executing command ${JSON.stringify(fields)} ${SECRET} failed`);
      writes.push([id, fields]);
      if (!ignore) Object.assign(item, fields);
    },
    async moveProfile(id, groupId) {
      if (fail) throw new Error(`Executing command ${groupId} ${SECRET} failed`);
      writes.push([id, { moveTo: groupId }]);
      if (!ignore) Object.assign(item, { group_id: groupId, group_name: monitor.groups.find((g) => g.id === groupId)?.name ?? '' });
    },
  };
  if (noMove) delete ads.moveProfile;
  const monitor = { raw: [structuredClone(item)], profiles: [publicProfile(item)], groups: [{ id: '1', name: 'Claude' }, { id: '2', name: 'GPT' }], profile: (id) => monitor.profiles.find((p) => p.id === id) ?? null, publish() {}, async tick() {} };
  const jobs = { claims: new Map(claimed ? [['p1', 'j1']] : []) };
  // As actions.js groupWanted / groupId_.
  const groups = {
    wanted(groupId, groupName) {
      const typed = cleanGroupName(groupName);
      if (!typed) {
        const id = String(groupId || '0');
        if (id !== '0' && !monitor.groups.some((g) => g.id === id)) throw Object.assign(new Error(`Không có nhóm ${id}`), { status: 400 });
        return id;
      }
      const hit = sameGroup(monitor.groups, typed);
      return hit ? hit.id : { name: typed };
    },
    async id(wanted) {
      if (typeof wanted !== 'object') return wanted;
      if (makeFails) throw new RowError('Chưa tạo được nhóm mới');
      made.push(wanted.name);
      monitor.groups.push({ id: '9', name: wanted.name });
      return '9';
    },
  };
  const store = { byProfile: (id) => (linked && id === 'p1' ? { email: 'a@example.com' } : null) };
  const edit = createProfileEditor({ ads, monitor, jobs, store, groups });
  return { item, writes, made, monitor, ...edit };
}
const refused = (status, text) => (err) => err.status === status && (text === undefined || err.message === text);

test('a rename writes only the name, trimmed, and the page has it', async () => {
  const t = setup();
  const out = await t.rename({ profileId: 'p1', name: '  Tài khoản Đỗ Ý  ', base: 'Cũ' });
  assert.deepEqual(t.writes, [['p1', { name: 'Tài khoản Đỗ Ý' }]]);
  assert.deepEqual(out, { changed: true, name: 'Tài khoản Đỗ Ý' });
  assert.equal(t.monitor.profiles[0].name, 'Tài khoản Đỗ Ý');
});

test('an empty name is allowed, and an unnamed profile can be named', async () => {
  const t = setup();
  await t.rename({ profileId: 'p1', name: '', base: 'Cũ' });
  await t.rename({ profileId: 'p1', name: 'Mới', base: '' });
  assert.deepEqual(t.writes.map((w) => w[1]), [{ name: '' }, { name: 'Mới' }]);
});

test('rename refusals write nothing', async () => {
  const t = setup();
  const call = (body) => t.rename({ profileId: 'p1', name: 'x', base: 'Cũ', ...body });
  await assert.rejects(call({ profileId: 'khong-co' }), refused(404, 'Không thấy profile'));
  await assert.rejects(call({ profileId: '../p1' }), refused(404, 'Không thấy profile'));
  await assert.rejects(call({ name: 5 }), refused(400, 'Tên không hợp lệ'));
  await assert.rejects(call({ base: undefined }), refused(400, 'Tên không hợp lệ'));
  await assert.rejects(call({ name: 'a'.repeat(MAX_NAME + 1) }), refused(400, `Tên tối đa ${MAX_NAME} ký tự`));
  for (const bad of ['a\nb', 'a\tb', 'a\u0007', 'a\u2028b']) await assert.rejects(call({ name: bad }), refused(400, 'Tên có ký tự lạ'));
  for (const bad of ['TEST-x', 'test-x', 'TESTfoo', 'Testing', 'PROBE-x', 'Probe-x', '  TEST-x']) await assert.rejects(call({ name: bad }), refused(400, 'Tên này cho phép xóa thẳng'));
  await assert.rejects(call({ base: 'khác' }), refused(409, 'Tên vừa đổi: sửa lại'));
  assert.deepEqual(t.writes, []);
  const busy = setup({ claimed: true });
  await assert.rejects(busy.rename({ profileId: 'p1', name: 'x', base: 'Cũ' }), refused(409, 'Profile đang bận'));
  const linked = setup({ linked: true });
  await assert.rejects(linked.rename({ profileId: 'p1', name: 'x', base: 'Cũ' }), refused(409, 'Tên đang đi theo email'));
  assert.deepEqual([...busy.writes, ...linked.writes], []);
});

test('only the test and probe starts are held back: "probe", "My test" and an address are ordinary names', async () => {
  for (const name of ['probe', 'My test', 'someone@example.com']) {
    const t = setup();
    assert.deepEqual(await t.rename({ profileId: 'p1', name, base: 'Cũ' }), { changed: true, name });
    assert.deepEqual(t.writes, [['p1', { name }]]);
  }
  // A real profile written "test-x" never turns into "TEST-x", which would open the direct delete.
  const low = setup({ name: 'test-x' });
  await assert.rejects(low.rename({ profileId: 'p1', name: 'TEST-x', base: 'test-x' }), refused(400, 'Tên này cho phép xóa thẳng'));
});

test('an id the base layer would refuse is not accepted here', async () => {
  const t = setup();
  t.monitor.profiles.push({ id: 'a-b', name: 'x' });
  await assert.rejects(t.rename({ profileId: 'a-b', name: 'y', base: 'x' }), refused(404, 'Không thấy profile'));
  await assert.rejects(t.regroup({ profileId: 'p1', groupId: '02', base: '1' }), refused(400, 'Nhóm không hợp lệ'));
});

test('a TEST- profile keeps its start through a rename; a name of exactly 100 passes', async () => {
  const t = setup({ name: 'TEST-a' });
  await t.rename({ profileId: 'p1', name: 'TEST-đổi tên', base: 'TEST-a' });
  const long = setup();
  await long.rename({ profileId: 'p1', name: 'a'.repeat(MAX_NAME), base: 'Cũ' });
  assert.equal(t.writes.length + long.writes.length, 2);
});

test('a name holding the proxy password: unchanged is not written, edited stars are refused, a new name replaces it', async () => {
  const t = setup({ name: `203.0.113.5:80:u:${SECRET}` });
  const shown = t.monitor.profiles[0].name;
  assert.doesNotMatch(shown, new RegExp(SECRET));
  assert.deepEqual(await t.rename({ profileId: 'p1', name: shown, base: shown }), { changed: false, name: shown });
  await assert.rejects(t.rename({ profileId: 'p1', name: `x ${shown}`, base: shown }), refused(400, 'Xóa *** rồi lưu lại'));
  assert.deepEqual(t.writes, []);
  await t.rename({ profileId: 'p1', name: 'Sạch', base: shown });
  assert.equal(t.item.name, 'Sạch');
});

test('a move goes through the move call alone; "0" takes the profile out of every group', async () => {
  const t = setup();
  assert.deepEqual(await t.regroup({ profileId: 'p1', groupId: '2', base: '1' }), { changed: true, groupId: '2', groupName: 'GPT' });
  assert.deepEqual(await t.regroup({ profileId: 'p1', groupId: '0', base: '2' }), { changed: true, groupId: '0', groupName: '' });
  assert.deepEqual(t.writes.map((w) => w[1]), [{ moveTo: '2' }, { moveTo: '0' }]);
  assert.equal(t.monitor.profiles[0].groupName, '');
});

test('a typed name takes the existing group of any case, else makes it once, after every check', async () => {
  const t = setup();
  await t.regroup({ profileId: 'p1', groupName: ' gpt ', base: '1' });
  assert.deepEqual([t.made, t.writes.at(-1)[1]], [[], { moveTo: '2' }]);
  await assert.rejects(t.regroup({ profileId: 'p1', groupName: 'Nhóm mới tinh', base: '1' }), refused(409, 'Nhóm vừa đổi: chọn lại'));
  assert.deepEqual(t.made, [], 'a refused move makes no group');
  assert.deepEqual(await t.regroup({ profileId: 'p1', groupName: 'Nhóm mới tinh', base: '2' }), { changed: true, groupId: '9', groupName: 'Nhóm mới tinh' });
  assert.deepEqual(t.made, ['Nhóm mới tinh']);
});

test('move refusals write nothing and make no group', async () => {
  const t = setup();
  const call = (body) => t.regroup({ profileId: 'p1', base: '1', ...body });
  await assert.rejects(call({ profileId: 'khong-co', groupId: '2' }), refused(404, 'Không thấy profile'));
  await assert.rejects(call({}), refused(400, 'Nhóm không hợp lệ'));
  await assert.rejects(call({ groupId: 'abc' }), refused(400, 'Nhóm không hợp lệ'));
  await assert.rejects(call({ groupId: '2', base: undefined }), refused(400, 'Nhóm không hợp lệ'));
  await assert.rejects(call({ groupName: '   ' }), refused(400, 'Nhóm không hợp lệ'));
  await assert.rejects(call({ groupId: '77' }), refused(400));
  await assert.rejects(call({ groupName: 'a'.repeat(51) }), refused(400, 'Tên nhóm tối đa 50 ký tự'));
  await assert.rejects(call({ groupName: 'a\u0007b' }), refused(400, 'Tên nhóm có ký tự lạ'));
  assert.deepEqual(await call({ groupId: '1' }), { changed: false, groupId: '1', groupName: 'Claude' });
  const busy = setup({ claimed: true });
  await assert.rejects(busy.regroup({ profileId: 'p1', groupId: '2', base: '1' }), refused(409, 'Profile đang bận'));
  const none = setup({ makeFails: true });
  await assert.rejects(none.regroup({ profileId: 'p1', groupName: 'X', base: '1' }), refused(502, 'Chưa tạo được nhóm mới'));
  assert.deepEqual([...t.writes, ...t.made, ...busy.writes, ...none.writes], []);
});

/** An editor over a stand-in whose reads can be made to fail after the first one of each call. */
function flaky(t, { name, move, down = () => false, rereadMs = [] }) {
  let reads = 0;
  const ads = {
    async getProfile() {
      if (reads++ && down()) throw new Error('down');
      return structuredClone(t.item);
    },
    async updateProfile(id, fields) { await name?.(id, fields); },
    async moveProfile(id, groupId) { await move?.(id, groupId); },
  };
  const edit = createProfileEditor({ ads, monitor: t.monitor, jobs: { claims: new Map() }, groups: { wanted: (id) => id, id: async (x) => x }, rereadMs });
  return { ...edit, reset: () => (reads = 0) };
}
async function quietly(fn) {
  const was = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = was;
  }
}
const timedOut = () => Object.assign(new AdsCliError('ads update-browser', 'timed out'), { timedOut: true });
const UNSURE = 'Chưa rõ: Làm mới';

test('a move that may have happened and cannot be read is said to be unknown, marked, and read again', () => quietly(async () => {
  const t = setup();
  let up = false;
  const e = flaky(t, {
    down: () => !up, rereadMs: [5, 20],
    move: async (id, groupId) => {
      Object.assign(t.item, { group_id: groupId, group_name: 'GPT' });
      throw new ProfileMoveError('PROFILE_MOVE_UNVERIFIED', 'chưa đọc lại được', { maybeMoved: true });
    },
  });
  await assert.rejects(e.regroup({ profileId: 'p1', groupId: '2', base: '1' }), refused(504, UNSURE));
  assert.deepEqual([t.monitor.profiles[0].unsure, t.monitor.profiles[0].groupId], [{ group: true }, '1']);
  up = true;
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual([t.monitor.profiles[0].unsure, t.monitor.profiles[0].groupId], [undefined, '2']);
}));

test('success unread, a timeout unread, or any failed command unread is unknown: it may have been applied', () => quietly(async () => {
  for (const [name, status, said] of [[undefined, 504, UNSURE], [async () => { throw timedOut(); }, 504, UNSURE], [async () => { throw new AdsCliError('ads update-browser', 'no'); }, 504, UNSURE]]) {
    const t = setup();
    await assert.rejects(flaky(t, { name, down: () => true }).rename({ profileId: 'p1', name: 'Mới', base: 'Cũ' }), refused(status, said));
    assert.equal(t.monitor.profiles[0].name, 'Cũ');
  }
  const t = setup();
  const e = flaky(t, { down: () => true, move: async () => { throw new ProfileMoveError('PROFILE_MOVE_FAILED', 'x'); } });
  await assert.rejects(e.regroup({ profileId: 'p1', groupId: '2', base: '1' }), refused(504, UNSURE));
  const nothingSent = flaky(setup(), { down: () => true, move: async () => { throw new ProfileMoveError('INVALID_GROUP_ID', 'x'); } });
  await assert.rejects(nothingSent.regroup({ profileId: 'p1', groupId: '2', base: '1' }), refused(502, 'Chưa đổi được nhóm'));
}));

test('a write that timed out although AdsPower kept it is a success with what was read back', () => quietly(async () => {
  const t = setup();
  const e = flaky(t, { name: async (id, fields) => { Object.assign(t.item, fields); throw timedOut(); } });
  assert.deepEqual(await e.rename({ profileId: 'p1', name: 'Đã ghi', base: 'Cũ' }), { changed: true, name: 'Đã ghi' });
  assert.equal(t.monitor.profiles[0].name, 'Đã ghi');
}));

test('the move call\'s own refusals are told apart', () => quietly(async () => {
  for (const [code, down, status, said] of [['PROFILE_MOVE_IGNORED', false, 502, 'AdsPower không đổi nhóm'], ['PROFILE_MOVE_IGNORED', true, 502, 'AdsPower không đổi nhóm'], ['PROFILE_NOT_FOUND', true, 404, 'Không thấy profile'], ['PROFILE_MOVE_FAILED', false, 502, 'Chưa đổi được nhóm']]) {
    const t = setup();
    const e = flaky(t, { down: () => down, move: async () => { throw new ProfileMoveError(code, 'x'); } });
    await assert.rejects(e.regroup({ profileId: 'p1', groupId: '2', base: '1' }), refused(status, said));
    assert.equal(t.monitor.profiles[0].groupId, '1', code);
  }
  // Gone between the write and the read.
  const t = setup();
  let reads = 0;
  const edit = createProfileEditor({ ads: { async getProfile() { return reads++ ? null : structuredClone(t.item); }, async updateProfile() {} }, monitor: t.monitor, jobs: { claims: new Map() }, groups: {} });
  await assert.rejects(edit.rename({ profileId: 'p1', name: 'Mới', base: 'Cũ' }), refused(404, 'Không thấy profile'));
}));

test('without a move call nothing is written and no group is made', async () => {
  const t = setup({ noMove: true });
  for (const body of [{ groupId: '2' }, { groupName: 'Mới' }]) await assert.rejects(t.regroup({ profileId: 'p1', base: '1', ...body }), refused(503, 'Chưa chuyển được nhóm'));
  assert.deepEqual([...t.writes, ...t.made], []);
});

test('a job that takes the profile while it is read stops the write', async () => {
  const t = setup();
  const jobs = { claims: new Map() };
  const writes = [];
  const edit = createProfileEditor({
    ads: { async getProfile() { jobs.claims.set('p1', 'j'); return structuredClone(t.item); }, async updateProfile(...a) { writes.push(a); }, async moveProfile(...a) { writes.push(a); } },
    monitor: t.monitor, jobs, groups: { wanted: (id) => id, id: async (x) => x },
  });
  await assert.rejects(edit.rename({ profileId: 'p1', name: 'x', base: 'Cũ' }), refused(409, 'Profile đang bận'));
  await assert.rejects(edit.regroup({ profileId: 'p1', groupId: '2', base: '1' }), refused(409, 'Profile đang bận'));
  assert.deepEqual(writes, []);
});

test('a failed or ignored write: a short sentence, and the log repeats nothing that was sent', async () => {
  const lines = [];
  const was = console.error;
  console.error = (...a) => lines.push(a.join(' '));
  try {
    const t = setup({ fail: true });
    await assert.rejects(t.rename({ profileId: 'p1', name: 'Riêng tư', base: 'Cũ' }), refused(502, 'Chưa lưu được tên'));
    await assert.rejects(t.regroup({ profileId: 'p1', groupId: '2', base: '1' }), refused(502, 'Chưa đổi được nhóm'));
    const deaf = setup({ ignore: true });
    await assert.rejects(deaf.rename({ profileId: 'p1', name: '', base: 'Cũ' }), refused(502, 'Chưa lưu được tên'));
    await assert.rejects(deaf.regroup({ profileId: 'p1', groupId: '0', base: '1' }), refused(502, 'Chưa đổi được nhóm'));
    assert.equal(deaf.monitor.profiles[0].name, 'Cũ');
  } finally {
    console.error = was;
  }
  assert.ok(lines.length >= 2);
  assert.doesNotMatch(lines.join('\n'), new RegExp(`${SECRET}|Riêng tư`));
});

test('every refusal sentence is at most 6 words and holds no inside word', () => {
  const src = ['./profile-edit.js', './profile-access.js'].map((f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n');
  const said = [...src.matchAll(/['`]((?:Chưa|Tên|Nhóm|Profile|Không|Xóa|AdsPower) [^'`\n]*)['`]/g)].map((m) => m[1].replace('${MAX_NAME}', '100'));
  const app = fs.readFileSync(new URL('./public/app.js', import.meta.url), 'utf8');
  said.push('Máy chủ không trả lời', '99 profile chưa chuyển');
  assert.ok(app.includes("new Error('Máy chủ không trả lời')") && app.includes('`${failed.length} profile chưa chuyển`'));
  assert.ok(said.length >= 10, String(said.length));
  for (const s of said) {
    assert.ok(s.split(/\s+/).filter((w) => w !== '***').length <= 6, s);
    assert.doesNotMatch(s, /cổng|retire|dashboard|API/i, s);
  }
});

test('the page offers the edit only where the row shows the profile name, and the server has both routes', () => {
  const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
  assert.match(read('./public/app.js'), /const canRename = \(r\) => Boolean\(r\.p\) && !r\.email;/);
  for (const route of ['/api/profiles/name', '/api/profiles/group']) assert.ok(read('./server.js').includes(route), route);
  assert.match(read('./server.js'), /createProfileEditor\(\{ ads, monitor, jobs, store, groups: actions\.groups, linkName: actions\.linkByName \}\)/);
});

// Owner 2026-12-08: «tên profile mặc định sẽ là tên email được gán vào. hoặc sử dụng email đó để coi là email gán cho profile đó».
test('a name that is an email is written in lower case and that email is linked to the profile', async () => {
  const asked = [];
  const t = setup();
  const edit = createProfileEditor({ ads: { getProfile: async () => structuredClone(t.item), updateProfile: async (id, f) => { t.writes.push([id, f]); Object.assign(t.item, f); } }, monitor: t.monitor, jobs: { claims: new Map() }, store: { byProfile: () => null }, groups: {}, linkName: async (b) => (asked.push(b), { ok: true, text: `Đã gắn ${b.email}` }) });
  const out = await edit.rename({ profileId: 'p1', name: ' Ai@Example.com ', base: 'Cũ' });
  assert.deepEqual(t.writes, [['p1', { name: 'ai@example.com' }]]);
  assert.deepEqual(asked, [{ profileId: 'p1', email: 'ai@example.com' }]);
  assert.deepEqual(out, { changed: true, name: 'ai@example.com', email: { ok: true, text: 'Đã gắn ai@example.com' } });
  // Already named so: nothing written, the link still made. A plain name links nothing.
  asked.length = 0;
  const again = await edit.rename({ profileId: 'p1', name: 'ai@example.com', base: 'ai@example.com' });
  assert.equal(again.changed, false);
  assert.equal(asked.length, 1);
  asked.length = 0;
  await edit.rename({ profileId: 'p1', name: 'Tên thường', base: 'ai@example.com' });
  assert.deepEqual(asked, []);
});

test('a link refused after the rename is said, the name stays written', async () => {
  const t = setup();
  const edit = createProfileEditor({ ads: { getProfile: async () => structuredClone(t.item), updateProfile: async (id, f) => { t.writes.push([id, f]); Object.assign(t.item, f); } }, monitor: t.monitor, jobs: { claims: new Map() }, store: { byProfile: () => null }, groups: {}, linkName: async () => { throw Object.assign(new Error('x'), { status: 409 }); } });
  const out = await edit.rename({ profileId: 'p1', name: 'b@example.com', base: 'Cũ' });
  assert.deepEqual(out, { changed: true, name: 'b@example.com', email: { ok: false, text: 'Chưa gắn được email' } });
});

test('server.js hands the editor the link by name', () => {
  assert.match(fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8'), /linkName: actions\.linkByName/);
});
