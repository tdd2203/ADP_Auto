// Keeps a picture of AdsPower for the dashboard: API reachable?, profiles, groups, which profiles
// are open. Polls only while at least one page is connected.
//   get-opened-browser: every 8 s (one CLI call)
//   get-browser-list + get-group-list: every 60 s, or on demand (both are 1 request/second endpoints;
//   the wrapper's queue spaces them)
// Only whitelisted, non-secret profile fields leave this module: get-browser-list also returns
// account passwords, 2FA keys and proxy credentials, which the page never receives.
import { maskProxyText, learnSecrets } from './error-reply.js';
import { TEST_PREFIX } from '../browser/adspower/index.js';
import { publicGate } from './new-profile-gate.js';
import { notOpenedYet } from './tool-opens.js';
import { markedUnchecked } from '../browser/adspower/gate-mark.js';
import { latestScores } from './scores.js';
import { EMAIL_RE as EMAIL, savedProxies } from './accounts.js';
import { createProfileOs } from './profile-os.js';

const OPEN_POLL_MS = 8_000;
const DOWN_POLL_MS = 5_000;
const LIST_MAX_AGE_MS = 60_000;

export function publicProfile(p) {
  const px = p.user_proxy_config ?? {};
  const tags = Array.isArray(p.profile_tags) ? p.profile_tags : [];
  return {
    id: String(p.profile_id),
    no: String(p.profile_no ?? ''),
    name: maskProxyText(p.name, [px.proxy_password]),
    remark: maskProxyText(p.remark, [px.proxy_password]), // a proxy line pasted there carries its password
    groupId: String(p.group_id ?? '0'),
    groupName: String(p.group_name ?? ''),
    ip: String(p.ip ?? ''),
    country: String(p.ip_country ?? ''),
    lastOpen: Number(p.last_open_time) || null,
    created: Number(p.created_time) || null,
    proxy: {
      soft: String(px.proxy_soft ?? ''),
      type: String(px.proxy_type ?? ''),
      host: String(px.proxy_host ?? '').split('@').pop(), // never a login typed into the host field
      port: String(px.proxy_port ?? ''),
      auth: Boolean(px.proxy_user),
    },
    tags: tags.map((t) => String(t?.tag_name ?? t?.name ?? t)).filter(Boolean),
    isTest: String(p.name ?? '').startsWith(TEST_PREFIX),
    ...(markedUnchecked(p) ? { remarkLocked: true } : {}), // the gate's mark is a lock: never edited (remark.js)
  };
}

export class Monitor {
  constructor({ ads, hub, state }) {
    this.ads = ads;
    this.hub = hub;
    this.state = state;
    // The system of each profile (profile-os.js): read from its User-Agent in the background; what changes is published and saved.
    this.os = createProfileOs({ ads, state, onChange: () => { this.onOsChange?.(); this.publish(); } });
    this.onOsChange = null; // the server saves the state here
    this.jobs = null; // set by server (circular)
    this.api = { up: null, port: ads.cfg.port, error: null, checkedAt: null };
    this.profiles = [];
    // The raw get-browser-list items (proxy logins, passwords inside): kept for src/browser/adspower calls that need
    // them (proxyCountries), never published.
    this.raw = [];
    this.groups = [];
    this.openIds = new Set();
    this.profilesAt = null;
    // The rows of the last live read, kept in the local database (local-db.js): shown after a restart until the first real read
    // ends. Only the page's snapshot shows them; profiles / raw stay empty, so no action ever works from them.
    this.fromDisk = null; // { profiles, groups, at }
    this.onProfilesRead = null;
    this.ticking = null;
    this.again = null;
    // Profiles deleted by a job: id -> when. A list read that started before then may still carry them.
    this.gone = new Map();
  }

  /**
   * A job has just deleted this profile: take it off the page now, not when the whole job ends and the list is
   * read again (a retire of several profiles takes minutes, owner 2026-12-04). A list read that started before
   * this call cannot bring it back; one that started after is trusted (a restore lists it again).
   */
  forget(id) {
    id = String(id);
    this.gone.set(id, Date.now());
    this.profiles = this.profiles.filter((p) => p.id !== id);
    this.raw = this.raw.filter((p) => String(p.profile_id) !== id);
    this.openIds.delete(id);
    this.publish();
  }

  start() {
    const loop = async () => {
      if (this.hub.size > 0) await this.tick().catch(() => {});
      setTimeout(loop, this.api.up ? OPEN_POLL_MS : DOWN_POLL_MS);
    };
    loop();
  }

  profile(id) {
    return this.profiles.find((p) => p.id === id) ?? null;
  }

  /** Login email of a profile: the vault account linked to it, else the last one used, else its name. */
  emailFor(p) {
    return this.store?.byProfile(p.id)?.email ?? this.state.emails[p.id] ?? (EMAIL.test(p.name) ? p.name : '');
  }

  snapshot() {
    const scores = latestScores(this.state);
    const busy = this.jobs?.busyMap() ?? {};
    // Made here and opened by nobody but the tool: no time at all (tool-opens.js).
    const asPerson = (p) => (notOpenedYet(this.state, p.id, p.lastOpen, Boolean(busy[p.id])) ? { ...p, lastOpen: null, unopened: true } : p);
    if (!this.profilesAt && this.fromDisk) {
      return { api: this.api, profiles: this.fromDisk.profiles, groups: this.fromDisk.groups, openIds: [], busy, profilesAt: this.fromDisk.at, fromDisk: true };
    }
    return {
      api: this.api,
      profiles: this.profiles.map(asPerson).map((p) => ({ ...p, ...(this.os.of(p.id) ? { os: this.os.of(p.id) } : {}), email: this.emailFor(p), linked: Boolean(this.store?.byProfile(p.id)), login: this.state.login[p.id] ?? {}, gate: publicGate(this.state.gate?.[p.id], p), score: scores.get(p.id) ?? null })),
      groups: this.groups,
      openIds: [...this.openIds],
      busy,
      profilesAt: this.profilesAt,
    };
  }

  publish() {
    this.hub.send('snapshot', this.snapshot());
  }

  markOpen(id, open) {
    if (open) this.openIds.add(id);
    else this.openIds.delete(id);
    this.publish();
  }

  /** Run one poll; concurrent callers share it, and a `full` request made meanwhile runs right after. */
  tick({ full = false } = {}) {
    if (this.ticking) {
      this.again = { full: Boolean(this.again?.full || full) };
      return this.ticking;
    }
    this.ticking = this.poll(full).finally(() => {
      this.ticking = null;
      if (this.again) {
        const next = this.again;
        this.again = null;
        this.tick(next);
      }
    });
    return this.ticking;
  }

  async poll(full) {
    try {
      if (!this.api.up) {
        const up = await this.ads.status();
        if (!up) {
          this.setApi(false, `AdsPower không trả lời ở cổng ${this.ads.cfg.port}. Mở AdsPower; nếu vừa khởi động lại thì cổng có thể đã đổi.`);
          return;
        }
        full = true;
      }
      const opened = await this.ads.call('get-opened-browser');
      const list = Array.isArray(opened?.list) ? opened.list : Array.isArray(opened) ? opened : [];
      const before = this.openIds;
      this.openIds = new Set(list.map((x) => String(x.user_id ?? x.profile_id ?? '')).filter(Boolean));
      // A profile that just closed has stored its latest cookies: let the cookie refresh know.
      const closed = [...before].filter((id) => !this.openIds.has(id));
      if (closed.length) this.onClosed?.(closed);
      // A profile shown as "Chưa mở" that is now open (by someone outside a job): read its time again at once.
      const busy = this.jobs?.busyMap() ?? {};
      if ([...this.openIds].some((id) => !before.has(id) && !busy[id] && (this.state.gate?.[id] || this.state.opens?.[id]?.made))) full = true;
      if (full || !this.profilesAt || Date.now() - this.profilesAt > LIST_MAX_AGE_MS) {
        const startedAt = Date.now();
        const read = await this.ads.listProfiles();
        const groups = await this.ads.listGroups();
        // Every password the profiles and the saved proxies carry is known before any text is made for the page.
        learnSecrets(read);
        await savedProxies(this.ads).catch(() => {});
        // Filtered after the last await: a forget() made during any of them still holds.
        const stale = (p) => this.gone.get(String(p.profile_id)) >= startedAt;
        const profiles = read.filter((p) => !stale(p));
        for (const [id, at] of this.gone) if (at < startedAt) this.gone.delete(id); // this read already knows
        this.raw = profiles;
        this.profiles = profiles.map(publicProfile).sort((a, b) => Number(b.no) - Number(a.no));
        this.groups = groups.map((g) => ({ id: String(g.group_id), name: String(g.group_name ?? '') }));
        this.profilesAt = Date.now();
        this.fromDisk = null;
        this.os.read(this.profiles.map((p) => p.id)); // in the background: the logos appear when it ends
        try { this.onProfilesRead?.(); } catch { /* the cache is not worth a failed read */ }
      }
      this.setApi(true, null);
    } catch (err) {
      const up = await this.ads.status().catch(() => false);
      this.setApi(up, err.message);
    } finally {
      this.publish();
    }
  }

  setApi(up, error) {
    this.api = { up, port: this.ads.cfg.port, error, checkedAt: Date.now() };
  }
}
