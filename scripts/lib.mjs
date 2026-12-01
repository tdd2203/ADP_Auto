// Small helpers shared by the AdsPower scripts.

const SECRET_KEY = /(pass|pwd|token|secret|fakey|api_?key|proxy_user|username|login_user|cookie)/i;

/** Deep copy with secret-looking fields replaced by "***" (safe to print or save). */
export function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) && v !== '' && v != null ? '***' : redact(v)]),
    );
  }
  return value;
}

/** {a:{b:1}} -> {"a.b": 1}. Arrays are kept as JSON strings so order changes show up. */
export function flatten(obj, prefix = '', out = {}) {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else {
    out[prefix] = Array.isArray(obj) ? JSON.stringify(obj) : obj;
  }
  return out;
}

/** Paths where two objects differ: [{path, a, b}] */
export function diff(a, b) {
  const fa = flatten(a ?? {});
  const fb = flatten(b ?? {});
  const keys = [...new Set([...Object.keys(fa), ...Object.keys(fb)])].sort();
  return keys.filter((k) => String(fa[k]) !== String(fb[k])).map((k) => ({ path: k, a: fa[k], b: fb[k] }));
}

export function step(label) {
  const t0 = Date.now();
  process.stdout.write(`- ${label} ... `);
  return {
    ok: (note = '') => console.log(`ok (${Date.now() - t0} ms)${note ? ' ' + note : ''}`),
    fail: (err) => console.log(`FAILED (${Date.now() - t0} ms): ${err?.message ?? err}`),
  };
}

/** Run fn as a labelled step; rethrows after printing. */
export async function runStep(label, fn) {
  const s = step(label);
  try {
    const result = await fn();
    s.ok();
    return result;
  } catch (err) {
    s.fail(err);
    throw err;
  }
}

export function timestamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
}

/** Country of the TEST proxies' exit IP (ADS_TEST_PROXY_COUNTRY, default VN): createProfile needs it for languages. */
export function testCountry() {
  return process.env.ADS_TEST_PROXY_COUNTRY || 'VN';
}
