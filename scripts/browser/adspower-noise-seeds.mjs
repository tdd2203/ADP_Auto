// Noise seeds check on three throwaway TEST profiles (test proxies), same Chrome version:
//   S (source):  create -> open -> readNoiseSeeds + fingerprint probe -> close
//   C (control): create -> open -> read + probe -> close        (no seeds written)
//   R (copy):    create -> writeNoiseSeeds(R, seeds of S) -> open -> read + probe -> close
// Per hash (canvas / WebGL image / audio / clientRects):
//   varies = C differs from S (the seed matters on this setup); copied = R equals S.
// A hash that does not vary proves nothing about copying.
// --probe-update: also call updateProfile(R, { fingerprint_config }) and record the answer.
// Seeds are per-profile noise numbers, not secrets; the browser command line is never printed.
// Usage: node scripts/browser/adspower-noise-seeds.mjs [--version=155] [--show] [--probe-update]
import fs from 'node:fs';
import path from 'node:path';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT } from '../../src/browser/adspower/index.js';
import { evaluateInNewTab } from '../../src/browser/adspower/cdp.js';
import { FINGERPRINT_PROBE } from '../../src/browser/adspower/fingerprint-probe.js';
import { startProbeServer } from '../../src/browser/adspower/probe-server.js';
import { runStep, timestamp } from '../lib.mjs';

const ads = new AdsPower(process.argv.includes('--show') ? { headless: '0' } : {});
const probeServer = await startProbeServer(); // local page: the probe makes no outside request
const version = process.argv.find((a) => a.startsWith('--version='))?.slice(10) ?? '155';
const limit = Number(process.env.UI_PROFILE_LIMIT) || 22;
const OPEN = { ip_tab: '0', proxy_detection: '0', last_opened_tabs: '0' };
const HASHES = ['canvas', 'webglImage', 'audio', 'clientRects'];
const report = { at: new Date().toISOString(), version, headless: ads.cfg.headless === '1' };
const made = []; // profile ids to clean up
let exitCode = 0;

async function measure(label, id) {
  return runStep(`${label}: open, read seeds, probe, close`, () =>
    ads.withProfile(id, async ({ ws }) => {
      const seeds = await ads.readNoiseSeeds(id); // open -> read from the running browser
      const fp = await evaluateInNewTab(ws, FINGERPRINT_PROBE, { url: probeServer.url });
      return { seeds, hashes: Object.fromEntries(HASHES.map((k) => [k, fp[k]])), screen: fp.screen };
    }, OPEN),
  );
}
async function create(label, proxyIndex) {
  const p = await runStep(`create ${label}`, () =>
    ads.createProfile({
      name: `${TEST_PREFIX}-noise${label}-${timestamp()}`,
      remark: 'scripts/browser/adspower-noise-seeds.mjs - safe to delete',
      ...ads.testProxy(proxyIndex),
      fingerprint_config: { browser_kernel_config: { type: 'chrome', version } },
    }),
  );
  made.push(p.profile_id);
  return p.profile_id;
}

console.log(`Noise seeds test on port ${ads.cfg.port}, ${report.headless ? 'hidden' : 'WINDOW SHOWN'}, Chrome ${version}`);
try {
  await runStep('status', async () => {
    if (!(await ads.status())) throw new Error('Local API not reachable');
  });
  await runStep(`three free profile slots (plan limit ${limit})`, async () => {
    const n = (await ads.listProfiles()).length;
    if (n + 3 > limit) throw new Error(`${n}/${limit} profiles: need 3 free slots`);
    console.log(`  ${n}/${limit} used`);
  });

  report.S = await measure('S', await create('S', 0));
  console.log(`  S seeds ${JSON.stringify(report.S.seeds)} screen ${report.S.screen}`);
  report.C = await measure('C (control, no write)', await create('C', 1));
  console.log(`  C seeds ${JSON.stringify(report.C.seeds)}`);
  const r = await create('R', 0);
  await runStep('write S seeds onto R (direct update)', () => ads.writeNoiseSeeds(r, report.S.seeds));
  report.R = await measure('R', r);
  console.log(`  R seeds ${JSON.stringify(report.R.seeds)}`);

  report.seedsCopied = JSON.stringify(report.R.seeds) === JSON.stringify(report.S.seeds);
  report.hashes = {};
  console.log(`  seeds copied (R = S): ${report.seedsCopied}`);
  for (const k of HASHES) {
    const varies = report.C.hashes[k] !== report.S.hashes[k];
    const copied = report.R.hashes[k] === report.S.hashes[k];
    report.hashes[k] = { varies, copied };
    const verdict = !varies ? 'same on all 3: says nothing' : copied ? 'COPIED' : 'NOT COPIED';
    console.log(`  ${k}: S ${report.S.hashes[k]} | C ${report.C.hashes[k]} | R ${report.R.hashes[k]} -> ${verdict}`);
    if (varies && !copied) exitCode = 1;
  }
  if (!report.seedsCopied) exitCode = 1;

  if (process.argv.includes('--probe-update')) {
    report.updateProfile = await ads
      .updateProfile(r, { fingerprint_config: { webrtc: 'disabled' } })
      .then(() => ({ ok: true }))
      .catch((e) => ({ ok: false, code: e.code, error: e.apiMessage ?? e.message }));
    console.log(`- updateProfile(R, { fingerprint_config }) -> ${report.updateProfile.ok ? 'ok' : 'refused: ' + (report.updateProfile.code ?? report.updateProfile.error)}`);
  }
} catch (err) {
  exitCode = 1;
  report.error = err.message;
  console.log(`ERROR: ${err.message}`);
} finally {
  for (const id of made) {
    await ads.closeAndConfirm(id).catch(() => {});
    await ads
      .deleteTestProfiles([id])
      .then(() => console.log(`cleanup: deleted ${id}`))
      .catch((e) => { exitCode = 1; console.log(`cleanup: could not delete ${id}: ${e.message}`); });
  }
}
const outFile = path.join(PROJECT_ROOT, 'out', `noise-seeds-${version}-${report.headless ? 'hidden' : 'shown'}-${timestamp()}.json`);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
console.log(`\nreport: ${path.relative(PROJECT_ROOT, outFile)}`);
console.log(`RESULT: ${exitCode ? 'FAIL' : 'PASS'}`);
process.exit(exitCode);
