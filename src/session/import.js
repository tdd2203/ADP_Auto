// Build a NEW profile from a bundle: same cookies, UA and proxy as the source profile.
import { TEST_PREFIX } from '../adspower/index.js';
import { toImportCookies, parseExportedCookies } from './cookies.js';
import { validateBundle } from './bundle.js';
import { kernelCheck, allowedKernels } from './export.js';

/**
 * Rule 7 (CLAUDE.md): kernel for a profile recreated from this bundle = the source's own version, or throw.
 * Recomputed from the UA and "Last Version" stored in the bundle, so bundles written before the rule
 * (whose fingerprint_config says "latest" or "ua_auto") are pinned correctly too.
 * Not downloaded: ads.createProfile refuses it before creating anything.
 * @param {string[]} [allowed] allowedKernels(ads): versions in the kernel settings
 */
export function kernelForBundle(bundle, allowed) {
  const check = kernelCheck(bundle.config?.ua, bundle.config?.engine_version, { allowed });
  if (check.problem) {
    throw new Error(`Not creating a profile from bundle of ${bundle.source?.profile_id}: ${check.problem}.`);
  }
  return { type: 'chrome', version: check.version };
}

/**
 * @param {import('../adspower/index.js').AdsPower} ads
 * @param {import('./bundle.js').Bundle} bundle
 * @param {object} [options]
 * @param {boolean} [options.test]  name starts with TEST_PREFIX, goes to Ungrouped (test cleanup may delete it),
 *                                   and uses a test proxy (ads.testProxy()) instead of the source's proxy
 * @param {string} [options.name]   default: the source profile's name
 * @param {string} [options.groupId] default: the source profile's group
 * @returns {Promise<{profile_id:string, profile_no:string, name:string, cookieCount:number, cookieCheck:object}>}
 */
export async function importBundle(ads, bundle, options = {}) {
  validateBundle(bundle);
  // Named version: createProfile pins UA = kernel to it and does not count it in the new-profile quota.
  const kernel = kernelForBundle(bundle, allowedKernels(ads)); // throws before anything is created
  const cookies = toImportCookies(bundle.cookies);
  const baseName = options.name ?? bundle.source.name ?? '';
  // Add the test prefix once: a bundle exported from a TEST profile already carries it.
  const needsPrefix = options.test && !baseName.startsWith(TEST_PREFIX);
  const name = (needsPrefix ? `${TEST_PREFIX} ${baseName}` : baseName).trim().slice(0, 100);
  const groupId = String(options.groupId ?? (options.test ? '0' : bundle.source.group_id || '0'));

  const params = {
    group_id: groupId,
    name,
    remark: `Restored from ${bundle.source.profile_id} (#${bundle.source.profile_no}), bundle ${bundle.exported_at}`,
    // No repeat_config: the CLI schema only accepts a string ("0"), while the v2 API answers
    // "repeat_config must be an array" (measured 2026-11-14). Omitted = API default (allow duplicates).
    // TEST copies never use the source's proxy (it may belong to a real profile) nor the real IP:
    // they get a shared test proxy (ADS_TEST_PROXY_IDS). Real imports keep the source's proxy.
    ...(options.test
      ? ads.testProxy()
      : { user_proxy_config: bundle.config.user_proxy_config ?? { proxy_soft: 'no_proxy' } }),
    // UA and kernel always passed explicitly and on the same major version (rule 7): never "latest".
    fingerprint_config: { ...(bundle.config.fingerprint_config ?? {}), ua: bundle.config.ua, browser_kernel_config: kernel },
  };
  if (cookies.length) params.cookie = JSON.stringify(cookies);

  const created = await ads.createProfile(params);
  const cookieCheck = await checkStoredCookies(ads, created.profile_id, cookies);
  return {
    profile_id: created.profile_id, profile_no: created.profile_no, name,
    kernel: created.chrome_version ?? kernel.version,
    kernel_pick: created.kernel_pick ?? null, // 'named' expected: a recreate never takes the new-profile quota
    cookieCount: cookies.length, cookieCheck,
  };
}

const cookieKey = (c) => `${c.domain}|${c.path || '/'}|${c.name}`;

/**
 * Read back what AdsPower stored for the new profile and compare it with what we sent.
 * Reports cookie keys (domain|path|name) only, never values.
 */
export async function checkStoredCookies(ads, profileId, expected) {
  const stored = parseExportedCookies(await ads.getCookies(profileId));
  const byKey = new Map(stored.map((c) => [cookieKey(c), c]));
  const missing = [];
  const valueDiff = [];
  for (const c of expected) {
    const got = byKey.get(cookieKey(c));
    if (!got) missing.push(cookieKey(c));
    else if (got.value !== c.value) valueDiff.push(cookieKey(c));
  }
  const sent = new Set(expected.map(cookieKey));
  const extra = stored.map(cookieKey).filter((k) => !sent.has(k));
  return { ok: missing.length === 0 && valueDiff.length === 0, sent: expected.length, stored: stored.length, missing, valueDiff, extra };
}
