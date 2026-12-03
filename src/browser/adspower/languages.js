// Language settings of a profile: fingerprint_config.language / language_switch / page_language_switch.
// The `ads` CLI drops these fields at create (measured 2026-12-01), so they are written through the
// direct Local API update (owner-approved exception in CLAUDE.md, 2026-12-01, same path as the noise
// seeds and client hints). See writeLanguages in index.js.
//
// Why: a fresh Windows profile created over a VN proxy with language_switch:'1' (match language by IP)
// came out with navigator.languages = "vi-VN,vi,fr-FR,fr,en-US,en" — AdsPower injects fr-FR. Writing an
// explicit language list with language_switch:'0' replaces that with a clean list.
//
// The field key is `language` (singular) holding an ARRAY; `languages` (plural) is ignored by the API
// (measured 2026-12-01). language_switch / page_language_switch are "0" / "1" strings.

import crypto from 'node:crypto';
import { zonesForCountry } from './timezones.js';

export const LANGUAGE_FIELDS = Object.freeze(['language', 'language_switch', 'page_language_switch']);

// A BCP-47-ish tag: a primary subtag (2-3 letters, or "i"/"x") plus optional subtags. Accepts the
// common forms AdsPower uses ("en", "en-US", "zh-Hans-CN"); rejects anything with odd characters.
const LANG_TAG = /^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/;

const FLAG = (key, value) => {
  if (value === true || value === 1 || value === '1') return '1';
  if (value === false || value === 0 || value === '0') return '0';
  throw new Error(`writeLanguages: ${key} must be "0" or "1", got ${JSON.stringify(value)}`);
};

/** Validate a language list: a non-empty array of BCP-47-ish tags, deduped in order. */
function languageList(value) {
  if (!Array.isArray(value)) throw new Error(`writeLanguages: language must be an array of tags, got ${JSON.stringify(value)}`);
  const seen = new Set();
  const out = [];
  for (const raw of value) {
    if (typeof raw !== 'string') throw new Error(`writeLanguages: language tag must be a string, got ${JSON.stringify(raw)}`);
    const tag = raw.trim();
    if (!LANG_TAG.test(tag)) throw new Error(`writeLanguages: language tag ${JSON.stringify(raw)} is not a valid BCP-47 tag (e.g. "vi-VN", "en-US", "en")`);
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  if (!out.length) throw new Error('writeLanguages: language list is empty');
  if (out.length > 20) throw new Error(`writeLanguages: language list has ${out.length} tags (max 20)`);
  return out;
}

/**
 * Validate the language fields for the direct update. undefined/null fields are left out; unknown
 * fields are refused; at least one field is required.
 * @param {{language?:string[], language_switch?:'0'|'1'|boolean, page_language_switch?:'0'|'1'|boolean}} fields
 * @returns {{language?:string[], language_switch?:string, page_language_switch?:string}}
 */
export function languagesForWrite(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('writeLanguages: fields must be an object');
  const out = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!LANGUAGE_FIELDS.includes(key)) {
      throw new Error(`writeLanguages: unknown field "${key}" (allowed: ${LANGUAGE_FIELDS.join(', ')})`);
    }
    if (value === undefined || value === null) continue;
    if (key === 'language') out.language = languageList(value);
    else out[key] = FLAG(key, value);
  }
  if (!Object.keys(out).length) throw new Error(`writeLanguages: no language field to write (give one of ${LANGUAGE_FIELDS.join(', ')})`);
  return out;
}

/**
 * Natural navigator.languages lists per country. A country's profiles rotate through them, so that a batch does
 * not show one identical list (reference guide 5.4). The first is the country's usual list. Only languages people
 * of that country really have: no list may carry a foreign one (AdsPower's by-IP list puts fr-FR on VN proxies).
 * Every list was read back unchanged through the real gate on TEST- profiles (VN proxies, so the lists of other
 * countries were not measured on their own proxy): round 11, 2026-12-04.
 *
 * AdsPower rewrites some declared lists before the page sees them: on the lists measured it added en-US to
 * "en-GB,en", and en-GB to lists carrying en-AU, en-CA, en-IN, en-PH, en-NZ or en-SG without it (the rule is inferred
 * from those cases, not known in full). Real Chrome 158 kept as set every old list of GB, CA, AU, PH and IN that
 * failed (en-NZ and en-SG were not tried on it), so the added tag is not what Chrome does to a user's setting and the
 * gate fails it. Chrome on a Mac set to en-AU or en-IN is a British English browser ("en-GB,en-US,en"), one set to
 * en-CA or en-PH an American one ("en-US,en"): those are the first lists of these countries, and Intl then formats as
 * such a real Chrome does. A new list must be measured through the gate before it goes in.
 */
const usual = (locale, lang = locale.split('-')[0]) => [[locale, lang, 'en-US', 'en'], [locale, lang], ['en-US', 'en', locale, lang]];
export const COUNTRY_LANGUAGE_LISTS = {
  VN: usual('vi-VN'),
  US: [['en-US', 'en']],
  GB: [['en-GB', 'en-US', 'en'], ['en-US', 'en', 'en-GB']],
  CA: [['en-US', 'en'], ['en-US', 'en', 'fr-CA', 'fr'], ['en-US', 'en', 'fr-CA']],
  AU: [['en-GB', 'en-US', 'en'], ['en-GB', 'en-US', 'en', 'en-AU']],
  FR: usual('fr-FR'),
  DE: usual('de-DE'),
  ES: usual('es-ES'),
  IT: usual('it-IT'),
  NL: usual('nl-NL'),
  JP: usual('ja-JP'),
  KR: usual('ko-KR'),
  TH: usual('th-TH'),
  ID: usual('id-ID'),
  // en-US stands first: AdsPower makes the browser's own language the first tag of the list it has a UI for, and a
  // list led by en-PH with fil before en-US became a Filipino browser with an Arabic default voice (round 10).
  PH: [['en-US', 'en'], ['en-US', 'en', 'fil-PH', 'fil'], ['en-US', 'en', 'fil']],
  BR: usual('pt-BR'),
  RU: usual('ru-RU'),
  IN: [['en-GB', 'en-US', 'en'], ['en-GB', 'en-US', 'en', 'hi'], ['en-GB', 'en-US', 'en', 'en-IN']],
};

/** The usual (first) list of each country. */
export const COUNTRY_LANGUAGES = Object.fromEntries(Object.entries(COUNTRY_LANGUAGE_LISTS).map(([code, lists]) => [code, lists[0]]));

const countryCode = (country) => String(country ?? '').trim().toUpperCase();

/**
 * The usual list of a country code, or null when the country is unknown. Pure.
 * @param {string} country ISO-3166 alpha-2 (case-insensitive)
 * @returns {string[]|null}
 */
export function languagesForCountry(country) {
  return COUNTRY_LANGUAGES[countryCode(country)] ?? null;
}

/**
 * A whole number from a profile's name, the same on every run: which list it gets when the caller gives no
 * number. A retry or a re-run under the same name gets the same list, with nothing to store.
 */
export function variantForName(name) {
  return crypto.createHash('sha256').update(String(name ?? '')).digest().readUInt32BE(0);
}

/**
 * Give every row of a batch template its variant number: 0, 1, 2 ... among the rows of the SAME country, in
 * template order. Number the WHOLE template before --offset / --limit cut it, so a row keeps its list
 * whichever part is run and on every resume. Rows of an unknown country are numbered too; planBatch refuses them.
 * @param {{countrycode?:string}[]} records
 * @param {string} [country] for rows without a countrycode
 * @returns {object[]} copies with langVariant
 */
export function numberLanguageVariants(records, country) {
  const next = new Map();
  return records.map((r) => {
    const code = countryCode(r.countrycode || country);
    const n = next.get(code) ?? 0;
    next.set(code, n + 1);
    return { ...r, langVariant: n };
  });
}

/**
 * The languages a NEW profile must show: an explicit list, else one of the lists of a known country. There is no
 * fallback: without a list AdsPower matches the language by IP and injects fr-FR (measured on VN proxies),
 * so an unknown country is an error, never "leave it to AdsPower".
 * @param {{languages?:string[], country?:string, variant?:number}} options
 *   variant: whole number, 0 or more; the list is lists[variant % lists.length] (default 0, the usual list)
 * @returns {string[]}
 * @throws {Error} err.code = 'COUNTRY_UNKNOWN'
 */
export function languagesForNewProfile({ languages, country, variant = 0 } = {}) {
  if (languages !== undefined && languages !== null) {
    // The gate compares the timezone with the country, so a code without zones could never pass: refuse it now.
    if (country && !zonesForCountry(country)) {
      throw Object.assign(new Error(`new profile: country "${country}" has no known time zones. Give the proxy's ISO-3166 alpha-2 code, or leave the country out.`), { code: 'COUNTRY_UNKNOWN' });
    }
    return languageList(languages);
  }
  const lists = COUNTRY_LANGUAGE_LISTS[countryCode(country)];
  if (lists) {
    if (!Number.isInteger(variant) || variant < 0) throw new Error(`new profile: language variant must be a whole number, 0 or more, got ${JSON.stringify(variant)}`);
    return [...lists[variant % lists.length]];
  }
  const known = Object.keys(COUNTRY_LANGUAGE_LISTS).join(', ');
  const err = new Error(
    `new profile: country ${country ? `"${country}" is not in the language table (${known})` : 'unknown'}. ` +
    'Pass { country } (the country of the proxy exit IP) or { languages: [...] }: without one, AdsPower injects stray languages (fr-FR).',
  );
  err.code = 'COUNTRY_UNKNOWN';
  throw err;
}
