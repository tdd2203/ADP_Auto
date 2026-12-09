// The warning every new profile carries in its AdsPower remark (owner 2026-12-08): canvas and WebGL pictures are
// drawn by the GPU of the computer that made the profile, so the same profile opened elsewhere draws others.
// The line goes LAST: the verify gate's mark (gate-mark.js) must stay at the start.
import { detectHostOs, hostGpuChip } from '../../platform/index.js';

// Old long form (until 2026-12-08) still matches, so it is replaced rather than doubled.
const LINE = /^(Chỉ mở trên máy tạo( \([^\n]*\))? — không share|Chỉ mở máy tạo( \([^\n]*\))?)$/;

/** @param {string|null} [chip] the GPU chip of this computer, e.g. "Apple M4 Max"; none: the line names none */
export const hostOnlyLine = (chip) => `Chỉ mở máy tạo${chip ? ` (${chip})` : ''}`;

/** `remark` with `line` as its last line, in place of any such line it already holds. */
export function withHostOnlyLine(remark, line) {
  const rest = String(remark ?? '').split(/\r?\n/).filter((l) => !LINE.test(l.trim().normalize('NFC'))).join('\n').trimEnd();
  return rest ? `${rest}\n${line}` : line;
}

/**
 * The line for THIS computer. A chip that cannot be read leaves its name out, not the warning.
 * @param {string|null} [chip] unit tests; default: measured on this computer (macOS only)
 */
export function thisHostOnlyLine(chip) {
  if (chip !== undefined) return hostOnlyLine(chip);
  try {
    return hostOnlyLine(detectHostOs() === 'mac' ? hostGpuChip() : null);
  } catch {
    return hostOnlyLine(null);
  }
}
