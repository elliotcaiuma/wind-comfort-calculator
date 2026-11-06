# SOLVING tab — requirements

> Compiled 2026-11-05 from the SOLVING-tab design discussion. Tag per item:
> **S** = you stated/confirmed this · **D** = decided in planning (confirm or strike) · **O** = open — your call, see §7.
> A ✅ at the right of a line means implemented AND live-verified.

## 1. Concept

1. **S** The SOLVING tab (walkthrough card 3) runs the workbench's objects on the real solver (the same `POST /api/jobs` → SSE pipeline as the single-object live solve) and shows per-object convergence while they run. ✅
2. **S** The server is unchanged: one active job at a time; the app queues jobs client-side and runs them one at a time, in order. ✅
3. **D** A *job* = one object at one (speed, θ, φ) combination of that object's OWN sweeps — `batchJobs` already expands this; the SOLVING tab runs the resulting list. ✅

## 2. Object selector

4. **S** The object is chosen with the **same dropdown** (shared `<select>` skin) as the SETUP object switcher. ✅
5. **S** The convergence plot is for the **selected object**. ✅
6. **S** While a run is in progress the dropdown **follows the currently running object**; you can switch manually at any time (it never locks).

## 3. Convergence display

7. **S** **One big convergence plot** (U, p, k, ω residuals, log-y, with Cd) shows the selected job. ✅
7a. **S** The plot is **labelled**: a rotated **residual** title on the y-axis (the decade ticks `1e-6…1e0`), **iteration** under the x-axis. ✅
8. **D** Below the plot: **one row per job of the selected object** — `object · speed m/s · θ° · φ°` + status chip (queued / running + progress / done ✓ + Cd / failed + error) + progress bar while running. ✅
8a. **S** During the **meshing** stage (no iteration total exists yet) the row's progress bar — and the header chip's — show an **indeterminate slide** instead of sitting at 0%; it becomes determinate (iter/iters) when the `solving` stage starts. ✅
9. **D** Clicking a row selects that job for the plot; the running job's row is highlighted, and its plot is shown while it runs and after it finishes. ✅
9a. **S** The convergence plot **survives the run ending, a reload, and a workbench switch**: each finished job's convergence points are stored in its `results` record (a `series` field — `iter` + residuals + per-point Cd, absent for a job that never iterated), and clicking a restored row — e.g. `demo-1 (solved)` after a reload — **redraws that job's plot**. The ⤓ PNG button works on the restored plot too. ✅
10. **D** A batch summary line: `N of J done · M failed · running <object>…` — the honest end state. ✅
10a. **S** The big plot is **240px tall (2× the first cut)** and the content column (summary + plot + rows) is **capped at 1080px, centred** — fluid below the cap — so a wide monitor doesn't stretch it into a full-bleed slab, while plot + job rows still fit one screen (chart surfaces must fit the pane — UI-GUIDE §7.8). ✅
10b. **S** A **⤓ PNG** button (run row) saves the currently shown plot as a **PNG image** — the filename encodes object/speed/θ/φ (e.g. `convergence-tower-10m-θ90-φ0.png`); disabled while the plot has no data.

## 4. Run controls

11. **S** **Solve individual** runs the selected object's jobs (its full speed × θ × φ sweep). ✅
12. **S** **Solve all** runs every object's jobs in the workbench, **one object at a time, in series** (objects outer, each object's full speed × θ × φ sweep completes before the next object starts).
13. **D** While a run is in progress, Solve / Solve all are **disabled** (the server allows one active job anyway); they re-enable when the batch finishes. ✅
14. **D** A failed job does **not** stop the batch; its row shows failed + error and the queue moves on.
15. **S** A mesh gets solved multiple times. The combo identity is **speed/θ/φ only** — mesh refinement, domain size and iteration count are **irrelevant**. Starting a run whose jobs include a combo that already has a stored **DONE** result **warns the user** with the list of jobs that would be replaced: **OK = run everything (the new values replace the stored ones)**; **Cancel = keep the listed values, run the rest**. A stored FAILED result is not a solved value — retrying a failed job asks nothing. ✅ (warn + Cancel-keeps + OK-replaces all live-verified 2026-11-05; see §7.4 on a *failed* re-solve superseding a stored done record)
16. **S** Leaving the SOLVING view (or the Workbench page) mid-run does not stop the run — the event subscription stays open and the state is intact when you come back.
17. **S** While a run is in flight, the **header** (mounted in every view) shows a **run chip**: a live progress bar + `Solving N of M · <object>` so the batch stays trackable from any tab; **clicking it continues** — back to the SOLVING view. The bar fills with the **running job's own iteration fraction** (it moves during a solve, not only when jobs settle) and slides indeterminate while meshing. The chip hides when the queue drains. ✅
17a. **D** The client's SSE stream rides out a **~10-minute network stall** (200 retry events; the counter resets on every successful (re)connect) — a long solve survives a dropped connection because the server keeps solving and replays the full event history. (Observed 2026-11-05: the previous 45 s budget falsely failed a job during the eventless meshing stage while the server kept solving.)

## 5. Viewer hand-off

18. **S** **View result** — a global button opens the selected object's newest **solved result** (its latest done job's field, live or stored) in the Viewer; disabled until the object has a solved field.
19. **S** A **View** button on each **done** job row opens that job's actual solved field (its exact speed/θ/φ) in the Viewer — the existing solved-result flow (`viewSolvedResult(objectId, key)`, key from the `done` event). ✅
19a. **S** In the Viewer's **solved mode** the top bar shows the original tower-viewer-style **Speed / φ / θ `<select>` pickers** for the solved object — a cascade over that object's finished solves (the same pure `solvedVariations` bridge the gallery hover panel uses, so they can't drift). Picking a combo **loads that job's field immediately** (no separate View button); the pickers seed from the field currently on screen. Only jobs with a stored `done` result appear. ✅

## 6. Persistence

20. **S** Finished jobs are **saved into the workbench**: the `.wcc` gains a `results` list — per finished job `{ objectId, speed, θ, φ, status, Cd, resultKey, error, at }` (`error` = the failed job's text, null for done jobs — the failed row's error display needs it, so it rides in the record rather than only in the live state). ✅
21. **D** After a reload the job list is **restored from the workbench**: finished rows show their status + Cd + View. A run that was in progress is cleared — the in-flight job keeps finishing on the server, but the UI does not re-attach to it (§7.1). ✅ (observed: a done row restored across a full reload; a give-up'd 3000-iter job kept finishing on the server, staging its field, with the UI not re-attaching)
22. **D** A re-solve **supersedes** the earlier record for the same (object, speed, θ, φ) (the run's own warning first, §4.15); removing an object from the workbench removes its records.
23. **D** Load is lenient: old `.wcc` files without `results` → empty list; **no schema version bump** (new optional field).
24. **D** The result key pins the EXACT config that was solved (the cache key hashes the full config) — a stored row still opens the right field even if the object's setup changed afterwards. ✅

## 7. Open questions — your call

1. **Mid-run reload** — the in-flight job keeps running on the server, but its result is lost to the UI (the cache key arrives in the terminal event, which the reloaded client misses). Accept, or do you want the server to remember finished jobs briefly?
2. **Run continues after leaving the SOLVING view?** (§16) Confirm the run keeps going in the background.
3. (Out of scope — flag if wanted): parallel server-side jobs, solved results landing in the Gallery, pause/resume mid-run.
4. **RESOLVED 2026-11-06 ("Only success replaces")** — a FAILED re-solve now **KEEPS** the stored DONE record for the same combo (a crash is not a *value* — the FPE of 2026-11-05 flipped `done ✓ Cd 0.581` to `failed` and wiped the result). A failed record still replaces a stored FAILED one (newest failure text wins), and a first solve is recorded whatever its status. The row of a failed re-solve of a stored done shows the failure live, but keeps the stored done's **View** button (§5.19) so the result stays reachable without a reload. ✅ (`addResults` guard in `workbenchModel`, node-tested + live-verified 2026-11-06)

## 8. Setup error handling (added 2026-11-06)

> The ask: "a complete set up error handling like floating point error — display it and let the user have more freedom to refine the mesh in the setup stage."

25. **S** A failed job's row shows a **classified one-line summary**, not a raw log dump — four kinds: **case** (the config can't be solved yet: free-air / k-ε / boundary-layer-off), **fpe** (the solver diverged — simpleFoam's floating-point-exception trap), **mesh** (the mesh is too large, or could not be built), and an honest **other** fallback (the first non-empty line of the log). ✅ (mesh + case live-verified; fpe pinned against the real 2026-11-06 demo-1 FPE tail in the node tests)
26. **S** Each failure carries an **actionable hint** naming the SETUP fix — e.g. fpe: "check the object's SCALE in SETUP → Object setting — a PLY in mm reads as kilometres … Scale 0.001 for mm — or coarsen the Mesh refinement, then Re-run"; mesh: "coarsen the Mesh refinement, shrink the Domain multipliers, or reduce the object's Scale in SETUP, then Re-run." ✅
27. **S** The full raw error tail stays available in a **collapsible "raw log"** under the hint (a `<pre>`, scroll-capped). ✅
28. **S** A failed row gets a **Re-run** button — re-runs that job with its **CURRENT** setup (a re-run that would replace a stored DONE value gets the §4.15 supersede warning first; a re-run of a pure failure asks nothing). ✅ (end-to-end live-verified: failed cap-block row → SETUP fix → Re-run → real solve → `done ✓ Cd 0.580` superseding the failed record, incl. the same-spec-reference re-enqueue path that the `drainQueue` identity bug broke)
29. **S** A failed row gets a **Fix in SETUP** button — opens SETUP with that job's object selected and the **Mesh section already open**. ✅
30. **D** **Pre-solve cap block** — the same cell estimate the SETUP readout shows is re-checked when the job starts; if it exceeds the solver's 2,500,000-cell cap the job fails **instantly in the browser** (classified "mesh", no server round-trip, no minutes of meshing). A mesh that can't be parsed passes — the server's guard decides. ✅
31. **D** The SETUP **Mesh section** shows a **live cell-count estimate** under the refinement picker — `~N cells`, red + `— over the 2,500,000-cell solver cap` when over — updating as scale / flip / ground / elevation / domain / refinement change. ✅ (all three states live-verified: under-cap, over-cap red, live updates on refinement + domain edits)
32. **D** A **scale sanity warning** under the size readout when the placed object's max dimension ≥ 1000 m — "the object is 42000 m across — likely a PLY in millimetres at Scale 1.0; try Scale 0.001" (the mm-PLY foot-gun that caused the 2026-11-06 FPE). ✅
33. **D** The server's own `MAX_CELLS` ABORT guard stays as the backstop (the estimate can drift from snappyHexMesh's actual count); its failures land in the same "mesh too large" classification.
34. **D** A failed record persists the **stage** it died in (`meshing` / `solving` / `client`), so a reloaded failed row **re-classifies identically** to the live one (the stage-wide mesh bucket needs it). ✅

## 9. Decision log

| Date | Decision |
|---|---|
| 2026-11-05 | Job rows + one big plot · dropdown follows the run · global + per-job View · finished results persist into the `.wcc` |
| 2026-11-05 | Button renamed **Solve → Solve individual**; the global Viewer button is **View result** (opens the selected object's newest solved field, not object mode); the big plot height capped so plot + rows fit one screen |
| 2026-11-05 | Plot **240px** (2×) + content column **1080px capped/centred** · axis titles (residual / iteration) · **⤓ PNG** export · **indeterminate meshing bar** (row + chip) · chip bar tracks the running job's iter fraction · re-solving a done combo **warns first** (OK = replace, Cancel = skip those jobs) — combo identity is speed/θ/φ only |
| 2026-11-05 | Viewer **solved-mode top bar** gains the tower-viewer-style **Speed / φ / θ pickers** (cascade over the object's finished solves via the shared `solvedVariations` bridge; pick loads that field immediately) · SSE retry budget widened to ride out a ~10 min stall (counter resets on reconnect) so a long solve survives a dropped connection · a **failed** re-solve currently supersedes a stored done record — flagged as open question §7.4 |
| 2026-11-05 | Two-axis review fixes: the SSE reducer is **replay-safe** (replayed `iter` events on a reconnect no longer re-append plot points — the ~10-min stall tolerance makes reconnects routine) · the combo identity has **one exported `comboKey` builder** in `workbenchModel` (the live rows and the stored records key off the same one) · **⤓ PNG** re-enables the moment the plotted job draws its first point · two un-requested server-side enablers: the `failed` event prefers the **`log.simpleFoam` tail** over raw stderr (the real FPE/backtrace text reaches the row), and `blockMeshDict` uses v2412's `scale` keyword (the old `convertToMeters` is deprecated) |
| 2026-11-06 | §7.4 **resolved: only a successful re-solve replaces a stored done record** — a failed re-solve keeps the stored result (the row still shows the failure live, but keeps the done's View); a failed record still supersedes a stored failed one |
| 2026-11-06 | **Stored convergence** — finished jobs persist their `series` (iter + residuals + Cd points) in the `.wcc` record; the plot redraws from a restored row after a reload / workbench switch (§3.9a) · Viewer **object/solved-mode top bar shrinks to fit** (the name ellipsizes with a title tooltip, buttons `nowrap`) so it never overflows a narrow width |
| 2026-11-06 | **Streamlines pass through the object's holes** — the sampled grid no longer zero-fills the solid body (`--solid-stl` zero-fill removed in `sample_grid.py`), so hole-through flow data survives to the client, and the client's streamline integrator stops on solid test with **velocity awareness**: a voxel inside the body that carries flow is traversed, a dead one stops the line |
| 2026-11-06 | **Setup error handling (§8)** — classified failure summary + actionable hint + collapsible raw log on failed rows · **Re-run** (current setup) + **Fix in SETUP** (opens that object's Mesh section) row actions · **pre-solve cap block** (the SETUP estimate refuses a >2.5M-cell job in the browser, instantly) · **live cell-count estimate** in the SETUP Mesh section · **scale sanity warning** (≥1000 m → "likely mm PLY, try Scale 0.001") · failed records persist their **stage** so a reload re-classifies identically |
| 2026-11-06 | Two live-verification bug fixes on the §8 paths: **Re-run of a live failed row stranded the queue** — `drainQueue` read its drained signal as "advance left the active spec unchanged" (object identity), but a Re-run re-enqueues the SAME spec reference that already sits in the active slot, so the re-advance looked like a no-op and the queue sat pre-bindJob ("running" forever, buttons locked). The drained signal is now an EMPTY `pending` (the terminal job still keeps its slot) · **Fix in SETUP** pre-open was lost on a first SETUP visit (the per-object section is lazy + async — there was no detail to open yet); a one-shot `pendingOpen` intent is now applied by the build for that object |
| 2026-11-06 | Two-axis review fixes on the error-handling build: **clicked stored-only row wins over the run's live jobs** — `plotJobState`'s two generic live fallbacks are now guarded by `!plotCombo`, so after an in-session run finishes (the terminal job keeps its queue slot), clicking a stored row whose combo wasn't in the run draws that row's persisted `series`, not the run's terminal job's plot (live-verified both directions via the ⤓ PNG filename) · the SSE **give-up** synthetic `failed` event uses stage `client` (as `failLocal` does) instead of `stream` — a fourth value outside the record's meshing/solving/client list · shared seams: `meshCellsFor` (the placed-box → estimate tail, SETUP readout + cap block can't drift) and `meshSurfaceArea` (the geometry → PLY-area extraction, 2 sites) · the shrunk label-button skin is one grouped CSS rule (`.wb-jobview, .wb-jobacts .reset-view`) · UI-GUIDE gains the **warning amber** `#e8b45a` token + the job-row shapes (§3j) |
