// Account vault, built around the owner's email list (accounts.js): one email = one account = at
// most one profile at a time. Each account's profile is
//   none     - no profile linked yet ("Tạo profile" or link an existing one)
//   active   - the linked profile exists in AdsPower
//   stored   - the linked profile was deleted and is still in the AdsPower recycle bin: restoring it
//              brings back the SAME profile (identical fingerprint), within RECYCLE_DAYS of the delete
//   expired  - deleted and gone from the recycle bin, a bundle exists: only a recreate is left, and a
//              recreate changes the fingerprint values in NOT_COPYABLE (fidelity.js)
//   lost     - deleted, gone from the recycle bin, and no bundle
// Profiles and recycle-bin entries that no email claims are listed apart ("unlinked").
//
// Measured 2026-11-15 on this machine (TEST profiles): the plan allows 22 profiles; a profile in the
// recycle bin does NOT use a slot (create after delete succeeded at 22/22); restore-recycle-bin is
// refused at 22/22 ("after restoration the number of profiles exceeds the package limit").
import { RECYCLE_DAYS } from '../session/index.js';
import { listBundles } from './bundles.js';
import { savedProxies, proxyUsage, proxyIdOf, isTestEmail } from './accounts.js';
import { mailboxes } from './settings.js';
import { kernelApi } from './kernels.js';

export const PLAN_LIMIT = Number(process.env.UI_PROFILE_LIMIT) || 22;
export const WARN_DAYS = 5;

/** Every entry of the AdsPower recycle bin (100 per page). */
export async function recycleBin(ads) {
  const all = [];
  for (let page = 1; page < 100; page++) {
    const data = await ads.call('get-recycle-bin-list', { page, limit: 100 });
    const list = data?.list ?? [];
    all.push(...list);
    if (list.length < 100) break;
  }
  return all;
}

function daysLeft(item) {
  const at = Number(item.delete_time) * 1000;
  return at ? Math.round((RECYCLE_DAYS - (Date.now() - at) / 86_400_000) * 10) / 10 : null;
}

function fidelitySummary(report) {
  if (!report) return null;
  return { at: report.at, verdict: report.verdict, summary: report.summary, bundleFile: report.bundleFile, recreated: report.recreated };
}

/** Newest bundle per source profile; one that measured the fingerprint wins over a newer one that did not. */
export function baselineBundles() {
  const best = new Map();
  for (const b of listBundles()) {
    if (b.error) continue;
    const cur = best.get(b.source.id);
    if (!cur || (!cur.measured && b.measured)) best.set(b.source.id, b);
  }
  return best;
}

/** Where a profile id stands right now: active / stored / expired / lost, plus what we know of it. */
function profileState(id, { monitor, binById, bundles }) {
  const p = monitor.profile(id);
  if (p) return { status: 'active', profile: { id, no: p.no, name: p.name, groupName: p.groupName, open: monitor.openIds.has(id) } };
  const hit = binById.get(id);
  const b = bundles.get(id);
  const profile = hit
    ? { id, no: String(hit.profile_no ?? ''), name: String(hit.name ?? ''), groupName: String(hit.group_name ?? '') }
    : b
      ? { id, no: b.source.no, name: b.source.name, groupName: b.source.groupName }
      : { id, no: '', name: '', groupName: '' };
  if (hit) return { status: 'stored', profile, daysLeft: daysLeft(hit), deletedAt: Number(hit.delete_time) * 1000 || null };
  return { status: b ? 'expired' : 'lost', profile, deletedAt: b?.deletedAt ? Date.parse(b.deletedAt) : null };
}

export async function buildVault({ ads, monitor, state, store }) {
  const bin = await recycleBin(ads);
  const proxies = await savedProxies(ads);
  let boxes = null;
  let mailError = null;
  try {
    boxes = await mailboxes();
  } catch (err) {
    mailError = err.message;
  }
  const boxByEmail = new Map((boxes ?? []).map((m) => [m.email, m]));
  const binById = new Map(bin.map((x) => [String(x.profile_id), x]));
  const bundles = baselineBundles();
  const accountsList = store.all();
  const usage = proxyUsage(proxies, accountsList, monitor.profiles);
  const limit = store.settings.proxyLimit;
  const proxyView = (id) => {
    const p = proxies.find((x) => x.id === id);
    return p ? { id, type: p.type, host: p.host, test: p.test, used: usage.get(id).count, limit } : { id, missing: true };
  };
  const ctx = { monitor, binById, bundles };

  const accounts = accountsList.map((acc) => {
    const st = acc.profileId ? profileState(acc.profileId, ctx) : { status: 'none', profile: null };
    const box = boxByEmail.get(acc.email);
    return {
      email: acc.email,
      isTest: isTestEmail(acc.email),
      addedAt: acc.addedAt,
      ...st,
      nameMismatch: st.status === 'active' && st.profile.name !== acc.email,
      proxy: acc.proxyId ? proxyView(acc.proxyId) : null,
      bundle: acc.profileId ? bundles.get(acc.profileId) ?? null : null,
      fidelity: acc.profileId ? fidelitySummary(state.fidelity[acc.profileId]) : null,
      login: acc.profileId ? state.login[acc.profileId] ?? {} : {},
      mailbox: boxes ? (box ? { found: true, expiresAt: box.expiresAt, suspended: box.suspended, tag: box.tag, category: box.category } : { found: false }) : null,
    };
  });

  // Profiles no email claims: current ones, the recycle bin (test leftovers skipped) and bundles.
  const linked = new Set(accountsList.map((a) => a.profileId).filter(Boolean));
  const unlinked = [];
  const seen = new Set();
  const push = (id, extra) => {
    if (linked.has(id) || seen.has(id)) return;
    seen.add(id);
    unlinked.push({ ...profileState(id, ctx), bundle: bundles.get(id) ?? null, fidelity: fidelitySummary(state.fidelity[id]), ...extra });
  };
  for (const p of monitor.profiles) push(p.id, { isTest: p.isTest, proxyId: proxyIdOf(proxies, p) });
  for (const x of bin) if (!String(x.name ?? '').startsWith('TEST')) push(String(x.profile_id), { isTest: false });
  for (const [id, b] of bundles) push(id, { isTest: String(b.source.name).startsWith('TEST') });

  return {
    limit: PLAN_LIMIT,
    used: monitor.profiles.length,
    warnDays: WARN_DAYS,
    recycleDays: RECYCLE_DAYS,
    proxyLimit: limit,
    proxies: proxies.map((p) => ({ id: p.id, type: p.type, host: p.host, test: p.test, used: usage.get(p.id).count, accounts: usage.get(p.id).accounts.length, others: usage.get(p.id).profiles })),
    mail: { configured: Boolean(process.env.EMAIL_API_KEY), error: mailError, mailboxes: boxes ? boxes.length : null },
    // Rule 7: creating profiles needs the API session's kernel picker.
    canCreate: Boolean(kernelApi(ads).pick),
    accounts,
    unlinked,
    at: Date.now(),
  };
}
