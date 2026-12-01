// Before / after measurement, on THIS host, of fingerprint fields a new profile could either leave to
// AdsPower's defaults or send explicitly: fonts, automatic_timezone, location_switch + location, do_not_track.
// "none" leaves all of them out; "negative" sends deliberately different values: it proves that the probes see
// the fields at all, and that the gate refuses a wrong timezone.
// One throwaway TEST- profile per case (test proxy, hidden, local page only), deleted before the next one.
// The proxy's country comes from AdsPower's own record of the profile (ip_country), read after the open.
//
// Usage: node scripts/browser/adspower-explicit-fields.mjs [--only a,b]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT, WINDOWS_PRESETS } from '../../src/browser/adspower/index.js';
import { judge, GATE_OPEN } from '../../src/browser/adspower/batch-create.js';
import { connectCdp, evaluateInNewTab } from '../../src/browser/adspower/cdp.js';
import { FINGERPRINT_PROBE } from '../../src/browser/adspower/fingerprint-probe.js';
import { GATE_PROBE } from '../../src/browser/adspower/gate-probe.js';
import { timestamp, testCountry } from '../lib.mjs';

const onlyAt = process.argv.indexOf('--only');
const ONLY = onlyAt >= 0 ? String(process.argv[onlyAt + 1]).split(',') : null;
const ads = new AdsPower({ account: 'test', headless: '1' });
const preset = WINDOWS_PRESETS.find((p) => p.key === 'ultrabook_iris_xe');
const FIELDS = ['fonts', 'automatic_timezone', 'location_switch', 'location', 'do_not_track'];
const VALUES = { fonts: ['all'], automatic_timezone: '1', location_switch: '1', location: 'ask', do_not_track: 'default' };
const pick = (...keys) => Object.fromEntries(keys.map((k) => [k, VALUES[k]]));
const CASES = [
  { key: 'none', fp: {}, proxy: 0 },
  { key: 'none_proxy2', fp: {}, proxy: 1 },
  { key: 'fonts', fp: pick('fonts'), proxy: 0 },
  { key: 'timezone', fp: pick('automatic_timezone'), proxy: 0 },
  { key: 'location', fp: pick('location_switch', 'location'), proxy: 0 },
  { key: 'dnt', fp: pick('do_not_track'), proxy: 0 },
  { key: 'all', fp: VALUES, proxy: 0 },
  { key: 'all_proxy2', fp: VALUES, proxy: 1 },
  { key: 'negative', proxy: 0, fp: { fonts: ['Arial', 'Verdana'], automatic_timezone: '0', timezone: 'America/New_York',
    location_switch: '0', longitude: '2.35', latitude: '48.85', accuracy: '1000', location: 'block', do_not_track: 'true' } },
  { key: 'lang1', fp: VALUES, proxy: 0, languages: ['vi-VN', 'vi', 'en-US', 'en'] },
  { key: 'lang2', fp: VALUES, proxy: 0, languages: ['vi-VN', 'vi'] },
  { key: 'lang3', fp: VALUES, proxy: 0, languages: ['en-US', 'en', 'vi-VN', 'vi'] },
];

async function extraProbe() {
  const out = {};
  const zone = Intl.DateTimeFormat().resolvedOptions();
  out.timezone = zone.timeZone;
  out.intlLocale = zone.locale;
  out.dateOffsets = [0, 6].map((m) => new Date(2026, m, 15).getTimezoneOffset()).join('/');
  out.geoPermission = (await navigator.permissions.query({ name: 'geolocation' })).state;
  out.doNotTrack = String(navigator.doNotTrack);
  out.gpc = String(navigator.globalPrivacyControl);
  out.language = navigator.language;
  const code = 'const z = Intl.DateTimeFormat().resolvedOptions(); postMessage([z.timeZone, z.locale, navigator.languages.join(), new Date(2026,0,15).getTimezoneOffset()].join(" "))';
  out.worker = await new Promise((resolve) => {
    const w = new Worker(URL.createObjectURL(new Blob([code])));
    w.onmessage = (e) => resolve(e.data);
    w.onerror = () => resolve('ERR');
  });
  const list = ['Arial', 'Arial Black', 'Bahnschrift', 'Calibri', 'Cambria', 'Cambria Math', 'Candara', 'Cascadia Code', 'Cascadia Mono', 'Comic Sans MS',
    'Consolas', 'Constantia', 'Corbel', 'Courier New', 'Ebrima', 'Franklin Gothic Medium', 'Gabriola', 'Gadugi', 'Georgia', 'HoloLens MDL2 Assets',
    'Impact', 'Ink Free', 'Javanese Text', 'Leelawadee UI', 'Lucida Console', 'Lucida Sans Unicode', 'MS Gothic', 'MS PGothic', 'MV Boli', 'Malgun Gothic',
    'Marlett', 'Microsoft Himalaya', 'Microsoft JhengHei', 'Microsoft New Tai Lue', 'Microsoft PhagsPa', 'Microsoft Sans Serif', 'Microsoft Tai Le',
    'Microsoft YaHei', 'Microsoft Yi Baiti', 'MingLiU-ExtB', 'Mongolian Baiti', 'Myanmar Text', 'Nirmala UI', 'Palatino Linotype', 'Segoe Fluent Icons',
    'Segoe MDL2 Assets', 'Segoe Print', 'Segoe Script', 'Segoe UI', 'Segoe UI Emoji', 'Segoe UI Historic', 'Segoe UI Symbol', 'Segoe UI Variable',
    'SimSun', 'Sitka', 'Sylfaen', 'Symbol', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana', 'Webdings', 'Wingdings', 'Yu Gothic',
    'Menlo', 'Monaco', 'Helvetica Neue', 'PingFang SC', 'Apple Color Emoji', 'Geneva', 'Avenir', 'SF Pro', 'Hiragino Sans', 'Roboto', 'Ubuntu'];
  const c = document.createElement('canvas').getContext('2d');
  const width = (f) => { c.font = `72px ${f}`; return c.measureText('mmmmmmmmmmlli10').width; };
  const base = Object.fromEntries(['monospace', 'serif', 'sans-serif'].map((b) => [b, width(b)]));
  out.fonts = list.filter((f) => Object.keys(base).some((b) => width(`"${f}",${b}`) !== base[b]));
  return out;
}
const GEO = `new Promise((r) => navigator.geolocation.getCurrentPosition(
  (p) => r(p.coords.latitude.toFixed(1) + ',' + p.coords.longitude.toFixed(1)), (e) => r('ERR ' + e.code + ' ' + e.message), { timeout: 8000 }))`;

let headers = {};
const server = http.createServer((q, r) => {
  if (q.url === '/') headers = { dnt: q.headers.dnt ?? null, gpc: q.headers['sec-gpc'] ?? null, acceptLanguage: q.headers['accept-language'] ?? null };
  r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  r.end('<!doctype html><title>verify</title><body>verify</body>');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://localhost:${server.address().port}/`;

const count = async () => (await ads.listProfiles()).length;
const report = { at: new Date().toISOString(), cases: [] };
const start = await count();
report.before = start;
console.log(`explicit-field measurement: hidden, ${start} profiles before`);
// createProfile may have defaults for FIELDS: take them out of the create-browser body again and put in
// exactly the case's own, so "none" really sends none of them.
let caseFields = {};
let sent = [];
const call = ads.call.bind(ads);
ads.call = (command, params, options) => {
  if (command === 'create-browser') {
    const fp = params.fingerprint_config;
    for (const f of FIELDS) delete fp[f];
    Object.assign(fp, caseFields);
    sent = FIELDS.filter((f) => f in fp);
  }
  return call(command, params, options);
};
let exitCode = 0;
try {
  for (const c of CASES.filter((x) => !ONLY || ONLY.includes(x.key))) {
    let id;
    const row = { key: c.key };
    report.cases.push(row);
    try {
      caseFields = c.fp;
      const created = await ads.createProfile(
        { name: `${TEST_PREFIX}-fields-${c.key}-${timestamp()}`, remark: 'scripts/browser/adspower-explicit-fields.mjs - safe to delete', ...ads.testProxy(c.proxy) },
        { preset, country: testCountry(), ...(c.languages ? { languages: c.languages } : {}) });
      id = created.profile_id;
      row.sent = sent;
      const m = await ads.withProfile(id, async ({ ws }) => {
        const proc = await ads.readBrowserProcess(id);
        const cdp = await connectCdp(ws);
        try {
          const kernel = String((await cdp.send('Browser.getVersion')).product ?? '').replace(/^.*\//, '');
          const v = await evaluateInNewTab(ws, `(async () => ({ probe: await ${FINGERPRINT_PROBE}, gate: await ${GATE_PROBE}, extra: await (${extraProbe})() }))()`, { url });
          await cdp.send('Browser.grantPermissions', { origin: url.slice(0, -1), permissions: ['geolocation'] });
          const geo = await evaluateInNewTab(ws, GEO, { url }).catch((e) => `ERR ${e.message}`);
          return { ...v, kernel, seeds: proc.seeds, switches: proc.switches, geo };
        } finally { cdp.close(); }
      }, { ...GATE_OPEN, headless: '1' });
      const verdict = judge({ os: 'windows', measured: m, created, preset, allowedVersions: ads.newProfileVersions(), headless: true });
      Object.assign(row, {
        ...m.extra, headers, geo: m.geo, kernel: m.kernel, fontsWindowsOnly: m.gate.fontsWindowsOnly, fontsMacOnly: m.gate.fontsMacOnly,
        languages: m.probe.languages, written: created.languages.join(','), ipCountry: (await ads.getProfile(id))?.ip_country ?? null,
        gate: verdict.ok, fails: verdict.fails, probe: m.probe, gateProbe: m.gate,
      });
      console.log(`== ${c.key.padEnd(12)} sent=[${row.sent}] gate=${row.gate ? 'PASS' : `FAIL ${row.fails.join('; ')}`}`);
      console.log(`   tz ${row.timezone} ${row.dateOffsets} worker(${row.worker}) ipCountry=${row.ipCountry} | geo ${row.geoPermission} ${row.geo} | dnt ${row.doNotTrack} header ${row.headers.dnt} gpc ${row.gpc}/${row.headers.gpc}`);
      console.log(`   fonts ${row.fonts.length} win=${row.fontsWindowsOnly} mac=${row.fontsMacOnly} | lang ${row.languages} navigator.language=${row.language} Intl=${row.intlLocale} Accept-Language=${row.headers.acceptLanguage}`);
    } catch (e) {
      id ??= e.profile?.profile_id;
      row.error = e.message;
      exitCode = 1;
      console.log(`== ${c.key} ERROR ${e.message}`);
    } finally {
      if (id) {
        await ads.closeAndConfirm(id).catch(() => {});
        await ads.deleteTestProfiles([id]);
      }
    }
    const n = await count();
    if (n !== start) throw new Error(`profile count ${n} is not the starting ${start}: stopping`);
  }
} catch (e) {
  exitCode = 1;
  console.log(`STOPPED: ${e.message}`);
} finally {
  server.closeAllConnections();
  server.close();
}
report.after = await count();
console.log(`profiles ${report.before} -> ${report.after}`);
const file = path.join(PROJECT_ROOT, 'out', `explicit-fields-${timestamp()}.json`);
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(report, null, 2));
console.log(`report: ${path.relative(PROJECT_ROOT, file)}`);
process.exit(exitCode);
