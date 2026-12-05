// How an answer leaves the server: JSON for a request, an SSE frame for an open page. Both pass the one mask
// (error-reply.js scrub), so no proxy password or key a profile carries reaches the page by any field.
import { scrub } from './error-reply.js';

export function sendJson(res, status, data) {
  const body = JSON.stringify(scrub(data));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

export const sseFrame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(scrub(data))}\n\n`;
