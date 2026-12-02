// Reference: what the REAL Chrome installed on this host shows through GPU_SURFACE_PROBE. Starts Chrome with an
// empty temporary --user-data-dir (never the owner's profile), background networking off, loads only the local
// probe page, saves the result in out/ and deletes the temporary directory.
//
// Usage: node scripts/browser/adspower-gpu-surface-chrome.mjs [--headless] [--chrome <path to chrome.exe>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { PROJECT_ROOT } from '../../src/browser/adspower/index.js';
import { evaluateInNewTab, connectCdp } from '../../src/browser/adspower/cdp.js';
import { GPU_SURFACE_PROBE } from '../../src/browser/adspower/gpu-surface-probe.js';
import { startProbeServer } from '../../src/browser/adspower/probe-server.js';
import { timestamp } from '../lib.mjs';

const argv = process.argv;
const headless = argv.includes('--headless');
const chromePath = argv.includes('--chrome') ? argv[argv.indexOf('--chrome') + 1]
  : path.join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu-surface-'));
const server = await startProbeServer();
const args = [
  `--user-data-dir=${dir}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps',
  '--disable-extensions', '--window-position=40,40', '--window-size=1280,900',
  ...(headless ? ['--headless=new'] : []), 'about:blank',
];
const child = spawn(chromePath, args, { stdio: 'ignore' });
let code = 0;
try {
  const portFile = path.join(dir, 'DevToolsActivePort');
  for (let i = 0; i < 60 && !fs.existsSync(portFile); i++) await sleep(250);
  const [port, wsPath] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
  const ws = `ws://127.0.0.1:${port}${wsPath}`;
  const cdp = await connectCdp(ws);
  const version = (await cdp.send('Browser.getVersion')).product;
  cdp.close();
  const surface = await evaluateInNewTab(ws, GPU_SURFACE_PROBE, { url: server.url });
  const out = { at: new Date().toISOString(), source: 'real-chrome', headless, version, localHits: server.hits(), surface };
  const file = path.join(PROJECT_ROOT, 'out', `gpu-surface-chrome-${headless ? 'headless' : 'window'}-${timestamp()}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  const a = surface.webgpuPage?.adapters?.default;
  console.log(`${version} headless=${headless} hits=${server.hits()} webgpu=${a?.info?.vendor}/${a?.info?.architecture} features=${a?.features?.length} webgl=${surface.webgl1?.unmaskedRenderer}`);
  console.log(`saved ${path.relative(PROJECT_ROOT, file)}`);
} catch (e) {
  code = 1;
  console.log(`ERROR: ${e.message}`);
} finally {
  child.kill();
  await sleep(1500);
  await server.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exit(code);
