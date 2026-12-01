// Build a NEW profile from a bundle: same cookies, UA and proxy as the source profile.
import { TEST_PREFIX } from '../adspower/index.js';
import { toImportCookies, parseExportedCookies } from './cookies.js';
import { validateBundle } from './bundle.js';
import { kernelCheck, allowedKernels, proxyProblem } from './export.js';
import { canCopySeeds, writeSeeds } from './fingerprint.js';
import { cleanLanguagesForProfile } from './proxy-country.js';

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
 * fingerprint_config.audio for a profile recreated from these seeds, or undefined (bundle without seeds).
 * Measured by the noise / API sessions 2026-11-15: a profile has an audio_id only when it was created with
 * audio:'1', and with audio noise off every profile has the same audio hash. createProfile now defaults
 * audio to '1', so a source WITHOUT audio_id must be recreated with audio:'0' (else the copy gets audio
 * noise the source never had), and one with audio_id with audio:'1' (then writeNoiseSeeds sets the value).
 * Only audio is mapped: for canvas / webgl image / client rects "null seed = mode off" was not measured.
 */
export function audioModeForSeeds(seeds) {
  if (!seeds || !('audio_id' in seeds)) return undefined;
  return seeds.audio_id === null ? '0' : '1';
}

/**
 * @param {import('../adspower/index.js').AdsPower} ads
 * @param {import('./bundle.js').Bundle} bundle
 * @param {object} [options]
 * @param {boolean} [options.test]  name starts with TEST_PREFIX, goes to Ungrouped (test cleanup may delete it),
 *                                   and uses a test proxy (ads.testProxy()) instead of the source's proxy
 * @param {string} [options.name]   default: the source profile's name
 * @param {string} [options.groupId] default: the source profile's group
 * @param {boolean} [options.cleanLanguages] default true: after create, detect the proxy's exit country
 *   and pin a clean navigator.languages (drops the injected fr-FR that matches neither IP nor timezone).
 *   Opens the profile once, hidden. Fail-safe: a detection/write problem is reported in `languagePin`,
 *   never thrown. The recreate-with-cache path (restoreProfile) passes false and cleans after the cache
 *   is restored, to keep the delicate priming/copy fingerprint recipe (cache.js) untouched.
 * @param {object} [options.env] environment for optional IP-geo fallback config (default process.env)
 * @returns {Promise<{profile_id:string, profile_no:string, name:string, cookieCount:number, cookieCheck:object, languagePin:object|null}>}
 */
export async function importBundle(ads, bundle, options = {}) {
  validateBundle(bundle);
  // Named version: createProfile pins UA = kernel to it and does not count it in the new-profile quota.
  const kernel = kernelForBundle(bundle, allowedKernels(ads)); // throws before anything is created
  // Proxy is mandatory (owner's rule): a real import uses the source's proxy and stops when it has none.
  const proxy = options.test ? null : proxyProblem(bundle.config.user_proxy_config);
  if (proxy) throw new Error(`Not creating a profile from bundle of ${bundle.source.profile_id}: ${proxy}.`);
  const seeds = bundle.noise?.seeds ?? null;
  if (seeds && !canCopySeeds(ads)) {
    throw new Error('The bundle carries noise seeds but the wrapper cannot write them (writeNoiseSeeds missing). Nothing was created.');
  }
  const cookies = toImportCookies(bundle.cookies);
  const baseName = options.name ?? bundle.source.name ?? '';
  // Add the test prefix once: a bundle exported from a TEST profile already carries it.
  const needsPrefix = options.test && !baseName.startsWith(TEST_PREFIX);
  const name = (needsPrefix ? `${TEST_PREFIX} ${baseName}` : baseName).trim().slice(0, 100);
  const groupId = String(options.groupId ?? (options.test ? '0' : bundle.source.group_id || '0'));

  // TEST copies never use the source's proxy (it may belong to a real profile) nor the real IP:
  // they get a shared test proxy (ADS_TEST_PROXY_IDS). Real imports keep the source's proxy.
  // Captured once so the language-cleaning step below can identify the same proxy for its cache key.
  const proxyParams = options.test ? ads.testProxy() : { user_proxy_config: bundle.config.user_proxy_config };
  const params = {
    group_id: groupId,
    name,
    remark: `Restored from ${bundle.source.profile_id} (#${bundle.source.profile_no}), bundle ${bundle.exported_at}`,
    // No repeat_config: the CLI schema only accepts a string ("0"), while the v2 API answers
    // "repeat_config must be an array" (measured 2026-11-14). Omitted = API default (allow duplicates).
    ...proxyParams, // checked above: never no_proxy
    // UA and kernel always passed explicitly and on the same major version (rule 7): never "latest".
    // audio: same noise mode as the source (see audioModeForSeeds); left to the wrapper default without seeds.
    fingerprint_config: {
      ...(bundle.config.fingerprint_config ?? {}),
      ua: bundle.config.ua,
      browser_kernel_config: kernel,
      ...(audioModeForSeeds(seeds) ? { audio: audioModeForSeeds(seeds) } : {}),
    },
  };
  if (cookies.length) params.cookie = JSON.stringify(cookies);

  const created = await ads.createProfile(params);
  // Noise seeds are ignored by create: written right after it, before the profile is ever opened.
  // A failure leaves the profile in place (it may be a real one) and is reported, not hidden.
  let noiseSeeds = null;
  if (seeds) {
    try {
      await writeSeeds(ads, created.profile_id, seeds);
      noiseSeeds = { written: true };
    } catch (err) {
      noiseSeeds = { written: false, error: err.message };
    }
  }
  const cookieCheck = await checkStoredCookies(ads, created.profile_id, cookies);

  // Pin a clean navigator.languages by the proxy's exit country (drops AdsPower's injected fr-FR). Opens
  // the profile once; fail-safe (never throws — the profile already exists and may be a real account).
  // Off when the caller will restore a cache afterwards (restoreProfile cleans after the cache copy).
  let languagePin = null;
  if (options.cleanLanguages !== false) {
    // cleanLanguagesForProfile is fail-safe by contract; the extra guard makes sure a real-account
    // create is never reported as failed because of language cleaning.
    try {
      languagePin = await cleanLanguagesForProfile(ads, created.profile_id, {
        proxyId: proxyParams.proxyid,
        proxyConfig: proxyParams.user_proxy_config,
        env: options.env ?? process.env,
      });
    } catch (err) {
      languagePin = { applied: false, error: err.message };
    }
  }

  return {
    profile_id: created.profile_id, profile_no: created.profile_no, name,
    kernel: created.chrome_version ?? kernel.version,
    kernel_pick: created.kernel_pick ?? null, // 'named' expected: a recreate never takes the new-profile quota
    noiseSeeds,
    languagePin,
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
