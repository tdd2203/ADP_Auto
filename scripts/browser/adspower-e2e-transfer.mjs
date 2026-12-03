// End-to-end check of the cookie-transfer flow (src/browser/session + src/cli, owned by the cookie session),
// run on TEST profiles only. Never opens, edits or deletes a real profile.
//
//   1. Create TEST source S with N bulk cookies (create-browser `cookie`), open it, set 6 cookies
//      with chosen attributes through CDP, run the fingerprint probe, close it.
//   2. `src/cli export S` -> bundle in data/bundles (git-ignored); with --measure where the host builds only from a
//      measured bundle (macOS)
//   3. Delete S.
//   4. `src/cli import <bundle> --test` -> new profile R
//   5. Compare R's cookies (AdsPower store) with the bundle; `src/cli verify R --site example.com`
//   6. Open R: live cookie attributes through CDP + fingerprint probe; compare with S.
//   7. Delete R and the bundle file. Report (names/attributes only, no values) -> out/
//
// Usage: node scripts/browser/adspower-e2e-transfer.mjs [--bulk=300] [--keep] [--show]
//   --show: open browser windows (default: hidden, see ADS_HEADLESS)
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT } from '../../src/browser/adspower/index.js';
import { connectCdp, evaluateInNewTab } from '../../src/browser/adspower/cdp.js';
import { FINGERPRINT_PROBE } from '../../src/browser/adspower/fingerprint-probe.js';
import { startProbeServer } from '../../src/browser/adspower/probe-server.js';
import { detectHostOs, HOST_TRAITS } from '../../src/platform/index.js';
import { diff, runStep, timestamp, testCountry } from '../lib.mjs';

const argv = process.argv.slice(2);
const bulk = Number(argv.find((a) => a.startsWith('--bulk='))?.split('=')[1] ?? 300);
const keep = argv.includes('--keep');
const ads = new AdsPower(argv.includes('--show') ? { headless: '0' } : {});
// The session CLI's verify opens with headless '0' unless given --headless.
const VERIFY_MODE = ads.cfg.headless === '1' ? ['--headless'] : [];
const EXPORT_MODE = HOST_TRAITS[detectHostOs()].rebuildNeedsMeasurement ? ['--measure'] : [];
const ts = timestamp();
const now = Math.floor(Date.now() / 1000);
const rnd = (len) => randomBytes(Math.ceil(len / 2)).toString('hex').slice(0, len);
const OPEN = { ip_tab: '0', proxy_detection: '0', last_opened_tabs: '0' };
const probeServer = await startProbeServer(); // local page: the fingerprint probe makes no outside request
const PROBE_URL = probeServer.url;
const SESSION_CLI = path.join(PROJECT_ROOT, 'src', 'cli', 'index.js');

// Cookies set inside S's browser, with attributes chosen to test the round trip.
const ATTR = [
  { name: 'e2e_hostonly_session', url: 'https://example.com/', secure: true, sameSite: 'Lax' },
  { name: 'e2e_domain_persist', domain: '.example.com', path: '/', httpOnly: true, secure: true, sameSite: 'None', expires: now + 30 * 86400 },
  { name: 'e2e_path_strict', domain: '.example.com', path: '/sub', sameSite: 'Strict', expires: now + 2 * 86400 },
  { name: 'e2e_no_samesite', domain: '.example.com', path: '/', expires: now + 10 * 86400 },
  { name: 'e2e_other_domain', domain: '.example.org', path: '/', secure: true, sameSite: 'Lax', expires: now + 5 * 86400 },
  { name: 'e2e_long_value', domain: '.example.com', path: '/', expires: now + 3 * 86400, valueLen: 3000 },
].map(({ valueLen, ...c }) => ({ ...c, value: rnd(valueLen ?? 32) }));
const attrByName = Object.fromEntries(ATTR.map((c) => [c.name, c]));

// Bulk cookies given to create-browser directly (AdsPower import format).
const SAMESITE = ['lax', 'strict', 'no_restriction', 'unspecified'];
const BULK = Array.from({ length: bulk }, (_, i) => ({
  domain: '.example.net', name: `bulk_${String(i).padStart(4, '0')}`, value: rnd(40), path: '/',
  expirationDate: now + 90 * 86400, httpOnly: i % 2 === 0, secure: true, sameSite: SAMESITE[i % 4],
}));

const report = { time: ts, bulk, steps: {}, attr: {}, store: {}, fingerprint: {}, notes: [] };
const created = new Set();
let openId = null;
let bundleFile = null;
let exitCode = 0;

/** Run the cookie session's CLI; it prints JSON on success and exits 1 with "Error: ..." on stderr. */
function sessionCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SESSION_CLI, ...args], {
      cwd: PROJECT_ROOT,
      windowsHide: true,
      env: { ...process.env, ADS_HEADLESS: ads.cfg.headless },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`src/cli ${args[0]} exit ${code}: ${err.trim()}`));
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(new Error(`src/cli ${args[0]}: output is not JSON`));
      }
    });
  });
}

const fmt = (c, original) => {
  if (!c) return 'MISSING';
  const life = c.session || c.expires === -1 ? 'session' : `${Math.round((Number(c.expires ?? c.expirationDate) - now) / 86400)}d`;
  const val = original ? (c.value === original.value ? 'value ok' : 'VALUE DIFF') : '';
  return `${c.domain}${c.path} secure=${+!!c.secure} httpOnly=${+!!c.httpOnly} sameSite=${c.sameSite ?? '-'} ${life} ${val}`.trim();
};

async function liveCookies(ws) {
  const cdp = await connectCdp(ws);
  try {
    return (await cdp.send('Storage.getCookies')).cookies;
  } finally {
    cdp.close();
  }
}

function recordAttr(stage, cookies) {
  for (const c0 of ATTR) {
    const c = cookies.find((x) => x.name === c0.name);
    (report.attr[c0.name] ??= {})[stage] = fmt(c, c0);
  }
}

try {
  // ---- 1. source profile S ----
  const sName = `${TEST_PREFIX}-e2e-src-${ts}`;
  const S = (
    await runStep(`create S with ${bulk} bulk cookies`, () =>
      ads.createProfile({ name: sName, remark: 'e2e transfer test - safe to delete', cookie: JSON.stringify(BULK), ...ads.testProxy() }, { country: testCountry() }),
    )
  ).profile_id;
  created.add(S);
  report.steps.S = S;
  report.store.S_afterCreate = (await ads.getCookies(S)).length;

  const sSession = await runStep('open S', () => ads.openProfile(S, OPEN));
  openId = S;
  await runStep('set 6 attribute cookies in S (CDP)', async () => {
    const cdp = await connectCdp(sSession.ws);
    try {
      await cdp.send('Storage.setCookies', { cookies: ATTR });
    } finally {
      cdp.close();
    }
  });
  const liveS = await liveCookies(sSession.ws);
  report.store.S_live = liveS.length;
  recordAttr('1 S live (set)', liveS);
  report.fingerprint.S = await runStep('probe S', () => evaluateInNewTab(sSession.ws, FINGERPRINT_PROBE, { url: PROBE_URL }));
  await runStep('close S', () => ads.closeAndConfirm(S));
  openId = null;
  const uaS = await ads.getUAString(S);

  const storeS = await ads.getCookies(S);
  report.store.S_afterClose = storeS.length;
  recordAttr('2 S store (export)', storeS);

  // ---- 2. export with the session CLI ----
  const exp = await runStep(`src/cli export S ${EXPORT_MODE.join(' ')}`.trim(), () => sessionCli(['export', S, ...EXPORT_MODE]));
  bundleFile = path.resolve(PROJECT_ROOT, exp.file);
  report.steps.export = { cookies: exp.cookies?.count, ua: exp.ua === uaS ? 'same as S' : 'DIFFERENT', layers: exp.layers, measured: EXPORT_MODE.includes('--measure') };
  const bundle = JSON.parse(fs.readFileSync(bundleFile, 'utf8'));

  // ---- 3. delete S ----
  await runStep('delete S', () => ads.deleteTestProfiles([S]));
  created.delete(S);

  // ---- 4. import ----
  const imp = await runStep('src/cli import --test', () => sessionCli(['import', bundleFile, '--test']));
  const R = imp.profile_id;
  created.add(R);
  report.steps.import = { profile_id: R, name: imp.name, cookieCount: imp.cookieCount };

  // ---- 5. compare R's stored cookies with the bundle ----
  const storeR = await ads.getCookies(R);
  report.store.R_store = storeR.length;
  recordAttr('3 R store', storeR);
  const key = (c) => `${c.domain}|${c.path}|${c.name}`;
  const inBundle = new Map(bundle.cookies.map((c) => [key(c), c]));
  const inR = new Map(storeR.map((c) => [key(c), c]));
  report.store.missingInR = [...inBundle.keys()].filter((k) => !inR.has(k));
  report.store.extraInR = [...inR.keys()].filter((k) => !inBundle.has(k));
  report.store.valueDiffs = [...inBundle].filter(([k, c]) => inR.has(k) && inR.get(k).value !== c.value).length;
  report.store.attrDiffs = [...inBundle]
    .filter(([k]) => inR.has(k))
    .flatMap(([k, c]) => ['httpOnly', 'secure', 'sameSite'].filter((a) => String(c[a]) !== String(inR.get(k)[a])).map((a) => `${k} ${a}`));

  const ver = await runStep('src/cli verify R --site example.com', () => sessionCli(['verify', R, '--site', 'example.com', ...VERIFY_MODE]));
  report.steps.verify = {
    loggedIn: ver.loggedIn,
    href: ver.page?.href,
    cookiesAtLaunch: ver.cookiesAtLaunch?.length,
    attrCookiesAtLaunch: ver.cookiesAtLaunch?.filter((n) => n.startsWith('e2e_')),
    seconds: ver.seconds,
  };

  // ---- 6. open R: live cookies + fingerprint ----
  const rSession = await runStep('open R', () => ads.openProfile(R, OPEN));
  openId = R;
  const liveR = await liveCookies(rSession.ws);
  report.store.R_live = liveR.length;
  recordAttr('4 R live', liveR);
  report.fingerprint.R = await runStep('probe R', () => evaluateInNewTab(rSession.ws, FINGERPRINT_PROBE, { url: PROBE_URL }));
  await runStep('close R', () => ads.closeAndConfirm(R));
  openId = null;
  const uaR = await ads.getUAString(R);
  report.steps.ua = uaR === uaS ? 'R has the same UA as S' : 'UA DIFFERENT';
  report.fingerprint.diff = diff(report.fingerprint.S, report.fingerprint.R).map((d) => d.path);
} catch (err) {
  exitCode = 1;
  if (err.profile?.profile_id) created.add(err.profile.profile_id);
  report.notes.push(`FAILED: ${err.message}`);
  console.log(`FAILED: ${err.message}`);
} finally {
  if (openId) await ads.closeAndConfirm(openId).catch((e) => console.log(`cleanup: ${e.message}`));
  if (!keep) {
    if (created.size) {
      await runStep(`delete ${created.size} test profile(s)`, () => ads.deleteTestProfiles([...created])).catch(() =>
        console.log(`cleanup failed, delete by hand: ${[...created].join(', ')}`),
      );
    }
    if (bundleFile && fs.existsSync(bundleFile)) fs.rmSync(bundleFile);
  }
}

// ---- summary ----
console.log('\nCookie counts:', JSON.stringify({ ...report.store, missingInR: report.store.missingInR?.length, extraInR: report.store.extraInR?.length, attrDiffs: report.store.attrDiffs?.length }));
console.log('Steps:', JSON.stringify(report.steps, null, 1));
console.log('\nAttribute cookies through each stage:');
for (const [name, stages] of Object.entries(report.attr)) {
  console.log(`  ${name}`);
  for (const [stage, v] of Object.entries(stages)) console.log(`    ${stage.padEnd(20)} ${v}`);
}
if (report.fingerprint.diff) {
  console.log(`\nFingerprint fields that differ S -> R: ${report.fingerprint.diff.join(', ') || 'none'}`);
  for (const f of report.fingerprint.diff) {
    if (!/canvas|webgl|audio|clientRects|voices|fonts/.test(f)) {
      console.log(`  ${f}: ${String(report.fingerprint.S[f]).slice(0, 70)}  ->  ${String(report.fingerprint.R[f]).slice(0, 70)}`);
    }
  }
}
const outDir = path.join(PROJECT_ROOT, 'out');
fs.mkdirSync(outDir, { recursive: true });
const file = path.join(outDir, `e2e-transfer-${ts}.json`);
fs.writeFileSync(file, JSON.stringify(report, null, 2));
console.log(`\nReport: ${path.relative(PROJECT_ROOT, file)}`);
process.exit(exitCode);
