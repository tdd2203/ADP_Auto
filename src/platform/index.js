// The only place that branches on the operating system. Code elsewhere imports from here and
// never checks process.platform or hard-codes an OS path. This folder imports nothing from
// src/browser or src/tasks.
//
// Every OS module exports the same functions:
//   name, defaultCacheRoot(), globalNodeModulesDir(), browserProcessCommandLine(profileId), readHostScreen()
// Files that describe BOTH operating systems, so they can be unit-tested anywhere:
//   host.js (which host is this, what differs), host-screen.js, mac-presets.js, gate-rules.js,
//   profile-host.js (which computer may open a profile)
import * as windows from './windows.js';
import * as macos from './macos.js';

const impl = process.platform === 'win32' ? windows : macos;

export const platformName = impl.name;
export const defaultCacheRoot = impl.defaultCacheRoot;
export const globalNodeModulesDir = impl.globalNodeModulesDir;
export const browserProcessCommandLine = impl.browserProcessCommandLine;
export const readHostScreen = impl.readHostScreen;

export { detectHostOs, assertHostOs, HOST_OS_LABEL, HOST_TRAITS } from './host.js';
export { uaOsFamily, hostOsFamily, openedBeforeFrom, checkProfileHost, checkProfileCreate, assertProfileHost } from './profile-host.js';
export { describeScreen, screenInfoArg } from './host-screen.js';
export { MAC_PRESETS } from './mac-presets.js';
export { GATE_RULES, versionNumber } from './gate-rules.js';
