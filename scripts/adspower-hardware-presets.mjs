// Measured check for NEW-profile fingerprint coherence:
//  1) hardware preset: the GPU (WebGL renderer) and CPU core count the page sees are exactly the preset
//     createProfile chose — one real machine, not an independently-drawn GPU + core count.
//  2) --country=XX: the opt-in language pin — navigator.languages comes out the clean per-country array
//     with NO fr-FR (written after create via the direct Local-API update AdsPower.writeLanguages).
//
// Each profile is created, probed, then DELETED before the next, so only ONE TEST profile exists at a
// time (the machine's 22-profile limit can be nearly full). Touches only TEST-auto-xoa-duoc-* profiles.
// Prints no IPs, no cookies.
// Usage: node scripts/adspower-hardware-presets.mjs [--keep] [--show] [--country=VN]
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

function row(label, got, want, ok) {
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${label.padEnd(24)} got=${String(got).slice(0, 80)}${ok ? '' : `  want=${String(want).slice(0, 80)}`}`);
}

/** Create a TEST profile, probe it at example.com, then delete it (unless --keep). One slot at a time. */
async function makeProbeDelete(stepLabel, suffix, options) {
  const name = `${TEST_PREFIX}-${suffix}-${timestamp()}`;
  let id = null;
  try {
    const res = await runStep(stepLabel, () =>
      ads.createProfile({ name, remark: 'scripts/adspower-hardware-presets.mjs - safe to delete', ...ads.testProxy() }, options),
    );
    id = res.profile_id;
    const fp = await runStep(`probe ${suffix}`, () =>
      ads.withProfile(id, ({ ws }) => evaluateInNewTab(ws, FINGERPRINT_PROBE, { url: 'https://example.com/' }), openOpts),
    );
    return { res, fp };
  } finally {
    if (id && !keep) {
      await ads.getActive(id).then(({ active }) => active && ads.closeAndConfirm(id)).catch(() => {});
      await ads.deleteTestProfiles([id]).then(() => console.log(`  cleanup: deleted ${id}`)).catch((e) => console.log(`  cleanup: ${e.message}`));
    }
  }
}

console.log(`Hardware-preset + language-pin check on port ${ads.cfg.port}, ${ads.cfg.headless === '1' ? 'hidden' : 'window shown'}`);
try {
  await runStep('status', async () => { if (!(await ads.status())) throw new Error('Local API not reachable'); });
  ads.testProxy(); // throws early when ADS_TEST_PROXY_IDS is empty: never test on the real IP

  // ---- 1) hardware preset ----
  const { res, fp } = await makeProbeDelete('create (hardware preset)', 'hwpreset', {});
  const preset = byKey[res.hardware_preset];
  console.log(`  hardware_preset=${res.hardware_preset}${preset ? ` (${preset.label})` : ''}  chrome=${res.chrome_version}`);
  if (!preset) throw new Error(`createProfile returned hardware_preset=${res.hardware_preset}, not a known preset`);
  let gl = {};
  try { gl = JSON.parse(fp.webgl); } catch { /* leave empty */ }
  const hw = [
    ['hardwareConcurrency', String(fp.hardwareConcurrency), preset.hardware_concurrency],
    ['deviceMemory', String(fp.deviceMemory), preset.device_memory],
    ['webgl vendor', String(gl.vendor), preset.webgl_config.unmasked_vendor],
    ['webgl renderer', String(gl.renderer), preset.webgl_config.unmasked_renderer],
  ];
  console.log(`  --- measured vs preset "${res.hardware_preset}" ---`);
  let hwOk = true;
  for (const [l, got, want] of hw) { const ok = got === want; hwOk = hwOk && ok; row(l, got, want, ok); }
  console.log(`  coherent machine: ${fp.hardwareConcurrency} cores + ${gl.renderer}`);
  console.log(`  HARDWARE: ${hwOk ? 'PASS' : 'FAIL'}`);
  if (!hwOk) exitCode = 1;

  // ---- 2) language pin (optional) ----
  if (countryArg) {
    const want = languagesForCountry(countryArg);
    if (!want) throw new Error(`--country=${countryArg}: no clean languages list for that country`);
    const before = await makeProbeDelete(`create WITHOUT pin (baseline ${countryArg})`, 'lang-before', {});
    const after = await makeProbeDelete(`create WITH pin (${countryArg})`, 'lang-after', { country: countryArg });
    console.log(`  --- language pin (${countryArg}): before vs after ---`);
    console.log(`  before (no pin): navigator.languages = ${before.fp.languages}`);
    console.log(`  after  (pinned): navigator.languages = ${after.fp.languages}`);
    const cleanOk = after.fp.languages === want.join(',');
    const noFr = !/(^|,)fr(-|,|$)/i.test(after.fp.languages);
    row('pinned == clean array', after.fp.languages, want.join(','), cleanOk);
    row('pinned has NO fr-FR', after.fp.languages, 'no fr', noFr);
    console.log(`  LANGUAGE PIN: ${cleanOk && noFr ? 'PASS' : 'FAIL'}`);
    if (!(cleanOk && noFr)) exitCode = 1;
  }

  console.log(`RESULT: ${exitCode === 0 ? 'PASS' : 'FAIL'}`);
} catch (err) {
  exitCode = 1;
  console.log(`RESULT: FAIL - ${err.message}`);
  // If createProfile threw AFTER creating the profile (e.g. the language-pin write failed), clean it up.
  if (err.profile?.profile_id && !keep) {
    await ads.deleteTestProfiles([err.profile.profile_id]).then(() => console.log(`  cleanup: deleted ${err.profile.profile_id}`)).catch(() => {});
  }
}
process.exit(exitCode);
