#!/usr/bin/env node
// UI v27: the create click and the progress popup (job G) and an email typed as the name of "Tạo nhanh" (job C), in a real headless
// Chrome against a fake server with a SLOW job (2 s mailbox step, 1 s steps). Fakes only (example.org); "Tạo profile" is pressed
// only against the fake.   node scripts/ui-create-live.browser.mjs        exit 0 pass, 1 fail, 2 no Chrome
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PUB = process.env.UI_PUBLIC ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'public');
const CHROME = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome'].find((p) => p && fs.existsSync(p));
if (!CHROME) { console.log('SKIP: no Chrome on this machine'); process.exit(2); }
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKEN = 'tok-live';
const GROUPS = [{ id: '11', name: 'Claude' }, { id: '12', name: 'Khách hàng A' }, { id: '13', name: 'Khách hàng B' }];
const NAMES = ['an', 'binh', 'chi', 'dung', 'giang', 'hoa', 'khanh', 'lan', 'minh', 'nam', 'phuong', 'quang'];
const profiles = NAMES.map((n, i) => ({ id: `p${i}`, no: 7 + i, name: `${n}.nguyen@example.com`, remark: '', groupId: '11', groupName: 'Claude', ip: '', country: 'VN', lastOpen: null, created: Date.now(),
  proxy: { soft: 'other', type: 'http', host: `198.51.100.${i}`, port: '8080', auth: true }, tags: [], isTest: false, email: `${n}.nguyen@example.com`, linked: true, login: {}, gate: null, score: null }));
const book = Array.from({ length: 16 }, (_, i) => ({ proxyId: String(i + 1), name: i === 1 ? 'Văn phòng Hà Nội' : i === 2 ? '#3' : '', type: i % 4 === 2 ? 'socks5' : 'http', host: `pw${180 + i}.example.org`, port: '8080', country: 'VN',
  exitIp: i === 3 ? null : `203.0.113.${60 + i}`, tags: i === 1 ? ['mobile'] : i === 4 ? ['dự phòng'] : [], appTags: [], profiles: [], usedBy: i === 15 ? 1 : 0, test: false }));
const boxes = Array.from({ length: 24 }, (_, i) => ({ email: `hopthu${String(i + 1).padStart(2, '0')}@example.com`, inVault: i > 21, tag: i % 3 === 0 ? 'bán hàng' : i % 3 === 1 ? 'dự phòng' : '' }));
boxes[23].email = 'nguyen.thi.minh.khai.2024@example.com'; // a long one: never cut
let mode = 'new'; // 'new' = a server that reports steps; 'old' = one that does not; 'refuse' = the click is refused
let postDelay = 0;
const sse = new Set();
const send_ = (type, data) => { for (const c of sse) c.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); };
const BOXES = [{ email: 'hana@example.org', inVault: false, tag: '' }];
const posted = [];
const snapshot = () => ({ api: { ok: true, up: true, port: 50325 }, profiles, groups: GROUPS, openIds: [], busy: {}, profilesAt: Date.now() });
const vault = () => ({ accounts: profiles.map((p) => ({ email: p.email, status: 'active', profile: { id: p.id, no: p.no, name: p.name }, isTest: false })), unlinked: [],
  proxies: book.map((p) => ({ id: p.proxyId, type: p.type, host: p.host, port: p.port, test: false, used: p.usedBy, accounts: [], others: [], users: [], removed: [], needsChange: false })),
  proxyLimit: 1, limit: 200, used: 12, limitStated: 200, limitSource: 'default', limitMax: 10000, mail: { configured: true, mailboxes: 1 }, warnDays: 5 });
const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/views.js': 'views.js', '/sheet.js': 'sheet.js', '/style.css': 'style.css' };
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
let server = null; let chrome = null; let ws = null; let dir = null;
function cleanup() {
  try { ws?.close(); } catch {}
  try { chrome?.kill('SIGKILL'); } catch {}
  for (const c of sse) try { c.end(); } catch {}
  try { server?.close(); } catch {}
  try { if (dir) fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
const limit = setTimeout(() => { console.error('FAIL: over 150 s'); cleanup(); process.exit(1); }, 150_000);
const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };

// The fake job. New server: prepare, mail 2 s, rows adopted, then proxy / create / gate / after / save 1 s each. Old server: no phases.
let jobSeq = 0;
function runFakeJob(body) {
  const id = `j${++jobSeq}`;
  const email = body.name?.includes('@') ? body.name : 'new.one@example.org';
  const job = { id, kind: 'create', lane: 'long', title: 'Đang chuẩn bị', status: 'running', createdAt: Date.now(), startedAt: Date.now(), endedAt: null, items: [{ key: 'prep:0', label: '', status: 'pending', detail: '' }], error: null, result: null, cancelRequested: false, logCount: 0, ...(mode === 'new' ? { phase: 'prepare', mail: true } : {}) };
  const emit = () => send_('job', job);
  const row = () => job.items[0];
  (async () => {
    emit();
    if (mode === 'new') {
      await sleep(500); job.phase = 'mail'; emit();
      await sleep(2000);
      await sleep(300);
      job.title = `Tạo profile · ${email}`; job.items = [{ key: email, label: email, status: 'pending', detail: '' }]; job.phase = 'rows'; emit();
      for (const [phase, status] of [['proxy', 'working'], ['create', 'working'], ['gate', 'checking'], ['after', 'working'], ['save', 'working']]) {
        Object.assign(row(), { status, startedAt: row().startedAt ?? Date.now(), info: { ...row().info, phase, ...(phase === 'create' ? { no: '77' } : {}) } }); emit();
        await sleep(1000);
      }
    } else {
      await sleep(300);
      job.title = `Tạo profile · ${email}`; job.items = [{ key: email, label: email, status: 'working', detail: '', startedAt: Date.now(), info: { proxy: { id: '1', country: 'VN', testing: true } } }]; emit();
      await sleep(1000); Object.assign(row(), { info: { no: '77', proxy: { id: '1', country: 'VN', ms: 12 } } }); emit();
      await sleep(1000);
    }
    Object.assign(row(), { status: 'done', endedAt: Date.now(), detail: 'Đã tạo' });
    job.status = 'done'; job.endedAt = Date.now(); emit();
  })();
  return job;
}

let code = 0;
try {
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (STATIC[url.pathname]) {
      let text = fs.readFileSync(path.join(PUB, STATIC[url.pathname]), 'utf8');
      if (url.pathname === '/') text = text.replace('__UI_TOKEN__', TOKEN);
      res.writeHead(200, { 'Content-Type': `${TYPES[STATIC[url.pathname].split('.').pop()]}; charset=utf-8`, 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' });
      return res.end(text);
    }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      sse.add(res); req.on('close', () => sse.delete(res));
      return res.write(`event: hello\ndata: ${JSON.stringify({ snapshot: snapshot(), jobs: [], sites: [], config: { mail: true, testPrefix: 'TEST-', headlessDefault: true, planLimit: 200, planLimitStated: 200, warnDays: 5, maxCreate: 50, maxTabs: 20, startTabs: [], jobSteps: true, nameEmail: true } })}\n\n`);
    }
    if (url.pathname === '/api/vault') return json(res, 200, { vault: vault() });
    if (url.pathname === '/api/proxy-countries') return json(res, 200, { proxies: book.map((p) => ({ id: p.proxyId, country: p.country, reason: null })) });
    if (url.pathname === '/api/proxy-book') return json(res, 200, { enabled: true, on: true, proxies: book, tags: ['mobile'] });
    if (url.pathname === '/api/mailboxes') return json(res, 200, { mailboxes: BOXES });
    if (url.pathname === '/api/mail/domains') return json(res, 200, { roots: [{ name: 'example.org', warn: false, subs: ['mail.example.org'] }] });
    if (url.pathname === '/api/actions/quick-create') {
      let s = ''; for await (const c of req) s += c;
      const body = JSON.parse(s); posted.push(body);
      await sleep(postDelay);
      if (mode === 'refuse') return json(res, 400, { error: 'Máy giả: không tạo được' });
      return json(res, 202, { job: runFakeJob(body) });
    }
    return json(res, 404, { error: 'fake: no such api' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = 9300 + Math.floor(Math.random() * 600);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-live-'));
  chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 75 && !ws; i++) {
    try {
      const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page');
      if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
    } catch {}
    if (!ws) await sleep(200);
  }
  assert.ok(ws, 'Chrome debugging port answered');
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('websocket error')); });
  let id = 0; const pending = new Map(); const errors = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) { pending.get(d.id)?.(d); pending.delete(d.id); }
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails?.exception?.description ?? 'exception');
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(`${r.result.exceptionDetails.exception?.description ?? 'eval error'}\n  in ${expression.slice(0, 160)}`);
    return r.result?.result?.value;
  };
  const until = async (expr, what, tries = 200) => {
    for (let i = 0; i < tries; i++) { if (await ev(expr).catch(() => false)) return; await sleep(50); }
    throw new Error(`timed out: ${what}`);
  };
  const q = JSON.stringify;
  const put = (sel, value, event = 'input') => ev(`(() => { const i = document.querySelector(${q(sel)}); i.value = ${q(value)}; i.dispatchEvent(new Event(${q(event)}, { bubbles: true })); })()`);
  const text = (sel) => ev(`document.querySelector(${q(sel)})?.innerText.replace(/\\s+/g, ' ').trim() ?? null`);
  const fresh = async (flags = {}) => {
    await ev(`(() => { popClose(); if (DLG().open) DLG().close(); Q = null; KEPT.clear(); RES.pending = null; S.progressJob = null; Object.assign(S.config, ${q({ jobSteps: true, nameEmail: true, ...flags })}); quickCreateDialog(); })()`);
    await sleep(120);
  };
  const geometry = () => ev(`(() => { const r = (e) => { const b = e.getBoundingClientRect(); return [b.top, b.left, b.width, b.height].map((n) => Math.round(n * 10) / 10).join('/'); }; return [r(document.querySelector('#dlg')), r(document.querySelector('#q2-name')), r(document.querySelector('#q2-go'))].join('|'); })()`);
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
  await until('typeof S !== "undefined" && !!S.vault && !!S.snap && PXB.on === true', 'page loaded');
  await ev('document.querySelector("#btn-create").click()');
  await until('!!document.querySelector("#q2-n")', 'create dialog');

  // ---- C: the hint under "Tên profile", for each case; the line is reserved, so nothing moves ----
  await fresh();
  const geomEmpty = await geometry();
  const dump = () => ev(`[...document.querySelectorAll('#dlg *')].filter((e) => e.getBoundingClientRect().width).slice(0, 400).map((e) => (e.id || e.className || e.tagName) + ':' + Math.round(e.getBoundingClientRect().top) + '/' + Math.round(e.getBoundingClientRect().height) + '/' + Math.round(e.getBoundingClientRect().width)).join('\\n')`);
  const baseDump = process.env.DEBUG_GEOM ? await dump() : '';
  const hints = [['', ''], ['Shop', ''], ['hana@example.org', 'Email có sẵn'], ['Hana@Example.org', 'Email có sẵn'], ['fresh.one@example.org', 'Sẽ tạo email mới'], ['two@mail.example.org', 'Sẽ tạo email mới'], ['x@other.example.net', 'Tên miền không dùng được'], ['a@b', 'Email chưa hợp lệ']];
  for (const [typed, hint] of hints) {
    await put('#q2-name', typed);
    const refusal = /^(Tên miền không dùng được|Email chưa hợp lệ)$/.test(hint);
    // v28: the line under the field says only what is fine; a refusal is in the footer beside the button (once) and the field has the red ring
    await until(`document.querySelector('#q2-name-pv').innerText.trim() === ${q(refusal ? '' : hint)}`, `hint for "${typed}"`, 60);
    if (refusal) assert.equal(await ev(`document.querySelector('#q2-name').getAttribute('aria-invalid')`), 'true', `"${typed}": the field has the red ring`);
    else assert.equal(await ev(`document.querySelector('#q2-name').getAttribute('aria-invalid')`), 'false');
    const gNow = await geometry();
    if (gNow !== geomEmpty && process.env.DEBUG_GEOM) { const was = baseDump.split('\n'); const now = (await dump()).split('\n'); console.log(was.filter((l, i) => l !== now[i]).slice(0, 8).join('\n'), '\n---\n', now.filter((l, i) => l !== was[i]).slice(0, 8).join('\n'), was.length, now.length); }
    assert.equal(gNow, geomEmpty, `"${typed}": the dialog, the field and the button do not move`);
    const go = await ev(`[document.querySelector('#q2-go').disabled, document.querySelector('#q2-foot').innerText.replace(/\\s+/g, ' ')].join('|')`);
    if (refusal) {
      assert.ok(go.startsWith('true|') && go.includes(hint), `"${typed}": the button is off, with its reason (${go})`);
      assert.equal((await ev(`document.querySelector('#dlg').innerText`)).split(hint).length - 1, 1, `"${typed}": the reason is said once`);
    }
    else assert.ok(go.startsWith('false|'), `"${typed}": the button is on (${go})`);
    assert.ok(hint.split(' ').length <= 6);
  }
  await put('#q2-name', 'hana@example.org');
  await put('#q2-n', '2', 'change');
  await until(`document.querySelector('#q2-name-pv').innerText.trim() === 'Một email, một profile' || document.querySelector('#q2-foot').innerText.includes('Một email, một profile')`, 'count above 1', 60);
  assert.equal(await ev(`document.querySelector('#q2-go').disabled`), true, 'count above 1: refused');
  await fresh({ nameEmail: false }); // an older server: today's behaviour
  await put('#q2-name', 'hana@example.org');
  assert.match(await text('#q2-foot'), /Tên không chứa @/);
  assert.equal(await text('#q2-name-pv'), '', 'an older server: the line is empty, the reason is in the footer only');
  assert.equal(await ev(`document.querySelector('#q2-name').getAttribute('aria-invalid')`), 'true');

  // ---- G: the click gives way at once ----
  postDelay = 1500;
  await fresh();
  await put('#q2-name', 'fresh.one@example.org');
  await until(`document.querySelector('#q2-name-pv').innerText.trim() === 'Sẽ tạo email mới'`, `hint (${await text('#q2-name-pv')} | ${await ev('Q.count + "|" + S.config.nameEmail')})`, 60);
  const first = await ev(`(() => { const t0 = performance.now(); document.querySelector('#q2-go').click(); return { ms: performance.now() - t0, popup: !!document.querySelector('#progress'), title: document.querySelector('#dlg-title')?.textContent, form: !!document.querySelector('#q2-go'), now: document.querySelector('.rs-now li.now .lbl')?.textContent, pct: document.querySelector('.rs-pct')?.textContent, spin: !!document.querySelector('.rs-now li.now .spin') }; })()`);
  assert.ok(first.popup && !first.form && first.ms < 150, `the popup is there within 150 ms of the click: ${JSON.stringify(first)}`);
  assert.equal(first.title, 'Đang chuẩn bị');
  assert.equal(first.now, 'Chuẩn bị');
  assert.ok(first.spin, 'a moving indicator on the step that has started');
  assert.equal(posted.at(-1).early, true, 'a server that reports steps is asked for an early job');
  await sleep(1300);
  assert.match(await text('.rs-clock'), /^0:0[1-3]$/, 'the clock runs from the click, while the answer has not come');
  // sample until the end: steps one by one, the percent never goes back
  const seen = []; const pcts = []; const titles = new Set();
  for (let i = 0; i < 150; i++) {
    const s = await ev(`({ now: document.querySelector('.rs-now li.now .lbl')?.textContent ?? null, pct: parseInt(document.querySelector('.rs-pct')?.textContent ?? '-1'), title: document.querySelector('#dlg-title')?.textContent, cancel: !!document.querySelector('[data-cancel]'), done: document.querySelectorAll('.rs-now li.done').length })`);
    if (s.now && seen.at(-1) !== s.now) seen.push(s.now);
    pcts.push(s.pct); titles.add(s.title);
    if (s.title === 'Đã tạo profile') break;
    await sleep(100);
  }
  for (const must of ['Chuẩn bị', 'Email', 'Proxy', 'Tạo', 'Kiểm tra', 'Hoàn thiện', 'Lưu']) assert.ok(seen.includes(must), `step ${must} was lit (${seen})`);
  assert.ok(seen.indexOf('Email') < seen.indexOf('Proxy') && seen.indexOf('Proxy') < seen.indexOf('Tạo') && seen.indexOf('Tạo') < seen.indexOf('Kiểm tra') && seen.indexOf('Kiểm tra') < seen.indexOf('Hoàn thiện') && seen.indexOf('Hoàn thiện') < seen.indexOf('Lưu'), `order ${seen}`);
  const real = pcts.filter((p) => p >= 0);
  assert.ok(real.every((p, i) => i === 0 || p >= real[i - 1]), `the percent never goes back: ${real.join(',')}`);
  assert.ok(real.some((p) => p > 0 && p < 100), 'the percent moves before the end');
  assert.ok(titles.has('Đang chuẩn bị') && titles.has('Đang tạo profile') && titles.has('Đã tạo profile'), [...titles].join('|'));
  const end = await ev(`({ title: document.querySelector('#dlg-title').textContent, cancel: !!document.querySelector('[data-cancel]'), pct: document.querySelector('.rs-pct').textContent, clock: document.querySelector('.rs-clock').textContent, since: document.querySelector('.rs-clock').hasAttribute('data-since') })`);
  assert.deepEqual([end.title, end.cancel, end.pct, end.since], ['Đã tạo profile', false, '100%', false], 'finished: title, no "Hủy việc", 100 %, the clock stands');
  await sleep(1300);
  assert.equal(await text('.rs-clock'), end.clock, 'the clock has stopped');

  // ---- G: many profiles show the count ----
  // (one row per profile with its step: the count sits in the head)
  const many = await ev(`(() => { RES.pending = { at: Date.now(), total: 17, mail: true, error: '' }; Object.assign(RES, { jobId: 'pending' }); S.progressJob = 'pending'; renderProgress(); return { n: document.querySelector('.rs-n')?.textContent, rows: document.querySelectorAll('.rs-t tbody tr').length, words: [...document.querySelectorAll('.rs-t .pill')].map((p) => p.textContent.split(' ').length).every((w) => w <= 4) }; })()`);
  assert.deepEqual(many, { n: '0/17', rows: 17, words: true });

  // ---- G: a refused click says why and gives the form back as it was ----
  mode = 'refuse'; postDelay = 200;
  await fresh();
  await put('#q2-name', 'Shop Z');
  await put('#q2-n', '1', 'change');
  await ev('document.querySelector("#q2-go").click()');
  await until(`document.querySelector('.rs-fail')`, 'the reason');
  assert.equal(await ev(`document.querySelector('#dlg-title').textContent`), 'Chưa tạo được');
  assert.match(await text('.rs-fail'), /Máy giả: không tạo được/);
  assert.equal(await text('#dlg [data-ok]'), 'Mở lại hộp');
  await ev('document.querySelector("#dlg [data-ok]").click()');
  await until(`!!document.querySelector('#q2-go')`, 'the form is back');
  assert.equal(await ev(`document.querySelector('#q2-name').value + '|' + Q.name + '|' + Q.count + '|' + Q.busy`), 'Shop Z|Shop Z|1|false', 'every field as it was');

  // ---- G: an older server: the popup at once, then as before ----
  mode = 'old'; postDelay = 800;
  await fresh({ jobSteps: false, nameEmail: false });
  await put('#q2-name', 'Shop Y');
  const old = await ev(`(() => { document.querySelector('#q2-go').click(); return { popup: !!document.querySelector('#progress'), title: document.querySelector('#dlg-title')?.textContent, form: !!document.querySelector('#q2-go') }; })()`);
  assert.deepEqual(old, { popup: true, title: 'Đang chuẩn bị', form: false });
  assert.equal('early' in posted.at(-1), false, 'an older server is not sent the early flag');
  await until(`document.querySelector('#dlg-title').textContent === 'Đang tạo profile'`, 'then as today', 80);
  await until(`document.querySelector('#dlg-title').textContent === 'Đã tạo profile'`, 'finished, old server', 120);
  assert.equal(await ev(`!!document.querySelector('[data-cancel]')`), false);

  // ---- reduced motion ----
  mode = 'new'; postDelay = 0;
  const anim = async (value) => {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
    await fresh();
    await put('#q2-name', 'Shop X');
    await ev('document.querySelector("#q2-go").click()');
    await until(`!!document.querySelector('.rs-now li.now .dot')`, 'a step now');
    await sleep(100);
    return ev(`[getComputedStyle(document.querySelector('.rs-now li.now .dot')).animationName, getComputedStyle(document.querySelector('.rs-now li.now .spin')).animationName].join('|')`);
  };
  const motion = await anim('no-preference');
  assert.match(motion, /rs-pulse\|spin/, `animated: ${motion}`);
  const still = await anim('reduce');
  assert.equal(still, 'none|none', 'reduced motion: nothing moves');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('PASS: hints of an email in the name and the line does not move; the popup within 150 ms with a moving step; steps one by one, percent never back, clock from the click and stopped at the end; refused click shows the reason and gives the form back; older server; reduced motion');
} catch (err) {
  console.error(`FAIL: ${err.message}\n${String(err.stack).split('\n').filter((l) => l.includes('ui-create-live')).slice(0, 3).join('\n')}`);
  code = 1;
} finally {
  clearTimeout(limit);
  cleanup();
}
process.exit(code);
