// Measure SHOWN-window screen coherence for new preset profiles, and whether the launch-arg fix works
// when PASSED at open vs STORED on the profile. TEST- only, test proxy; owner allowed shown windows for
// the screen question ("Chạy hiện cửa sổ", 2026-12-01). Sequential (1 slot). Report in out/.
// createProfile stores the args itself now, so the order is the reverse of the first version. Shows windows:
// run it only when the owner allows that (CLAUDE.md rule 1). Three cases per resolution:
//   A stored by createProfile, opened WITHOUT passing them (GUI-style) -> must be coherent
//   B launch args PASSED at open                                        -> must be coherent
//   C launch args removed from the profile                              -> the bug (JS screen != CSS device ...)
// Usage: node scripts/browser/adspower-screen-coherence.mjs [--res=1920_1080,2560_1440]
import fs from 'node:fs';
import path from 'node:path';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT, WINDOWS_PRESETS } from '../../src/browser/adspower/index.js';
import { evaluateInNewTab } from '../../src/browser/adspower/cdp.js';
import { GATE_PROBE } from '../../src/browser/adspower/gate-probe.js';
import { startProbeServer } from '../../src/browser/adspower/probe-server.js';
import { runStep, timestamp, testCountry } from '../lib.mjs';

const argv = process.argv;
const resArg = argv.find((a) => a.startsWith('--res='))?.slice(6);
const RESES = (resArg ? resArg.split(',') : ['1920_1080', '2560_1440']).map((s) => s.trim());
const ads = new AdsPower({ account: 'test', headless: '0' }); // SHOWN (owner allowed for the screen question)
const SHOWN = { ip_tab: '0', proxy_detection: '0', last_opened_tabs: '0', headless: '0' };
const report = { at: new Date().toISOString(), port: ads.cfg.port, rows: [] };
const made = [];
let exitCode = 0;

const probeServer = await startProbeServer();
const size = (g) => ({ screen: `${g.screenW}x${g.screenH}`, dpr: g.dpr, avail: `${g.availW}x${g.availH}`, outer: `${g.outerW}x${g.outerH}`, cssScreenMatch: g.cssScreenMatch });
/** The screen rules of the verify gate for a pinned profile, as separate reasons. */
function screenFails(g) {
  const fails = [];
  if (g.cssScreenMatch !== true) fails.push('CSS device size != screen');
  if (g.dpr !== 1) fails.push(`dpr=${g.dpr}!=1`);
  if (g.outerW > g.availW || g.outerH > g.availH) fails.push(`outer(${g.outerW}x${g.outerH})>avail(${g.availW}x${g.availH})`);
  return fails;
}

async function openProbe(id, openOpts) {
  return ads.withProfile(id, ({ ws }) => evaluateInNewTab(ws, GATE_PROBE, { url: probeServer.url }), { ...SHOWN, ...openOpts });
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
    }, { preset, country: testCountry() }));
    made.push(created.profile_id);
    const launch = created.launch_args;
    console.log(`  ${created.profile_id} chrome ${created.chrome_version} res ${res} launch_args ${JSON.stringify(launch)}`);

    const cases = [
      { case: 'A stored (no pass)', open: {} },
      { case: 'B args passed', open: { launch_args: launch } },
    ];
    for (const c of cases) {
      const probe = await openProbe(created.profile_id, c.open);
      const fails = screenFails(probe);
      report.rows.push({ res, preset: preset.key, ...c, ...size(probe), coherent: fails.length === 0, fails });
      console.log(`    ${c.case}: ${JSON.stringify(size(probe))} -> ${fails.length ? 'MISMATCH: ' + fails.join(', ') : 'coherent'}`);
    }
    // Case C: take the stored launch args away again.
    let storeErr = null;
    await ads.updateProfile(created.profile_id, { launch_args: '' }).catch((e) => { storeErr = e.apiMessage ?? e.message; });
    const probeC = await openProbe(created.profile_id, {});
    const failsC = screenFails(probeC);
    report.rows.push({ res, preset: preset.key, case: 'C args removed', storeErr, ...size(probeC), coherent: failsC.length === 0, fails: failsC });
    console.log(`    C removed${storeErr ? ' (store err: ' + storeErr + ')' : ''}: ${JSON.stringify(size(probeC))} -> ${failsC.length ? 'MISMATCH: ' + failsC.join(', ') : 'coherent'}`);

    await cleanup(created.profile_id);
  }

  console.table(report.rows.map(({ res, case: c, dpr, screen, outer, avail, coherent }) => ({ res, case: c, dpr, screen, outer, avail, coherent })));
  const stored = report.rows.filter((x) => x.case.startsWith('A ')).every((x) => x.coherent);
  const passed = report.rows.filter((x) => x.case.startsWith('B ')).every((x) => x.coherent);
  report.summary = { stored_A: stored, passed_B: passed };
  console.log(`\nstored-on-profile (A) coherent: ${stored} | passed-at-open (B) coherent: ${passed}`);
  if (!stored || !passed) exitCode = 1;
} catch (err) { exitCode = 1; if (err.profile?.profile_id) made.push(err.profile.profile_id); report.error = err.message; console.log(`ERROR: ${err.message}`); }
finally { for (const id of [...made]) await cleanup(id); }

const outFile = path.join(PROJECT_ROOT, 'out', `screen-coherence-${timestamp()}.json`);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
console.log(`\nreport: ${path.relative(PROJECT_ROOT, outFile)}`);
console.log(`RESULT: ${exitCode ? 'FAIL' : 'PASS'}`);
process.exit(exitCode);
