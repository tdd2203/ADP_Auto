// Build a NEW profile from a bundle: same cookies, UA and proxy as the source profile.
import { TEST_PREFIX } from '../adspower/index.js';
import { markedUnchecked, remarkFailed } from '../adspower/gate-mark.js';
import { toImportCookies, parseExportedCookies } from './cookies.js';
import { validateBundle } from './bundle.js';
import { noiseModesForSeeds, settingsForBundle, screenForRebuild } from './settings.js';
import { detectHostOs, HOST_TRAITS } from '../../platform/index.js';
import { kernelCheck, allowedKernels, proxyProblem } from './export.js';
import { canCopySeeds, writeSeeds, canWriteClientHints, clientHintsForBundle, configFromMeasurement } from './fingerprint.js';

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
 * The other three modes follow the seeds the same way: noiseModesForSeeds (settings.js).
 */
export function audioModeForSeeds(seeds) {
  return noiseModesForSeeds(seeds).audio;
}

/**
 * fingerprint_config of a profile recreated from this bundle. Pure. Later entries win; UA and kernel are last
 * (rule 7: always explicit and on the same major version, never "latest"). Hardware is derived again from the
 * measurement, so bundles exported when only six core counts were known get 10 / 12 / 20 / 24 back too.
 * `os`: the host the profile is built on (screenForRebuild); without it only what the bundle carries.
 */
export function rebuildFingerprint(bundle, kernel, { os = null } = {}) {
  const measured = bundle.fingerprint?.measured;
  const settings = settingsForBundle(bundle);
  const screen = screenForRebuild(bundle, os);
  const fp = {
    ...(bundle.config.fingerprint_config ?? {}),
    ...(measured ? configFromMeasurement(measured, { os: os ?? undefined }).config : {}),
    ...settings.config,
    ...(screen.screen_resolution ? { screen_resolution: screen.screen_resolution } : {}),
    ...noiseModesForSeeds(bundle.noise?.seeds),
    ua: bundle.config.ua,
    browser_kernel_config: kernel,
  };
  // Part of webgl_config, so only where the GPU strings are pinned too; a new object, the bundle's stays as it was.
  if (settings.webgpu_switch && fp.webgl_config) fp.webgl_config = { ...fp.webgl_config, webgpu: { webgpu_switch: settings.webgpu_switch } };
  return fp;
}

/** Run one write on the just-created profile; a failure is reported, not thrown (the profile may be a real one). */
async function tryWrite(fn) {
  try {
    await fn();
    return { written: true };
  } catch (err) {
    return { written: false, error: err.message };
  }
}

/**
 * Refuses, before anything is created, a bundle this host cannot build a coherent profile from: on macOS one without
 * a measurement of the source (round 3: the profile reported 800x600 dpr 1, x86, 4 cores and fr-FR, and the gate
 * could only answer "not-measured").
 * @throws {Error} err.code = 'UNMEASURED_BUNDLE'
 */
export function assertBundleBuildable(bundle, os) {
  if (!HOST_TRAITS[os]?.rebuildNeedsMeasurement || bundle.fingerprint?.measured) return;
  const err = new Error(
    `Not creating a profile from bundle of ${bundle.source.profile_id}: it has no measurement of the source, and on macOS ` +
    'a profile built without one does not look like a Mac (measured: screen 800x600 dpr 1, architecture x86, 4 cores, fr-FR). ' +
    'Nothing was created. Export the source again with the measurement: node src/cli/index.js export <profile_id> --measure ' +
    '(it opens the profile once, hidden). If the source was deleted less than 30 days ago, restore it from the recycle bin ' +
    '(restore without --recreate) and export it then.',
  );
  err.code = 'UNMEASURED_BUNDLE';
  throw err;
}

/**
 * @param {import('../adspower/index.js').AdsPower} ads
 * @param {import('./bundle.js').Bundle} bundle
 * @param {object} [options]
 * @param {boolean} [options.test]  name starts with TEST_PREFIX, goes to Ungrouped (test cleanup may delete it),
 *                                   and uses a test proxy (ads.testProxy()) instead of the source's proxy
 * @param {string} [options.name]   default: the source profile's name
 * @param {string} [options.groupId] default: the source profile's group
 * @param {string} [options.lock]   why the source must not be used (verify gate): the new profile is marked the same.
 *   null: the caller knows it passed. Default: decided by the mark in the source's remark
 * @param {'windows'|'mac'} [options.os] default: this host
 * @returns {Promise<{profile_id:string, profile_no:string, name:string, noiseSeeds:object|null, clientHints:object|null, cookieCount:number, cookieCheck:object}>}
 *   clientHints: null (bundle has no uaData), or {written:true, fields} / {written:false, error}.
 *   launchArgs, languages: null (the bundle has none), or {written:true} / {written:false, error}.
 */
export async function importBundle(ads, bundle, options = {}) {
  validateBundle(bundle);
  const os = options.os ?? detectHostOs();
  assertBundleBuildable(bundle, os);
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
  const screen = screenForRebuild(bundle, os);
  const baseName = options.name ?? bundle.source.name ?? '';
  // Add the test prefix once: a bundle exported from a TEST profile already carries it.
  const needsPrefix = options.test && !baseName.startsWith(TEST_PREFIX);
  const name = (needsPrefix ? `${TEST_PREFIX} ${baseName}` : baseName).trim().slice(0, 100);
  const groupId = String(options.groupId ?? (options.test ? '0' : bundle.source.group_id || '0'));

  const params = {
    group_id: groupId,
    name,
    // Rebuilt from a profile that never passed the verify gate: the same bad machine, so it is created with the
    // same mark. Part of the create, so it holds even when a later step fails; nothing is changed afterwards.
    remark: `${(options.lock === undefined ? markedUnchecked(bundle.source) : options.lock) ? `${remarkFailed([options.lock || 'profile gốc'])} · ` : ''}Restored from ${bundle.source.profile_id} (#${bundle.source.profile_no}), bundle ${bundle.exported_at}`,
    // No repeat_config: the CLI schema only accepts a string ("0"), while the v2 API answers
    // "repeat_config must be an array" (measured 2026-11-14). Omitted = API default (allow duplicates).
    // TEST copies never use the source's proxy (it may belong to a real profile) nor the real IP:
    // they get a shared test proxy (ADS_TEST_PROXY_IDS). Real imports keep the source's proxy.
    ...(options.test
      ? ads.testProxy()
      : { user_proxy_config: bundle.config.user_proxy_config }), // checked above: never no_proxy
    fingerprint_config: rebuildFingerprint(bundle, kernel, { os }),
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
  // Client hints (uaData: platformVersion, architecture...): without them a pinned UA gives the UA's
  // platformVersion (noise session, 2026-11-15). Written after create like the seeds. Unlike the seeds, a
  // wrapper without the writer does not stop the recreate: the result says they were not written.
  const hints = clientHintsForBundle(bundle);
  let clientHints = null;
  if (hints) {
    if (!canWriteClientHints(ads)) {
      clientHints = { written: false, error: 'the wrapper has no writeClientHints yet' };
    } else {
      try {
        await ads.writeClientHints(created.profile_id, hints);
        clientHints = { written: true, fields: Object.keys(hints) };
      } catch (err) {
        clientHints = { written: false, error: err.message };
      }
    }
  }
  // Not create-browser fields (launch args) or dropped by the CLI there (languages): written like the seeds,
  // before the first open. The source's own list (what its sites have been seeing), minus an injected fr-FR.
  const settings = settingsForBundle(bundle);
  const launchArgs = screen.launch_args
    ? await tryWrite(() => ads.updateProfile(created.profile_id, { launch_args: screen.launch_args }))
    : null;
  const languages = settings.languages
    ? await tryWrite(() => ads.writeLanguages(created.profile_id, { language: settings.languages, language_switch: '0', page_language_switch: '1' }))
    : null;
  const cookieCheck = await checkStoredCookies(ads, created.profile_id, cookies);
  return {
    profile_id: created.profile_id, profile_no: created.profile_no, name,
    kernel: created.chrome_version ?? kernel.version,
    kernel_pick: created.kernel_pick ?? null, // 'named' expected: a recreate never takes the new-profile quota
    noiseSeeds,
    clientHints,
    launchArgs,
    rebuildGaps: screen.gap ? [screen.gap] : [],
    languages,
    languagesCleaned: settings.languagesCleaned && languages.written, // the injected fr-FR was dropped (settingsForBundle)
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
