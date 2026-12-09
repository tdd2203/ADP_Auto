#!/usr/bin/env node
// Cài source lần đầu: hỏi người dùng muốn cài app (macOS) hay chạy web.
//   node scripts/setup.mjs                 hỏi
//   node scripts/setup.mjs --mode app|web  không hỏi
//   --dry-run                              chỉ in các bước, không làm gì
//
// App (chỉ macOS): dashboard chạy nền bằng launchd (cổng 8790, tự bật khi đăng nhập máy),
//   dựng "AdsPower Auto.app" vào ~/Applications rồi mở.
// Web: chạy dashboard ở cửa sổ dòng lệnh này và mở trình duyệt; Ctrl+C để tắt.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawnSync, spawn } from 'node:child_process';
import net from 'node:net';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LABEL = 'org.adspower-auto.dashboard';
const isMac = process.platform === 'darwin';

const { values: opt } = parseArgs({
  options: {
    mode: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    port: { type: 'string' },              // chỉ bản web; app luôn nạp 8790
    'no-open': { type: 'boolean', default: false },
  },
});
const dry = opt['dry-run'];
if (opt.port && opt.mode === 'app') fail('--port chỉ dùng cho bản web (app luôn nạp cổng 8790).');
if (opt.port !== undefined && !(/^\d+$/.test(opt.port) && +opt.port >= 1 && +opt.port <= 65535)) fail('--port phải là số từ 1 đến 65535.');
const APP_PORT = 8790; // app macOS nạp cố định http://127.0.0.1:8790
const urlOf = (port) => `http://127.0.0.1:${port}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 'dashboard' | 'other' (cổng bị chương trình khác giữ) | 'none'
async function probe(port) {
  try {
    const html = await (await fetch(urlOf(port), { signal: AbortSignal.timeout(2000) })).text();
    return html.includes('<title>AdsPower Dashboard</title>') ? 'dashboard' : 'other';
  } catch {
    // Không trả lời HTTP: cổng vẫn có thể bị giữ bởi thứ không phải web.
    return new Promise((resolve) => {
      const sock = net.connect({ host: '127.0.0.1', port }, () => { sock.destroy(); resolve('other'); });
      sock.on('error', () => resolve('none'));
      sock.setTimeout(1000, () => { sock.destroy(); resolve('other'); });
    });
  }
}

function step(msg) { console.log(`• ${msg}`); }
function fail(msg) { console.error(`✗ ${msg}`); process.exit(1); }
function run(cmd, args, o = {}) {
  step([cmd, ...args].join(' '));
  if (dry) return { status: 0 };
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...o });
  if (r.status !== 0 && !o.allowFail) fail(`Lỗi khi chạy: ${cmd}`);
  return r;
}
const has = (cmd) => spawnSync(isMac ? 'which' : 'where', [cmd], { stdio: 'ignore' }).status === 0;
// Cùng cách tìm CLI với src/browser/adspower/config.js: ADS_CLI_PATH, rồi thư mục npm toàn máy.
function hasAdsCli() {
  if (process.env.ADS_CLI_PATH) return fs.existsSync(process.env.ADS_CLI_PATH);
  const r = spawnSync('npm', ['root', '-g'], { encoding: 'utf8', shell: process.platform === 'win32' });
  const root = (r.stdout || '').trim();
  return !!root && fs.existsSync(path.join(root, 'adspower-browser', 'cli', 'index.js'));
}

// Đọc từng dòng qua iterator (rl.question làm rơi dòng khi stdin là pipe).
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
const lines = rl[Symbol.asyncIterator]();
async function ask(q, choices, fallback) {
  for (;;) {
    process.stdout.write(q);
    const { value, done } = await lines.next();
    if (done) {
      if (fallback !== undefined) { console.log(''); return fallback; }
      fail('Không có câu trả lời.');
    }
    const a = value.trim().toLowerCase();
    if (!process.stdin.isTTY) console.log(a);
    if (Object.hasOwn(choices, a)) return choices[a];
    console.log(`Gõ ${Object.keys(choices).filter((k) => k.length === 1).join(' hoặc ')}.`);
  }
}

// ── Kiểm môi trường ─────────────────────────────────────────────
const major = Number(process.versions.node.split('.')[0]);
if (major < 24) fail(`Cần Node 24 trở lên (đang có ${process.versions.node}).`);

let mode = opt.mode;
if (mode && !['app', 'web'].includes(mode)) fail('--mode chỉ nhận app hoặc web.');
if (mode === 'app' && !isMac) fail('App chỉ có trên macOS. Dùng --mode web.');
if (!mode) {
  if (isMac) {
    console.log('\nBạn muốn dùng AdsPower Auto thế nào?');
    console.log('  1  Cài app — cửa sổ riêng trên macOS, dashboard tự chạy nền');
    console.log('  2  Chạy web — mở dashboard trong trình duyệt, tắt khi đóng cửa sổ dòng lệnh');
    mode = await ask('Chọn 1 hoặc 2: ', { 1: 'app', 2: 'web', app: 'app', web: 'web' });
  } else {
    console.log('App chỉ có trên macOS: chạy bản web.');
    mode = 'web';
  }
}

if (mode === 'app' && opt.port) fail('--port chỉ dùng cho bản web (app luôn nạp cổng 8790).');

// .env: cần cổng và key AdsPower
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
else {
  step('Tạo .env từ .env.example (điền ADS_API_KEY sau)');
  const example = path.join(ROOT, '.env.example');
  if (!fs.existsSync(example)) fail('Thiếu .env.example: source tải về chưa đủ.');
  if (!dry) fs.copyFileSync(example, envFile);
}
if (!hasAdsCli()) {
  console.log('Chưa có CLI `ads` (gói adspower-browser): các lệnh AdsPower sẽ không chạy.');
  const yes = await ask('Cài bằng `npm install -g adspower-browser`? (c/k): ', { c: true, k: false, y: true, n: false }, false);
  if (yes) {
    const r = run('npm', ['install', '-g', 'adspower-browser'], { shell: process.platform === 'win32', allowFail: true });
    if (r.status !== 0) console.log('Chưa cài được `ads`: tự chạy lại lệnh trên (có thể cần quyền ghi thư mục npm toàn máy). Vẫn cài tiếp.');
  } else {
    console.log('Bỏ qua. Cài sau bằng: npm install -g adspower-browser');
  }
}
const askOnce = (q) => ask(q, { c: true, k: false, y: true, n: false }, false);

// ── App ─────────────────────────────────────────────────────────
if (mode === 'app') {
  if (!has('swiftc')) fail('Cần Command Line Tools: chạy `xcode-select --install` rồi chạy lại.');
  const home = os.homedir();
  const logs = path.join(home, 'Library/Logs/AdsPowerAuto');
  const plistPath = path.join(home, 'Library/LaunchAgents', `${LABEL}.plist`);
  const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(process.execPath)}</string>
    <string>src/ui/server.js</string>
    <string>--port</string>
    <string>${APP_PORT}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xml(ROOT)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xml([...new Set([path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(':'))}</string>
    <key>LANG</key>
    <string>C.UTF-8</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>15</integer>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>${xml(path.join(logs, 'dashboard.out.log'))}</string>
  <key>StandardErrorPath</key>
  <string>${xml(path.join(logs, 'dashboard.err.log'))}</string>
</dict>
</plist>
`;
  const domain = `gui/${process.getuid()}`;
  const loaded = () => spawnSync('launchctl', ['print', `${domain}/${LABEL}`], { stdio: 'ignore' }).status === 0;
  const before = await probe(APP_PORT);
  const same = fs.existsSync(plistPath) && fs.readFileSync(plistPath, 'utf8') === plist;
  if (before === 'other' || (before === 'dashboard' && !loaded())) {
    fail(`Cổng ${APP_PORT} đang bị chương trình khác giữ: tắt nó rồi chạy lại.`);
  }
  if (same && loaded()) {
    step('Dịch vụ nền đã cài, giữ nguyên');
  } else {
  if (loaded()) {
    console.log(`Dịch vụ nền đã có với cấu hình khác: cài lại sẽ khởi động lại dashboard (việc đang chạy sẽ dừng).`);
    const ok = await askOnce('Cài lại? (c/k): ');
    if (!ok) fail('Dừng, không đổi gì.');
  }
  step(`Ghi dịch vụ nền ${plistPath}`);
  if (!dry) {
    fs.mkdirSync(logs, { recursive: true });
    fs.mkdirSync(path.dirname(plistPath), { recursive: true });
    fs.writeFileSync(plistPath, plist);
  }
  if (loaded()) {
    run('launchctl', ['bootout', `${domain}/${LABEL}`], { allowFail: true, stdio: 'ignore' });
    for (let i = 0; i < 40 && !dry && loaded(); i++) await sleep(250); // bootout chạy không đồng bộ
  }
  run('launchctl', ['bootstrap', domain, plistPath]);
  }
  run('bash', [path.join(ROOT, 'scripts/macos/dashboard-app/build.sh')]);
  if (!dry) {
    let up = 'none';
    for (let i = 0; i < 60 && up !== 'dashboard'; i++) { up = await probe(APP_PORT); if (up !== 'dashboard') await sleep(500); }
    if (up !== 'dashboard') console.log(`Dashboard chưa lên sau 30 giây: xem ${path.join(logs, 'dashboard.err.log')}. App sẽ tự nạp khi server lên.`);
  }
  if (!opt['no-open']) run('open', [path.join(home, 'Applications/AdsPower Auto.app')]);
  console.log(`\nXong. Mở app "AdsPower Auto" trong ~/Applications. Dashboard chạy nền ở ${urlOf(APP_PORT)}`);
  console.log(`Gỡ dịch vụ nền: launchctl bootout ${domain}/${LABEL} && rm "${plistPath}"`);
  rl.close();
  process.exit(0);
}
rl.close();

// ── Web ─────────────────────────────────────────────────────────
const PORT = Number(opt.port || APP_PORT);
const URL_WEB = urlOf(PORT);
const openCmd = isMac ? ['open', [URL_WEB]]
  : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', URL_WEB]] : ['xdg-open', [URL_WEB]];
const state = await probe(PORT);
if (state === 'other') fail(`Cổng ${PORT} đang bị chương trình khác giữ: tắt nó hoặc chọn --port khác.`);
if (state === 'dashboard') {
  step(`Dashboard đã chạy ở ${URL_WEB}: chỉ mở trình duyệt`);
  if (!dry && !opt['no-open']) spawn(openCmd[0], openCmd[1], { stdio: 'ignore', detached: true }).unref();
  process.exit(0);
}
step(`node src/ui/server.js --port ${PORT}`);
if (dry) process.exit(0);
const server = spawn(process.execPath, ['src/ui/server.js', '--port', String(PORT)], { cwd: ROOT, stdio: 'inherit' });
let opened = false;
const openBrowser = async () => {
  for (let i = 0; i < 40 && !opened; i++) {
    try {
      await fetch(URL_WEB, { signal: AbortSignal.timeout(2000) });
      opened = true;
      if (!opt['no-open']) spawn(openCmd[0], openCmd[1], { stdio: 'ignore', detached: true }).unref();
      console.log(`\nDashboard: ${URL_WEB}  (Ctrl+C để tắt)`);
    } catch { await new Promise((r) => setTimeout(r, 250)); }
  }
};
openBrowser();
server.on('exit', (code) => process.exit(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.kill(sig));
