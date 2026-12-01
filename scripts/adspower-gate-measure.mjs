// Measure, on THIS host, what each fingerprint setting from the reference guide really produces, before
// any of it becomes a gate. One throwaway TEST- profile per configuration (test proxy, hidden, no tabs),
// probed on http://localhost (no outside request), then deleted. Sequential: one free slot is enough.
//
// Usage: node scripts/adspower-gate-measure.mjs [--only a,b] [--show]
import fs from 'node:fs';
import path from 'node:path';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT, WINDOWS_PRESETS } from '../src/adspower/index.js';
import { evaluateInNewTab } from '../src/adspower/cdp.js';
import { FINGERPRINT_PROBE } from '../src/adspower/fingerprint-probe.js';
import { GATE_PROBE } from '../src/adspower/gate-probe.js';
import { startProbeServer } from '../src/adspower/probe-server.js';
import { timestamp } from './lib.mjs';

const argv = process.argv;
const onlyArg = argv.find((a) => a.startsWith('--only='))?.slice(7) ?? (argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : '');
const ONLY = onlyArg ? onlyArg.split(',') : null;
const ads = new AdsPower(argv.includes('--show') ? { headless: '0' } : {});
const OPEN = { ip_tab: '0', proxy_detection: '0', last_opened_tabs: '0' };
const iris = WINDOWS_PRESETS.find((p) => p.key === 'mainstream_iris_xe');

// Each case: fingerprint_config overrides on top of createProfile's new-profile defaults.
const CASES = [
  { key: 'default', note: 'new-profile defaults (preset, noise ON, screen pinned)', fp: {}, preset: iris },
  { key: 'noise_off', note: 'canvas/webgl_image/audio/client_rects = 0', fp: { canvas: '0', webgl_image: '0', audio: '0', client_rects: '0' }, preset: iris },
  { key: 'speech_0', note: 'speech_switch 0 (computer voices)', fp: { speech_switch: '0' }, preset: iris },
  { key: 'speech_1', note: 'speech_switch 1 (replaced voices)', fp: { speech_switch: '1' }, preset: iris },
  { key: 'webgpu_1', note: 'webgpu_switch 1 (match WebGL)', fp: { webgl: '2', webgl_config: { ...iris.webgl_config, webgpu: { webgpu_switch: '1' } } }, preset: iris },
  { key: 'webgpu_2', note: 'webgpu_switch 2 (real)', fp: { webgl: '2', webgl_config: { ...iris.webgl_config, webgpu: { webgpu_switch: '2' } } }, preset: iris },
  { key: 'devices', note: 'media_devices 1 + mac_address model 1 + device_name_switch 1', fp: { media_devices: '1', mac_address_config: { model: '1', address: '' }, device_name_switch: '1' }, preset: iris },
  { key: 'screen_none', note: 'screen_resolution none + --window-size launch arg', fp: { screen_resolution: 'none' }, preset: iris, open: { launch_args: ['--window-size=1280,900'] } },
  { key: 'screen_none_plain', note: 'screen_resolution none, no launch arg', fp: { screen_resolution: 'none' }, preset: iris },
  { key: 'screen_random', note: "screen_resolution 'random'", fp: { screen_resolution: 'random' }, preset: iris },
  { key: 'none_screeninfo', note: 'hidden: screen none + --screen-info of the host screen', fp: { screen_resolution: 'none' }, preset: iris, open: { launch_args: ['--screen-info={2304x1440 devicePixelRatio=1.25}', '--window-size=1280,900'] } },
  { key: 'none_screeninfo_wa', note: 'hidden: same + workAreaTop/Bottom for the taskbar', fp: { screen_resolution: 'none' }, preset: iris, open: { launch_args: ['--screen-info={2304x1440 devicePixelRatio=1.25 workAreaBottom=48}', '--window-size=1280,900'] } },
  { key: 'nvidia', note: 'NVIDIA RTX 3060 preset: does WebGPU follow WebGL?', fp: {}, preset: WINDOWS_PRESETS.find((p) => p.key === 'mid_rtx_3060') },
  { key: 'amd', note: 'AMD RX 6600 preset: does WebGPU follow WebGL?', fp: {}, preset: WINDOWS_PRESETS.find((p) => p.key === 'amd_rx_6600') },
  { key: 'cores_12', note: 'hardware_concurrency 12 through the CLI (Mac M-Pro core count)', fp: { hardware_concurrency: '12' }, preset: iris },
  { key: 'cores_24', note: 'hardware_concurrency 24 through the CLI (Mac M2 Ultra core count)', fp: { hardware_concurrency: '24' }, preset: iris },
  { key: 'cores_14', note: 'hardware_concurrency 14 through the CLI (the reference says the API refuses 14)', fp: { hardware_concurrency: '14' }, preset: iris },
  { key: 'cores_10', note: 'hardware_concurrency 10 through the CLI (Mac M4 core count)', fp: { hardware_concurrency: '10' }, preset: iris },
  { key: 'mac_on_this_host', note: 'macOS UA + Apple M3 renderer, 8 cores (what a Mac preset gives on this host)',
    fp: { random_ua: { ua_browser: ['chrome'], ua_system_version: ['Mac OS X 15'] }, webgl: '2', hardware_concurrency: '8',
      webgl_config: { unmasked_vendor: 'Google Inc. (Apple)', unmasked_renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)', webgpu: { webgpu_switch: '1' } },
      screen_resolution: 'none', speech_switch: '0' }, preset: iris },
];

const report = { at: new Date().toISOString(), host_platform: process.platform, host_arch: process.arch, port: ads.cfg.port, headless: ads.cfg.headless === '1', cases: [] };
const made = [];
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
        remark: 'scripts/adspower-gate-measure.mjs - safe to delete',
        ...ads.testProxy(report.cases.length % 2),
        fingerprint_config: { ...c.fp },
      }, { preset: c.preset });
      made.push(created.profile_id);
      row.profile_id = created.profile_id;
      row.chrome = created.chrome_version;
      const hitsBefore = server.hits();
      const expr = `(async () => ({ fp: await ${FINGERPRINT_PROBE}, gate: await ${GATE_PROBE} }))()`;
      const m = await ads.withProfile(created.profile_id, async ({ ws }) => {
        const seeds = await ads.readNoiseSeeds(created.profile_id).catch((e) => ({ error: e.message }));
        const v = await evaluateInNewTab(ws, expr, { url: server.url });
        return { seeds, ...v };
      }, { ...OPEN, ...(c.open ?? {}) });
      row.localHits = server.hits() - hitsBefore;
      row.seeds = m.seeds;
      row.fp = m.fp;
      row.gate = m.gate;
      const g = m.gate;
      console.log(`  arch=${m.fp.architecture}/${m.fp.bitness} os=${m.fp.uaPlatform} ${m.fp.uaPlatformVersion} cores=${m.fp.hardwareConcurrency} mem=${m.fp.deviceMemory} url=${m.fp.url} hits=${row.localHits}`);
      console.log(`  canvas diff1b=${g.canvasDiff1b} sameUrl=${g.canvasSameUrl} decodedDiff=${g.canvasDecodedDiff} | audio det=${g.audioDeterministic} (${g.audioA1})`);
      console.log(`  screen ${g.screenW}x${g.screenH} avail ${g.availW}x${g.availH} top=${g.availTop} outer ${g.outerW}x${g.outerH} dpr=${g.dpr} cssMatch=${g.cssScreenMatch}`);
      console.log(`  webgl=${g.webglVendorString}`);
      console.log(`  webgpu present=${g.webgpuPresent} adapter=${g.webgpuAdapter} vendor=${g.webgpuVendor} arch=${g.webgpuArch} ${g.webgpuError ?? ''}`);
      console.log(`  voices=${g.voicesCount} local=${g.voicesLocal} [${g.voicesSample}]`);
      console.log(`  media=${g.mediaDevices} | winFonts=${g.fontsWindowsOnly} | macFonts=${g.fontsMacOnly} | platform=${g.navigatorPlatform} | ua=(${g.uaOsToken}) | tz=${g.timezone} | langs=${m.fp.languages}`);
    } catch (e) {
      row.error = e.message;
      console.log(`  ERROR: ${e.message}`);
      if (e.profile?.profile_id && !made.includes(e.profile.profile_id)) made.push(e.profile.profile_id);
    }
    if (row.profile_id) await cleanup(row.profile_id);
  }
} catch (err) {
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
