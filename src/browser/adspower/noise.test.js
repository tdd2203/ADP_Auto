import test from 'node:test';
import assert from 'node:assert/strict';
import { readBrowserProcess, launchSettings, readGpuLaunch } from './noise.js';

const STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const ADS = 'hTy1bfRJz4nLPcBCO7WtmNIaGvVeul5Zo8kq32UxrYw_-0gsjp96SDFXQiEMKdHA';
const encode = (o) => [...Buffer.from(JSON.stringify(o)).toString('base64')].map((c) => (STD.includes(c) ? ADS[STD.indexOf(c)] : c)).join('');

// Made-up values only.
const SECRETS = ['proxy.secret.test', 'proxyuser1', 'proxypass1', 'apikey1', 'cookies-file-1', '203.0.113.7', 'ws://127.0.0.1:9', 'enckey1', '10.9.8.7'];
const PARAMS = {
  CanvasMark: '11', WebGLMark: '22', AudioFp: -33, ClientRectFp: 44, Langs: 'vi-VN,vi,en', ScreenSize: '1920,1080',
  ProxyUser: 'proxyuser1', ProxyPassword: 'proxypass1', WebRTCAddress: '203.0.113.7', WebRTCLocalAddress: '10.9.8.7',
  CookiesFile: 'cookies-file-1', StaticConfig: 'x:/static', Geoposition: '203.0.113.7', HardwareConcurrency: 16,
};
const STATIC = {
  MacAddress: '00-11-22-33-44-55', DeviceName: 'PC-TEST1', TTSEngines: [{ name: 'a' }], WebRTCStun: 'stun:203.0.113.7',
  GOOGLE_API_KEY: 'apikey1', EncryptedKey: 'enckey1', ProxyChain: { host: 'proxy.secret.test' }, ws: 'ws://127.0.0.1:9',
  MediaDevices: [{ kind: 'audioinput', label: 'apikey1' }],
  MediaDevicesMask: [
    { kind: 'audioinput', deviceId: 'default' }, { kind: 'audioinput', deviceId: 'communications' }, { kind: 'audioinput', deviceId: 'a' },
    { kind: 'audioinput', deviceId: 'b' }, { kind: 'videoinput', deviceId: 'c' }, { kind: 'audiooutput', deviceId: 'default' },
    { kind: 'audiooutput', deviceId: 'd' },
  ],
};
const line = (params = PARAMS) => `SunBrowser.exe --proxy-server=http://proxyuser1:proxypass1@proxy.secret.test:80 --window-size=1152,648 ` +
  `--force-device-scale-factor=1 --extended-parameters=${encode(params)} --remote-debugging-address=ws://127.0.0.1:9`;
const read = (options = {}) => readBrowserProcess('abc1', { tries: 1, commandLine: async () => line(), readFile: () => encode(STATIC), ...options });

test('without settings: exactly the old shape, and StaticConfig is not read', async () => {
  const old = {
    seeds: { canvas_id: 11, webgl_image_id: 22, audio_id: -33, client_rects_id: 44 },
    switches: { scaleFactor: '1', windowSize: '1152,648' },
  };
  const readFile = () => assert.fail('read a file');
  assert.deepEqual(await read({ readFile }), old);
  assert.deepEqual(await read({ readFile, settings: false }), old);
});

test('with settings: the old values plus exactly the allow-listed launch fields', async () => {
  const r = await read({ settings: true });
  assert.deepEqual(Object.keys(r), ['seeds', 'switches', 'launch']);
  assert.deepEqual(r.launch, {
    langs: 'vi-VN,vi,en', screenSize: '1920,1080', webrtcDisabled: false, webrtcAddress: true, webrtcStun: true, webrtcPolicy: false,
    speechReplaced: true, mediaDevices: true, mediaMask: { audioinput: 2, videoinput: 1, audiooutput: 1 },
    macAddress: '00-11-22-33-44-55', deviceName: 'PC-TEST1', webgpu: null,
  });
});

test('webgpu: each measured mode, and unknown when the WebGLFP file cannot be read', async () => {
  const gl = { UNMASKED_VENDOR_WEBGL: 'Google Inc. (Intel)', UNMASKED_RENDERER_WEBGL: 'ANGLE (Intel, X)', SUPPORTED_EXTENSIONS: [] };
  const mode = async (file, switches = '') => (await read({
    settings: true, commandLine: async () => `${line({ ...PARAMS, WebGLFP: 'x:/glfp' })} ${switches}`,
    readFile: (f) => (f === 'x:/glfp' ? (typeof file === 'string' ? file : JSON.stringify(file)) : encode(STATIC)),
  })).launch.webgpu;
  assert.equal(await mode({ ...gl, GPUAdapterInfo: { vendor: 'intel', architecture: 'gen-12lp' } }), 'match');
  assert.equal(await mode(gl), 'real');
  assert.equal(await mode(gl, '--disable-features=WebGPU,WebGPUService,Other'), 'disabled');
  assert.equal(await mode(gl, '--disable-features=WebGPUService,Other'), 'real');
  for (const f of ['proxypass1 not json', '', 'null', '{}']) assert.equal(await mode(f), null);
  assert.equal((await read({ settings: true })).launch.webgpu, null);
});

test('no proxy credential, key, cookie path, IP or ws endpoint is returned', async () => {
  const text = JSON.stringify(await read({ settings: true }));
  for (const s of SECRETS) assert.ok(!text.includes(s), `leaked ${s}`);
});

test('an allowed field with an unexpected value throws, echoing nothing: it never reads as absent', () => {
  for (const [p, s] of [[{ ScreenSize: 'http://proxyuser1@h' }, {}], [{ Langs: 'proxyuser1:b@c' }, {}], [{}, { MacAddress: 'proxypass1' }], [{}, { DeviceName: 'proxyuser1:p@h' }]]) {
    assert.throws(() => launchSettings(p, s, ''), (e) => e.message === 'unexpected launch value');
  }
  assert.equal(launchSettings({}, {}, '').macAddress, null);
});

test('unreadable StaticConfig: an error that echoes nothing', async () => {
  for (const readFile of [() => { throw new Error('ENOENT proxypass1'); }, () => 'proxypass1 proxyuser1']) {
    await assert.rejects(read({ settings: true, readFile }), (e) => {
      assert.match(e.message, /launch settings/);
      return SECRETS.every((s) => !e.message.includes(s)) && !e.cause;
    });
  }
});

test('readGpuLaunch: only the GPU allow-list leaves; secrets in the blob, the file or the command line never do', async () => {
  const blob = { WebGLFP: 'C:/fp.json', ProxyPassword: 'secret-pass', CanvasMark: 1 };
  const cmd = `chrome.exe --proxy-server=http://user:secret-pass@1.2.3.4:8000 --disable-features=WebGPU,Foo --use-angle=d3d11 --extended-parameters=${encode(blob)} --user-data-dir=C:/x`;
  const fp = {
    UNMASKED_VENDOR_WEBGL: 'Google Inc. (Intel)', UNMASKED_RENDERER_WEBGL: 'ANGLE (Intel, X)', GPUAdapterInfo: { vendor: 'intel', architecture: 'gen-12lp', token: 'secret-pass' },
    SUPPORTED_EXTENSIONS: ['EXT_a', 'bad value; secret-pass'], ProxyUser: 'secret-pass',
  };
  const r = await readGpuLaunch('abc1', { commandLine: async () => cmd, readFile: () => JSON.stringify(fp) });
  assert.doesNotMatch(JSON.stringify(r), /secret-pass|1\.2\.3\.4|user-data-dir/);
  assert.deepEqual(r.webglFp.GPUAdapterInfo, { vendor: 'intel', architecture: 'gen-12lp' });
  assert.deepEqual(r.webglFp.SUPPORTED_EXTENSIONS, ['EXT_a']);
  assert.deepEqual(r.webglFp.otherKeys, ['ProxyUser']);
  assert.deepEqual(r.gpuSwitches, { 'disable-features': 'WebGPU,Foo', 'use-angle': 'd3d11' });
  // An unreadable file is "not known" (null), and no process is an error that names only the profile.
  assert.equal((await readGpuLaunch('abc1', { commandLine: async () => cmd, readFile: () => { throw new Error('x'); } })).webglFp, null);
  await assert.rejects(readGpuLaunch('abc1', { commandLine: async () => '' }), /abc1/);
});
