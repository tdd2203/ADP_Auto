import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildScoreFacts } from './score-facts.js';

const bundle = {
  exported_at: '2026-12-06T16:05:46.181Z',
  fingerprint: { measured: { userAgent: 'UA', platform: 'MacIntel', languages: 'vi-VN,vi', hardwareConcurrency: 16, deviceMemory: 32, screen: '3840 2160 3840 2060 24 1', timezone: 'Asia/Saigon', webgl: '{"vendor":"V","renderer":"R"}', voices: '199: x', fonts: '13: a' }, client_hints: { architecture: 'arm', bitness: '64', platform: 'macOS', platform_version: '27.2.1' } },
  config: { ua: 'Mozilla/5.0 Chrome/155.0.8059.40 Safari/537.36', kernel: { version: '155' }, user_proxy_config: { proxy_user: 'u', proxy_password: 'secret-pass' } },
  cookies: [{ name: 'sid', value: 'cookie-secret' }],
};

test('values come from the bundle, the score keeps priority, secrets never appear', () => {
  const f = buildScoreFacts({ profile: { country: 'VN', proxy: { host: 'h', port: '1' } }, score: { at: 1, groups: [{ key: 'hardware', value: '8 nhân · 8 GB' }] }, gate: { identity: { canvasSeed: 5, audioSeed: 6, canvas: 'c', audio: 'a' } }, bundle });
  assert.equal(f.groups.version.value, 'UA 155.0.8059.40 · nhân 155');
  assert.equal(f.groups.hardware.value, '8 nhân · 8 GB');
  assert.equal(f.groups.arch.value, 'arm · 64 bit');
  assert.equal(f.groups.voices.value, '199 giọng');
  assert.equal(f.groups.canvasStable.value, 'canvas c');
  assert.equal(f.groups.webgpu.value, null);
  assert.ok(f.groups.webgpu.why);
  assert.doesNotMatch(JSON.stringify(f), /secret|cookie-secret/);
});

test('no bundle: nothing is invented, each empty group says why', () => {
  const f = buildScoreFacts({ profile: { country: 'VN' }, score: { groups: [] }, os: 'macOS' });
  assert.equal(f.groups.version.value, null);
  assert.equal(f.groups.timezone.value, null);
  assert.match(f.groups.version.why, /./);
  assert.equal(f.groups.osIdentity.value, 'macOS');
});

test('expected column carries real values, sources list both origins, measuredAt is set', async () => {
  const { buildScoreFacts } = await import('./score-facts.js');
  const bundle = {
    exported_at: '2026-12-06T16:05:00Z',
    config: { kernel: { version: '155' }, fingerprint_config: { hardware_concurrency: 16, device_memory: 32, webgl_config: { unmasked_vendor: 'Google Inc. (Apple)', unmasked_renderer: 'ANGLE (Apple)' } } },
    fingerprint: { client_hints: { architecture: 'arm', bitness: '64', platform: 'macOS', platform_version: '27.2.1' }, measured: { userAgent: 'x Chrome/155.0.1', uaData: JSON.stringify({ architecture: 'arm', bitness: '64', platform: 'macOS', platformVersion: '27.2.1' }), platform: 'MacIntel' } },
    settings: { languages: ['vi-VN', 'vi'] },
  };
  const f = buildScoreFacts({ bundle, os: 'macOS' });
  assert.ok(f.measuredAt);
  assert.match(f.groups.version.expect, /Chrome 155/);
  assert.match(f.groups.gpuLabel.expect, /Google Inc\. \(Apple\)/);
  assert.match(f.groups.hardware.expect, /16 nhân/);
  assert.match(f.groups.osIdentity.source, /AdsPower \+ gói xuất/);
  assert.equal(f.groups.languages.expect, 'vi-VN,vi (đã lưu)');
});

test('no seeds: noise rows say no value (never "false"), OS identity has no repeated word', async () => {
  const { buildScoreFacts } = await import('./score-facts.js');
  const f = buildScoreFacts({ os: 'macOS', bundle: { exported_at: '2026-12-06T16:05:00Z', fingerprint: { measured: { platform: 'MacIntel', uaData: JSON.stringify({ platform: 'macOS' }) } } } });
  assert.equal(f.groups.dedup.value, null);
  assert.equal(f.general.find((x) => x.key === 'noise').value, null);
  assert.equal(f.groups.osIdentity.value, 'macOS · MacIntel');
  assert.ok(!JSON.stringify(f).includes('false'));
});

// Owner 2026-12-08: a profile with no bundle showed "Chưa đo" everywhere. An open one gives what it was launched with.
test('an open profile with no bundle: seeds, languages, screen, WebGL and kernel come from its browser', async () => {
  const { liveFacts: lf, buildScoreFacts: build } = await import('./score-facts.js');
  const live = lf({
    process: { seeds: { canvas_id: 6598, webgl_image_id: 4756, audio_id: -1, client_rects_id: -1922 }, switches: { windowSize: '2112,1788', screenInfo: '{0,0 3840x2160 colorDepth=24}{0,2160 2560x1440 colorDepth=24}', colorProfile: 'display-p3-d65' }, launch: { langs: 'vi-VN,vi', macAddress: 'AA-BB-CC-DD-EE-FF', deviceName: 'Máy' } },
    gpu: { webglFp: { UNMASKED_VENDOR_WEBGL: 'Google Inc. (Apple)', UNMASKED_RENDERER_WEBGL: 'ANGLE (Apple, M4)', GPUAdapterInfo: { vendor: 'apple', architecture: 'metal-3' } } },
    engine: '155.0.8059.40', at: Date.UTC(2026, 11, 8, 3, 0),
  });
  assert.equal(JSON.stringify(live).includes('AA-BB'), false); // never the MAC address or device name
  const f = build({ live, liveUa: 'Mozilla/5.0 Chrome/155.0.8059.40 Safari/537.36' });
  const v = Object.fromEntries(f.general.map((x) => [x.key, x.value]));
  assert.equal(v.noise, 'canvas 6598 · ảnh WebGL 4756 · audio -1 · clientRects -1922');
  assert.equal(v.languages, 'vi-VN,vi');
  assert.equal(v.screen, '2 màn · 3840×2160 · cửa sổ 2112×1788 · display-p3-d65');
  assert.equal(v.gpu, 'Google Inc. (Apple) · ANGLE (Apple, M4)');
  assert.equal(v.webgpu, 'apple · metal-3');
  assert.match(v.kernel, /nhân 155 · bản 155\.0\.8059\.40/);
  assert.match(f.general.find((x) => x.key === 'noise').source, /^trình duyệt đang mở/);
  assert.equal(f.groups.webgpu.value, 'apple · metal-3');
  assert.match(f.groups.version.value, /nhân 155/);
  // Closed and no bundle: says why, and what would give the value.
  const closed = build({});
  assert.equal(closed.general.find((x) => x.key === 'gpu').why, 'mở profile hoặc lưu dữ liệu để đọc');
});

test('the page behind a dialog does not scroll with it', () => {
  const css = fs.readFileSync(new URL('./public/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.dialog, \.dialog :is\(\.dlg-body, \.q2-body\) \{ overscroll-behavior: contain; \}/);
  assert.match(css, /html:has\(\.dialog:modal\) \{ overflow: hidden; \}/);
});
