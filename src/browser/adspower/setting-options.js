// The settings of a NEW profile a person may change, every value they may take, and how reasonable each value is.
// Data and pure functions only. A rating other than 'chua-do' carries a source: a file of this project and the
// sentence in it that shows exactly that rating of exactly that value, with its date when it is a measurement.
// `basis` says what kind of ground it is. No such sentence -> 'chua-do', never an opinion.
//
//   rating  hop-ly       fine
//           rui-ro       allowed, with a known drawback
//           bi-cong-loai the verify gate would reject the profile: cannot be saved
//           chua-do      nothing shown about it
//   basis   'do'         this project saw it on this kind of host
//           'luat'       deduced from a gate rule, an owner rule, a note in the code or another host
//           null         chua-do
import { presetsForOs, screenPoolFor } from './hardware-presets.js';
import { detectHostOs, hostMonitors, macHostScreenPreset } from '../../platform/index.js';
import { COUNTRY_LANGUAGE_LISTS } from './languages.js';
import { noiseFieldsOf, modeOfFields, noiseFields, defaultNoiseMode } from './noise-modes.js';

/** A noise field's default: the host's default mode (noise-modes.js), off on macOS and, since 2026-12-10, on Windows. */
const noiseDefault = (key) => (ctx) => noiseFields(defaultNoiseMode(ctx?.os ?? 'mac'))[key];

export const RATINGS = Object.freeze(['hop-ly', 'rui-ro', 'bi-cong-loai', 'chua-do']);

const DOC = 'docs/bang-cham-thong-so.md';
const README = 'src/browser/adspower/README.md';
const GATE = 'src/browser/adspower/fingerprint-verify.js';
const RULES = 'src/platform/gate-rules.js';
const HOST = 'src/platform/host.js';
const REBUILD = 'src/browser/session/settings.js';
const at = (file, quote, measured) => Object.freeze({ file, quote, ...(measured ? { measured } : {}) });
/** Two sentences needed to show one rating: what the value does, and why that matters. */
const both = (first, second) => Object.freeze({ ...first, and: second });
const FIELDS_REF = '.claude/skills/adspower-browser/references/fingerprint-config.md';
const r2 = (quote) => at(README, quote, '2026-12-03'); // transcribed from out/score/round-02/ (not in git)

export const SOURCES = Object.freeze({
  machine: at(DOC, 'cả chín `mac_m4_max_16c` | ẩn: 252/252 = 100%', '2026-12-03'),
  screens: at(DOC, '`profiles.json` 6 × 26 kiểm, 0 trượt, màn hình 1512x982 (4) và 1728x1117 (2) ở dpr 2', '2026-12-03'),
  'languages:vi-VN,vi': r2('`languages` `vi-VN,vi`: cổng `languages` đạt 2/2 profile'),
  'languages:vi-VN,vi,en-US,en': r2('`languages` `vi-VN,vi,en-US,en`: cổng `languages` đạt 2/2 profile'),
  'languages:en-US,en,vi-VN,vi': r2('`languages` `en-US,en,vi-VN,vi`: cổng `languages` đạt 2/2 profile'),
  voices: r2('`speech_switch` `0`: cổng `voices` đạt 6/6 profile (199 giọng, 180 giọng local)'),
  webgpu: r2('`webgpu_switch` `1`: cổng `webgpu` đạt 6/6 profile (`apple` / `metal-3`)'),
  webglImage: r2('`webgl_image` `1`: cổng `noise:webgl_image_id` đạt 6/6 profile'),
  audio: r2('`audio` `1`: cổng `audioStable` và `dedupAudio` đạt 6/6 profile'),
  webrtc: both(at(DOC, '| WebRTC: địa chỉ trùng IP thật của máy | 0 ở 3/3 |', '2026-12-03'), r2('`webrtc` `forward`: ba profile đo WebRTC chạy chế độ này')),
  // Round 8: one run over eight new profiles, four of each M4 Max machine, all through the gate.
  fleetGate: both(at(DOC, '| Cổng profile mới | 6/6 đạt 26/26 | 8/8 đạt 26/26 |', '2026-12-03'), at(DOC, '| Kiểu máy | 1 (MacBook Pro M4 Max) | 2 (MacBook Pro 4, Mac Studio 4) |', '2026-12-03')),
  studioScreens: both(at(DOC, '| Cỡ màn | 2 | 4 (1512x982@2, 1728x1117@2, 2560x1440@1, 3840x2160@1) |', '2026-12-03'), at(DOC, '| Cổng profile mới | 6/6 đạt 26/26 | 8/8 đạt 26/26 |', '2026-12-03')),
  studioRealChrome: at(DOC, 'ẩn ≠ hiện (Studio màn 4K thì chỉ còn lệch `isExtended` và thanh cuộn)', '2026-12-03'),
  sites: at(DOC, '| Trang chấm: CreepJS / Pixelscan / BrowserScan / sannysoft | 31% like headless · consistent · 90% · 0 failed | như trước; không cờ nào chỉ có ở profile |', '2026-12-03'),
  realChrome: at(DOC, '| Điểm 6 profile `TEST-` mới so với Chrome thật (CfT 155.0.8059.39, Chrome 158) | 43/55 = 78,2% | 45/55 = 81,8% |', '2026-12-03'),
  canvasNoise: at(DOC, 'Nhiễu canvas phát hiện được', '2026-12-03'),
  audioWindows: at(README, "Chrome 157, ẩn, **`audio: '1'` mặc định** (sau khi sửa `createProfile`) | có | có khác, **chép được** | có khác, **chép được** | có khác, **chép được**", '2026-11-15'),
  audioOff: at(README, "Profile tạo **không có** `audio: '1'` thì không có `audio_id`, và mọi profile ra cùng hash audio", '2026-11-15'),
  winWebgpuReal: at(README, '| `webgpu_switch` 2 | intel / xe-lpg (máy thật), kể cả khi WebGL nói RTX 3060 |', '2026-12-02'),
  winWebgpuOff: at(README, '| `webgpu_switch` 0 | `--disable-features=WebGPU`: có `navigator.gpu`, `requestAdapter()` trả `null` |', '2026-12-02'),
  winVoicesReplaced: both(at(FIELDS_REF, "`'0'` computer default / `'1'` replace"), at(RULES, "AdsPower's replaced voice list has no local voice (measured: 22 voices, 0 local)", '2026-12-01')),
  macVoicesReplaced: both(at(FIELDS_REF, "`'0'` computer default / `'1'` replace"), at(DOC, 'có giọng đọc, khác đúng 67 (danh sách giả của AdsPower)')),
  gateChip: at(GATE, "check('hostGpu', Boolean(hostChip) && preset?.chip === hostChip"),
  // Rounds 20-24 (2026-12-06): three noise modes. clean = canvas, webgl_image, client_rects off (new default on macOS, 2026-12-06); middle = canvas + audio on, the other two off.
  noiseBatchLeak: at(DOC, 'Phép WebGL lộ mạnh (1 điểm lệch ~200) biến mất ở M.', '2026-12-06'),
  noiseMiddleLeak: at(DOC, 'PNG của canvas WebGL có điểm bán trong suốt bị nhiễu canvas đổi 1 đơn vị (12–19 điểm)', '2026-12-06'),
  clientRectsUnseen: at(DOC, 'Nhiễu khung chữ không hiện ra ở phép thử nào (N = F = R, lệch 0).', '2026-12-06'),
  noiseClean: both(at(DOC, 'Nhân 158 tắt nhiễu = Chrome 158 thật ở cả ba hash.', '2026-12-06'), at(DOC, '`clean` cho lô ≤ 10', '2026-12-06')),
  noMiddleWindows: at(HOST, 'cleanNoise: true, middleNoise: false'),
  macWebgpuOff: both(at(REBUILD, "'0': WebGPU disabled"), at(GATE, "check('webgpu', gate.webgpuAdapter === true")),
  localIp: at(REBUILD, "'local' shows the real IP"),
  realMedia: both(at(REBUILD, "MediaDevices / MediaDevicesMask      '0': neither"), at(REBUILD, '"The computer\'s own" (MAC / device name / media devices / screen absent')),
  realMac: both(at(REBUILD, 'MacAddress                           model 0: absent'), at(REBUILD, '"The computer\'s own" (MAC / device name / media devices / screen absent')),
  realName: both(at(REBUILD, "DeviceName                           '0': absent"), at(REBUILD, '"The computer\'s own" (MAC / device name / media devices / screen absent')),
});

/**
 * What the default settings were measured on (docs/bang-cham-thong-so.md, rounds 2-8): per machine its screens, the
 * sentences that show it passing, and the items outside the gate. An item a machine has no entry for was never
 * measured on it. outsideSystems: the macOS versions the profiles claimed when the outside sites were visited.
 */
export const MEASURED = Object.freeze({
  os: 'mac', chip: 'Apple M4 Max', country: 'VN', chromeVersions: Object.freeze(['155']),
  outsideSystems: Object.freeze(['Mac OS X 15', 'Mac OS X 26']),
  machines: Object.freeze({
    mac_m4_max_16c: Object.freeze({ screens: Object.freeze(['1512x982', '1728x1117']), machine: SOURCES.machine, screen: SOURCES.screens, realChrome: SOURCES.realChrome, webrtc: SOURCES.webrtc, externalSites: SOURCES.sites }),
    mac_studio_m4_max_16c: Object.freeze({ screens: Object.freeze(['3840x2160', '2560x1440']), machine: SOURCES.fleetGate, screen: SOURCES.studioScreens, realChrome: SOURCES.studioRealChrome }),
  }),
});
const onMeasured = (ctx) => ctx.os === MEASURED.os && ctx.hostChip === MEASURED.chip;

const verdict = (rating, reason, source, basis) => ({ rating, reason, source, basis });
const seen = (rating, reason, source) => verdict(rating, reason, source, 'do');
const deduced = (rating, reason, source) => verdict(rating, reason, source, 'luat');
const unknown = (reason = 'Chưa có số đo cho giá trị này') => verdict('chua-do', reason, null, null);
const option = (value, label, v) => ({ value, label, ...v });
/** Fine on the measured machine, where `source` shows it; elsewhere nothing is claimed. */
const passedHere = (ctx, source) => (onMeasured(ctx) && source ? seen('hop-ly', 'Đã đo trên máy này, cổng kiểm đạt', source) : unknown());

const countryCode = (c) => String(c ?? '').trim().toUpperCase();
/** A language list as one value: "vi-VN,vi,en-US,en". */
export const listValue = (list) => list.join(',');
const screenLabel = (v) => v.replace(/[x_]/, ' × ');
const distinct = (list) => [...new Set(list)];

/**
 * The monitor layout a new profile would declare, under createProfile's rule: what the caller gives (null: none), else
 * this computer's, but none when the arguments describe another computer.
 */
export function layoutFor({ os, hostChip, hostForm, hostLayout } = {}) {
  if (hostLayout !== undefined) return hostLayout;
  if (os !== undefined || hostChip !== undefined || hostForm !== undefined) return null;
  return detectHostOs() === 'mac' ? hostMonitors() : null;
}

/** The host's presets, a desktop Mac's screens completed with what ctx.hostLayout's monitors of those sizes say. */
export const presetsOn = (ctx) => presetsForOs(ctx.os, ctx).map((p) => macHostScreenPreset(p, ctx.hostLayout ?? null));
/** The presets drawn without any setting: those with a weight on this host. */
export const defaultPool = (ctx) => presetsOn(ctx).filter((p) => p.weight > 0);

/** The machines the screen choice is about: ctx.machines (the chosen preset keys), else the default pool. */
export const machinesOf = (ctx) => (ctx.machines
  ? presetsOn(ctx).filter((p) => ctx.machines.includes(p.key))
  : defaultPool(ctx));

/** The screens one preset can be given, as option values: "1512x982" on a Mac, "1920_1080" on Windows. */
export const screensOfPreset = (preset) => (preset.os === 'mac'
  ? preset.screens.map((s) => `${s.width}x${s.height}`)
  : screenPoolFor(preset).map((s) => s.res));

const hardwareOptions = (ctx) => {
  const table = presetsOn(ctx);
  // Windows rows of weight 0 are kept for rebuilds only and are not offered. Nor is a Mac of the host's chip with
  // weight 0: it is of the other form (a MacBook on a desktop computer, or the reverse), never drawn here.
  const offered = ctx.os === 'mac' ? table.filter((p) => !(ctx.hostChip && p.chip === ctx.hostChip && p.weight <= 0)) : table.filter((p) => p.weight > 0);
  return offered.map((p) => {
    if (ctx.os !== 'mac') return option(p.key, p.label, unknown('Chưa đo trên Windows'));
    if (ctx.hostChip && p.chip !== ctx.hostChip) return option(p.key, p.label, deduced('bi-cong-loai', 'Khác chip của máy này, cổng kiểm sẽ loại', SOURCES.gateChip));
    return option(p.key, p.label, passedHere(ctx, MEASURED.machines[p.key]?.machine));
  });
};

const screenSource = (v) => Object.values(MEASURED.machines).find((m) => m.screens.includes(v))?.screen;
const screenOptions = (ctx) => {
  const machines = machinesOf(ctx);
  return distinct(machines.flatMap(screensOfPreset)).map((v) => option(v, screenLabel(v), passedHere(ctx, screenSource(v))));
};

const languageOptions = (ctx) => (COUNTRY_LANGUAGE_LISTS[countryCode(ctx.country)] ?? []).map((list) => option(listValue(list), list.join(', '),
  passedHere(ctx, countryCode(ctx.country) === MEASURED.country ? SOURCES[`languages:${listValue(list)}`] : null)));

// Per-field noise (owner 2026-12-06): every item offers Tắt and Bật on macOS and none is locked. A value is rated by the
// COMBINATION it makes with the other noise fields (ctx.noise = { canvas, webgl_image, client_rects }, '0'/'1'; absent
// fields take the host default): one of the three measured combinations (noise-modes.js) keeps its measured note, any
// other is 'chua-do'. Windows (owner 2026-12-10: canvas off by default there too): noise off is allowed but not measured on a
// Windows host ('chua-do'), except the middle combination, which the host still refuses (HOST_TRAITS.middleNoise).
const NO_MIDDLE_WINDOWS = deduced('bi-cong-loai', 'Windows chưa đo mức giữa: bị loại', SOURCES.noMiddleWindows);
const windowsOff = (field) => (ctx) => (modeOfFields(noiseFieldsOf({ ...(ctx.noise ?? {}), [field]: '0' }, 'windows')) === 'middle'
  ? NO_MIDDLE_WINDOWS : unknown('Chưa đo trên Windows'));
// webgl_image off is rated by what canvas does beside it: canvas off = the same image as real Chrome; canvas on =
// the strong WebGL leak is gone but canvas noise still shows in the WebGL PNG after a 2D export (round 24) -> rui-ro,
// the same yardstick as batch. client_rects noise showed in no probe (round 22), so off is fine in both.
const webglImageOff = (ctx) => (ctx.noise?.canvas === '1'
  ? seen('rui-ro', 'Đã đo: hết chỗ lộ mạnh, còn chỗ lộ nhẹ', SOURCES.noiseMiddleLeak)
  : seen('hop-ly', 'Ảnh WebGL như Chrome thật', SOURCES.noiseClean));
const CLIENT_RECTS_OFF = 'Đã đo: bật hay tắt trang đều thấy như nhau';
const UNMEASURED_COMBO = 'Tổ hợp nhiễu này chưa đo';

/** Is the combination this value makes with the other noise fields one of the measured ones (macOS)? */
const comboMeasured = (ctx, field, value) => {
  if (!onMeasured(ctx)) return false;
  const other = noiseFieldsOf({ ...(ctx.noise ?? {}), [field]: value }, ctx.os);
  return modeOfFields(other) !== null;
};
/** On Windows a value that makes the middle combination is refused by the host, whichever field it is set on. */
const middleOnWindows = (ctx, field, value) => ctx.os === 'windows' && modeOfFields(noiseFieldsOf({ ...(ctx.noise ?? {}), [field]: value }, 'windows')) === 'middle';
const noise = (field, offVerdict, onVerdict) => (ctx) => [
  option('1', 'Bật', middleOnWindows(ctx, field, '1') ? NO_MIDDLE_WINDOWS : ctx.os !== 'windows' && !comboMeasured(ctx, field, '1') ? unknown(UNMEASURED_COMBO) : onVerdict(ctx)),
  option('0', 'Tắt', ctx.os !== 'windows' && !comboMeasured(ctx, field, '0') ? unknown(UNMEASURED_COMBO) : offVerdict(ctx)),
];

const masked = (onLabel, offLabel, source) => () => [option('1', onLabel, unknown('Mặc định hiện tại, chưa có số đo')),
  option('0', offLabel, deduced('rui-ro', 'Trang web sẽ thấy thông tin của máy thật', source))];

const plain = (pairs) => () => pairs.map(([value, label]) => option(value, label, unknown()));

/**
 * key -> { multi, byCountry?, options(ctx), default(ctx) }. ctx: { os, hostChip, hostForm?, country, machines? }
 * (hostForm undefined: this computer's, as presetsForOs reads it; hostLayout: see layoutFor).
 * `describes(os)`: the item of describeNewProfile this setting changes.
 */
export const EDITABLE = Object.freeze({
  hardware_preset: { label: 'Cấu hình máy được rút', multi: true, describes: () => 'hardware_preset', options: hardwareOptions, default: (ctx) => defaultPool(ctx).map((p) => p.key) },
  screens: { label: 'Cỡ màn hình được rút', multi: true, describes: (os) => (os === 'mac' ? 'screen' : 'screen_resolution'), options: screenOptions, default: (ctx) => screenOptions(ctx).map((o) => o.value) },
  language_lists: { label: 'Ngôn ngữ được rút', multi: true, byCountry: true, describes: () => 'language', options: languageOptions, default: (ctx) => languageOptions(ctx).map((o) => o.value) },
  webrtc: {
    label: 'Chế độ WebRTC', describes: () => 'webrtc', default: () => 'forward',
    options: (ctx) => [
      option('forward', 'Chuyển tiếp qua proxy', onMeasured(ctx) ? seen('hop-ly', 'Đã đo ba profile, không lộ IP thật', SOURCES.webrtc) : unknown('Chưa đo rò rỉ IP trên máy này')),
      option('proxy', 'Theo proxy', unknown()),
      option('disabled', 'Tắt WebRTC', unknown()),
      option('local', 'Dùng mạng thật', deduced('rui-ro', 'Chế độ này lộ IP thật của máy', SOURCES.localIp)),
    ],
  },
  speech_switch: {
    label: 'Giọng đọc', describes: () => 'speech_switch', default: () => '0',
    options: (ctx) => [
      option('0', 'Giọng của máy', passedHere(ctx, SOURCES.voices)),
      option('1', 'Danh sách thay thế', deduced('bi-cong-loai', 'Suy từ quy tắc kiểm: danh sách giọng giả bị loại', ctx.os === 'mac' ? SOURCES.macVoicesReplaced : SOURCES.winVoicesReplaced)),
    ],
  },
  webgpu_switch: {
    label: 'WebGPU', describes: () => 'webgl_config.webgpu.webgpu_switch', default: () => '1',
    options: (ctx) => [
      option('1', 'Theo card đã khai', passedHere(ctx, SOURCES.webgpu)),
      option('0', 'Tắt WebGPU', deduced('bi-cong-loai', 'Trang không lấy được card, cổng kiểm loại', ctx.os === 'windows' ? SOURCES.winWebgpuOff : SOURCES.macWebgpuOff)),
      option('2', 'Card thật của máy', ctx.os === 'windows' ? seen('rui-ro', 'Lộ card thật dù WebGL khai card khác', SOURCES.winWebgpuReal) : unknown()),
    ],
  },
  canvas: {
    label: 'Nhiễu canvas', describes: () => 'canvas', default: noiseDefault('canvas'),
    options: noise('canvas', (ctx) => (ctx.os === 'windows' ? windowsOff('canvas')(ctx) : onMeasured(ctx) ? seen('hop-ly', 'Canvas như Chrome thật, hợp dưới 10 tài khoản', SOURCES.noiseClean) : unknown()),
      (ctx) => (onMeasured(ctx) ? seen('rui-ro', 'Trang web phát hiện được; vẫn bật để khỏi trùng máy', SOURCES.canvasNoise) : unknown())),
  },
  webgl_image: {
    label: 'Nhiễu ảnh WebGL', describes: () => 'webgl_image', default: noiseDefault('webgl_image'),
    options: noise('webgl_image', (ctx) => (ctx.os === 'windows' ? windowsOff('webgl_image')(ctx) : onMeasured(ctx) ? webglImageOff(ctx) : unknown()),
      (ctx) => (onMeasured(ctx) ? seen('rui-ro', 'Bật hết thì lộ WebGL (đọc lại điểm ảnh)', SOURCES.noiseBatchLeak) : unknown())),
  },
  audio: {
    label: 'Nhiễu âm thanh', describes: () => 'audio', default: () => '1',
    options: (ctx) => [option('1', 'Bật', ctx.os === 'windows' ? seen('hop-ly', 'Đã đo: bật thì âm thanh khác nhau', SOURCES.audioWindows) : passedHere(ctx, SOURCES.audio)),
      option('0', 'Tắt', deduced('bi-cong-loai', 'Tắt thì mọi profile âm thanh giống nhau', SOURCES.audioOff))],
  },
  client_rects: {
    label: 'Nhiễu khung chữ', describes: () => 'client_rects', default: noiseDefault('client_rects'),
    options: noise('client_rects', (ctx) => (ctx.os === 'windows' ? windowsOff('client_rects')(ctx) : onMeasured(ctx) ? seen('hop-ly', CLIENT_RECTS_OFF, SOURCES.clientRectsUnseen) : unknown()),
      () => unknown('Chưa chứng minh được nhiễu này có tác dụng')),
  },
  media_devices: { label: 'Thiết bị âm thanh, camera', describes: () => 'media_devices', default: () => '1', options: masked('Làm nhiễu', 'Của máy thật', SOURCES.realMedia) },
  mac_address_config: { label: 'Địa chỉ MAC', describes: () => 'mac_address_config', default: () => '1', options: masked('Thay địa chỉ', 'Của máy thật', SOURCES.realMac) },
  device_name_switch: { label: 'Tên thiết bị', describes: () => 'device_name_switch', default: () => '1', options: masked('Che tên', 'Tên máy thật', SOURCES.realName) },
  location: { label: 'Quyền xem vị trí', describes: () => 'location', default: () => 'ask', options: plain([['ask', 'Hỏi trước'], ['allow', 'Cho phép'], ['block', 'Chặn']]) },
  do_not_track: { label: 'Do Not Track', describes: () => 'do_not_track', default: () => 'default', options: plain([['default', 'Không gửi'], ['true', 'Bật'], ['false', 'Tắt']]) },
});

const RULE7 = 'Phiên bản Chrome phải khớp nhân, chỉnh ở Bản nhân Chrome';
const WITH_MACHINE = 'Đi theo cấu hình máy, chỉnh lẻ sẽ lệch';
const FROM_SCREEN = 'Suy ra từ cỡ màn hình được rút';
const BY_PROXY = 'Đi theo nước của proxy';

/** Why the other items of describeNewProfile cannot be changed (also the keys refused as SETTING_LOCKED). */
export const LOCKED = Object.freeze({
  kernel_version: RULE7, browser_kernel_config: RULE7, ua: RULE7, random_ua: RULE7, client_hints: RULE7,
  'client_hints.platform': RULE7, 'client_hints.platform_version': RULE7, 'client_hints.architecture': RULE7,
  'client_hints.bitness': RULE7, 'client_hints.model': RULE7, 'client_hints.mobile': RULE7, 'client_hints.wow64': RULE7,
  host_os: 'Luôn theo máy này',
  hardware_concurrency: WITH_MACHINE, device_memory: WITH_MACHINE, webgl: WITH_MACHINE,
  'webgl_config.unmasked_vendor': WITH_MACHINE, 'webgl_config.unmasked_renderer': WITH_MACHINE,
  noise_seeds: 'AdsPower tự cấp riêng cho từng profile',
  screen: FROM_SCREEN, screen_resolution: FROM_SCREEN, dpr: FROM_SCREEN, launch_args: 'Suy ra từ cỡ màn hình và ngôn ngữ được rút',
  language: 'Chọn ở danh sách ngôn ngữ được rút',
  language_switch: 'Bật thì danh sách ngôn ngữ bị chèn thêm tiếng Pháp',
  page_language_switch: 'Chưa đo giá trị khác',
  timezone: BY_PROXY, automatic_timezone: BY_PROXY, location_switch: BY_PROXY,
  fonts: 'Cổng kiểm đòi đúng bộ chữ của hệ điều hành',
  proxy: 'Chọn khi tạo profile', group_id: 'Chọn khi tạo profile',
  data: 'Dữ liệu chỉ ghi sau khi qua cổng kiểm',
  remark: 'Ghi chú đánh dấu bắt buộc cho tới khi qua cổng kiểm',
});
