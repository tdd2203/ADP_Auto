// The mark a profile carries in its AdsPower remark until it has passed the verify gate. It is part of the create
// request, so a profile whose creation or gate was cut off at any point is still recognisable: by another process,
// after a restart, and by a person looking at AdsPower.
const MARK = 'CỔNG KIỂM';
export const REMARK_UNCHECKED = `CHƯA QUA ${MARK}, đừng dùng (đang tạo từ dashboard)`;
export const remarkFailed = (fails) => `TRƯỢT ${MARK}, đừng dùng: ${fails.join('; ')}`.slice(0, 400);

/** @param {{remark?:string}|null|undefined} profile */
export const markedUnchecked = (profile) => /^(CHƯA QUA|TRƯỢT) CỔNG KIỂM/.test(String(profile?.remark ?? '').normalize('NFC'));
