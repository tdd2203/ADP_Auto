// Read-only: which saved proxies (get-proxy-list) are not used by any profile (get-browser-list)?
// A proxy counts as used when its host:port matches a profile's user_proxy_config, or when the
// proxy list itself reports profiles bound to it. Prints ids, type, country and usage only:
// never host credentials (proxy user / password).
// Usage: node scripts/browser/adspower-free-proxies.mjs
import { AdsPower } from '../../src/browser/adspower/index.js';

const SECRET = /(pass|pwd|user|token|secret|key)/i;
const ads = new AdsPower();

const proxies = [];
for (let page = 1; ; page++) {
  const data = await ads.call('get-proxy-list', { page, limit: 200 });
  const list = data?.list ?? (Array.isArray(data) ? data : []);
  proxies.push(...list);
  if (list.length < 200) break;
}
const profiles = await ads.listProfiles();

console.log(`Saved proxies: ${proxies.length}. Profiles: ${profiles.length}.`);
if (proxies[0]) {
  const fields = Object.keys(proxies[0]).sort();
  console.log('Proxy fields:', fields.map((k) => (SECRET.test(k) ? `${k}(secret)` : k)).join(', '));
}

const key = (host, port) => `${String(host ?? '').trim().toLowerCase()}:${String(port ?? '').trim()}`;
const usedBy = new Map();
for (const p of profiles) {
  const c = p.user_proxy_config;
  if (!c || !c.proxy_host) continue;
  const k = key(c.proxy_host, c.proxy_port);
  usedBy.set(k, [...(usedBy.get(k) ?? []), String(p.name).startsWith('TEST') ? `TEST#${p.profile_no}` : `#${p.profile_no}`]);
}

const rows = proxies.map((x) => {
  const id = x.proxy_id ?? x.id;
  const boundCount = Number(x.profile_count ?? x.browser_count ?? x.bind_num ?? x.used_count ?? 0) || 0;
  const users = usedBy.get(key(x.host ?? x.proxy_host, x.port ?? x.proxy_port)) ?? [];
  return {
    proxy_id: id,
    type: x.type ?? x.proxy_type,
    country: x.country ?? x.ip_country ?? x.country_code ?? '',
    remark: x.remark ? String(x.remark).slice(0, 30) : '',
    usedByProfiles: users.join(' ') || '-',
    listSaysBound: boundCount || '-',
    free: users.length === 0 && boundCount === 0 ? 'YES' : 'no',
  };
});
console.table(rows);
console.log(`Free (not used by any profile): ${rows.filter((r) => r.free === 'YES').map((r) => r.proxy_id).join(', ') || 'none'}`);
