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
// Removed emails (accounts.js) are listed apart too: waiting to be purged, then history only. Their
// deleted profiles and saved bundles are not shown as "unlinked" - they belong to the removed email.
//
// Measured 2026-11-15 on this machine (TEST profiles): the plan allows 22 profiles; a profile in the
// recycle bin does NOT use a slot (create after delete succeeded at 22/22); restore-recycle-bin is
// refused at 22/22 ("after restoration the number of profiles exceeds the package limit").
import { RECYCLE_DAYS } from '../browser/session/index.js';
import { listBundles } from './bundles.js';
import { savedProxies, proxyUsage, proxyHistory, proxyIdOf, isTestEmail, profileNameFor, REMOVE_GRACE_DAYS } from './accounts.js';
import { mailboxes } from './settings.js';
import { publicGate } from './new-profile-gate.js';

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
  return { at: report.at, verdict: report.verdict, summary: report.summary, bundleFile: report.bundleFile, recreated: report.recreated, gate: report.gate ? { verdict: report.gate.verdict, passed: report.gate.passed, total: report.gate.total } : null };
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
  // Right after a server restart the profile list is not loaded yet: every count would read 0.
  if (!monitor.profilesAt) await monitor.tick({ full: true });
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
  const removedList = store.removed();
  const history = proxyHistory(proxies, removedList);
  const limit = store.settings.proxyLimit;
  const proxyView = (id) => {
    const p = proxies.find((x) => x.id === id);
    return p ? { id, type: p.type, host: p.host, test: p.test, used: usage.get(id).count, limit, needsChange: Boolean(history.get(id)?.needsChange) } : { id, missing: true };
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
      nameMismatch: st.status === 'active' && st.profile.name !== profileNameFor(acc.email),
      proxy: acc.proxyId ? proxyView(acc.proxyId) : null,
      bundle: acc.profileId ? bundles.get(acc.profileId) ?? null : null,
      fidelity: acc.profileId ? fidelitySummary(state.fidelity[acc.profileId]) : null,
      gate: publicGate(state.gate?.[acc.profileId], monitor.profile(acc.profileId)),
      login: acc.profileId ? state.login[acc.profileId] ?? {} : {},
      mailbox: boxes ? (box ? { found: true, expiresAt: box.expiresAt, suspended: box.suspended, tag: box.tag, category: box.category } : { found: false }) : null,
    };
  });

  // Profiles no email claims: current ones, the recycle bin (test leftovers skipped) and bundles.
  const linked = new Set(accountsList.map((a) => a.profileId).filter(Boolean));
  for (const t of removedList) for (const id of t.profileIds ?? []) linked.add(id);
  const unlinked = [];
  const seen = new Set();
  const push = (id, extra) => {
    if (linked.has(id) || seen.has(id)) return;
    seen.add(id);
    unlinked.push({ ...profileState(id, ctx), bundle: bundles.get(id) ?? null, fidelity: fidelitySummary(state.fidelity[id]), gate: publicGate(state.gate?.[id], monitor.profile(id)), ...extra });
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
    // users: the vault emails on this proxy (with the profile number when it has one), then
    // profiles outside the vault that use the same host:port.
    proxies: proxies.map((p) => {
      const u = usage.get(p.id);
      const emails = u.accounts.map((e) => {
        const acc = accountsList.find((a) => a.email === e);
        const prof = acc?.profileId ? monitor.profile(acc.profileId) : null;
        return prof ? `#${prof.no} ${e}` : e;
      });
      const h = history.get(p.id);
      return {
        id: p.id, type: p.type, host: p.host, port: p.port, test: p.test, used: u.count, accounts: u.accounts.length, others: u.profiles, users: [...emails, ...u.profiles],
        // emails the owner removed that ran on this proxy; needsChange: not handed to new accounts until changed
        removed: (h?.emails ?? []).map((t) => ({ email: t.email, removedAt: t.removedAt, changed: Boolean(t.proxyChangedAt) })),
        needsChange: Boolean(h?.needsChange),
      };
    }),
    graceDays: REMOVE_GRACE_DAYS,
    removed: removedList.map((t) => ({
      email: t.email,
      isTest: isTestEmail(t.email),
      removedAt: t.removedAt,
      purgeAt: t.purgeAt,
      purgedAt: t.purgedAt ?? null,
      daysLeft: t.purgedAt ? 0 : Math.max(0, Math.round(((t.purgeAt - Date.now()) / 86_400_000) * 10) / 10),
      profileNo: t.profileNo,
      proxyId: t.proxyId,
      proxyLabel: t.proxyLabel,
      proxyNeedsChange: Boolean(t.proxyId && history.get(t.proxyId)?.needsChange && !t.proxyChangedAt),
      proxyMissing: Boolean(t.proxyId && !proxies.some((x) => x.id === t.proxyId)),
    })),
    mail: { configured: Boolean(process.env.EMAIL_API_KEY), error: mailError, mailboxes: boxes ? boxes.length : null },
    canCreate: true,
    accounts,
    unlinked,
    at: Date.now(),
  };
}
