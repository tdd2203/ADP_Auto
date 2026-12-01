// A throwaway HTTP server on 127.0.0.1 that serves one blank page. The verify gate opens
// http://localhost:<port>/ in the profile: localhost is a secure context (userAgentData, deviceMemory,
// mediaDevices, WebGPU all work) and Chrome never sends localhost through the profile's proxy, so the
// gate makes NO request to the outside world — the profile's first external request is the user's own.
import http from 'node:http';

/**
 * @returns {Promise<{url:string, port:number, hits:() => number, close:() => Promise<void>}>}
 *   url: the page to probe; hits(): how many requests the server received (proof the page was loaded
 *   from this machine).
 */
export async function startProbeServer() {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close', 'Cache-Control': 'no-store' });
    res.end('<!doctype html><html><head><title>verify</title></head><body>verify</body></html>');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  return {
    url: `http://localhost:${port}/`,
    port,
    hits: () => hits,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}
