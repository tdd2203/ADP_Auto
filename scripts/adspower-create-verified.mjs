// OS-aware "create clean NEW profiles with a verify gate" — the Windows path.
//
// Method (distilled from the reference Apple batch script, adapted for this Windows host):
//   1. generateHardwarePlan(N): N coherent Windows machines (GPU <-> core count from ONE real PC),
//      anti-adjacent so no two profiles in a row are the same machine.
//   2. For each planned machine: createProfile (TEST- name, test proxy, HIDDEN, no startup tabs) with
//      kernel == UA == Chrome 155, noise ON (canvas/webgl_image/client_rects/audio = 1), screen pinned,
//      webrtc 'forward', clean languages.
//   3. VERIFY over CDP (fingerprint-verify.js, Windows gates): Chrome 155, architecture x86 / bitness 64,
//      cores == preset, deviceMemory == 8, WebGL renderer == the preset's pinned GPU, noise seeds
//      present, and canvas/audio SEEDS unique in the batch. The Windows gate does NOT check canvas
//      determinism (GPU-2D readback is non-deterministic here even in real Chrome) nor webgpu == apple.
//   4. A FAILING profile (e.g. an x86->something bad roll) is deleted and re-created, up to --retries.
//
// Proof of "clean + no collision" without touching real Chrome (owner's rule): a noise-OFF control
// profile (canvas/webgl_image = 0) gives the HOST canvas/WebGL-image hash on this machine (measured);
// every noise-ON profile's hash is compared against it and must differ.
//
// Everything created here is a throwaway TEST- profile (test proxy, hidden) and is deleted at the end.
// Capacity note: with only 1 free profile slot the run is SEQUENTIAL (create -> probe -> record ->
// delete -> next); the batch dedup is validated across the recorded seeds, which are stable per profile.
//
// Usage: node scripts/adspower-create-verified.mjs [--count 3] [--retries 3] [--show] [--keep]
//        [--arch x86] [--bitness 64]
import fs from 'node:fs';
import path from 'node:path';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT, generateHardwarePlan } from '../src/adspower/index.js';
import { evaluateInNewTab } from '../src/adspower/cdp.js';
import { FINGERPRINT_PROBE } from '../src/adspower/fingerprint-probe.js';
import { verifyWindowsProfile, rendererOf, newSeen, addSeen } from '../src/adspower/fingerprint-verify.js';
import { startProbeServer } from '../src/adspower/probe-server.js';
import { runStep, timestamp } from './lib.mjs';

const argv = process.argv;
const flagNum = (name, dflt) => { const a = argv.find((x) => x.startsWith(`--${name}=`)); if (a) return Number(a.slice(name.length + 3)); const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? Number(argv[i + 1]) : dflt; };
const flagStr = (name, dflt) => { const a = argv.find((x) => x.startsWith(`--${name}=`)); if (a) return a.slice(name.length + 3); const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt; };

const COUNT = flagNum('count', 3);
const RETRIES = flagNum('retries', 3);
const KEEP = argv.includes('--keep');
const EXPECT_ARCH = flagStr('arch', 'x86');
const EXPECT_BITNESS = flagStr('bitness', '64');
const ads = new AdsPower(argv.includes('--show') ? { headless: '0' } : {});
const OPEN = { ip_tab: '0', proxy_detection: '0', last_opened_tabs: '0' };
const limit = Number(process.env.UI_PROFILE_LIMIT) || 22;

const report = {
  at: new Date().toISOString(), host_platform: process.platform, port: ads.cfg.port,
  headless: ads.cfg.headless === '1', count: COUNT, retries: RETRIES,
  expected: { chrome: '155', arch: EXPECT_ARCH, bitness: EXPECT_BITNESS }, profiles: [], control: null,
};
const made = [];
let exitCode = 0;
const probeServer = await startProbeServer();

const shortRenderer = (r) => (r ? r.replace(/^ANGLE \([^,]+, /, '').replace(/ \(0x.*$/, '') : '(none)');

/** Create a TEST profile for `preset` (or control fp), open it hidden, probe + read seeds, close. */
async function createAndMeasure(label, preset, proxyIndex, fpOverride = {}) {
  const created = await ads.createProfile({
    name: `${TEST_PREFIX}-verify-${label}-${timestamp()}`,
    remark: 'scripts/adspower-create-verified.mjs - safe to delete',
    ...ads.testProxy(proxyIndex),
    fingerprint_config: { ...fpOverride },
  }, { preset });
  made.push(created.profile_id);
  const m = await ads.withProfile(created.profile_id, async ({ ws }) => {
    const seeds = await ads.readNoiseSeeds(created.profile_id);
    const fp = await evaluateInNewTab(ws, FINGERPRINT_PROBE, { url: probeServer.url }); // local page: no outside request
    return { seeds, fp };
  }, OPEN);
  return { created, ...m };
}

async function cleanup(id) {
  const idx = made.indexOf(id);
  if (idx < 0) return; // already cleaned up (don't double-delete -> "not found")
  await ads.closeAndConfirm(id).catch(() => {});
  try {
    await ads.deleteTestProfiles([id]);
    made.splice(made.indexOf(id), 1);
  } catch (e) {
    exitCode = 1;
    console.log(`  cleanup: could not delete ${id}: ${e.message}`);
  }
}

console.log(`\nWindows verify-gate run on port ${ads.cfg.port}, ${report.headless ? 'hidden' : 'WINDOW SHOWN'}, host=${process.platform}`);
if (process.platform !== 'win32') console.log('  WARNING: hardware presets are Windows machines; this host is not win32. Method is host=Windows only.');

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
    const { created, seeds, fp } = await createAndMeasure('control', undefined, 1, { canvas: '0', webgl_image: '0' });
    report.control = { profile_id: created.profile_id, chrome: created.chrome_version, canvas: fp.canvas, webglImage: fp.webglImage, seeds };
    console.log(`  control ${created.profile_id} Chrome ${created.chrome_version}: canvas=${fp.canvas} webglImage=${fp.webglImage}`);
    await cleanup(created.profile_id);
  });

  // The anti-adjacent plan of coherent Windows machines.
  const plan = generateHardwarePlan(COUNT);
  console.log(`\nplan (${COUNT}, anti-adjacent): ${plan.map((p) => p.key).join(' -> ')}\n`);
  report.plan = plan.map((p) => p.key);

  const seen = newSeen();
  for (let i = 0; i < plan.length; i++) {
    const preset = plan[i];
    let attempt = 0;
    let passed = null;
    while (attempt <= RETRIES && !passed) {
      attempt++;
      const label = `${i + 1}${attempt > 1 ? `r${attempt - 1}` : ''}`;
      const { created, seeds, fp } = await runStep(`profile ${i + 1}/${COUNT} [${preset.key}] attempt ${attempt}: create+probe`, () =>
        createAndMeasure(label, preset, i % 2));
      const chrome = created.chrome_version;
      const check = verifyWindowsProfile({ probe: fp, seeds, preset, chromeVersion: chrome, seen, expectedArch: EXPECT_ARCH, expectedBitness: EXPECT_BITNESS });
      const row = {
        n: i + 1, attempt, preset: preset.key, profile_id: created.profile_id, chrome,
        arch: fp.architecture, bitness: fp.bitness, cores: fp.hardwareConcurrency, mem: fp.deviceMemory,
        renderer: rendererOf(fp), screen: fp.screen, languages: fp.languages,
        canvasHash: fp.canvas, webglImageHash: fp.webglImage, audioHash: fp.audio, seeds,
        ok: check.ok, fails: check.fails,
      };
      console.log(`    -> arch=${fp.architecture}/${fp.bitness} cores=${fp.hardwareConcurrency} mem=${fp.deviceMemory} gpu="${shortRenderer(rendererOf(fp))}" canvas_id=${seeds.canvas_id} audio_id=${seeds.audio_id} ${check.ok ? 'PASS' : 'FAIL: ' + check.fails.join(', ')}`);
      await cleanup(created.profile_id); // sequential: free the slot (seeds already recorded)
      if (check.ok) {
        addSeen(seen, seeds);
        passed = row;
        report.profiles.push(row);
      } else if (attempt > RETRIES) {
        report.profiles.push(row);
        exitCode = 1;
        console.log(`    profile ${i + 1}: still failing after ${RETRIES} retries.`);
      }
    }
  }

  // Summary / proof.
  const passed = report.profiles.filter((p) => p.ok);
  const canvasSeeds = passed.map((p) => p.seeds.canvas_id);
  const audioSeeds = passed.map((p) => p.seeds.audio_id);
  const canvasHashes = passed.map((p) => p.canvasHash);
  const webglHashes = passed.map((p) => p.webglImageHash);
  report.summary = {
    passed: passed.length, total: COUNT,
    canvasSeedsDistinct: new Set(canvasSeeds).size === canvasSeeds.length,
    audioSeedsDistinct: new Set(audioSeeds).size === audioSeeds.length,
    canvasHashesDistinct: new Set(canvasHashes).size === canvasHashes.length,
    webglImageHashesDistinct: new Set(webglHashes).size === webglHashes.length,
    anyCanvasEqualsHost: report.control ? canvasHashes.includes(report.control.canvas) : null,
    anyWebglImageEqualsHost: report.control ? webglHashes.includes(report.control.webglImage) : null,
  };
  if (passed.length < COUNT) exitCode = 1;
  if (!report.summary.canvasSeedsDistinct || !report.summary.audioSeedsDistinct) exitCode = 1;
  if (report.summary.anyCanvasEqualsHost || report.summary.anyWebglImageEqualsHost) exitCode = 1;

  // Table.
  console.log(`\n${'#'.padEnd(3)}${'preset'.padEnd(20)}${'arch'.padEnd(8)}${'cores'.padEnd(6)}${'mem'.padEnd(4)}${'gpu'.padEnd(26)}${'canvas_id'.padEnd(13)}${'audio_id'.padEnd(12)}${'canvasHash'.padEnd(12)}ok`);
  for (const p of report.profiles) {
    console.log(
      String(p.n).padEnd(3) + String(p.preset).padEnd(20) + `${p.arch}/${p.bitness}`.padEnd(8) +
      String(p.cores).padEnd(6) + String(p.mem).padEnd(4) + shortRenderer(p.renderer).slice(0, 25).padEnd(26) +
      String(p.seeds.canvas_id).padEnd(13) + String(p.seeds.audio_id).padEnd(12) +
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
