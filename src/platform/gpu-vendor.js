// Which GPU vendor a Windows host really has, from the display adapters Windows lists (Win32_VideoController).
// Pure parsing, so it can be unit-tested on any OS; windows.js runs the PowerShell command.
//
// Why: AdsPower replaces only the GPU LABEL of a profile (WebGL strings, WebGPU adapter vendor / architecture). What
// a page reads beyond the label (WebGPU subgroup sizes, WebGL MAX_VERTEX_UNIFORM_VECTORS) comes from the real adapter,
// so a new profile can only claim a card of the vendor the host really has (hardware-presets.js GPU_FAMILY_CAPS).
//
// The vendor comes from the PCI vendor id in PNPDeviceID ("PCI\VEN_10DE&DEV_2882&..."), never from the name.
// Adapters that are not a PCI device (Microsoft Basic Display Adapter "ROOT\BASICDISPLAY", remote / virtual display
// drivers "ROOT\..." / "SWD\...") are ignored. A PCI adapter of any other vendor (a VM's VMware SVGA, VEN_15AD) is
// counted as an unknown vendor, so the answer is null instead of a guess.

/** PCI vendor ids of the GPU makers the Windows presets describe. */
export const PCI_GPU_VENDORS = Object.freeze({ '8086': 'intel', '10DE': 'nvidia', '1002': 'amd' });

// Names of display drivers that are not a GPU, even when one shows up with a PCI-looking id.
const VIRTUAL_NAME = /basic display|basic render|remote display|virtual|parsec|citrix|hyper-v|vmware|virtualbox|idd ?sample|spacedesk|displaylink|meta virtual monitor/i;

/**
 * The display adapters in the JSON PowerShell prints for
 *   Get-CimInstance Win32_VideoController | Select-Object Name, PNPDeviceID | ConvertTo-Json -Compress
 * (one object when there is one adapter, an array otherwise).
 * @param {string} text
 * @returns {{name:string, pnp:string, vendor:'intel'|'nvidia'|'amd'|'unknown'|null}[]} vendor null = not a GPU (ignored)
 * @throws {Error} when the text is not that JSON
 */
export function parseVideoControllers(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.filter((a) => a && typeof a === 'object').map((a) => {
    const name = String(a.Name ?? '');
    const pnp = String(a.PNPDeviceID ?? '');
    const m = /^PCI\\VEN_([0-9A-F]{4})/i.exec(pnp);
    let vendor;
    if (!m || VIRTUAL_NAME.test(name)) vendor = null;
    else vendor = PCI_GPU_VENDORS[m[1].toUpperCase()] ?? 'unknown';
    return { name, pnp, vendor };
  });
}

/**
 * The one GPU vendor of the host, or null when it cannot be said without guessing: no real adapter, adapters of
 * several vendors (a hybrid Intel + NVIDIA laptop: Chrome may use either), or an adapter of a vendor no preset has.
 * @param {ReturnType<typeof parseVideoControllers>} adapters
 * @returns {'intel'|'nvidia'|'amd'|null}
 */
export function singleGpuVendor(adapters) {
  const vendors = new Set(adapters.map((a) => a.vendor).filter(Boolean));
  if (vendors.size !== 1) return null;
  const [only] = vendors;
  return only === 'unknown' ? null : only;
}
