// OS-aware "create clean NEW profiles with a verify gate" — for the OS of this host.
//
// Method (distilled from the reference Apple batch script, adapted for this Windows host):
//   1. generateHardwarePlan(N): N coherent machines of this host's OS (GPU <-> core count from ONE real PC),
//      anti-adjacent so no two profiles in a row are the same machine.
//   2. For each planned machine: createProfile (TEST- name, test proxy, HIDDEN, created empty, no tabs).
//   3. VERIFY with the same full gate as ads:batch (batch-create.js measureProfile + judge) on a page served
//      from this computer: no outside request.
//   4. A FAILING profile is deleted directly (deleteFreshProfiles) and re-created, up to --retries.
//
// Proof of "clean + no collision" without touching real Chrome (owner's rule): a noise-OFF control
// profile (canvas/webgl_image = 0) gives the HOST canvas/WebGL-image hash on this machine (measured);
// every noise-ON profile's hash is compared against it and must differ.
//
// Everything created here is a throwaway TEST- profile (test proxy, hidden) and is deleted at the end.
// Capacity note: with only 1 free profile slot the run is SEQUENTIAL (create -> probe -> record ->
// delete -> next); the batch dedup is validated across the recorded seeds, which are stable per profile.
//
// Usage: node scripts/browser/adspower-create-verified.mjs [--count 3] [--retries 3] [--show] [--keep]
//        [--country vn] [--plan key,key,...]   --plan: exactly these machines instead of a drawn plan
import fs from 'node:fs';
import path from 'node:path';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT, generateHardwarePlan, presetsForOs, detectHostOs } from '../../src/browser/adspower/index.js';
import { measureProfile, judge } from '../../src/browser/adspower/batch-create.js';
import { rendererOf, uaDataOf, newSeen, addSeen } from '../../src/browser/adspower/fingerprint-verify.js';
import { startProbeServer } from '../../src/browser/adspower/probe-server.js';
import { runStep, timestamp, testCountry } from '../lib.mjs';

const argv = process.argv;
const flagNum = (name, dflt) => { const a = argv.find((x) => x.startsWith(`--${name}=`)); if (a) return Number(a.slice(name.length + 3)); const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? Number(argv[i + 1]) : dflt; };
const flagStr = (name, dflt) => { const a = argv.find((x) => x.startsWith(`--${name}=`)); if (a) return a.slice(name.length + 3); const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt; };

const COUNT = flagNum('count', 3);
const RETRIES = flagNum('retries', 3);
const KEEP = argv.includes('--keep');
const COUNTRY = flagStr('country', null);
const PLAN = flagStr('plan', '');
const ads = new AdsPower({ account: 'test', ...(argv.includes('--show') ? { headless: '0' } : {}) });
const os = detectHostOs();
const headless = ads.cfg.headless === '1';
const allowedVersions = ads.newProfileVersions();
const limit = Number(process.env.UI_PROFILE_LIMIT) || 22;

const report = {
  at: new Date().toISOString(), host_platform: process.platform, port: ads.cfg.port,
  headless, count: COUNT, retries: RETRIES,
  expected: { chrome: allowedVersions }, profiles: [], control: null,
};
const made = [];
let exitCode = 0;
const probeServer = await startProbeServer();

const shortRenderer = (r) => (r ? r.replace(/^ANGLE \([^,]+, /, '').replace(/ \(0x.*$/, '') : '(none)');

/** Create a TEST profile for `preset` (or control fp), open it hidden, probe + read seeds, close. */
async function createAndMeasure(label, preset, proxyIndex, fpOverride = {}) {
  let created;
  try {
    created = await ads.createProfile({
      name: `${TEST_PREFIX}-verify-${label}-${timestamp()}`,
      remark: 'scripts/browser/adspower-create-verified.mjs - safe to delete',
      ...ads.testProxy(proxyIndex),
      fingerprint_config: { ...fpOverride },
    }, { preset, fresh: true, country: COUNTRY ?? testCountry() });
  } catch (err) {
    if (err.profile?.profile_id) made.push(err.profile.profile_id);
    throw err;
  }
  made.push(created.profile_id);
  const measured = await measureProfile(ads, created.profile_id, { url: probeServer.url, os, headless, launchArgs: created.launch_args });
  return { created, measured };
}

async function cleanup(id, fresh = false) {
  const idx = made.indexOf(id);
  if (idx < 0) return; // already cleaned up (don't double-delete -> "not found")
  await ads.closeAndConfirm(id).catch(() => {});
  try {
    if (fresh) await ads.deleteFreshProfiles([id]);
    else await ads.deleteTestProfiles([id]);
    made.splice(made.indexOf(id), 1);
  } catch (e) {
    exitCode = 1;
    console.log(`  cleanup: could not delete ${id}: ${e.message}`);
  }
}

console.log(`\nVerify-gate run on port ${ads.cfg.port}, ${report.headless ? 'hidden' : 'WINDOW SHOWN'}, host=${process.platform}`);

try {
  await runStep('status', async () => { if (!(await ads.status())) throw new Error('Local API not reachable'); });
  await runStep(`free slot (need >=1; plan limit ${limit})`, async () => {
    const n = (await ads.listProfiles()).length;
    report.used_slots = `${n}/${limit}`;
    // Strictly sequential (create -> probe -> delete -> next), so one free slot is enough.
    if (n + 1 > limit) throw new Error(`${n}/${limit} profiles in use: need >=1 free slot. Free one first.`);
    console.log(`  ${n}/${limit} used, ${limit - n} free — running SEQUENTIALLY (1 profile at a time).`);
  });

  // Control: noise OFF -> host canvas / WebGL-image hash reference (measured on-AdsPower, no real Chrome).
  await runStep('control (noise OFF): capture host canvas/WebGL-image hash', async () => {
    const { created, measured: { seeds, probe: fp } } = await createAndMeasure('control', undefined, 1, { canvas: '0', webgl_image: '0' });
    report.control = { profile_id: created.profile_id, chrome: created.chrome_version, canvas: fp.canvas, webglImage: fp.webglImage, seeds };
    console.log(`  control ${created.profile_id} Chrome ${created.chrome_version}: canvas=${fp.canvas} webglImage=${fp.webglImage}`);
    await cleanup(created.profile_id);
  });

  // The anti-adjacent plan of coherent Windows machines.
  const pool = presetsForOs(os);
  const plan = PLAN
    ? PLAN.split(',').map((k) => pool.find((p) => p.key === k.trim()) ?? (() => { throw new Error(`no preset ${k}`); })())
    : generateHardwarePlan(COUNT, { presets: pool });
  console.log(`\nplan (${plan.length}${PLAN ? ', given' : ', anti-adjacent'}): ${plan.map((p) => p.key).join(' -> ')}\n`);
  report.plan = plan.map((p) => p.key);

  const seen = newSeen();
  for (let i = 0; i < plan.length; i++) {
    const preset = plan[i];
    let attempt = 0;
    let passed = null;
    while (attempt <= RETRIES && !passed) {
      attempt++;
      const label = `${i + 1}${attempt > 1 ? `r${attempt - 1}` : ''}`;
      const { created, measured } = await runStep(`profile ${i + 1}/${plan.length} [${preset.key}] attempt ${attempt}: create+probe`, () =>
        createAndMeasure(label, preset, i % 2));
      const chrome = created.chrome_version;
      const check = judge({ os, measured, created, preset, allowedVersions, seen, headless });
      const { probe: fp, gate, seeds } = measured;
      const ua = uaDataOf(fp);
      const row = {
        n: i + 1, attempt, preset: preset.key, profile_id: created.profile_id, chrome,
        kernel: measured.kernel, uaCh: ua.fullVersion, arch: ua.architecture, bitness: ua.bitness, osVersion: ua.platformVersion, cores: fp.hardwareConcurrency, mem: fp.deviceMemory,
        renderer: rendererOf(fp), screen: fp.screen, outer: `${gate.outerW}x${gate.outerH}`, cssScreenMatch: gate.cssScreenMatch, launchArgs: created.launch_args, switches: measured.switches,
        languages: fp.languages, webgpu: `${gate.webgpuVendor}/${gate.webgpuArch}`, voices: gate.voicesCount, voicesLocal: gate.voicesLocal, timezone: gate.timezone,
        canvasDiff1b: gate.canvasDiff1b, canvasSameUrl: gate.canvasSameUrl, decodedDiff: gate.canvasDecodedDiff, audioDeterministic: gate.audioDeterministic, pageUrl: fp.url,
        canvasHash: fp.canvas, webglImageHash: fp.webglImage, audioHash: fp.audio, seeds,
        ok: check.ok, fails: check.fails, reported: check.checks.filter((c) => !c.enforced && !c.ok).map((c) => c.detail),
      };
      console.log(`    -> Chrome ${measured.kernel} arch=${ua.architecture}/${ua.bitness} cores=${fp.hardwareConcurrency} mem=${fp.deviceMemory} gpu="${shortRenderer(rendererOf(fp))}" canvas_id=${seeds?.canvas_id} audio_id=${seeds?.audio_id} ${check.ok ? 'PASS' : 'FAIL: ' + check.fails.join(', ')}`);
      await cleanup(created.profile_id, true); // sequential: free the slot; also proves the direct delete works
      if (check.ok) {
        addSeen(seen, check.identity);
        passed = row;
        report.profiles.push(row);
      } else if (attempt <= RETRIES) {
        report.profiles.push(row); // a failed attempt stays in the report
      } else {
        report.profiles.push(row);
        exitCode = 1;
        console.log(`    profile ${i + 1}: still failing after ${RETRIES} retries.`);
      }
    }
  }

  // Summary / proof.
  const passed = report.profiles.filter((p) => p.ok);
  const canvasSeeds = passed.map((p) => p.seeds?.canvas_id ?? p.canvasHash);
  const audioSeeds = passed.map((p) => p.seeds?.audio_id ?? p.audioHash);
  const canvasHashes = passed.map((p) => p.canvasHash);
  const webglHashes = passed.map((p) => p.webglImageHash);
  report.summary = {
    passed: passed.length, total: plan.length,
    canvasSeedsDistinct: new Set(canvasSeeds).size === canvasSeeds.length,
    audioSeedsDistinct: new Set(audioSeeds).size === audioSeeds.length,
    canvasHashesDistinct: new Set(canvasHashes).size === canvasHashes.length,
    webglImageHashesDistinct: new Set(webglHashes).size === webglHashes.length,
    anyCanvasEqualsHost: report.control ? canvasHashes.includes(report.control.canvas) : null,
    anyWebglImageEqualsHost: report.control ? webglHashes.includes(report.control.webglImage) : null,
  };
  if (passed.length < plan.length) exitCode = 1;
  if (!report.summary.canvasSeedsDistinct || !report.summary.audioSeedsDistinct) exitCode = 1;
  if (report.summary.anyCanvasEqualsHost || report.summary.anyWebglImageEqualsHost) exitCode = 1;

  // Table.
  console.log(`\n${'#'.padEnd(3)}${'preset'.padEnd(24)}${'arch'.padEnd(8)}${'cores'.padEnd(6)}${'mem'.padEnd(4)}${'gpu'.padEnd(26)}${'canvas_id'.padEnd(13)}${'audio_id'.padEnd(12)}${'canvasHash'.padEnd(12)}ok`);
  for (const p of report.profiles) {
    console.log(
      String(p.n).padEnd(3) + String(p.preset).padEnd(24) + `${p.arch}/${p.bitness}`.padEnd(8) +
      String(p.cores).padEnd(6) + String(p.mem).padEnd(4) + shortRenderer(p.renderer).slice(0, 25).padEnd(26) +
      String(p.seeds?.canvas_id).padEnd(13) + String(p.seeds?.audio_id).padEnd(12) +
      String(p.canvasHash).slice(0, 11).padEnd(12) + (p.ok ? 'YES' : 'no'),
    );
  }
  if (report.control) console.log(`control (noise OFF = host): canvas=${report.control.canvas} webglImage=${report.control.webglImage}`);
  console.log(`\nseeds distinct: canvas=${report.summary.canvasSeedsDistinct} audio=${report.summary.audioSeedsDistinct} | hashes distinct: canvas=${report.summary.canvasHashesDistinct} webglImage=${report.summary.webglImageHashesDistinct}`);
  console.log(`any noise-ON hash == host: canvas=${report.summary.anyCanvasEqualsHost} webglImage=${report.summary.anyWebglImageEqualsHost}`);
} catch (err) {
  exitCode = 1;
  report.error = err.message;
  console.log(`ERROR: ${err.message}`);
} finally {
  if (!KEEP) for (const id of [...made]) await cleanup(id);
  await probeServer.close();
}

const outFile = path.join(PROJECT_ROOT, 'out', `create-verified-${report.headless ? 'hidden' : 'shown'}-${timestamp()}.json`);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
console.log(`\nreport: ${path.relative(PROJECT_ROOT, outFile)}`);
console.log(`RESULT: ${exitCode ? 'FAIL' : 'PASS'}`);
process.exit(exitCode);
