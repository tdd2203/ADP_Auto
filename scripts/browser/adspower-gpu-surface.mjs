// What each NEW-profile preset (and a few GPU settings) shows through WebGPU and WebGL beyond the label: one throwaway
// TEST- profile per case (test proxy, hidden, no tabs), GPU_SURFACE_PROBE on http://localhost (no outside request),
// the WebGLFP file and GPU launch switches read from the browser process, then deleted. Sequential.
//
// Usage: node scripts/browser/adspower-gpu-surface.mjs [--only a,b] [--list]
import fs from 'node:fs';
import path from 'node:path';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT, presetsForOs, detectHostOs } from '../../src/browser/adspower/index.js';
import { makePreset } from '../../src/browser/adspower/hardware-presets.js';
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
// The presets of this host's OS. The Windows-named cases exist where their presets do; on any other host the
// settings are tried on its first drawable preset.
const PRESETS = presetsForOs(detectHostOs());
const P = (key) => PRESETS.find((p) => p.key === key);
const iris = P('ultrabook_iris_xe');
const base = iris ?? PRESETS.find((p) => p.weight > 0);
const dedicated = P('desktop_rtx3060') ?? base;
const [bk, bn, dk, dn] = iris ? ['iris', 'Iris Xe', 'rtx3060', 'RTX 3060'] : [base.key, base.label, base.key, base.label];
const withWebgpu = (preset, sw) => ({ webgl: '2', webgl_config: { ...preset.webgl_config, webgpu: { webgpu_switch: sw } } });

// fp: fingerprint_config overrides on top of the preset (caller values win in applyHardwarePreset).
export const CASES = [
  ...PRESETS.map((p) => ({ key: p.key, note: `${p.label} (new-profile defaults)`, preset: p, fp: {} })),
  { key: `${bk}_webgpu_0`, note: `${bn} preset, webgpu_switch 0 (disabled)`, preset: base, fp: withWebgpu(base, '0') },
  { key: `${bk}_webgpu_2`, note: `${bn} preset, webgpu_switch 2 (real)`, preset: base, fp: withWebgpu(base, '2') },
  ...(dedicated === base ? [] : [{ key: `${dk}_webgpu_2`, note: `${dn} preset, webgpu_switch 2 (real)`, preset: dedicated, fp: withWebgpu(dedicated, '2') }]),
  { key: 'webgl_0', note: "webgl '0' (computer default); the preset's webgl_config is still sent and ignored", preset: base, fp: { webgl: '0', webgl_config: undefined } },
  { key: 'webgl_3', note: "webgl '3' (random); the preset's webgl_config is still sent and ignored", preset: base, fp: { webgl: '3', webgl_config: undefined } },
  { key: 'gpu_1', note: `gpu '1' (hardware acceleration on), ${dn} preset`, preset: dedicated, fp: { gpu: '1' } },
  // Intel candidates (not presets yet): which architecture label does AdsPower give them?
  ...(iris ? [
    ['cand_iris_xe_adl', { label: 'Iris Xe (Alder Lake-P)', cores: '16', form: 'laptop', model: 'Intel(R) Iris(R) Xe Graphics', hex: '000046A6' }],
    ['cand_iris_xe_rpl', { label: 'Iris Xe (Raptor Lake-U)', cores: '12', form: 'laptop', model: 'Intel(R) Iris(R) Xe Graphics', hex: '0000A7A1' }],
    ['cand_uhd770_adl', { label: 'UHD 770 (Alder Lake-S)', cores: '12', form: 'desktop', model: 'Intel(R) UHD Graphics 770', hex: '00004680' }],
    ['cand_uhd770_rpl', { label: 'UHD 770 (Raptor Lake-S)', cores: '20', form: 'desktop', model: 'Intel(R) UHD Graphics 770', hex: '0000A780' }],
    ['cand_uhd730', { label: 'UHD 730 (Alder Lake-S)', cores: '8', form: 'desktop', model: 'Intel(R) UHD Graphics 730', hex: '00004692' }],
    ['cand_arc_graphics', { label: 'Arc Graphics (Meteor Lake)', cores: '16', form: 'laptop', model: 'Intel(R) Arc(TM) Graphics', hex: '00007D55' }],
  ] : []).map(([key, o]) => ({ key, note: `candidate ${o.label}`, preset: makePreset(key, { weight: 0, vendor: 'Intel', ...o }), fp: {} })),
  { key: 'gpu_2', note: `gpu '2' (hardware acceleration off), ${dn} preset`, preset: dedicated, fp: { gpu: '2' } },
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
