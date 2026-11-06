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
9. **D** Clicking a row selects that job for the plot; the running job's row is highlighted, and its plot is shown while it runs and after it finishes.
10. **D** A batch summary line: `N of J done · M failed · running <object>…` — the honest end state. ✅
10a. **S** The big plot is **240px tall (2× the first cut)** and the content column (summary + plot + rows) is **capped at 1080px, centred** — fluid below the cap — so a wide monitor doesn't stretch it into a full-bleed slab, while plot + job rows still fit one screen (chart surfaces must fit the pane — UI-GUIDE §7.8). ✅
10b. **S** A **⤓ PNG** button (run row) saves the currently shown plot as a **PNG image** — the filename encodes object/speed/θ/φ (e.g. `convergence-tower-10m-θ90-φ0.png`); disabled while the plot has no data.

## 4. Run controls

11. **S** **Solve individual** runs the selected object's jobs (its full speed × θ × φ sweep). ✅
12. **S** **Solve all** runs every object's jobs in the workbench, **one object at a time, in series** (objects outer, each object's full speed × θ × φ sweep completes before the next object starts).
13. **D** While a run is in progress, Solve / Solve all are **disabled** (the server allows one active job anyway); they re-enable when the batch finishes.
14. **D** A failed job does **not** stop the batch; its row shows failed + error and the queue moves on.
15. **S** A mesh gets solved multiple times. The combo identity is **speed/θ/φ only** — mesh refinement, domain size and iteration count are **irrelevant**. Starting a run whose jobs include a combo that already has a stored **DONE** result **warns the user** with the list of jobs that would be replaced: **OK = run everything (the new values replace the stored ones)**; **Cancel = keep the listed values, run the rest**. A stored FAILED result is not a solved value — retrying a failed job asks nothing. ✅ (warn + Cancel-keeps + OK-replaces all live-verified 2026-11-05; see §7.4 on a *failed* re-solve superseding a stored done record)
16. **S** Leaving the SOLVING view (or the Workbench page) mid-run does not stop the run — the event subscription stays open and the state is intact when you come back.
17. **S** While a run is in flight, the **header** (mounted in every view) shows a **run chip**: a live progress bar + `Solving N of M · <object>` so the batch stays trackable from any tab; **clicking it continues** — back to the SOLVING view. The bar fills with the **running job's own iteration fraction** (it moves during a solve, not only when jobs settle) and slides indeterminate while meshing. The chip hides when the queue drains.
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
4. **A FAILED re-solve currently SUPERSEDES the stored DONE record** for the same combo (observed live 2026-11-05: an intermittent `simpleFoam` FPE crash replaced the stored done result + Cd, so the row flipped from `done ✓ Cd 0.581` to `failed`). §4.15 says "the new values replace the stored ones" but a crash is not a *value*. Do you want a failed re-solve to **keep** the earlier done record (only a *successful* re-solve replaces it), or is replacing-on-any-terminal-intent correct?

## 8. Decision log

| Date | Decision |
|---|---|
| 2026-11-05 | Job rows + one big plot · dropdown follows the run · global + per-job View · finished results persist into the `.wcc` |
| 2026-11-05 | Button renamed **Solve → Solve individual**; the global Viewer button is **View result** (opens the selected object's newest solved field, not object mode); the big plot height capped so plot + rows fit one screen |
| 2026-11-05 | Plot **240px** (2×) + content column **1080px capped/centred** · axis titles (residual / iteration) · **⤓ PNG** export · **indeterminate meshing bar** (row + chip) · chip bar tracks the running job's iter fraction · re-solving a done combo **warns first** (OK = replace, Cancel = skip those jobs) — combo identity is speed/θ/φ only |
| 2026-11-05 | Viewer **solved-mode top bar** gains the tower-viewer-style **Speed / φ / θ pickers** (cascade over the object's finished solves via the shared `solvedVariations` bridge; pick loads that field immediately) · SSE retry budget widened to ride out a ~10 min stall (counter resets on reconnect) so a long solve survives a dropped connection · a **failed** re-solve currently supersedes a stored done record — flagged as open question §7.4 |
| 2026-11-05 | Two-axis review fixes: the SSE reducer is **replay-safe** (replayed `iter` events on a reconnect no longer re-append plot points — the ~10-min stall tolerance makes reconnects routine) · the combo identity has **one exported `comboKey` builder** in `workbenchModel` (the live rows and the stored records key off the same one) · **⤓ PNG** re-enables the moment the plotted job draws its first point · two un-requested server-side enablers: the `failed` event prefers the **`log.simpleFoam` tail** over raw stderr (the real FPE/backtrace text reaches the row), and `blockMeshDict` uses v2412's `scale` keyword (the old `convertToMeters` is deprecated) |
