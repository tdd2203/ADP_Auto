// Jobs: every action started from the dashboard (open, close, verify, login, export, import,
// restore, delete) runs as a job with one row per profile or bundle.
//
// Two lanes:
//   quick - open / close: start at once.
//   long  - everything else: one at a time, in order. AdsPower calls already go through one
//           rate-limited queue; running long jobs one by one also keeps one login at a time.
// A job claims its profiles when it is created. A claimed profile cannot be used by another job
// until the first one ends, so the dashboard never closes a browser another job is using.
import { randomUUID } from 'node:crypto';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export class CancelledError extends Error {
  constructor() {
    super('Đã hủy');
    this.name = 'CancelledError';
  }
}

const MAX_LOG = 400;
const TERMINAL = new Set(['ok', 'logged-in', 'logged-out', 'login-failed', 'unknown', 'no-handler', 'skipped', 'error', 'done', 'warn', 'cancelled', 'match', 'known-diff', 'partial', 'mismatch', 'gate-failed']);

export class JobManager {
  /**
   * @param {{hub:import('./hub.js').Hub, state:object, persist:Function}} deps
   */
  constructor({ hub, state, persist }) {
    this.hub = hub;
    this.state = state;
    this.persist = persist;
    this.jobs = new Map();
    this.queue = [];
    this.longRunning = null;
    this.claims = new Map(); // claim key (profile id or "bundle:<file>") -> job id
    for (const j of state.jobs) {
      // A job still queued/running in the file was cut off when the server stopped.
      if (['queued', 'running'].includes(j.status)) {
        j.status = 'interrupted';
        for (const it of j.items ?? []) if (!TERMINAL.has(it.status)) it.status = 'cancelled';
      }
      this.jobs.set(j.id, j);
    }
    this.onClaimsChange = () => {};
  }

  /** profile id -> { jobId, title, status } for every claimed profile. */
  busyMap() {
    const out = {};
    for (const [key, jobId] of this.claims) {
      const job = this.jobs.get(jobId);
      out[key] = { jobId, title: job?.title ?? '', status: job?.status ?? '' };
    }
    return out;
  }

  summary(job) {
    const { log, ...rest } = job;
    return { ...rest, logCount: log?.length ?? 0 };
  }

  /** Most recent jobs first, without their logs. */
  list(limit = 60) {
    return [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit).map((j) => this.summary(j));
  }

  get(id) {
    return this.jobs.get(id) ?? null;
  }

  /**
   * @param {object} spec
   * @param {string} spec.kind
   * @param {string} spec.title
   * @param {'quick'|'long'} [spec.lane]
   * @param {{key:string,label:string}[]} spec.items
   * @param {string[]} [spec.claims]
   * @param {(ctx:object)=>Promise<any>} spec.run
   * @param {(job:object)=>void} [spec.after] called once the job is done and its claims are released (e.g. to start a follow-up job on the same profiles)
   */
  create({ kind, title, lane = 'long', items, claims = [], run, after }) {
    const busy = claims.filter((k) => this.claims.has(k));
    if (busy.length) {
      const names = busy.map((k) => this.jobs.get(this.claims.get(k))?.title).filter(Boolean);
      throw new HttpError(409, `Đang bận với việc khác (${[...new Set(names)].join('; ')}). Chờ việc đó xong hoặc hủy nó.`);
    }
    const job = {
      id: randomUUID().slice(0, 8),
      kind,
      title,
      lane,
      status: 'queued',
      createdAt: Date.now(),
      startedAt: null,
      endedAt: null,
      items: items.map((it) => ({ key: it.key, label: it.label, status: 'pending', detail: '', startedAt: null, endedAt: null })),
      log: [],
      error: null,
      result: null,
      cancelRequested: false,
    };
    // Non-enumerable: kept out of JSON (SSE, history file).
    Object.defineProperties(job, {
      _run: { value: run },
      _claims: { value: claims },
      _abort: { value: new AbortController() },
      _after: { value: after },
    });
    for (const k of claims) this.claims.set(k, job.id);
    this.jobs.set(job.id, job);
    this.emit(job);
    this.onClaimsChange();
    if (lane === 'quick') this.start(job);
    else {
      this.queue.push(job);
      this.pump();
    }
    return job;
  }

  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) throw new HttpError(404, 'Không có việc này');
    if (!['queued', 'running'].includes(job.status)) return job;
    job.cancelRequested = true;
    job._abort?.abort();
    const qi = this.queue.indexOf(job);
    if (qi >= 0) {
      this.queue.splice(qi, 1);
      this.finish(job, 'cancelled');
    } else {
      this.addLog(job, 'Yêu cầu hủy: dừng sau bước đang chạy (profile đang mở sẽ được đóng).', { level: 'warn' });
      this.emit(job);
    }
    return job;
  }

  async pump() {
    if (this.longRunning || !this.queue.length) return;
    const job = this.queue.shift();
    this.longRunning = job;
    try {
      await this.start(job);
    } finally {
      this.longRunning = null;
      this.pump();
    }
  }

  async start(job) {
    if (job.cancelRequested) return this.finish(job, 'cancelled');
    job.status = 'running';
    job.startedAt = Date.now();
    this.emit(job);
    const ctx = this.context(job);
    try {
      job.result = (await job._run(ctx)) ?? null;
      this.finish(job, job.cancelRequested ? 'cancelled' : 'done');
    } catch (err) {
      if (err instanceof CancelledError || job.cancelRequested) {
        this.finish(job, 'cancelled');
      } else {
        job.error = err.message;
        this.addLog(job, `Lỗi: ${err.message}`, { level: 'error' });
        this.finish(job, 'failed');
      }
    }
  }

  finish(job, status) {
    job.status = status;
    job.endedAt = Date.now();
    for (const it of job.items) {
      if (!TERMINAL.has(it.status)) {
        it.status = status === 'cancelled' ? 'cancelled' : it.status === 'pending' ? 'skipped' : 'error';
        it.endedAt = job.endedAt;
      }
    }
    for (const k of job._claims ?? []) if (this.claims.get(k) === job.id) this.claims.delete(k);
    this.emit(job);
    this.onClaimsChange();
    const record = { ...job, log: job.log.slice(-MAX_LOG) };
    const i = this.state.jobs.findIndex((j) => j.id === job.id);
    if (i >= 0) this.state.jobs[i] = record;
    else this.state.jobs.push(record);
    this.persist();
    if (status === 'done' && job._after) {
      try {
        job._after(job);
      } catch (err) {
        this.addLog(job, `Không bắt đầu được bước tiếp theo: ${err.message}`, { level: 'error' });
      }
    }
  }

  addLog(job, msg, { level = 'info', key = null } = {}) {
    const entry = { t: Date.now(), level, msg: String(msg), key, jobId: job.id };
    job.log.push(entry);
    if (job.log.length > MAX_LOG * 2) job.log.splice(0, job.log.length - MAX_LOG);
    this.hub.send('log', entry);
  }

  emit(job) {
    this.hub.send('job', this.summary(job));
  }

  context(job) {
    const items = new Map(job.items.map((it) => [it.key, it]));
    return {
      job,
      signal: job._abort.signal,
      log: (msg, opts) => this.addLog(job, msg, opts),
      update: (key, status, detail) => {
        const it = items.get(key);
        if (!it) return;
        it.status = status;
        if (detail !== undefined) it.detail = String(detail ?? '');
        if (!it.startedAt && status !== 'pending') it.startedAt = Date.now();
        if (TERMINAL.has(status)) it.endedAt = Date.now();
        this.emit(job);
      },
      checkCancel: () => {
        if (job.cancelRequested) throw new CancelledError();
      },
    };
  }
}
