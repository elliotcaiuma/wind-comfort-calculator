// The Phase 3B solve server — a plain-Node http API + SSE that runs a REAL
// simpleFoam case in the foam container, behind the same SSE contract the mock
// dev server spoke (app/src/solve/contract.ts). The browser's EventSource never
// changes across the swap.
//
//   POST /api/jobs              { ply, config } -> { jobId, iters }   (409 if busy)
//   POST /api/jobs/:id/terminate kill the job's process tree; it fails with
//                                 "terminated by user" (Phase 7 S4)
//   GET  /api/jobs/:id/events   SSE: start/stage/iter/done/failed
//
// POST writes the upload, runs make_case.py --geometry (synchronously — it only
// writes files), and reserves the one active-job slot. GET spawns run_case.sh and
// streams: run_case.sh's `=== ... ===` markers -> `stage`, a tailed log.simpleFoam
// -> `iter` (residuals), and forceCoeffs' coefficient.dat -> `cd` every 50 iters.
// done/failed follow run_case.sh's exit code.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { frameEvent } from "./lib/contract.js";
import { createFoamLogParser } from "./lib/parseFoamLog.js";
import { latestCd } from "./lib/parseCoeffs.js";
import { stageForMarker, meshProgressFor } from "./lib/stage.js";
import { configToArgs, unsupportedReason } from "./lib/makeArgs.js";
import { createJobStore } from "./lib/jobs.js";
import { parseDoneLine, stageResult } from "./lib/result.js";
import { cachedPolyMeshDir, meshKeyOf, meshRunArgs, stageMeshSurface } from "./lib/mesh.js";
import { killTree } from "./lib/kill.js";
import { tailFile } from "./lib/tail.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "..");
const CASES_ROOT = process.env.CASES_ROOT || path.join(REPO, "data", "cases");
// The Vite-served cache dir the frontend fetches `cache/<key>.{json,npz}` from.
const PUBLIC_CACHE = path.join(REPO, "app", "public", "cache");
const PYTHON = process.env.PYTHON || "python3";
const PROCS = Number(process.env.SOLVE_PROCS || 4);
const PORT = Number(process.env.PORT || 3000);
// A POST that never opens /events would otherwise hold the single job slot
// forever; abandon it after this grace period so later POSTs stop 409-ing.
const ABANDON_MS = 30_000;
// The exact `failed` error a user-terminated job carries (Phase 7 S4). The
// client matches this string byte-for-byte (TERMINATED_ERROR in app/src/solve/
// contract.ts) to show a clean "terminated" row and skip persisting any
// record — a terminated solve saves no data.
const TERMINATED_ERROR = "terminated by user";

const store = createJobStore();

// ---- helpers --------------------------------------------------------------

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
      if (body.length > 64 * 1024 * 1024) {
        reject(new Error("request too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(obj));
}

function readCoeffFiles(caseDir) {
  const root = path.join(caseDir, "postProcessing", "forces");
  const files = [];
  let dirs;
  try {
    dirs = fs.readdirSync(root);
  } catch {
    return files; // no forces output yet
  }
  for (const d of dirs) {
    const f = path.join(root, d, "coefficient.dat");
    try {
      files.push({ path: f, text: fs.readFileSync(f, "utf8") });
    } catch {
      /* ignore unreadable / partial */
    }
  }
  return files;
}

/** Attach a live Cd to an iter point when forceCoeffs has a row for it. Only a
 *  strictly-newer row is attached: forceCoeffs appends its 50-iter row
 *  asynchronously to the solver, so the exact-iteration row may not have landed
 *  when the log tail flushes this point. Tracking `job.lastCdTime` lets a lagged
 *  row be caught on the next boundary instead of silently dropped. */
function withCd(job, point) {
  const payload = { jobId: job.id, iter: point.iter, residuals: point.residuals };
  if (point.iter % 50 === 0) {
    const cd = latestCd(readCoeffFiles(job.caseDir));
    if (cd && cd.time > job.lastCdTime) {
      payload.cd = cd.cd;
      job.lastCdTime = cd.time;
    }
  }
  return { name: "iter", payload };
}

function startSolve(job) {
  const jobId = job.id;
  const caseDir = job.caseDir;

  // A client connected — cancel the abandon timer (the solve owns the lifecycle).
  if (job.abandonTimer) {
    clearTimeout(job.abandonTimer);
    job.abandonTimer = null;
  }

  // run_case.sh emits `=== <stage> ===` markers on stdout; simpleFoam's residuals
  // land in log.simpleFoam; forceCoeffs appends coefficient.dat.
  const meshCached =
    job.mode !== "mesh" && fs.existsSync(cachedPolyMeshDir(CASES_ROOT, job.meshKey));
  // A cache hit: the mesh for this key already exists and is copied in, not
  // built — the pre-solve markers of this job read "reusing", not "meshing"
  // (the honest phase label, Phase 7 S4). Mesh-only builds are never a hit.
  job.meshReused = meshCached;
  const args = [
    "scripts/run_case.sh",
    caseDir,
    "--mesh-key",
    job.meshKey,
    ...meshRunArgs(job.mode, job.meshKey, CASES_ROOT, meshCached),
  ];
  const child = spawn("bash", args, {
    cwd: REPO,
    env: { ...process.env, CASES_ROOT },
  });
  job.child = child;
  job.lastCdTime = 0;
  job.emit({ name: "start", payload: { jobId, iters: job.iters } });
  job.emit({ name: "stage", payload: { jobId, stage: meshCached ? "reusing" : "meshing" } });

  let stderrTail = "";

  child.stdout.on("data", (chunk) => {
    for (const line of chunk.toString("utf8").split("\n")) {
      const m = /^=== (.+) ===\s*$/.exec(line.trim());
      if (m) {
        const stage = stageForMarker(m[1], job.meshReused);
        if (stage !== job.lastStage) {
          job.lastStage = stage;
          job.emit({ name: "stage", payload: { jobId, stage } });
        }
        // A fine-grained mesh sub-step (blockMesh → snappyHexMesh → … → surface)
        // drives the determinate mesh-build bar. Fired per marker — each distinct
        // step prints exactly one marker, so the bar steps once per stage. Solve
        // markers return null (the iter-based bar covers solving).
        const p = meshProgressFor(m[1]);
        if (p) job.emit({ name: "progress", payload: { jobId, progress: p.progress, label: p.label } });
        continue;
      }
      const done = parseDoneLine(line);
      if (done) {
        job.key = done.key;
        job.resultDir = done.dir;
      }
    }
  });
  child.stderr.on("data", (chunk) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-8000);
  });

  const parser = createFoamLogParser();
  const logTail = tailFile(path.join(caseDir, "log.simpleFoam"), (line) => {
    const point = parser.feed(line);
    if (point) job.emit(withCd(job, point));
  });
  job.logTail = logTail;

  child.on("exit", (code) => {
    logTail.stop();
    // flush any final iteration that simpleFoam closed before exiting
    const last = parser.end();
    if (last) job.emit(withCd(job, last));
    if (code === 0 && !job.terminated) {
      // Copy the solved cache files into the served dir so the viewer can fetch
      // them, then hand the key back (absent only if conversion never ran).
      if (job.key) stageResult(job.key, job.resultDir, PUBLIC_CACHE);
      // The mesh block: cache the snapped mesh for --mesh-from reuse, stage the
      // surface into the served cache, and read the stats sidecar for the done
      // payload. Any mesh hiccup must NOT swallow the solve's `done` (the key
      // is the critical bit) — so the whole block is best-effort.
      let mesh = null;
      if (job.meshKey) {
        try {
          const srcPM = path.join(job.caseDir, "constant", "polyMesh");
          if (fs.existsSync(srcPM)) {
            const destPM = cachedPolyMeshDir(CASES_ROOT, job.meshKey);
            fs.mkdirSync(path.dirname(destPM), { recursive: true });
            fs.cpSync(srcPM, destPM, { recursive: true });
          }
          stageMeshSurface(job.caseDir, job.meshKey, PUBLIC_CACHE);
          mesh = JSON.parse(
            fs.readFileSync(path.join(job.caseDir, `mesh_${job.meshKey}.json`), "utf8")
          );
        } catch {
          mesh = null; // no surface stats — the mesh block is absent
        }
      }
      const payload = { jobId };
      if (job.key) payload.key = job.key;
      if (mesh) {
        payload.mesh = mesh;
        payload.surface = `cache/mesh_${job.meshKey}.ply`;
      }
      job.emit({ name: "done", payload });
    } else if (job.terminated) {
      // The user stopped this job (POST .../terminate). A kill exits non-zero,
      // so this branch — never the code-0 one — is also what guarantees a
      // terminated solve stages nothing: no result .npz, no mesh-cache write.
      // Report it as such (the golden string the client matches) instead of a
      // misleading log tail.
      job.emit({
        name: "failed",
        payload: { jobId, stage: job.lastStage ?? "meshing", error: TERMINATED_ERROR },
      });
    } else {
      // The honest failure text is usually in log.simpleFoam: run_case.sh
      // redirects mpirun/simpleFoam's output there, so a solver crash (FPE
      // backtrace, "exited on signal 8") lands in the log — while the child's
      // stderr may hold only stale meshing-stage warnings. Prefer the log tail
      // when it exists; pre-solve failures (no log yet) fall back to stderr.
      let solveTail = "";
      try {
        solveTail = fs
          .readFileSync(path.join(caseDir, "log.simpleFoam"))
          .toString("utf8")
          .trim()
          .split("\n")
          .slice(-12)
          .join("\n");
      } catch {
        /* no log — failed before the solve started; stderr is the source */
      }
      job.emit({
        name: "failed",
        payload: {
          jobId,
          stage: job.lastStage ?? "meshing",
          error:
            solveTail ||
            stderrTail.trim().split("\n").slice(-12).join("\n") ||
            `exit code ${code}`,
        },
      });
    }
    store.finish(jobId, code === 0 ? null : `exit code ${code}`);
    for (const r of job.listeners) {
      if (r.writable && !r.writableEnded) r.end();
    }
    job.listeners.clear();
  });
}

/** Terminate a job the user cancelled (Phase 7 S4). Idempotent — a double
 *  click must not double-fire. Marking the job FIRST (before the kill) is what
 *  the exit handler reads to report "terminated by user"; the kill is the
 *  whole tree (bash → mpirun → ranks — see lib/kill.js), and a killed run
 *  exits non-zero, so the exit handler stages nothing: no result .npz, no
 *  mesh-cache write. A terminated solve saves no data. */
function terminateJob(job) {
  if (job.terminated || job.finished) return;
  job.terminated = true;
  if (job.abandonTimer) {
    clearTimeout(job.abandonTimer);
    job.abandonTimer = null;
  }
  if (!job.child) {
    // Created but never started (the client POSTed and hasn't opened the
    // stream, so there is no child to kill) — fail it at once; the event is
    // buffered for the stream's replay.
    job.emit({
      name: "failed",
      payload: { jobId: job.id, stage: "meshing", error: TERMINATED_ERROR },
    });
    store.finish(job.id, TERMINATED_ERROR);
    for (const r of job.listeners) {
      if (r.writable && !r.writableEnded) r.end();
    }
    job.listeners.clear();
    return;
  }
  killTree(job.child.pid);
}

// ---- HTTP -----------------------------------------------------------------

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (url.pathname === "/api/jobs" && req.method === "POST") {
    readBody(req)
      .then((body) => {
        let parsed;
        try {
          parsed = JSON.parse(body || "{}");
        } catch {
          return sendJson(res, 400, { error: "invalid JSON body" });
        }
        const { ply, config } = parsed;
        if (typeof ply !== "string" || !ply) {
          return sendJson(res, 400, { error: "missing or empty `ply`" });
        }
        if (!config || typeof config !== "object") {
          return sendJson(res, 400, { error: "missing `config`" });
        }
        // mode "mesh" runs a mesh-only job (build + surface, no solve); the
        // default "solve" runs the full pipeline and also produces the surface.
        const mode = parsed.mode === "mesh" ? "mesh" : "solve";

        // The remaining solve restriction (k-ε) blocks a SOLVE, not a mesh
        // build. So the backstop applies only to mode "solve" (the client's
        // solve gate is the first line; this is the server-side defense-in-
        // depth). (free-air is solved now — a ground-off object is a body in a
        // uniform freestream; boundary layer is always on — so neither blocks.)
        if (mode !== "mesh") {
          const reason = unsupportedReason(config);
          if (reason) return sendJson(res, 400, { error: reason });
        }

        const job = store.create();
        if (!job) {
          // The slot is held — say by WHOM (S4 busy-report): the client can
          // then name the job (if it's the client's own) and offer to
          // terminate it instead of showing a bare dead-end error.
          const busy = store.active();
          return sendJson(res, 409, {
            error: "a job is already running",
            active: busy
              ? {
                  jobId: busy.id,
                  stage: busy.lastStage ?? "meshing",
                  mode: busy.mode ?? "solve",
                  created: busy.created,
                }
              : null,
          });
        }

        job.caseDir = path.join(CASES_ROOT, job.id, "case");
        job.iters = Math.max(1, Math.min(100000, Math.floor(Number(config.iterations) || 1)));
        job.mode = mode;
        job.meshKey = meshKeyOf(config, Buffer.from(ply, "base64"));
        job.lastStage = "meshing";
        job.listeners = new Set();
        job.events = [];
        job.emit = (ev) => {
          const framed = frameEvent(ev);
          job.events.push(framed);
          for (const r of job.listeners) {
            if (r.writable && !r.writableEnded) r.write(framed);
          }
        };

        try {
          const plyPath = path.join(path.dirname(job.caseDir), "upload.ply");
          fs.mkdirSync(path.dirname(plyPath), { recursive: true });
          fs.writeFileSync(plyPath, Buffer.from(ply, "base64"));
          const args = configToArgs(config, plyPath, job.caseDir, PROCS);
          const made = spawnSync(PYTHON, [path.join(REPO, "scripts", "make_case.py"), ...args], {
            encoding: "utf8",
          });
          if (made.status !== 0) {
            throw new Error(`make_case.py failed:\n${(made.stderr || made.stdout || "").slice(-2000)}`);
          }
        } catch (err) {
          store.finish(job.id, String(err.message ?? err));
          return sendJson(res, 400, { error: String(err.message ?? err) });
        }

        // The job slot is freed only on child exit, and the child only spawns
        // from GET /events — so a client that POSTs and never connects would
        // block every later POST with 409. Abandon after a grace period.
        job.abandonTimer = setTimeout(() => {
          if (job.child) return; // a client connected; the solve owns the lifecycle
          const err = "abandoned: no client connected to the event stream";
          job.emit({ name: "failed", payload: { jobId: job.id, stage: "meshing", error: err } });
          store.finish(job.id, err);
        }, ABANDON_MS);

        return sendJson(res, 200, { jobId: job.id, iters: job.iters });
      })
      .catch((err) => sendJson(res, 400, { error: String(err.message ?? err) }));
    return;
  }

  const t = url.pathname.match(/^\/api\/jobs\/([^/]+)\/terminate$/);
  if (t && req.method === "POST") {
    const job = store.get(t[1]);
    if (!job) return sendJson(res, 404, { error: "no such job" });
    if (job.finished) return sendJson(res, 409, { error: "the job already finished" });
    terminateJob(job);
    return sendJson(res, 200, { ok: true });
  }

  const m = url.pathname.match(/^\/api\/jobs\/([^/]+)\/events$/);
  if (m && req.method === "GET") {
    const job = store.get(m[1]);
    if (!job) return sendJson(res, 404, { error: "no such job" });

    res.setHeader("content-type", "text/event-stream");
    res.setHeader("cache-control", "no-cache");
    res.setHeader("connection", "keep-alive");
    res.setHeader("x-accel-buffering", "no");
    res.flushHeaders();

    // Replay whatever has already streamed (a reconnect, or a finished job).
    for (const framed of job.events) res.write(framed);

    if (job.finished) {
      res.end();
      return;
    }

    job.listeners.add(res);
    if (!job.child) startSolve(job);
    res.on("close", () => job.listeners.delete(res));
    return;
  }

  res.statusCode = 404;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ error: "not found" }));
});

server.listen(PORT, () => {
  console.log(`solve server listening on :${PORT} (cases: ${CASES_ROOT})`);
});
