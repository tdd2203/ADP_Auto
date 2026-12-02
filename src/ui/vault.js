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
// Measured 2026-11-15 on this machine (TEST profiles): a profile in the recycle bin does NOT use a
// slot (create after delete succeeded at a full plan); restore-recycle-bin is refused on a full plan
// ("after restoration the number of profiles exceeds the package limit").
//
// Plan limit (owner 2026-12-02, "cập nhật theo API"): the AdsPower Local API / `ads` CLI has no call
// that returns the quota. The only signal is a refused create ("... exceeds the limit of 22 ...").
// So the limit is, in order: UI_PROFILE_LIMIT; else the number learned from the last such refusal
// (data/ui/plan-limit.json); else unknown (null). A live profile count above the resolved limit
// proves it wrong: unknown again. Unknown never blocks on our side: AdsPower decides.
import fs from 'node:fs';
import path from 'node:path';
import { RECYCLE_DAYS } from '../browser/session/index.js';
import { UI_DATA_DIR } from './state.js';
import { listBundles } from './bundles.js';
import { savedProxies, proxyUsage, proxyHistory, proxyIdOf, isTestEmail, profileNameFor, REMOVE_GRACE_DAYS } from './accounts.js';
import { mailboxes } from './settings.js';
import { publicGate } from './new-profile-gate.js';

export const PLAN_LIMIT_FILE = path.join(UI_DATA_DIR, 'plan-limit.json');
/** AdsPower's refusal of a create over the quota, e.g. "... exceeds the limit of 22, please delete ...". */
export const LIMIT_REFUSAL_RE = /exceeds the limit of (\d+)/i;
/** A restore refused for a full plan; carries no number. */
export const PACKAGE_LIMIT_RE = /exceeds the package limit/i;
export const UNKNOWN_LIMIT_TEXT = 'hạn mức chưa biết (AdsPower không trả qua API)';

const positiveInt = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** UI_PROFILE_LIMIT when set to a positive integer, else null. */
export function envLimit(env = process.env) {
  return positiveInt(env.UI_PROFILE_LIMIT);
}

/** The limit learned from AdsPower's last refusal: { limit, at, message } or null. */
export function learnedLimit(file = PLAN_LIMIT_FILE) {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    const limit = positiveInt(d?.limit);
    return limit ? { limit, at: d.at ?? null, message: String(d.message ?? '') } : null;
  } catch {
    return null;
  }
}

/**
 * Learn the quota from an AdsPower error message. Returns the number when the message is a quota
 * refusal (and stores it), else null. Never throws: a failed write only means it is not remembered.
 */
export function learnLimitFrom(message, { file = PLAN_LIMIT_FILE, now = Date.now() } = {}) {
  const m = LIMIT_REFUSAL_RE.exec(String(message ?? ''));
  const limit = m ? positiveInt(m[1]) : null;
  if (!limit) return null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ limit, at: now, message: String(message).slice(0, 500) }, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    /* not remembered; the number is still returned */
  }
  return limit;
}

/**
 * Where the plan limit stands: { limit (number|null), source ('env'|'learned'|null), learnedAt,
 * disproved: {limit, source} when the live count is above it }.
 */
export function planLimitInfo({ used = null, env = process.env, file = PLAN_LIMIT_FILE } = {}) {
  const fromEnv = envLimit(env);
  const learned = fromEnv ? null : learnedLimit(file);
  const limit = fromEnv ?? learned?.limit ?? null;
  const source = fromEnv ? 'env' : learned ? 'learned' : null;
  if (limit != null && Number.isFinite(used) && used > limit) return { limit: null, source: null, learnedAt: null, disproved: { limit, source } };
  return { limit, source, learnedAt: learned?.at ?? null, disproved: null };
}

/** The plan limit, or null when unknown (or proven wrong by `used`). */
export function planLimit(opts) {
  return planLimitInfo(opts).limit;
}

/** "25/52 · 27 chỗ trống" when the limit is known, "25 profile · hạn mức chưa biết (...)" when not. */
export function slotText(used, limit) {
  if (limit == null || used > limit) return `${used} profile · ${UNKNOWN_LIMIT_TEXT}`;
  return `${used}/${limit} · ${Math.max(0, limit - used)} chỗ trống`;
}

/**
 * Deprecated snapshot taken at load (env, else learned, else null). Kept for modules that still
 * import it; use planLimit({ used }) for the current value. No default of 22 any more.
 */
export const PLAN_LIMIT = planLimit();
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
  const plan = planLimitInfo({ used: monitor.profiles.length });

  return {
    limit: plan.limit, // null: unknown, the dashboard does not block on its own
    limitSource: plan.source,
    limitDisproved: plan.disproved,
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
