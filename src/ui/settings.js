// Dashboard settings that live outside data/ui/accounts.json.
// The temp-mail API key goes into .env as EMAIL_API_KEY (CLAUDE.md: keys live only in .env), after
// a test call proves it works. It is never sent back to the page.
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../browser/adspower/index.js';
import { EmailClient } from '../tasks/claude/email-client.js';
import { HttpError } from './jobs.js';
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
    throw new HttpError(400, `Key không dùng được: ${err.message}`);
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
  const arr = r?.mailboxes ?? (Array.isArray(r) ? r : []);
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

export function settingsView(store) {
  return { proxyLimit: store.settings.proxyLimit, mail: { configured: Boolean(process.env.EMAIL_API_KEY), ...mailStatus() } };
}
