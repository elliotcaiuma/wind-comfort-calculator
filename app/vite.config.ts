import { defineConfig, type Plugin } from "vite";
import { frameEvent, type SolveEvent } from "./src/solve/contract";
import { mockConvergence } from "./src/solve/mockConvergence";

// Dev-only MOCK solver server (Phase 3B, stage 2). The one real seam between
// "a solver running" and "the frontend showing it" is the SSE contract in
// src/solve/contract.ts — this plugin is the mock adapter behind that seam. It
// wraps mockConvergence's points in the start/stage/iter/done lifecycle and
// paces the iter stream over a few seconds. The real stage replaces this with an
// Express server in the foam container (see .claude/PHASE-3B-SOLVE-PROGRESS.md);
// the frontend never changes. Mounted only in configureServer, never in a build.

interface Job {
  id: string;
  iters: number;
  done: boolean;
}

const DEFAULT_ITERS = 300; // a job's default length when the POST body omits iters
const MESH_MS = 600; // the "meshing" hold before the iter stream begins
const SOLVE_MS = 4500; // wall-clock for the iter stream (~5 s total)

function solveMockServer(): Plugin {
  // One active job at a time: the running (not-yet-done) job blocks new ones.
  let active: Job | null = null;

  return {
    name: "solve-mock-server",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");

        if (url.pathname === "/api/jobs" && req.method === "POST") {
          let body = "";
          req.on("data", (c: string) => {
            body += c;
          });
          req.on("end", () => {
            if (active && !active.done) {
              res.statusCode = 409;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify({ error: "a job is already running" }));
              return;
            }
            let iters = DEFAULT_ITERS;
            try {
              const parsed = (body ? JSON.parse(body) : {}) as { iters?: unknown };
              if (typeof parsed.iters === "number") iters = parsed.iters;
            } catch {
              // malformed body → run with the default
            }
            iters = Math.max(1, Math.min(100000, Math.floor(iters)));
            const job: Job = {
              id: `job-${Date.now().toString(36)}`,
              iters,
              done: false,
            };
            active = job;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ jobId: job.id, iters }));
          });
          return;
        }

        const m = url.pathname.match(/^\/api\/jobs\/([^/]+)\/events$/);
        if (m && req.method === "GET") {
          const job = active && active.id === m[1] ? active : null;
          if (!job) {
            res.statusCode = 404;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ error: "no such job" }));
            return;
          }
          res.setHeader("content-type", "text/event-stream");
          res.setHeader("cache-control", "no-cache");
          res.setHeader("connection", "keep-alive");
          res.setHeader("x-accel-buffering", "no");
          res.flushHeaders();
          const send = (ev: SolveEvent) => {
            if (res.writable && !res.writableEnded) res.write(frameEvent(ev));
          };
          if (job.done) {
            // A reconnect after the solve finished: re-emit the terminal event.
            send({ name: "done", payload: { jobId: job.id } });
            res.end();
            return;
          }
          const jobId = job.id;
          // Seed defaults to 0 (mockConvergence's default) — a fixed, reproducible
          // curve. The wobble seed is an internal detail of the mock, not client input.
          const points = mockConvergence(job.iters);
          const timers: ReturnType<typeof setTimeout>[] = [];
          let iv: ReturnType<typeof setInterval> | null = null;
          const finish = () => {
            if (job.done) return; // idempotent
            job.done = true;
            if (iv) clearInterval(iv);
            send({ name: "done", payload: { jobId } });
            res.end();
          };
          send({ name: "start", payload: { jobId, iters: job.iters } });
          send({ name: "stage", payload: { jobId, stage: "meshing" } });
          timers.push(
            setTimeout(() => {
              send({ name: "stage", payload: { jobId, stage: "solving" } });
              const tick = Math.max(1, SOLVE_MS / job.iters);
              let i = 0;
              iv = setInterval(() => {
                const pt = points[i];
                if (pt) {
                  const { iter, residuals, cd } = pt;
                  send({
                    name: "iter",
                    payload: { jobId, iter, residuals, ...(cd !== undefined ? { cd } : {}) },
                  });
                }
                i++;
                if (i >= job.iters) finish();
              }, tick);
              timers.push(iv);
            }, MESH_MS),
          );
          // If the client goes away, abandon the job so a new one can start.
          res.on("close", () => {
            for (const t of timers) clearTimeout(t);
            if (!job.done) job.done = true;
          });
          return;
        }

        next();
      });
    },
  };
}

export default defineConfig({
  // 5174 — 5173 is taken by the RTWT dev environment on this machine.
  // host: true binds 0.0.0.0 so the dev server is reachable from the Windows host
  // when it runs inside a Docker container (localhost alone would stay container-bound).
  server: { port: 5174, host: true },
  build: { outDir: "../public-site", emptyOutDir: true },
  plugins: [solveMockServer()],
});
