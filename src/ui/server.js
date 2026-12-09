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
import { urgently } from '../browser/adspower/limiter.js';
import { canWriteClientHints } from '../browser/session/index.js';
import { Hub } from './hub.js';
import { JobManager, HttpError } from './jobs.js';
import { Monitor } from './monitor.js';
import { createActions, CREATE_VAULT_EMAILS, MAX_CREATE, MAX_TABS } from './actions.js';
import { qualityView, latestScores } from './scores.js';
import { buildScoreFacts, latestBundle, liveFacts } from './score-facts.js';
import { readGpuLaunch, readBrowserProcess } from '../browser/adspower/noise.js';
import { engineVersionOf } from '../browser/session/export.js';
import { listBundles } from './bundles.js';
import { hideTrash, withoutHidden } from './hidden-trash.js';
import { buildVault, recycleBinCached, forgetRecycleBin, planLimit, planLimitInfo, setOwnerLimit, WARN_DAYS } from './vault.js';
import { createAccountStore, readSecretsFirst } from './accounts.js';
import { setEmailApiKey, mailboxes, mailDomains, settingsView, htmlLang } from './settings.js';
import { kernelOverview, saveKernels } from './kernels.js';
import { knownSites, mailStatus } from './login-runner.js';
import { loadState, createPersister, UI_DATA_DIR } from './state.js';
import { createRetention } from './retention.js';
import { hostNeedsMeasuredBundle } from './host-needs.js';
import { createNewProfileConfig, settingsError } from './new-profile-config.js';
import { openLocalDb } from './local-db.js';
import { createDataSources } from './data-sources.js';
import { bookError, createProxyBookUi } from './proxy-book-ui.js';
import { errorReply } from './error-reply.js';
import { readJson } from './read-json.js';
import { createProxyHealth } from './proxy-health.js';
import { createRemarkEditor } from './remark.js';
import { createProfileEditor } from './profile-edit.js';
import { sendJson } from './wire.js';
import { guardWrites, createShutdown } from './server-wiring.js';
import { showProfileWindow } from '../browser/adspower/window-show.js';
import { createShowWindow } from './show-window.js';
import { createProxyShelf, shelfAds } from './proxy-shelf.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/i18n-dict.js': ['i18n-dict.js', 'text/javascript; charset=utf-8'],
  '/i18n.js': ['i18n.js', 'text/javascript; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/views.js': ['views.js', 'text/javascript; charset=utf-8'],
  '/sheet.js': ['sheet.js', 'text/javascript; charset=utf-8'],
  '/mail-root.js': ['mail-root.js', 'text/javascript; charset=utf-8'],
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
// The local read cache (local-db.js): a file that cannot be opened must never stop the dashboard: no cache then.
let db = null;
try {
  db = openLocalDb({ file: path.join(UI_DATA_DIR, 'dashboard.sqlite') });
} catch (err) {
  console.error(`[ui] bộ nhớ cục bộ không mở được, chạy không có: ${String(err.message).slice(0, 120)}`);
}
const state = loadState();
const persist = createPersister(state);
const jobs = new JobManager({ hub, state, persist });
const store = createAccountStore();
const monitor = new Monitor({ ads, hub, state });
monitor.jobs = jobs;
const showWindow = createShowWindow({ ads, monitor, show: showProfileWindow });
monitor.onOsChange = persist; // the system of each profile is kept between runs (profile-os.js)
if (db) {
  // The rows of the last live read are shown after a restart until the first real read ends (they are only the page's view).
  try {
    monitor.fromDisk = db.readProfiles();
  } catch {
    monitor.fromDisk = null;
  }
  let wrote = 0;
  monitor.onProfilesRead = () => {
    if (Date.now() - wrote < 15_000) return;
    wrote = Date.now();
    try {
      const snap = monitor.snapshot();
      db.syncProfiles(snap.profiles, snap.groups);
    } catch (err) {
      wrote = 0; // a busy file skips this write (the wait is 250 ms at most); the next read tries again
      console.error(`[ui] bộ nhớ cục bộ (profile): ${String(err.message).slice(0, 120)}`);
    }
  };
}
monitor.store = store;
jobs.onClaimsChange = () => {
  forgetRecycleBin(); // a job may delete or restore: the vault reads the recycle bin again
  sources?.invalidate(); // the vault is old from now on
  newProfileConfig?.forget(); // and a probe or a create may change what the proxies' countries are
  monitor.publish();
};
// One memory of the connection tests for the create path and the proxy screen (proxy-health.js).
const proxyHealth = createProxyHealth({ onResult: db ? (p, kind, at) => { try { db.setHealth(p.id ?? p.proxyId, p.host, p.port, kind, at); } catch { /* a busy file: tested again when asked */ } } : null });
try {
  if (db) proxyHealth.load(db.readHealth()); // the last tests survive a restart: nothing is tested again for it
} catch {
  // tested again when asked
}
// The dashboard's own proxy list (proxy-shelf.js): what "Xóa" in Cài đặt › Proxy took off it is never shown and never given out.
const proxyShelf = createProxyShelf();
const listedAds = shelfAds(ads, proxyShelf);
// The dashboard's kept copy of the recycle bin (local-db.js bin_profiles), for "add emails" (actions.js KEPT_BIN_MS): only
// a copy read after the last job that may have changed the bin counts (its date is already the oldest its rows can be:
// data-sources.js). Jobs that never put a profile in the bin under the name of an email new to the vault, nor take one
// out (a create whose gate fails trashes its fresh profile, but the email path has put that email in the vault first):
const BIN_KEEPS = new Set(['open', 'close', 'login', 'fidelity', 'probe', 'change-proxy', 'export', 'ok', 'link', 'create']);
let binChangedAt = Date.now(); // a restart knows nothing of what happened before: read once fresh after it
const keptBin = () => {
  const at = db?.source('bin')?.fetchedAt;
  if (!at || at < binChangedAt) return null;
  if ([...jobs.jobs.values()].some((j) => j.status === 'running' && !BIN_KEEPS.has(j.kind))) return null; // one may be changing it now
  return { at, names: new Set(db.readBin().map((r) => String(r.name ?? '').trim().toLowerCase())) };
};
const actions = createActions({ ads: listedAds, jobs, monitor, state, persist, store, health: proxyHealth, keptBin });
{
  const before = jobs.onEnded;
  jobs.onEnded = (job) => {
    before?.(job);
    if (!BIN_KEEPS.has(job.kind)) binChangedAt = Date.now();
  };
}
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
const profileEdit = createProfileEditor({ ads, monitor, jobs, store, groups: actions.groups, linkName: actions.linkByName });
// Raw list (with proxy logins) stays on the server: only src/browser/adspower's proxyCountries reads it.
const newProfileConfig = createNewProfileConfig({ ads, rawProfiles: () => monitor.raw, db });
// Proxy book (Cài đặt › Proxy, "Đổi proxy…"): one switch in proxy-book-ui.js.
const proxyBook = createProxyBookUi({ ads: listedAds, shelf: proxyShelf, jobs, monitor, store, db, onWrite: () => { newProfileConfig.forget(); sources?.invalidate(); }, health: proxyHealth, check: (proxyIds, known) => actions.probeProxies({ proxyIds, known }), measure: (ctx, ids) => actions.measureProxies(ctx, ids) });
actions.onCountry = () => proxyBook.invalidate(); // a probe has read a country, its job still running

// The slow reads of the pages (the vault, the mailboxes, the domains): answered from the local copy at once, renewed in the background.
const sources = db ? createDataSources({ db, buildVault: (o) => buildVault({ ads, monitor, state, store, ...o }), mail: { mailboxes, mailDomains } }) : null;
/** What each answer says about its copy: how old, and whether the last renewal failed. */
const marks = (r) => ({ stale: r.stale, age: r.age, error: r.error });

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
    config: { showWindow: true, directDelete: true, proxyPaste: true, proxyEdit: true, proxyCopy: true, proxyAccounts: true, mail: mailStatus().ok, testPrefix: TEST_PREFIX, headlessDefault: ads.cfg.headless, planLimit: planLimit({ used: monitor.profiles.length }), planLimitStated: planLimitInfo().stated, planLimitSource: planLimitInfo().source, warnDays: WARN_DAYS, clientHints: canWriteClientHints(ads), needsMeasured: hostNeedsMeasuredBundle(), keepProxy: true,  jobSteps: true, nameEmail: true, maxCreate: MAX_CREATE, createVaultEmails: CREATE_VAULT_EMAILS, maxTabs: MAX_TABS, startTabs: store.settings.startTabs ?? [], proxyLimit: store.settings.proxyLimit ?? 1, proxyShareLimit: store.settings.proxyShareLimit ?? 5, lang: settingsView(store).lang },
  };
}

function serveStatic(res, pathname) {
  const entry = STATIC[pathname];
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }
  let body = fs.readFileSync(path.join(PUBLIC_DIR, entry[0]), 'utf8');
  if (entry[0] === 'index.html') body = body.replace('__UI_TOKEN__', token).replace('<html lang="vi">', `<html lang="${htmlLang(store.settings.lang)}">`);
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

/** A write through the dashboard makes the copies it can change old: before it and after it (server-wiring.js). */
const guarded = guardWrites({ get sources() { return sources; }, get newProfileConfig() { return newProfileConfig; } });
const api = (req, res, url) => guarded(req.method, url.pathname, () => route(req, res, url));

async function route(req, res, url) {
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
  if (method === 'GET' && pathname === '/api/vault') {
    if (!sources) return sendJson(res, 200, { vault: await buildVault({ ads, monitor, state, store }) });
    const r = await sources.vault.read({ fresh: url.searchParams.has('fresh') });
    return sendJson(res, 200, { vault: withoutHidden(r.value), ...marks(r), mailError: Boolean(sources.mailboxes.swr.error) });
  }
  if (method === 'GET' && pathname === '/api/settings') return sendJson(res, 200, { settings: settingsView(store) });
  if (method === 'POST' && pathname === '/api/settings') {
    const body = await readJson(req);
    const out = {};
    if (body.proxyLimit !== undefined) store.setProxyLimit(body.proxyLimit);
    if (body.proxyShareLimit !== undefined) store.setProxyShareLimit(body.proxyShareLimit);
    if (body.emailApiKey) out.mail = await setEmailApiKey(body.emailApiKey);
    return sendJson(res, 200, { settings: settingsView(store), ...out });
  }
  // Its own address: a language changes no data, so no copy goes old for it (server-wiring.js).
  if (method === 'POST' && pathname === '/api/language') {
    store.setLang((await readJson(req)).lang);
    return sendJson(res, 200, { lang: store.settings.lang });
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
  if (method === 'GET' && pathname === '/api/score-facts') {
    // The browser values behind one profile's score, read from what is already saved (score-facts.js). Opens and scores nothing.
    const id = String(url.searchParams.get('id') ?? '');
    const found = latestBundle(id);
    const within = (p) => Promise.race([p, new Promise((r) => setTimeout(r, 3000, null))]).catch(() => null);
    const uaRead = within(ads.getUAString(id)); // AdsPower down: the value stays unread
    const profile = monitor.profile(id);
    // An open profile also gives what it was launched with (owner 2026-12-08: a profile with no bundle showed nothing).
    // Only read from a browser already open on this computer: nothing is opened. Bounded, and a failure leaves it out.
    let live = null;
    if (profile && monitor.openIds?.has(id)) {
      // One look at the process list (tries 1): a profile closed since the last poll is not waited for.
      const [pr, gpu] = await Promise.all([within(readBrowserProcess(id, { settings: true, tries: 1 })), within(readGpuLaunch(id))]);
      let engine = null;
      try { engine = engineVersionOf(id); } catch { /* no cache folder: unread */ }
      if (pr || gpu) live = liveFacts({ process: pr, gpu, engine });
    }
    const liveUa = await uaRead;
    const facts = buildScoreFacts({ profile, score: latestScores(state).get(id), gate: state.gate?.[id], os: state.profileOs?.[id], bundle: found?.bundle, bundleFile: found?.file, liveUa, live });
    return sendJson(res, 200, { facts });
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
  if (method === 'GET' && pathname === '/api/new-profile') return sendJson(res, 200, { view: newProfileConfig.get({ country: url.searchParams.get('country'), fresh: url.searchParams.has('fresh') }), kernels: { settings: ads.getKernelSettings() } }); // the Chrome shares ride along: the screen draws from this one answer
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
  // From the copy at once (`stale` while a newer one is being built); `?fresh=1` is "Đọc lại": built after now.
  if (method === 'GET' && pathname === '/api/proxy-countries') return sendJson(res, 200, await newProfileConfig.proxies({ fresh: url.searchParams.has('fresh') }));
  // Domains of the email system, roots with their subdomains (no key, no address).
  if (method === 'GET' && pathname === '/api/mail/domains') {
    const r = sources ? await sources.domains.read({ fresh: url.searchParams.has('fresh') }) : { value: await mailDomains({ fresh: url.searchParams.has('fresh') }), stale: false, age: 0, error: false };
    if (!r.value) throw new HttpError(400, 'Chưa có API key email');
    return sendJson(res, 200, { ...r.value, ...marks(r) });
  }
  if (method === 'GET' && pathname === '/api/mailboxes') {
    const r = sources ? await sources.mailboxes.read({ fresh: url.searchParams.has('fresh') }) : { value: await mailboxes({ fresh: url.searchParams.has('fresh') }), stale: false, age: 0, error: false };
    if (!r.value) throw new HttpError(400, 'Chưa có API key hệ thống email: nhập trong Cài đặt');
    const inVault = new Set(store.all().map((a) => a.email));
    return sendJson(res, 200, { mailboxes: r.value.map((m) => ({ ...m, inVault: inVault.has(m.email) })), ...marks(r) });
  }
  if (method === 'GET' && pathname === '/api/kernels') {
    // ?light=1: only the saved shares (a local file), for Cài đặt › Cấu hình: no AdsPower list is read before the tab shows.
    if (url.searchParams.has('light')) return sendJson(res, 200, { kernels: { settings: ads.getKernelSettings() } });
    return sendJson(res, 200, { kernels: await kernelOverview(ads, monitor, store, { fresh: url.searchParams.has('fresh') }) });
  }
  if (method === 'POST' && pathname === '/api/kernels') {
    // Validation and saving are src/browser/adspower/'s (saveKernelSettings); errors come back in Vietnamese.
    const body = await readJson(req);
    const versions = Array.isArray(body.versions) ? body.versions.map((x) => ({ version: String(x.version), weight: Number(x.weight) })) : [];
    await saveKernels(ads, versions);
    // Only what was saved (as ?light=1): the overview reads every profile from AdsPower (~3 s) and the page does not need it here.
    return sendJson(res, 200, { kernels: { settings: ads.getKernelSettings() } });
  }
  if (method === 'POST' && pathname === '/api/accounts/add') return sendJson(res, 200, await actions.addEmails(await readJson(req)));
  if (method === 'POST' && pathname === '/api/accounts/restore') return sendJson(res, 200, actions.restoreEmail(await readJson(req)));
  if (method === 'POST' && pathname === '/api/accounts/proxy-changed') {
    const out = actions.proxyChanged(await readJson(req));
    newProfileConfig.forget();
    return sendJson(res, 200, out);
  }
  if (method === 'POST' && pathname === '/api/trash/hide') {
    // "Xóa khỏi danh sách" (hidden-trash.js): the owner typed CONFIRM; only hides here, AdsPower is not asked to delete
    const body = await readJson(req);
    const bin = await recycleBinCached(ads); // the vault's last reading (a minute old at most): a fresh one takes ~8 s
    const out = hideTrash({ profileIds: body.profileIds, confirm: body.confirm, bin, listed: new Set(monitor.profiles.map((p) => p.id)), store, busy: new Set(jobs.claims.keys()) });
    forgetRecycleBin();
    sources?.invalidate();
    monitor.publish();
    return sendJson(res, 200, out);
  }
  if (method === 'POST' && pathname === '/api/accounts/unlink') return sendJson(res, 200, actions.unlinkEmail(await readJson(req)));
  if (method === 'POST' && pathname === '/api/profiles/remark') return sendJson(res, 200, await saveRemark(await readJson(req)));
  if (method === 'POST' && pathname === '/api/profiles/show-window') return sendJson(res, 200, await showWindow(await readJson(req)));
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

// A write (any method but GET) is something the person just did: its AdsPower calls, and the job it starts, go
// before the dashboard's own polling in the queue (limiter.js).
const server = http.createServer((req, res) => (req.method === 'GET' ? handle(req, res) : urgently(() => handle(req, res))));

async function handle(req, res) {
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
}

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
    sources?.touchAll(); // the copies read from the file are renewed now
    proxyBook.warm(); // the list of proxies, built once now: the first open of Cài đặt › Proxy is not slow
  }, 1500);
});

// While a page is open the copies are kept fresh: whatever is old is renewed (a copy that is current costs nothing).
const background = setInterval(() => { if (hub.size) { sources?.touchAll(); proxyBook.cachedList().catch(() => {}); newProfileConfig.get(); } }, 30_000);
background.unref();

const shutdown = createShutdown({ db, jobs, persist, store, probing: actions.probing, stopProbing: actions.stopProbing });
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
