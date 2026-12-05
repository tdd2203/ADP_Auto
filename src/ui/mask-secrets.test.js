// No proxy password leaves the server: by the shape of the text around it, and by its value wherever it stands. Every
// answer and event goes through wire.js. Invented logins only. Remove the mask and these go red.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { maskProxyText, maskLogins, learnSecrets, forgetSecrets, scrub } from './error-reply.js';
import { sendJson } from './wire.js';
import { Hub } from './hub.js';
import { Monitor } from './monitor.js';
import { JobManager } from './jobs.js';
import { readSecretsFirst } from './accounts.js';

const PW = 'S3cretPw-xy77';
test.beforeEach(() => forgetSecrets());

const SHAPES = [
  `socks5://john:${PW}@proxy.example.net:1080`,
  `john:${PW}@proxy.example.net:1080`,
  `john:${PW}@proxy.example.net`,
  `john:${PW}@203.0.113.9`,
  `203.0.113.9:8080@john.doe:${PW}`,
  `proxy.example.net:8080:john:${PW}`,
  `john:${PW}:proxy.example.net:8080`,
  `john:${PW}:203.0.113.9:8080`,
  `203.0.113.9 8080 john ${PW}`,
  `203.0.113.9\t8080\tjohn\t${PW}`,
  `proxy.example.net,8080,john,${PW}`,
  `proxy.example.net; 8080; john; ${PW}`,
  `203.0.113.9:8080 john ${PW}`,
  `203.0.113.9:8080 john:${PW}`,
  `john ${PW} 203.0.113.9 8080`,
  `pass: ${PW}`,
  `Password = ${PW}`,
  `pwd=${PW}`,
  `proxy_password:${PW}`,
  `mật khẩu: ${PW}`,
  `Mật khẩu: ${PW}`.normalize('NFD'),
  `mk: ${PW}`,
];

test('every shape of a proxy login loses its password, once and for all', () => {
  for (const text of SHAPES) {
    const out = maskProxyText(`Khách A\n${text}\nghi thêm`);
    assert.doesNotMatch(out, new RegExp(PW), JSON.stringify(text));
    assert.match(out, /^Khách A\n[\s\S]*\nghi thêm$/, `other lines kept: ${JSON.stringify(text)}`);
    assert.equal(maskProxyText(out), out, `masking twice changes nothing: ${JSON.stringify(text)}`);
  }
});

test('ordinary text is left alone', () => {
  for (const text of ['Bắt đầu 12:30:45 xong', '2026-12-03T17:22:39+07:00', 'email a@b.com', 'mailto:a@b.com', 'proxy #7 VN · 203.0.113.1:8080', 'Nhà 5 203.0.113.1:80', 'https://claude.ai/login', 'bypass proxy']) {
    assert.equal(maskProxyText(text), text);
  }
});

test('by value: a password the server has seen goes wherever it stands, in any field', () => {
  learnSecrets({ list: [{ proxy_id: '1', password: PW }], more: [{ user_proxy_config: { proxy_password: 'Khac-9981' }, fakey: 'JBSWY3DPEHPK3PXP', password: '' }] });
  const out = scrub({ name: `Shop ${PW}`, group: 'Khac-9981', tags: [`t-${PW}`], bin: [{ name: `x JBSWY3DPEHPK3PXP y` }], n: 7, ok: true, none: null });
  assert.deepEqual(out, { name: 'Shop ***', group: '***', tags: ['t-***'], bin: [{ name: 'x *** y' }], n: 7, ok: true, none: null });
  assert.equal(maskLogins(`lỗi ${PW} ở dòng`), 'lỗi *** ở dòng');
});

function server() {
  const remark = `ghi\n203.0.113.9 8080 john ${PW}`;
  const raw = [
    { profile_id: 'p1', profile_no: '1', name: `A ${PW}`, remark, group_name: 'G Khac-9981', profile_tags: [{ tag_name: `tag-${PW}` }], user_proxy_config: { proxy_password: PW } },
    { profile_id: 'p2', profile_no: '2', name: 'b', remark: 'chỉ có Khac-9981 trong chữ', user_proxy_config: {} },
  ];
  const ads = {
    cfg: { port: 1, testProxyIds: [] },
    status: async () => true,
    call: async (cmd) => (cmd === 'get-proxy-list' ? { list: [{ proxy_id: '9', type: 'http', host: 'h', port: '1', password: 'Khac-9981' }] } : { list: [] }),
    listProfiles: async () => raw,
    listGroups: async () => [{ group_id: '1', group_name: 'G Khac-9981' }],
  };
  const hub = new Hub();
  const state = { jobs: [], login: {}, gate: {}, scores: [], fidelity: {}, emails: {}, opens: {} };
  const jobs = new JobManager({ hub, state, persist() {} });
  const monitor = new Monitor({ ads, hub, state });
  monitor.jobs = jobs;
  return { hub, monitor, jobs, state };
}
const LEAK = new RegExp(`${PW}|Khac-9981`);

test('/api/snapshot: a snapshot sent as JSON holds no password, in remark, name, group or tag', async () => {
  const t = server();
  await t.monitor.tick({ full: true });
  let body = '';
  sendJson({ writeHead() {}, end: (x) => (body = x) }, 200, { snapshot: t.monitor.snapshot() });
  assert.match(body, /\*\*\*/);
  assert.doesNotMatch(body, LEAK);
});

test('/api/events: hello, snapshot, job and log frames hold no password', async () => {
  const t = server();
  const frames = [];
  let close = () => {};
  const req = { on: (e, fn) => { close = fn; } };
  t.hub.add(req, { writeHead() {}, write: (x) => frames.push(x) }, null);
  await t.monitor.tick({ full: true });
  t.hub.write([...t.hub.clients][0], 'hello', { snapshot: t.monitor.snapshot() });
  const job = t.jobs.create({ kind: 'x', lane: 'quick', title: `Việc ${PW}`, items: [{ key: 'a', label: `dòng Khac-9981` }], run: async (ctx) => { ctx.log(`ghi chú: john:${PW}@h.example.com`, { key: 'a' }); ctx.update('a', 'done', `xong ${PW}`); ctx.info('a', { name: PW }); } });
  await new Promise((r) => setTimeout(r, 20));
  const all = frames.join('');
  assert.ok(frames.some((f) => f.startsWith('event: log')) && frames.some((f) => f.startsWith('event: job')) && frames.some((f) => f.startsWith('event: snapshot')));
  assert.doesNotMatch(all, LEAK);
  assert.doesNotMatch(JSON.stringify([job.items.map((i) => i.detail), job.log]), LEAK, 'nor does the kept history of a job line');
  close(); // stops the ping timer
});

test('the server sends through wire.js and nothing else writes JSON or frames', () => {
  const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
  assert.match(read('./server.js'), /import \{ sendJson \} from '\.\/wire\.js'/);
  assert.doesNotMatch(read('./server.js'), /JSON\.stringify|function sendJson/);
  assert.match(read('./hub.js'), /res\.write\(sseFrame\(event, data\)\)/);
});

test('the page shows a link of a remark as its site only; the editor keeps the whole text', () => {
  const app = fs.readFileSync(new URL('./public/app.js', import.meta.url), 'utf8');
  const line = app.slice(app.indexOf('const noLinks ='), app.indexOf('\n', app.indexOf('const noLinks =')));
  const noLinks = new Function(`${line}\nreturn noLinks;`)();
  assert.equal(noLinks('hộp https://mail.example.org/emailservice/share?id=SECRET_x-9 nhé'), 'hộp mail.example.org… nhé');
  assert.doesNotMatch(noLinks('www.example.org/a/b'), /\/a\/b/);
  assert.equal(noLinks('không có link'), 'không có link');
  assert.match(app, /input\.value = RMK\.base;/);
});

// ---- the shapes the last grading round found leaking (2026-12-04) ----------------------------------------------------

const MORE = [
  `pwd ${PW}`,
  `mk ${PW}`,
  `Mật khẩu ${PW}`,
  `mật khẩu là ${PW}`,
  `Mật khẩu mới là ${PW}`,
  `pass ${PW} nhé`,
  `tk a / mk ${PW}`,
  `Mật khẩu ${PW}`.normalize('NFD'),
  `mật khẩu là ${PW}`.normalize('NFD'),
  `Tài khoản a / Mật khẩu ${PW}`.normalize('NFD'),
  `pass： ${PW}`,
  `mật khẩu：${PW}`,
  `203.0.113.9：8080：john：${PW}`,
  `john：${PW}@proxy.example.net：8080`,
  `john:${PW}@[2001:db8::1]:8080`,
  `john:${PW}@[2001:db8:1:2::1]:8080`,
  `socks5://john:${PW}@[2001:db8::1]:8080`,
  `[2001:db8::1]:8080:john:${PW}`,
  `[2001:db8::1] 8080 john ${PW}`,
  `john ${PW} [2001:db8::1] 8080`,
];

test('bare labels, a full-width colon and an IPv6 host lose the password, once and for all', () => {
  for (const text of MORE) {
    const out = maskProxyText(`Khách A\n${text}\nghi thêm`);
    assert.doesNotMatch(out, new RegExp(PW), JSON.stringify(text));
    assert.match(out, /^Khách A\n[\s\S]*\nghi thêm$/, `other lines kept: ${JSON.stringify(text)}`);
    assert.equal(maskProxyText(out), out, `masking twice changes nothing: ${JSON.stringify(text)}`);
  }
});

test('a password of plain letters: after "pwd" / "mk" / "là" at the end of a line, or next to an account', () => {
  for (const text of ['pwd hunterabc', 'mk hunterabc', 'mật khẩu là hunterabc', 'tk a / mk hunterabc nhé', 'user: a | pass hunterabc']) {
    const out = maskProxyText(text);
    assert.doesNotMatch(out, /hunterabc/, text);
    assert.equal(maskProxyText(out), out, text);
  }
});

test('two proxies on one line: both lose their login', () => {
  const [a, b] = ['Pw-one-111', 'Pw-two-222'];
  for (const text of [
    `203.0.113.1 80 john ${a}; 203.0.113.2 81 mary ${b}`,
    `h1.example.com 80 john ${a};h2.example.com 81 mary ${b}`,
    `203.0.113.1 80 john ${a} | 203.0.113.2 81 mary ${b}`,
    `203.0.113.1 80 john ${a}, 203.0.113.2 81 mary ${b}`,
    `203.0.113.1,80,john,${a}; 203.0.113.2,81,mary,${b}`,
    `john ${a} 203.0.113.1 80; mary ${b} 203.0.113.2 81`,
    `203.0.113.1 80 john ${a} 203.0.113.2 81 mary ${b}`,
    `[2001:db8::1] 80 john ${a}; [2001:db8::2] 81 mary ${b}`,
  ]) {
    const out = maskProxyText(text);
    assert.doesNotMatch(out, new RegExp(`${a}|${b}`), text);
    assert.equal(maskProxyText(out), out, text);
  }
});

test('ordinary sentences that name a password are left alone', () => {
  for (const text of [
    'mật khẩu đã đổi hôm qua', 'mật khẩu đã đổi hôm qua'.normalize('NFD'), 'pass qua bước kiểm tra', 'bypass proxy', 'bypass 2026abc',
    'mật khẩu sai', 'Đổi mật khẩu proxy', 'mk đã gửi', 'mật khẩu là gì', 'đổi pass 2026-12-03', 'pass lúc 12:30', 'tk khách / mk chưa có',
    'user must pass checks', 'Ghi chú： gọi lại', 'proxy #7 · [2001:db8::1]:8080', '203.0.113.1:80; 203.0.113.2:81', 'a.example.com 80, b.example.com 81',
    'compass Abc123', 'Mật khẩu: ***', 'pwd ***',
  ]) {
    assert.equal(maskProxyText(text), text, text);
  }
});

test('by value: the URL-encoded and JSON-escaped forms of a known password go too', () => {
  const odd = 'p@ss "w/ord\\9';
  learnSecrets({ password: odd });
  const text = `url ${encodeURIComponent(odd)} json ${JSON.stringify({ x: odd })} plain ${odd}`;
  const out = maskProxyText(text);
  assert.equal(out, 'url *** json {"x":"***"} plain ***');
});

test('by value: 6 or more characters go anywhere, 4 or 5 only in a line shaped like a proxy', () => {
  learnSecrets([{ password: 'blue' }, { password: 'green5' }, { password: 'abc' }]);
  assert.equal(maskProxyText('blue sky, green5 hill'), 'blue sky, *** hill');
  assert.equal(maskProxyText('blue sky\nproxy 203.0.113.1:80 blue\nfoo blue@h.example.com\nabc 203.0.113.1:80'),
    'blue sky\nproxy 203.0.113.1:80 ***\nfoo ***@h.example.com\nabc 203.0.113.1:80');
  assert.equal(maskProxyText('x blue', ['blue']), 'x blue', 'a password handed in follows the same rule');
});

test('server start: the saved proxies are read before an /api answer, and a dead AdsPower holds it only so long', async () => {
  const ads = { cfg: { testProxyIds: [] }, call: async () => { await new Promise((r) => setTimeout(r, 20)); return { list: [{ proxy_id: '1', password: PW }] }; } };
  await readSecretsFirst(ads)();
  assert.equal(maskProxyText(`x ${PW}`), 'x ***');
  const began = Date.now();
  await readSecretsFirst({}, { ms: 40, read: () => new Promise(() => {}) })();
  assert.ok(Date.now() - began < 2000);
  const was = console.error;
  console.error = () => {};
  try {
    await readSecretsFirst({}, { read: async () => { throw new Error('down'); } })();
  } finally {
    console.error = was;
  }
  const server = fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8');
  assert.match(server, /const secretsKnown = readSecretsFirst\(ads\);/);
  assert.match(server, /if \(!tokenOk\(req, url\)\)[^\n]*\n\s+await secretsKnown\(\);\n[^\n]*\n\s+return await api\(req, res, url\);/);
});

test('by value: small-hex percent forms and the query form with "+" go too', () => {
  const odd = 'Zz 9/q+k?=w!';
  learnSecrets({ proxy_password: odd });
  const upper = encodeURIComponent(odd);
  const query = new URLSearchParams({ p: odd }).toString().slice(2);
  const small = (s) => s.replace(/%[0-9A-F]{2}/g, (x) => x.toLowerCase());
  assert.ok(query.includes('+') && small(upper).includes('%2f'));
  for (const form of [upper, small(upper), query, small(query)]) assert.equal(maskProxyText(`a ${form} b`), 'a *** b', form);
});

test('a bracket around a labelled password keeps its ")"; a ")" of the password itself is not left out', () => {
  const cases = [
    ['ghi chú (mk Abc12345) xong', 'ghi chú (mk ***) xong'],
    ['(mk: Abc12345)', '(mk: ***)'],
    ['(pass=Abc12345).', '(pass=***).'],
    ['(mật khẩu là Abc12345), rồi', '(mật khẩu là ***), rồi'],
    ['(tk an / mk abcdef)', '(tk an / mk ***)'],
    ['mk Abc12345)', 'mk ***'],
    ['(mk Ab1(c)', '(mk ***'],
    ['(ghi) mk Abc12345)', '(ghi) mk ***'],
  ];
  for (const [text, out] of cases) {
    assert.equal(maskProxyText(text), out, text);
    assert.equal(maskProxyText(out), out, `twice: ${text}`);
  }
});
