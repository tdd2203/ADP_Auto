// writeClientHints check on ONE throwaway TEST profile (test proxy, hidden by default):
//   A  open -> probe uaData (baseline)
//   B  write a FULL set where every field except platform differs from A -> open -> each field = written?
//   C  write only the 5 fields the API requires (no wow64, no bitness), platform_version changed -> open
//      -> written? and do wow64/bitness keep B's values (merge) or go back to A's (reset)?
//   D  write A's own values back (clientHintsFromUaData) -> open -> whole uaData string = A's?
// On every open: Chrome major of navigator.userAgent, fullVersionList and the four noise seeds must
// stay the same (the update must not touch kernel, UA or seeds).
// Values printed are client hints, UA and noise seeds: not secrets. The browser command line is never printed.
// Usage: node scripts/browser/adspower-client-hints.mjs [--version=155] [--show]
import fs from 'node:fs';
import path from 'node:path';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT, clientHintsFromUaData, chromeMajorOfUA } from '../../src/browser/adspower/index.js';
import { evaluateInNewTab } from '../../src/browser/adspower/cdp.js';
import { FINGERPRINT_PROBE } from '../../src/browser/adspower/fingerprint-probe.js';
import { startProbeServer } from '../../src/browser/adspower/probe-server.js';
import { runStep, timestamp } from '../lib.mjs';

const ads = new AdsPower(process.argv.includes('--show') ? { headless: '0' } : {});
const probeServer = await startProbeServer(); // local page: the probe makes no outside request
const version = process.argv.find((a) => a.startsWith('--version='))?.slice(10) ?? '155';
const limit = Number(process.env.UI_PROFILE_LIMIT) || 22;
const OPEN = { ip_tab: '0', proxy_detection: '0', last_opened_tabs: '0' };
const report = { at: new Date().toISOString(), version, headless: ads.cfg.headless === '1', rounds: {}, checks: [] };
let profileId = null;
let exitCode = 0;

function check(name, pass, detail) {
  report.checks.push({ name, pass, detail });
  console.log(`  ${pass ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
  if (!pass) exitCode = 1;
}

async function measure(label) {
  const m = await runStep(`${label}: open, probe, read seeds, close`, () =>
    ads.withProfile(profileId, async ({ ws }) => {
      const seeds = await ads.readNoiseSeeds(profileId);
      const fp = await evaluateInNewTab(ws, FINGERPRINT_PROBE, { url: probeServer.url });
      if (typeof fp.uaData !== 'string' || fp.uaData.startsWith('ERR')) throw new Error(`uaData not measured: ${fp.uaData}`);
      const ua = JSON.parse(fp.uaData);
      return {
        uaData: fp.uaData,
        hints: clientHintsFromUaData(ua),
        fullVersionList: JSON.stringify(ua.fullVersionList),
        userAgent: fp.userAgent,
        seeds,
      };
    }, OPEN),
  );
  report.rounds[label] = m;
  console.log(`  ${label} hints ${JSON.stringify(m.hints)}`);
  return m;
}

function sameAsBaseline(label, m, A) {
  check(`${label}: Chrome major of userAgent unchanged`, chromeMajorOfUA(m.userAgent) === chromeMajorOfUA(A.userAgent), `${chromeMajorOfUA(m.userAgent)}`);
  check(`${label}: fullVersionList unchanged`, m.fullVersionList === A.fullVersionList);
  check(`${label}: noise seeds unchanged`, JSON.stringify(m.seeds) === JSON.stringify(A.seeds));
}

console.log(`Client hints test on port ${ads.cfg.port}, ${report.headless ? 'hidden' : 'WINDOW SHOWN'}, Chrome ${version}`);
try {
  await runStep('status', async () => {
    if (!(await ads.status())) throw new Error('Local API not reachable');
  });
  await runStep(`one free profile slot (plan limit ${limit})`, async () => {
    const n = (await ads.listProfiles()).length;
    if (n + 1 > limit) throw new Error(`${n}/${limit} profiles: need 1 free slot`);
    console.log(`  ${n}/${limit} used`);
  });
  const p = await runStep('create TEST profile', () =>
    ads.createProfile({
      name: `${TEST_PREFIX}-hints-${timestamp()}`,
      remark: 'scripts/browser/adspower-client-hints.mjs - safe to delete',
      ...ads.testProxy(0),
      fingerprint_config: { browser_kernel_config: { type: 'chrome', version } },
    }),
  );
  profileId = p.profile_id;
  report.profile_id = profileId;

  const A = await measure('A');
  const a = A.hints;
  check('A: probe returned all 7 fields (wow64 included)', Object.keys(a).length === 7, Object.keys(a).join(','));

  // B: every field except platform flipped, so each one shows whether it is applied.
  const B_WRITE = {
    platform: a.platform,
    platform_version: a.platform_version === '19.0.0' ? '18.0.0' : '19.0.0',
    architecture: a.architecture === 'arm' ? 'x86' : 'arm',
    model: 'TestModel',
    mobile: a.mobile === '1' ? '0' : '1',
    wow64: a.wow64 === '1' ? '0' : '1',
    bitness: a.bitness === '32' ? '64' : '32',
  };
  report.B_written = B_WRITE;
  await runStep('B: writeClientHints (full set, flipped)', () => ads.writeClientHints(profileId, B_WRITE));
  const B = await measure('B');
  for (const [k, v] of Object.entries(B_WRITE)) check(`B: ${k} = written ${JSON.stringify(v)}`, B.hints[k] === v, `got ${JSON.stringify(B.hints[k])}`);
  sameAsBaseline('B', B, A);

  // C: the five required fields only (wow64 and bitness left out), platform_version changed.
  const { wow64: _w, bitness: _b, ...required } = B_WRITE;
  const C_WRITE = { ...required, platform_version: B_WRITE.platform_version === '17.0.0' ? '16.0.0' : '17.0.0' };
  report.C_written = C_WRITE;
  await runStep('C: writeClientHints (required fields only, no wow64/bitness)', () => ads.writeClientHints(profileId, C_WRITE));
  const C = await measure('C');
  check(`C: platform_version = written ${C_WRITE.platform_version}`, C.hints.platform_version === C_WRITE.platform_version, `got ${C.hints.platform_version}`);
  const kept = Object.keys(B_WRITE).filter((k) => !(k in C_WRITE) && C.hints[k] === B.hints[k]);
  const changed = Object.keys(B_WRITE).filter((k) => !(k in C_WRITE) && C.hints[k] !== B.hints[k]);
  report.partialWrite = { kept, changed: Object.fromEntries(changed.map((k) => [k, { B: B.hints[k], C: C.hints[k], A: a[k] }])) };
  // Not pass/fail: records what a left-out field becomes. Measured 2026-11-15 (157, hidden): the write
  // REPLACES client_hints; wow64 1->0 and bitness 32->64 (equal to A, so default vs original is not told apart).
  console.log(`  info C: left-out fields ${changed.length ? `changed: ${changed.map((k) => `${k} ${B.hints[k]}->${C.hints[k]} (A ${a[k]})`).join(', ')}` : `kept B values: ${kept.join(',')}`}`);
  sameAsBaseline('C', C, A);

  // D: the restore case, A's own values written back.
  report.D_written = a;
  await runStep('D: writeClientHints (A values back)', () => ads.writeClientHints(profileId, a));
  const D = await measure('D');
  check('D: whole uaData string = A', D.uaData === A.uaData, D.uaData === A.uaData ? '' : `A ${A.uaData} | D ${D.uaData}`);
  sameAsBaseline('D', D, A);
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
const outFile = path.join(PROJECT_ROOT, 'out', `client-hints-${version}-${report.headless ? 'hidden' : 'shown'}-${timestamp()}.json`);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
console.log(`\nreport: ${path.relative(PROJECT_ROOT, outFile)}`);
console.log(`RESULT: ${exitCode ? 'FAIL' : 'PASS'}`);
process.exit(exitCode);
