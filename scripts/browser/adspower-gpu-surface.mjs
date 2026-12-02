// What each NEW-profile preset (and a few GPU settings) shows through WebGPU and WebGL beyond the label: one throwaway
// TEST- profile per case (test proxy, hidden, no tabs), GPU_SURFACE_PROBE on http://localhost (no outside request),
// the WebGLFP file and GPU launch switches read from the browser process, then deleted. Sequential.
//
// Usage: node scripts/browser/adspower-gpu-surface.mjs [--only a,b] [--list]
import fs from 'node:fs';
import path from 'node:path';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT, WINDOWS_PRESETS } from '../../src/browser/adspower/index.js';
import { GATE_OPEN } from '../../src/browser/adspower/batch-create.js';
import { evaluateInNewTab } from '../../src/browser/adspower/cdp.js';
import { GPU_SURFACE_PROBE } from '../../src/browser/adspower/gpu-surface-probe.js';
import { readGpuLaunch } from '../../src/browser/adspower/noise.js';
import { startProbeServer } from '../../src/browser/adspower/probe-server.js';
import { timestamp, testCountry } from '../lib.mjs';

const argv = process.argv;
const onlyArg = argv.find((a) => a.startsWith('--only='))?.slice(7) ?? (argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : '');
const ONLY = onlyArg ? onlyArg.split(',') : null;
const ads = new AdsPower({ account: 'test' });
const P = (key) => WINDOWS_PRESETS.find((p) => p.key === key);
const iris = P('ultrabook_iris_xe');
const withWebgpu = (preset, sw) => ({ webgl: '2', webgl_config: { ...preset.webgl_config, webgpu: { webgpu_switch: sw } } });

// fp: fingerprint_config overrides on top of the preset (caller values win in applyHardwarePreset).
export const CASES = [
  ...WINDOWS_PRESETS.map((p) => ({ key: p.key, note: `${p.label} (new-profile defaults)`, preset: p, fp: {} })),
  { key: 'iris_webgpu_0', note: 'Iris Xe preset, webgpu_switch 0 (disabled)', preset: iris, fp: withWebgpu(iris, '0') },
  { key: 'iris_webgpu_2', note: 'Iris Xe preset, webgpu_switch 2 (real)', preset: iris, fp: withWebgpu(iris, '2') },
  { key: 'rtx3060_webgpu_2', note: 'RTX 3060 preset, webgpu_switch 2 (real)', preset: P('desktop_rtx3060'), fp: withWebgpu(P('desktop_rtx3060'), '2') },
  { key: 'webgl_0', note: "webgl '0' (computer default), no webgl_config", preset: iris, fp: { webgl: '0', webgl_config: undefined } },
  { key: 'webgl_3', note: "webgl '3' (random)", preset: iris, fp: { webgl: '3', webgl_config: undefined } },
  { key: 'gpu_1', note: "gpu '1' (hardware acceleration on), RTX 3060 preset", preset: P('desktop_rtx3060'), fp: { gpu: '1' } },
  { key: 'gpu_2', note: "gpu '2' (hardware acceleration off), RTX 3060 preset", preset: P('desktop_rtx3060'), fp: { gpu: '2' } },
];

if (argv.includes('--list')) {
  for (const c of CASES) console.log(`${c.key}\t${c.note}`);
  process.exit(0);
}

const report = { at: new Date().toISOString(), port: ads.cfg.port, cases: [] };
const made = [];
let exitCode = 0;
const server = await startProbeServer();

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
  const before = (await ads.listProfiles({}, { account: 'test' })).length;
  report.profilesBefore = before;
  console.log(`gpu surface on port ${ads.cfg.port}, probe page ${server.url}, profiles before: ${before}`);
  for (const c of CASES) {
    if (ONLY && !ONLY.includes(c.key)) continue;
    const row = { key: c.key, note: c.note, preset: c.preset.key };
    report.cases.push(row);
    console.log(`\n== ${c.key}: ${c.note}`);
    try {
      const fp = Object.fromEntries(Object.entries(c.fp).filter(([, v]) => v !== undefined));
      // webgl '0' / '3' must not get the preset's webgl_config merged in: send an explicit null-free override.
      const created = await ads.createProfile({
        name: `${TEST_PREFIX}-gpusurf-${c.key}-${timestamp()}`,
        remark: 'scripts/browser/adspower-gpu-surface.mjs - safe to delete',
        ...ads.testProxy(report.cases.length % 2),
        fingerprint_config: fp,
      }, { preset: c.preset, country: testCountry(), fresh: true });
      made.push(created.profile_id);
      row.profile_id = created.profile_id;
      row.chrome = created.chrome_version;
      row.sent = { webgl: created.fingerprint_config?.webgl, webgl_config: created.fingerprint_config?.webgl_config, gpu: created.fingerprint_config?.gpu };
      const hitsBefore = server.hits();
      const m = await ads.withProfile(created.profile_id, async ({ ws }) => {
        const launch = await readGpuLaunch(created.profile_id).catch((e) => ({ error: e.message }));
        const surface = await evaluateInNewTab(ws, GPU_SURFACE_PROBE, { url: server.url });
        return { launch, surface };
      }, { ...GATE_OPEN, headless: '1' });
      row.localHits = server.hits() - hitsBefore;
      row.launch = m.launch;
      row.surface = m.surface;
      const a = m.surface.webgpuPage?.adapters?.default;
      console.log(`  chrome=${row.chrome} hits=${row.localHits} webgl=${m.surface.webgl1?.unmaskedRenderer}`);
      console.log(`  webgpu present=${m.surface.webgpuPage?.present} ${a?.info?.vendor}/${a?.info?.architecture} sub=${a?.info?.subgroupMinSize}-${a?.info?.subgroupMaxSize} features=${a?.features?.length} fmt=${m.surface.webgpuPage?.preferredCanvasFormat}`);
      console.log(`  WebGLFP keys: ${m.launch?.webglFp ? Object.keys(m.launch.webglFp).join(',') : m.launch?.error ?? 'none'} | switches: ${JSON.stringify(m.launch?.gpuSwitches ?? {})}`);
    } catch (e) {
      row.error = e.message;
      exitCode = 1;
      console.log(`  ERROR: ${e.message}`);
      if (e.profile?.profile_id && !made.includes(e.profile.profile_id)) made.push(e.profile.profile_id);
    }
    if (row.profile_id) await cleanup(row.profile_id);
    if (made.length) throw new Error('a TEST profile could not be deleted: stopping');
  }
  report.profilesAfter = (await ads.listProfiles({}, { account: 'test' })).length;
  console.log(`\nprofiles before ${report.profilesBefore}, after ${report.profilesAfter}`);
} catch (err) {
  exitCode = 1;
  report.error = err.message;
  console.log(`ERROR: ${err.message}`);
} finally {
  for (const id of [...made]) await cleanup(id);
  await server.close();
}

const outFile = path.join(PROJECT_ROOT, 'out', `gpu-surface-ads-${timestamp()}.json`);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
console.log(`report: ${path.relative(PROJECT_ROOT, outFile)}`);
console.log(`RESULT: ${exitCode ? 'FAIL' : 'PASS'}`);
process.exit(exitCode);
