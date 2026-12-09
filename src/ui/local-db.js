// The dashboard's local read cache and index: ONE SQLite file (node:sqlite, built in; no dependency) at data/ui/dashboard.sqlite.
// Owner 2026-12-05 (after "mỗi lần F5 nó lấy toàn bộ danh sách email à?"): the page is answered from here at once and the
// backends (AdsPower, the email system) are read in the background. It is a CACHE, never a source of truth: the JSON files
// other code owns (data/proxy-meta.json, proxy-country.json, the kernel ledger, bundles, the trashed-profile book) stay as
// they are, and every action (create, assign, delete, change proxy) reads the backend again at action time.
//   tables   sources (when each backend read ended, ok or the error)   profiles / groups (the table's rows)
//            proxies (public columns: NO password)   bin_profiles (AdsPower's recycle bin: five columns)
//            mailboxes (NO public_url)   mail_domains   kv (whole views with no natural rows: vault, countries, tags)
//   each row also keeps `data`: the public shape the route sends (already through the same masking), so a read is one SELECT.
//   a source is written in ONE transaction (upsert what is present, delete what is not): a reader never sees half of it.
// Every string goes through the wire's own mask (error-reply.js scrub: shapes AND every secret value the server has learned)
// BEFORE it is written, so a password typed in a remark, a name, a note, a tag or a group never reaches the file.
// The three files (.sqlite, -wal, -shm) are 0600 from their creation and the folder 0700.
// Never stored: proxy passwords, proxy_url, API keys, cookies, tokens, mailbox public_url (refused by assertPublic below).
// A file that cannot be read, is corrupt or is from a newer version is renamed aside and rebuilt: never a crash.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { scrub } from './error-reply.js';

export const SCHEMA_VERSION = 1;

/** Key names that may never reach the file (checked on every key of everything written). */
const SECRET_KEY = /^(.*pass(word|wd)?|proxy_?url|.*api_?key|cookies?|.*token|public_?url|secret|authorization)$/i;

/** Throws when `value` has a key that names a secret (at any depth). */
export function assertPublic(value, where = 'value') {
  const walk = (v, trail) => {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${trail}[${i}]`));
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (SECRET_KEY.test(k)) throw Object.assign(new Error(`not stored: ${where} has a key that names a secret (${k})`), { code: 'LOCAL_DB_SECRET' });
        walk(x, `${trail}.${k}`);
      }
    }
  };
  walk(value, where);
}

const MIGRATIONS = [
  // 1
  `CREATE TABLE sources (name TEXT PRIMARY KEY, fetched_at INTEGER, ok INTEGER NOT NULL DEFAULT 0, last_error TEXT, last_error_at INTEGER, version TEXT);
   CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL);
   CREATE TABLE groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, pos INTEGER NOT NULL);
   CREATE TABLE profiles (id TEXT PRIMARY KEY, no TEXT, name TEXT, group_id TEXT, group_name TEXT, email TEXT, proxy_host TEXT, proxy_port TEXT, last_open INTEGER, is_open INTEGER, score INTEGER, pos INTEGER NOT NULL, data TEXT NOT NULL);
   CREATE INDEX profiles_group ON profiles(group_id);
   CREATE INDEX profiles_email ON profiles(email);
   CREATE INDEX profiles_proxy ON profiles(proxy_host, proxy_port);
   CREATE TABLE proxies (id TEXT PRIMARY KEY, name TEXT, type TEXT, host TEXT, port TEXT, user TEXT, exit_ip TEXT, country TEXT, tags TEXT, note TEXT, health TEXT, used_by INTEGER, is_test INTEGER, measured_at INTEGER, pos INTEGER NOT NULL, data TEXT NOT NULL);
   CREATE INDEX proxies_addr ON proxies(host, port);
   CREATE INDEX proxies_country ON proxies(country);
   CREATE TABLE proxy_health (id TEXT PRIMARY KEY, host TEXT, port TEXT, kind TEXT NOT NULL, checked_at INTEGER NOT NULL);
   CREATE TABLE bin_profiles (id TEXT PRIMARY KEY, no TEXT, name TEXT, group_name TEXT, delete_time INTEGER);
   CREATE TABLE mailboxes (email TEXT PRIMARY KEY, tag TEXT, category TEXT, expires_at INTEGER, suspended INTEGER, last_message_at INTEGER, note TEXT, pos INTEGER NOT NULL);
   CREATE INDEX mailboxes_tag ON mailboxes(tag);
   CREATE TABLE mail_domains (name TEXT PRIMARY KEY, root TEXT, warn INTEGER, pos INTEGER NOT NULL);
   CREATE INDEX mail_domains_root ON mail_domains(root);`,
];

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

function moveAside(file) {
  for (const ext of ['', '-wal', '-shm']) {
    try {
      if (fs.existsSync(file + ext)) fs.renameSync(file + ext, `${file}${ext}.bad-${stamp()}`);
    } catch {
      try { fs.rmSync(file + ext, { force: true }); } catch { /* left; the next open tries again */ }
    }
  }
}

const FILES = ['', '-wal', '-shm'];
/** Folder 0700 and every existing database file 0600 (a volume without modes is left as it is). */
function lockFiles(file) {
  if (file === ':memory:') return;
  try { fs.chmodSync(path.dirname(file), 0o700); } catch { /* a volume without modes */ }
  for (const ext of FILES) {
    try { fs.chmodSync(file + ext, 0o600); } catch { /* not there (yet) */ }
  }
}

function openFile(file) {
  if (file !== ':memory:') {
    // Created 0600 before SQLite opens them: SQLite gives -wal and -shm the mode of the main file, and the umask covers the rest.
    const before = process.umask(0o077);
    try {
      for (const ext of FILES) fs.closeSync(fs.openSync(file + ext, 'a', 0o600));
    } finally {
      process.umask(before);
    }
  }
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=250');
    db.exec('PRAGMA journal_mode=WAL');
    db.exec('PRAGMA synchronous=NORMAL');
    db.exec('PRAGMA foreign_keys=ON');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version > SCHEMA_VERSION) throw Object.assign(new Error(`database is version ${version}, this server knows ${SCHEMA_VERSION}`), { code: 'LOCAL_DB_NEWER' });
    db.prepare('SELECT count(*) AS n FROM sqlite_master').get(); // reading the file proves it is a database
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('quick_check failed');
    for (let v = version; v < SCHEMA_VERSION; v++) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(MIGRATIONS[v]);
        db.exec(`PRAGMA user_version=${v + 1}`);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
    return db;
  } catch (err) {
    try { db.close(); } catch { /* closed */ }
    throw err;
  }
}

/**
 * @param {{file:string, now?:()=>number, log?:(s:string)=>void}} o  file ':memory:' is allowed (tests)
 */
export function openLocalDb({ file, now = Date.now, log = (s) => console.error(s) }) {
  let movedAside = false;
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    lockFiles(file); // a folder that already existed is forced to 0700 too
  }
  let db;
  try {
    db = openFile(file);
  } catch (err) {
    if (file === ':memory:') throw err;
    log(`[ui] dashboard.sqlite không đọc được (${String(err.message).slice(0, 120)}): đổi tên và dựng lại`);
    moveAside(file);
    movedAside = true;
    db = openFile(file);
  }
  lockFiles(file);

  const q = (sql) => db.prepare(sql);
  const st = {
    srcGet: q('SELECT name, fetched_at, ok, last_error, last_error_at, version FROM sources WHERE name = ?'),
    srcOk: q('INSERT INTO sources (name, fetched_at, ok, last_error, last_error_at, version) VALUES (?, ?, 1, NULL, NULL, ?) ON CONFLICT(name) DO UPDATE SET fetched_at = excluded.fetched_at, ok = 1, last_error = NULL, last_error_at = NULL, version = excluded.version'),
    srcFail: q('INSERT INTO sources (name, fetched_at, ok, last_error, last_error_at) VALUES (?, NULL, 0, ?, ?) ON CONFLICT(name) DO UPDATE SET ok = 0, last_error = excluded.last_error, last_error_at = excluded.last_error_at'),
    kvGet: q('SELECT value, at FROM kv WHERE key = ?'),
    kvSet: q('INSERT INTO kv (key, value, at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, at = excluded.at'),
    groupsAll: q('SELECT id, name FROM groups ORDER BY pos'),
    groupsClear: q('DELETE FROM groups'),
    groupsIns: q('INSERT INTO groups (id, name, pos) VALUES (?, ?, ?)'),
    profAll: q('SELECT data FROM profiles ORDER BY pos'),
    profIds: q('SELECT id FROM profiles'),
    profDel: q('DELETE FROM profiles WHERE id = ?'),
    profUp: q(`INSERT INTO profiles (id, no, name, group_id, group_name, email, proxy_host, proxy_port, last_open, is_open, score, pos, data)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET no = excluded.no, name = excluded.name, group_id = excluded.group_id, group_name = excluded.group_name, email = excluded.email,
      proxy_host = excluded.proxy_host, proxy_port = excluded.proxy_port, last_open = excluded.last_open, is_open = excluded.is_open, score = excluded.score, pos = excluded.pos, data = excluded.data`),
    pxAll: q('SELECT data FROM proxies ORDER BY pos'),
    pxIds: q('SELECT id FROM proxies'),
    pxDel: q('DELETE FROM proxies WHERE id = ?'),
    pxUp: q(`INSERT INTO proxies (id, name, type, host, port, user, exit_ip, country, tags, note, health, used_by, is_test, measured_at, pos, data)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, type = excluded.type, host = excluded.host, port = excluded.port, user = excluded.user,
      exit_ip = excluded.exit_ip, country = excluded.country, tags = excluded.tags, note = excluded.note, health = excluded.health, used_by = excluded.used_by, is_test = excluded.is_test,
      measured_at = excluded.measured_at, pos = excluded.pos, data = excluded.data`),
    hSet: q('INSERT INTO proxy_health (id, host, port, kind, checked_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET host = excluded.host, port = excluded.port, kind = excluded.kind, checked_at = excluded.checked_at'),
    hAll: q('SELECT id, host, port, kind, checked_at FROM proxy_health'),
    hDel: q('DELETE FROM proxy_health WHERE id = ?'),
    binAll: q('SELECT id, no, name, group_name, delete_time FROM bin_profiles ORDER BY delete_time DESC'),
    binIds: q('SELECT id FROM bin_profiles'),
    binDel: q('DELETE FROM bin_profiles WHERE id = ?'),
    binUp: q('INSERT INTO bin_profiles (id, no, name, group_name, delete_time) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET no = excluded.no, name = excluded.name, group_name = excluded.group_name, delete_time = excluded.delete_time'),
    mbAll: q('SELECT email, tag, category, expires_at, suspended, last_message_at, note FROM mailboxes ORDER BY pos'),
    mbIds: q('SELECT email FROM mailboxes'),
    mbDel: q('DELETE FROM mailboxes WHERE email = ?'),
    mbUp: q(`INSERT INTO mailboxes (email, tag, category, expires_at, suspended, last_message_at, note, pos) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET tag = excluded.tag, category = excluded.category, expires_at = excluded.expires_at, suspended = excluded.suspended, last_message_at = excluded.last_message_at, note = excluded.note, pos = excluded.pos`),
    dmAll: q('SELECT name, root, warn FROM mail_domains ORDER BY pos'),
    dmClear: q('DELETE FROM mail_domains'),
    dmIns: q('INSERT INTO mail_domains (name, root, warn, pos) VALUES (?, ?, ?, ?)'),
  };

  let depth = 0;
  /** fn runs inside one transaction; a throw rolls it back. Nested calls join the outer one. */
  function transaction(fn) {
    if (depth) return fn();
    db.exec('BEGIN IMMEDIATE');
    depth = 1;
    try {
      const out = fn();
      db.exec('COMMIT');
      lockFiles(file); // the -wal may have been made by this write
      return out;
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* already closed */ }
      throw err;
    } finally {
      depth = 0;
    }
  }
  const num = (x) => (Number.isFinite(Number(x)) && x !== null && x !== '' && x !== undefined ? Number(x) : null);
  const txt = (x) => (x === null || x === undefined ? null : String(x));
  const bool = (x) => (x ? 1 : 0);
  /** Upsert `rows` (each with a key) and delete the rows of that table that are not in them. */
  const mirror = (existing, del, rows, key, up) => {
    const keep = new Set(rows.map(key));
    for (const id of existing()) if (!keep.has(id)) del.run(id);
    rows.forEach((r, i) => up(r, i));
  };
  const ids = (stmt, col = 'id') => () => stmt.all().map((r) => r[col]);

  const api = {
    file,
    movedAside,
    get version() { return db.prepare('PRAGMA user_version').get().user_version; },
    transaction,
    /** Folds the log into the main file (the files stay 0600). */
    checkpoint() { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); lockFiles(file); },
    close() { try { db.close(); } catch { /* closed */ } },

    /** { name, fetchedAt, ok, lastError, lastErrorAt } or null when that source was never read. */
    source(name) {
      const r = st.srcGet.get(name);
      return r ? { name, fetchedAt: r.fetched_at, ok: Boolean(r.ok), lastError: r.last_error, lastErrorAt: r.last_error_at, version: r.version } : null;
    },
    markOk(name, version = null, at = now()) { st.srcOk.run(name, at, version); },
    markFail(name, message, at = now()) { st.srcFail.run(name, scrub(String(message ?? '')).slice(0, 200), at); },

    kvGet(key) {
      const r = st.kvGet.get(key);
      return r ? { value: JSON.parse(r.value), at: r.at } : null;
    },
    kvSet(key, value, at = now()) {
      value = scrub(value);
      assertPublic(value, key);
      st.kvSet.run(key, JSON.stringify(value), at);
    },

    /** profiles: the public rows the table shows (the snapshot's `profiles`); groups: [{id, name}]. */
    syncProfiles(profiles, groups, at = now()) {
      profiles = scrub(profiles);
      groups = scrub(groups);
      assertPublic(profiles, 'profiles');
      assertPublic(groups, 'groups');
      transaction(() => {
        st.groupsClear.run();
        groups.forEach((g, i) => st.groupsIns.run(String(g.id), String(g.name ?? ''), i));
        mirror(ids(st.profIds), st.profDel, profiles, (p) => String(p.id), (p, i) => st.profUp.run(
          String(p.id), txt(p.no), txt(p.name), txt(p.groupId), txt(p.groupName), txt(p.email), txt(p.proxy?.host), txt(p.proxy?.port), num(p.lastOpen), bool(p.open), num(p.score?.value ?? p.score), i, JSON.stringify(p)));
        api.markOk('profiles', null, at);
      });
    },
    readProfiles() {
      const src = api.source('profiles');
      if (!src?.fetchedAt) return null;
      return { profiles: st.profAll.all().map((r) => JSON.parse(r.data)), groups: st.groupsAll.all().map((g) => ({ id: g.id, name: g.name })), at: src.fetchedAt };
    },

    /** list: the proxy book's public rows (publicProxy: no password). */
    syncProxies(list, at = now()) {
      list = scrub(list);
      assertPublic(list, 'proxies');
      transaction(() => {
        for (const h of st.hAll.all()) if (!list.some((p) => String(p.proxyId) === h.id)) st.hDel.run(h.id); // a proxy that is gone takes its test with it
        mirror(ids(st.pxIds), st.pxDel, list, (p) => String(p.proxyId), (p, i) => st.pxUp.run(
          String(p.proxyId), txt(p.name), txt(p.type), txt(p.host), txt(p.port), txt(p.user), txt(p.exitIp), txt(p.country), JSON.stringify(p.tags ?? []), txt(p.note), txt(p.reach), num(p.usedBy), bool(p.test), at, i, JSON.stringify(p)));
      });
    },
    /** The last connection test of a proxy ('ok' | 'lost' | 'auth' | 'unknown') and when it was made. */
    setHealth(id, host, port, kind, at = now()) { st.hSet.run(String(id), txt(host), txt(port), String(kind), Number(at)); },
    readHealth() { return st.hAll.all().map((r) => ({ id: r.id, host: r.host, port: r.port, kind: r.kind, at: r.checked_at })); },
    readProxies() {
      return st.pxAll.all().map((r) => JSON.parse(r.data));
    },

    /** The recycle bin, five columns of each (never AdsPower's whole row: it holds the proxy login). */
    syncBin(items, at = now()) {
      items = scrub(items);
      transaction(() => {
        const rows = items.map((x) => ({ id: String(x.profile_id ?? x.id), no: txt(x.profile_no ?? x.no), name: txt(x.name), group: txt(x.group_name ?? x.groupName), del: num(x.delete_time) }));
        mirror(ids(st.binIds), st.binDel, rows, (r) => r.id, (r) => st.binUp.run(r.id, r.no, r.name, r.group, r.del));
        api.markOk('bin', null, at);
      });
    },
    readBin() {
      return st.binAll.all().map((r) => ({ id: r.id, no: r.no, name: r.name, groupName: r.group_name, deleteTime: r.delete_time }));
    },

    /** The shape settings.js mailboxes() returns (email, expiresAt, suspended, lastMessageAt, tag, category, note). */
    syncMailboxes(list, at = now()) {
      list = scrub(list);
      assertPublic(list, 'mailboxes');
      transaction(() => {
        mirror(ids(st.mbIds, 'email'), st.mbDel, list, (m) => m.email, (m, i) => st.mbUp.run(
          m.email, txt(m.tag), txt(m.category), num(m.expiresAt), bool(m.suspended), num(m.lastMessageAt), txt(m.note), i));
        api.markOk('mailboxes', null, at);
      });
    },
    readMailboxes() {
      if (!api.source('mailboxes')?.fetchedAt) return null;
      return st.mbAll.all().map((r) => ({ email: r.email, expiresAt: r.expires_at, suspended: Boolean(r.suspended), lastMessageAt: r.last_message_at, tag: r.tag ?? '', category: r.category ?? '', note: r.note ?? '' }));
    },

    /** view: domainView() = { roots: [{ name, warn, subs: [] }] }. */
    syncDomains(view, at = now()) {
      view = scrub(view);
      transaction(() => {
        st.dmClear.run();
        let pos = 0;
        for (const r of view.roots) {
          st.dmIns.run(r.name, null, bool(r.warn), pos++);
          for (const s of r.subs) st.dmIns.run(s, r.name, 0, pos++);
        }
        api.markOk('mail-domains', null, at);
      });
    },
    readDomains() {
      if (!api.source('mail-domains')?.fetchedAt) return null;
      const rows = st.dmAll.all();
      return { roots: rows.filter((r) => !r.root).map((r) => ({ name: r.name, warn: Boolean(r.warn), subs: rows.filter((s) => s.root === r.name).map((s) => s.name) })) };
    },

    /** Every table as plain rows (tests scan this for secrets). */
    dump() {
      const out = {};
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) out[name] = db.prepare(`SELECT * FROM "${name.replace(/"/g, '')}"`).all();
      return out;
    },
    /** Tables and columns (for the README and the report). */
    schema() {
      const out = {};
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) out[name] = db.prepare(`PRAGMA table_info("${name.replace(/"/g, '')}")`).all().map((c) => c.name);
      return out;
    },
  };
  return api;
}
