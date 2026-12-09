// Dashboard settings that live outside data/ui/accounts.json.
// The temp-mail API key goes into .env as EMAIL_API_KEY (CLAUDE.md: keys live only in .env), after
// a test call proves it works. It is never sent back to the page.
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../browser/adspower/index.js';
import { EmailClient } from '../tasks/claude/email-client.js';
import { HttpError } from './jobs.js';
import { safeText } from './error-reply.js';
import { resetMailClient, getMailClient, mailStatus } from './login-runner.js';
import { EMAIL_RE } from './accounts.js';

const ENV_FILE = path.join(PROJECT_ROOT, '.env');

function writeEnvVar(name, value) {
  let text = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8') : '';
  const line = `${name}=${value}`;
  const re = new RegExp(`^${name}=.*$`, 'm');
  if (re.test(text)) text = text.replace(re, () => line);
  else text = `${text}${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`;
  fs.writeFileSync(ENV_FILE, text, 'utf8');
}

/** Test the key against the mail API, then save it to .env and use it from now on. */
export async function setEmailApiKey(key) {
  key = String(key ?? '').trim();
  if (!/^\S{8,500}$/.test(key)) throw new HttpError(400, 'API key không hợp lệ (8-500 ký tự, không có khoảng trắng)');
  let domains;
  try {
    domains = (await new EmailClient({ apiKey: key }).domains())?.domains ?? [];
  } catch (err) {
    throw new HttpError(400, `Key không dùng được: ${safeText(err.message, { secrets: [key] })}`);
  }
  writeEnvVar('EMAIL_API_KEY', key);
  process.env.EMAIL_API_KEY = key;
  resetMailClient();
  return { domains: domains.length };
}

// ---- mailboxes ----------------------------------------------------------------------------

let cache = { at: 0, list: null };

/** Mailboxes of the configured key (cached 60 s), or null when there is no key. Never public_url. */
export async function mailboxes({ fresh = false } = {}) {
  const mail = getMailClient();
  if (!mail) return null;
  if (!fresh && cache.list && Date.now() - cache.at < 60_000) return cache.list;
  const r = await mail.listMailboxes();
  // A 200 that is not a list is an error, never an empty list: the copy already stored must stay.
  const arr = Array.isArray(r?.mailboxes) ? r.mailboxes : Array.isArray(r) ? r : null;
  if (!arr) {
    console.error('[ui] hộp thư email: câu trả lời không đúng dạng');
    throw new HttpError(502, 'Chưa đọc được hộp thư');
  }
  cache = {
    at: Date.now(),
    list: arr
      .map((m) => ({
        email: String(m.email ?? '').toLowerCase(),
        expiresAt: m.expires_at ? Date.parse(m.expires_at) || null : null,
        suspended: Boolean(m.suspended),
        lastMessageAt: m.last_message_at ? Date.parse(m.last_message_at) || null : null,
        tag: m.tag ?? '',
        category: m.category ?? '',
        note: m.note ?? '',
      }))
      .filter((m) => EMAIL_RE.test(m.email)),
  };
  return cache.list;
}

/**
 * The page that reads one mailbox (owner 2026-12-06 and 2026-12-07: every profile created with an email gets it as a
 * start page). It is the email system's share link (anyone holding it reads the mail), from POST /export/adspower, which
 * makes the link once and returns the same one after. Never logged, shown or stored here: the caller puts it in the
 * profile's AdsPower tabs only. null: no key, or the email system does not know the address.
 * @param {string} email
 * @returns {Promise<string|null>}
 */
export async function mailReadLink(email, { mail = getMailClient() } = {}) {
  if (!mail || !EMAIL_RE.test(String(email ?? ''))) return null;
  const r = await mail._req('POST', '/export/adspower', { emails: [String(email).toLowerCase()], format: 'json', check_proxy: false });
  const tabs = String(r?.rows?.[0]?.tab ?? '').split(',').map((u) => u.trim());
  const link = tabs.find((u) => {
    try {
      const url = new URL(u);
      return url.protocol === 'https:' && /\/share$/.test(url.pathname) && Boolean(url.searchParams.get('id'));
    } catch {
      return false;
    }
  });
  return link ?? null;
}

// ---- mail domains -------------------------------------------------------------------------

/**
 * The domains of the email system as the hostmail page picks them (owner 2026-12-03: «cho chọn domain như trong dự án
 * hostmail»): a root is a domain with no parent in the list; its subdomains are those with a letters-only label.
 * warn: the email system flags the domain (still usable). The flag's text stays here.
 * @param {{domains?:string[], flags?:object}} raw
 * @returns {{roots:{name:string, warn:boolean, subs:string[]}[]}}
 */
export function domainView(raw) {
  const all = [...new Set((raw?.domains ?? []).map((d) => String(d).trim().toLowerCase()).filter((d) => /^[a-z0-9.-]{3,253}$/.test(d)))];
  const roots = all.filter((d) => !all.some((o) => o !== d && d.endsWith(`.${o}`)));
  return {
    roots: roots.sort((a, b) => a.localeCompare(b)).map((name) => ({
      name,
      warn: Boolean(raw?.flags?.[name]),
      subs: all.filter((d) => d !== name && d.endsWith(`.${name}`) && /^[a-z]+$/.test(d.slice(0, -name.length - 1))).sort((a, b) => a.localeCompare(b)),
    })),
  };
}

let domainCache = { at: 0, view: null };

/** Domains of the configured key (cached 5 minutes), or null when there is no key. */
export async function mailDomains({ fresh = false } = {}) {
  const mail = getMailClient();
  if (!mail) return null;
  if (!fresh && domainCache.view && Date.now() - domainCache.at < 300_000) return domainCache.view;
  let raw;
  try {
    raw = await mail.domains();
  } catch (err) {
    console.error(`[ui] tên miền email: ${safeText(err.message).slice(0, 200)}`);
    throw new HttpError(502, 'Chưa đọc được tên miền');
  }
  if (!Array.isArray(raw?.domains)) {
    console.error('[ui] tên miền email: câu trả lời không đúng dạng');
    throw new HttpError(502, 'Chưa đọc được tên miền');
  }
  domainCache = { at: Date.now(), view: domainView(raw) };
  return domainCache.view;
}

/**
 * New mailboxes from the email system, for "Tạo email mới" in the "Tạo profile" dialog (owner 2026-12-03). As the
 * hostmail page does: no domain = the system rotates one; `domain` pins it; `subs` (the subdomains of the chosen root)
 * = one of them at random for each mailbox. localParts[i]: the name before @ ('' = a random one). `tag` is optional.
 * meta: what the answer said of each new mailbox, so the vault needs no second read after they exist.
 * @param {number} n
 * @returns {Promise<{emails:string[], tagIgnored:boolean, meta:object, made:number[]}>} made: which asked position each email is
 */
export async function createMailboxes(n, { tag = '', domain = '', subs = null, localParts = [] } = {}, { mail = getMailClient(), pick = (list) => list[Math.floor(Math.random() * list.length)] } = {}) {
  if (!mail) throw new HttpError(400, 'Chưa có API key email');
  const emails = [];
  const made = [];
  const meta = {};
  let tagIgnored = false;
  try {
    for (let i = 0; i < n; i++) {
      const local = localParts[i] ?? '';
      const at = subs?.length ? pick(subs) : domain;
      const body = {
        ...(local ? { local_part: local } : at ? { random_local_part: true } : {}),
        ...(at ? { domain: at } : {}),
        ...(tag ? { tag } : {}),
      };
      // A refusal of the email system: a short line on the page, its words in the log; what was made is kept and used.
      const r = await mail.createMailbox(body).catch((err) => {
        console.error(`[ui] tạo hộp thư: ${safeText(err.message).slice(0, 200)}`);
        return null;
      });
      if (!r) break;
      const m = r?.mailbox ?? r;
      const email = String(m?.email ?? '').toLowerCase();
      if (!EMAIL_RE.test(email)) break;
      emails.push(email);
      made.push(i);
      meta[email] = { expiresAt: m.expires_at ? Date.parse(m.expires_at) || null : null, tag: m.tag ?? '', category: m.category ?? '' };
      if (tag && m?.tag !== tag) tagIgnored = true;
    }
  } finally {
    cache = { at: 0, list: null };
  }
  if (!emails.length) throw new HttpError(502, 'Không tạo được hộp thư nào');
  return { emails, tagIgnored, meta, made };
}

/** Dashboard language when none is saved (owner 2026-12-08: «để mặc định ngôn ngữ là tiếng anh»). */
export const DEFAULT_LANG = 'en';
/** What goes on <html lang> for a saved choice. */
export const htmlLang = (code) => (code === 'vi' ? 'vi' : code === 'zh' ? 'zh-CN' : 'en');

export function settingsView(store) {
  return { lang: ['vi', 'en', 'zh'].includes(store.settings.lang) ? store.settings.lang : DEFAULT_LANG, proxyLimit: store.settings.proxyLimit ?? 1, proxyShareLimit: store.settings.proxyShareLimit ?? 5, mail: { configured: Boolean(process.env.EMAIL_API_KEY), ...mailStatus() } };
}
