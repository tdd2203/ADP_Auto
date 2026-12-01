// IANA time-zone -> ISO-3166 alpha-2 country, for turning a proxy's exit location into a country code
// WITHOUT any external call (see proxy-country.js). Why the time zone and not an IP-geo service:
//
//   AdsPower sets a profile's time zone from the proxy's exit IP by default (fingerprint_config
//   automatic_timezone:'1'; measured 2026-12-01 by the API-fingerprint audit: a VN proxy gave
//   Intl ...timeZone = "Asia/Saigon"). The free IP-geo HTTP services (ipwho.is, ipapi.co) were
//   "rate-limited hard" in those same probes. So the time zone, read inside the opened profile, is
//   the reliable, offline, rate-limit-free, zero-data-leaving signal for the proxy's country.
//
// The map's job is only to resolve a country for the clean navigator.languages pin, which exists for a
// limited set of countries (hardware-presets.js COUNTRY_LANGUAGES); those countries' zones are covered
// in full. Other common proxy countries are covered by their main zone(s) so the detector is generally
// useful; an unmapped zone returns null and the caller leaves AdsPower's default (never guesses).
//
// A few zones span more than one country (e.g. historically Europe/Brussels covered BE/LU/NL): each zone
// is mapped to its single primary country, which is what matters for the language pin. Disputed zones
// (e.g. Europe/Simferopol) are left out on purpose.

/**
 * Canonical and common-alias IANA zones grouped by their primary country. Flattened into
 * TIMEZONE_COUNTRY below. Keeping it grouped by country makes it easy to audit and extend.
 * @type {Record<string, string[]>}
 */
export const ZONES_BY_COUNTRY = {
  // ---- countries with a clean navigator.languages list (COUNTRY_LANGUAGES): full zone coverage ----
  VN: ['Asia/Ho_Chi_Minh', 'Asia/Saigon'],
  US: [
    'America/New_York', 'America/Detroit', 'America/Kentucky/Louisville', 'America/Kentucky/Monticello',
    'America/Indiana/Indianapolis', 'America/Indiana/Vincennes', 'America/Indiana/Winamac',
    'America/Indiana/Marengo', 'America/Indiana/Petersburg', 'America/Indiana/Vevay',
    'America/Chicago', 'America/Indiana/Tell_City', 'America/Indiana/Knox', 'America/Menominee',
    'America/North_Dakota/Center', 'America/North_Dakota/New_Salem', 'America/North_Dakota/Beulah',
    'America/Denver', 'America/Boise', 'America/Phoenix', 'America/Los_Angeles',
    'America/Anchorage', 'America/Juneau', 'America/Sitka', 'America/Metlakatla', 'America/Yakutat',
    'America/Nome', 'America/Adak', 'Pacific/Honolulu',
    'US/Eastern', 'US/Central', 'US/Mountain', 'US/Pacific', 'US/Alaska', 'US/Hawaii', 'US/Arizona',
  ],
  GB: ['Europe/London', 'GB'],
  CA: [
    'America/St_Johns', 'America/Halifax', 'America/Glace_Bay', 'America/Moncton', 'America/Goose_Bay',
    'America/Blanc-Sablon', 'America/Toronto', 'America/Nipigon', 'America/Thunder_Bay', 'America/Iqaluit',
    'America/Pangnirtung', 'America/Atikokan', 'America/Winnipeg', 'America/Rainy_River', 'America/Resolute',
    'America/Rankin_Inlet', 'America/Regina', 'America/Swift_Current', 'America/Edmonton',
    'America/Cambridge_Bay', 'America/Yellowknife', 'America/Inuvik', 'America/Creston',
    'America/Dawson_Creek', 'America/Fort_Nelson', 'America/Vancouver', 'America/Whitehorse', 'America/Dawson',
  ],
  AU: [
    'Australia/Lord_Howe', 'Australia/Hobart', 'Australia/Currie', 'Australia/Melbourne', 'Australia/Sydney',
    'Australia/Broken_Hill', 'Australia/Brisbane', 'Australia/Lindeman', 'Australia/Adelaide',
    'Australia/Darwin', 'Australia/Perth', 'Australia/Eucla',
  ],
  FR: ['Europe/Paris'],
  DE: ['Europe/Berlin', 'Europe/Busingen'],
  ES: ['Europe/Madrid', 'Africa/Ceuta', 'Atlantic/Canary'],
  IT: ['Europe/Rome'],
  NL: ['Europe/Amsterdam'],
  JP: ['Asia/Tokyo'],
  KR: ['Asia/Seoul'],
  TH: ['Asia/Bangkok'],
  ID: ['Asia/Jakarta', 'Asia/Pontianak', 'Asia/Makassar', 'Asia/Jayapura'],
  PH: ['Asia/Manila'],
  BR: [
    'America/Noronha', 'America/Belem', 'America/Fortaleza', 'America/Recife', 'America/Araguaina',
    'America/Maceio', 'America/Bahia', 'America/Sao_Paulo', 'America/Campo_Grande', 'America/Cuiaba',
    'America/Santarem', 'America/Porto_Velho', 'America/Boa_Vista', 'America/Manaus', 'America/Eirunepe',
    'America/Rio_Branco',
  ],
  RU: [
    'Europe/Kaliningrad', 'Europe/Moscow', 'Europe/Kirov', 'Europe/Volgograd', 'Europe/Astrakhan',
    'Europe/Saratov', 'Europe/Ulyanovsk', 'Europe/Samara', 'Asia/Yekaterinburg', 'Asia/Omsk',
    'Asia/Novosibirsk', 'Asia/Barnaul', 'Asia/Tomsk', 'Asia/Novokuznetsk', 'Asia/Krasnoyarsk',
    'Asia/Irkutsk', 'Asia/Chita', 'Asia/Yakutsk', 'Asia/Khandyga', 'Asia/Vladivostok', 'Asia/Ust-Nera',
    'Asia/Magadan', 'Asia/Sakhalin', 'Asia/Srednekolymsk', 'Asia/Kamchatka', 'Asia/Anadyr',
  ],
  IN: ['Asia/Kolkata', 'Asia/Calcutta'],

  // ---- other common proxy countries (main zones): detector is useful beyond the language list, but
  //      languagesForCountry() returns null for these, so the caller leaves AdsPower's default ----
  SG: ['Asia/Singapore'],
  HK: ['Asia/Hong_Kong'],
  TW: ['Asia/Taipei'],
  MY: ['Asia/Kuala_Lumpur', 'Asia/Kuching'],
  CN: ['Asia/Shanghai', 'Asia/Urumqi', 'Asia/Chongqing', 'Asia/Harbin', 'Asia/Kashgar'],
  AE: ['Asia/Dubai'],
  SA: ['Asia/Riyadh'],
  IL: ['Asia/Jerusalem', 'Asia/Tel_Aviv'],
  TR: ['Europe/Istanbul', 'Asia/Istanbul'],
  PK: ['Asia/Karachi'],
  BD: ['Asia/Dhaka'],
  PL: ['Europe/Warsaw'],
  SE: ['Europe/Stockholm'],
  NO: ['Europe/Oslo'],
  DK: ['Europe/Copenhagen'],
  FI: ['Europe/Helsinki'],
  CH: ['Europe/Zurich'],
  AT: ['Europe/Vienna'],
  BE: ['Europe/Brussels'],
  PT: ['Europe/Lisbon', 'Atlantic/Madeira', 'Atlantic/Azores'],
  IE: ['Europe/Dublin'],
  GR: ['Europe/Athens'],
  CZ: ['Europe/Prague'],
  RO: ['Europe/Bucharest'],
  HU: ['Europe/Budapest'],
  UA: ['Europe/Kyiv', 'Europe/Kiev', 'Europe/Uzhgorod', 'Europe/Zaporozhye'],
  LU: ['Europe/Luxembourg'],
  SK: ['Europe/Bratislava'],
  BG: ['Europe/Sofia'],
  HR: ['Europe/Zagreb'],
  RS: ['Europe/Belgrade'],
  SI: ['Europe/Ljubljana'],
  LT: ['Europe/Vilnius'],
  LV: ['Europe/Riga'],
  EE: ['Europe/Tallinn'],
  IS: ['Atlantic/Reykjavik'],
  MX: [
    'America/Mexico_City', 'America/Cancun', 'America/Merida', 'America/Monterrey', 'America/Matamoros',
    'America/Chihuahua', 'America/Ciudad_Juarez', 'America/Ojinaga', 'America/Mazatlan',
    'America/Bahia_Banderas', 'America/Hermosillo', 'America/Tijuana',
  ],
  AR: ['America/Argentina/Buenos_Aires', 'America/Buenos_Aires', 'America/Argentina/Cordoba', 'America/Argentina/Mendoza'],
  CL: ['America/Santiago', 'America/Punta_Arenas', 'Pacific/Easter'],
  CO: ['America/Bogota'],
  PE: ['America/Lima'],
  ZA: ['Africa/Johannesburg'],
  EG: ['Africa/Cairo'],
  NG: ['Africa/Lagos'],
  MA: ['Africa/Casablanca'],
  NZ: ['Pacific/Auckland', 'Pacific/Chatham'],
};

/** Flat IANA zone -> ISO-2 country map. */
export const TIMEZONE_COUNTRY = Object.freeze(
  Object.fromEntries(
    Object.entries(ZONES_BY_COUNTRY).flatMap(([country, zones]) => zones.map((zone) => [zone, country])),
  ),
);

/**
 * ISO-3166 alpha-2 country for an IANA time-zone string, or null when it is unknown / ambiguous.
 * Pure, offline. The lookup is exact (the zone strings Intl returns are canonical), so a zone not in
 * the map returns null and the caller leaves the language default alone rather than guessing.
 * @param {string|null|undefined} tz e.g. "Asia/Saigon"
 * @returns {string|null} e.g. "VN"
 */
export function timezoneToCountry(tz) {
  if (!tz || typeof tz !== 'string') return null;
  return TIMEZONE_COUNTRY[tz.trim()] ?? null;
}
