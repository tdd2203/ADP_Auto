// Host GPU vendor from Win32_VideoController JSON. Pure, runs on any OS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVideoControllers, singleGpuVendor } from './gpu-vendor.js';

const one = (name, pnp) => ({ Name: name, PNPDeviceID: pnp });
const vendorOf = (list) => singleGpuVendor(parseVideoControllers(JSON.stringify(list)));

test('one adapter (PowerShell prints an object, not an array)', () => {
  const out = JSON.stringify(one('Intel(R) Arc(TM) 140T GPU', 'PCI\\VEN_8086&DEV_7D51&SUBSYS_00000000&REV_04\\3&11583659&0&10'));
  assert.deepEqual(parseVideoControllers(out).map((a) => a.vendor), ['intel']);
  assert.equal(singleGpuVendor(parseVideoControllers(out)), 'intel');
});

test('vendor from the PCI vendor id, case-insensitive; NVIDIA and AMD', () => {
  assert.equal(vendorOf([one('NVIDIA GeForce RTX 4060', 'PCI\\VEN_10DE&DEV_2882&SUBSYS_40F11458&REV_A1\\4&1')]), 'nvidia');
  assert.equal(vendorOf([one('AMD Radeon RX 7600', 'pci\\ven_1002&dev_7480&subsys_0e321da2&rev_cf\\6&2')]), 'amd');
});

test('basic, remote and virtual display adapters are ignored', () => {
  const list = [
    one('NVIDIA GeForce RTX 3060', 'PCI\\VEN_10DE&DEV_2503&SUBSYS_00000000&REV_A1\\4&1'),
    one('Microsoft Basic Display Adapter', 'ROOT\\BASICDISPLAY\\0000'),
    one('Microsoft Remote Display Adapter', 'SWD\\REMOTEDISPLAYENUM\\RDPIDD_INDIRECTDISPLAY&SESSIONID_0002'),
    one('Parsec Virtual Display Adapter', 'ROOT\\DISPLAY\\0000'),
  ];
  assert.deepEqual(parseVideoControllers(JSON.stringify(list)).map((a) => a.vendor), ['nvidia', null, null, null]);
  assert.equal(vendorOf(list), 'nvidia');
});

test('no guess: hybrid laptop, unknown PCI vendor, nothing real, empty output', () => {
  assert.equal(vendorOf([
    one('Intel(R) UHD Graphics', 'PCI\\VEN_8086&DEV_9A68&SUBSYS_00000000&REV_01\\3&1'),
    one('NVIDIA GeForce RTX 4060 Laptop GPU', 'PCI\\VEN_10DE&DEV_28E0&SUBSYS_00000000&REV_A1\\4&2'),
  ]), null);
  assert.equal(vendorOf([one('VMware SVGA 3D', 'PCI\\VEN_15AD&DEV_0405&SUBSYS_040515AD&REV_00\\3&1')]), null);
  assert.equal(vendorOf([one('Microsoft Basic Display Adapter', 'ROOT\\BASICDISPLAY\\0000')]), null);
  assert.equal(singleGpuVendor(parseVideoControllers('')), null);
  // Two adapters of the same vendor are one vendor.
  assert.equal(vendorOf([
    one('AMD Radeon(TM) Graphics', 'PCI\\VEN_1002&DEV_164E&SUBSYS_00000000&REV_C1\\4&1'),
    one('AMD Radeon RX 7600', 'PCI\\VEN_1002&DEV_7480&SUBSYS_00000000&REV_CF\\6&2'),
  ]), 'amd');
});

test('output that is not JSON throws (the caller turns it into null)', () => {
  assert.throws(() => parseVideoControllers('Get-CimInstance : Access denied'));
});
