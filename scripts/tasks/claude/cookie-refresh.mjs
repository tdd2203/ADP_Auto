// Periodic cookie refresh: open each profile, visit the site, check login status.
// Phase 1 (default): the visit refreshes server-side session cookies; report which are still logged in.
// Phase 2 (--login): when a profile is logged out, auto-login via email verification link.
//
// Usage:
//   node scripts/tasks/claude/cookie-refresh.mjs --site claude.ai --profile jXXXX [--profile jYYYY]
//   node scripts/tasks/claude/cookie-refresh.mjs --site claude.ai --group "Group Name"
//   node scripts/tasks/claude/cookie-refresh.mjs --site claude.ai --all
//
// With auto-login fallback:
//   node scripts/tasks/claude/cookie-refresh.mjs --site claude.ai --profile jXXXX --login --email me@domain.org
//
// Requires EMAIL_API_KEY in .env for --login (mail.magicskill.org temp-mail API).
//
// Options:
//   --show   open browser windows visibly (default: headless/hidden)
//   --dry    list profiles without refreshing
import { parseArgs } from 'node:util';
import { AdsPower } from '../../../src/browser/adspower/index.js';
import { markedUnchecked } from '../../../src/browser/adspower/gate-mark.js';
import { SITES } from '../../../src/browser/session/verify.js';
import { evaluateInNewTab } from '../../../src/browser/adspower/cdp.js';
import { loginSite, SITE_LOGINS } from '../../../src/tasks/claude/login.js';
import { EmailClient } from '../../../src/tasks/claude/email-client.js';
import { syncSessionCookies } from '../../../src/tasks/claude/cookie-store.js';
import { runStep } from '../../lib.mjs';

const { values } = parseArgs({
  allowPositionals: true,
  options: {
    site:    { type: 'string' },
    profile: { type: 'string', multiple: true },
    group:   { type: 'string' },
    all:     { type: 'boolean', default: false },
    login:      { type: 'boolean', default: false },
    email:      { type: 'string' },
    show:       { type: 'boolean', default: false },
    dry:        { type: 'boolean', default: false },
  },
});

if (!values.site) {
  console.error('--site <host> is required, e.g. --site claude.ai');
  process.exit(2);
}
if (!values.profile?.length && !values.group && !values.all) {
  console.error('Specify targets: --profile <id> (repeatable), --group <name>, or --all');
  process.exit(2);
}
if (values.login && !values.email) {
  console.error('--login requires --email <address>');
  process.exit(2);
}

const site = values.site;
const doLogin = values.login;
const email = values.email;
// proxy_detection '1' keeps AdsPower's start page (start.adspower.net, shows the proxy in use) as the
// first tab; '0' turns it into about:blank (measured 2026-12-01, TEST- profile, hidden).
const OPEN = { proxy_detection: '1', last_opened_tabs: '0' };

// ---- profile collection ---------------------------------------------------

/** Ids without the profiles that have not passed the verify gate: those are never opened or logged in to. */
function checked(list) {
  for (const p of list.filter(markedUnchecked)) console.log(`  skip ${p.profile_id}: has not passed the verify gate (see its remark)`);
  return list.filter((p) => !markedUnchecked(p)).map((p) => p.profile_id);
}

async function collectProfiles(ads) {
  if (values.profile?.length) {
    // Named one by one: a marked one is an error, an unknown one stays in the list and fails when it is opened.
    const marked = (await ads.listProfiles({ profile_id: values.profile })).filter(markedUnchecked);
    if (marked.length) throw new Error(`not refreshed, has not passed the verify gate (see its remark): ${marked.map((p) => p.profile_id).join(', ')}`);
    return values.profile;
  }
  if (values.group) {
    const groups = await ads.listGroups();
    const g = groups.find((x) => x.group_name === values.group);
    if (!g) throw new Error(`Group not found: ${values.group}. Available: ${groups.map((x) => x.group_name).join(', ')}`);
    return checked(await ads.listProfiles({ group_id: g.group_id }));
  }
  return checked(await ads.listProfiles());
}

// ---- refresh logic --------------------------------------------------------

function siteSpec(s) {
  if (SITES[s]) return SITES[s];
  return {
    url: `https://${s}/`,
    probe: `(async () => { await new Promise(r => setTimeout(r, 6000)); return { href: location.href, title: document.title }; })()`,
    loggedIn: () => null,
  };
}

async function refreshOne(ads, profileId, mail) {
  const spec = siteSpec(site);
  const session = await ads.openProfile(profileId, OPEN);
  try {
    if (!session.ws) throw new Error('open-browser returned no CDP websocket');

    // Phase 1: visit the site and check whether the session is still valid.
    // (claude.ai uses an absolute session expiry — visiting does NOT extend it —
    // so this confirms the session is alive rather than renewing it.)
    // evaluateInNewTab can throw when the site redirects (e.g. claude.ai/new → /login),
    // which destroys the CDP execution context. Treat that as "logged out".
    let page = null;
    let loggedIn = null;
    try {
      page = await evaluateInNewTab(session.ws, spec.probe, { url: spec.url, timeoutMs: 60_000 });
      loggedIn = spec.loggedIn(page);
    } catch (probeErr) {
      if (/navigated or closed|context was destroyed/i.test(probeErr.message)) {
        console.log(`  ${profileId}: probe lost context (likely redirected to login)`);
        loggedIn = false;
      } else {
        throw probeErr;
      }
    }

    if (loggedIn || loggedIn === null) {
      // Still logged in: keep the stored sessionKey/cookies current if it rotated.
      if (loggedIn && site === 'claude.ai') {
        await syncSessionCookies(session.ws, profileId, { email, log: console.log })
          .catch((e) => console.log(`  ${profileId}: cookie sync warning: ${e.message}`));
      }
      return { status: loggedIn ? 'ok' : 'unknown', href: page?.href };
    }

    // Logged out.
    if (!doLogin) return { status: 'logged-out', href: page?.href };

    if (!SITE_LOGINS[site]) {
      return { status: 'logged-out-no-handler', href: page.href, note: `No login handler for ${site}` };
    }

    // Phase 2: auto-login via verification link from email.
    console.log(`  ${profileId}: logged out → attempting login`);
    const lr = await loginSite(session.ws, site, { email, mail, log: console.log });
    // Fresh login issues a new sessionKey — save it (and the full cookie set).
    if (lr.success && site === 'claude.ai') {
      await syncSessionCookies(session.ws, profileId, { email, log: console.log })
        .catch((e) => console.log(`  ${profileId}: cookie sync warning: ${e.message}`));
    }
    return { status: lr.success ? 'logged-in' : 'login-failed', href: lr.href };
  } finally {
    await ads.closeAndConfirm(profileId).catch((e) => console.log(`  ${profileId}: close warning: ${e.message}`));
  }
}

// ---- main -----------------------------------------------------------------

async function main() {
  const ads = new AdsPower(values.show ? { headless: '0' } : {});

  if (!(await ads.status())) {
    throw new Error(`AdsPower Local API not reachable on port ${ads.cfg.port}. Check ADS_PORT in .env.`);
  }

  let mail = null;
  if (doLogin) {
    mail = new EmailClient();
    const { domains } = await mail.domains();
    console.log(`Email API connected (${domains.length} domains available)`);
  }

  const profiles = await collectProfiles(ads);
  console.log(`cookie-refresh: ${profiles.length} profile(s), site=${site}, login=${doLogin}`);

  if (values.dry) {
    for (const id of profiles) console.log(`  ${id}`);
    return;
  }

  const results = [];
  for (const id of profiles) {
    const entry = { profile_id: id };
    try {
      const r = await runStep(id, () => refreshOne(ads, id, mail));
      Object.assign(entry, r);
    } catch (err) {
      entry.status = 'error';
      entry.error = err.message;
    }
    results.push(entry);
  }

  // Summary
  console.log('\n--- Summary ---');
  const counts = {};
  for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
  console.log(JSON.stringify(counts));
  for (const r of results) {
    const extra = r.error ? ` ERROR: ${r.error}` : r.href ? ` ${r.href}` : '';
    console.log(`  ${r.profile_id}: ${r.status}${extra}`);
  }

  const failed = results.filter((r) => !['ok', 'unknown', 'logged-in'].includes(r.status));
  if (failed.length) {
    console.log(`\n${failed.length} profile(s) need attention.`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
