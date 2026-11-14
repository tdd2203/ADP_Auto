// Server-Sent Events: push snapshots, job progress and log lines to every open page.

export class Hub {
  constructor() {
    this.clients = new Set();
  }

  get size() {
    return this.clients.size;
  }

  add(req, res, hello) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });
    res.write('retry: 3000\n\n');
    this.clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => {
      clearInterval(ping);
      this.clients.delete(res);
    });
    if (hello) this.write(res, 'hello', hello);
  }

  write(res, event, data) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  send(event, data) {
    for (const res of this.clients) this.write(res, event, data);
  }
}
