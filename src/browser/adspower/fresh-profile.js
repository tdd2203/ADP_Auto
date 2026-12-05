// What AdsPower.deleteFreshProfiles asks of an open and of a record (CLAUDE.md rule 1, first exception).

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const isLocalUrl = (url) => {
  try {
    const { protocol, hostname } = new URL(url);
    return (protocol === 'http:' || protocol === 'https:') && LOCAL_HOSTS.has(hostname);
  } catch {
    return false;
  }
};

/** A launch argument that cannot load an outside page: a switch (or the value of "-AppleLanguages") or a local address. */
function staysLocal(arg) {
  if (typeof arg !== 'string') return false;
  const urls = arg.match(/[a-z][a-z0-9+.-]*:\/\/[^\s"',]*/gi) ?? [];
  if (!urls.every(isLocalUrl)) return false;
  return arg.startsWith('-') || arg.startsWith('(') || isLocalUrl(arg);
}

/**
 * The open options a verify gate may use: AdsPower's IP page, proxy check and last tabs are each asked OFF, and no
 * launch argument names an outside page. What the gate then navigates to over CDP is not seen here.
 */
export function isGateOpen(options) {
  if (!['ip_tab', 'proxy_detection', 'last_opened_tabs'].every((k) => options[k] === '0')) return false;
  const args = options.launch_args;
  return args === undefined || (Array.isArray(args) && args.every(staysLocal));
}

const plain = (v) => String(v ?? '').replace(/\r\n?/g, '\n').trim();
/** Is the remark AdsPower shows (undefined: it shows none) the one the profile was created with? */
export const sameRemark = (shown, created) => shown === undefined || plain(shown) === plain(created);
