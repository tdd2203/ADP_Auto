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
import { maskLogins, logDetail } from './error-reply.js'; // a cycle (it takes HttpError from here): both are used inside calls only

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** A row's failure whose message was written for the page. Any other error's text goes to the server log only. */
export class RowError extends Error {}
export const ROW_FAILED = 'Lỗi. Xem log máy chủ';
export const pageText = (err) => (err instanceof HttpError || err instanceof RowError ? err.message : null);

export class CancelledError extends Error {
  constructor() {
    super('Đã hủy');
    this.name = 'CancelledError';
  }
}

const MAX_LOG = 400;
/** A row whose command went out and whose answer never came. */
export const SENT_UNKNOWN = 'Chưa rõ';
const TERMINAL = new Set(['ok', 'logged-in', 'logged-out', 'login-failed', 'unknown', 'no-handler', 'skipped', 'error', 'done', 'warn', 'cancelled', 'match', 'known-diff', 'partial', 'mismatch', 'gate-failed']);

const FAILED_ROW = new Set(['error', 'gate-failed', 'login-failed']);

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
        // A row whose command had gone out may have been done: unknown, never "cancelled".
        for (const it of j.items ?? []) {
          if (TERMINAL.has(it.status)) continue;
          if (it.sent) Object.assign(it, { status: 'unknown', detail: SENT_UNKNOWN });
          else it.status = 'cancelled';
        }
      }
      this.jobs.set(j.id, j);
    }
    this.onClaimsChange = () => {};
    this.onEnded = () => {}; // a job reached its end (the proxy book's copy is old from then on)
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
   * @param {()=>void} [spec.forget] called when the job ends however it ends, also cancelled before it ran: drop what
   *   its closure holds that should not stay in memory (a pasted proxy list)
   * @param {(job:object)=>void} [spec.after] called once the job is done and its claims are released (e.g. to start a follow-up job on the same profiles)
   */
  create({ kind, title, lane = 'long', items, claims = [], run, after, forget, phase = null, mail = false }) {
    const busy = claims.filter((k) => this.claims.has(k));
    if (busy.length) {
      const names = busy.map((k) => this.jobs.get(this.claims.get(k))?.title).filter(Boolean);
      throw Object.assign(new HttpError(409, 'Đang bận: chờ hoặc hủy'), { busyWith: [...new Set(names)] });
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
      ...(phase ? { phase } : {}), // what a job does before its rows exist ('prepare', 'mail'); the page lights it as a step
      ...(mail ? { mail: true } : {}), // the job makes a mailbox: the page shows that step
    };
    // Non-enumerable: kept out of JSON (SSE, history file).
    Object.defineProperties(job, {
      _run: { value: run },
      _claims: { value: claims },
      // The claims lists given to adopt(), kept as given: the run may add to them later (a profile it creates), and
      // all of it is let go at the end. A copy here kept a new profile "busy" after its job was done (owner 2026-12-07,
      // «mất hơn 4 phút chờ nó tạo xong»).
      _adopted: { value: [] },
      _abort: { value: new AbortController() },
      _after: { value: after },
      _forget: { value: forget },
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
      this.addLog(job, 'Đang hủy. Dừng sau bước này', { level: 'warn' });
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
        const said = pageText(err);
        if (!said) logDetail(err, `việc ${job.kind}`);
        job.error = maskLogins(said ?? ROW_FAILED);
        this.addLog(job, job.error, { level: 'error' });
        this.finish(job, 'failed');
      }
    }
  }

  finish(job, status) {
    const completed = status === 'done';
    job.endedAt = Date.now();
    try {
      job._forget?.();
    } catch (err) {
      logDetail(err, `dọn việc ${job.kind}`);
    }
    for (const it of job.items) {
      if (!TERMINAL.has(it.status)) {
        if (it.sent) Object.assign(it, { status: 'unknown', detail: SENT_UNKNOWN });
        else it.status = status === 'cancelled' ? 'cancelled' : it.status === 'pending' ? 'skipped' : 'error';
        it.endedAt = job.endedAt;
      }
    }
    // A job that ran to the end but left a failed row is not "done".
    const failedRows = job.items.filter((it) => FAILED_ROW.has(it.status)).length;
    if (completed && failedRows) {
      status = 'failed';
      job.error ??= `${failedRows}/${job.items.length} dòng lỗi`;
    }
    job.status = status;
    for (const k of [job._claims ?? [], ...(job._adopted ?? [])].flat()) if (this.claims.get(k) === job.id) this.claims.delete(k);
    this.emit(job);
    this.onClaimsChange();
    this.record(job);
    this.persist();
    // The follow-up belongs to a run that reached its end, failed rows or not (it skips what it cannot use).
    if (completed && job._after) {
      try {
        job._after(job);
      } catch (err) {
        logDetail(err, `bước tiếp theo của ${job.kind}`);
        this.addLog(job, 'Chưa chạy được bước tiếp', { level: 'error' });
      }
    }
  }

  /** Put the job as it is now into the history that is saved. */
  record(job) {
    const record = { ...job, log: job.log.slice(-MAX_LOG) };
    const i = this.state.jobs.findIndex((j) => j.id === job.id);
    if (i >= 0) this.state.jobs[i] = record;
    else this.state.jobs.push(record);
  }

  addLog(job, msg, { level = 'info', key = null } = {}) {
    const entry = { t: Date.now(), level, msg: maskLogins(msg), key, jobId: job.id };
    job.log.push(entry);
    if (job.log.length > MAX_LOG * 2) job.log.splice(0, job.log.length - MAX_LOG);
    this.hub.send('log', entry);
  }

  emit(job) {
    this.hub.send('job', this.summary(job));
    if (['done', 'failed', 'cancelled', 'interrupted'].includes(job.status)) this.onEnded(job);
  }

  context(job) {
    let items = new Map(job.items.map((it) => [it.key, it]));
    return {
      job,
      /** The job's own phase before its rows (job.phase): 'prepare' | 'mail' | 'rows'. Emitted at once. */
      phase: (name) => {
        job.phase = name;
        this.emit(job);
      },
      /** A row starts a named step (info.phase), as it STARTS; the row stays running. status: its running status. */
      step: (key, phase, detail, status = 'working') => {
        const it = items.get(key);
        if (!it) return;
        it.status = status;
        it.info = { ...it.info, phase };
        if (detail !== undefined) it.detail = maskLogins(detail);
        if (!it.startedAt) it.startedAt = Date.now();
        this.emit(job);
      },
      /** The rows (and title, claims) of a job that was started before they were known. Nothing may have run on them yet. */
      adopt: ({ title, items: rows, claims = [] }) => {
        const busy = claims.filter((k) => this.claims.has(k) && this.claims.get(k) !== job.id);
        if (busy.length) throw Object.assign(new HttpError(409, 'Đang bận: chờ hoặc hủy'), { busyWith: [] });
        if (title) job.title = title;
        job.items = rows.map((it) => ({ key: it.key, label: it.label, status: 'pending', detail: '', startedAt: null, endedAt: null }));
        items = new Map(job.items.map((it) => [it.key, it]));
        for (const k of claims) this.claims.set(k, job.id);
        job._adopted.push(claims);
        this.emit(job);
        this.onClaimsChange();
      },
      signal: job._abort.signal,
      log: (msg, opts) => this.addLog(job, msg, opts),
      update: (key, status, detail) => {
        const it = items.get(key);
        if (!it) return;
        it.status = status;
        if (detail !== undefined) it.detail = maskLogins(detail);
        if (!it.startedAt && status !== 'pending') it.startedAt = Date.now();
        if (TERMINAL.has(status)) it.endedAt = Date.now();
        this.emit(job);
      },
      /**
       * Call right before a command that changes something goes out for these rows: written to the history at once, so
       * that a server that dies before the answer shows them as unknown.
       */
      sent: (keys) => {
        for (const key of keys) {
          const it = items.get(key);
          if (it) it.sent = true;
        }
        this.record(job);
        try {
          (this.persist.flush ?? this.persist)();
        } catch (err) {
          logDetail(err, 'ghi lịch sử việc');
        }
      },
      /** Short facts of a row for the page (kept with the history): never a login, a cookie or a setting. */
      info: (key, facts) => {
        const it = items.get(key);
        if (it) it.info = { ...it.info, ...facts };
      },
      checkCancel: () => {
        if (job.cancelRequested) throw new CancelledError();
      },
    };
  }
}
