// Bring an OPEN profile's browser window to the front (the "show window" button of the dashboard).
// Only CDP browser-level commands: Target.getTargets, Browser.getVersion, Browser.getWindowForTarget,
// Browser.setWindowBounds (only to un-minimise), Target.activateTarget. No tab is created, nothing is
// navigated, no page script runs. A hidden (headless) browser has no window: refused, never converted.
import { execFile } from 'node:child_process';
import { connectCdp } from './cdp.js';
import { browserProcessCommandLine } from '../../platform/index.js';

export class WindowShowError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'WindowShowError';
    this.code = code;
    if (detail) this.detail = detail;
  }
}

const ID_RE = /^[A-Za-z0-9]{1,64}$/;
const BAD_STATES = new Set(['minimized', 'fullscreen', 'hidden']);

/** A short message that carries no ws URL, token or path. */
function safeDetail(err) {
  const text = String(err?.message ?? err ?? '')
    .replace(/wss?:\/\/\S+/gi, '[url]')
    .replace(/(?:[A-Za-z]:\\|\/)[^\s:]*/g, '[path]')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, 120);
}

const failed = (detail) => new WindowShowError('WINDOW_SHOW_FAILED', 'Không đưa được cửa sổ lên.', detail);

function defaultRun(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 3000 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

function withTimeout(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: timed out`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Browser ws of one open profile from get-opened-browser, or null when it is not in the list. */
function findOpen(list, profileId) {
  const entries = Array.isArray(list) ? list : [];
  const entry = entries.find((b) => String(b?.user_id ?? b?.profile_id) === profileId);
  if (!entry) return null;
  const ws = typeof entry.ws === 'string' ? entry.ws : entry.ws?.puppeteer;
  return { entry, ws: typeof ws === 'string' ? ws : null, others: entries.length - 1 };
}

const HEADLESS_RE = /(?:^|\s)--headless(?:=\S*)?(?=\s|$)/;

/** App bundle named by the browser's own command line, or null. */
const bundleOf = (commandLine) => /^(.*?\.app)\/Contents\/MacOS\//.exec(commandLine)?.[1] ?? null;

/**
 * macOS only: the bundle to raise, or null = skip. All must hold: the debug port has exactly one listener pid;
 * exactly one process carries THIS profile's cache/<id>_ path (read here with ps, ids are validated, no shell);
 * the listener is that process or its direct parent / child; the command line names an .app bundle; and the
 * listener's executable lives under <bundle>/Contents/MacOS/.
 */
async function bundleToRaise(profileId, ws, commandLine, run) {
  const port = /:(\d{2,5})\//.exec(ws)?.[1];
  const bundle = bundleOf(commandLine);
  if (!port || !bundle) return null;
  const pids = (await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'])).split(/\s+/).filter(Boolean);
  if (pids.length !== 1 || !/^\d+$/.test(pids[0])) return null;
  const listener = pids[0];

  const mine = (await run('ps', ['-axww', '-o', 'pid=,command=']))
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(.*)$/.exec(l))
    .filter((m) => m && m[2].includes(`cache/${profileId}_`) && !m[2].includes('--type='));
  if (mine.length !== 1) return null;
  const owner = mine[0][1];
  if (owner !== listener) {
    const ppidOf = async (pid) => (await run('ps', ['-p', pid, '-o', 'ppid='])).trim();
    if ((await ppidOf(listener)) !== owner && (await ppidOf(owner)) !== listener) return null;
  }
  const exe = (await run('ps', ['-p', listener, '-o', 'comm='])).trim();
  return exe.startsWith(`${bundle}/Contents/MacOS/`) ? bundle : null;
}

/**
 * @returns {Promise<{shown: true, how: string[]}>}
 * @throws {WindowShowError} .code WINDOW_NOT_OPEN | WINDOW_HIDDEN_MODE | WINDOW_SHOW_FAILED (+ .detail, safe text)
 */
export async function showProfileWindow(
  ads,
  profileId,
  { connect = connectCdp, timeoutMs = 5000, platform = process.platform, run = defaultRun, commandLine = browserProcessCommandLine, account } = {},
) {
  if (typeof profileId !== 'string' || !ID_RE.test(profileId)) {
    throw new WindowShowError('WINDOW_SHOW_FAILED', 'Mã profile không hợp lệ.', 'invalid profile id');
  }

  let open;
  try {
    const data = await ads.call('get-opened-browser', undefined, account ? { account } : undefined);
    open = findOpen(data?.list, profileId);
  } catch (err) {
    throw failed(safeDetail(err));
  }
  if (!open) throw new WindowShowError('WINDOW_NOT_OPEN', 'Profile chưa mở.');
  if (!open.ws) throw failed('no browser address');

  // Hidden = the browser process was started with --headless (any form). Decided before any window command.
  let line;
  try {
    line = await commandLine(profileId);
  } catch {
    line = null;
  }
  if (typeof line !== 'string' || !line) throw new WindowShowError('WINDOW_SHOW_FAILED', 'Không đọc được trạng thái.', 'process state unreadable');
  if (HEADLESS_RE.test(line)) throw new WindowShowError('WINDOW_HIDDEN_MODE', 'Profile mở ở chế độ ẩn: không có cửa sổ để hiện.');

  const how = [];
  let conn = null;
  let abandoned = false;
  const work = (async () => {
    const pending = connect(open.ws, { timeoutMs });
    conn = await pending.then((c) => {
      if (abandoned) c?.close?.();
      return c;
    });
    const version = await conn.send('Browser.getVersion');
    if (/headless/i.test(String(version?.product ?? ''))) {
      throw new WindowShowError('WINDOW_HIDDEN_MODE', 'Profile mở ở chế độ ẩn: không có cửa sổ để hiện.');
    }
    const { targetInfos = [] } = await conn.send('Target.getTargets');
    // Real tabs only (chrome://newtab is fine). The choice is NOT by recency: CDP gives no last-active order,
    // so a tab that is attached is preferred, else the first page.
    const pages = targetInfos.filter((t) => t?.type === 'page' && t.targetId && !/^(devtools|chrome-extension):/i.test(String(t.url ?? '')));
    const target = pages.find((t) => t.attached) ?? pages[0];
    if (!target) throw failed('no page target');

    let win;
    try {
      win = await conn.send('Browser.getWindowForTarget', { targetId: target.targetId });
    } catch {
      throw new WindowShowError('WINDOW_HIDDEN_MODE', 'Profile mở ở chế độ ẩn: không có cửa sổ để hiện.');
    }
    if (!win?.windowId) throw new WindowShowError('WINDOW_HIDDEN_MODE', 'Profile mở ở chế độ ẩn: không có cửa sổ để hiện.');

    if (BAD_STATES.has(win.bounds?.windowState)) {
      await conn.send('Browser.setWindowBounds', { windowId: win.windowId, bounds: { windowState: 'normal' } });
      how.push('unminimize');
    }
    await conn.send('Target.activateTarget', { targetId: target.targetId });
    how.push('activateTarget');
  })();

  try {
    await withTimeout(work, timeoutMs, 'show window');
  } catch (err) {
    abandoned = true;
    if (err instanceof WindowShowError) throw err;
    throw failed(safeDetail(err));
  } finally {
    try {
      conn?.close?.();
    } catch {
      // closing is best effort
    }
  }

  // OS step (macOS only): bring the browser app forward. Skipped unless exactly one browser is open, the
  // listener pid is unique, and its executable sits under <bundle>/Contents/MacOS/ (see bundleToRaise).
  if (platform === 'darwin' && open.others === 0) {
    try {
      const bundle = await bundleToRaise(profileId, open.ws, line, run);
      if (bundle) {
        await run('open', [bundle]); // already running: activates it, never a new instance (no -n)
        how.push('open-app');
      }
    } catch {
      // optional step: the window is already activated inside the browser
    }
  }
  return { shown: true, how };
}
