// Command-line options of scripts/browser/adspower-batch-create.mjs, and the -c/--config file that may hold
// the same ones. Every value goes through one check, whichever of the two it came from.
import fs from 'node:fs';
import { newProfileVersions } from './fingerprint-verify.js';
import { NOISE_MODES } from './noise-modes.js';

/** Rule 3: at most 5 requests per second, so requests start at least this far apart. */
export const MIN_WRITE_INTERVAL_MS = 200;

const fail = (message, code) => { throw Object.assign(new Error(message), { code }); };

const int = (min) => (v, label) => {
  if (!/^\d+$/.test(String(v))) fail(`${label} must be a whole number, got ${JSON.stringify(v)}`, 'BAD_VALUE');
  return Math.max(min, Number(v));
};
const text = (v, label) => (typeof v === 'string' && v.trim() ? v.trim() : fail(`${label} must be a text`, 'BAD_VALUE'));
const noiseMode = (v, label) => (NOISE_MODES.includes(v) ? v : fail(`${label} must be one of ${NOISE_MODES.join(', ')}, got ${JSON.stringify(v)}`, 'BAD_VALUE'));
const flag = (v, label) => (typeof v === 'boolean' ? v : fail(`${label} must be true or false`, 'BAD_VALUE'));

function writeInterval(v, label) {
  const n = /^\d+$/.test(String(v)) ? Number(v) : NaN;
  if (!Number.isSafeInteger(n)) fail(`${label} must be a whole number of milliseconds, got ${JSON.stringify(v)}`, 'BAD_VALUE');
  if (n < MIN_WRITE_INTERVAL_MS) fail(`${label} ${n} is refused: AdsPower allows 5 requests per second (rule 3), so the smallest interval is ${MIN_WRITE_INTERVAL_MS} ms`, 'TOO_FAST');
  if (n > 600_000) fail(`${label} ${n} is refused: more than 10 minutes between requests`, 'BAD_VALUE');
  return n;
}

/** 'country' is the one working mode; 'clean' is the reference script's name for the same thing. */
function langMode(v, label) {
  if (v === 'country' || v === 'clean') return 'country';
  if (v === 'ip') {
    fail(`${label} ip is refused: AdsPower's by-IP list injects a stray fr-FR (measured on a VN proxy: "vi-VN,vi,fr-FR,fr,en-US,en"). ` +
      'Every profile gets an explicit list of its country (--country or the countrycode column).', 'LANG_MODE_IP');
  }
  return fail(`${label} ${JSON.stringify(v)} is unknown: the only working mode is "country"`, 'BAD_VALUE');
}

function languages(v, label) {
  const list = (Array.isArray(v) ? v : text(v, label).split(',')).map((x) => String(x).trim()).filter(Boolean);
  return list.length ? list : fail(`${label} is empty`, 'BAD_VALUE');
}

/**
 * key: [flag, check, value the flag stands for when it takes none]. Only these may be in a config file.
 * Nothing secret is on the list: the API key and the proxies stay in .env, AdsPower and the template.
 */
const OPTIONS = {
  dryRun: ['--dry-run', flag, true],
  headless: ['--headed', flag, false],
  allowDuplicateNames: ['--allow-duplicate-names', flag, true],
  limit: ['--limit', int(0)],
  offset: ['--offset', int(0)],
  concurrency: ['--concurrency', int(1)],
  maxRetries: ['--max-retries', int(0)],
  writeIntervalMs: ['--write-interval-ms', writeInterval],
  kernel: ['--kernel', (v, label) => (/^\d+$/.test(String(v)) ? String(v) : fail(`${label} must be a Chrome major version such as 155, got ${JSON.stringify(v)}`, 'BAD_VALUE'))],
  noiseMode: ['--noise-mode', noiseMode],
  langMode: ['--lang-mode', langMode],
  country: ['--country', (v, label) => text(v, label).toLowerCase()],
  languages: ['--languages', languages],
  report: ['--report', text],
};
/** Never from a config file: tests only, and turning the gate off, which must be said on every run. */
const CLI_ONLY = { verify: ['--no-verify', flag, false], injectFail: ['--inject-fail', int(0)], os: ['--os', text] };

const DEFAULTS = { concurrency: 8, maxRetries: 10, noiseMode: 'clean', offset: 0, limit: 0, verify: true, headless: true, langMode: 'country' };

const SECRET_KEY = /key|secret|token|pass|pwd|proxy|cookie|auth|user|credential|2fa|totp/i;

/**
 * The options of a JSON config file. One object, the keys of OPTIONS, nothing else: an unknown key stops the
 * run, and a key that looks like a secret says where secrets belong. Errors name keys, never values or file text.
 */
export function configOptions(file, readFile = (f) => fs.readFileSync(f, 'utf8')) {
  let raw;
  try {
    raw = readFile(file);
  } catch (err) {
    fail(`--config: cannot read ${file} (${err.code ?? 'error'})`, 'CONFIG_UNREADABLE');
  }
  let data;
  try {
    data = JSON.parse(String(raw).replace(/^﻿/, ''));
  } catch {
    fail(`--config: ${file} is not valid JSON`, 'CONFIG_UNREADABLE');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(`--config: ${file} must hold one JSON object`, 'CONFIG_UNREADABLE');
  const unknown = Object.keys(data).filter((k) => !Object.hasOwn(OPTIONS, k));
  const secret = unknown.filter((k) => SECRET_KEY.test(k));
  if (secret.length) {
    fail(`--config: ${secret.join(', ')} refused. A config file holds non-secret options only; the API key and proxy settings stay in .env (proxies of rows: in the template).`, 'CONFIG_SECRET');
  }
  if (unknown.length) fail(`--config: unknown option ${unknown.join(', ')} (allowed: ${Object.keys(OPTIONS).join(', ')})`, 'CONFIG_UNKNOWN');
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    const [, check] = OPTIONS[key];
    // A value of the wrong kind could be a secret put in the wrong place: never echo it.
    if (value === null || (typeof value === 'object' && !(key === 'languages' && Array.isArray(value)))) fail(`--config: ${key} has a value of the wrong kind`, 'BAD_VALUE');
    try {
      out[key] = check(value, key);
    } catch (err) {
      fail(`--config: ${err.code === 'BAD_VALUE' ? `${key} has a value that is not accepted` : err.message}`, err.code);
    }
  }
  return out;
}

/**
 * Arguments of the batch driver. The command line wins over the config file, the file over the defaults.
 * @param {string[]} argv without node and the script
 * @param {(file:string) => string} [readFile]
 * @returns {object} { file, group, groupRemark, help?, config?, ...options }
 */
export function parseBatchArgs(argv, readFile) {
  const positional = [];
  const given = {};
  const byFlag = new Map(Object.entries({ ...OPTIONS, ...CLI_ONLY }).map(([key, [name, check, value]]) => [name, { key, check, value }]));
  let config = null;
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const next = () => (argv[i + 1] === undefined ? fail(`${k} needs a value`, 'BAD_VALUE') : argv[++i]);
    const option = byFlag.get(k);
    if (option) given[option.key] = option.value === undefined ? option.check(next(), k) : option.value;
    else if (k === '-c' || k === '--config') config = next();
    else if (k === '-h' || k === '--help') given.help = true;
    else if (k.startsWith('-') && k !== '-') fail(`unknown option ${k}`, 'UNKNOWN_OPTION');
    else positional.push(k);
  }
  const [file, group, groupRemark = ''] = positional;
  const fromConfig = config && !given.help ? configOptions(config, readFile) : {};
  // noiseModeDefaulted: nobody chose a mode, so the caller may use the host's default (platform: clean on macOS, batch on Windows).
  return { ...DEFAULTS, ...fromConfig, ...given, file, group, groupRemark, noiseModeDefaulted: !('noiseMode' in fromConfig) && !('noiseMode' in given) };
}

/**
 * --kernel: only a version rule 7 gives to new profiles, i.e. one with a weight above 0 in the kernel settings.
 * @param {string|undefined} kernel
 * @param {{versions:{version:string, weight:number}[]}} settings ads.getKernelSettings()
 * @returns {string|null}
 */
export function kernelOption(kernel, settings) {
  if (kernel === undefined || kernel === null) return null;
  const allowed = newProfileVersions(settings);
  if (!allowed.includes(String(kernel))) {
    fail(`--kernel ${kernel} is refused (rule 7): a new profile only gets a version with a weight above 0 in the kernel settings, now ${allowed.join(', ') || 'none'}. ` +
      'The owner sets the weights on the dashboard (Kho tài khoản → Bản nhân Chrome).', 'KERNEL_REFUSED');
  }
  return String(kernel);
}

export const BATCH_HELP = `usage: node scripts/browser/adspower-batch-create.mjs <template.xlsx|.csv|.tsv> "<group>" ["group remark"] [options]

  --dry-run              read the template and print the machine plan; nothing is created
  --limit N / --offset M process N rows starting at row M (0-based)
  --concurrency N        profiles created + verified per wave (default 8, capped by free slots)
  --max-retries N        re-creations per row when the gate fails (default 10)
  --write-interval-ms N  time between requests to AdsPower; ${MIN_WRITE_INTERVAL_MS} (5 requests/second, rule 3) or more. The
                         1-request-per-second endpoints keep their own, longer interval
  --kernel V             Chrome version for every row; only a version with a weight above 0 in the kernel
                         settings (rule 7). Default: drawn by the weights
  --noise-mode middle|batch|clean   clean (default on macOS): canvas, WebGL-image + clientRects noise off, audio on.
                             batch: all noise ON (Windows default). middle: canvas + audio on, WebGL-image + clientRects off
  --lang-mode country    the only working mode (alias: clean): an explicit list of the proxy's country.
                         "ip" is refused: AdsPower's by-IP list injects a stray fr-FR
  --country cc           country of the proxy for rows without a countrycode (vn, us, id, ...)
  --languages a,b,...    one explicit navigator.languages list for every row (wins over any country)
                         A row with no known country and no --languages stops the run before anything is created.
  -c, --config <file>    JSON file with any of these options (writeIntervalMs, kernel, country, ...; 
                         "headless": false to show the window); the command line wins where it gives the same
                         option. Not in a file: --no-verify and the test options. Non-secret options only: a file with an API key or proxy settings is refused, those stay in .env
  --no-verify            create everything at once without opening a browser (unverified)
  --headed               verify with a visible window instead of hidden
  --allow-duplicate-names
  --report <path>        default out/batch/<template name>.report.json
  --inject-fail N        TEST ONLY: treat the first attempt of row N (1-based) as a gate failure
  --os windows|mac       TEST ONLY: override host detection (plan / dry-run on the other OS)
  -h, --help             this text`;
