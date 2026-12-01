// Measure, on THIS host, what each fingerprint setting from the reference guide really produces, before
// any of it becomes a gate. One throwaway TEST- profile per configuration (test proxy, hidden, no tabs),
// probed on http://localhost (no outside request), then deleted. Sequential: one free slot is enough.
//
// Usage: node scripts/browser/adspower-gate-measure.mjs [--only a,b] [--show]
import fs from 'node:fs';
import path from 'node:path';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT, WINDOWS_PRESETS } from '../../src/browser/adspower/index.js';
import { measureProfile, judge } from '../../src/browser/adspower/batch-create.js';
import { uaDataOf } from '../../src/browser/adspower/fingerprint-verify.js';
import { startProbeServer } from '../../src/browser/adspower/probe-server.js';
import { readHostScreen, screenInfoArg } from '../../src/platform/index.js';
import { timestamp, testCountry } from '../lib.mjs';

const argv = process.argv;
const onlyArg = argv.find((a) => a.startsWith('--only='))?.slice(7) ?? (argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : '');
const ONLY = onlyArg ? onlyArg.split(',') : null;
const ads = new AdsPower({ account: 'test', ...(argv.includes('--show') ? { headless: '0' } : {}) });
const preset = (key) => WINDOWS_PRESETS.find((p) => p.key === key);
const iris = preset('ultrabook_iris_xe');
const hostScreen = await readHostScreen();
if (!hostScreen) { console.log('gate-measure: Windows only (the cases are Windows machines).'); process.exit(1); }

// Each case: fingerprint_config overrides on top of createProfile's new-profile defaults. `gate` says whether
// the full gate must pass ('pass'), must reject ('fail'), or is only printed (no value: a deliberate override).
const CASES = [
  { key: 'default', note: 'new-profile defaults (preset, noise ON, screen pinned, launch args stored)', fp: {}, preset: iris, gate: 'pass' },
  { key: 'noise_off', note: 'canvas/webgl_image/audio/client_rects = 0', fp: { canvas: '0', webgl_image: '0', audio: '0', client_rects: '0' }, preset: iris, gate: 'fail' },
  { key: 'speech_0', note: 'speech_switch 0 (computer voices)', fp: { speech_switch: '0' }, preset: iris },
  { key: 'speech_1', note: 'speech_switch 1 (replaced voices)', fp: { speech_switch: '1' }, preset: iris, gate: 'fail' },
  { key: 'webgpu_1', note: 'webgpu_switch 1 (match WebGL)', fp: { webgl: '2', webgl_config: { ...iris.webgl_config, webgpu: { webgpu_switch: '1' } } }, preset: iris },
  { key: 'webgpu_2', note: 'webgpu_switch 2 (real)', fp: { webgl: '2', webgl_config: { ...iris.webgl_config, webgpu: { webgpu_switch: '2' } } }, preset: iris, gate: 'fail' },
  { key: 'devices', note: 'media_devices 1 + mac_address model 1 + device_name_switch 1', fp: { media_devices: '1', mac_address_config: { model: '1', address: '' }, device_name_switch: '1' }, preset: iris },
  { key: 'screen_none', note: 'screen_resolution none + --window-size launch arg', fp: { screen_resolution: 'none' }, preset: iris, open: { launch_args: ['--window-size=1280,900'] }, gate: 'fail' },
  { key: 'screen_none_plain', note: 'screen_resolution none, no launch arg', fp: { screen_resolution: 'none' }, preset: iris, gate: 'fail' },
  { key: 'screen_random', note: "screen_resolution 'random'", fp: { screen_resolution: 'random' }, preset: iris, gate: 'fail' },
  { key: 'screen_1920', note: 'screen pinned 1920_1080, stored launch args not passed at open', fp: { screen_resolution: '1920_1080' }, preset: iris, gate: 'pass' },
  { key: 'none_screeninfo', note: 'hidden: screen none + --screen-info of the host screen (CSS pixels, wrong unit)', fp: { screen_resolution: 'none' }, preset: iris, open: { launch_args: ['--screen-info={2304x1440 devicePixelRatio=1.25}', '--window-size=1280,900'] }, gate: 'fail' },
  { key: 'none_screeninfo_wa', note: 'hidden: same + workAreaBottom for the taskbar', fp: { screen_resolution: 'none' }, preset: iris, open: { launch_args: ['--screen-info={2304x1440 devicePixelRatio=1.25 workAreaBottom=48}', '--window-size=1280,900'] }, gate: 'fail' },
  { key: 'none_hostscreen', note: 'hidden: screen none + --screen-info in physical pixels (host-screen.js)', fp: { screen_resolution: 'none' }, preset: iris, open: { launch_args: [screenInfoArg(hostScreen), '--window-size=1280,900'] }, gate: 'pass' },
  ...WINDOWS_PRESETS.filter((p) => p !== iris).map((p) => ({ key: p.key, note: `${p.label}: does WebGPU follow WebGL?`, fp: {}, preset: p, gate: 'pass' })),
  { key: 'rx6600', note: 'AMD RX 6600 strings (not a preset any more; kept to compare with earlier runs)', preset: preset('desktop_rx7600'),
    fp: { hardware_concurrency: '8', webgl: '2', webgl_config: { unmasked_vendor: 'Google Inc. (AMD)', unmasked_renderer: 'ANGLE (AMD, AMD Radeon RX 6600 (0x000073FF) Direct3D11 vs_5_0 ps_5_0, D3D11)' } } },
  { key: 'cores_12', note: 'hardware_concurrency 12 through the CLI (Mac M-Pro core count)', fp: { hardware_concurrency: '12' }, preset: iris },
  { key: 'cores_24', note: 'hardware_concurrency 24 through the CLI (Mac M2 Ultra core count)', fp: { hardware_concurrency: '24' }, preset: iris },
  { key: 'cores_14', note: 'hardware_concurrency 14 through the CLI (the reference says the API refuses 14)', fp: { hardware_concurrency: '14' }, preset: iris },
  { key: 'cores_10', note: 'hardware_concurrency 10 through the CLI (Mac M4 core count)', fp: { hardware_concurrency: '10' }, preset: iris },
  { key: 'mac_on_this_host', note: 'macOS UA + Apple M3 renderer, 8 cores (what a Mac preset gives on this host)',
    fp: { random_ua: { ua_browser: ['chrome'], ua_system_version: ['Mac OS X 15'] }, webgl: '2', hardware_concurrency: '8',
      webgl_config: { unmasked_vendor: 'Google Inc. (Apple)', unmasked_renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)', webgpu: { webgpu_switch: '1' } },
      screen_resolution: 'none', speech_switch: '0' }, preset: iris, gate: 'fail' },
];

const report = { at: new Date().toISOString(), host_platform: process.platform, host_arch: process.arch, port: ads.cfg.port, headless: ads.cfg.headless === '1', cases: [] };
const made = [];
let exitCode = 0;
const server = await startProbeServer();
console.log(`gate measurement on port ${ads.cfg.port}, host=${process.platform}/${process.arch}, probe page ${server.url}`);

async function cleanup(id) {
  await ads.closeAndConfirm(id).catch(() => {});
  try {
    await ads.deleteTestProfiles([id]);
    made.splice(made.indexOf(id), 1);
  } catch (e) {
    console.log(`  cleanup: could not delete ${id}: ${e.message}`);
  }
}

try {
  if (!(await ads.status())) throw new Error('Local API not reachable');
  for (const c of CASES) {
    if (ONLY && !ONLY.includes(c.key)) continue;
    const row = { key: c.key, note: c.note };
    report.cases.push(row);
    console.log(`\n== ${c.key}: ${c.note}`);
    try {
      const created = await ads.createProfile({
        name: `${TEST_PREFIX}-measure-${c.key}-${timestamp()}`,
        remark: 'scripts/browser/adspower-gate-measure.mjs - safe to delete',
        ...ads.testProxy(report.cases.length % 2),
        fingerprint_config: { ...c.fp },
      }, { preset: c.preset, country: testCountry() });
      made.push(created.profile_id);
      row.profile_id = created.profile_id;
      row.chrome = created.chrome_version;
      row.screen_resolution = created.screen_resolution;
      row.launch_args = created.launch_args;
      const hitsBefore = server.hits();
      const m = await measureProfile(ads, created.profile_id, {
        url: server.url, os: 'windows', headless: report.headless, launchArgs: created.launch_args, openArgs: c.open?.launch_args ?? [],
      });
      row.localHits = server.hits() - hitsBefore;
      row.kernel = m.kernel;
      row.seeds = m.seeds;
      row.switches = m.switches;
      row.fp = m.probe;
      row.gate = m.gate;
      const verdict = judge({
        os: 'windows', measured: m, created, preset: c.preset, allowedVersions: ads.newProfileVersions(), headless: report.headless, hostScreen,
      });
      row.verdict = { ok: verdict.ok, fails: verdict.fails, expected: c.gate ?? null };
      row.asExpected = !c.gate || verdict.ok === (c.gate === 'pass');
      if (!row.asExpected) exitCode = 1;
      const g = m.gate;
      const ua = uaDataOf(m.probe);
      console.log(`  kernel=${m.kernel} arch=${ua.architecture}/${ua.bitness} os=${ua.platform} ${ua.platformVersion} cores=${m.probe.hardwareConcurrency} mem=${m.probe.deviceMemory} url=${m.probe.url} hits=${row.localHits}`);
      console.log(`  canvas diff1b=${g.canvasDiff1b} sameUrl=${g.canvasSameUrl} decodedDiff=${g.canvasDecodedDiff} | audio det=${g.audioDeterministic} (${g.audioA1})`);
      console.log(`  screen ${g.screenW}x${g.screenH} avail ${g.availW}x${g.availH} top=${g.availTop} outer ${g.outerW}x${g.outerH} dpr=${g.dpr} cssMatch=${g.cssScreenMatch} switches=${JSON.stringify(m.switches)}`);
      console.log(`  webgl=${g.webglVendorString}`);
      console.log(`  webgpu present=${g.webgpuPresent} adapter=${g.webgpuAdapter} vendor=${g.webgpuVendor} arch=${g.webgpuArch} ${g.webgpuError ?? ''}`);
      console.log(`  voices=${g.voicesCount} local=${g.voicesLocal} [${g.voicesSample}]`);
      console.log(`  media=${g.mediaDevices} | winFonts=${g.fontsWindowsOnly} | macFonts=${g.fontsMacOnly} | platform=${g.navigatorPlatform} | ua=(${g.uaOsToken}) | tz=${g.timezone} | langs=${m.probe.languages}`);
      console.log(`  gate: ${verdict.ok ? 'PASS' : 'REJECT ' + verdict.fails.join('; ')} (expected: ${c.gate ?? 'not judged'})${row.asExpected ? '' : '  <-- UNEXPECTED'}`);
    } catch (e) {
      row.error = e.message;
      if (!/cores_14/.test(c.key)) exitCode = 1;
      console.log(`  ERROR: ${e.message}`);
      if (e.profile?.profile_id && !made.includes(e.profile.profile_id)) made.push(e.profile.profile_id);
    }
    if (row.profile_id) await cleanup(row.profile_id);
    if (made.length) throw new Error('a TEST profile could not be deleted: stopping');
  }
} catch (err) {
  exitCode = 1;
  report.error = err.message;
  console.log(`ERROR: ${err.message}`);
} finally {
  for (const id of [...made]) await cleanup(id);
  await server.close();
}

const outFile = path.join(PROJECT_ROOT, 'out', `gate-measure-${timestamp()}.json`);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
console.log(`\nreport: ${path.relative(PROJECT_ROOT, outFile)}`);
console.log(`RESULT: ${exitCode ? 'FAIL' : 'PASS'}`);
process.exit(exitCode);
