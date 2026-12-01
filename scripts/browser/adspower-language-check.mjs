// writeLanguages check on ONE throwaway TEST profile (TEST account, test proxy, hidden by default).
// Reproduces the fr-FR language leak and proves writeLanguages removes it.
//   A  default        : create over the VN proxy, open, probe navigator.languages (AdsPower's default)
//   B  language_switch=1: write language_switch '1' (match language by IP), open, probe  -> the leak
//   C  fixed list      : write language ['vi-VN','vi','en-US','en'] + language_switch '0', open, probe
// PASS when C's navigator.languages is exactly the written list and contains no fr-* tag.
// On every open the Chrome major of the UA must stay the same (the update must not touch the kernel).
// navigator.languages, UA and the profile id are not secrets; the browser command line is never printed.
// Usage: node scripts/browser/adspower-language-check.mjs [--version=155] [--show]
import fs from 'node:fs';
import path from 'node:path';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT, chromeMajorOfUA } from '../../src/browser/adspower/index.js';
import { evaluateInNewTab } from '../../src/browser/adspower/cdp.js';
import { FINGERPRINT_PROBE } from '../../src/browser/adspower/fingerprint-probe.js';
import { startProbeServer } from '../../src/browser/adspower/probe-server.js';
import { runStep, timestamp } from '../lib.mjs';

const version = process.argv.find((a) => a.startsWith('--version='))?.slice(10) ?? '155';
// Always the TEST account: TEST- profiles, test proxy, test key (ADS_TEST_API_KEY).
const ads = new AdsPower({ account: 'test', ...(process.argv.includes('--show') ? { headless: '0' } : {}) });
const probeServer = await startProbeServer(); // local page: the probe makes no outside request
const EXPECTED = ['vi-VN', 'vi', 'en-US', 'en'];
const limit = Number(process.env.UI_PROFILE_LIMIT) || 22;
const OPEN = { ip_tab: '0', proxy_detection: '0', last_opened_tabs: '0' };
const report = { at: new Date().toISOString(), version, headless: ads.cfg.headless === '1', expected: EXPECTED, rounds: {}, checks: [] };
let profileId = null;
let exitCode = 0;

function check(name, pass, detail) {
  report.checks.push({ name, pass, detail });
  console.log(`  ${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
  if (!pass) exitCode = 1;
}

const hasFr = (langs) => langs.split(',').some((l) => l.trim().toLowerCase().startsWith('fr'));

async function measure(label) {
  const m = await runStep(`${label}: open, probe languages, close`, () =>
    ads.withProfile(profileId, async ({ ws }) => {
      const fp = await evaluateInNewTab(ws, FINGERPRINT_PROBE, { url: probeServer.url });
      return {
        languages: fp.languages,
        userAgent: fp.userAgent,
        platform: fp.platform,
        deviceMemory: fp.deviceMemory,
        hardwareConcurrency: fp.hardwareConcurrency,
        screen: fp.screen,
      };
    }, OPEN),
  );
  report.rounds[label] = m;
  console.log(`  ${label} languages = ${m.languages}`);
  return m;
}

console.log(`Language check on port ${ads.cfg.port}, ${report.headless ? 'hidden' : 'WINDOW SHOWN'}, Chrome ${version}, TEST account`);
try {
  await runStep('status', async () => {
    if (!(await ads.status())) throw new Error('Local API not reachable');
  });
  await runStep('TEST account is the one logged in', () => ads.assertAccount('test'));
  await runStep(`one free profile slot (plan limit ${limit})`, async () => {
    const n = (await ads.listProfiles()).length;
    if (n + 1 > limit) throw new Error(`${n}/${limit} profiles: need 1 free slot`);
    console.log(`  ${n}/${limit} used`);
  });

  const p = await runStep('create TEST profile (Windows, VN proxy)', () =>
    ads.createProfile({
      name: `${TEST_PREFIX}-lang-${timestamp()}`,
      remark: 'scripts/browser/adspower-language-check.mjs - safe to delete',
      ...ads.testProxy(0),
      fingerprint_config: {
        random_ua: { ua_version: [version], ua_system_version: ['Windows 11'] },
      },
    }),
  );
  profileId = p.profile_id;
  report.profile_id = profileId;
  report.chrome_version = p.chrome_version;

  // A: AdsPower's default language config (CLI dropped the language fields at create).
  const A = await measure('A-default');

  // B: force "match language by IP" -> the fr-FR leak the owner measured on a VN proxy.
  await runStep("B: writeLanguages({ language_switch: '1' })", () => ads.writeLanguages(profileId, { language_switch: '1' }));
  const B = await measure('B-ip-match');

  // C: the fix -> an explicit clean list with the IP match turned off.
  await runStep("C: writeLanguages({ language: EXPECTED, language_switch: '0', page_language_switch: '1' })", () =>
    ads.writeLanguages(profileId, { language: EXPECTED, language_switch: '0', page_language_switch: '1' }));
  const C = await measure('C-fixed');

  // Info: did A / B leak fr-*?
  console.log(`  info: A-default fr present = ${hasFr(A.languages)}; B-ip-match fr present = ${hasFr(B.languages)}`);
  report.leak = { A_default_has_fr: hasFr(A.languages), B_ip_match_has_fr: hasFr(B.languages) };

  // Hard checks on the fix.
  check('C: navigator.languages = written list', C.languages === EXPECTED.join(','), `got ${C.languages}`);
  check('C: no fr-* language', !hasFr(C.languages), C.languages);
  check('C: Chrome major unchanged by writeLanguages', chromeMajorOfUA(C.userAgent) === chromeMajorOfUA(A.userAgent), `${chromeMajorOfUA(C.userAgent)}`);
  check('C: platform is Windows', String(C.platform).startsWith('Win'), String(C.platform));
} catch (err) {
  exitCode = 1;
  report.error = err.message;
  console.log(`ERROR: ${err.message}`);
} finally {
  if (profileId) {
    await ads.closeAndConfirm(profileId).catch(() => {});
    await ads
      .deleteTestProfiles([profileId])
      .then(() => console.log(`cleanup: deleted ${profileId}`))
      .catch((e) => { exitCode = 1; console.log(`cleanup: could not delete ${profileId}: ${e.message}`); });
  }
}
const outFile = path.join(PROJECT_ROOT, 'out', `language-check-${version}-${report.headless ? 'hidden' : 'shown'}-${timestamp()}.json`);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
console.log(`\nreport: ${path.relative(PROJECT_ROOT, outFile)}`);
console.log(`RESULT: ${exitCode ? 'FAIL' : 'PASS'}`);
process.exit(exitCode);
