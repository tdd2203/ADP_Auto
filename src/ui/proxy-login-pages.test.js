// What the page gets of a proxy's login (owner 2026-12-03: «Hiện cả user proxy»): the USER is in the proxy list
// answers only (GET /api/proxy-book and the add answer's list); the PASSWORD is in nothing the page gets; neither is
// in the snapshot, the event stream, the job rows and logs, or the server log. The email API key never reaches the
// page; a bad proxy id and an oversized body are refused. server.js starts a server when imported, so the exact
// functions that build its payloads are tested: proxyBook.handle, Monitor.snapshot, JobManager, Hub, settingsView,
// errorReply, readJson.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { createProxyBookUi, bookError } from './proxy-book-ui.js';
import { JobManager } from './jobs.js';
import { Hub } from './hub.js';
import { Monitor } from './monitor.js';
import { errorReply, logDetail } from './error-reply.js';
import { readJson, MAX_BODY } from './read-json.js';
import { settingsView } from './settings.js';

const USER = 'khachuser-q81x';
const PASSWORD = 'FAKE-proxy-Pw-77z';
const MAIL_KEY = 'FAKE-mail-key-1234567890';

function world() {
  const raw = { profile_id: 'p1', profile_no: '7', name: 'an@example.com', user_proxy_config: { proxy_soft: 'other', proxy_type: 'http', proxy_host: '203.0.113.9', proxy_port: '80', proxy_user: USER, proxy_password: PASSWORD } };
  const saved = { proxyId: '1', name: 'VN-01', type: 'http', host: '203.0.113.9', port: '80', user: USER, password: PASSWORD, country: 'VN', tags: [], usedBy: 0, test: false, profiles: [] };
  const ads = {
    cfg: { port: 1 },
    status: async () => true,
    call: async () => ({ list: [] }),
    listProfiles: async () => [raw],
    listGroups: async () => [],
    listProxies: async () => [{ ...saved }],
    proxyTags: async () => [],
    addProxies: async (list) => list.map((i) => ({ line: i.line, proxyId: '1', type: 'http', existed: true })),
    // an AdsPower failure that repeats the login, as a CLI echoing its parameters would
    changeProfileProxy: async () => { throw new Error(`Executing command {"proxy_user":"${USER}","proxy_password":"${PASSWORD}"} failed for ${USER}`); },
  };
  const sent = [];
  const hub = new Hub();
  hub.clients.add({ write: (x) => sent.push(x) });
  const state = { jobs: [], login: {}, gate: {}, scores: [], fidelity: {}, emails: {} };
  const jobs = new JobManager({ hub, state, persist() {} });
  const monitor = new Monitor({ ads, hub, state });
  monitor.jobs = jobs;
  const ui = createProxyBookUi({ ads, jobs, monitor, on: true, parse: (t) => [{ line: 1, proxy: { host: '203.0.113.9', port: '80', user: USER, pass: PASSWORD, raw: t } }] });
  const call = async (method, path, body) => {
    let out;
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, headers: { 'content-type': 'application/json' } });
    await ui.handle(req, {}, new URL(`http://x${path}`), { readJson, sendJson: (res, status, data) => (out = { status, text: JSON.stringify(data) }) });
    return out;
  };
  return { ads, hub, jobs, monitor, state, ui, sent, call };
}

async function logged(fn) {
  const lines = [];
  const { warn, error, log } = console;
  console.warn = console.error = console.log = (...a) => lines.push(a.join(' '));
  try {
    await fn();
  } finally {
    Object.assign(console, { warn, error, log });
  }
  return lines.join('\n');
}

test('the proxy list and the add answer carry the user and never the password', async () => {
  const w = world();
  const list = await w.call('GET', '/api/proxy-book');
  assert.ok(list.text.includes(USER));
  assert.ok(!list.text.includes(PASSWORD));
  const added = await w.call('POST', '/api/proxy-book/add', { text: `203.0.113.9:80:${USER}:${PASSWORD}` });
  assert.ok(!added.text.includes(PASSWORD));
  const { results, ...rest } = JSON.parse(added.text);
  assert.ok(!JSON.stringify(results).includes(USER), 'the per-line results name no login');
  assert.equal(rest.proxies[0].user, USER);
});

test('snapshot, event stream, job rows, job log and server log carry neither user nor password', async () => {
  const w = world();
  await w.call('GET', '/api/proxy-book');
  let job;
  const server = await logged(async () => {
    await w.monitor.tick({ full: true });
    job = w.ui.change({ profileId: 'p1', proxyId: '1' });
    for (let i = 0; i < 100 && ['queued', 'running'].includes(job.status); i++) await new Promise((r) => setTimeout(r, 5));
    // a job of any kind whose error repeats the user
    const other = w.jobs.create({ kind: 'create', lane: 'quick', title: 't', items: [{ key: 'a', label: 'a' }], run: async (ctx) => {
      ctx.update('a', 'working', `proxy ${USER} lỗi`);
      ctx.log(`login ${USER} refused`);
      throw new Error(`refused ${USER}`);
    } });
    for (let i = 0; i < 100 && ['queued', 'running'].includes(other.status); i++) await new Promise((r) => setTimeout(r, 5));
    logDetail(new Error(`proxy refused user ${USER} (${USER}:${PASSWORD}@203.0.113.9)`), 'thử');
  });
  assert.equal(job.status, 'failed');
  const events = w.sent.join('');
  assert.match(events, /event: snapshot/);
  assert.match(events, /event: job/);
  assert.match(events, /event: log/);
  const payloads = {
    snapshot: JSON.stringify({ snapshot: w.monitor.snapshot(), jobs: w.jobs.list() }), // GET /api/snapshot
    events,
    jobs: JSON.stringify([...w.jobs.jobs.values()].map((j) => ({ ...j }))), // GET /api/jobs/<id>
    history: JSON.stringify(w.state.jobs),
    server,
  };
  for (const [name, text] of Object.entries(payloads)) {
    assert.ok(!text.includes(PASSWORD), `password in ${name}`);
    assert.ok(!text.includes(USER), `user in ${name}`);
  }
  assert.match(server, /thử/, 'the server log was read');
});

test('a bad proxy id is refused before AdsPower; a body over the limit is 413', async () => {
  const w = world();
  for (const [path, body] of [['rename', { proxyId: '../1', name: 'x' }], ['tags', { proxyId: '../1', tags: [] }], ['change', { profileId: 'p1', proxyId: '../1' }], ['change', { profileId: '../p1', proxyId: '1' }]]) {
    await assert.rejects(w.call('POST', `/api/proxy-book/${path}`, body), (e) => errorReply(e, { translate: bookError }).status === 400, path);
  }
  assert.equal(w.jobs.jobs.size, 0);
  await assert.rejects(w.call('POST', '/api/proxy-book/add', { text: 'x'.repeat(MAX_BODY) }), (e) => e.status === 413);
  const server = fs.readFileSync(new URL('./server.js', import.meta.url), 'utf8');
  assert.match(server, /import \{ readJson \} from '\.\/read-json\.js';/, 'the server reads bodies with the tested function');
  assert.doesNotMatch(server, /function readJson/);
});

test('the email API key never reaches the page', async () => {
  const before = process.env.EMAIL_API_KEY;
  process.env.EMAIL_API_KEY = MAIL_KEY;
  try {
    const w = world();
    const view = JSON.stringify({ settings: settingsView({ settings: { proxyLimit: 1 } }), snapshot: w.monitor.snapshot() });
    assert.ok(!view.includes(MAIL_KEY));
    let reply;
    const server = await logged(() => (reply = errorReply(new Error(`mail 401 for ${MAIL_KEY}`), { where: 'GET /api/mailboxes' })));
    assert.ok(!JSON.stringify(reply).includes(MAIL_KEY) && !server.includes(MAIL_KEY));
  } finally {
    if (before === undefined) delete process.env.EMAIL_API_KEY;
    else process.env.EMAIL_API_KEY = before;
  }
});
