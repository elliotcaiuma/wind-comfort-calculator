# Phase 3B — Live solve: frontend hand-off + field-loading

**Status:** plan (not implemented) · **Date:** 2026-11-02

> This is the **Stage 5/6 detail** behind Part 1 of the consolidated
> `PHASE-3B-4-PLAN.md` ("finish live solve → AI surrogate"). Read that for the
> roadmap, dependencies and Phase 4; this doc carries the exact contracts and
> file-by-file steps.

**Predecessors.** `PHASE-3B-SOLVE-PROGRESS.md` (mock-first solve UI — done,
`e31298e`→`d96e49e`) and the real-solver server work (`c188c9d`→`4a2eff7`): the
2412 Docker image, the general PLY reader + FOAM transform port, the
uploaded-geometry `make_case.py` mode, and the `server/` plain-Node job API + SSE.
This doc plans the two increments that remain to make the browser's **Solve** button
drive a *real* solve end-to-end and then **show the solved flow** in the Viewer.

---

## 1. Context — exactly where we are

Today the two halves of Phase 3B are built but not connected:

- **Server (built, verified).** `server/server.js` (in the `foam` container) speaks
  `POST /api/jobs` (body `{ ply: base64-string, config: BakeConfig }`) and
  `GET /api/jobs/:id/events` (SSE `start/stage/iter/done/failed`). It spawns
  `run_case.sh`, streams real residuals (U = max Ux/Uy/Uz, p, k, ω) + a live Cd every
  50 iters, and writes a solved `<key>.npz` + `.json` cache entry. Smoke-tested live
  (demo-1.PLY @ 100 iters → done, Cd 3.56).
- **Frontend (still on the mock).** `app/vite.config.ts` still mounts
  `solveMockServer()` — a dev-only Vite middleware speaking the *same* SSE contract,
  driven by `mockConvergence`. The Setup **Solve** handler (`app/src/ui/setup.ts:564`)
  POSTs only `{ iters }` and never touches the real server. There is no Vite proxy to
  `foam:3000`.

**The single seam that makes this safe** is the SSE contract
(`app/src/solve/contract.ts`, byte-mirrored in `server/lib/contract.js`). The mock and
the real runner are two adapters behind it; the progress UI is unchanged across the
swap. Stage 5 swaps the adapter and sends the full config; the solve UI is untouched.

## 2. The contract the two sides must meet (no drift)

The real server's `POST /api/jobs` expects (see `server/server.js:185-237`,
`server/lib/makeArgs.js`):

```
{ ply: string,   // base64 of the uploaded PLY bytes
  config: { objectId, flip: {x,y,z}, scale, ground, floatHeight,
            domain: {px,nx,py,ny,pz,nz}, windSpeed, windAzimuth, windElevation,
            meshRefinement, boundaryLayer, turbulenceModel, iterations } }
```

and rejects with 400 via `unsupportedReason(config)` (makeArgs.js:13) when:

| config | reason |
|---|---|
| `ground !== true` | `free-air (ground off) not solved yet` |
| `turbulenceModel !== "kOmegaSST"` | `k-ε not solved yet (k-ω SST only)` |
| `boundaryLayer !== true` | `boundary-layer-off not solved yet` |

**Correction to the earlier plan.** The Stage-4 plan listed *asymmetric domain
offsets* among the deferred cases. That is no longer true: Stage 3 added
`make_case.py --domain-offsets px nx py ny pz nz`, which the server already passes
through (`configToArgs`), so **asymmetric per-axis offsets are supported now** — they
are *not* blocked. The honest-block set is exactly the three rows above.

## 3. Stage 5 — frontend hand-off (four changes, one commit)

Swap the mock adapter for the real server, send the full config, and fix a real
residual-plot bug that only shows once real residuals stream. **No solve-UI change.**

### 5.1 Vite proxy + drop the mock

`app/vite.config.ts`:
- Delete the entire `solveMockServer()` plugin and its `Job` interface +
  `DEFAULT_ITERS`/`MESH_MS`/`SOLVE_MS` constants; remove the now-unused imports
  (`frameEvent`, `SolveEvent`, `mockConvergence`).
- Add a dev proxy so the browser keeps a single `:5174` origin and no CORS appears:
  ```ts
  server: {
    port: 5174,
    host: true,
    proxy: { "/api": { target: "http://foam:3000", changeOrigin: true } },
  },
  ```
  `foam` resolves on the compose network **only inside the `viewer` container** (the
  documented dev flow — `docker compose --profile bake up -d foam`). On native
  Windows Node the proxy would `ECONNREFUSED`; that's expected and out of scope.
- `plugins: []` (or drop the field).

**DX note (call out in the commit + README already updated):** with the mock gone,
Solve now *requires* the `foam` service running. A solve with `foam` down fails
cleanly through the existing `endSolve("Solve failed: …")` path (HTTP 502/network
error → the honest status line). This is acceptable — the whole dev flow is
Dockerized — but it is the one behaviour change to flag.

### 5.2 Full config POST

`app/src/ui/setup.ts` Solve handler (`:564`):
- Fetch the uploaded object's PLY bytes from the IndexedDB object store
  (`data/objectStore.ts` `get(st.config.objectId)` → `.ply: ArrayBuffer`) and
  **base64-encode** them (chunked `btoa` over the buffer — an ArrayBuffer can exceed
  `btoa`'s string length).
- POST `{ ply, config: st.config }` (the full `BakeConfig`). Extra fields
  (`updatedAt`) are ignored server-side.
- Keep the existing `{ jobId }` → `solveHandle.start(jobId)` → SSE flow unchanged.

The pure encoding step (`plyBytesToBase64(ArrayBuffer): string`) is a candidate for a
small **pure seam** in `data/` (node-tested) so the handler stays thin — mirroring the
repo convention.

### 5.3 Honest blocking (client-side, before POST)

Add a pure `unsupportedSolveReason(config: BakeConfig): string | null` — a **client
mirror** of `server/lib/makeArgs.js` `unsupportedReason`, in `data/bakeConfig.ts`
(node-tested). It returns the same one-line reason for the same three conditions
(`ground !== true` / `turbulenceModel !== "kOmegaSST"` / `boundaryLayer !== true`).

In the Solve handler, before POSTing: if `unsupportedSolveReason(st.config)` is
non-null, disable the Solve button and show the reason in the status line — **never a
silent clamp** (the honest-claims rule). The server's own `unsupportedReason` remains
the backstop (defense-in-depth), but the UI blocks first so the visitor gets the
reason without a round-trip.

**Cross-language sync note:** this is the third TS↔JS contract after the cache key and
the SSE frame. Both sides assert golden vectors; add a comment on each pointing at the
other (`server/lib/makeArgs.js` ↔ `data/bakeConfig.ts`), and a test case pinning each
of the three reasons so they can't drift.

### 5.4 `residualToY` clamp (a real bug, exposed by real residuals)

`app/src/solve/convergenceData.ts:47-51` maps `y = log10(residual)`. A converged
equation prints `Initial residual = 0` (the real `simpleFoam` output, unlike the mock's
~1e-8 floor), so `Math.log10(0) === -Infinity` and the line collapses / the canvas
NaNs. Fix:

```ts
export function residualToY(residual, domain, height) {
  const span = domain.yMaxLog - domain.yMinLog;
  const clamped = Math.max(residual, 1e-12);   // converged equations print residual 0
  const t = span > 0 ? (domain.yMaxLog - Math.log10(clamped)) / span : 0;
  return t * height;
}
```

Add vitest cases in `app/tests/solve.convergenceData.test.ts`: `residual = 0` and a
negative guard map to the floor (no `-Infinity`/`NaN`).

## 4. Stage 6 — load the solved field into the Viewer (design)

> **Status: implemented** (2026-11-03, four stages S1–S4 — see the plan
> `C:\Users\elliotcai\.claude\plans\before-moving-on-i-stateless-nygaard.md`). The
> actual cut **deviated from the "prefer the former" note in §4.5** on one point: the
> `done` SSE event was extended to `{ jobId, key }` (not a second result fetch), and the
> server *stages* the solved `<key>.{npz,json}` into the Vite-served `app/public/cache/`
> (not a per-job result route). Commits `8c5a42f` (S1) · `988eb9f` (S2) · `1e9264f`
> (S3+S4). The `renderCase`/`transformUploadedMesh`/`viewSolvedResult` extraction in
> `main.ts` is the §4.4 `loadField` seam under a different name.

**Separate increment, not in Stage 5.** The solve writes a solved `.npz`/`.json`
cache entry (the same format the pre-baked viewer loads), but nothing yet renders it.
The Viewer must load an uploaded object's *freshly solved* field — streamlines, forces,
Lawson comfort — exactly like a baked case.

### 4.1 Where the solved result lives

`run_case.sh` → `convert_building_cfd.py` writes `<key>.npz` + `<key>.json` to
`data/building_cache/` (the bind mount, shared host ↔ both containers), and prints
`done: cache key <KEY> in <dir>` (`run_case.sh:242`). The viewer's pre-baked path loads
from `app/public/cache/` + `manifest.json` (staged by `stage_public.py`) — a fresh
uploaded-object solve is **not** staged, so it needs a new load path.

### 4.2 Recommended: serve the job result, keyed by job

Because the demo is **concurrency = 1** (one `simpleFoam` at a time) and each uploaded
object's solve is ephemeral, the simplest correct path is to **serve the solved
`.npz`/`.json` from the job**, not to fold it into the shared cache key:

- New route `GET /api/jobs/:id/result` → `{ cacheKey, npzUrl, jsonUrl }` (or streams
  the two files). The server knows the key because it tails `run_case.sh`'s
  `done: cache key <KEY>` line — capture it into the job record on exit.
- After the frontend receives `done`, it calls the result route and loads the `.npz`
  (via `data/npz.ts`) + `.json` (via `data/cases.ts`) with the *existing* baked-case
  render path in `main.ts` — streamlines, `forceArrows`, `metricsPanel` all unchanged.
  The uploaded object's mesh (`parseBuildingPly`) is already loaded; only the field
  arrives fresh.

This sidesteps the cache-key-collision hazard below (each job's result is keyed by
`jobId`, not the 16-hex key).

### 4.3 The §6b cache-key hazard (must be resolved before this ships)

`app_state_for` (`convert_building_cfd.py`) keys on wind/speed/terrain/building/
floatHeight only — **not** `scale`, `ground`, the six `domain` offsets, `flip`,
`meshRefinement`, `boundaryLayer`, or `turbulenceModel`. Stage 5's honest block removes
`ground`/`turbulenceModel`/`boundaryLayer` as variables, but `scale`, `flip`, `domain`
and `meshRefinement` remain: two solves of the same object at different `scale` would
**collide on one cache key**. Serving per-job (`4.2`) avoids this for the demo; the
alternative — fold every key-affecting field into the key (as
`PHASE-3B-DESIGN.md` §6b notes) — is only needed when solves persist as shared cache
rows (cloud / multi-tenant, out of scope).

### 4.4 Viewer wiring

- `main.ts` gains a "load solved field for the viewed uploaded object" path: after a
  solve completes on an object the Viewer is showing, fetch the job result and apply it
  (clear the "CFD overlays cleared" state, render the field). Reuse `load(key)`'s tail
  (field → streamlines/vectors/forces/metrics) behind a `loadField(url)` seam so baked
  and solved objects share one render path.
- The top-bar "Simulate" → Setup pre-select (already in `d96e49e`) stays the entry
  point; the return-to-Viewer + field-load is the new piece.

### 4.5 Open decisions (resolve at Stage-6 time)

- **Result transport** — `GET /api/jobs/:id/result` JSON (URLs) vs. streaming the
  `.npz`/`.json` bytes inline. The `.npz` is ~MBs; URLs + a static-ish serve is simpler.
- **`done` payload** — keep `{ jobId }` and fetch the result in a second call (contract
  unchanged), or extend `done` to `{ jobId, cacheKey }` (one less round-trip, touches
  both `contract.ts` and `contract.js` + their golden-vector tests). Prefer the former
  unless latency matters.
- **Persistence** — does the solved field outlive the session (write to IndexedDB beside
  the object), or is it ephemeral (re-solve to see it again)? For the demo, ephemeral is
  fine and simpler; decide explicitly.

## 5. Staging (house loop: implement → :5174 → `/code-review` → commit + push)

1. **★ Stage 5** (one commit): Vite proxy + drop the mock · full `{ ply, config }` POST ·
   `unsupportedSolveReason` + honest blocking · `residualToY` clamp. Node-test the two
   pure seams (`unsupportedSolveReason`, `plyBytesToBase64`) + the clamp cases; fact-check
   on :5174 with `docker compose --profile bake up -d foam`: a real solve streams a real
   falling residual curve → done; an unsupported config (k-ε / ground off / boundary-layer
   off) disables Solve with the reason.
2. **Stage 6** (separate commit): job-result route + viewer field-load. Fact-check: upload
   → Solve → done → the Viewer renders the solved streamlines/forces/comfort.

## 6. Verification

- **Gates:** `node ../node_modules/typescript/lib/tsc.js --noEmit` + `npx vitest run` +
  eslint (app); `py -3 -m pytest scripts/tests` (Python); `node --test server/test`
  (server).
- **Live (:5174, headless `$B`; never 5173):** with `foam` up, Solve a real object
  (demo-1.PLY, scale 0.001) and watch real residuals fall on the log-y graph to `done`;
  set k-ε / ground-off / boundary-layer-off and confirm Solve is disabled with the honest
  reason; (Stage 6) confirm the solved field renders in the Viewer.
- **`/code-review` per stage** — Standards + Spec (Spec source = this doc).

## 7. Files touched

- **Stage 5:** `app/vite.config.ts` (proxy, drop mock) · `app/src/ui/setup.ts` (full
  config POST + blocking) · `app/src/data/bakeConfig.ts` (new `unsupportedSolveReason`) ·
  `app/src/data/` (new `plyBytesToBase64`, if extracted) · `app/src/solve/convergenceData.ts`
  (clamp) + `app/tests/solve.convergenceData.test.ts` + `app/tests/bakeConfig.test.ts`.
- **Stage 6:** `server/server.js` (+ result route, key capture) · `server/lib/*` ·
  `app/src/main.ts` (+ solved-field load path) · possibly `app/src/ui/setup.ts` (return
  to Viewer) · `server/test/*`.

## 8. Out of scope (unchanged)

Free-air, k-ε, and boundary-layer-off solves (honestly blocked); the cache-key extension
for persistent uploaded-object cache rows; cloud hosting / multi-tenant; GPU acceleration
(CPU `simpleFoam` is fine for the demo); loading the solved field into the **gallery**
(Stage 6 is Viewer-only).
