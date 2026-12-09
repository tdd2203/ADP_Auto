// The browser values behind a profile's score, for the "Điểm cấu hình" dialog (owner 2026-12-07: "cần các giá trị
// của trình duyệt", a table with the value measured, what it must match, and where it came from).
//
// Read-only and local: nothing here opens or scores a profile. Sources, best first:
//   score    the value the verify gate itself saw (groups[].value, kept from 2026-12-07 on)
//   bundle   the profile's export in data/bundles (page measurement at export + the stored config)
//   gate     the gate note in state.json (canvas / audio hash and seeds of that run)
//   AdsPower the profile list (proxy host, country, IP) and get-profile-ua (passed in, may be null)
//   live     an OPEN profile's own browser process (owner 2026-12-08: a profile with no bundle showed nothing): the four
//            noise seeds, languages, screen and WebGL it was launched with, and the cache's "Last Version". Read by
//            server.js through noise.js allow-lists; only the fields named in liveFacts below get here.
// A value no source holds stays null with a short reason; nothing is guessed.
//
// Never returned: cookies, passwords, proxy login, API keys. Only named fields are picked.
import fs from 'node:fs';
import path from 'node:path';
import { BUNDLE_DIR, loadBundle } from '../browser/session/bundle.js';

const text = (v) => (v === null || v === undefined || v === '' ? null : String(v));
const parse = (s) => { try { return typeof s === 'string' ? JSON.parse(s) : (s ?? null); } catch { return null; } };
const two = (n) => String(n).padStart(2, '0');
/** dd/mm hh:mm in the dashboard's own clock. */
export function stamp(ms) {
  const d = new Date(Number(ms));
  return Number.isFinite(d.getTime()) ? `${two(d.getDate())}/${two(d.getMonth() + 1)} ${two(d.getHours())}:${two(d.getMinutes())}` : null;
}

/** The newest bundle file of a profile, loaded, or null. */
export function latestBundle(profileId, dir = BUNDLE_DIR) {
  if (!profileId || !fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => f.startsWith(`${profileId}-`) && f.endsWith('.json')).sort();
  const file = files.at(-1);
  if (!file) return null;
  try { return { bundle: loadBundle(path.join(dir, file)), file }; } catch { return null; }
}

const chromeOf = (ua) => /Chrome\/([\d.]+)/.exec(String(ua ?? ''))?.[1] ?? null;

/**
 * The allow-listed part of an open profile's launch (noise.js readBrowserProcess with settings, readGpuLaunch) and its
 * "Last Version". Pure: anything missing stays null. Never the command line, the proxy, the MAC address or device name.
 */
export function liveFacts({ process: pr = null, gpu = null, engine = null, at = Date.now() } = {}) {
  const sw = pr?.switches ?? {};
  // --screen-info: one {x,y WxH ...} per display; the first is the main one.
  const screens = [...String(sw.screenInfo ?? '').matchAll(/\{-?\d+,-?\d+ (\d{3,5})x(\d{3,5})/g)].map((m) => `${m[1]}×${m[2]}`);
  const size = /^(\d+),(\d+)$/.exec(String(sw.windowSize ?? ''));
  const fp = gpu?.webglFp ?? null;
  const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);
  return {
    at,
    engine: text(engine),
    seeds: pr?.seeds ? Object.fromEntries(['canvas_id', 'webgl_image_id', 'audio_id', 'client_rects_id'].map((k) => [k, num(pr.seeds[k])])) : null,
    languages: text(pr?.launch?.langs),
    screens: screens.length ? screens : null,
    window: size ? `${size[1]}×${size[2]}` : null,
    scale: text(sw.scaleFactor),
    colorProfile: text(sw.colorProfile),
    glVendor: text(fp?.UNMASKED_VENDOR_WEBGL),
    glRenderer: text(fp?.UNMASKED_RENDERER_WEBGL),
    webgpu: text(fp?.GPUAdapterInfo?.vendor) ? `${fp.GPUAdapterInfo.vendor}${fp.GPUAdapterInfo.architecture ? ` · ${fp.GPUAdapterInfo.architecture}` : ''}` : (pr?.launch?.webgpu === 'disabled' ? 'tắt' : null),
  };
}

/**
 * @param {{profile?:object, score?:object, gate?:object, os?:string, bundle?:object, bundleFile?:string, liveUa?:string|null, live?:object|null}} input
 * @returns {{general:{key:string,label:string,value:string|null,source:string|null,why?:string,wide?:boolean}[],
 *            groups:Record<string,{value:string|null, expect:string, source:string|null, why:string|null}>}}
 */
export function buildScoreFacts({ profile, score, gate, os, bundle, bundleFile, liveUa, live = null } = {}) {
  const m = bundle?.fingerprint?.measured ?? null;
  const cfg = bundle?.config ?? null;
  const fp = cfg?.fingerprint_config ?? {};
  const hints = bundle?.fingerprint?.client_hints ?? null;
  const uaData = parse(m?.uaData);
  const gl = parse(m?.webgl);
  const [sw, sh, , , , dpr] = String(m?.screen ?? '').split(' ');
  const tag = (label, at) => `${label}${at ? ` ${at}` : ''}`;
  const bundleSrc = bundle ? tag('gói xuất', stamp(Date.parse(bundle.exported_at))) : null;
  const scoreSrc = score?.at ? tag('lần chấm', stamp(score.at)) : null;
  const gateSrc = gate?.at ? tag('lần chấm', stamp(gate.at)) : null;
  const liveSrc = live ? tag('trình duyệt đang mở', stamp(live.at)) : null;
  const noBundle = live ? 'chỉ đo được khi chấm lại' : 'mở profile hoặc lưu dữ liệu để đọc';
  const ls = live?.seeds ?? null;
  const pick = (...c) => c.find(([v]) => text(v) !== null) ?? [null, null];

  // ---- the shared facts --------------------------------------------------------------------------------------------
  const ua = pick([liveUa, 'AdsPower (get-profile-ua)'], [cfg?.ua, bundleSrc], [m?.userAgent, bundleSrc]);
  const kernel = pick([cfg?.kernel?.version ?? fp.browser_kernel_config?.version, bundleSrc], [live?.engine?.split('.')[0], liveSrc]);
  const engine = text(cfg?.engine_version) ?? text(live?.engine);
  const arch = pick([uaData?.architecture, bundleSrc], [hints?.architecture, bundleSrc]);
  const bits = pick([uaData?.bitness, bundleSrc], [hints?.bitness, bundleSrc]);
  const platformVersion = pick([uaData?.platformVersion, bundleSrc], [hints?.platform_version, bundleSrc]);
  const platform = pick([uaData?.platform, bundleSrc], [hints?.platform, bundleSrc]);
  const cores = pick([m?.hardwareConcurrency, bundleSrc], [fp.hardware_concurrency, bundleSrc]);
  const memory = pick([m?.deviceMemory, bundleSrc], [fp.device_memory, bundleSrc]);
  const glVendor = pick([live?.glVendor, liveSrc], [gl?.vendor, bundleSrc], [fp.webgl_config?.unmasked_vendor, bundleSrc]);
  const glRenderer = pick([live?.glRenderer, liveSrc], [gl?.renderer, bundleSrc], [fp.webgl_config?.unmasked_renderer, bundleSrc]);
  const languages = pick([m?.languages, bundleSrc], [bundle?.settings?.languages?.join(','), bundleSrc], [live?.languages, liveSrc]);
  const timezone = pick([m?.timezone, bundleSrc]);
  const country = text(profile?.country);
  const seeds = gate?.identity ?? null;
  const screenText = sw ? `${sw}×${sh}${dpr ? ` · dpr ${dpr}` : ''}` : null;
  const screenInfo = (bundle?.settings?.launch_args ?? []).find((a) => String(a).startsWith('--screen-info='));
  const declared = /(\d{3,5})x(\d{3,5})/.exec(screenInfo ?? '');
  const declaredText = declared ? `${declared[1]}×${declared[2]}` : null;
  const px = profile?.proxy ?? {};
  const proxyText = px.host ? `${px.type ? `${px.type} · ` : ''}${px.host}${px.port ? `:${px.port}` : ''}${country ? ` · ${country}` : ''}` : null;
  const join = (...a) => a.filter((x) => x !== false && text(x) !== null).join(' · ') || null;
  const liveScreen = live?.screens ? join(live.screens.length > 1 && `${live.screens.length} màn`, live.screens[0], live.window && `cửa sổ ${live.window}`, live.scale && `dpr ${live.scale}`, live.colorProfile) : null;
  const chromeInUa = chromeOf(ua[0]);
  const both = (...a) => [...new Set(a.filter((x) => x !== false && text(x) !== null))].join(' + ') || null;
  const want = (v, fallback) => (text(v) !== null ? v : fallback);
  const wantCores = fp.hardware_concurrency ?? null;
  const wantMem = fp.device_memory ?? null;
  const wantGl = join(fp.webgl_config?.unmasked_vendor, fp.webgl_config?.unmasked_renderer);
  const wantLangs = bundle?.settings?.languages?.join(',') ?? null;

  const general = [
    { key: 'ua', label: 'User-Agent', value: text(ua[0]), source: ua[1], wide: true, why: 'chưa đọc được: AdsPower không trả lời và không có gói xuất' },
    { key: 'kernel', label: 'Nhân Chrome', value: join(kernel[0] && `nhân ${kernel[0]}`, engine && `bản ${engine}`), source: kernel[1], why: noBundle },
    { key: 'os', label: 'Hệ điều hành', value: join(os, platform[0] && `uaData ${platform[0]}`, platformVersion[0] && `bản ${platformVersion[0]}`), source: os ? 'AdsPower' : (platform[1]), why: noBundle },
    { key: 'cpu', label: 'CPU · bộ nhớ', value: join(arch[0] && `${arch[0]}${bits[0] ? ` ${bits[0]} bit` : ''}`, cores[0] && `${cores[0]} nhân`, memory[0] && `${memory[0]} GB`), source: cores[1] ?? arch[1], why: noBundle },
    { key: 'gpu', label: 'WebGL', value: join(glVendor[0], glRenderer[0]), source: glRenderer[1], why: noBundle },
    { key: 'screen', label: 'Màn hình', value: join(screenText, declaredText && `khai ${declaredText}`) ?? liveScreen, source: screenText || declaredText ? bundleSrc : (liveScreen ? liveSrc : null), why: noBundle },
    { key: 'languages', label: 'Ngôn ngữ', value: text(languages[0]), source: languages[1], why: noBundle },
    { key: 'timezone', label: 'Múi giờ', value: text(timezone[0]), source: timezone[1], why: noBundle },
    { key: 'proxy', label: 'Proxy', value: proxyText, source: proxyText ? 'AdsPower' : null, why: 'profile không còn trong danh sách AdsPower' },
    ls
      ? { key: 'noise', label: 'Nhiễu (4 số)', value: join(ls.canvas_id != null && `canvas ${ls.canvas_id}`, ls.webgl_image_id != null && `ảnh WebGL ${ls.webgl_image_id}`, ls.audio_id != null && `audio ${ls.audio_id}`, ls.client_rects_id != null && `clientRects ${ls.client_rects_id}`), source: liveSrc, why: 'trình duyệt đang mở không cho số nhiễu' }
      : { key: 'noise', label: 'Nhiễu (4 số)', value: join(seeds?.canvasSeed != null && `canvas ${seeds.canvasSeed}`, seeds?.audioSeed != null && `audio ${seeds.audioSeed}`), source: gateSrc, why: 'mở profile để đọc đủ 4 số' },
    ...(live?.webgpu ? [{ key: 'webgpu', label: 'WebGPU', value: live.webgpu, source: liveSrc }] : []),
  ];

  // ---- per score group: value, what it must match, where from -------------------------------------------------------
  const gv = (key) => score?.groups?.find((g) => g.key === key)?.value ?? null;
  const g = (key, expect, value, source, why = noBundle) => {
    const own = gv(key);
    return [key, own ? { value: own, expect, source: scoreSrc, why: null } : { value: text(value), expect, source: text(value) ? source : null, why: text(value) ? null : why }];
  };
  const fontsCount = /^(\d+):/.exec(String(m?.fonts ?? ''))?.[1];
  const voicesCount = /^(\d+):/.exec(String(m?.voices ?? ''))?.[1];
  const needsGate = 'cổng kiểm chưa lưu giá trị lần này';
  const outside = 'đo ngoài cổng kiểm, chưa chạy';
  const groups = Object.fromEntries([
    g('version', kernel[0] ? `Chrome ${kernel[0]} = nhân lúc tạo` : 'Chrome trong UA = nhân = bản lúc tạo', chromeInUa ? `UA ${chromeInUa} · ${kernel[0] ? `nhân ${kernel[0]}` : 'nhân chưa đọc'}` : null, kernel[0] ? both(ua[1], bundleSrc) : ua[1], 'không đọc được User-Agent'),
    g('arch', hints?.architecture ? `${hints.architecture} · ${hints.bitness ?? '?'} bit (đã chọn)` : 'kiến trúc và số bit của hệ điều hành đã chọn', arch[0] ? `${arch[0]} · ${bits[0] ?? '?'} bit` : null, arch[1]),
    g('osIdentity', hints?.platform ? `${hints.platform} (đã chọn)` : 'UA, platform và uaData cùng một hệ điều hành', [...new Set([os, platform[0], m?.platform].filter((x) => text(x) !== null))].join(' · ') || null, both(os && 'AdsPower', platform[0] && bundleSrc, m?.platform && bundleSrc)),
    g('osVersion', hints?.platform_version ? `${hints.platform_version} (máy mẫu)` : 'bản hệ điều hành trong máy mẫu', platformVersion[0], platformVersion[1]),
    g('hardware', join(wantCores && `${wantCores} nhân`, wantMem && `${wantMem} GB`) ?? 'số nhân và RAM của máy mẫu', join(cores[0] && `${cores[0]} nhân`, memory[0] && `${memory[0]} GB`), cores[1]),
    g('gpuLabel', want(wantGl, 'card và hãng của máy mẫu'), join(glVendor[0], glRenderer[0]), glRenderer[1]),
    g('webgpu', 'hãng GPU của máy mẫu', live?.webgpu, liveSrc, live ? needsGate : 'mở profile để đọc'),
    g('gpuCaps', 'năng lực GPU của card đã chọn', null, null, needsGate),
    g('screen', declaredText ? `${declaredText} (đã khai)` : 'màn hình đã khai báo', join(screenText, m?.window && `cửa sổ ${String(m.window).split(' ').slice(0, 2).join('×')}`) ?? liveScreen, screenText ? bundleSrc : liveSrc),
    g('launchArgs', 'tham số đã lưu = tiến trình đang chạy', bundle?.settings?.launch_args ? `${bundle.settings.launch_args.length} tham số đã lưu` : null, bundleSrc),
    g('canvasStable', 'hai lần vẽ cho cùng kết quả', seeds?.canvas ? `canvas ${seeds.canvas}` : null, gateSrc, needsGate),
    g('audioStable', 'hai lần đọc cho cùng kết quả', seeds?.audio ? `audio ${seeds.audio}` : null, gateSrc, needsGate),
    g('voices', 'danh sách giọng của hệ điều hành', voicesCount ? `${voicesCount} giọng` : null, bundleSrc),
    g('fonts', 'font của hệ điều hành, không font lạ', fontsCount ? `${fontsCount} font` : null, bundleSrc),
    g('languages', wantLangs ? `${wantLangs} (đã lưu)` : 'danh sách theo nước của proxy', text(languages[0]), languages[1]),
    g('timezone', country ? `múi giờ của nước proxy (${country})` : 'múi giờ thuộc nước proxy', text(timezone[0]), timezone[1]),
    g('dedup', 'không trùng profile khác', ls ? join(ls.canvas_id != null && `canvas ${ls.canvas_id}`, ls.webgl_image_id != null && `ảnh WebGL ${ls.webgl_image_id}`) : join(seeds?.canvasSeed != null && `canvas ${seeds.canvasSeed}`, seeds?.audioSeed != null && `audio ${seeds.audioSeed}`), ls ? liveSrc : gateSrc, needsGate),
    g('realChrome', 'bằng Chrome thật cùng máy', null, null, outside),
    g('automation', 'không có dấu vết tự động hóa', null, null, outside),
    g('webrtc', 'không lộ IP thật', null, null, outside),
    g('externalSites', 'trang chấm bên ngoài', null, null, outside),
  ]);
  return { general, groups, bundle: bundleFile ?? null, measuredAt: bundle ? stamp(Date.parse(bundle.exported_at)) : null };
}
