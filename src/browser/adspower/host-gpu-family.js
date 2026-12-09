// The GPU family the verify gate really MEASURED on this computer, remembered per host in data/host-gpu-family.json.
//
// Why: the PCI vendor (src/platform/gpu-vendor.js) cannot decide a hybrid laptop (Intel + NVIDIA: Chrome may run on
// either) and cannot be read at all on some PCs. The gate reads what the real adapter reports beyond AdsPower's label
// (WebGPU subgroup min / max, WebGL MAX_VERTEX_UNIFORM_VECTORS); when those match exactly one family of
// GPU_FAMILY_CAPS, that family is what this host's profiles really run on. It wins over the PCI vendor afterwards.
//
// File shape: { "<host name>": { family, subgroup_min, subgroup_max, webgl_max_vertex_uniform_vectors, profile_id, at } }
// Only Windows hosts write it (a Mac's presets follow its chip). No secret goes in: numbers and a profile id.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROJECT_ROOT } from './config.js';

export const HOST_GPU_FAMILY_FILE = path.join(PROJECT_ROOT, 'data', 'host-gpu-family.json');

/** The key of this computer in the file. */
export const hostKey = () => os.hostname().toLowerCase();

/**
 * The family whose capabilities are exactly the measured ones, or null (nothing measured, WebGPU off, no family or
 * more than one matches).
 * @param {{webgpuSubgroupMin?:number|null, webgpuSubgroupMax?:number|null, webglMaxVertexUniformVectors?:number|null}} gate
 * @param {Record<string,{subgroup_min:number, subgroup_max:number, webgl_max_vertex_uniform_vectors:number}>} capsTable
 * @returns {string|null}
 */
export function familyOfGate(gate, capsTable) {
  const min = gate?.webgpuSubgroupMin;
  const max = gate?.webgpuSubgroupMax;
  const vu = gate?.webglMaxVertexUniformVectors;
  if (![min, max, vu].every((n) => Number.isInteger(n))) return null;
  const hits = Object.entries(capsTable)
    .filter(([, c]) => c.subgroup_min === min && c.subgroup_max === max && c.webgl_max_vertex_uniform_vectors === vu)
    .map(([family]) => family);
  return hits.length === 1 ? hits[0] : null;
}

function readAll(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {}; // missing or damaged: nothing learned (today's behaviour)
  }
}

/**
 * The family learned for this host, or null.
 * @param {{file?:string, host?:string}} [opts]
 * @returns {string|null}
 */
export function learnedHostGpuFamily({ file = HOST_GPU_FAMILY_FILE, host = hostKey() } = {}) {
  const family = readAll(file)[host]?.family;
  return typeof family === 'string' ? family : null;
}

/**
 * Remember the family a gate measured on this host. Does nothing when the numbers match no single family.
 * Writes only when the family changes (the first measurement, or the host's adapter changed).
 * @param {object} gate the gate's measurement (gate-probe.js)
 * @param {object} capsTable GPU_FAMILY_CAPS
 * @param {{file?:string, host?:string, profileId?:string|null, now?:() => Date}} [opts]
 * @returns {string|null} the family learned, or null
 */
export function learnHostGpuFamily(gate, capsTable, { file = HOST_GPU_FAMILY_FILE, host = hostKey(), profileId = null, now = () => new Date() } = {}) {
  const family = familyOfGate(gate, capsTable);
  if (!family) return null;
  const all = readAll(file);
  if (all[host]?.family === family) return family;
  all[host] = {
    family,
    subgroup_min: gate.webgpuSubgroupMin,
    subgroup_max: gate.webgpuSubgroupMax,
    webgl_max_vertex_uniform_vectors: gate.webglMaxVertexUniformVectors,
    profile_id: profileId,
    at: now().toISOString(),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`);
  fs.renameSync(tmp, file);
  return family;
}
