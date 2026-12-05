// The JSON body of a POST: only application/json, at most MAX_BODY bytes (413), valid JSON. An empty body is {}.
import { HttpError } from './jobs.js';

export const MAX_BODY = 1_000_000;

export async function readJson(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'Cần Content-Type: application/json');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Yêu cầu quá lớn');
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'JSON không hợp lệ');
  }
}
