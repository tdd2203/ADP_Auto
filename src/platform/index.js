// The only place that branches on the operating system. Code elsewhere imports from here and
// never checks process.platform or hard-codes an OS path. This folder imports nothing from
// src/browser or src/tasks.
//
// Every OS module exports the same functions:
//   name, defaultCacheRoot(), globalNodeModulesDir(), browserProcessCommandLine(profileId), readHostScreen(),
//   hostGpuChip(), hostFormFactor(), kernelBuild(version), realChromePath(), hostDisplays()
// Files that describe BOTH operating systems, so they can be unit-tested anywhere:
//   host.js (which host is this, what differs), host-screen.js, mac-presets.js, gate-rules.js
import * as windows from './windows.js';
import * as macos from './macos.js';

const impl = process.platform === 'win32' ? windows : macos;

export const platformName = impl.name;
export const defaultCacheRoot = impl.defaultCacheRoot;
export const globalNodeModulesDir = impl.globalNodeModulesDir;
export const browserProcessCommandLine = impl.browserProcessCommandLine;
export const readHostScreen = impl.readHostScreen;
export const hostGpuChip = impl.hostGpuChip;
export const hostFormFactor = impl.hostFormFactor;
export const kernelBuild = impl.kernelBuild;
export const realChromePath = impl.realChromePath;
export const hostDisplays = impl.hostDisplays;

export { detectHostOs, assertHostOs, HOST_OS_LABEL, HOST_TRAITS } from './host.js';
export { describeScreen, screenInfoArg, parseScreenInfoArg, parseMacDisplays } from './host-screen.js';
export { MAC_PRESETS, MAC_CHIP_CAPS, MAC_API_SURFACE_ARG, MAC_SRGB_PROFILE_ARG, MAC_BUILD_WEIGHTS, macPresetsForChip, macFormOf, macScreenLaunchArgs, macClientHints, macUserAgent } from './mac-presets.js';
export { GATE_RULES, versionNumber } from './gate-rules.js';
