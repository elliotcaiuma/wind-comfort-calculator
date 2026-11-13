// The job store: one active (not-finished) job at a time — POST returns 409 while
// a job is running, mirroring the mock's semantics. Pure over injected `now`/`id`
// so node --test can pin the lifecycle without timers or I/O.
//
// The store owns only the job's identity + terminal state (id, created, finished,
// error). The server attaches the runtime fields it needs (events buffer, SSE
// listeners, the child process, the case dir) — they are not the store's concern.

/** Create a job store. `now` returns ms timestamps, `id` a fresh job id; both are
 *  injectable for deterministic tests. */
export function createJobStore({ now = () => Date.now(), id = () => `job-${now().toString(36)}` } = {}) {
  const jobs = new Map();

  return {
    /** True while any job is unfinished (blocks a new POST). */
    hasActive() {
      for (const j of jobs.values()) if (!j.finished) return true;
      return false;
    },
    /** Create a new job, or null if one is already active. */
    create() {
      if (this.hasActive()) return null;
      const job = { id: id(), created: now(), finished: false, error: null };
      jobs.set(job.id, job);
      return job;
    },
    /** The job with this id, or null. */
    get(id) {
      return jobs.get(id) ?? null;
    },
    /** The job holding the single slot right now (the first unfinished one),
     *  or null when the slot is free. The 409 handler uses it to tell the
     *  client WHAT is running — a bare "a job is already running" is a dead
     *  end when the busy job belongs to another workbench/session. */
    active() {
      for (const j of jobs.values()) if (!j.finished) return j;
      return null;
    },
    /** Mark a job finished (optionally with an error string). Returns the job. */
    finish(id, error = null) {
      const j = jobs.get(id);
      if (j) {
        j.finished = true;
        j.error = error;
      }
      return j;
    },
  };
}
