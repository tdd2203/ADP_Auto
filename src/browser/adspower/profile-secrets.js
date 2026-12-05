// The proxy login a profile carries stays in this layer unless a caller asks for it (AdsPower.getProfileConfig).

/** user_proxy_config fields that hold a secret: the password, and the refresh address (it carries a token). */
export const PROXY_SECRET_FIELDS = Object.freeze(['proxy_password', 'proxy_url']);

/** Set on a config whose secrets were withheld. An ordinary field: spread, Object.assign, JSON and structuredClone keep it. */
export const PROXY_WITHHELD_MARK = 'proxy_secrets_withheld';

/** user_proxy_config as an object; also when it came as a JSON string. null: no readable object. */
export function readProxyConfig(value) {
  let config = value;
  if (typeof config === 'string') {
    try {
      config = JSON.parse(config);
    } catch {
      return null; // the parser's message quotes the text: dropped
    }
  }
  return config && typeof config === 'object' && !Array.isArray(config) ? config : null;
}

const withheld = (what) => {
  const err = new Error(`${what} withheld: call getProfileConfig(id, { includeProxyPassword: true }) if the proxy must be written again.`);
  err.code = 'PROXY_SECRET_WITHHELD';
  return err;
};

/**
 * Call before a proxy config is saved or written again: throws on one whose secrets were withheld, also on a spread,
 * Object.assign, JSON or structuredClone copy of it. A config rebuilt field by field loses the mark and is not caught.
 * @param {object|string|null} config  nothing to check: no config
 * @throws err.code = 'PROXY_SECRET_WITHHELD'
 */
export function assertProxyComplete(config) {
  if (readProxyConfig(config)?.[PROXY_WITHHELD_MARK]) throw withheld('The proxy secrets of this config were');
}

/**
 * A copy of user_proxy_config without the secrets. When one was there, the copy carries PROXY_WITHHELD_MARK: true, and
 * the secret field itself is not listed, copied or printed, and READING it on this object throws.
 * @param {object|string|null} config  an object or its JSON string; anything else comes back as null
 */
export function withholdProxySecrets(config) {
  const read = readProxyConfig(config);
  if (!read) return null;
  const copy = { ...read };
  for (const field of PROXY_SECRET_FIELDS) {
    if (copy[field] === undefined || copy[field] === null || copy[field] === '') continue;
    delete copy[field];
    copy[PROXY_WITHHELD_MARK] = true;
    Object.defineProperty(copy, field, {
      enumerable: false,
      get() {
        throw withheld(`${field} is`);
      },
    });
  }
  return copy;
}
