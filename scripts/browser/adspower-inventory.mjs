// Read-only: count profiles and groups. Changes nothing in AdsPower.
// Usage: node scripts/browser/adspower-inventory.mjs
import { AdsPower, TEST_PREFIX } from '../../src/browser/adspower/index.js';

const ads = new AdsPower();

const ok = await ads.status().catch(() => false);
console.log(`Local API on port ${ads.cfg.port}: ${ok ? 'OK' : 'NOT REACHABLE'}`);
if (!ok) process.exit(1);
if (!ads.cfg.apiKey) {
  console.log('ADS_API_KEY is empty: copy .env.example to .env and fill it in.');
  process.exit(1);
}

const groups = await ads.listGroups();
const profiles = await ads.listProfiles();
const opened = await ads.call('get-opened-browser').catch((e) => ({ error: e.message }));

const counts = new Map(groups.map((g) => [String(g.group_id), { group: g.group_name, profiles: 0 }]));
for (const p of profiles) {
  const id = String(p.group_id ?? '0');
  if (!counts.has(id)) counts.set(id, { group: p.group_name || '(Ungrouped)', profiles: 0 });
  counts.get(id).profiles++;
}

console.log(`Groups: ${groups.length}`);
console.log(`Profiles: ${profiles.length}`);
console.log(`Test profiles (${TEST_PREFIX}*): ${profiles.filter((p) => String(p.name).startsWith(TEST_PREFIX)).length}`);
const openedList = opened?.list ?? (Array.isArray(opened) ? opened : null);
console.log(`Open right now: ${openedList ? openedList.length : JSON.stringify(opened)}`);
console.table(Object.fromEntries([...counts].map(([id, v]) => [id, v])));
console.log('Fields returned by get-browser-list:', Object.keys(profiles[0] ?? {}).sort().join(', ') || '(no profiles)');
