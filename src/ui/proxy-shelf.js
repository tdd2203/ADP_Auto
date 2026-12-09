// The dashboard's own list of proxies (owner 2026-12-06: «xoá ở đây chỉ là xoá trên web này thôi. k liên quan đến
// adspower, sẽ hỏi người dùng 1 lần có đồng bộ từ adsspower vào không»).
//
// AdsPower keeps its saved proxies; this file keeps which of them the dashboard has taken off its list ("hidden").
// "Xóa" in Cài đặt › Proxy adds to it and never calls AdsPower. A hidden proxy is not shown in the list and is never
// given to a new profile; a profile already on it keeps it. Pasting it again ("Thêm") brings it back.
// The one question: before it is answered the list is every proxy of AdsPower, as before. "Đồng bộ" keeps that;
// "Không" takes every proxy AdsPower has at that moment off the list. Either way it is asked once.
// LIMIT: after "Không", a proxy saved later in the AdsPower app itself shows in the list (nothing tells it apart from
// one added here).
// Kept in data/ui/proxy-shelf.json (git-ignored): ids only, no host, no login. A test run keeps it in memory.
import fs from 'node:fs';
import path from 'node:path';
import { UI_DATA_DIR } from './state.js';

export const SHELF_FILE = path.join(UI_DATA_DIR, 'proxy-shelf.json');
const MAX = 20_000;

/** { asked, sync, hidden: Set } and its writes. A file that cannot be read throws and is never overwritten. */
export function createProxyShelf(file = process.env.NODE_TEST_CONTEXT ? null : SHELF_FILE) {
  let memory = { asked: false, sync: null, hidden: [] };
  const read = () => {
    if (!file) return memory;
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return { asked: false, sync: null, hidden: [] };
      throw err;
    }
    const s = JSON.parse(text);
    if (!s || typeof s !== 'object' || !Array.isArray(s.hidden)) throw new Error('proxy-shelf.json: sai dạng');
    return { asked: Boolean(s.asked), sync: typeof s.sync === 'boolean' ? s.sync : null, hidden: s.hidden.map(String) };
  };
  const write = (s) => {
    const next = { asked: s.asked, sync: s.sync, hidden: [...new Set(s.hidden)].slice(-MAX), at: new Date().toISOString() };
    if (!file) {
      memory = next;
      return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    fs.renameSync(tmp, file);
  };
  const ids = (list) => [...new Set([].concat(list ?? []).map(String).filter(Boolean))];
  return {
    state: read,
    hidden: () => new Set(read().hidden),
    /** Off the dashboard's list. -> how many were not off it already. */
    hide(list) {
      const s = read();
      const had = new Set(s.hidden);
      const add = ids(list).filter((id) => !had.has(id));
      if (add.length) write({ ...s, hidden: [...s.hidden, ...add] });
      return add.length;
    },
    /** Back on the list (pasted again). */
    show(list) {
      const s = read();
      const back = new Set(ids(list));
      if (s.hidden.some((id) => back.has(id))) write({ ...s, hidden: s.hidden.filter((id) => !back.has(id)) });
    },
    /** The one question answered. sync false: every id AdsPower has now goes off the list. false: asked already. */
    decide(sync, allIds) {
      const s = read();
      if (s.asked) return false;
      write({ asked: true, sync: Boolean(sync), hidden: sync ? s.hidden : [...s.hidden, ...ids(allIds)] });
      return true;
    },
  };
}

/**
 * The AdsPower object as the dashboard's pages and jobs see it: listProxies and the raw get-proxy-list leave out the
 * hidden proxies, and pickFreeProxies never gives one out. Every other member is the real object's, bound to it (it has private fields).
 */
export function shelfAds(ads, shelf) {
  const own = {
    async listProxies(...args) {
      const hidden = shelf.hidden();
      const list = await ads.listProxies(...args);
      return hidden.size ? list.filter((v) => !hidden.has(String(v.proxyId))) : list;
    },
    /** The raw list command too (accounts.js savedProxies): its hidden entries are left out, every other command is untouched. */
    async call(command, ...rest) {
      const out = await ads.call(command, ...rest);
      if (command !== 'get-proxy-list' || !Array.isArray(out?.list)) return out;
      const hidden = shelf.hidden();
      return hidden.size ? { ...out, list: out.list.filter((p) => !hidden.has(String(p.proxy_id))) } : out;
    },
    pickFreeProxies(n, options = {}) {
      const hidden = [...shelf.hidden()];
      return ads.pickFreeProxies(n, hidden.length ? { ...options, exclude: [...[].concat(options.exclude ?? []), ...hidden] } : options);
    },
  };
  return new Proxy(ads, {
    get(target, prop) {
      if (Object.hasOwn(own, prop)) return own[prop];
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, prop, value) { return Reflect.set(target, prop, value, target); },
  });
}
