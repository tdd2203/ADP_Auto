// Keeps a picture of AdsPower for the dashboard: API reachable?, profiles, groups, which profiles
// are open. Polls only while at least one page is connected.
//   get-opened-browser: every 8 s (one CLI call)
//   get-browser-list + get-group-list: every 60 s, or on demand (both are 1 request/second endpoints;
//   the wrapper's queue spaces them)
// Only whitelisted, non-secret profile fields leave this module: get-browser-list also returns
// account passwords, 2FA keys and proxy credentials, which the page never receives.
import { TEST_PREFIX } from '../browser/adspower/index.js';
import { publicGate } from './new-profile-gate.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OPEN_POLL_MS = 8_000;
const DOWN_POLL_MS = 5_000;
const LIST_MAX_AGE_MS = 60_000;

export function publicProfile(p) {
  const px = p.user_proxy_config ?? {};
  const tags = Array.isArray(p.profile_tags) ? p.profile_tags : [];
  return {
    id: String(p.profile_id),
    no: String(p.profile_no ?? ''),
    name: String(p.name ?? ''),
    remark: String(p.remark ?? ''),
    groupId: String(p.group_id ?? '0'),
    groupName: String(p.group_name ?? ''),
    ip: String(p.ip ?? ''),
    country: String(p.ip_country ?? ''),
    lastOpen: Number(p.last_open_time) || null,
    created: Number(p.created_time) || null,
    proxy: {
      soft: String(px.proxy_soft ?? ''),
      type: String(px.proxy_type ?? ''),
      host: String(px.proxy_host ?? ''),
      port: String(px.proxy_port ?? ''),
      auth: Boolean(px.proxy_user),
    },
    tags: tags.map((t) => String(t?.tag_name ?? t?.name ?? t)).filter(Boolean),
    isTest: String(p.name ?? '').startsWith(TEST_PREFIX),
  };
}

export class Monitor {
  constructor({ ads, hub, state }) {
    this.ads = ads;
    this.hub = hub;
    this.state = state;
    this.jobs = null; // set by server (circular)
    this.api = { up: null, port: ads.cfg.port, error: null, checkedAt: null };
    this.profiles = [];
    this.groups = [];
    this.openIds = new Set();
    this.profilesAt = null;
    this.ticking = null;
    this.again = null;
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
    return {
      api: this.api,
      profiles: this.profiles.map((p) => ({ ...p, email: this.emailFor(p), linked: Boolean(this.store?.byProfile(p.id)), login: this.state.login[p.id] ?? {}, gate: publicGate(this.state.gate?.[p.id], p) })),
      groups: this.groups,
      openIds: [...this.openIds],
      busy: this.jobs?.busyMap() ?? {},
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
      if (full || !this.profilesAt || Date.now() - this.profilesAt > LIST_MAX_AGE_MS) {
        const profiles = await this.ads.listProfiles();
        const groups = await this.ads.listGroups();
        this.profiles = profiles.map(publicProfile).sort((a, b) => Number(b.no) - Number(a.no));
        this.groups = groups.map((g) => ({ id: String(g.group_id), name: String(g.group_name ?? '') }));
        this.profilesAt = Date.now();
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
