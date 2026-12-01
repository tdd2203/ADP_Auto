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
