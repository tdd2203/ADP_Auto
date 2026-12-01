// Rule 7 check: for each Chrome version in the kernel list, create ONE TEST profile through
// createProfile (version named, so the quota is not touched), open it hidden on a test proxy and
// measure that these are all the same major version:
//   createProfile().chrome_version, get-profile-ua, navigator.userAgent,
//   userAgentData fullVersionList, CDP Browser.getVersion, "<cache folder>/Last Version".
// One profile at a time; each is closed and deleted before the next. Touches only TEST profiles.
// Usage: node scripts/browser/adspower-kernel-match.mjs [--versions=155,156] [--show]
import fs from 'node:fs';
import path from 'node:path';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT, chromeMajorOfUA } from '../../src/browser/adspower/index.js';
import { connectCdp, evaluateInNewTab } from '../../src/browser/adspower/cdp.js';
import { findCacheDir } from '../../src/browser/session/cache.js'; // read-only: where AdsPower keeps the profile's data folder
import { startProbeServer } from '../../src/browser/adspower/probe-server.js';
import { runStep, timestamp } from '../lib.mjs';

const ads = new AdsPower(process.argv.includes('--show') ? { headless: '0' } : {});
const probeServer = await startProbeServer(); // local page: the probe makes no outside request
const arg = process.argv.find((a) => a.startsWith('--versions='));
const versions = arg ? arg.slice(11).split(',').map((s) => s.trim()).filter(Boolean) : ads.getKernelSettings().versions.map((v) => v.version);
const limit = Number(process.env.UI_PROFILE_LIMIT) || 22;

const PROBE = `(async () => {
  const d = navigator.userAgentData;
  const hi = d ? await d.getHighEntropyValues(['fullVersionList', 'platformVersion']) : null;
  return { ua: navigator.userAgent, brands: d?.brands ?? null, fullVersionList: hi?.fullVersionList ?? null, platformVersion: hi?.platformVersion ?? null };
})()`;
const brandMajor = (list) => {
  const hit = (list ?? []).find((b) => /^(Google Chrome|Chromium)$/.test(b.brand));
  return hit ? String(hit.version).split('.')[0] : null;
};

console.log(`Kernel match test on port ${ads.cfg.port}, ${ads.cfg.headless === '1' ? 'hidden' : 'window shown'}, versions ${versions.join(', ')}`);
const results = [];
let exitCode = 0;
let current = null; // { id, opened }

try {
  await runStep('status', async () => {
    if (!(await ads.status())) throw new Error('Local API not reachable');
  });
  await runStep(`free profile slot (plan limit ${limit})`, async () => {
    const n = (await ads.listProfiles()).length;
    if (n >= limit) throw new Error(`${n}/${limit} profiles: no free slot for a TEST profile`);
    console.log(`  ${n}/${limit} used`);
  });

  for (const [i, v] of versions.entries()) {
    const name = `${TEST_PREFIX}-kernel${v}-${timestamp()}`;
    const row = { version: v };
    results.push(row);
    try {
      const created = await runStep(`[${v}] create (version named, test proxy)`, () =>
        ads.createProfile({
          name,
          remark: 'Created by scripts/browser/adspower-kernel-match.mjs - safe to delete',
          ...ads.testProxy(i),
          fingerprint_config: { browser_kernel_config: { type: 'chrome', version: v } },
        }),
      );
      current = { id: created.profile_id, opened: false };
      row.profile_no = created.profile_no;
      row.chrome_version = created.chrome_version;
      row.kernel_pick = created.kernel_pick;
      row.storedUa = await ads.getUAString(created.profile_id);

      const session = await runStep(`[${v}] open`, () =>
        ads.openProfile(created.profile_id, { ip_tab: '0', proxy_detection: '0', last_opened_tabs: '0' }),
      );
      current.opened = true;
      const seen = await runStep(`[${v}] read UA in the browser`, () => evaluateInNewTab(session.ws, PROBE, { url: probeServer.url }));
      Object.assign(row, { browserUa: seen.ua, fullVersionList: seen.fullVersionList, platformVersion: seen.platformVersion });
      const cdp = await connectCdp(session.ws);
      try {
        row.cdpProduct = (await cdp.send('Browser.getVersion')).product;
      } finally {
        cdp.close();
      }

      await runStep(`[${v}] close and wait for Inactive`, () => ads.closeAndConfirm(created.profile_id));
      current.opened = false;
      const dir = findCacheDir(created.profile_id);
      const file = dir && path.join(dir, 'Last Version');
      row.lastVersion = file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;

      row.majors = {
        chrome_version: row.chrome_version,
        storedUa: chromeMajorOfUA(row.storedUa),
        browserUa: chromeMajorOfUA(row.browserUa),
        fullVersionList: brandMajor(row.fullVersionList),
        cdpProduct: /\/(\d+)/.exec(row.cdpProduct ?? '')?.[1] ?? null,
        lastVersion: row.lastVersion?.split('.')[0] ?? null,
      };
      row.match = Object.values(row.majors).every((m) => m === v);
      console.log(`  majors ${JSON.stringify(row.majors)} -> ${row.match ? 'ALL ' + v : 'MISMATCH'}`);
      console.log(`  UA: ${row.browserUa}`);
      console.log(`  fullVersionList: ${JSON.stringify(row.fullVersionList)} | Last Version: ${row.lastVersion} | CDP: ${row.cdpProduct}`);
      if (!row.match) exitCode = 1;

      await runStep(`[${v}] delete`, () => ads.deleteTestProfiles([created.profile_id]));
      await runStep(`[${v}] gone from list`, async () => {
        if (await ads.getProfile(created.profile_id)) throw new Error('still listed after delete');
      });
      current = null;
    } catch (err) {
      row.error = err.message;
      exitCode = 1;
      break;
    }
  }
} catch (err) {
  exitCode = 1;
  console.log(`ERROR: ${err.message}`);
} finally {
  if (current?.opened) await ads.closeAndConfirm(current.id).catch((e) => console.log(`cleanup: ${e.message}`));
  if (current?.id) {
    await ads
      .deleteTestProfiles([current.id])
      .then(() => console.log(`cleanup: deleted ${current.id}`))
      .catch((e) => console.log(`cleanup: could not delete ${current.id}: ${e.message}`));
  }
}

const outDir = path.join(PROJECT_ROOT, 'out');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `kernel-match-${timestamp()}.json`);
fs.writeFileSync(outFile, JSON.stringify({ at: new Date().toISOString(), versions, results }, null, 2));
console.log(`\nreport: ${path.relative(PROJECT_ROOT, outFile)}`);
console.log(`RESULT: ${exitCode ? 'FAIL' : 'PASS'} (${results.filter((r) => r.match).length}/${versions.length} versions match)`);
process.exit(exitCode);
