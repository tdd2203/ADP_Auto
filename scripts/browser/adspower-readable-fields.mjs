// Read-only: which profile settings can be READ back through the Local API (via the ads CLI),
// and which fingerprint_config fields can only be written (create/update).
// Prints field names and types only, never values: get-browser-list returns proxy and
// account passwords in plain text. Writes nothing to disk.
// Usage: node scripts/browser/adspower-readable-fields.mjs [profile_id]   (default: first profile in the list)
import fs from 'node:fs';
import path from 'node:path';
import { AdsPower, PROJECT_ROOT } from '../../src/browser/adspower/index.js';

const SECRET = /(pass|pwd|token|secret|fakey|api_?key|proxy_user|username|login_user|cookie)/i;

/** Type of a value without revealing it. */
function shape(v) {
  if (v === null || v === undefined) return String(v);
  if (Array.isArray(v)) return `array(${v.length})`;
  if (typeof v === 'object') return 'object';
  if (v === '') return `${typeof v} (empty)`;
  return typeof v;
}

/** One row per field, nested objects one level deep. */
function fieldRows(obj, prefix = '') {
  const rows = [];
  for (const [k, v] of Object.entries(obj ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const name = prefix ? `${prefix}.${k}` : k;
    rows.push({ field: name, type: shape(v), note: SECRET.test(k) && v !== '' && v != null ? 'PLAIN-TEXT SECRET' : '' });
    if (v && typeof v === 'object' && !Array.isArray(v) && !prefix) rows.push(...fieldRows(v, name));
  }
  return rows;
}

const ads = new AdsPower();
if (!(await ads.status())) {
  console.log(`Local API on port ${ads.cfg.port}: NOT REACHABLE`);
  process.exit(1);
}
if (!ads.cfg.apiKey) {
  console.log('ADS_API_KEY is empty: copy .env.example to .env and fill it in.');
  process.exit(1);
}

const wanted = process.argv[2];
const profile = wanted
  ? await ads.getProfile(wanted)
  : (await ads.call('get-browser-list', { page: 1, limit: 1 }))?.list?.[0];
if (!profile) {
  console.log('No profile found.');
  process.exit(1);
}
const id = profile.profile_id;
console.log(`Profile ${id} (profile_no ${profile.profile_no})\n`);

console.log('1) get-browser-list returns:');
console.table(fieldRows(profile));

const uaRaw = await ads.getUA(id).catch((e) => ({ error: e.message }));
const uaItems = Array.isArray(uaRaw) ? uaRaw : (uaRaw?.list ?? []);
console.log('2) get-profile-ua returns:', uaRaw?.error ? `ERROR ${uaRaw.error}` : `item fields [${Object.keys(uaItems[0] ?? {}).join(', ')}]`);

const active = await ads.getActive(id).catch((e) => ({ raw: { error: e.message } }));
console.log('3) get-browser-active returns:', `[${Object.keys(active.raw ?? {}).join(', ')}]`);

const cookies = await ads.getCookies(id).catch((e) => ({ error: e.message }));
if (Array.isArray(cookies)) {
  const fields = [...new Set(cookies.flatMap((c) => Object.keys(c)))].sort();
  console.log(`4) get-profile-cookies returns: ${cookies.length} cookie(s), fields [${fields.join(', ')}]`);
} else {
  console.log('4) get-profile-cookies returns:', cookies?.error ? `ERROR ${cookies.error}` : `non-array ${shape(cookies)}`);
}

// fingerprint_config fields, taken from the skill's reference doc.
const refFile = path.join(PROJECT_ROOT, '.claude', 'skills', 'adspower-browser', 'references', 'fingerprint-config.md');
const fpFields = [...fs.readFileSync(refFile, 'utf8').matchAll(/^- \*\*([a-z_]+)\*\*/gm)].map((m) => m[1]);
const fpRead = profile.fingerprint_config ?? {};
const rows = fpFields.map((f) => {
  let via = '';
  if (fpRead[f] !== undefined) via = 'get-browser-list fingerprint_config';
  else if (profile[f] !== undefined) via = 'get-browser-list (top level)';
  else if (f === 'ua' && uaItems.some((x) => x.ua)) via = 'get-profile-ua';
  return { fingerprint_config: f, readable: via ? 'yes' : 'NO (write only)', via };
});
console.log(`\n5) fingerprint_config fields (${fpFields.length} in the reference doc):`);
console.table(rows);
const readable = rows.filter((r) => r.readable === 'yes').length;
console.log(`Readable: ${readable}/${fpFields.length}. get-browser-list ${profile.fingerprint_config ? 'HAS' : 'has NO'} fingerprint_config object.`);
