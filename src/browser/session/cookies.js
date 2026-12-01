// Cookie formats.
//
// Export side (get-profile-cookies, measured 2026-11-14 on adspower-browser 2.1.5):
//   data = { cookies: "<JSON string>" }, each item:
//   { name, value, domain, path, httpOnly, secure, session, expires, sameSite }
//   Every cookie came back with session:true and expires = now + 1 year, so the real
//   expiry is not preserved by AdsPower. We keep `expires` as the expiry on import,
//   otherwise login cookies would turn into session cookies and vanish on close.
//
// Import side (create-browser / update-browser `cookie`, a JSON array *string*):
//   { domain, name, value, path, expirationDate, httpOnly, secure, sameSite }

/** Accept any shape get-profile-cookies has been seen to return and give back an array. */
export function parseExportedCookies(payload) {
  let value = payload;
  if (value && !Array.isArray(value) && typeof value === 'object' && 'cookies' in value) value = value.cookies;
  if (typeof value === 'string') value = value.trim() ? JSON.parse(value) : [];
  if (!Array.isArray(value)) {
    throw new Error(`Unexpected get-profile-cookies payload (type ${typeof value})`);
  }
  return value;
}

/** Convert exported cookies to the array create-browser expects. */
export function toImportCookies(cookies) {
  return cookies
    .filter((c) => c && c.name && c.domain)
    .map((c) => {
      const out = {
        domain: c.domain,
        name: c.name,
        value: c.value ?? '',
        path: c.path || '/',
        httpOnly: Boolean(c.httpOnly),
        secure: Boolean(c.secure),
        sameSite: c.sameSite || 'unspecified',
      };
      const exp = Number(c.expirationDate ?? c.expires);
      if (Number.isFinite(exp) && exp > 0) out.expirationDate = Math.floor(exp);
      return out;
    });
}

/** Per-domain counts and which cookies look like login cookies. Never includes values. */
export function summarizeCookies(cookies, { site } = {}) {
  const byDomain = {};
  for (const c of cookies) byDomain[c.domain] = (byDomain[c.domain] ?? 0) + 1;
  const siteCookies = site ? cookies.filter((c) => domainMatches(c.domain, site)).map((c) => c.name) : undefined;
  return { count: cookies.length, domains: byDomain, ...(site ? { siteCookies } : {}) };
}

/** true when a cookie domain (".claude.ai" or "claude.ai") applies to host `site`. */
export function domainMatches(cookieDomain, site) {
  const d = String(cookieDomain).replace(/^\./, '').toLowerCase();
  const h = String(site).toLowerCase();
  return h === d || h.endsWith(`.${d}`);
}
