// A new group's name as typed on the page, checked on this side before AdsPower sees it.
import { HttpError } from './jobs.js';

/** Trimmed, at most 50, no control characters. '' = no group. */
export function cleanGroupName(raw) {
  if (raw !== undefined && raw !== null && typeof raw !== 'string') throw new HttpError(400, 'Tên nhóm không hợp lệ');
  const name = String(raw ?? '').trim();
  if (name.length > 50) throw new HttpError(400, 'Tên nhóm tối đa 50 ký tự');
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) throw new HttpError(400, 'Tên nhóm có ký tự lạ');
  return name;
}

/** The listed group of that name, any case, or null. */
export const sameGroup = (groups, name) => (groups ?? []).find((g) => String(g.name).toLowerCase() === name.toLowerCase()) ?? null;
