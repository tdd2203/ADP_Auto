'use strict';
// Owner 2026-12-08 («nếu 1 email chung gốc domain cho phép nó sử dụng chung proxy, đồng thời cảnh báo nếu chúng sử
// dụng chung IP từ bằng 6 trở lên»): emails under one root domain may share a proxy; 6 or more profiles on one IP warn.
// One file for the page (a classic <script>) and the server (imported for its side effect): both read globalThis.MailRoot.
(function define(scope) {
  // Mailbox providers anyone can sign up at: two of their addresses say nothing about belonging together.
  const PUBLIC = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com',
    'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.net', 'mail.com',
    'yandex.com', 'yandex.ru', 'zoho.com', 'qq.com', '163.com', 'mail.ru']);
  // Second-level labels under a two-letter country code that are not a domain of their own (example.com.vn).
  const SECOND = new Set(['com', 'net', 'org', 'edu', 'gov', 'co', 'ac', 'or', 'ne', 'go', 'int', 'info', 'biz', 'name']);
  /** Profiles on one exit IP from which the page warns. */
  const CROWD = 6;
  /** The root domain of an email (mx.tddat.org and tddat.org: tddat.org), lower case; null for a public provider or no email. */
  function root(email) {
    const text = String(email ?? '').trim().toLowerCase();
    const at = text.lastIndexOf('@');
    if (at < 1) return null;
    const labels = text.slice(at + 1).split('.').filter(Boolean);
    if (labels.length < 2) return null;
    const keep = labels.length >= 3 && labels.at(-1).length === 2 && SECOND.has(labels.at(-2)) ? 3 : 2;
    const domain = labels.slice(-keep).join('.');
    return PUBLIC.has(domain) ? null : domain;
  }
  /** May these two emails share a proxy: same root domain, neither a public provider. */
  const mates = (a, b) => { const r = root(a); return Boolean(r) && r === root(b); };
  scope.MailRoot = Object.freeze({ root, mates, CROWD });
})(globalThis);
