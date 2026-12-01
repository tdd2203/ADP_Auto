// Client hints (navigator.userAgentData high-entropy values) of a profile: fingerprint_config.client_hints.
// The `ads` CLI drops this field, so it is written through the direct Local API update
// (owner-approved exception in CLAUDE.md, same path as the noise seeds). See writeClientHints in index.js.
//
// Measured 2026-11-15 (noise session, TEST profile, Chrome 156, hidden): update with
//   { client_hints: { platform, platform_version, architecture, model, mobile, wow64, bitness } }
// makes the page report the written platformVersion. client_hints.ua_full_version had no visible
// effect, so it is not accepted here.

/** API field -> userAgentData field. Values are strings in the API ("0"/"1" for the booleans). */
export const CLIENT_HINT_FIELDS = Object.freeze({
  platform: 'platform',
  platform_version: 'platformVersion',
  architecture: 'architecture',
  model: 'model',
  mobile: 'mobile',
  wow64: 'wow64',
  bitness: 'bitness',
});

/**
 * Measured 2026-11-15 (TEST, Chrome 157, API only): the update endpoint refuses client_hints without
 * any of these ("client_hints must have <field> field"); without wow64 or without bitness it accepts.
 * Empty strings are accepted for model, architecture and bitness.
 */
export const REQUIRED_CLIENT_HINTS = Object.freeze(['platform', 'platform_version', 'architecture', 'model', 'mobile']);

const FLAG = (key, value) => {
  if (value === true || value === 1 || value === '1') return '1';
  if (value === false || value === 0 || value === '0') return '0';
  throw new Error(`writeClientHints: ${key} must be "0" or "1", got ${JSON.stringify(value)}`);
};

const STRING = (key, value, re, hint) => {
  if (typeof value !== 'string') throw new Error(`writeClientHints: ${key} must be a string, got ${JSON.stringify(value)}`);
  if (!re.test(value)) throw new Error(`writeClientHints: ${key} ${hint}, got ${JSON.stringify(value)}`);
  return value;
};

const CHECKS = {
  platform: (k, v) => STRING(k, v, /^[A-Za-z][A-Za-z ]{0,31}$/, 'must be a platform name such as "Windows"'),
  platform_version: (k, v) => STRING(k, v, /^\d{1,3}(\.\d{1,6}){0,3}$/, 'must look like "15.0.0"'),
  architecture: (k, v) => STRING(k, v, /^[a-z0-9_]{0,16}$/, 'must be like "x86" or "arm" (may be empty)'),
  model: (k, v) => STRING(k, v, /^[\x20-\x7E]{0,64}$/, 'must be printable text up to 64 characters (may be empty)'),
  bitness: (k, v) => {
    const s = typeof v === 'number' ? String(v) : v;
    return STRING(k, s, /^(32|64|)$/, 'must be "64", "32" or empty');
  },
  mobile: FLAG,
  wow64: FLAG,
};

/**
 * Validate client hints for the API. undefined/null fields are left out; unknown fields are refused.
 * @param {{platform?:string, platform_version?:string, architecture?:string, model?:string,
 *          mobile?:'0'|'1', wow64?:'0'|'1', bitness?:string}} hints
 * @returns {object} only the given fields, as API strings
 */
export function clientHintsForWrite(hints) {
  if (!hints || typeof hints !== 'object' || Array.isArray(hints)) throw new Error('writeClientHints: hints must be an object');
  const out = {};
  for (const [key, value] of Object.entries(hints)) {
    if (!(key in CLIENT_HINT_FIELDS)) {
      throw new Error(`writeClientHints: unknown field "${key}" (allowed: ${Object.keys(CLIENT_HINT_FIELDS).join(', ')})`);
    }
    if (value === undefined || value === null) continue;
    out[key] = CHECKS[key](key, value);
  }
  if (!Object.keys(out).length) throw new Error('writeClientHints: no client hint to write');
  const missing = REQUIRED_CLIENT_HINTS.filter((k) => !(k in out));
  if (missing.length) {
    throw new Error(`writeClientHints: missing ${missing.join(', ')} (the API refuses client_hints without ${REQUIRED_CLIENT_HINTS.join(', ')}; only wow64 and bitness may be left out)`);
  }
  return out;
}

/**
 * Turn userAgentData values (as the fingerprint probe records them: an object or its JSON string)
 * into writeClientHints input. Fields the probe did not record are left out (e.g. wow64 in
 * bundles made before the probe asked for it).
 * @param {object|string} uaData
 * @returns {object}
 */
export function clientHintsFromUaData(uaData) {
  const v = typeof uaData === 'string' ? JSON.parse(uaData) : uaData;
  if (!v || typeof v !== 'object') throw new Error('clientHintsFromUaData: no userAgentData values');
  const out = {};
  for (const [apiKey, uaKey] of Object.entries(CLIENT_HINT_FIELDS)) {
    const value = v[uaKey];
    if (value === undefined || value === null) continue;
    out[apiKey] = typeof value === 'boolean' ? (value ? '1' : '0') : String(value);
  }
  return out;
}
