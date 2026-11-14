// Thin client for the temp-mail API (mail.magicskill.org).
// Config from .env: EMAIL_API_KEY (required), EMAIL_API_BASE (optional).
// Node 24, ESM, no dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_BASE = 'https://mail.magicskill.org/emailservice/api/v1';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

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

  async _req(method, path, body) {
    const url = `${this.base}${path}`;
    const res = await fetch(url, {
      method,
      headers: {
        'Authorization': `Bearer ${this.apiKey}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      const detail = await res.json().catch(() => ({}));
      throw new Error(`Email API ${method} ${path}: ${res.status} ${detail.detail ?? res.statusText}`);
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
}
