// Create NEW profiles from an AdsPower batch template, each one verified as one coherent machine of
// THIS host's OS before any data is written to it. Windows x64 and macOS Apple Silicon; the host is
// detected at run time (src/platform/host.js).
//
//   node scripts/browser/adspower-batch-create.mjs <template.xlsx|.csv|.tsv> "<group>" ["group remark"] [options]
//
//   --dry-run              read the template and print the machine plan; nothing is created
//   --limit N / --offset M process N rows starting at row M (0-based)
//   --concurrency N        profiles created + verified per wave (default 8, capped by free slots)
//   --max-retries N        re-creations per row when the gate fails (default 10)
//   --noise-mode batch|clean   batch (default): noise ON. clean: macOS only
//   --country cc           country of the proxy for rows without a countrycode (vn, us, id, ...)
//   --languages a,b,...    one explicit navigator.languages list for every row (wins over any country)
//                          A row with no known country and no --languages stops the run before anything is created.
//   --no-verify            create everything at once without opening a browser (unverified)
//   --headed               verify with a visible window instead of hidden
//   --allow-duplicate-names
//   --report <path>        default out/batch/<template name>.report.json
//   --inject-fail N        TEST ONLY: treat the first attempt of row N (1-based) as a gate failure
//   --os windows|mac       TEST ONLY: override host detection (plan / dry-run on the other OS)
import fs from 'node:fs';
import path from 'node:path';
import { AdsPower, PROJECT_ROOT, detectHostOs, HOST_OS_LABEL } from '../../src/browser/adspower/index.js';
import { parseTemplateFile } from '../../src/browser/adspower/template.js';
import { startProbeServer } from '../../src/browser/adspower/probe-server.js';
import { addSeen, uaDataOf } from '../../src/browser/adspower/fingerprint-verify.js';
import {
  planBatch, planDistribution, loadReport, saveReport, seenFromReport, splitPending, finishedIds, idsByName, emptyCreateBody,
  fillFields, measureProfile, judge, noiseOverrides,
} from '../../src/browser/adspower/batch-create.js';

function parseArgs(argv) {
  const a = { positional: [], concurrency: 8, maxRetries: 10, noiseMode: 'batch', offset: 0, limit: 0, verify: true, headless: true };
  const val = (i) => { if (argv[i + 1] === undefined) throw new Error(`${argv[i]} needs a value`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--dry-run') a.dryRun = true;
    else if (k === '--no-verify') a.verify = false;
    else if (k === '--headed') a.headless = false;
    else if (k === '--allow-duplicate-names') a.allowDuplicateNames = true;
    else if (k === '--limit') a.limit = Number(val(i++));
    else if (k === '--offset') a.offset = Number(val(i++));
    else if (k === '--concurrency') a.concurrency = Math.max(1, Number(val(i++)));
    else if (k === '--max-retries') a.maxRetries = Math.max(0, Number(val(i++)));
    else if (k === '--noise-mode') a.noiseMode = val(i++);
    else if (k === '--country') a.country = val(i++).toLowerCase();
    else if (k === '--languages') a.languages = val(i++).split(',').map((x) => x.trim()).filter(Boolean);
    else if (k === '--report') a.report = val(i++);
    else if (k === '--inject-fail') a.injectFail = Number(val(i++));
    else if (k === '--os') a.os = val(i++);
    else if (k.startsWith('--')) throw new Error(`unknown option ${k}`);
    else a.positional.push(k);
  }
  [a.file, a.group, a.groupRemark = ''] = a.positional;
  return a;
}

const args = parseArgs(process.argv.slice(2));
if (!args.file || !args.group) {
  console.log('usage: node scripts/browser/adspower-batch-create.mjs <template.xlsx|.csv|.tsv> "<group>" ["group remark"] [--dry-run] [--limit N] ...');
  process.exit(1);
}
if (!fs.existsSync(args.file)) { console.log(`template not found: ${args.file}`); process.exit(1); }

const os = args.os ?? detectHostOs();
const fpOverrides = noiseOverrides(args.noiseMode, os);
const noise = args.noiseMode === 'batch';
console.log(`host: ${HOST_OS_LABEL[os]} (detected ${process.platform}/${process.arch}${args.os ? `, overridden to ${args.os}` : ''}) -> profiles are ${os === 'mac' ? 'Apple Silicon Macs' : 'Windows x64 PCs'}`);

const { records: all, skippedHelperRows } = parseTemplateFile(args.file);
const records = all.slice(args.offset, args.limit > 0 ? args.offset + args.limit : all.length);
console.log(`template: ${all.length} rows (${skippedHelperRows} helper rows skipped), processing ${records.length}`);
if (!records.length) process.exit(0);

const prepared = planBatch(records, os, { country: args.country, languages: args.languages });
console.log('machine plan:');
for (const [key, n] of Object.entries(planDistribution(prepared)).sort((x, y) => y[1] - x[1])) console.log(`  ${key.padEnd(24)} ${n}`);

if (args.dryRun) {
  for (const p of prepared.slice(0, 10)) {
    const proxy = p.proxy.proxyid ? `proxyid=${p.proxy.proxyid}` : `${p.proxy.user_proxy_config.proxy_soft}/${p.proxy.user_proxy_config.proxy_type ?? '-'}`;
    console.log(`  row ${p.record.rowNumber} ${p.record.name} | ${p.preset.key} ${p.preset.hardware_concurrency}C | ${p.languages.join(',')} | ${proxy} | tabs=${p.record.tabs.length}`);
  }
  console.log('dry run: nothing was sent to AdsPower.');
  process.exit(0);
}

if (args.os && args.os !== detectHostOs()) {
  console.log(`--os ${args.os} differs from this host (${detectHostOs()}): allowed with --dry-run only. A profile must imitate the machine it runs on.`);
  process.exit(1);
}
// Two AdsPower accounts share the port: TEST profiles live on the test account, everything else on the real one.
const testRows = records.filter((r) => r.name.startsWith('TEST')).length;
if (testRows && testRows !== records.length) {
  console.log(`${testRows} of ${records.length} rows are TEST profiles: they belong to another AdsPower account. Put them in a separate file.`);
  process.exit(1);
}
const ads = new AdsPower({ account: testRows ? 'test' : 'real' });
if (!(await ads.status())) { console.log('AdsPower Local API is not reachable.'); process.exit(1); }
const limit = Number(process.env.UI_PROFILE_LIMIT) || 22;
const { group_id: groupId, created: groupCreated } = await ads.ensureGroup(args.group, args.groupRemark);
console.log(`group "${args.group}" -> ${groupId} (${groupCreated ? 'created' : 'reused'})`);

const existing = idsByName(await ads.listProfiles({ group_id: groupId }));
const reportPath = args.report ?? path.join(PROJECT_ROOT, 'out', 'batch', `${path.basename(args.file, path.extname(args.file))}.report.json`);
const report = loadReport(reportPath, { group: args.group, group_id: groupId, host_os: os, noise_mode: args.noiseMode, verify: args.verify });
const seen = seenFromReport(report);
const { pending, skipped, incomplete } = splitPending(prepared, existing, { ...args, finished: finishedIds(report) });
for (const s of skipped) console.log(`  skip (name exists in group): ${s.record.name}`);
for (const s of incomplete) console.log(`  INCOMPLETE ${s.record.name}: a profile with this name exists (${existing.get(s.record.name).join(', ')}) and at least one has no finished record in this report (an interrupted run, an undeleted gate failure, or made by hand). It may be empty or unchecked. Not touched: check it, then retire it or finish it by hand.`);
const allowedVersions = ads.newProfileVersions();
console.log(`Chrome versions allowed for new profiles (rule 7): ${allowedVersions.join(', ')}`);

let created = 0;
let failed = 0;
let deleted = 0;
let leftover = 0; // gate failures that could not be deleted
let stopped = false; // ended with rows still to create
let everPassed = false;
let failStreak = 0;
const STREAK_LIMIT = 6; // create / open / gate failures in a row with no pass at all: a host-level problem, stop
const t0 = Date.now();
const note = (item) => { report.items.push({ ...item, at: new Date().toISOString() }); saveReport(reportPath, report); };
const freeSlots = async () => limit - (await ads.listProfiles()).length;

const createEmpty = (task) => ads.createProfile(emptyCreateBody(task, groupId, fpOverrides), { preset: task.preset, os, fresh: true, languages: task.languages });

if (!args.verify) {
  console.log('no-verify: profiles are created with their data at once and are NOT checked.');
  for (const task of pending) {
    if ((await freeSlots()) < 1) { console.log('no free profile slot left: stopping.'); stopped = true; break; }
    try {
      const body = { ...emptyCreateBody(task, groupId, fpOverrides), ...fillFields(task.record) };
      const res = await ads.createProfile(body, { preset: task.preset, os, languages: task.languages });
      created++;
      note({ name: task.record.name, status: 'ok_unverified', profile_id: res.profile_id, preset: task.preset.key });
      console.log(`  created (unverified) ${res.profile_id} ${task.record.name} | ${task.preset.key}`);
    } catch (e) {
      if (e.profile?.profile_id) leftover++;
      else failed++;
      note({ name: task.record.name, status: e.profile?.profile_id ? 'leftover' : 'failed', profile_id: e.profile?.profile_id, reason: e.message });
      console.log(`  ${e.profile?.profile_id ? 'LEFTOVER' : 'FAILED'} ${task.record.name}: ${e.message}`);
    }
  }
} else {
  const server = await startProbeServer();
  console.log(`gate page: ${server.url} (local only)`);
  let wave = 0;
  try {
    while (pending.length) {
      const free = await freeSlots();
      if (free < 1) { console.log(`no free profile slot (${limit}/${limit}): stopping with ${pending.length} rows left. Free a slot and run the same command again.`); stopped = true; break; }
      if (!everPassed && failStreak >= STREAK_LIMIT) { console.log(`stopping: ${failStreak} failures in a row (create, open or gate) and no profile has passed. This looks like a problem with this host or its settings, not with one profile.`); stopped = true; break; }
      const batch = pending.splice(0, Math.min(args.concurrency, free));
      wave++;
      const w0 = Date.now();

      // 1. create the wave EMPTY
      const made = await Promise.all(batch.map(async (task) => {
        task.attempt++;
        try { return { task, ...(await createEmpty(task)) }; } catch (e) { return { task, createError: e.message, profile_id: e.profile?.profile_id }; }
      }));
      // 2. probe the wave
      const probed = await Promise.all(made.map(async (m) => {
        if (m.createError) return m;
        try {
          return { ...m, measured: await measureProfile(ads, m.profile_id, { url: server.url, os, headless: args.headless, index: m.task.index, launchArgs: m.launch_args }) };
        } catch (e) { return { ...m, probeError: e.message }; }
      }));
      // 3. judge; a failed profile is still empty, so it may be deleted directly
      const retries = []; // { task, reason, profile_id? }
      const passed = [];
      for (const m of probed) {
        const { task } = m;
        const retry = (reason) => { failStreak++; retries.push({ task, reason, profile_id: m.profile_id }); };
        if (m.createError) { retry(`create: ${m.createError}`); continue; }
        if (m.probeError) { retry(`probe: ${m.probeError}`); continue; }
        if (args.injectFail === task.index + 1 && task.attempt === 1) { failStreak--; retry('injected failure (--inject-fail, test only)'); continue; }
        const verdict = judge({ os, measured: m.measured, created: m, preset: task.preset, allowedVersions, seen, headless: args.headless, noise });
        if (!verdict.ok) { retry(verdict.fails.join('; ')); continue; }
        everPassed = true;
        failStreak = 0;
        addSeen(seen, verdict.identity);
        passed.push({ ...m, verdict });
      }
      // Delete each failed profile on its own: one that cannot be deleted must not block the others nor
      // the passed profiles of this wave. A row is re-queued ONLY when its failed profile is really gone -
      // otherwise the retry would create a second profile with the same name next to the leftover.
      let requeued = 0;
      for (const r of retries) {
        let gone = !r.profile_id;
        if (!r.profile_id && !args.allowDuplicateNames) {
          // A create that failed without an id may still have made the profile (CLI timeout, an error
          // after create-browser returned). Look for the name before retrying, or the retry makes a twin.
          const twins = (await ads.listProfiles({ group_id: groupId })).filter((p) => p.name === r.task.record.name);
          if (twins.length) {
            gone = false;
            leftover++;
            note({ name: r.task.record.name, profile_id: twins.map((p) => p.profile_id).join(','), status: 'leftover', reason: `${r.reason} | the profile exists anyway` });
            console.log(`  LEFTOVER ${r.task.record.name}: create reported an error (${r.reason}) but a profile with this name exists. Not retried; check it by hand.`);
          }
        }
        if (r.profile_id) {
          try {
            await ads.closeAndConfirm(r.profile_id).catch(() => {});
            await ads.deleteFreshProfiles([r.profile_id]);
            deleted++;
            gone = true;
          } catch (e) {
            leftover++;
            note({ name: r.task.record.name, profile_id: r.profile_id, status: 'leftover', reason: `${r.reason} | not deleted: ${e.message}` });
            console.log(`  LEFTOVER ${r.profile_id} ${r.task.record.name}: failed the gate (${r.reason}) and could not be deleted (${e.message}). It is empty; remove it by hand. Row not retried.`);
          }
        }
        if (!gone) continue;
        if (r.task.attempt <= args.maxRetries) {
          pending.push(r.task);
          requeued++;
          console.log(`  retry ${r.task.record.name} (attempt ${r.task.attempt}): ${r.reason}`);
        } else {
          failed++;
          note({ name: r.task.record.name, status: 'failed', reason: r.reason, attempts: r.task.attempt });
          console.log(`  FAILED ${r.task.record.name} after ${r.task.attempt} attempts: ${r.reason}`);
        }
      }
      // 4. only passed profiles get their data
      for (const m of passed) {
        const fields = fillFields(m.task.record);
        let filled = 'none';
        if (Object.keys(fields).length) {
          try { await ads.updateProfile(m.profile_id, fields); filled = Object.keys(fields).join(','); } catch (e) {
            failed++;
            note({ name: m.task.record.name, status: 'fill_failed', profile_id: m.profile_id, preset: m.task.preset.key, reason: e.message });
            console.log(`  FILL FAILED ${m.profile_id} ${m.task.record.name}: passed the gate but its data was not written (${e.message}). Not counted as created.`);
            continue;
          }
        }
        created++;
        const ua = uaDataOf(m.measured.probe);
        const reported = m.verdict.checks.filter((c) => !c.enforced && !c.ok).map((c) => c.detail);
        note({
          name: m.task.record.name, status: 'ok', profile_id: m.profile_id, profile_no: m.profile_no, preset: m.task.preset.key,
          chrome: m.chrome_version, kernel: m.measured.kernel, arch: ua.architecture, os_version: ua.platformVersion,
          cores: m.measured.probe.hardwareConcurrency, memory: m.measured.probe.deviceMemory,
          screen: `${m.measured.gate.screenW}x${m.measured.gate.screenH}@${m.measured.gate.dpr}`, webgpu: `${m.measured.gate.webgpuVendor}/${m.measured.gate.webgpuArch}`, launch_args: m.launch_args, screen_resolution: m.screen_resolution, voices_local: m.measured.gate.voicesLocal,
          languages: m.measured.probe.languages, timezone: m.measured.gate.timezone, identity: m.verdict.identity,
          attempts: m.task.attempt, filled, reported,
        });
        console.log(`  ok ${m.profile_id} ${m.task.record.name} | ${m.task.preset.key} | ${ua.architecture} ${ua.platformVersion} | ${m.measured.probe.hardwareConcurrency}C | filled=${filled}${reported.length ? ` | reported: ${reported.join('; ')}` : ''}`);
      }
      console.log(`wave ${wave}: ${passed.length}/${batch.length} passed, ${requeued} re-queued, ${pending.length} left (${((Date.now() - w0) / 1000).toFixed(1)}s)`);
    }
  } finally {
    await server.close();
  }
}

console.log(`\ndone in ${((Date.now() - t0) / 1000).toFixed(1)}s: created ${created}, skipped ${skipped.length}, failed ${failed}, deleted-and-recreated ${deleted}, incomplete ${incomplete.length}, leftover ${leftover}${stopped ? ', STOPPED with rows left' : ''}`);
console.log(`report: ${path.relative(PROJECT_ROOT, reportPath)}`);
// 0 all done | 2 a row failed or a leftover remains | 3 stopped early or an incomplete profile was found
process.exit(failed || leftover ? 2 : stopped || incomplete.length ? 3 : 0);
