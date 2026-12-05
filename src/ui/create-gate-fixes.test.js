// "Tạo profile", what the independent grader found 2026-12-04: no orphan group, a group name checked here, a missing
// Chrome version refused before any mailbox, short sentences. Fake AdsPower and email system.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActions } from './actions.js';
import { cleanGroupName } from './group-name.js';
import { forgetSecrets } from './error-reply.js';
import { KernelVersionError } from '../browser/adspower/index.js';

const dirs = [];
test.after(() => { dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })); forgetSecrets(); });

function setup({ proxies = ['1', '2', '3'], downloaded = true, limit = null, groupFails = false, createFails = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-fix-'));
  dirs.push(dir);
  const file = path.join(dir, 'plan.json');
  const t = { groups: [], made: [], mail: 0, jobs: [], accounts: [], rows: [] };
  let n = 0;
  let toFail = groupFails === true ? Infinity : Number(groupFails);
  let toBreak = createFails;
  const store = {
    find: (e) => t.accounts.find((a) => a.email === String(e).toLowerCase()) ?? null,
    all: () => t.accounts, removed: () => [], byProfile: () => null, settings: { proxyLimit: 1 }, link: () => {},
    add: (list) => { const added = list.map((email) => ({ email, profileId: null, proxyId: null })); t.accounts.push(...added); return { added, existing: [], invalid: [] }; },
  };
  t.monitor = { profiles: limit == null ? [] : Array.from({ length: limit }, (_, i) => ({ id: `x${i}`, no: String(i), name: `x${i}`, proxy: {} })), raw: [], groups: [{ id: '5', name: 'Claude' }], openIds: new Set(), profile: () => null, tick: async () => {}, publish: () => {}, emailFor: () => '' };
  const ads = {
    cfg: { testProxyIds: [] }, call: async (cmd) => ({ list: cmd === 'get-proxy-list' ? proxies.map((id) => ({ proxy_id: id, type: 'http', host: `h${id}`, port: '1' })) : [] }),
    proxyCountries: async () => new Map(proxies.map((id) => [id, { country: 'VN' }])), listProfiles: async () => [],
    createGroup: async (name) => { if (toFail-- > 0) throw new Error('AdsPower: lỗi'); t.groups.push(name); return { group_id: '900', created: true }; },
    createProfile: async (body) => { if (toBreak-- > 0) throw new Error('chuyện nội bộ'); t.made.push(body); n++; return { profile_id: `n${n}`, profile_no: String(n) }; },
    updateProfile: async () => ({}), deleteFreshProfiles: async () => {}, getActive: async () => ({ active: false }),
    getKernelSettings: () => ({ versions: [{ version: '155', weight: 1 }, { version: '156', weight: 0 }] }),
    assertChromeKernelDownloaded: async (v) => { if (!downloaded) throw new KernelVersionError('not downloaded', { code: 'NOT_DOWNLOADED', version: v }); },
  };
  t.actions = createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */,
    ads, proxyBook: false, listMailboxes: async () => null, listDomains: async () => ({ roots: [] }),
    makeMailboxes: async (count) => { t.mail++; return { emails: Array.from({ length: count }, (_, i) => `m${i}@x.org`) }; },
    state: { gate: {} }, persist: () => {}, store, needsMeasured: false, limitFile: file, monitor: t.monitor,
    jobs: { create: (job) => { t.jobs.push(job); return { id: t.jobs.length }; }, claims: new Map() },
    runGate: async () => ({ ok: true, passed: 1, total: 1, fails: [], reported: [], identity: null, score: null }),
  });
  // proxyBook on is needed to make a group; the picks stay the plain ones.
  t.book = () => createActions({ reachOf: async () => ({ ok: true, ms: 1 }) /* never a real proxy */,
    ads: { ...ads, pickFreeProxies: async () => [{ proxyId: proxies[n], country: 'VN' }], releaseProxies: () => {}, listProxies: async () => proxies.map((id) => ({ proxyId: id, type: 'http', country: 'VN', usedBy: 0, tags: [], test: false })) },
    proxyBook: true, listMailboxes: async () => null, state: { gate: {} }, persist: () => {}, store, needsMeasured: false, limitFile: file, monitor: t.monitor,
    jobs: { create: (job) => { t.jobs.push(job); return { id: t.jobs.length }; }, claims: new Map() },
    runGate: async () => ({ ok: true, passed: 1, total: 1, fails: [], reported: [], identity: null, score: null }),
  });
  t.run = () => t.jobs.at(-1).run({ job: { id: 1 }, update: (...a) => t.rows.push(a), log: () => {}, checkCancel: () => {} });
  return t;
}

test('a new group is made once, only when a profile is about to be created; a known name is that group', async () => {
  const t = setup();
  const actions = t.book();
  await actions.quickCreate({ mode: 'count', count: 2, groupName: '  Khách mới ' });
  assert.deepEqual(t.groups, [], 'accepted, nothing made yet');
  await t.run();
  assert.deepEqual([t.groups, t.made.map((b) => b.group_id)], [['Khách mới'], ['900', '900']]);
  const known = setup();
  await known.book().quickCreate({ mode: 'count', count: 1, groupName: 'claude' });
  await known.run();
  assert.deepEqual([known.groups, known.made[0].group_id], [[], '5']);
});

test('a refused request makes no group', async () => {
  const full = setup({ limit: 3 });
  fs.writeFileSync(path.join(dirs.at(-1), 'plan.json'), JSON.stringify({ limit: 3 }));
  await assert.rejects(async () => full.book().quickCreate({ mode: 'count', count: 99, groupName: 'Mới' }));
  await assert.rejects(async () => full.book().quickCreate({ mode: 'count', count: 1, groupName: 'Mới', tabs: ['ftp://x'] }));
  assert.deepEqual([full.groups, full.jobs.length], [[], 0]);
});

test('group name: checked here before AdsPower sees it', async () => {
  assert.equal(cleanGroupName('  A '), 'A');
  assert.throws(() => cleanGroupName('a'.repeat(51)), /tối đa 50/);
  assert.throws(() => cleanGroupName('a\nb'), /ký tự lạ/);
  assert.throws(() => cleanGroupName({}), /không hợp lệ/);
  const t = setup();
  await assert.rejects(async () => t.book().quickCreate({ mode: 'count', count: 1, groupName: 'a'.repeat(51) }), /tối đa 50/);
  assert.deepEqual([t.groups, t.jobs.length], [[], 0]);
});

test('a group that cannot be made fails the rows in a short sentence, and no profile is created', async () => {
  const t = setup({ groupFails: true });
  await t.book().quickCreate({ mode: 'count', count: 1, groupName: 'Mới' });
  await t.run();
  assert.deepEqual([t.made, t.rows.at(-1)[1], t.rows.at(-1)[2]], [[], 'error', 'Chưa tạo được nhóm mới']);
});

test('a Chrome version not downloaded refuses before any mailbox exists', async () => {
  const t = setup({ downloaded: false });
  await assert.rejects(t.actions.quickCreate({ mode: 'count', count: 1, newEmail: {} }), (e) => e.status === 400 && e.message === 'Chưa tải Chrome 155');
  assert.deepEqual([t.mail, t.jobs.length, t.accounts], [0, 0, []]);
});

test('fewer proxy picks than profiles: the rest are picked automatically', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'count', count: 3, proxyIds: ['3'] });
  await t.run();
  assert.deepEqual(t.made.map((b) => b.proxyid), ['3', '1', '2']);
});

test('the same email pasted twice makes one profile; the second row says so', async () => {
  const t = setup();
  await t.actions.quickCreate({ mode: 'email', emails: ['a@x.org', 'A@X.org'] });
  await t.run();
  assert.equal(t.made.length, 1);
  assert.ok(t.rows.some((r) => r[1] === 'skipped' && r[2] === 'trùng — bỏ'));
});

// ---- two runs, one new group (2026-12-04) --------------------------------------------------------------------------

const runAt = (t, i, notes = []) => t.jobs[i].run({ job: { id: i + 1 }, update: (...a) => t.rows.push(a), info: (k, f) => notes.push([k, f]), log: () => {}, checkCancel: () => {} });

test('two runs asking for the same new group name make one group; the later run uses it', async () => {
  const t = setup();
  const actions = t.book();
  await actions.quickCreate({ mode: 'count', count: 1, groupName: 'Khách mới' });
  await actions.quickCreate({ mode: 'count', count: 1, groupName: 'khách MỚI' });
  await Promise.all([runAt(t, 0), runAt(t, 1)]);
  assert.deepEqual([t.groups.length, t.made.map((b) => b.group_id)], [1, ['900', '900']]);
});

test('the later run reuses it even when the group list has not caught up', async () => {
  const t = setup();
  const actions = t.book();
  await actions.quickCreate({ mode: 'count', count: 1, groupName: 'Mới' });
  await actions.quickCreate({ mode: 'count', count: 1, groupName: 'Mới' });
  await runAt(t, 0);
  t.monitor.groups = [{ id: '5', name: 'Claude' }]; // a list read that started before the group was made
  await runAt(t, 1);
  assert.deepEqual([t.groups.length, t.made.map((b) => b.group_id)], [1, ['900', '900']]);
});

test('a failed group creation does not poison the name: the next run makes it', async () => {
  const t = setup({ groupFails: 1 });
  const actions = t.book();
  await actions.quickCreate({ mode: 'count', count: 1, groupName: 'Mới' });
  await actions.quickCreate({ mode: 'count', count: 1, groupName: 'Mới' });
  const was = console.error;
  console.error = () => {};
  try {
    await Promise.all([runAt(t, 0), runAt(t, 1)]);
  } finally {
    console.error = was;
  }
  assert.deepEqual([t.groups, t.made.map((b) => b.group_id)], [['Mới'], ['900']]);
});

test('a group made for a run in which every row failed: each row says it was made', async () => {
  const quiet = async (fn) => {
    const was = console.error;
    console.error = () => {};
    try { await fn(); } finally { console.error = was; }
  };
  const all = setup({ createFails: 2 });
  await all.book().quickCreate({ mode: 'count', count: 2, groupName: 'Mới' });
  const notes = [];
  await quiet(() => runAt(all, 0, notes));
  assert.deepEqual(notes.filter((n) => n[1].note).map((n) => n[1].note), ['Nhóm đã tạo', 'Nhóm đã tạo']);
  const some = setup({ createFails: 1 });
  await some.book().quickCreate({ mode: 'count', count: 2, groupName: 'Mới' });
  const none = [];
  await quiet(() => runAt(some, 0, none));
  assert.deepEqual(none.filter((n) => n[1].note), [], 'one row got a profile into it');
  const known = setup({ createFails: 1 });
  await known.book().quickCreate({ mode: 'count', count: 1, groupName: 'Claude' });
  const old = [];
  await quiet(() => runAt(known, 0, old));
  assert.deepEqual(old.filter((n) => n[1].note), [], 'a group that was already there');
});

// ---- every sentence actions.js can send to the page -------------------------------------------------------------

/**
 * Every string and template literal of a source file, comments and regular expressions skipped. In a template each
 * ${…} stands as the one word "X" (its own literals are listed apart). Literals inside a call that only writes the
 * server log are left out.
 */
function literals(src) {
  const LOG_CALLS = /^(?:serverNote|proxyLog|logDetail|console\.(?:warn|error|log))$/;
  const out = [];
  let i = 0;
  let last = ''; // the last significant token, to tell "/" of a regex from a division
  const line = () => src.slice(0, i).split('\n').length;
  function string(quote) {
    const at = line();
    let text = '';
    for (i++; src[i] !== quote; i++) {
      assert.ok(i < src.length, `unterminated string at line ${at}`);
      if (src[i] === '\\') text += src[++i];
      else if (quote === '`' && src[i] === '$' && src[i + 1] === '{') {
        i += 2;
        last = '{';
        code('}', false); // its own literals are listed apart
        text += 'X';
      } else text += src[i];
    }
    i++;
    return { text, at };
  }
  function regex() {
    let set = false;
    for (i++; set || src[i] !== '/'; i++) {
      if (src[i] === '\\') i++;
      else if (src[i] === '[') set = true;
      else if (src[i] === ']') set = false;
    }
    i++;
    while (/[a-z]/.test(src[i] ?? '')) i++;
  }
  /** Reads code up to the unmatched `end`. logged: inside a server-log call. */
  function code(end, logged) {
    const open = [];
    while (i < src.length) {
      const c = src[i];
      if (!open.length && c === end) return;
      if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) i = src.length; continue; }
      if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 2; continue; }
      if (c === "'" || c === '"' || c === '`') {
        const found = string(c);
        if (!logged && !open.some((o) => o.logged)) out.push(found);
        last = 'x';
        continue;
      }
      if (c === '/' && (last === '' || /^(?:[(,=:[!&|?{};+\-*%<>~^]|return)$/.test(last))) { regex(); last = 'x'; continue; }
      const word = /^[A-Za-z_$][\w$]*(?:\.[\w$]+)*/.exec(src.slice(i, i + 80))?.[0];
      if (word) { i += word.length; last = word; continue; }
      if ('([{'.includes(c)) open.push({ logged: c === '(' && LOG_CALLS.test(last) });
      else if (')]}'.includes(c)) open.pop();
      if (!/\s/.test(c)) last = c;
      i++;
    }
  }
  code(null, false);
  return out;
}

/** The parts a composed line is read in, and the words of one part. */
const partsOf = (text) => text.split(/\s·\s|\.(?:\s+|$)|\n/);
const wordsOf = (part) => part.split(/\s+/).filter((w) => /[\p{L}\p{N}@]/u.test(w));
const INSIDE = /\bretire\b|cổng kiểm|profile tạm|\bUA\b|platformVersion/i;
// Not read by a person on the dashboard. Keep this list short.
const ALLOWED = [
  /^Retire |^Not |^no writeClientHints$/, // English texts of the back end, only compared against
];

test('every sentence in actions.js that can reach the page: at most 6 words a part, no inside word', () => {
  const read = (f) => literals(fs.readFileSync(new URL(f, import.meta.url), 'utf8')).map((x) => ({ ...x, at: `${f}:${x.at}` }));
  const own = read('./actions.js');
  assert.ok(own.length > 300 && own.some((x) => x.text === 'Chưa tạo được nhóm mới'), `the scan sees the file (${own.length})`);
  const bad = [];
  // host-needs.js writes a row of actions.js too.
  for (const { text, at } of [...own, ...read('./host-needs.js')]) {
    if (ALLOWED.some((a) => a.test(text)) || !/\s/.test(text.trim()) || text.startsWith('../')) continue;
    for (const part of partsOf(text)) if (wordsOf(part).length > 6) bad.push(`${at}: ${part}`);
    if (INSIDE.test(text)) bad.push(`${at}: inside word: ${text}`);
  }
  assert.deepEqual(bad, []);
});

test('the scan itself: it finds a long part, an inside word, a nested literal, and skips comments, regexes and logs', () => {
  const found = literals(`// 'a comment b c d e f g h'
    const r = /it's [/'] x/g; serverNote(\`log only ${'$'}{x} 'quoted'\`); const y = a / 2;
    ctx.log(\`một ${'$'}{n} ${'$'}{on ? ' hai ba' : ''} bốn\`);`).map((x) => x.text);
  assert.deepEqual(found, [' hai ba', '', 'một X X bốn']);
  assert.deepEqual(partsOf('Một hai. Ba · bốn năm.').filter(Boolean), ['Một hai', 'Ba', 'bốn năm']);
});

test('the counted titles stay within 6 words once their number is spelled out; an error never lends its text', () => {
  const src = fs.readFileSync(new URL('./actions.js', import.meta.url), 'utf8');
  for (const text of ['Khôi phục mới 12 tài khoản', 'Khôi phục từ thùng rác', 'Gia hạn thùng rác', 'Tạo profile', 'Nạp 12 bản lưu (TEST)']) assert.ok(wordsOf(text).length <= 6, text);
  const shown = literals(src).map((x) => x.text).join('\n');
  assert.doesNotMatch(shown, /AdsPower báo|đừng dùng|KHÔNG xóa được/);
  assert.doesNotMatch(src, /(?:ctx\.(?:log|update)|new (?:HttpError|RowError|Error))\([^;\n]*\$\{[^}]*(?:\.message|\.error\b|\.fails\b(?!\.length))/);
});

test('an error nobody wrote for the page: one fixed sentence on the row, the text to the log only', async () => {
  const t = setup({ createFails: 1 });
  await t.actions.quickCreate({ mode: 'count', count: 1 });
  const logged = [];
  const was = console.error;
  console.error = (x) => logged.push(String(x));
  try {
    await t.run();
  } finally {
    console.error = was;
  }
  assert.equal(t.rows.at(-1)[2], 'Lỗi. Xem log máy chủ');
  assert.doesNotMatch(JSON.stringify(t.rows), /nội bộ/);
  assert.match(logged.join('\n'), /nội bộ/);
});
