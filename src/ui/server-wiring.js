// The two pieces of server.js that decide whether the local copies (local-db.js, data-sources.js) can go stale or leak a
// file handle, kept apart from the listening server so a test can run them (they used to be checked by regex on the source).
//   guardWrites   a write through the dashboard makes what it can change old: before it (a renewal that began earlier must
//                 not count) and after it, also when it fails. Reads and the POSTs that only ask (preview, detect...) do not.
//   createShutdown  closes the database (its -wal is folded into the file), flushes the history and the vault, then exits.
//                 A running proxy probe is first given a bounded time to delete its temporary profile (a second signal
//                 skips the wait). 15 s: under launchd's default 20 s before SIGKILL.

/** POSTs that only ask a question: they write nothing, so the copies stay as they are. */
export const READ_ONLY_POST = /^\/api\/(new-profile\/forecast|proxy-book\/(preview|detect|reach|lines|accounts))$/;
/** Writes that change nothing the copies hold: the language of the page. */
export const NO_DATA_POST = /^\/api\/language$/;
/** The writes that may also make or change mailboxes (accounts, actions, settings): the mail copies go old too. */
export const MAIL_WRITE = /^\/api\/(accounts|actions|settings)\b/;

/**
 * @param {{sources?:{invalidate:Function}|null, newProfileConfig?:{forget:Function}|null}} deps
 * @returns {(method:string, pathname:string, run:()=>Promise<any>) => Promise<any>}
 */
export function guardWrites({ sources = null, newProfileConfig = null }) {
  return async function guarded(method, pathname, run) {
    const writes = method === 'POST' && !READ_ONLY_POST.test(pathname) && !NO_DATA_POST.test(pathname);
    if (!writes) return run();
    const withMail = MAIL_WRITE.test(pathname);
    const forget = () => {
      sources?.invalidate({ mail: withMail });
      newProfileConfig?.forget();
    };
    forget();
    try {
      return await run();
    } finally {
      forget();
    }
  };
}

/**
 * @param {{db?:{close:Function, checkpoint?:Function}|null, jobs:{jobs:Map}, persist:{flush:Function}, store:{save:{flush:Function}}, log?:Function, exit?:(code:number)=>void}} d
 */
export function createShutdown({ db, jobs, persist, store, log = console.log, exit = (code) => process.exit(code), probeWaitMs = 15_000, pollMs = 200, probing = () => 0, stopProbing = () => {} }) {
  const probeJobs = () => [...jobs.jobs.values()].filter((j) => j.kind === 'probe' && j.status === 'running');
  const busy = () => probeJobs().length > 0 || probing() > 0;
  let waiting = null;
  function finish() {
    try { db?.checkpoint?.(); } catch { /* the file is read again at the next start */ }
    db?.close();
    const running = [...jobs.jobs.values()].filter((j) => j.status === 'running');
    if (running.length) log(`Dừng khi còn ${running.length} việc đang chạy: profile nó mở có thể vẫn đang mở trong AdsPower.`);
    try {
      persist.flush();
      store.save.flush();
    } catch (err) {
      console.error(`Không ghi được data/ui/state.json: ${err.message}`);
    }
    exit(0);
  }
  return function shutdown() {
    if (waiting) {
      clearInterval(waiting);
      waiting = null;
      return finish();
    }
    if (!busy()) return finish();
    log('Chờ việc dò nước proxy xóa profile tạm rồi dừng.');
    stopProbing(); // a create job measuring a pasted list goes on to no further proxy
    for (const job of probeJobs()) {
      try { jobs.cancel?.(job.id); } catch { /* already ending */ } // no further proxy is started
    }
    const until = Date.now() + probeWaitMs;
    waiting = setInterval(() => {
      if (busy() && Date.now() < until) return;
      clearInterval(waiting);
      waiting = null;
      finish();
    }, pollMs);
    return undefined;
  };
}
