// Runs one `ads` CLI command in a child process and turns its output into a value.
//
// Facts about adspower-browser 2.1.5 this relies on (read from its source):
// - It always exits with code 0, even on API errors.
// - stdout: a green "Executing command: ..." line, then the result (JSON of response.data.data).
// - stderr: the error message (response.data.msg) when the call fails.
// - With --port given, the API key comes from the API_KEY env var (or --api-key).
//   We pass it through env so the key never shows up in the process command line.
// - Some failures (open-browser "kernel not ready", close-browser "profile does not exist")
//   want a y/n answer. Without a TTY the CLI skips the question and prints a warning on
//   STDOUT, so stdout text alone does not mean success: stderr wins when there is no JSON.
// - Params go through stdin to cli-launcher.cjs, not on the command line: Windows caps a
//   command line at 32,767 chars, which a cookie import of ~90+ cookies exceeds.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const LAUNCHER = fileURLToPath(new URL('./cli-launcher.cjs', import.meta.url));

export class AdsCliError extends Error {
  constructor(command, message, details = {}) {
    super(`ads ${command}: ${message}`);
    this.name = 'AdsCliError';
    this.command = command;
    this.apiMessage = message;
    Object.assign(this, details);
  }
}

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

function clean(text) {
  return text
    .replace(ANSI, '')
    .split(/\r?\n/)
    .filter((line) => !/^\s*Executing command:/.test(line))
    .join('\n')
    .trim();
}

// The JSON result starts on its own line. Cut from the first LINE that starts with { or [,
// never from the first { character (the "Executing command ... params: {}" line has one).
// Returns undefined when there is no JSON.
function parseJson(text) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => /^\s*[{[]/.test(l));
  if (start === -1) return undefined;
  try {
    return JSON.parse(lines.slice(start).join('\n'));
  } catch {
    return undefined;
  }
}

/**
 * @param {{cliPath:string, port:string, apiKey:string, timeoutMs:number}} cfg
 * @param {string} command  e.g. "get-browser-list"
 * @param {object|string} [params]  object is JSON-encoded; string is passed as-is
 */
export function runCli(cfg, command, params) {
  const input = params === undefined || params === null ? '' : typeof params === 'string' ? params : JSON.stringify(params);

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [LAUNCHER, cfg.cliPath, command, '--port', String(cfg.port)], {
      env: { ...process.env, API_KEY: cfg.apiKey, NO_COLOR: '1', FORCE_COLOR: '0', NODE_NO_WARNINGS: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
    child.stdin.on('error', () => {}); // child may exit before reading everything
    child.stdin.end(input, 'utf8');

    const timer = setTimeout(() => {
      child.kill();
      reject(new AdsCliError(command, `timed out after ${cfg.timeoutMs} ms`, { timedOut: true }));
    }, cfg.timeoutMs);

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new AdsCliError(command, `could not start the CLI (${err.code ?? 'spawn failed'})`)); // err.message holds a full path
    });
    child.on('close', () => {
      clearTimeout(timer);
      const out = clean(stdout);
      const err = clean(stderr);
      const json = parseJson(out);
      if (json !== undefined) return resolve(json);
      // Only what the CLI said went wrong: its output can hold proxy logins (the lists, an echo of the parameters).
      if (err) return reject(new AdsCliError(command, err));
      if (out) return resolve(out); // plain-text success message
      reject(new AdsCliError(command, 'no output from CLI'));
    });
  });
}
