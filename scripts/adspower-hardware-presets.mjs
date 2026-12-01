// Measured check that NEW profiles get a COHERENT hardware set: create a TEST- profile through the
// updated createProfile, open it hidden over the test proxy, probe the browser, and confirm the GPU
// (WebGL renderer/vendor) and CPU core count the page sees are exactly the preset createProfile chose
// — i.e. one real machine, not an independently-drawn GPU + core count. Then delete the profile.
//
// Touches only the profile it creates (name starts with TEST-auto-xoa-duoc). Prints no IPs, no cookies.
// Usage: node scripts/adspower-hardware-presets.mjs [--keep] [--show] [--country=VN]
//   --keep        do not delete at the end
//   --show        open the browser window (default hidden)
//   --country=XX  ALSO create a second TEST profile with the opt-in language pin and report
//                 navigator.languages (flagged: CLI acceptance of the language fields is unverified)
import { AdsPower, TEST_PREFIX } from '../src/adspower/index.js';
import { WINDOWS_PRESETS, languagesForCountry } from '../src/adspower/hardware-presets.js';
import { evaluateInNewTab } from '../src/adspower/cdp.js';
import { FINGERPRINT_PROBE } from '../src/adspower/fingerprint-probe.js';
import { runStep, timestamp } from './lib.mjs';

const keep = process.argv.includes('--keep');
const show = process.argv.includes('--show');
const countryArg = (process.argv.find((a) => a.startsWith('--country=')) ?? '').split('=')[1] || null;
const ads = new AdsPower(show ? { headless: '0' } : {});
const byKey = Object.fromEntries(WINDOWS_PRESETS.map((p) => [p.key, p]));

const openOpts = { ip_tab: '0', proxy_detection: '0', last_opened_tabs: '0' };
let exitCode = 0;
const created = []; // { id, opened }

/** Probe a just-created profile and return its fingerprint. */
async function probe(id) {
  return ads.withProfile(id, ({ ws }) => evaluateInNewTab(ws, FINGERPRINT_PROBE, { url: 'https://example.com/' }), openOpts);
}

function row(label, got, want, ok) {
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${label.padEnd(22)} got=${String(got).slice(0, 80)}${ok ? '' : `  want=${String(want).slice(0, 80)}`}`);
}

console.log(`Hardware-preset check on port ${ads.cfg.port}, ${ads.cfg.headless === '1' ? 'hidden' : 'window shown'}`);
try {
  await runStep('status', async () => {
    if (!(await ads.status())) throw new Error('Local API not reachable');
  });
  const proxy = ads.testProxy(); // throws when ADS_TEST_PROXY_IDS is empty: never test on the real IP

  // ---- hardware preset ---------------------------------------------------------------------
  const name = `${TEST_PREFIX}-hwpreset-${timestamp()}`;
  const res = await runStep(`create (test proxy ${proxy.proxyid})`, () =>
    ads.createProfile({ name, remark: 'scripts/adspower-hardware-presets.mjs - safe to delete', ...proxy }),
  );
  created.push({ id: res.profile_id, opened: false });
  const preset = byKey[res.hardware_preset];
  console.log(`  profile_id=${res.profile_id} chrome=${res.chrome_version} kernel_pick=${res.kernel_pick}`);
  console.log(`  hardware_preset=${res.hardware_preset}${preset ? ` (${preset.label})` : ''}`);
  if (!preset) throw new Error(`createProfile returned hardware_preset=${res.hardware_preset}, not a known preset`);

  const fp = await runStep('probe at https://example.com', () => probe(res.profile_id));
  let gl = {};
  try { gl = JSON.parse(fp.webgl); } catch { /* leave empty */ }

  const checks = [
    ['hardwareConcurrency', String(fp.hardwareConcurrency), preset.hardware_concurrency],
    ['deviceMemory', String(fp.deviceMemory), preset.device_memory],
    ['webgl vendor', String(gl.vendor), preset.webgl_config.unmasked_vendor],
    ['webgl renderer', String(gl.renderer), preset.webgl_config.unmasked_renderer],
  ];
  console.log(`  --- measured vs preset "${res.hardware_preset}" ---`);
  let allOk = true;
  for (const [label, got, want] of checks) {
    const ok = got === want;
    allOk = allOk && ok;
    row(label, got, want, ok);
  }
  console.log(`  coherent machine seen by the page: ${fp.hardwareConcurrency} cores + ${gl.renderer}`);
  if (!allOk) throw new Error('measured hardware does not match the chosen preset');

  // ---- opt-in language pin (optional, flagged unverified) ----------------------------------
  if (countryArg) {
    const want = languagesForCountry(countryArg);
    if (!want) throw new Error(`--country=${countryArg}: no clean languages list for that country`);
    const lname = `${TEST_PREFIX}-lang-${timestamp()}`;
    const lres = await runStep(`create with language pin (${countryArg})`, () =>
      ads.createProfile({ name: lname, remark: 'scripts/adspower-hardware-presets.mjs - safe to delete', ...proxy }, { country: countryArg }),
    ).catch((e) => { console.log(`  NOTE: create with language pin failed (CLI may reject language fields): ${e.message}`); return null; });
    if (lres) {
      created.push({ id: lres.profile_id, opened: false });
      const lfp = await runStep('probe language-pinned profile', () => probe(lres.profile_id));
      const ok = lfp.languages === want.join(',');
      console.log(`  --- language pin (${countryArg}) ---`);
      row('navigator.languages', lfp.languages, want.join(','), ok);
      if (!ok) console.log('  NOTE: languages differ — the CLI may not apply the language fields; needs owner validation');
    }
  }

  console.log(`RESULT: ${allOk ? 'PASS' : 'FAIL'}`);
} catch (err) {
  exitCode = 1;
  console.log(`RESULT: FAIL - ${err.message}`);
} finally {
  for (const c of created) {
    await ads.getActive(c.id).then(({ active }) => active && ads.closeAndConfirm(c.id)).catch(() => {});
    if (!keep) {
      await ads.deleteTestProfiles([c.id])
        .then(() => console.log(`cleanup: deleted ${c.id}`))
        .catch((e) => console.log(`cleanup: could not delete ${c.id}: ${e.message}`));
    }
  }
}
process.exit(exitCode);
