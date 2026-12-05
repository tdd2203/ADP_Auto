// Reads AdsPower settings from the project's .env (ADS_PORT, ADS_API_KEY, ...)
// and finds the globally installed `ads` CLI (npm package "adspower-browser").
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { globalNodeModulesDir } from '../../platform/index.js';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

let envLoaded = false;
/** Load the project's .env once. Exported for modules that read a variable when they are imported. */
export function loadDotEnv() {
  if (envLoaded) return;
  envLoaded = true;
  const file = path.join(PROJECT_ROOT, '.env');
  // process.loadEnvFile keeps variables that are already set in the environment.
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

function findCliPath() {
  if (process.env.ADS_CLI_PATH) return process.env.ADS_CLI_PATH;
  const rel = path.join('adspower-browser', 'cli', 'index.js');
  // The OS's default global folder first (known on Windows); ask npm only when it is not there.
  const modulesDir = globalNodeModulesDir();
  const osDefault = modulesDir && path.join(modulesDir, rel);
  if (osDefault && fs.existsSync(osDefault)) return osDefault;
  let found = null;
  try {
    const root = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (root && fs.existsSync(path.join(root, rel))) found = path.join(root, rel);
  } catch {
    // npm not on PATH: fall through to the error below.
  }
  if (!found) {
    throw new Error(
      'Cannot find the adspower-browser CLI. Run "npm install -g adspower-browser" or set ADS_CLI_PATH in .env.',
    );
  }
  return found;
}

/** "0"/"false"/"no"/"off" -> "0" (show the window); anything else, or unset -> "1" (hidden). */
function headlessFlag(value) {
  return /^(0|false|no|off)$/i.test(String(value ?? '').trim()) ? '0' : '1';
}

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** 'test' only when asked for explicitly (option or ADS_DEFAULT_ACCOUNT=test); anything else -> 'real'. */
function normalizeAccount(value) {
  return String(value ?? '').trim().toLowerCase() === 'test' ? 'test' : 'real';
}

/**
 * @param {object} [overrides] values that win over .env
 * @returns {{port:string, apiKey:string, testApiKey:string, defaultAccount:'real'|'test', cliPath:string, minGapMs:number, slowGapMs:number, timeoutMs:number, headless:'0'|'1', testProxyIds:string[], kernelSettingsFile:string, kernelLedgerFile:string, proxyCountryFile:string, newProfileSettingsFile:string, proxyMetaFile:string}}
 */
export function loadConfig(overrides = {}) {
  loadDotEnv();
  const rps = num(process.env.ADS_RPS, 5); // 0-200 profiles: 5 req/s (AdsPower docs)
  const cfg = {
    port: String(overrides.port ?? process.env.ADS_PORT ?? '50325'),
    // Two AdsPower accounts share this port, one logged in at a time (CLAUDE.md, memory two-api-keys-same-port):
    //   apiKey     = real/production account  (ADS_API_KEY,      "key 502")
    //   testApiKey = TEST account             (ADS_TEST_API_KEY, "key 52")
    // The wrapper picks the key by operation (TEST- -> testApiKey, otherwise apiKey) and checks the
    // matching account is the one logged into AdsPower before it mutates anything.
    apiKey: overrides.apiKey ?? process.env.ADS_API_KEY ?? '',
    testApiKey: overrides.testApiKey ?? process.env.ADS_TEST_API_KEY ?? '',
    // Which account `new AdsPower()` targets for un-classified calls (list, open, read, ...).
    // 'real' by default; set ADS_DEFAULT_ACCOUNT=test (or { account: 'test' }) while the TEST account
    // is the one logged in, so plain scripts keep working against it.
    defaultAccount: normalizeAccount(overrides.account ?? process.env.ADS_DEFAULT_ACCOUNT),
    cliPath: overrides.cliPath ?? findCliPath(),
    minGapMs: overrides.minGapMs ?? Math.ceil(1000 / rps),
    // list / group list / cookies / download-kernel: fixed 1 req/s. Keep a margin.
    slowGapMs: overrides.slowGapMs ?? num(process.env.ADS_SLOW_GAP_MS, 1100),
    timeoutMs: overrides.timeoutMs ?? num(process.env.ADS_TIMEOUT_MS, 90_000),
    // Default for open-browser: hidden window. ADS_HEADLESS=0 (or { headless: '0' }) shows it.
    headless: headlessFlag(overrides.headless ?? process.env.ADS_HEADLESS),
    // Saved proxy ids (get-proxy-list) reserved for TEST profiles, e.g. "13,12". Ids only, no credentials.
    testProxyIds: list(overrides.testProxyIds ?? process.env.ADS_TEST_PROXY_IDS),
    // Kernel list with weights (rule 7) and the ledger counting new profiles for the quota.
    // Edited through getKernelSettings / saveKernelSettings (dashboard), not by hand.
    kernelSettingsFile: overrides.kernelSettingsFile ?? path.join(PROJECT_ROOT, 'data', 'kernel-settings.json'),
    kernelLedgerFile: overrides.kernelLedgerFile ?? path.join(PROJECT_ROOT, 'data', 'kernel-ledger.jsonl'),
    proxyCountryFile: overrides.proxyCountryFile ?? path.join(PROJECT_ROOT, 'data', 'proxy-country.json'),
    newProfileSettingsFile: overrides.newProfileSettingsFile ?? path.join(PROJECT_ROOT, 'data', 'new-profile-settings.json'),
    // Tags the person gives saved proxies (proxy-book.js): proxy ids and endpoint digests, no logins.
    proxyMetaFile: overrides.proxyMetaFile ?? path.join(PROJECT_ROOT, 'data', 'proxy-meta.json'),
  };
  return cfg;
}

/** "a, b" or ['a','b'] -> ['a','b'] */
function list(value) {
  return (Array.isArray(value) ? value : String(value ?? '').split(','))
    .map((s) => String(s).trim())
    .filter(Boolean);
}
