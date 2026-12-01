// End-to-end check on a throwaway profile: create -> open -> run JS -> close -> delete.
// Touches only the profile it creates (name starts with TEST-auto-xoa-duoc).
// Usage: node scripts/browser/adspower-smoke.mjs [--keep] [--show]
//   --keep: do not delete at the end
//   --show: open the browser window (default: hidden, see ADS_HEADLESS)
import { AdsPower, TEST_PREFIX } from '../../src/browser/adspower/index.js';
import { evaluateInNewTab } from '../../src/browser/adspower/cdp.js';
import { FINGERPRINT_PROBE } from '../../src/browser/adspower/fingerprint-probe.js';
import { startProbeServer } from '../../src/browser/adspower/probe-server.js';
import { runStep, timestamp, testCountry } from '../lib.mjs';

const keep = process.argv.includes('--keep');
const ads = new AdsPower(process.argv.includes('--show') ? { headless: '0' } : {});
const probeServer = await startProbeServer(); // local page for the fingerprint probe (the exit-IP step below does go outside)
const name = `${TEST_PREFIX}-smoke-${timestamp()}`;
let profileId = null;
let opened = false;
let exitCode = 0;

console.log(`AdsPower smoke test on port ${ads.cfg.port}, ${ads.cfg.headless === '1' ? 'hidden (headless)' : 'window shown'}, profile "${name}"`);
try {
  await runStep('status', async () => {
    if (!(await ads.status())) throw new Error('Local API not reachable');
  });

  const proxy = ads.testProxy(); // throws when ADS_TEST_PROXY_IDS is empty: never test on the real IP
  const created = await runStep(`create (test proxy id ${proxy.proxyid})`, () =>
    ads.createProfile({ name, remark: 'Created by scripts/browser/adspower-smoke.mjs - safe to delete', ...proxy }, { country: testCountry() }),
  );
  profileId = created.profile_id;
  console.log(`  profile_id=${profileId} profile_no=${created.profile_no}`);

  await runStep('read back', async () => {
    const p = await ads.getProfile(profileId);
    if (!p || p.name !== name) throw new Error('created profile not found by id');
  });

  const session = await runStep('open', () =>
    ads.openProfile(profileId, { ip_tab: '0', proxy_detection: '0', last_opened_tabs: '0' }),
  );
  opened = true;
  console.log(`  ws=${session.ws} debug_port=${session.debugPort}`);

  await runStep('status is Active', async () => {
    const { active, raw } = await ads.getActive(profileId);
    if (!active) throw new Error(`status=${raw?.status}`);
  });

  const ua = await runStep('run JS through CDP', () => evaluateInNewTab(session.ws, 'navigator.userAgent'));
  console.log(`  navigator.userAgent=${ua}`);

  // The browser must not leave from this machine's own IP. Only the comparison is printed, never the IPs.
  await runStep('exit IP is not this machine IP', async () => {
    const ipOf = 'fetch("https://api.ipify.org?format=json").then((r) => r.json()).then((j) => j.ip)';
    const exitIp = await evaluateInNewTab(session.ws, ipOf, { url: 'https://example.com/' });
    const machineIp = await fetch('https://api.ipify.org?format=json').then((r) => r.json()).then((j) => j.ip).catch(() => null);
    if (!exitIp) throw new Error('could not read the browser exit IP');
    if (!machineIp) throw new Error('could not read this machine IP to compare');
    if (exitIp === machineIp) throw new Error('browser exit IP equals this machine IP: proxy not in effect');
  });
  const seen = await ads.getProfile(profileId);
  console.log(`  AdsPower ip_country: ${seen?.ip_country || '(empty)'}`);

  const fp = await runStep('fingerprint probe on the local page', () =>
    evaluateInNewTab(session.ws, FINGERPRINT_PROBE, { url: probeServer.url }),
  );
  for (const k of ['userAgent', 'webdriver', 'screen', 'window', 'plugins', 'webgl', 'languages', 'timezone', 'hardwareConcurrency', 'deviceMemory', 'mediaDevices', 'voices']) {
    console.log(`  ${k}: ${String(fp[k]).slice(0, 140)}`);
  }

  // close-browser can return while the profile is still Active for a few seconds: wait for Inactive.
  const closed = await runStep('close and wait for Inactive', () => ads.closeAndConfirm(profileId));
  opened = false;
  console.log(`  Inactive ${closed.waitedMs} ms after close-browser returned`);

  await runStep('status is Inactive', async () => {
    const { active, raw } = await ads.getActive(profileId);
    if (active) throw new Error(`status=${raw?.status}`);
  });

  if (!keep) {
    await runStep('delete', () => ads.deleteTestProfiles([profileId]));
    await runStep('gone from list', async () => {
      if (await ads.getProfile(profileId)) throw new Error('still listed after delete');
    });
    profileId = null;
  }
  console.log('RESULT: PASS');
} catch (err) {
  exitCode = 1;
  profileId ??= err.profile?.profile_id ?? null; // created, but a step after the create failed
  console.log(`RESULT: FAIL - ${err.message}`);
} finally {
  // Clean up whatever is left of this run's profile.
  if (opened && profileId) {
    await ads.closeAndConfirm(profileId).catch((e) => console.log(`cleanup: ${e.message}`));
  }
  if (profileId && !keep) {
    await ads
      .deleteTestProfiles([profileId])
      .then(() => console.log(`cleanup: deleted ${profileId}`))
      .catch((e) => console.log(`cleanup: could not delete ${profileId}: ${e.message}`));
  }
}
process.exit(exitCode);
