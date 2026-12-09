// The slow reads the pages wait for, as sources over the local database (local-db.js): each answers from its last copy at
// once (memory, else the database file, so also right after a restart), renews it in the background (one build at a time,
// swr-cache.js; AdsPower's 1 list request a second is not loosened), and says how old and how healthy it is.
//   vault      the built vault view (`kv`; its recycle-bin rows also go to `bin_profiles`)
//   mailboxes  the email system's mailbox list (`mailboxes`, no public_url)      domains  its domains (`mail_domains`)
// The proxy list and the countries are sources of the same kind inside proxy-book-ui.js and new-profile-config.js (they take
// the same `db`). The profile rows come from the monitor (monitor.fromDisk / onProfilesRead).
// NOT cached here, on purpose: every action (create, assign, delete, change proxy, copy / paste of proxy lines) reads AdsPower
// and the proxy book again when it runs; routes /api/proxy-book/lines and /accounts never touch the database.
import { createSwr } from './swr-cache.js';
import { BIN_TTL_MS } from './vault.js';

export const STALE_MS = { vault: 60_000, mailboxes: 180_000, domains: 600_000 };

/**
 * @param {object} d
 * @param {ReturnType<import('./local-db.js').openLocalDb>} d.db
 * @param {() => Promise<object>} d.buildVault
 * @param {{mailboxes:Function, mailDomains:Function}} d.mail  settings.js
 * @param {(a:{bin:object[]}) => void} [d.onBin]
 */
export function createDataSources({ db, buildVault, mail, now = Date.now, retryMs = 3000, stale = STALE_MS, log = (s) => console.error(s) }) {
  const guard = (what, fn) => {
    try {
      fn();
    } catch (err) {
      log(`[ui] bộ nhớ cục bộ (${what}): ${String(err.message).slice(0, 120)}`);
    }
  };
  function make(name, build, { staleMs, load, save }) {
    let seed = null;
    guard(`${name}: đọc`, () => {
      const value = load();
      const at = db.source(name)?.fetchedAt;
      if (value !== null && value !== undefined && at) seed = { value, at };
    });
    const swr = createSwr(build, {
      staleMs, retryMs, now, seed,
      onBuilt: (value, at) => guard(`${name}: ghi`, () => { save(value, at); db.markOk(name, null, at); }),
      onFailed: (err) => guard(`${name}: lỗi`, () => db.markFail(name, err?.code ?? err?.name ?? 'error')),
    });
    return {
      name,
      swr,
      /** { value, stale, age, error }: the copy at once; the first time (no copy anywhere) the read itself. fresh: built after now. */
      async read({ fresh = false } = {}) {
        if (fresh) {
          swr.invalidate();
          swr.retryNow();
          return { value: await swr.fresh(), stale: false, age: 0, error: false };
        }
        const peeked = swr.peek();
        if (!peeked) {
          const r = await swr.serve();
          return { value: r.value, stale: false, age: 0, error: false };
        }
        return { value: peeked.value, stale: peeked.stale, age: peeked.age, error: Boolean(swr.error) };
      },
      invalidate() { swr.invalidate(); },
      /** Starts the renewal when the copy is old (or there is none); never waits. */
      touch() { swr.peek(); },
    };
  }

  const sources = {
    // The bin rows are dated by the start of the build less BIN_TTL_MS (the oldest reading recycleBinCached may hand it),
    // never by when they were written: what they say is at least that old (server.js keptBin trusts that date).
    vault: make('vault', () => {
      const started = now();
      return buildVault({ observe: ({ bin }) => guard('bin', () => db.syncBin(bin, started - BIN_TTL_MS)) });
    }, {
      staleMs: stale.vault,
      load: () => db.kvGet('vault')?.value ?? null,
      save: (v, at) => db.kvSet('vault', v, at),
    }),
    mailboxes: make('mailboxes', () => mail.mailboxes({ fresh: true }), {
      staleMs: stale.mailboxes,
      load: () => db.readMailboxes(),
      save: (list) => { if (list) db.syncMailboxes(list); },
    }),
    domains: make('mail-domains', () => mail.mailDomains({ fresh: true }), {
      staleMs: stale.domains,
      load: () => db.readDomains(),
      save: (view) => { if (view) db.syncDomains(view); },
    }),
  };

  return {
    ...sources,
    all: Object.values(sources),
    /** A write happened (any POST of the dashboard): what it can change is old from now on, and renewed in the background. */
    invalidate({ mail: withMail = false } = {}) {
      sources.vault.invalidate();
      if (withMail) {
        sources.mailboxes.invalidate();
        sources.domains.invalidate();
      }
    },
    /** At start and every few minutes while a page is open: renew whatever is old. */
    touchAll() {
      for (const s of Object.values(sources)) s.touch();
    },
  };
}
