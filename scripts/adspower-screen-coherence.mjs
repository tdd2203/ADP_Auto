// Measure SHOWN-window screen coherence for new preset profiles, and whether the launch-arg fix works
// when PASSED at open vs STORED on the profile. TEST- only, test proxy; owner allowed shown windows for
// the screen question ("Chạy hiện cửa sổ", 2026-12-01). Sequential (1 slot). Report in out/.
// Three cases per resolution:
//   A default (no launch args)   -> reproduces the bug (JS screen != CSS device, outer > avail, dpr!=1)
//   B launch args PASSED at open -> the fix (coherent)
//   C launch args STORED via update-browser, opened WITHOUT passing them -> does the GUI-style path work?
// Usage: node scripts/adspower-screen-coherence.mjs [--res=1920_1080,2560_1440]
import fs from 'node:fs';
import path from 'node:path';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT, WINDOWS_PRESETS } from '../src/adspower/index.js';
import { evaluateInNewTab } from '../src/adspower/cdp.js';
import { FINGERPRINT_PROBE } from '../src/adspower/fingerprint-probe.js';
import { screenCoherenceFails } from '../src/adspower/fingerprint-verify.js';
import { runStep, timestamp } from './lib.mjs';

const argv = process.argv;
const resArg = argv.find((a) => a.startsWith('--res='))?.slice(6);
const RESES = (resArg ? resArg.split(',') : ['1920_1080', '2560_1440']).map((s) => s.trim());
const ads = new AdsPower({ headless: '0' }); // SHOWN (owner allowed for the screen question)
const SHOWN = { ip_tab: '0', proxy_detection: '0', last_opened_tabs: '0', headless: '0' };
const report = { at: new Date().toISOString(), port: ads.cfg.port, rows: [] };
const made = [];
let exitCode = 0;

const pick = (probe) => ({ screen: probe.screen, cssDevice: probe.cssDevice, dpr: probe.dpr, avail: [probe.availW, probe.availH], outer: [probe.outerW, probe.outerH], cssScreenMatch: probe.cssScreenMatch });

async function openProbe(id, openOpts) {
  return ads.withProfile(id, ({ ws }) => evaluateInNewTab(ws, FINGERPRINT_PROBE, { url: 'https://example.com/' }), { ...SHOWN, ...openOpts });
}
async function cleanup(id) {
  const i = made.indexOf(id); if (i < 0) return;
  await ads.closeAndConfirm(id).catch(() => {});
  try { await ads.deleteTestProfiles([id]); made.splice(made.indexOf(id), 1); } catch (e) { exitCode = 1; console.log(`  cleanup ${id}: ${e.message}`); }
}

console.log(`\nScreen-coherence (SHOWN) on port ${ads.cfg.port}, resolutions ${RESES.join(', ')}`);
try {
  await runStep('status', async () => { if (!(await ads.status())) throw new Error('Local API not reachable'); });
  for (let r = 0; r < RESES.length; r++) {
    const res = RESES[r];
    const preset = res.startsWith('25') || res.startsWith('38') ? WINDOWS_PRESETS.find((p) => p.form === 'desktop') : WINDOWS_PRESETS.find((p) => p.form === 'laptop');
    const created = await runStep(`create ${res} [${preset.key}]`, () => ads.createProfile({
      name: `${TEST_PREFIX}-screen-${res}-${timestamp()}`, remark: 'screen coherence - safe to delete',
      ...ads.testProxy(r % 2), fingerprint_config: { screen_resolution: res },
    }, { preset }));
    made.push(created.profile_id);
    const launch = created.launch_args;
    console.log(`  ${created.profile_id} chrome ${created.chrome_version} res ${res} launch_args ${JSON.stringify(launch)}`);

    const cases = [
      { case: 'A default (no args)', open: {} },
      { case: 'B args passed', open: { launch_args: launch } },
    ];
    for (const c of cases) {
      const probe = await openProbe(created.profile_id, c.open);
      const fails = screenCoherenceFails(probe);
      report.rows.push({ res, preset: preset.key, ...c, ...pick(probe), coherent: fails.length === 0, fails });
      console.log(`    ${c.case}: dpr=${probe.dpr} screen=${probe.screen.split(' ').slice(0, 2).join('x')} cssDevice=${probe.cssDevice.join('x')} outer=${probe.outerW}x${probe.outerH} avail=${probe.availW}x${probe.availH} -> ${fails.length ? 'MISMATCH: ' + fails.join(', ') : 'coherent'}`);
    }
    // Case C: store launch_args on the profile, then open WITHOUT passing them (GUI-style).
    let storeErr = null;
    await ads.updateProfile(created.profile_id, { launch_args: launch }).catch((e) => { storeErr = e.apiMessage ?? e.message; });
    const probeC = await openProbe(created.profile_id, {});
    const failsC = screenCoherenceFails(probeC);
    report.rows.push({ res, preset: preset.key, case: 'C args stored (no pass)', storeErr, ...pick(probeC), coherent: failsC.length === 0, fails: failsC });
    console.log(`    C stored${storeErr ? ' (store err: ' + storeErr + ')' : ''}: dpr=${probeC.dpr} cssDevice=${probeC.cssDevice.join('x')} outer=${probeC.outerW}x${probeC.outerH} -> ${failsC.length ? 'MISMATCH: ' + failsC.join(', ') : 'coherent'}`);

    await cleanup(created.profile_id);
  }

  // Table
  console.log(`\n${'res'.padEnd(11)}${'case'.padEnd(24)}${'dpr'.padEnd(6)}${'screen'.padEnd(12)}${'cssDevice'.padEnd(12)}${'outer'.padEnd(12)}${'avail'.padEnd(12)}coherent`);
  for (const x of report.rows) {
    console.log(String(x.res).padEnd(11) + String(x.case).padEnd(24) + String(x.dpr).padEnd(6) +
      x.screen.split(' ').slice(0, 2).join('x').padEnd(12) + x.cssDevice.join('x').padEnd(12) +
      x.outer.join('x').padEnd(12) + x.avail.join('x').padEnd(12) + (x.coherent ? 'YES' : 'no'));
  }
  const bPass = report.rows.filter((x) => x.case === 'B args passed').every((x) => x.coherent);
  const cPass = report.rows.filter((x) => x.case.startsWith('C ')).every((x) => x.coherent);
  report.summary = { passedArgs_B: bPass, storedArgs_C: cPass };
  console.log(`\nfix passed-at-open (B) coherent: ${bPass} | stored-on-profile (C) coherent: ${cPass}`);
  if (!bPass) exitCode = 1;
} catch (err) { exitCode = 1; report.error = err.message; console.log(`ERROR: ${err.message}`); }
finally { for (const id of [...made]) await cleanup(id); }

const outFile = path.join(PROJECT_ROOT, 'out', `screen-coherence-${timestamp()}.json`);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
console.log(`\nreport: ${path.relative(PROJECT_ROOT, outFile)}`);
console.log(`RESULT: ${exitCode ? 'FAIL' : 'PASS'}`);
process.exit(exitCode);
