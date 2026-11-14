// Reads AdsPower settings from the project's .env (ADS_PORT, ADS_API_KEY, ...)
// and finds the globally installed `ads` CLI (npm package "adspower-browser").
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let envLoaded = false;
function loadDotEnv() {
  if (envLoaded) return;
  envLoaded = true;
  const file = path.join(PROJECT_ROOT, '.env');
  // process.loadEnvFile keeps variables that are already set in the environment.
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

function findCliPath() {
  if (process.env.ADS_CLI_PATH) return process.env.ADS_CLI_PATH;
  const rel = path.join('adspower-browser', 'cli', 'index.js');
  // Windows default location first; ask npm only when it is not there.
  const winDefault = process.env.APPDATA && path.join(process.env.APPDATA, 'npm', 'node_modules', rel);
  if (winDefault && fs.existsSync(winDefault)) return winDefault;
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

/**
 * @param {object} [overrides] values that win over .env
 * @returns {{port:string, apiKey:string, cliPath:string, minGapMs:number, slowGapMs:number, timeoutMs:number, headless:'0'|'1', testProxyIds:string[], kernelSettingsFile:string, kernelLedgerFile:string}}
 */
export function loadConfig(overrides = {}) {
  loadDotEnv();
  const rps = num(process.env.ADS_RPS, 5); // 0-200 profiles: 5 req/s (AdsPower docs)
  const cfg = {
    port: String(overrides.port ?? process.env.ADS_PORT ?? '50325'),
    apiKey: overrides.apiKey ?? process.env.ADS_API_KEY ?? '',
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
  };
  return cfg;
}

/** "a, b" or ['a','b'] -> ['a','b'] */
function list(value) {
  return (Array.isArray(value) ? value : String(value ?? '').split(','))
    .map((s) => String(s).trim())
    .filter(Boolean);
}
