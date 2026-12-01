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

/** The zones of a country (ISO-3166 alpha-2, any case), or null when the country is not known. */
export function zonesForCountry(country) {
  const code = String(country ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return null;
  const zones = new Intl.Locale(`und-${code}`).getTimeZones?.() ?? [];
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
