#!/usr/bin/env node
// AdsPower dashboard: watch and manage profiles, run login checks with live progress.
//
//   node src/ui/server.js [--port 8790]        then open the printed http://127.0.0.1:<port>/
//
// Listens on 127.0.0.1 only. Every /api call needs the per-run token that is written into the
// page, and requests whose Host is not this server are refused (blocks other websites and DNS
// rebinding from driving AdsPower through the browser).
// AdsPower port and key come from .env (ADS_PORT, ADS_API_KEY), like every other tool here.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { AdsPower, TEST_PREFIX, COUNTRY_LANGUAGE_LISTS } from '../browser/adspower/index.js';
import { describeNewProfile } from '../browser/adspower/create-preview.js';
import { canWriteClientHints } from '../browser/session/index.js';
import { Hub } from './hub.js';
import { JobManager, HttpError } from './jobs.js';
import { Monitor } from './monitor.js';
import { createActions, CREATE_VAULT_EMAILS, MAX_CREATE, MAX_TABS } from './actions.js';
import { qualityView } from './scores.js';
import { listBundles } from './bundles.js';
import { buildVault, forgetRecycleBin, planLimit, planLimitInfo, setOwnerLimit, WARN_DAYS } from './vault.js';
import { createAccountStore, readSecretsFirst } from './accounts.js';
import { setEmailApiKey, mailboxes, mailDomains, settingsView } from './settings.js';
import { kernelOverview, saveKernels } from './kernels.js';
import { knownSites, mailStatus } from './login-runner.js';
import { loadState, createPersister } from './state.js';
import { createRetention } from './retention.js';
import { hostNeedsMeasuredBundle } from './host-needs.js';
import { createNewProfileConfig, settingsError } from './new-profile-config.js';
import { bookError, createProxyBookUi } from './proxy-book-ui.js';
import { errorReply } from './error-reply.js';
import { readJson } from './read-json.js';
import { createProxyHealth } from './proxy-health.js';
import { createRemarkEditor } from './remark.js';
import { createProfileEditor } from './profile-edit.js';
import { sendJson } from './wire.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/views.js': ['views.js', 'text/javascript; charset=utf-8'],
  '/sheet.js': ['sheet.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const { values } = parseArgs({ options: { port: { type: 'string' } } });
const port = Number(values.port ?? process.env.UI_PORT ?? 8790);
const token = crypto.randomBytes(24).toString('hex');

const ads = new AdsPower();
// Saved proxy passwords are learned before the first /api answer (error-reply.js); at most about 8 s.
const secretsKnown = readSecretsFirst(ads);
const hub = new Hub();
const state = loadState();
const persist = createPersister(state);
const jobs = new JobManager({ hub, state, persist });
const store = createAccountStore();
const monitor = new Monitor({ ads, hub, state });
monitor.jobs = jobs;
monitor.store = store;
jobs.onClaimsChange = () => {
  forgetRecycleBin(); // a job may delete or restore: the vault reads the recycle bin again
  newProfileConfig?.forget(); // and a probe or a create may change what the proxies' countries are
  monitor.publish();
};
// One memory of the connection tests for the create path and the proxy screen (proxy-health.js).
const proxyHealth = createProxyHealth();
const actions = createActions({ ads, jobs, monitor, state, persist, store, health: proxyHealth });
const retention = createRetention({
  ads, store, monitor, jobs, state, persist, hub,
  onMissing: (profileId) => {
    try {
      actions.saveFirst({ profileId });
    } catch {
      // busy with another job: the next cookie refresh asks again
    }
  },
});
actions.retention = retention;
const saveRemark = createRemarkEditor({ ads, monitor, jobs });
const profileEdit = createProfileEditor({ ads, monitor, jobs, store, groups: actions.groups });
// Raw list (with proxy logins) stays on the server: only src/browser/adspower's proxyCountries reads it.
const newProfileConfig = createNewProfileConfig({ ads, rawProfiles: () => monitor.raw });
// Proxy book (Cài đặt › Proxy, "Đổi proxy…"): one switch in proxy-book-ui.js.
const proxyBook = createProxyBookUi({ ads, jobs, monitor, store, health: proxyHealth, check: (proxyIds) => actions.probeProxies({ proxyIds }), measure: (ctx, ids) => actions.measureProxies(ctx, ids) });

// ---- helpers ----------------------------------------------------------------

const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

function tokenOk(req, url) {
  const given = String(req.headers['x-ui-token'] ?? url.searchParams.get('token') ?? '');
  return given.length === token.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token));
}

function hello() {
  return {
    snapshot: monitor.snapshot(),
    jobs: jobs.list(),
    sites: knownSites(),
    // clientHints: a recreate can copy the source's uaData (platformVersion); see recreateDiffs in app.js
    config: { directDelete: true, proxyPaste: true, proxyEdit: true, proxyCopy: true, proxyAccounts: true, mail: mailStatus().ok, testPrefix: TEST_PREFIX, headlessDefault: ads.cfg.headless, planLimit: planLimit({ used: monitor.profiles.length }), planLimitStated: planLimitInfo().stated, warnDays: WARN_DAYS, clientHints: canWriteClientHints(ads), needsMeasured: hostNeedsMeasuredBundle(), maxCreate: MAX_CREATE, createVaultEmails: CREATE_VAULT_EMAILS, maxTabs: MAX_TABS, startTabs: store.settings.startTabs ?? [] },
  };
}

function serveStatic(res, pathname) {
  const entry = STATIC[pathname];
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }
  let body = fs.readFileSync(path.join(PUBLIC_DIR, entry[0]), 'utf8');
  if (entry[0] === 'index.html') body = body.replace('__UI_TOKEN__', token);
  res.writeHead(200, {
    'Content-Type': entry[1],
    'Cache-Control': 'no-store',
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(body);
}

// ---- API --------------------------------------------------------------------

const JOB_ACTIONS = {
  open: actions.open,
  close: actions.close,
  verify: (b) => actions.check({ ...b, login: false }),
  login: (b) => actions.check({ ...b, login: true }),
  export: actions.export,
  import: actions.import,
  restore: actions.restore,
  delete: actions.delete,
  'delete-profiles': actions.deleteProfiles, // the Delete box: one click, `save` boolean (actions.js)
  fidelity: actions.fidelity,
  link: actions.link,
  create: actions.createFor,
  'quick-create': actions.quickCreate,
  'retry-create': actions.retryCreate,
  'remove-email': actions.removeEmail,
  renew: (b) => actions.renew({ ...b, deleteAgain: true }),
  'restore-bin': (b) => actions.renew({ ...b, deleteAgain: false }),
  // Country of unmeasured proxies through PROBE profiles (src/browser/adspower, rule 1 second exception); no body read.
  'probe-proxies': () => actions.probeProxies(),
};

async function api(req, res, url) {
  const { pathname } = url;
  const method = req.method;

  if (method === 'GET' && pathname === '/api/events') {
    hub.add(req, res, hello());
    if (hub.size === 1) monitor.tick({ full: !monitor.profilesAt });
    return;
  }
  if (pathname.startsWith('/api/proxy-book')) return proxyBook.handle(req, res, url, { readJson, sendJson });
  if (method === 'GET' && pathname === '/api/snapshot') return sendJson(res, 200, hello());
  if (method === 'GET' && pathname === '/api/bundles') return sendJson(res, 200, { bundles: listBundles() });
  if (method === 'GET' && pathname === '/api/vault') return sendJson(res, 200, { vault: await buildVault({ ads, monitor, state, store }) });
  if (method === 'GET' && pathname === '/api/settings') return sendJson(res, 200, { settings: settingsView(store) });
  if (method === 'POST' && pathname === '/api/settings') {
    const body = await readJson(req);
    const out = {};
    if (body.proxyLimit !== undefined) store.setProxyLimit(body.proxyLimit);
    if (body.emailApiKey) out.mail = await setEmailApiKey(body.emailApiKey);
    return sendJson(res, 200, { settings: settingsView(store), ...out });
  }
  if (method === 'POST' && pathname === '/api/plan-limit') {
    // Validation (integer 1..MAX_PLAN_LIMIT, UI_PROFILE_LIMIT wins) is setOwnerLimit's; errors carry status and Vietnamese text.
    const body = await readJson(req);
    setOwnerLimit(body.limit);
    return sendJson(res, 200, { plan: planLimitInfo({ used: monitor.profiles.length }) });
  }
  if (method === 'GET' && pathname === '/api/quality') {
    return sendJson(res, 200, { quality: qualityView(state, (id) => !monitor.profilesAt || Boolean(monitor.profile(id))) });
  }
  if (method === 'GET' && pathname === '/api/preview') {
    // What createProfile would send for a new profile, saved choices included: computed from the create path itself,
    // no AdsPower call. The country is the one of the proxy the create dialog expects to be picked.
    const country = String(url.searchParams.get('country') ?? '').trim().toUpperCase();
    if (!COUNTRY_LANGUAGE_LISTS[country]) throw new HttpError(400, 'Chưa rõ nước của proxy nào');
    let settings;
    try {
      settings = ads.getNewProfileSettings().overrides;
    } catch (err) {
      throw settingsError(err);
    }
    return sendJson(res, 200, { country, items: describeNewProfile({ country, kernelSettings: ads.getKernelSettings(), settings }) });
  }
  // New-profile settings (Cấu hình): read, expected score of unsaved choices, save (risky values need acceptRisk), reset.
  if (method === 'GET' && pathname === '/api/new-profile') return sendJson(res, 200, { view: await newProfileConfig.get({ country: url.searchParams.get('country') }) });
  if (method === 'POST' && pathname === '/api/new-profile/forecast') {
    const body = await readJson(req);
    return sendJson(res, 200, { forecast: newProfileConfig.forecast({ country: body.country, settings: body.settings }) });
  }
  if (method === 'POST' && pathname === '/api/new-profile/settings') {
    const body = await readJson(req);
    return sendJson(res, 200, { view: await newProfileConfig.save({ patch: body.patch, country: body.country, acceptRisk: body.acceptRisk }) });
  }
  if (method === 'POST' && pathname === '/api/new-profile/reset') {
    const body = await readJson(req);
    return sendJson(res, 200, { view: await newProfileConfig.reset({ keys: body.keys, country: body.country }) });
  }
  // Country of each saved proxy (measured by AdsPower), for the create dialog: no host, no login.
  if (method === 'GET' && pathname === '/api/proxy-countries') return sendJson(res, 200, { proxies: await newProfileConfig.proxies() });
  // Domains of the email system, roots with their subdomains (no key, no address).
  if (method === 'GET' && pathname === '/api/mail/domains') {
    const view = await mailDomains({ fresh: url.searchParams.has('fresh') });
    if (!view) throw new HttpError(400, 'Chưa có API key email');
    return sendJson(res, 200, view);
  }
  if (method === 'GET' && pathname === '/api/mailboxes') {
    const list = await mailboxes({ fresh: url.searchParams.has('fresh') });
    if (!list) throw new HttpError(400, 'Chưa có API key hệ thống email: nhập trong Cài đặt');
    const inVault = new Set(store.all().map((a) => a.email));
    return sendJson(res, 200, { mailboxes: list.map((m) => ({ ...m, inVault: inVault.has(m.email) })) });
  }
  if (method === 'GET' && pathname === '/api/kernels') {
    return sendJson(res, 200, { kernels: await kernelOverview(ads, monitor, store, { fresh: url.searchParams.has('fresh') }) });
  }
  if (method === 'POST' && pathname === '/api/kernels') {
    // Validation and saving are src/browser/adspower/'s (saveKernelSettings); errors come back in Vietnamese.
    const body = await readJson(req);
    const versions = Array.isArray(body.versions) ? body.versions.map((x) => ({ version: String(x.version), weight: Number(x.weight) })) : [];
    await saveKernels(ads, versions);
    return sendJson(res, 200, { kernels: await kernelOverview(ads, monitor, store, { fresh: true }) });
  }
  if (method === 'POST' && pathname === '/api/accounts/add') return sendJson(res, 200, await actions.addEmails(await readJson(req)));
  if (method === 'POST' && pathname === '/api/accounts/restore') return sendJson(res, 200, actions.restoreEmail(await readJson(req)));
  if (method === 'POST' && pathname === '/api/accounts/proxy-changed') return sendJson(res, 200, actions.proxyChanged(await readJson(req)));
  if (method === 'POST' && pathname === '/api/accounts/unlink') return sendJson(res, 200, actions.unlinkEmail(await readJson(req)));
  if (method === 'POST' && pathname === '/api/profiles/remark') return sendJson(res, 200, await saveRemark(await readJson(req)));
  if (method === 'POST' && pathname === '/api/profiles/name') return sendJson(res, 200, await profileEdit.rename(await readJson(req)));
  if (method === 'POST' && pathname === '/api/profiles/group') return sendJson(res, 200, await profileEdit.regroup(await readJson(req)));
  const am = pathname.match(/^\/api\/jobs\/([\w-]+)\/applied$/);
  if (method === 'GET' && am) return sendJson(res, 200, actions.appliedOf(am[1]));
  const fm = pathname.match(/^\/api\/fidelity\/([\w-]+)$/);
  if (method === 'GET' && fm) {
    const report = state.fidelity[fm[1]];
    if (!report) throw new HttpError(404, 'Chưa có phiếu đối chiếu cho profile này');
    return sendJson(res, 200, { report });
  }
  if (method === 'POST' && pathname === '/api/refresh') {
    await readJson(req);
    await monitor.tick({ full: true });
    return sendJson(res, 200, { snapshot: monitor.snapshot() });
  }

  let m = pathname.match(/^\/api\/jobs\/([\w-]+)$/);
  if (method === 'GET' && m) {
    const job = jobs.get(m[1]);
    if (!job) throw new HttpError(404, 'Không có việc này');
    return sendJson(res, 200, { job: { ...job } });
  }
  m = pathname.match(/^\/api\/jobs\/([\w-]+)\/cancel$/);
  if (method === 'POST' && m) {
    await readJson(req);
    return sendJson(res, 200, { job: jobs.summary(jobs.cancel(m[1])) });
  }
  m = pathname.match(/^\/api\/actions\/([\w-]+)$/);
  if (method === 'POST' && m) {
    const action = JOB_ACTIONS[m[1]];
    if (!action) throw new HttpError(404, `Không có thao tác ${m[1]}`);
    const job = await action(await readJson(req)); // some actions check AdsPower before creating the job
    return sendJson(res, 202, { job: jobs.summary(job) });
  }
  throw new HttpError(404, 'Không có API này');
}

// ---- server -----------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  try {
    if (!allowedHosts.has(String(req.headers.host ?? '').toLowerCase())) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Forbidden host');
    }
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/')) {
      if (!tokenOk(req, url)) throw new HttpError(401, 'Mất kết nối: tải lại trang'); // the page fetches the new token and asks again (app.js)
      await secretsKnown();
      if (req.socket.destroyed) return; // the page gave up while we waited
      return await api(req, res, url);
    }
    if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
    return serveStatic(res, url.pathname);
  } catch (err) {
    if (res.headersSent) return res.end();
    const where = `${req.method} ${String(req.url ?? '').split('?')[0]}`; // no query: it carries the token
    const { status, body } = errorReply(err, { translate: bookError, where });
    sendJson(res, status, body);
  }
});

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Cổng ${port} đang bị dùng. Chạy với --port <cổng khác>.` : `Lỗi server: ${err.message}`);
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`AdsPower dashboard: http://127.0.0.1:${port}/`);
  const mail = mailStatus();
  console.log(`AdsPower Local API: cổng ${ads.cfg.port} (ADS_PORT).`);
  console.log(`Email xác minh khi chạy login: ${mail.ok ? 'đọc qua EMAIL_API_KEY' : `chưa dùng được (${mail.error})`}.`);
  console.log('Ctrl+C để dừng.');
  monitor.start();
  retention.start();
  setTimeout(() => {
    try {
      newProfileConfig.warm();
    } catch {
      // read again on the first open of Cấu hình
    }
    proxyBook.warm(); // the list of proxies, built once now: the first open of Cài đặt › Proxy is not slow
  }, 1500);
});

function shutdown() {
  const running = [...jobs.jobs.values()].filter((j) => j.status === 'running');
  if (running.length) console.log(`Dừng khi còn ${running.length} việc đang chạy: profile nó mở có thể vẫn đang mở trong AdsPower.`);
  try {
    persist.flush();
    store.save.flush();
  } catch (err) {
    console.error(`Không ghi được data/ui/state.json: ${err.message}`);
  }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
