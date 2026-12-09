// What a NEW profile will look like, before anything is created: a list for a settings view. Every value comes
// out of the steps createProfile itself sends (new-profile-plan.js), run for every machine that can be drawn
// and across the whole range of the random draws. No API call, nothing is created.
//
// Not known here: what AdsPower fills in on its side, whether the kernel is downloaded, and the kernel's full
// build (it is read from disk at create time, so the Mac User-Agent shows a placeholder).
import { presetsForOs, pickPreset, WINDOW_FRACTIONS } from './hardware-presets.js';
import { languagesForNewProfile } from './languages.js';
import { DEFAULT_KERNEL_VERSIONS } from './kernel-settings.js';
import { shareStatus } from './kernel.js';
import { zonesForCountry, newProfileZones } from './timezones.js';
import { NOISE_FIELDS } from './noise.js';
import { REMARK_UNCHECKED } from './gate-mark.js';
import { thisHostOnlyLine, withHostOnlyLine } from './host-only-remark.js';
import { DEFAULT_GROUP_ID, FRESH_FORBIDDEN, planNewProfile, createFingerprint, pinUserAgentBuild, newProfileLanguageFields } from './new-profile-plan.js';
import { validateOverrides, applySettings, settingsPool, chosenLanguageLists, effectiveDraw, NARROWED } from './new-profile-settings.js';
import { EDITABLE, layoutFor } from './setting-options.js';
import { detectHostOs, assertHostOs, parseScreenInfoArg, hostGpuChip, macHostScreenPreset, macUiLanguageArgs, MAC_SCROLLBAR_ARG, MAC_API_SURFACE_ARG } from '../../platform/index.js';

/** Points of [0,1) the random draws are run on: fine enough to reach every entry of every pool. */
const DRAWS = Object.freeze(Array.from({ length: 60 }, (_, i) => (i + 0.5) / 60));
const LANGUAGE_VARIANTS = 20;
const BY_FIRST_LANGUAGE = '<theo ngôn ngữ đầu của từng profile>';

const onOff = (v) => (v === '1' ? 'on' : 'off');
/** A label in plain words with the code name apart, for a tooltip. */
const named = (label, tech) => ({ label, tech });
/** The code names behind an item: those of its label, then those its note or value talks about. */
const techOf = (...parts) => (parts.filter(Boolean).length ? { tech: parts.filter(Boolean).join('; ') } : {});
const item = (group, label, extra = {}) => ({ group, ...(typeof label === 'string' ? { label } : label), ...extra });
const flag = (group, label, note, noteTech) => item(group, label, { state: onOff, ...(note ? { note } : {}), ...(noteTech ? { noteTech } : {}) });

/** Labels of the items that are not payload fields: one key, one label, in the preview and in the applied list. */
const NAMES = Object.freeze({
  kernel_version: 'Phiên bản Chrome', hardware_preset: 'Cấu hình máy', host_os: 'Hệ điều hành', screen: 'Màn hình',
  dpr: 'Tỉ lệ điểm ảnh', launch_args: 'Tham số khởi chạy', timezone: 'Múi giờ', proxy: 'Proxy', group_id: 'Nhóm',
});

const ZONE_FIXED = 'Cố định theo nước của proxy, không theo IP';
const ZONE_WEIGHTED = 'Bốc một múi giờ của nước proxy theo tỉ lệ dân số ước lượng';

const G = { browser: 'Trình duyệt', machine: 'Máy', gpu: 'WebGL', noise: 'Nhiễu', screen: 'Màn hình', lang: 'Ngôn ngữ và vị trí', net: 'Mạng', device: 'Thiết bị và quyền riêng tư', profile: 'Hồ sơ AdsPower' };

/**
 * How each payload field is shown, in the order of the list. `state`: for a field with one value, on/off from it
 * (default 'fixed'). `absent`: the note of an item shown as off when this host's create does not send the field.
 */
const FIELDS = {
  browser_kernel_config: item(G.browser, 'Cách chọn nhân Chrome', { note: 'Nhân theo đúng bản Chrome trong User-Agent', noteTech: 'ua_auto' }),
  ua: item(G.browser, 'User-Agent đầy đủ', { note: 'Bản dựng đầy đủ đọc từ nhân đã tải lúc tạo; trang web thấy dạng rút gọn', absent: 'Máy này dùng User-Agent của AdsPower', absentTech: 'random_ua' }),
  random_ua: item(G.browser, 'User-Agent của AdsPower', { state: () => 'random', note: 'Chỉ chọn bản Chrome; hệ điều hành theo máy', noteTech: 'random_ua' }),
  'client_hints.platform': item(G.browser, named('Tên hệ điều hành', 'client_hints.platform')),
  'client_hints.platform_version': item(G.browser, named('Phiên bản hệ điều hành', 'client_hints.platform_version')),
  'client_hints.architecture': item(G.browser, named('Kiến trúc CPU', 'client_hints.architecture')),
  'client_hints.bitness': item(G.browser, named('Số bit', 'client_hints.bitness')),
  'client_hints.model': item(G.browser, named('Kiểu máy', 'client_hints.model')),
  'client_hints.mobile': flag(G.browser, named('Thiết bị di động', 'client_hints.mobile')),
  'client_hints.wow64': flag(G.browser, named('32 bit trên Windows', 'client_hints.wow64')),
  client_hints: item(G.browser, named('Thông tin trình duyệt', 'client_hints'), { absent: 'Máy này để AdsPower tự cấp' }),
  hardware_concurrency: item(G.machine, named('Số nhân CPU', 'hardwareConcurrency')),
  device_memory: item(G.machine, named('Bộ nhớ (GB)', 'deviceMemory')),
  webgl: item(G.gpu, 'WebGL: kiểu cấu hình', { note: 'Dùng hãng và tên card đặt ở hai mục bên dưới', noteTech: "'2' = custom" }),
  'webgl_config.unmasked_vendor': item(G.gpu, 'WebGL: hãng GPU'),
  'webgl_config.unmasked_renderer': item(G.gpu, named('WebGL: tên card', 'unmasked_renderer')),
  'webgl_config.webgpu.webgpu_switch': item(G.gpu, 'WebGPU theo WebGL', { state: (v) => (v === '0' ? 'off' : 'on'), note: 'AdsPower chỉ đổi nhãn hãng và kiến trúc của card', noteTech: "'1' theo card đã khai, '2' card thật" }),
  canvas: flag(G.noise, 'Nhiễu canvas'),
  webgl_image: flag(G.noise, 'Nhiễu ảnh WebGL'),
  audio: flag(G.noise, 'Nhiễu audio'),
  client_rects: flag(G.noise, named('Nhiễu khung chữ', 'clientRects'), 'Ghi được số nhưng chưa chứng minh có tác dụng'),
  screen_resolution: item(G.screen, named('Độ phân giải đặt sẵn', 'screen_resolution'), {
    note: (os) => (os === 'mac' ? 'Màn hình lấy theo tham số khởi chạy lưu trên profile' : 'Rút theo dạng máy: xách tay hoặc để bàn'),
    noteTech: (os) => (os === 'mac' ? "'none', --screen-info" : null),
  }),
  language: item(G.lang, named('Danh sách ngôn ngữ', 'navigator.languages'), { note: 'Ghi sau khi tạo, trước lần mở đầu; danh sách nào được chọn tính theo tên profile' }),
  language_switch: flag(G.lang, 'Ngôn ngữ theo IP', 'Tắt để AdsPower không chèn thêm tiếng Pháp', 'fr-FR'),
  page_language_switch: flag(G.lang, 'Ngôn ngữ giao diện trang'),
  automatic_timezone: flag(G.lang, 'Múi giờ theo IP proxy'),
  location_switch: flag(G.lang, 'Vị trí theo IP proxy'),
  location: item(G.lang, 'Quyền truy cập vị trí', { note: 'Trang web phải hỏi trước', noteTech: "'ask'" }),
  webrtc: item(G.net, 'Chế độ WebRTC'),
  fonts: item(G.device, 'Font', { note: 'Bộ chữ mặc định của AdsPower, được gửi rõ khi tạo', noteTech: "['all']" }),
  speech_switch: flag(G.device, 'Thay danh sách giọng đọc', 'Tắt thì dùng giọng đọc của máy'),
  media_devices: flag(G.device, 'Nhiễu âm thanh, camera'),
  mac_address_config: item(G.device, 'Địa chỉ MAC', { state: (v) => (v?.model === '0' ? 'off' : 'on') }),
  device_name_switch: flag(G.device, 'Che tên thiết bị'),
  do_not_track: item(G.device, 'Do Not Track', { note: 'Không gửi yêu cầu đừng theo dõi', noteTech: "'default', DNT" }),
};

const distinct = (values) => [...new Map(values.map((v) => [JSON.stringify(v), v])).values()];

/** webgl_config is shown field by field; every other fingerprint_config key is one item. */
function flatten(fingerprint) {
  const out = {};
  for (const [key, value] of Object.entries(fingerprint)) {
    if (key !== 'webgl_config') { out[key] = value; continue; }
    const { webgpu, ...strings } = value;
    for (const [k, v] of Object.entries(strings)) out[`webgl_config.${k}`] = v;
    for (const [k, v] of Object.entries(webgpu ?? {})) out[`webgl_config.webgpu.${k}`] = v;
  }
  return out;
}

/** Everything createProfile sends for one machine, one version and one point of the random draws. */
function payloadFor({ preset, os, version, versions, draw, languages, overrides, country }) {
  const applied = applySettings(overrides, { preset, random: () => draw });
  const plan = planNewProfile({ fp: applied.fp, preset: applied.preset, hostOs: os, random: () => draw, country });
  let sent = createFingerprint(plan.fp, version, versions, 'preview');
  if (plan.traits.pinBuild) {
    const dummy = `${version}.0.0.0`;
    sent = pinUserAgentBuild(sent, plan.fp, dummy).sent;
    sent.ua = sent.ua.replace(dummy, `<bản dựng đầy đủ của nhân ${version}>`);
  }
  const fields = { ...flatten(sent), ...newProfileLanguageFields(languages) };
  for (const [k, v] of Object.entries(plan.clientHints ?? {})) fields[`client_hints.${k}`] = v;
  // As createProfile: a Mac profile's stored screen args also carry the UI language, as two entries of their own.
  const uiLanguage = plan.traits.screen === 'screen-info' && plan.launchArgs ? macUiLanguageArgs(languages[0]) : [];
  return { fields, launchArgs: plan.launchArgs, uiLanguage };
}

function described(key, meta, values, os) {
  const pool = distinct(values);
  const single = pool.length === 1;
  const state = meta.state === onOff ? (single ? onOff(pool[0]) : 'random') : meta.state ? meta.state(pool[0]) : single ? 'fixed' : 'random';
  const note = typeof meta.note === 'function' ? meta.note(os) : meta.note;
  const noteTech = typeof meta.noteTech === 'function' ? meta.noteTech(os) : meta.noteTech;
  return { key, group: meta.group, label: meta.label, ...techOf(meta.tech, noteTech), value: state === 'random' ? pool : pool[0], state, ...(note ? { note } : {}) };
}

/** Screen, DPR and the stored launch args, read back from the args the planner built. */
function screenItems(payloads) {
  const args = payloads.map((p) => p.launchArgs ?? []);
  const nameOf = (a) => a.split('=')[0];
  const names = distinct(args.flat().map(nameOf));
  if (!names.length) return [{ key: 'launch_args', group: G.screen, label: NAMES.launch_args, value: null, state: 'off' }];
  let varies = false;
  const shown = names.map((name) => {
    const seen = distinct(args.map((list) => list.find((a) => nameOf(a) === name) ?? null));
    if (seen.length === 1) return seen[0];
    varies = true;
    return `${name}=<rút theo từng profile>`;
  });
  // Two entries that only mean something together: not matched by switch name like the rest.
  const spoken = distinct(payloads.map((p) => p.uiLanguage));
  const sample = spoken.find((pair) => pair.length);
  if (sample) {
    varies ||= spoken.length > 1;
    shown.push(sample[0], spoken.length > 1 ? BY_FIRST_LANGUAGE : sample[1]);
  }
  const screens = args.map((list) => parseScreenInfoArg(list)).filter(Boolean);
  const scale = distinct(args.map((list) => list.find((a) => a.startsWith('--force-device-scale-factor='))?.split('=')[1]).filter(Boolean));
  const dprs = screens.length ? distinct(screens.map((s) => s.dpr)) : scale.map(Number);
  const out = [];
  if (screens.length) {
    const sizes = distinct(screens.map((s) => `${s.width}x${s.height}`));
    const note = 'Khai một màn; mở hiện cửa sổ thì trang thấy màn hình thật của máy này';
    out.push(described('screen', item(G.screen, NAMES.screen, { note }), sizes));
  }
  if (dprs.length) out.push(described('dpr', item(G.screen, named(NAMES.dpr, 'devicePixelRatio'), screens.length ? { note: 'Khi mở ẩn' } : {}), dprs));
  const windows = !screens.length && args.some((list) => list.some((a) => a.startsWith('--window-size=')));
  out.push({
    key: 'launch_args', group: G.screen, label: NAMES.launch_args, value: shown, state: varies ? 'random' : 'fixed',
    note: windows ? `Ghi sau khi tạo; cửa sổ bằng ${WINDOW_FRACTIONS.join(' / ')} của độ phân giải` : `Ghi sau khi tạo; kích thước, vị trí cửa sổ và Dock rút theo từng profile${sample ? '; giao diện trình duyệt theo ngôn ngữ đầu' : ''}`,
  });
  return out;
}

/**
 * @param {object} args
 * @param {string} args.country           country of the proxy's exit IP (ISO-3166 alpha-2)
 * @param {'windows'|'mac'} [args.os]     host OS (default: this computer)
 * @param {{versions:{version:string, weight:number}[]}} [args.kernelSettings] ads.getKernelSettings(); default:
 *        the built-in list (the saved file is not read here)
 * @param {object} [args.preset]          describe this one machine instead of the whole pool
 * @param {string|null} [args.hostChip]   macOS: the GPU chip the pool is limited to (default: this computer's,
 *        read as createProfile reads it)
 * @param {'laptop'|'desktop'|null} [args.hostForm] macOS: only machines of this form (default: this computer's;
 *        null: both forms)
 * @param {object} [args.settings]        the saved choices (ads.getNewProfileSettings().overrides): applied as
 *        createProfile applies them, and the changed items get overridden: true. Default: none
 * @returns {{key:string, group:string, label:string, tech?:string, value:any, state:'on'|'off'|'fixed'|'random', note?:string}[]}
 *   value: what is sent; when state is 'random', the list of what can be sent (or a text where only AdsPower knows)
 * @throws what createProfile throws for the same input: COUNTRY_UNKNOWN, UNSUPPORTED_HOST, no preset with a weight,
 *         ZERO_TOTAL (kernel list)
 */
export function describeNewProfile({ country, os, kernelSettings, preset: named_, hostChip, hostForm, hostLayout: given, settings: overrides = {} } = {}) {
  const hostLayout = layoutFor({ os, hostChip, hostForm, hostLayout: given });
  const here = (p) => macHostScreenPreset(p, hostLayout);
  const preset = named_ ? here(named_) : named_;
  const hostOs = assertHostOs(os ?? detectHostOs());
  const set = Object.keys(overrides ?? {}).length > 0;
  const chip = !set || hostChip !== undefined ? hostChip : (hostOs === 'mac' ? hostGpuChip() : null);
  const host = { os: hostOs, hostChip: chip, hostForm, hostLayout };
  if (set) validateOverrides(overrides, host);
  const table = preset ? [preset] : settingsPool(overrides, presetsForOs(hostOs, { hostChip: chip, hostForm }).map(here));
  const pool = preset ? [preset] : table.filter((p) => p.weight > 0);
  if (!pool.length) pickPreset(table); // throws the create path's error
  if (preset && preset.os !== hostOs) throw new Error(`createProfile: preset ${preset.key} is a ${preset.os} machine but this host is ${hostOs}`);
  const wholeTable = distinct(Array.from({ length: LANGUAGE_VARIANTS }, (_, variant) => languagesForNewProfile({ country, variant })));
  const languageLists = chosenLanguageLists(overrides, country) ?? wholeTable;

  const settings = kernelSettings ?? { versions: DEFAULT_KERNEL_VERSIONS };
  const versions = settings.versions.map((v) => v.version);
  const { share } = shareStatus(settings.versions, []);
  const drawn = Object.entries(share).map(([version, s]) => ({ version, share: s }));

  const payloads = pool.flatMap((p) => drawn.flatMap(({ version }) => DRAWS.map((draw, i) =>
    payloadFor({ preset: p, os: hostOs, version, versions, draw, overrides, country, languages: languageLists[i % languageLists.length] }))));

  const keys = distinct(payloads.flatMap((p) => Object.keys(p.fields)));
  const known = Object.keys(FIELDS);
  const ordered = [...known, ...keys.filter((k) => !known.includes(k))];
  const fieldItems = ordered.flatMap((key) => {
    if (key === 'timezone') return []; // its own item below, with every zone the country can get
    const meta = FIELDS[key] ?? item('Khác', key);
    const values = payloads.filter((p) => p.fields[key] !== undefined).map((p) => p.fields[key]);
    if (values.length) return [described(key, meta, values, hostOs)];
    // client_hints as a whole is only listed when none of its fields is sent.
    const covered = keys.some((k) => k.startsWith(`${key}.`));
    return meta.absent && !covered ? [{ key, group: meta.group, label: meta.label, ...techOf(meta.tech, meta.absentTech), value: null, state: 'off', note: meta.absent }] : [];
  });

  const oneChip = new Set(pool.map((p) => p.chip)).size === 1;
  const poolNote = preset ? 'Chỉ mô tả cấu hình được chỉ định'
    : hostOs !== 'mac' ? undefined
      : !oneChip ? 'Danh sách này chưa giới hạn theo chip của máy'
        : new Set(pool.map((p) => p.form)).size === 1 ? 'Mac chỉ rút máy cùng chip và cùng dạng với máy này' : 'Mac chỉ rút máy cùng chip với máy này';
  const totalWeight = pool.reduce((s, p) => s + p.weight, 0);
  const machines = pool.map((p) => ({ key: p.key, label: p.label, share: totalWeight ? p.weight / totalWeight : 1 }));
  const zones = zonesForCountry(country);
  const fixedZones = newProfileZones(country);
  const plain = (key, group, label, value, state, note, noteTech) => {
    const words = typeof label === 'string' ? { label } : label;
    return { key, group, label: words.label, ...techOf(words.tech, noteTech), value, state, ...(note ? { note } : {}) };
  };
  const afterGroup = (items, group, extra) => {
    const at = items.findLastIndex((i) => i.group === group);
    items.splice(at < 0 ? items.length : at + 1, 0, ...extra);
  };

  const items = [
    plain('kernel_version', G.browser, NAMES.kernel_version, drawn, drawn.length > 1 ? 'random' : 'fixed',
      `${kernelSettings ? 'Tỉ lệ theo cài đặt được truyền vào' : 'Tỉ lệ theo danh sách mặc định, chưa đọc cài đặt đã lưu'}; khi có nhiều bản, lượt bốc kế tiếp còn tùy số profile đã tạo. Chưa kiểm nhân đã tải hay chưa`),
    ...fieldItems.filter((i) => i.group === G.browser),
    plain('hardware_preset', G.machine, NAMES.hardware_preset, machines, machines.length > 1 ? 'random' : 'fixed', poolNote),
    plain('host_os', G.machine, NAMES.host_os, hostOs === 'mac' ? 'macOS (Apple Silicon)' : 'Windows x64', 'fixed', 'Luôn theo máy này'),
    ...fieldItems.filter((i) => i.group !== G.browser),
  ];
  afterGroup(items, G.noise, [plain('noise_seeds', G.noise, named('Số nhiễu của profile', Object.keys(NOISE_FIELDS).join(', ')),
    'AdsPower cấp riêng cho từng profile; khoảng giá trị: chưa xác định', 'random', 'Không gửi khi tạo mới')]);
  afterGroup(items, G.screen, screenItems(payloads));
  afterGroup(items, G.lang, [fixedZones
    ? plain('timezone', G.lang, NAMES.timezone, fixedZones.length === 1 ? fixedZones[0].zone : fixedZones.map((z) => z.zone),
      fixedZones.length === 1 ? 'fixed' : 'random', fixedZones.length === 1 ? ZONE_FIXED : ZONE_WEIGHTED, "automatic_timezone '0'")
    : plain('timezone', G.lang, NAMES.timezone, zones, 'random', 'AdsPower đặt theo IP proxy')]);
  items.push(
    plain('proxy', G.profile, NAMES.proxy, 'Bắt buộc phải chọn proxy', 'on', 'Không có proxy mặc định', 'proxyid, user_proxy_config'),
    plain('group_id', G.profile, NAMES.group_id, DEFAULT_GROUP_ID, 'fixed', 'Mặc định khi không chọn nhóm: chưa phân nhóm', "'0' = Ungrouped"),
    plain('data', G.profile, named('Dữ liệu nạp khi tạo', FRESH_FORBIDDEN.join(', ')), null, 'off', 'Tạo rỗng; ghi dữ liệu sau khi kiểm'),
    plain('remark', G.profile, 'Ghi chú chờ kiểm', withHostOnlyLine(REMARK_UNCHECKED, thisHostOnlyLine(hostChip)), 'on', 'Gửi kèm khi tạo', 'createProfile'),
  );
  const changed = new Set(Object.keys(overrides ?? {})
    .filter((key) => !EDITABLE[key].byCountry || chosenLanguageLists(overrides, country))
    .map((key) => EDITABLE[key].describes(hostOs)));
  // A screen choice also takes out the machines that have none of the chosen sizes.
  const narrowed = !preset && overrides?.screens
    && effectiveDraw(overrides, host).machines.length < effectiveDraw({ hardware_preset: overrides.hardware_preset }, host).machines.length;
  return items.map((i) => {
    if (narrowed && i.key === 'hardware_preset') return { ...i, overridden: true, note: NARROWED };
    return changed.has(i.key) ? { ...i, overridden: true } : i;
  });
}

// ---- what one new profile was given --------------------------------------

const ON_OFF = Object.freeze({ 1: 'Bật', 0: 'Tắt' });
/** Sent codes in the words a person reads (the settings screen's own where it has them). A code not here is shown as sent. */
const WORDS = Object.freeze({
  webrtc: { forward: 'Chuyển tiếp qua proxy', proxy: 'Theo proxy', disabled: 'Tắt WebRTC', local: 'Dùng mạng thật' },
  speech_switch: { 0: 'Giọng của máy', 1: 'Danh sách thay thế' },
  'webgl_config.webgpu.webgpu_switch': { 1: 'Theo card đã khai', 0: 'Tắt WebGPU', 2: 'Card thật của máy' },
  webgl: { 2: 'Tự khai' },
  location: { ask: 'Hỏi trước', allow: 'Cho phép', block: 'Chặn' },
  do_not_track: { default: 'Không gửi', true: 'Bật', false: 'Tắt' },
  screen_resolution: { none: 'Theo màn hình khai' },
});
const MAC_MODES = Object.freeze({ 1: 'Thay địa chỉ', 0: 'Của máy thật' });

const word = (table, v) => (Object.hasOwn(table, v) ? table[v] : v);
/** A value is never empty: a field sent with nothing in it reads as a dash. */
const orDash = (v) => (v === '' ? '—' : v);
/** The machine's name alone: "Apple M4 Max", "Mac Studio · Apple M4 Max", "Laptop". Cores and card stay in tech. */
const machineName = (label, os) => {
  const parts = String(label).split(' · ');
  return orDash((os === 'mac' ? parts.filter((p) => !/^\d+ cores?$/.test(p)).join(' · ') : parts[0]) ?? '');
};
/** Only text and numbers are ever turned into text: nothing nested comes along. */
const plainText = (v) => (['string', 'number', 'boolean'].includes(typeof v) ? String(v) : '');
const listText = (v, glue = ', ') => [v].flat().map(plainText).filter(Boolean).join(glue);

/** The sent value of one field as one string, or undefined for a shape that is not shown. */
function shownText(key, value, isFlag) {
  if (key === 'browser_kernel_config') return value?.version === 'ua_auto' ? 'Theo User-Agent' : value?.version ? `Chrome ${plainText(value.version)}` : undefined;
  if (key === 'random_ua') return value?.ua_version ? [`Chrome ${listText(value.ua_version, ' / ')}`, listText(value.ua_system_version ?? [], ' / ')].filter(Boolean).join(', ') : undefined;
  if (key === 'mac_address_config') {
    if (value?.model === undefined) return undefined;
    const address = plainText(value.address);
    return `${word(MAC_MODES, plainText(value.model))}${address ? ` (${address})` : ''}`;
  }
  if (Array.isArray(value)) return key === 'fonts' && listText(value) === 'all' ? 'Mặc định của AdsPower' : listText(value);
  if (value === null || typeof value === 'object') return undefined;
  if (key === 'screen_resolution' && /^\d+_\d+$/.test(value)) return String(value).replace('_', 'x');
  const table = WORDS[key] ?? (isFlag ? ON_OFF : null);
  return table ? word(table, String(value)) : String(value);
}

// Every switch a new profile gets, each in a strict shape of its own: what was sent is shown, anything else is not.
// --blink-settings is only sent for a Mac whose scroll bars are always shown, and only as one fixed text.
const ARG_SHAPES = [
  /^--window-size=\d{2,5},\d{2,5}$/, /^--window-position=-?\d{1,5},-?\d{1,5}$/, /^--force-device-scale-factor=\d(\.\d{1,3})?$/,
  /^--force-color-profile=[a-z0-9-]{1,40}$/,
];
/** The Blink features a plan really turns off (src/platform); any other name is left out of what is shown. */
const BLINK = '--disable-blink-features=';
const BLINK_NAMES = new Set(MAC_API_SURFACE_ARG.slice(BLINK.length).split(','));
const knownBlink = (arg) => {
  const names = arg.startsWith(BLINK) ? arg.slice(BLINK.length).split(',').filter((n) => BLINK_NAMES.has(n)) : [];
  return names.length ? `${BLINK}${names.join(',')}` : null;
};
const SCREEN_BLOCK = /^(-?\d{1,6},-?\d{1,6} )?\d{2,5}x\d{2,5}( (devicePixelRatio|colorDepth|workAreaTop|workAreaBottom|workAreaLeft|workAreaRight|isInternal)=\d{1,5}(\.\d{1,3})?)*( label='[^'{}]*')?$/;
/** A monitor's name; anything that could write an address or a login is left out of it. */
const MONITOR_NAME = /^[\p{L}\p{N} ._()+#"-]{0,60}$/u;

function screenInfo(arg) {
  const m = /^--screen-info=((?:\{[^{}]*\})+)$/.exec(arg);
  if (!m) return null;
  const blocks = m[1].slice(1, -1).split('}{');
  if (!blocks.every((b) => SCREEN_BLOCK.test(b))) return null;
  return `--screen-info=${blocks.map((b) => `{${b.replace(/ label='([^']*)'$/, (all, name) => (MONITOR_NAME.test(name) ? all : ''))}}`).join('')}`;
}

/** The launch args that may be shown, each on its own: a switch not listed, or not in its usual shape, is dropped. */
export function shownLaunchArgs(args) {
  const list = [args ?? []].flat().map(plainText);
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const arg = list[i];
    if (arg === '-AppleLanguages') {
      if (/^\([A-Za-z]{2,3}(-[A-Za-z0-9]{2,4})?\)$/.test(list[i + 1] ?? '')) out.push(arg, list[++i]);
    } else if (arg === MAC_SCROLLBAR_ARG || ARG_SHAPES.some((shape) => shape.test(arg))) out.push(arg);
    else if (knownBlink(arg)) out.push(knownBlink(arg));
    else if (screenInfo(arg)) out.push(screenInfo(arg));
  }
  return out;
}

/**
 * What ONE new profile was given, with describeNewProfile's keys, groups and labels: the values sent, not what could be
 * drawn. Every value is one string (compare with ===) in the words a person reads, and the order is the same for every
 * profile. Only the fields listed above and the launch switches listed here are taken from what was sent, so nothing
 * else a caller put into a create (noise seeds, cookie, password, 2FA key, proxy login, remark) can come through.
 * @param {object} sent
 * @param {'windows'|'mac'} sent.os
 * @param {{key:string, label:string}} sent.preset   the machine drawn
 * @param {string} sent.version                      Chrome version
 * @param {object} sent.body                         the create-browser body as sent
 * @param {object} sent.languageFields               the language fields written after create
 * @param {object|null} sent.clientHints             the client hints written after create
 * @param {string[]|null} sent.launchArgs            the launch args stored after create
 * @param {string|null} sent.country
 * @returns {{key:string, group:string, label:string, tech?:string, value:string, state:'on'|'off'|'fixed'}[]}
 */
export function appliedItems({ os, preset, version, body, languageFields, clientHints, launchArgs, country }) {
  const fields = { ...flatten(body.fingerprint_config ?? {}), ...languageFields };
  for (const [k, v] of Object.entries(clientHints ?? {})) fields[`client_hints.${k}`] = v;
  const entry = (key, group, words, value, state = 'fixed', noteTech) => {
    const { label, tech } = typeof words === 'string' ? { label: words } : words;
    return { key, group, label, ...techOf(tech, noteTech), value, state };
  };
  const items = [
    entry('kernel_version', G.browser, NAMES.kernel_version, `Chrome ${version}`),
    entry('hardware_preset', G.machine, named(NAMES.hardware_preset, `${preset.key}; ${preset.label}`), machineName(preset.label, os)),
    entry('host_os', G.machine, NAMES.host_os, os === 'mac' ? 'macOS (Apple Silicon)' : 'Windows x64'),
  ];
  for (const [key, meta] of Object.entries(FIELDS)) {
    if (fields[key] === undefined) continue;
    const isFlag = meta.state === onOff || key === 'mac_address_config' || key === 'webgl_config.webgpu.webgpu_switch';
    const value = shownText(key, fields[key], isFlag);
    if (value === undefined) continue;
    const state = isFlag ? meta.state(fields[key]) : 'fixed';
    const noteTech = typeof meta.noteTech === 'function' ? meta.noteTech(os) : meta.noteTech;
    items.push(entry(key, meta.group, { label: meta.label, tech: meta.tech }, orDash(value), state, noteTech));
  }
  const args = shownLaunchArgs(launchArgs);
  const screen = parseScreenInfoArg(args);
  const scale = args.find((a) => a.startsWith('--force-device-scale-factor='))?.split('=')[1];
  // A pinned resolution (Windows) is already the item screen_resolution, as in the preview.
  if (screen) items.push(entry('screen', G.screen, NAMES.screen, `${screen.width}x${screen.height}`));
  if (screen || scale) items.push(entry('dpr', G.screen, named(NAMES.dpr, 'devicePixelRatio'), String(screen ? screen.dpr : Number(scale))));
  items.push(entry('launch_args', G.screen, NAMES.launch_args, args.length ? args.join(' ') : 'Không có', args.length ? 'fixed' : 'off'));
  // A fixed zone of the proxy's country (new-profile-plan.js). Without one, AdsPower sets it from the proxy's IP and
  // nothing here reads it back.
  const zone = plainText(fields.timezone);
  if (fields.automatic_timezone === '0' && /^[A-Za-z]+(\/[A-Za-z0-9_+-]+){1,2}$/.test(zone)) items.push(entry('timezone', G.lang, named(NAMES.timezone, `timezone ${zone}`), zone.replaceAll('_', ' '), 'fixed', "automatic_timezone '0'"));
  else if (fields.automatic_timezone === '1') items.push(entry('timezone', G.lang, NAMES.timezone, `Theo IP proxy${/^[A-Z]{2}$/.test(country ?? '') ? ` (${country})` : ''}`));
  const inline = body.user_proxy_config?.proxy_soft;
  const saved = plainText(body.proxyid);
  items.push(
    entry('proxy', G.profile, NAMES.proxy, saved ? (/^\d+$/.test(saved) ? `#${saved}` : saved === 'random' ? 'Ngẫu nhiên trong kho' : 'Proxy đã lưu') : !inline || inline === 'no_proxy' ? 'Không dùng proxy' : 'Proxy ghi trong profile'),
    entry('group_id', G.profile, NAMES.group_id, ['', '0'].includes(plainText(body.group_id)) ? 'Chưa phân nhóm' : `#${plainText(body.group_id)}`),
  );
  const order = Object.values(G);
  const at = (i) => (order.indexOf(i.group) + 1 || order.length + 1);
  return items.sort((a, b) => at(a) - at(b));
}
