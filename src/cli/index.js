#!/usr/bin/env node
// Profile session transfer CLI.
//
//   export  <profile_id> [--measure] [--show] [--out file]   save cookies, UA, proxy (+ measured fingerprint) to data/bundles/
//   inspect <bundle.json> [--site host]             summary of a bundle, no secrets
//   import  <bundle.json> [--test] [--name N] [--group G]   always build a NEW profile from a bundle
//   retire  <profile_id> --yes [--show]             export (measured, noise seeds) + back up the browser data folder,
//                                                   read both back, then DELETE (rule 1: the only way a real profile is deleted)
//   restore <bundle.json> [--recreate] [--test] [--group G] [--no-cache]  recycle bin first (same profile), else recreate
//   verify  <profile_id> --site <host> [--show | --headless] open the profile and check it is logged in
//   compare <profile_id> <bundle.json>             open the profile once, compare its fingerprint with the bundle's measurement
//   country <profile_id> [--apply]                 open the profile, detect the proxy's exit country from its timezone; --apply pins clean navigator.languages
//
// import / restore --recreate pin a clean navigator.languages by the proxy's exit country (drop the
// injected fr-FR); pass --no-languages to leave AdsPower's default.
//
// Browser windows are hidden by default (ADS_HEADLESS in the wrapper); --show opens a visible window.
// --test profiles use the shared test proxies (ADS_TEST_PROXY_IDS), never a real profile's proxy.
// Rule 7: import / restore --recreate create on the source's own Chrome version (UA = kernel = its
// "Last Version"); a version not in the kernel settings or not downloaded stops with an error, and
// retire refuses to delete such a profile.
//
// Port and key come from .env (ADS_PORT, ADS_API_KEY) or the environment.
// Output never contains cookie values, proxy passwords or the API key.
import { parseArgs } from 'node:util';
import path from 'node:path';
import { AdsPower } from '../adspower/index.js';
import {
  exportProfile, importBundle, retireProfile, restoreProfile, verifyProfile,
  saveBundle, loadBundle, summarizeCookies, kernelCheck, allowedKernels, compareWithBundle, proxyProblem,
  seedsProblem, emptySeeds, detectExitCountry, cleanLanguagesForProfile,
} from '../session/index.js';

const USAGE = `Usage:
  export  <profile_id> [--measure] [--show] [--out file]
  inspect <bundle.json> [--site host]
  import  <bundle.json> [--test] [--name N] [--group G] [--no-languages]
  retire  <profile_id> --yes [--show]
  restore <bundle.json> [--recreate] [--test] [--name N] [--group G] [--no-cache] [--no-languages]
  verify  <profile_id> --site <host> [--show | --headless]
  compare <profile_id> <bundle.json>
  country <profile_id> [--apply]`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  allowNegative: true,
  options: {
    out: { type: 'string' },
    site: { type: 'string' },
    name: { type: 'string' },
    group: { type: 'string' },
    test: { type: 'boolean', default: false },
    headless: { type: 'boolean', default: false },
    show: { type: 'boolean', default: false },
    measure: { type: 'boolean' },
    cache: { type: 'boolean' },
    recreate: { type: 'boolean', default: false },
    yes: { type: 'boolean', default: false },
    languages: { type: 'boolean' }, // --no-languages leaves AdsPower's default navigator.languages
    apply: { type: 'boolean', default: false },
  },
});
const [command, target, second] = positionals;
const print = (obj) => console.log(JSON.stringify(obj, null, 2));

function describeBundle(bundle, file, site) {
  // Recomputed (not read from bundle.config.kernel) so bundles written before rule 7 are checked too,
  // against the current kernel settings. Offline: whether the kernel is downloaded is checked at create.
  const allowed = allowedKernels(new AdsPower());
  const kernel = kernelCheck(bundle.config.ua, bundle.config.engine_version, { allowed });
  if (kernel.problem) console.error(`Warning (rule 7): ${kernel.problem}. import/restore --recreate will refuse this bundle.`);
  const proxy = proxyProblem(bundle.config.user_proxy_config);
  if (proxy) console.error(`Warning (proxy mandatory): ${proxy}. import/restore --recreate will refuse this bundle (except --test).`);
  return {
    file: file && path.relative(process.cwd(), file),
    exported_at: bundle.exported_at,
    deleted_at: bundle.deleted_at ?? null,
    source: { profile_id: bundle.source.profile_id, profile_no: bundle.source.profile_no, name: bundle.source.name, group: bundle.source.group_name },
    layers: bundle.layers,
    ua: bundle.config.ua,
    chrome: {
      inUA: kernel.uaVersion,
      lastRun: kernel.engineVersion
        ?? ('engine_version' in bundle.config ? 'unknown (source never opened)' : 'not recorded (bundle older than this field)'),
      kernelForRecreate: kernel.version,
      kernelSettings: allowed,
      problem: kernel.problem,
      problemAtExport: bundle.config.kernel?.problem ?? null,
    },
    proxy: {
      proxy_soft: bundle.config.user_proxy_config?.proxy_soft,
      host: bundle.config.user_proxy_config?.proxy_host,
      hasAuth: Boolean(bundle.config.user_proxy_config?.proxy_user),
    },
    fingerprintCopied: Object.keys(bundle.config.fingerprint_config ?? {}),
    fingerprintMeasuredIn: bundle.fingerprint?.measured?.mode ?? null,
    fingerprintGaps: bundle.fingerprint?.gaps ?? null,
    // Field names only: the seed values stay in the bundle (they identify the fingerprint).
    noiseSeeds: bundle.noise?.seeds
      ? { copied: true, read_at: bundle.noise.read_at, notLaunchedWith: emptySeeds(bundle.noise.seeds), problem: seedsProblem(bundle.noise.seeds) }
      : null,
    cache: bundle.cache ? { backup_dir: bundle.cache.backup_dir, mb: Math.round(bundle.cache.bytes / 1e5) / 10, files: bundle.cache.files } : null,
    cookies: summarizeCookies(bundle.cookies, { site }),
  };
}

function warnOnKernel(result) {
  if (result.method !== 'recycle-bin' && result.kernel_pick && result.kernel_pick !== 'named') {
    console.error(`Warning (rule 7): the profile got Chrome ${result.kernel} from the new-profile quota (${result.kernel_pick}), not the source's version.`);
    process.exitCode = 1;
  }
}

function warnOnNoise(result) {
  if (result.noiseSeeds?.written === false) {
    console.error(`Warning: noise seeds were not written (${result.noiseSeeds.error}); canvas/webgl image/audio will differ.`);
    process.exitCode = 1;
  }
}

function warnOnCookieCheck(result) {
  if (result.cookieCheck && !result.cookieCheck.ok) {
    console.error('Warning: AdsPower stored different cookies than the bundle (see cookieCheck).');
    process.exitCode = 1;
  }
}

function warnOnLanguagePin(result) {
  // Only a real failure is a warning; "skipped" (unknown country, or no clean list for it) is normal.
  if (result.languagePin?.error) {
    console.error(`Warning: cleaning navigator.languages failed (${result.languagePin.error}); the injected fr-FR may remain.`);
    process.exitCode = 1;
  }
}

async function connected() {
  const ads = new AdsPower();
  if (!(await ads.status())) {
    throw new Error(`AdsPower Local API does not answer on port ${ads.cfg.port}. Check ADS_PORT in .env (the port can change after a restart).`);
  }
  return ads;
}

async function main() {
  if (!command || !target) {
    console.error(USAGE);
    process.exit(2);
  }
  const target_opts = { test: values.test, name: values.name, groupId: values.group, cleanLanguages: values.languages ?? true };
  switch (command) {
    case 'export': {
      const ads = await connected();
      const bundle = await exportProfile(ads, target, { measure: values.measure ?? false, show: values.show });
      const file = saveBundle(bundle, values.out);
      print(describeBundle(bundle, file, values.site));
      break;
    }
    case 'inspect': {
      print(describeBundle(loadBundle(target), target, values.site));
      break;
    }
    case 'import': {
      const ads = await connected();
      const result = await importBundle(ads, loadBundle(target), target_opts);
      print(result);
      warnOnCookieCheck(result);
      warnOnKernel(result);
      warnOnNoise(result);
      warnOnLanguagePin(result);
      break;
    }
    case 'retire': {
      if (!values.yes) {
        throw new Error(`retire deletes profile ${target} (it goes to the AdsPower recycle bin for 30 days). Re-run with --yes to confirm.`);
      }
      if (values.measure === false || values.cache === false) {
        throw new Error('retire always measures and backs up the browser data folder (rule 1): --no-measure / --no-cache are not accepted.');
      }
      const ads = await connected();
      const { file, bundle, check } = await retireProfile(ads, target, { show: values.show });
      print({ retired: target, readBackBeforeDelete: { cookies: check.cookies, cache: check.cache, kernel: check.kernel }, ...describeBundle(bundle, file, values.site) });
      break;
    }
    case 'restore': {
      const ads = await connected();
      const result = await restoreProfile(ads, loadBundle(target), { ...target_opts, recreate: values.recreate, cache: values.cache ?? true });
      print(result);
      warnOnCookieCheck(result);
      warnOnKernel(result);
      warnOnNoise(result);
      warnOnLanguagePin(result);
      break;
    }
    case 'verify': {
      if (!values.site) throw new Error('verify needs --site <host>, e.g. --site claude.ai');
      const ads = await connected();
      const mode = values.show ? { headless: '0' } : values.headless ? { headless: '1' } : {};
      print(await verifyProfile(ads, target, values.site, mode));
      break;
    }
    case 'compare': {
      if (!second) throw new Error('compare needs <profile_id> <bundle.json>');
      const ads = await connected();
      const result = await compareWithBundle(ads, target, loadBundle(second));
      print(result);
      if (result.unexpected.length) {
        console.error(`Different although copied: ${result.unexpected.join(', ')}`);
        process.exitCode = 1;
      }
      break;
    }
    case 'country': {
      const ads = await connected();
      // The profile's own proxy identifies the cache entry; detection opens the profile (hidden) and
      // reads its timezone, which AdsPower sets from the proxy's exit IP.
      const { profile } = await ads.getProfileConfig(target);
      const proxyConfig = profile.user_proxy_config;
      const result = values.apply
        ? await cleanLanguagesForProfile(ads, target, { proxyConfig, env: process.env })
        : await detectExitCountry(ads, { profileId: target, proxyConfig, env: process.env });
      print(result);
      if (values.apply) warnOnLanguagePin({ languagePin: result });
      break;
    }
    default:
      console.error(USAGE);
      process.exit(2);
  }
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
