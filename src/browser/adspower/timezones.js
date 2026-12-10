// Time zones the verify gate compares a new profile with. The country -> zones table and the offsets are the
// ones of Node's own ICU data, the same data Chrome uses, so names agree ("Asia/Saigon", not "Asia/Ho_Chi_Minh").
// Pure functions.

/** Dates the offsets are compared on: one in each half of the year, so daylight saving shows. (month index, 15th) */
export const OFFSET_MONTHS = Object.freeze([0, 6]);
const OFFSET_YEAR = 2026;

const canonicalZone = (zone) => {
  try {
    return zone ? new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone : null;
  } catch {
    return null;
  }
};

/**
 * The zones ICU gives a locale. Newer V8 (Node 24) has the method getTimeZones(); older Node versions have the getter
 * timeZones instead (Intl Locale Info before its rename). A PC with an older Node read none and the gate said
 * "country VN unknown" (owner's Windows PC, 2026-12-10), so both are read.
 */
export function localeZones(locale) {
  const zones = typeof locale?.getTimeZones === 'function' ? locale.getTimeZones() : locale?.timeZones;
  return Array.isArray(zones) ? zones : [];
}

/** The zones of a country (ISO-3166 alpha-2, any case), or null when the country is not known. */
export function zonesForCountry(country) {
  const code = String(country ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return null;
  const zones = localeZones(new Intl.Locale(`und-${code}`));
  return zones.length ? zones.map(canonicalZone) : null;
}

/** true / false, or null when the country is not known and nothing can be said. */
export function zoneIsInCountry(zone, country) {
  const zones = zonesForCountry(country);
  return zones && zones.includes(canonicalZone(zone));
}

/** What Date#getTimezoneOffset must return in `zone` on the two dates, "a/b"; null for an unknown zone. */
export function offsetsOfZone(zone) {
  const timeZone = canonicalZone(zone);
  if (!timeZone) return null;
  return OFFSET_MONTHS.map((month) => {
    const at = Date.UTC(OFFSET_YEAR, month, 15, 12);
    const part = Object.fromEntries(new Intl.DateTimeFormat('en', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
    }).formatToParts(at).map((p) => [p.type, Number(p.value)]));
    return Math.round((at - Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute)) / 60_000);
  }).join('/');
}

// ---- the fixed zone of a NEW profile ----------------------------------------
// Owner 2026-12-10: a new profile gets the zone of its proxy's country, not AdsPower's by-IP zone (on a second
// Windows PC the by-IP lookup left the host's zone). One-zone countries: that zone. Countries with several zones:
// the zones most people live in, weighted by rough population share (approximate, not measured); thinly peopled
// zones (Alaska, Hawaii, Busingen, Canary ...) are left out. A country with several zones and no entry here
// keeps AdsPower's by-IP zone (null).

/** Rough share of the population per zone; every zone is one of zonesForCountry(country) (tested). */
export const ZONE_WEIGHTS = Object.freeze({
  US: { 'America/New_York': 47, 'America/Chicago': 29, 'America/Denver': 5, 'America/Phoenix': 2, 'America/Los_Angeles': 17 },
  CA: { 'America/Toronto': 62, 'America/Vancouver': 14, 'America/Edmonton': 12, 'America/Winnipeg': 4, 'America/Regina': 3, 'America/Halifax': 4, 'America/St_Johns': 1 },
  AU: { 'Australia/Sydney': 32, 'Australia/Melbourne': 26, 'Australia/Brisbane': 21, 'Australia/Perth': 11, 'Australia/Adelaide': 7, 'Australia/Hobart': 2, 'Australia/Darwin': 1 },
  BR: { 'America/Sao_Paulo': 60, 'America/Fortaleza': 10, 'America/Recife': 10, 'America/Bahia': 8, 'America/Belem': 4, 'America/Manaus': 5, 'America/Cuiaba': 3 },
  MX: { 'America/Mexico_City': 75, 'America/Monterrey': 10, 'America/Tijuana': 4, 'America/Hermosillo': 3, 'America/Mazatlan': 3, 'America/Merida': 3, 'America/Cancun': 2 },
  RU: { 'Europe/Moscow': 70, 'Asia/Yekaterinburg': 10, 'Asia/Novosibirsk': 5, 'Asia/Krasnoyarsk': 4, 'Europe/Samara': 4, 'Asia/Irkutsk': 3, 'Asia/Vladivostok': 2, 'Asia/Omsk': 2 },
  ID: { 'Asia/Jakarta': 75, 'Asia/Makassar': 20, 'Asia/Pontianak': 2, 'Asia/Jayapura': 3 },
  MY: { 'Asia/Kuala_Lumpur': 80, 'Asia/Kuching': 20 },
  KZ: { 'Asia/Almaty': 100 },
  CN: { 'Asia/Shanghai': 100 },
  DE: { 'Europe/Berlin': 100 },
  AR: { 'America/Buenos_Aires': 100 },
  CL: { 'America/Santiago': 100 },
  MN: { 'Asia/Ulaanbaatar': 100 },
  NZ: { 'Pacific/Auckland': 100 },
  PT: { 'Europe/Lisbon': 100 },
  ES: { 'Europe/Madrid': 95, 'Atlantic/Canary': 5 },
  UA: { 'Europe/Kiev': 100 },
  UZ: { 'Asia/Tashkent': 100 },
  EC: { 'America/Guayaquil': 100 },
  CD: { 'Africa/Kinshasa': 60, 'Africa/Lubumbashi': 40 },
  PG: { 'Pacific/Port_Moresby': 100 },
});

/** ICU's older names (what Chrome reports) -> the IANA name sent to AdsPower. Both name the same zone. */
const SENT_NAMES = Object.freeze({
  'Asia/Saigon': 'Asia/Ho_Chi_Minh', 'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Katmandu': 'Asia/Kathmandu', 'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Dacca': 'Asia/Dhaka', 'Asia/Thimbu': 'Asia/Thimphu', 'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'Atlantic/Faeroe': 'Atlantic/Faroe', 'America/Godthab': 'America/Nuuk',
});

/** The zones a new profile of `country` can get, with weights; null when the zone is left to AdsPower's by-IP lookup. */
export function newProfileZones(country) {
  const code = String(country ?? '').trim().toUpperCase();
  const zones = zonesForCountry(code);
  if (!zones) return null;
  const table = zones.length === 1 ? { [zones[0]]: 1 } : ZONE_WEIGHTS[code];
  if (!table) return null;
  const list = Object.entries(table).filter(([zone, w]) => w > 0 && zones.includes(canonicalZone(zone)));
  return list.length ? list.map(([zone, weight]) => ({ zone: SENT_NAMES[zone] ?? zone, weight })) : null;
}

/** The fixed zone of a new profile of `country`, drawn by weight with `random` (float in [0,1)); null: by IP. */
export function zoneForNewProfile(country, random = Math.random) {
  const list = newProfileZones(country);
  if (!list) return null;
  const total = list.reduce((s, z) => s + z.weight, 0);
  let at = random() * total;
  for (const { zone, weight } of list) if ((at -= weight) < 0) return zone;
  return list.at(-1).zone;
}
