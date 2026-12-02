// Live end-to-end test of scripts/browser/adspower-batch-create.mjs on THIS host, with throwaway TEST- profiles
// (test proxy, hidden). Needs one free profile slot; every profile it creates is deleted again.
// It leaves one empty group behind ("TEST-batch-e2e"): the CLI has no delete-group command.
//
// The two steps that show a window (S6d startup tabs, S13 --headed) run only with --show: the rule is hidden
// while testing code (CLAUDE.md rule 1).
//
// Usage: node scripts/browser/adspower-batch-e2e.mjs [--show]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { AdsPower, TEST_PREFIX, PROJECT_ROOT, detectHostOs, presetsForOs } from '../../src/browser/adspower/index.js';
import { connectCdp } from '../../src/browser/adspower/cdp.js';
import { measureProfile, judge } from '../../src/browser/adspower/batch-create.js';
import { startProbeServer } from '../../src/browser/adspower/probe-server.js';
import { languagesForNewProfile } from '../../src/browser/adspower/languages.js';
import { timestamp } from '../lib.mjs';

const SHOW = process.argv.includes('--show');
const ads = new AdsPower({ account: 'test' });
const host = detectHostOs();
const GROUP = 'TEST-batch-e2e';
const dir = path.join(PROJECT_ROOT, 'out', 'batch-e2e', timestamp());
fs.mkdirSync(dir, { recursive: true });
const stamp = timestamp();
const [p0, p1 = p0] = ads.cfg.testProxyIds;
if (!p0) throw new Error('ADS_TEST_PROXY_IDS is empty');
const name = (k) => `${TEST_PREFIX}-batch-${k}-${stamp}`;
const cookie = JSON.stringify([{ name: 'e2e', value: '1', domain: '.example.com', path: '/', expirationDate: 2000000000 }]);
const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
const HEAD = 'name,remark,tab,platform,username,password,fakey,cookie,proxytype,proxy,proxyid,countrycode';
const row = (k, { tab = 'https://example.com/;https://example.org/', cc = 'vn', proxyid = p0, proxytype = '', data = true } = {}) =>
  [name(k), 'batch e2e - safe to delete', tab, data ? 'example.com' : '', data ? 'e2e-user' : '', data ? 'e2e-not-a-real-password' : '',
    '', data ? cookie : '', proxytype, '', proxyid, cc].map(q).join(',');
const csv = (file, rows) => { const f = path.join(dir, file); fs.writeFileSync(f, [HEAD, ...rows, 'noproxy', 'socks5'].join('\r\n')); return f; };

function zipDeflate(files) {
  const locals = []; const central = []; let offset = 0;
  for (const [n0, text] of Object.entries(files)) {
    const data = zlib.deflateRawSync(Buffer.from(text, 'utf8')); const n = Buffer.from(n0, 'utf8');
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(data.length, 18); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(data.length, 20); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, n, data); central.push(ch, n); offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
function xlsx(file, cells) { // one header row + one data row, inline strings
  const col = (i) => String.fromCharCode(65 + i);
  const r = (n, vals) => `<row r="${n}">${vals.map((v, i) => `<c r="${col(i)}${n}" t="inlineStr"><is><t>${String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</t></is></c>`).join('')}</row>`;
  const sheet = `<worksheet><sheetData>${r(1, Object.keys(cells))}${r(2, Object.values(cells))}<row r="3"><c r="A3" t="inlineStr"><is><t>noproxy</t></is></c></row></sheetData></worksheet>`;
  const f = path.join(dir, file);
  fs.writeFileSync(f, zipDeflate({
    'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': sheet,
  }));
  return f;
}

function run(file, extra = []) {
  const r = spawnSync(process.execPath, [path.join(PROJECT_ROOT, 'scripts', 'browser', 'adspower-batch-create.mjs'), file, GROUP, 'batch e2e', '--report', path.join(dir, `${path.basename(file)}.report.json`), ...extra],
    { encoding: 'utf8', cwd: PROJECT_ROOT, timeout: 600_000 });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const report = (file) => JSON.parse(fs.readFileSync(path.join(dir, `${path.basename(file)}.report.json`), 'utf8'));
const countAll = async () => (await ads.listProfiles()).length;
const mine = async () => (await ads.listProfiles()).filter((p) => String(p.name).includes(`-batch-`) && String(p.name).endsWith(stamp));
async function wipe() {
  const left = await mine();
  for (const p of left) await ads.closeAndConfirm(p.profile_id).catch(() => {});
  if (left.length) await ads.deleteTestProfiles(left.map((p) => p.profile_id));
  return left.length;
}

const results = [];
const check = (id, what, ok, detail) => { results.push({ id, what, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}  ${what}  ->  ${detail}`); };
const before = await countAll();
console.log(`host=${host} profiles=${before} test proxies=${ads.cfg.testProxyIds.join(',')} dir=${path.relative(PROJECT_ROOT, dir)}\n`);

try {
  const five = csv('five.csv', ['a', 'b', 'c', 'd', 'e'].map((k) => row(k)));
  let r = run(five, ['--dry-run']);
  check('S1', 'dry run creates nothing', r.code === 0 && /dry run: nothing was sent/.test(r.out) && (await countAll()) === before, `exit ${r.code}, profiles ${await countAll()}/${before}, helper rows skipped: ${/\((\d+) helper rows skipped\)/.exec(r.out)?.[1]}`);

  const other = host === 'windows' ? 'mac' : 'windows';
  r = run(five, ['--dry-run', '--os', other]);
  check('S2', `dry run with --os ${other} plans ${other} machines`, r.code === 0 && (other === 'mac' ? /mac_m\d/ : /iris_xe|uhd770|rtx|rx7600/).test(r.out), (r.out.match(/^ {2}\S+ +\d+$/gm) || []).map((s) => s.trim().replace(/\s+/g, '×')).join(', '));
  r = run(five, ['--os', other, '--limit', '1']);
  check('S3', `creating ${other} profiles on a ${host} host is refused`, r.code === 1 && /allowed with --dry-run only/.test(r.out) && (await countAll()) === before, `exit ${r.code}, profiles ${await countAll()}/${before}`);

  r = run(csv('noproxy.csv', [row('np', { proxyid: '', proxytype: 'noproxy' })]));
  check('S4', 'a row without a proxy stops the run before anything is created', r.code !== 0 && /no proxy/.test(r.out) && (await countAll()) === before, `exit ${r.code}, profiles ${await countAll()}/${before}`);

  r = run(csv('nocountry.csv', [row('nc', { cc: '' })]));
  check('S4b', 'a row without a known country stops the run before anything is created', r.code !== 0 && /country unknown/.test(r.out) && (await countAll()) === before, `exit ${r.code}, profiles ${await countAll()}/${before}`);

  r = run(five, ['--noise-mode', 'clean', '--limit', '1']);
  check('S5', host === 'windows' ? "noise mode 'clean' is refused on Windows" : "noise mode 'clean' runs on macOS", host === 'windows' ? r.code !== 0 && /refused on Windows/.test(r.out) && (await countAll()) === before : r.code === 0, `exit ${r.code}`);
  await wipe();

  // S6: one row, verified, data written only after the gate
  const one = csv('one.csv', [row('one')]);
  r = run(one);
  let item = fs.existsSync(path.join(dir, 'one.csv.report.json')) ? report(one).items.find((i) => i.status === 'ok') : null;
  check('S6', 'one row: created, gate passed, data written after', r.code === 0 && item, item ? `${item.preset} | ${item.arch} os ${item.os_version} | ${item.cores}C ${item.memory}GB | screen ${item.screen} | webgpu ${item.webgpu} | langs ${item.languages} | filled ${item.filled} | attempts ${item.attempts}` : r.out.slice(-400));
  if (item) {
    const p = await ads.getProfile(item.profile_id);
    check('S6a', 'profile is in the group under its template name', p?.name === name('one') && p?.group_name === GROUP, `name ok=${p?.name === name('one')} group=${p?.group_name}`);
    const cookies = await ads.call('get-profile-cookies', { profile_id: item.profile_id }).catch((e) => `ERR ${e.message}`);
    const text = typeof cookies === 'string' ? cookies : JSON.stringify(cookies);
    const hasCookie = text.includes('e2e') && text.includes('.example.com');
    check('S6b', 'the cookie from the template is on the profile', hasCookie, hasCookie ? 'cookie e2e read back with get-profile-cookies' : text.slice(0, 160));
    // The profile list does not return tabs, so read them the way a user sees them: open the profile with
    // a VISIBLE window and list its pages (measured: a hidden open never loads startup tabs). This is the one step that loads outside pages (example.com / .org).
    if (!SHOW) console.log('SKIP  S6d  startup tabs (needs a visible window: --show)');
    const urls = !SHOW ? null : await ads.withProfile(item.profile_id, async ({ ws }) => {
      await new Promise((res) => setTimeout(res, 6000));
      const cdp = await connectCdp(ws);
      try { return (await cdp.send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page').map((t) => t.url); } finally { cdp.close(); }
    }, { headless: '0', ip_tab: '0', proxy_detection: '0' }).catch((e) => [`ERR ${e.message}`]);
    if (SHOW) check('S6d', 'the startup tabs open when the profile is started', urls.some((u) => u.includes('example.com')) && urls.some((u) => u.includes('example.org')), `pages: ${urls.join(' , ')}`);
    check('S6c', 'gate checks that were only reported', true, (item.reported || []).join('; ') || 'none');

    // S6e: the data was written with update-browser AFTER the gate. Open again and run the same gate: the
    // write must not have changed the kernel, the languages, the screen or the stored launch args.
    const server = await startProbeServer();
    try {
      const measured = await measureProfile(ads, item.profile_id, { url: server.url, os: host, launchArgs: item.launch_args });
      const again = judge({
        os: host, measured, preset: presetsForOs(host).find((x) => x.key === item.preset), allowedVersions: ads.newProfileVersions(),
        created: { chrome_version: item.chrome, languages: languagesForNewProfile({ country: 'vn', variant: 0 }), country: 'VN', screen_resolution: item.screen_resolution, launch_args: item.launch_args },
      });
      check('S6e', 'reopened after the data was written: still passes the gate, same device', again.ok && again.identity.canvas === item.identity.canvas && again.identity.audio === item.identity.audio,
        again.fails.join('; ') || `kernel ${measured.kernel} | langs ${measured.probe.languages} | canvas/audio seeds ${again.identity.canvas}/${again.identity.audio}`);
    } finally { await server.close(); }

    // S7: slots are full now (if this host had exactly one free slot)
    if ((await countAll()) >= (Number(process.env.UI_PROFILE_LIMIT) || 22)) {
      const r2 = run(csv('full.csv', [row('full')]));
      check('S7', 'no free slot: stops without creating', /no free profile slot/.test(r2.out) && (await mine()).length === 1, `exit ${r2.code}`);
    } else check('S7', 'no free slot: stops without creating', true, 'not exercised: more than one slot was free');

    r = run(one);
    check('S8', 'running the same command again skips the existing name (resume)', r.code === 0 && /skip \(name exists in group\)/.test(r.out) && /created 0, skipped 1/.test(r.out) && (await mine()).length === 1, /done in.*$/m.exec(r.out)?.[0]);
  }
  await wipe();

  // S9: forced gate failure -> the empty profile is deleted directly and the row is created again
  const inj = csv('inject.csv', [row('inject')]);
  r = run(inj, ['--inject-fail', '1']);
  item = fs.existsSync(path.join(dir, 'inject.csv.report.json')) ? report(inj).items.find((i) => i.status === 'ok') : null;
  const left = await mine();
  check('S9', 'gate failure: empty profile deleted directly, row re-created', r.code === 0 && item?.attempts === 2 && /deleted-and-recreated 1/.test(r.out) && left.length === 1, `attempts ${item?.attempts}, profiles of this row left: ${left.length}, langs ${item?.languages}`);
  await wipe();

  // S9b: a row whose country is not the proxy's (us on a VN test proxy): the timezone gate refuses it
  if ((process.env.ADS_TEST_PROXY_COUNTRY || 'VN').toUpperCase() !== 'US') {
    r = run(csv('wrongcountry.csv', [row('wc', { cc: 'us' })]), ['--max-retries', '0']);
    check('S9b', 'country that is not the proxy country: the gate fails the profile and it is deleted', r.code === 2 && /timezone="[^"]+" is not in US/.test(r.out) && (await mine()).length === 0, /timezone="[^"]+" is not in US/.exec(r.out)?.[0] ?? r.out.slice(-300));
    await wipe();
  }

  // S10: xlsx template
  const x = xlsx('one.xlsx', { name: name('xlsx'), remark: 'batch e2e - safe to delete', tab: 'https://example.com/', proxyid: p1, countrycode: 'vn' });
  r = run(x);
  item = fs.existsSync(path.join(dir, 'one.xlsx.report.json')) ? report(x).items.find((i) => i.status === 'ok') : null;
  check('S10', '.xlsx template: created and verified', r.code === 0 && item, item ? `${item.preset} | filled ${item.filled} | langs ${item.languages}` : r.out.slice(-400));
  await wipe();

  // S11: --no-verify
  const nv = csv('noverify.csv', [row('nv')]);
  r = run(nv, ['--no-verify']);
  item = fs.existsSync(path.join(dir, 'noverify.csv.report.json')) ? report(nv).items.find((i) => i.status === 'ok_unverified') : null;
  check('S11', '--no-verify: created with data, marked unverified, no browser opened', r.code === 0 && item && !/gate page/.test(r.out), item ? `status ${item.status} | ${item.preset}` : r.out.slice(-400));
  await wipe();

  // S13: the same gate with a VISIBLE window (a browser window shows on screen for a few seconds)
  if (SHOW) {
    const hd = csv('headed.csv', [row('headed', { data: false })]);
    r = run(hd, ['--headed']);
    item = fs.existsSync(path.join(dir, 'headed.csv.report.json')) ? report(hd).items.find((i) => i.status === 'ok') : null;
    check('S13', '--headed: gate passes with a visible window', r.code === 0 && item, item ? `${item.preset} | screen ${item.screen} | attempts ${item.attempts}` : r.out.slice(-500));
    await wipe();
  } else console.log('SKIP  S13  --headed (needs a visible window: --show)');

  // S12: direct delete is refused for a profile this process did not create fresh
  const made = await ads.createProfile({ name: name('guard'), ...ads.testProxy(0) }, { country: 'VN' });
  let refused = null;
  try { await ads.deleteFreshProfiles([made.profile_id]); } catch (e) { refused = e.code; }
  check('S12', 'deleteFreshProfiles refuses a profile not created empty by this run', refused === 'DELETE_REFUSED' && (await ads.getProfile(made.profile_id)), `code ${refused}`);
} catch (e) {
  check('ERR', 'driver error', false, e.message);
} finally {
  const n = await wipe().catch((e) => `wipe failed: ${e.message}`);
  const after = await countAll();
  check('END', 'every test profile is deleted again', after === before, `profiles ${after}/${before} (last wipe removed ${n})`);
  fs.writeFileSync(path.join(dir, 'e2e-results.json'), JSON.stringify({ at: new Date().toISOString(), host, results }, null, 2));
  console.log(`\n${results.filter((x) => x.ok).length}/${results.length} passed. results: ${path.relative(PROJECT_ROOT, path.join(dir, 'e2e-results.json'))}`);
  process.exit(results.every((x) => x.ok) ? 0 : 1);
}
