// Offline: simulate how new profiles get their Chrome version (rule 7, owner's choice 2026-11-15:
// random order that follows the shares) with the saved kernel list, or --mix.
// No AdsPower call, no profile created, the real ledger is not touched.
// For each run length: one example sequence, then --trials repeated runs checking that
//   - whenever runs x share is a whole number for every version, the counts are exact;
//   - no version is ever 2 or more profiles away from its share at any point;
//   - the order really varies (different sequences across trials).
// Usage: node scripts/browser/adspower-kernel-quota.mjs [--runs=10,20] [--trials=10000] [--mix=157:5,156:3,155:2]
import { AdsPower } from '../../src/browser/adspower/index.js';
import { pickByShare } from '../../src/browser/adspower/kernel.js';

const argOf = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const runs = (argOf('runs') ?? '10,20').split(',').map(Number).filter((n) => n > 0);
const trials = Number(argOf('trials') ?? 10000);
const mixArg = argOf('mix');
const versions = mixArg
  ? mixArg.split(',').map((p) => { const [version, w] = p.split(':'); return { version: version.trim(), weight: Number(w) }; })
  : new AdsPower().getKernelSettings().versions;
const weighted = versions.filter((v) => v.weight > 0);
const total = weighted.reduce((s, v) => s + v.weight, 0);
const share = (v) => (v.weight > 0 ? v.weight / total : 0);

const simulate = (n) => {
  const seq = [];
  for (let i = 0; i < n; i++) seq.push(pickByShare(versions, seq));
  return seq;
};
const counts = (seq) => Object.fromEntries(versions.map((v) => [v.version, seq.filter((x) => x === v.version).length]));
const fmt = (c) => versions.map((v) => `${v.version}=${c[v.version]}`).join(' ');

console.log(`Kernel list: ${versions.map((v) => `${v.version}:${v.weight} (${Math.round(share(v) * 100)}%)`).join(', ')}`);
let failed = 0;
for (const n of runs) {
  const example = simulate(n);
  console.log(`\n${n} new profiles, example: ${example.join(',')}`);
  console.log(`  counts: ${fmt(counts(example))}`);

  const whole = versions.every((v) => Number.isInteger(share(v) * n));
  let exact = 0;
  let worstGap = 0;
  const distinct = new Set();
  for (let t = 0; t < trials; t++) {
    const seq = simulate(n);
    distinct.add(seq.join(','));
    const c = counts(seq);
    if (versions.every((v) => c[v.version] === share(v) * n)) exact++;
    const used = Object.fromEntries(versions.map((v) => [v.version, 0]));
    seq.forEach((x, i) => {
      used[x]++;
      for (const v of versions) worstGap = Math.max(worstGap, Math.abs(used[v.version] - share(v) * (i + 1)));
    });
  }
  const expected = Object.fromEntries(versions.map((v) => [v.version, +(share(v) * n).toFixed(2)]));
  console.log(`  ${trials} runs: exact ${fmt(expected)} in ${((exact / trials) * 100).toFixed(1)}%; worst gap from share at any point ${worstGap.toFixed(2)} profile; ${distinct.size} different orders`);
  if (whole && exact !== trials) { failed++; console.log('  WRONG: counts not exact'); }
  if (worstGap >= 2) { failed++; console.log('  WRONG: a version drifted 2 or more profiles from its share'); }
  if (trials > 1 && distinct.size < 2 && weighted.length > 1) { failed++; console.log('  WRONG: the order never changes'); }
}
console.log(`\nRESULT: ${failed ? 'FAIL' : 'PASS'}`);
process.exit(failed ? 1 : 0);
