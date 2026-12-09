// The operating system of a profile, for the small logo beside it (owner 2026-12-05: «hiện thị thêm cả logo hệ điều hành»).
// Source: the User-Agent AdsPower holds for the profile (get-profile-ua, the same read kernels.js makes). Nothing is guessed:
// a User-Agent that names none of the five systems gives no OS, and the page shows no logo. Held in state.profileOs by profile id
// (a deleted profile keeps its entry, so "Đã xóa" still shows it); no secret is in it.

export const OS_NAMES = ['macOS', 'Windows', 'Linux', 'Android', 'iOS'];

/** 'macOS' | 'Windows' | 'Linux' | 'Android' | 'iOS', or '' when the User-Agent does not say. Android and iOS before Linux and macOS: their UAs name both. */
export function osFromUa(ua) {
  const s = String(ua ?? '');
  if (/\bAndroid\b/i.test(s)) return 'Android';
  if (/\b(iPhone|iPad|iPod)\b/.test(s)) return 'iOS';
  if (/\bWindows NT\b|\bWin64\b|\bWindows\b/.test(s)) return 'Windows';
  if (/\bMacintosh\b|\bMac OS X\b/.test(s)) return 'macOS';
  if (/\bLinux\b|\bX11\b/.test(s) && !/\bCrOS\b/.test(s)) return 'Linux';
  return '';
}

const BATCH = 10; // get-profile-ua takes up to ten
const RETRY_MS = 10 * 60_000;

/**
 * The profile -> OS book. `read(ids)` asks AdsPower for the profiles it does not know yet (ten at a time, one read at a time,
 * a profile it could not tell is tried again only after RETRY_MS); `of(id)` is what is known now.
 */
export function createProfileOs({ ads, state, onChange = () => {}, now = Date.now }) {
  state.profileOs ??= {};
  const tried = new Map(); // id -> when it was tried without an answer
  let reading = null;
  async function run(ids) {
    let changed = false;
    for (let i = 0; i < ids.length; i += BATCH) {
      const batch = ids.slice(i, i + BATCH);
      let r;
      try {
        r = await ads.getUA(batch);
      } catch {
        for (const id of batch) tried.set(id, now());
        continue;
      }
      const seen = new Set();
      for (const it of r?.list ?? (Array.isArray(r) ? r : [])) {
        const id = String(it.profile_id ?? '');
        const os = osFromUa(it.ua);
        seen.add(id);
        if (!id || !batch.includes(id)) continue;
        if (os && state.profileOs[id] !== os) { state.profileOs[id] = os; changed = true; }
        if (!os) tried.set(id, now());
      }
      for (const id of batch) if (!seen.has(id)) tried.set(id, now());
    }
    if (changed) onChange();
  }
  return {
    of: (id) => state.profileOs[String(id)] ?? '',
    set(id, os) {
      if (OS_NAMES.includes(os) && state.profileOs[String(id)] !== os) { state.profileOs[String(id)] = os; onChange(); }
    },
    /** Start reading the ones not known (never two reads at once); the promise ends when the read does. */
    read(ids) {
      if (reading) return reading;
      const todo = [...new Set(ids.map(String))].filter((id) => !state.profileOs[id] && !(now() - (tried.get(id) ?? -Infinity) < RETRY_MS));
      if (!todo.length) return Promise.resolve();
      reading = run(todo).catch(() => {}).finally(() => { reading = null; });
      return reading;
    },
  };
}
