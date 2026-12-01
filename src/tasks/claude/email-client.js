// Thin client for the temp-mail API (mail.magicskill.org).
// Config from .env: EMAIL_API_KEY (required), EMAIL_API_BASE (optional).
// Node 24, ESM, no dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_BASE = 'https://mail.magicskill.org/emailservice/api/v1';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

let envLoaded = false;
function ensureEnv() {
  if (envLoaded) return;
  envLoaded = true;
  const file = path.join(ROOT, '.env');
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

export class EmailClient {
  constructor({ apiKey, base } = {}) {
    ensureEnv();
    this.apiKey = apiKey || process.env.EMAIL_API_KEY;
    this.base = (base || process.env.EMAIL_API_BASE || DEFAULT_BASE).replace(/\/+$/, '');
    if (!this.apiKey) throw new Error('EMAIL_API_KEY is empty. Set it in .env.');
  }

  async _req(method, path, body, { timeoutMs = 30_000 } = {}) {
    const url = `${this.base}${path}`;
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: {
          'Authorization': `Bearer ${this.apiKey}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        // A hung request must not hang the whole login: cap every call.
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw new Error(`Email API ${method} ${path}: timed out after ${timeoutMs}ms`);
      }
      throw err;
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      const d = body?.detail;
      // 422 returns detail as an array (would render "[object Object]"); stringify non-strings.
      const detailText = typeof d === 'string' ? d : d != null ? JSON.stringify(d) : res.statusText;
      const err = new Error(`Email API ${method} ${path}: ${res.status} ${detailText}`);
      err.status = res.status; // lets callers retry only network/5xx, not 4xx
      throw err;
    }
    return res.json();
  }

  /** Available domains for creating mailboxes. */
  domains() { return this._req('GET', '/domains'); }

  /** All mailboxes owned by this key. */
  listMailboxes() { return this._req('GET', '/mailboxes'); }

  /** Create one mailbox. Omit body for random name + rotating domain. */
  createMailbox(opts = {}) { return this._req('POST', '/mailboxes', opts); }

  /** Delete a mailbox by id or email. */
  deleteMailbox(idOrEmail) {
    return this._req('DELETE', `/mailboxes/${encodeURIComponent(idOrEmail)}`);
  }

  /** List messages in a mailbox. */
  getMessages(idOrEmail) {
    return this._req('GET', `/mailboxes/${encodeURIComponent(idOrEmail)}/messages`);
  }

  /** Full content (text + HTML) of one message. */
  getMessage(idOrEmail, uid) {
    return this._req('GET', `/mailboxes/${encodeURIComponent(idOrEmail)}/messages/${encodeURIComponent(uid)}`);
  }

  /** Extract OTP code (with optional long-poll). */
  getOtp(idOrEmail, { wait = 0, senderContains } = {}) {
    const params = new URLSearchParams();
    if (wait) params.set('wait', String(wait));
    if (senderContains) params.set('sender_contains', senderContains);
    const qs = params.toString();
    return this._req('GET', `/mailboxes/${encodeURIComponent(idOrEmail)}/otp${qs ? `?${qs}` : ''}`);
  }

  /**
   * Latest message matching the filters, with optional server-side long-poll.
   * Returns { email, found, server_time, message } where message is
   *   { uid, sender, subject, received_iso, body_text, body_html, otp_code, login_url, links: [{ url, host }] }
   * or null when nothing matches.
   * @param {string|number} idOrEmail        mailbox id or address
   * @param {object} [opts]
   * @param {string|Date} [opts.since]        only messages newer than this (ISO-8601 or Unix epoch)
   * @param {string} [opts.senderContains]    sender_contains filter
   * @param {string} [opts.linkHost]          link_host filter (a link whose host matches)
   * @param {string} [opts.linkPath]          link_path filter (a link whose path matches)
   * @param {number} [opts.wait]              long-poll seconds (0-180): server holds until a match arrives
   */
  latestMessage(idOrEmail, { since, senderContains, linkHost, linkPath, wait } = {}) {
    const waitSec = Math.max(0, Math.min(Math.floor(Number(wait) || 0), 180)); // integer; server caps at 180 (422 on >180 or fractional)
    const params = new URLSearchParams();
    if (since != null) params.set('since', since instanceof Date ? since.toISOString() : String(since));
    if (senderContains) params.set('sender_contains', senderContains);
    if (linkHost) params.set('link_host', linkHost);
    if (linkPath) params.set('link_path', linkPath);
    if (waitSec) params.set('wait', String(waitSec));
    const qs = params.toString();
    return this._req(
      'GET',
      `/mailboxes/${encodeURIComponent(idOrEmail)}/messages/latest${qs ? `?${qs}` : ''}`,
      undefined,
      { timeoutMs: (waitSec + 15) * 1000 }, // HTTP timeout outlives the server-side hold
    );
  }
}
