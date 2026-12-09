// Measure the canvas first-read step of Chrome 158 on THIS Windows PC, for the gate's canvasStable check
// (gate-rules.js canvasReadShift; the macOS value came from out/score/round-29/, 2026-12-07).
//
// Same method as round 29 on the Mac:
//   (a) the installed Google Chrome 158, headless, on a throwaway user-data folder (no account, no profile of yours);
//   (b) one fresh TEST- profile per noise setting on the AdsPower 158 kernel, hidden, test proxy, probed on
//       http://localhost only, then deleted (rule 1: TEST- profiles only).
// Each target is read RUNS times (default 3) with the gate probe (gate-probe.js) and the round-29 history probe.
//
// Needs (.env): ADS_TEST_API_KEY with the TEST account logged into AdsPower, ADS_TEST_PROXY_IDS. Stops before creating
// anything when Chrome 158, the AdsPower 158 kernel, the TEST account or the test proxy is missing.
//
// The profiles use this PC's saved new-profile settings (the conditions a real new profile is made with); the noise
// fields each one really got are written to the JSON.
//
// Usage (Windows):  node scripts/browser/canvas-read-158-windows.mjs [--runs 3] [--chrome "C:\path\chrome.exe"]
// Output: a short summary on screen and out/canvas-158-windows/<time>.json (no key, cookie or proxy in it).
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT, detectHostOs } from '../../src/browser/adspower/index.js';
import { measureProfile, noiseOverrides } from '../../src/browser/adspower/batch-create.js';
import { startProbeServer } from '../../src/browser/adspower/probe-server.js';
import { evaluateInNewTab, connectCdp } from '../../src/browser/adspower/cdp.js';
import { GATE_PROBE } from '../../src/browser/adspower/gate-probe.js';
import { GATE_RULES } from '../../src/platform/gate-rules.js';
import { realChromePath } from '../../src/platform/index.js';
import { timestamp, testCountry } from '../lib.mjs';

const MAJOR = '158';
const { values: opt } = parseArgs({
  options: { runs: { type: 'string', default: '3' }, chrome: { type: 'string' } },
});
const RUNS = Math.max(3, Number(opt.runs) || 3);
const stop = (msg) => { console.log(`\nDỪNG: ${msg}`); process.exit(2); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.platform !== 'win32' || detectHostOs() !== 'windows') stop('script này chỉ chạy trên Windows.');

// ---- the canvas values the gate reads ---------------------------------------------------------------
const KEYS = ['canvasDiff1b', 'canvasDiffMax1b', 'canvasSameUrl', 'canvasSettledDiff', 'canvasTwinDiff', 'canvasTwinSameUrl', 'canvasFreshSameUrl', 'canvasDecodedDiff', 'canvasError'];
const pick = (g) => Object.fromEntries(KEYS.map((k) => [k, g?.[k] ?? null]));
const tuple = (c) => `diff1b=${c.canvasDiff1b} maxDelta=${c.canvasDiffMax1b} sameUrl=${c.canvasSameUrl} settled=${c.canvasSettledDiff} twin=${c.canvasTwinDiff}/${c.canvasTwinSameUrl} fresh=${c.canvasFreshSameUrl} decoded=${c.canvasDecodedDiff}${c.canvasError ? ` ERR=${c.canvasError}` : ''}`;
// Same test as fingerprint-verify.js canvasReadsStable (kept in step by hand; that one is not exported).
function readsStable(c, shift) {
  if (!shift) return c.canvasDiff1b === 0 && c.canvasSameUrl === true;
  return c.canvasDiff1b === shift.bytes && c.canvasDiffMax1b === shift.maxDelta && c.canvasSameUrl === false &&
    c.canvasSettledDiff === 0 && c.canvasTwinDiff === 0 && c.canvasTwinSameUrl === true && c.canvasFreshSameUrl === true;
}

// Round 29's history probe (out/score/round-29/lib.mjs): the same drawing, reads and exports in several orders.
const HISTORY_PROBE = `(async () => {
  const draw = (ctx) => { ctx.fillStyle = '#f60'; ctx.fillRect(10, 1, 62, 20); ctx.fillStyle = '#069'; ctx.font = '14px Arial';
    ctx.fillText('Cwm fjordbank glyphs 123', 2, 15); ctx.fillStyle = 'rgba(102, 204, 0, 0.7)'; ctx.fillText('Cwm fjordbank glyphs 123', 4, 17); };
  const make = (opt) => { const c = document.createElement('canvas'); c.width = 200; c.height = 40; const x = c.getContext('2d', opt); draw(x); return [c, x]; };
  const read = (x) => x.getImageData(0, 0, 200, 40).data;
  const cmp = (a, b) => { let n = 0, max = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d) { n++; if (d > max) max = d; } } return n + '/' + max; };
  const decode = async (url) => { const img = new Image(); await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = url; });
    const c = document.createElement('canvas'); c.width = 200; c.height = 40; const x = c.getContext('2d'); x.drawImage(img, 0, 0); return read(x); };
  const [c1, x1] = make(); const r1 = read(x1), r2 = read(x1), r3 = read(x1); const u1 = c1.toDataURL(); const r1after = read(x1);
  const [c2] = make(); const u2 = c2.toDataURL(); const u2b = c2.toDataURL();
  const [c5, x5] = make(); const u5 = c5.toDataURL(); const r5 = read(x5), r5b = read(x5); const u5b = c5.toDataURL();
  const [c6, x6] = make(); const r6 = read(x6); const u6 = c6.toDataURL();
  const [c7, x7] = make(); const r7a = read(x7), r7 = read(x7); const u7 = c7.toDataURL();
  const [cw, xw] = make({ willReadFrequently: true }); const w1 = read(xw), w2 = read(xw); const uw = cw.toDataURL();
  const d1 = await decode(u1), d2 = await decode(u2);
  return {
    r1_r2: cmp(r1, r2), r2_r3: cmp(r2, r3), r3_afterExport: cmp(r3, r1after),
    u1_u2: u1 === u2, u2_u2b: u2 === u2b, u2_u5: u2 === u5, u1_u5b: u1 === u5b, u1_u6: u1 === u6, u1_u7: u1 === u7, u1_uw: u1 === uw, u2_uw: u2 === uw,
    r1_r6: cmp(r1, r6), r1_r7a: cmp(r1, r7a), r2_r7: cmp(r2, r7), r1_r5: cmp(r1, r5), r5_r5b: cmp(r5, r5b), r2_r5: cmp(r2, r5),
    w1_w2: cmp(w1, w2), r1_w: cmp(r1, w1), r2_w: cmp(r2, w1),
    d1_r1: cmp(d1, r1), d1_r2: cmp(d1, r2), d2_r1: cmp(d2, r1), d2_r2: cmp(d2, r2),
  };
})()`;

// ---- (a) installed Chrome ---------------------------------------------------------------------------
function findChrome() {
  const env = process.env;
  const candidates = [opt.chrome, realChromePath(),
    env.ProgramFiles && path.join(env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe')].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

async function withChrome(bin, fn) {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas158-chrome-'));
  const child = spawn(bin, [`--user-data-dir=${dir}`, `--remote-debugging-port=${port}`, '--headless=new', '--mute-audio', '--no-first-run',
    '--no-default-browser-check', '--disable-sync', '--disable-default-apps', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  try {
    let v = null;
    for (let i = 0; i < 120 && !v; i++) { await sleep(250); v = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json(), () => null); }
    if (!v) throw new Error('Chrome did not open its debugging port');
    return await fn(v.webSocketDebuggerUrl);
  } finally {
    child.kill();
    await sleep(2000);
    // Windows may keep a Chrome helper's lock a little longer: a leftover temp folder must not lose the reads.
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch (e) { console.log(`  (không xóa được thư mục tạm ${dir}: ${e.code ?? e.message})`); }
  }
}

const versionOf = (product) => String(product ?? '').replace(/^.*\//, '');
const majorOf = (v) => String(v ?? '').split('.')[0];

// ---- run ----------------------------------------------------------------------------------------------
const startedAt = new Date().toISOString();
const report = { at: startedAt, script: 'scripts/browser/canvas-read-158-windows.mjs', host: { platform: process.platform, arch: process.arch, release: os.release(), cpu: os.cpus()?.[0]?.model ?? null }, runs: RUNS, targets: [] };
const outDir = path.join(PROJECT_ROOT, 'out', 'canvas-158-windows');
const outFile = path.join(outDir, `${timestamp()}.json`);
const save = () => { fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(outFile, JSON.stringify(report, null, 1) + '\n'); };

// Pre-checks: nothing is created before all of them pass.
const chrome = findChrome();
if (!chrome) stop('không thấy Google Chrome đã cài (thử --chrome "đường dẫn chrome.exe").');
let ads = null;
{
  // Only 158, weight 1: the kernel list and ledger of this run live in out/, the PC's own settings are not touched.
  const kernelFile = path.join(outDir, 'kernel-158-only.json');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(kernelFile, JSON.stringify({ versions: [{ version: MAJOR, weight: 1 }], updated_at: '2026-12-10T00:00:00.000Z' }, null, 1) + '\n');
  ads = new AdsPower({ account: 'test', kernelSettingsFile: kernelFile, kernelLedgerFile: path.join(outDir, 'ledger.jsonl') });
  if (!(await ads.status())) stop(`AdsPower Local API không trả lời ở cổng ${ads.cfg.port} (mở AdsPower, kiểm ADS_PORT trong .env).`);
  if (!ads.cfg.testApiKey) stop('thiếu ADS_TEST_API_KEY trong .env (profile thử chỉ tạo trên tài khoản TEST).');
  try { await ads.assertAccount('test'); } catch (e) { stop(`AdsPower đang không đăng nhập tài khoản TEST: ${e.message.split('\n')[0]}`); }
  try { ads.testProxy(); } catch (e) { stop(e.message); }
  try { await ads.assertChromeKernelDownloaded(MAJOR, { account: 'test' }); } catch (e) { stop(`AdsPower chưa tải nhân Chrome ${MAJOR}: ${e.message}`); }
}

const server = await startProbeServer();
const made = [];
async function cleanup() {
  for (const id of [...made]) {
    await ads.closeAndConfirm(id).catch(() => {});
    try { await ads.deleteTestProfiles([id]); made.splice(made.indexOf(id), 1); console.log(`  đã xóa profile thử ${id}`); }
    catch (e) { console.log(`  KHÔNG xóa được profile thử ${id}: ${e.message} — xóa tay profile tên bắt đầu "${TEST_PREFIX}"`); }
  }
}
process.on('SIGINT', async () => { console.log('\nNgắt: dọn profile thử...'); await cleanup(); await server.close(); process.exit(130); });

let exitCode = 0;
try {
  console.log(`Đo bước đọc canvas Chrome ${MAJOR} trên Windows, ${RUNS} lần mỗi mục. Trang đo: ${server.url}`);

  // (a) installed Chrome
  const real = { key: 'chrome', label: 'Chrome thật đã cài (ẩn)', reads: [] };
  report.targets.push(real);
  for (let run = 1; run <= RUNS; run++) {
    await withChrome(chrome, async (ws) => {
      const cdp = await connectCdp(ws);
      const product = (await cdp.send('Browser.getVersion')).product;
      cdp.close();
      real.build = versionOf(product);
      if (majorOf(real.build) !== MAJOR) return;
      const g = await evaluateInNewTab(ws, GATE_PROBE, { url: server.url });
      const history = await evaluateInNewTab(ws, HISTORY_PROBE, { url: server.url });
      real.reads.push({ run, canvas: pick(g), history });
    });
    if (majorOf(real.build) !== MAJOR) stop(`Chrome đã cài là bản ${real.build}, không phải ${MAJOR}. Cập nhật Chrome lên ${MAJOR} rồi chạy lại.`);
    console.log(`  chrome ${real.build} lần ${run}: ${tuple(real.reads.at(-1).canvas)}`);
  }
  save();

  // (b) AdsPower 158 kernel, noise off (clean, today's default) and noise on (all four)
  if (ads) {
    for (const [key, mode, label] of [['profile_clean', 'clean', 'Profile thử, nhiễu canvas TẮT'], ['profile_noise', 'batch', 'Profile thử, nhiễu BẬT cả bốn']]) {
      const row = { key, label, mode, reads: [] };
      report.targets.push(row);
      const created = await ads.createProfile(
        { name: `${TEST_PREFIX}-canvas158-${mode}-${timestamp()}`, remark: 'scripts/browser/canvas-read-158-windows.mjs - safe to delete', ...ads.testProxy(), fingerprint_config: noiseOverrides(mode, 'windows') },
        { country: testCountry(), fresh: true },
      );
      made.push(created.profile_id);
      row.chrome_version = created.chrome_version;
      row.hardware_preset = created.hardware_preset ?? null;
      const fc = created.fingerprint_config ?? {};
      row.noise_sent = { canvas: fc.canvas ?? null, webgl_image: fc.webgl_image ?? null, audio: fc.audio ?? null, client_rects: fc.client_rects ?? null };
      for (let run = 1; run <= RUNS; run++) {
        const m = await measureProfile(ads, created.profile_id, { url: server.url, os: 'windows', headless: true, openArgs: [...(created.launch_args ?? []), '--mute-audio'] });
        row.build = m.kernel;
        if (majorOf(m.kernel) !== MAJOR) throw new Error(`profile chạy nhân ${m.kernel}, không phải ${MAJOR}`);
        row.reads.push({ run, canvas: pick(m.gate), seedsPresent: Object.fromEntries(Object.entries(m.seeds ?? {}).map(([k, s]) => [k, s != null])) });
        console.log(`  ${key} ${m.kernel} lần ${run}: ${tuple(row.reads.at(-1).canvas)}`);
      }
      save();
      await cleanup();
    }
  }

  // ---- summary --------------------------------------------------------------------------------------
  const distinct = (t) => [...new Set(t.reads.map((r) => tuple(r.canvas)))];
  const steps = (t) => [...new Set(t.reads.map((r) => `${r.canvas.canvasDiff1b}/${r.canvas.canvasDiffMax1b}`))];
  const realSteps = steps(real);
  const clean = report.targets.find((t) => t.key === 'profile_clean');
  const valid = (t) => t.reads.length > 0 && t.reads.every((r) => !r.canvas.canvasError && Number.isInteger(r.canvas.canvasDiff1b) && Number.isInteger(r.canvas.canvasDiffMax1b));
  // The verdict compares real Chrome with the profile WITHOUT canvas noise (what new profiles get); the noise-on
  // profile is printed, not judged.
  const sameStep = valid(real) && valid(clean) && realSteps.length === 1 && steps(clean).length === 1 && steps(clean)[0] === realSteps[0];
  const candidate = sameStep && real.reads[0].canvas.canvasDiff1b > 0
    ? { bytes: real.reads[0].canvas.canvasDiff1b, maxDelta: real.reads[0].canvas.canvasDiffMax1b } : null;
  const current = GATE_RULES.windows.canvasReadShift?.[MAJOR] ?? null;
  console.log('\n===== TÓM TẮT (gửi lại nguyên phần này) =====');
  console.log(`Máy: Windows ${os.release()} · ${report.host.cpu}`);
  for (const t of report.targets) {
    const d = distinct(t);
    // Without canvas noise the gate also wants decodedDiff 0 (fingerprint-verify.js canvasStable).
    const gatePass = (r, shift) => readsStable(r.canvas, shift) && (t.mode === 'batch' || r.canvas.canvasDecodedDiff === 0);
    const passNow = t.reads.filter((r) => gatePass(r, current)).length;
    const passCand = candidate ? t.reads.filter((r) => gatePass(r, candidate)).length : null;
    console.log(`- ${t.label} [${t.build ?? '?'}]: bước đọc lần đầu ${steps(t).join(', ')} (byte/lệch lớn nhất); ${d.length} kiểu kết quả trong ${t.reads.length} lần`);
    if (t.noise_sent) console.log(`    nhiễu đã gửi: ${Object.entries(t.noise_sent).map(([k, v]) => `${k}=${v}`).join(' ')} · preset ${t.hardware_preset ?? '?'}`);
    for (const x of d) console.log(`    ${x}`);
    console.log(`    cổng hiện nay: đạt ${passNow}/${t.reads.length}` + (candidate ? `; nếu thêm bước ${candidate.bytes}/${candidate.maxDelta}: đạt ${passCand}/${t.reads.length}` : ''));
  }
  report.summary = {
    realSteps, candidate, sameStep,
    perTarget: report.targets.map((t) => ({ key: t.key, build: t.build ?? null, steps: steps(t), distinct: distinct(t).length })),
  };
  console.log(!sameStep
    ? '=> Chrome thật và profile tắt nhiễu KHÔNG cùng một bước (hoặc bước đổi giữa các lần, hoặc đo lỗi).'
    : candidate ? `=> Chrome thật và profile tắt nhiễu cùng bước ${realSteps[0]} ở mọi lần: thêm được bước này cho Windows.`
      : '=> Chrome thật và profile tắt nhiễu đọc giống hệt nhau mọi lần (không có bước): cổng hiện nay đã đúng.');
  save();
  console.log(`File số thô: ${outFile}`);
} catch (e) {
  exitCode = 1;
  report.error = String(e?.message ?? e).split('\n')[0];
  console.log(`\nLỖI: ${report.error}`);
  save();
} finally {
  if (ads) await cleanup();
  await server.close();
}
process.exit(exitCode || (made.length ? 1 : 0));
