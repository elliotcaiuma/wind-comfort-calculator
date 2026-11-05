# WORKBENCH — REQUIREMENTS (draft for refinement)

> Compiled 2026-11-03 from the Phase 5 sessions; §4–§7 updated with the 2026-11-03 layout + panel-role decisions. Tag per item:
> **S** = you stated/confirmed this · **D** = decided in planning (confirm or strike) · **O** = open / tension — your call, see §9.
>
> **✅** at the right of a line = that requirement is implemented (and live-verified on :5174 where the app is involved). Kept current as work lands.

## 1. Core concept

1. **S** A workbench is a *project* — the analogue of an ANSYS Workbench `.wbpj`: a named, openable, saveable file (`.wcc`) that stores your objects and their setup, so you can come back to it and work in it.
2. **S** One workbench holds **multiple objects at a time** — explicitly *different from ANSYS* (one geometry per system). You want to examine and run several objects together. ✅
3. **S** Everything in a workbench runs under **one shared setup** (the "same condition" guarantee): wind, sweep, domain ratio, solver. No per-job wind settings anywhere. Per-object: scale / flip only (§4). ✅
4. **S→O** Original model: the `.wcc` stores **named groups**; each group = its own objects + its own shared conditions; you **browse between groups** in a tree. On 2026-11-03 this was **flattened** — one workbench = one flat batch, no named groups. **Open: are you happy with the flat model, or do you want named groups back?** (§9.1)
5. **S (refined 2026-11-04 → item 25/26)** **Sweep**: every object can be run at a range of wind conditions — now a per-quantity sweep over **Speed / θ / φ** (base → end in N equal steps); the job count `objects × (speed × θ × φ values)` is shown live as you edit. ✅

## 2. The project file (`.wcc`)

6. **S** You must be able to **open and save workbench files** from the app (the way ANSYS opens a `.wbpj`). ✅
7. **D** The file is plain JSON: name + object list + conditions + sweep. **The file name IS the project name** (ANSYS rule).
8. **D** Objects are **referenced by id** into the local object library (IndexedDB) — PLY bytes are *not* embedded in the file. **Open: do you want a portable file (objects embedded) so a `.wcc` opened on another machine just works?** (§9.4)
9. **D** Old v1 files (named-groups schema) are rejected, no migration — there are no real users. ✅
10. **D** Open/Save use the **native file picker** (File System Access API on Chrome/Edge) with a plain **download/upload fallback**; the app never blocks on it. (Research: `.claude/archive/RESEARCH-WORKBENCH-PROJECTS.md`.) ✅

## 3. Archive & workbench lifecycle

11. **S** A **"⊞ Workbench archive"** button lists **all past workbenches** — name, object count, saved date — with per-row actions: **Load / Save / Delete**. ✅
12. **S** A **New workbench** action, always reachable from the header. **Guard (2026-11-03):** when the current workbench has progress that is not saved yet (it is not the untouched default — has objects / changed conditions / opened SETUP — and no `.wcc` file exists for it), a confirm popup warns before switching; the progress stays in the workbench archive, and **Cancel keeps the current workbench**. Default and already-saved workbenches switch silently. ✅
13. **S (2026-11-03, resolves the original §9.2)** The workbench name is **shown in the header as display text, free-editable by double-click** (inline rename, same pattern as the gallery); empty on save → `Workbench-<date>`. (The original "name follows the first group" rule is dropped with the flattening.) ✅
14. **D** Every created/opened workbench is **auto-registered** in the archive; while one is open it is the working copy and is saved on every edit — a reload never loses your open workbench. ✅
15. **D** Deleting a workbench from the archive removes the workbench only; the objects themselves are untouched. ✅

## 4. Objects (panel 1)

16. **S (2026-11-03)** **Panel 1 (`1 · OBJECTS`) is the part for uploading objects** — and managing them (rename / delete). ✅
17. **S (2026-11-03, refined ×2)** Upload = (optionally) type a **group/base name**, drop N files. **With a base name** → each object is named **`base-ply-stem`** (`tower` + `bridge-a.PLY` → `tower-bridge-a`); **a single file keeps the plain base name** (`solo`, not `solo-1`). **With no base name** → the names come from the PLY file names (one file → its stem; several → each stem — not `Object`). A name colliding with an existing one (a duplicate stem, or an object already in the library) gets a `-2`, `-3`, … suffix. ✅
18. **S** Object names are **inline-renameable**; objects are deletable. ✅
19. **S (2026-11-03)** Each object can have a **different scale and rotation/flip** (and currently: ground toggle + float height) — set in **Setup** next to the preview, stored per object. ✅
    - **Ground off → the object sits at the origin (2026-11-04)**: with the ground plane off the object is **no longer measured from the ground** — its **vertical centre is placed at the origin** (z=0 at its midpoint), so it floats centred on the origin and the domain box extends symmetrically around it. `floatHeight` is ignored in free air ("no ground → no elevation"); grounding again re-seats the base at `floatHeight`. ✅
20. **D** Object settings are **global to the object** (shared across workbenches, like ANSYS shared components) — the same object renders/solves identically in every workbench. ✅
21. **O** **Delete semantics** — in the *old* build, deleting an object from a workbench also removed it from the **global library**, breaking every other workbench referencing it. **Open: delete should mean "remove from this workbench" (safe), with a separate explicit "delete object entirely" if you want that.** (§9.3)
22. **S** Viewer's **Simulate** (object mode) → jumps to Workbench with **that object pre-selected**; if the object lives in an *archived* (not currently open) workbench, that workbench is loaded first. ✅

## 5. Setup (panel 2) — preview, shared conditions & sweep

23. **S (2026-11-03)** **Panel 2 (`2 · SETUP`) is the part to preview the objects**: a 3D preview (object mesh + domain box + wind arrow) with the batch's shared settings beside it; per-object scale/flip apply live in the preview. ✅
24. **S** Shared conditions: **Speed** 1–30 m/s (def 10), **θ** 0–180° (def 90 = horizontal), **φ** 0–359° (def 0). ✅
25. **S (2026-11-04, refines the φ-only sweep; Start removed same day; fixed step → equal steps same day)** **Sweep = base → end in N equal steps, per quantity**: each of the three wind quantities — **Speed**, **θ**, and **φ** — has its **own independent sweep**: a **Sweep** toggle + **End** + **Number of steps**. There is **no Start control** — the quantity's **base value** (item 24, the slider directly above the sweep) IS the start — and **no fixed step increment**: the range **base → End is divided into N equal parts**, sweeping the **N + 1 resulting values** (first = base, last = End; e.g. 10 → 20 in 2 steps = 10, 15, 20). Each quantity sweeps on or off independently (its base value alone is used when its sweep is off). The End / step-count block shows only while that quantity's toggle is on. Step-count ranges: speed 1–100, θ 1–180, φ 1–360 (integer). A φ sweep is circular — **End 360 = full circle**, N steps of it give exactly N directions (360 ≡ 0). Defaults (all **off** on a fresh workbench): speed 10→15 in 1 part, θ 90→135 in 1 part, φ 0→315 in 7 parts (the 8-direction full circle). ✅
26. **S (2026-11-04, supersedes "φ only")** Any subset of the three quantities can be swept at once; the batch's job count is **objects × (speed values) × (θ values) × (φ values)** — one value per off quantity (a fresh workbench → `objects × 1 × 1 × 1`). A legacy `.wcc` carrying the old single φ-only `sweep` field **soft-migrates** to the φ sweep (speed + θ default off; the legacy explicit start is dropped — the φ sweep now starts at the base φ — and the legacy fixed `stepDeg` maps to an equal-part count, N = span ÷ step, rounded + clamped). A pre-change per-sweep `start` field is likewise dropped, and a pre-change per-sweep fixed `step` is derived into a step count the same way (not derivable → that quantity's default count) — no version bump. ✅
27. **S (2026-11-04, refines the 2026-11-03 shared ratio)** **Per-object domain — six independent multipliers**: the domain is sized **per object**, with **six independent controls, one per direction (+x −x +y −y +z −z)**; each clearance is **N × the object's own dimension along that axis** (+x/−x off the width, +y/−y off the depth, +z/−z off the height). **Each object keeps its OWN six values — never shared across the batch** (this supersedes the single shared "× N" ratio). Range **0.5–20, step 0.5** (0.5 floor — a 0× clearance puts the domain face on the object face, un-meshable); defaults to 3× every face; the −z (floor) control is disabled while the object is grounded. **S/M/L presets return as per-object quick-sets (2026-11-04):** a **Preset** row with **Small / Medium / Large** sets all six multipliers of the *current object* to **2× / 4× / 8×** respectively (a highlight shows which preset the current six values match; dragging any slider off it → no highlight). The presets coexist with the six multipliers (they set them, not replace them), and **the ground rule still applies** — while grounded the −z *offset* is forced to 0 (no floor clearance), so a preset on a grounded object floors at the object's base; grounding off later restores the preset's −z clearance. ✅
28. **D** **Live job count**: `n objects × (speed × θ × φ) combinations = J jobs` updates as you edit. ✅

## 6. Solving (panel 3) — model, run, per-object convergence

29. **S (2026-11-03)** **Panel 3 (`3 · SOLVING`) is the part for choosing the model** (solver-side settings) and running the solve.
30. **S (2026-11-03)** Clicking **Solve** runs the batch and displays the **convergence plot for each object respectively** — results are grouped by object, not one flat list of jobs. (Swept objects → §9.6.)
31. **D** The batch runs the `J` jobs **one at a time** (the server allows one active job); a **failed job does not stop** the rest.
32. **D** Status per job: queued / running / done ✓ + Cd / failed + error, with a progress bar.
33. **D** **Honest end status**: "Batch complete — N done" / "… N done, M failed".
34. **D** Solve is disabled while a run is active or when J = 0.
35. **O→§9.5** Solver-side settings live here: **Model** k-ω SST / k-ε (confirmed), plus **Refinement** / **Boundary layer** / **Iterations** — confirm they belong in Solving, not Setup.

## 7. Layout & look

36. **S (2026-11-03, refines the earlier card flow)** The overview is **three big rectangles in a row, connected by arrows**:
   `1 · OBJECTS → 2 · SETUP → 3 · SOLVING`. Each rectangle shows **brief information** (a summary); **clicking a rectangle brings you to its full view**, with a way back to the overview. The rectangles are **big and fill the page** — no small floating cards, no dead space. ✅
37. **D** A **persistent top-left header** above the rectangles. (Refined by 41.) ✅
38. **D** All UI from the shared design system (`.claude/UI-GUIDE.md` primitives, dark palette) — no new visual shapes. ✅
41. **S (2026-11-03)** The header shows, at the **left**, the **workbench name** (double-click → inline edit) with the **save state right next to it — red "not saved" / green "saved"** (green only while the on-screen workbench matches the last file Save). At the **right**: **＋ New**, then a **⤓ Save** button, then **⊞ Workbench archive** (the archive panel keeps `⤒ Open file…` + the per-row Load/Save/Delete, but its panel-level Save button is gone). ✅
42. **S (2026-11-03)** **The three rectangles are a walkthrough** — the top-left of each card shows a **red circle + red hint text while its step is incomplete, a green circle once done**, and a locked card **cannot be clicked**:
   - fresh workbench: all three red (`"no object loaded"`), only `1 · OBJECTS` clickable;
   - once an object is uploaded: cards 1 & 2 go green, card 3 stays red with **`"no setup is configured"`** and locked;
   - once SETUP has been opened: card 3 goes green (the flag saves with the workbench — a reload doesn't re-lock it);
   - **removing ALL objects resets the walkthrough** — back to the original state (all red, 2 & 3 locked). ✅
43. **S (2026-11-03)** Card summary lines stay minimal: card 2 shows only the **sweep state** (the wind "10 m/s …" line is removed), card 3 shows only the **job count** (no `0 × 1 =` formula). ✅
44. **S (2026-11-04, refined twice same day)** The SETUP detail's **object config + shared-conditions panel** is grouped into **collapsible sections with a disclosure arrow, the same `<details>` UI as the Viewer tab's metrics sections** (`metrics-section` + `<summary>`). Per-object: **Object setting** (flip X/Y/Z + **Reset** — the one reset button resets **both** the flip AND the scale to their defaults — + **Scale** + a live size readout) and **Domain** — with **no separate "Ground & elevation" section**: **Ground, Elevation** (was "Height"), the **Grid** toggle, the **S/M/L Preset**, and the six multipliers **+x, +y, +z, −x, −y, −z** all live under Domain (item 27). Shared: **Mesh** (refinement + boundary layer), then **Solving** — the old separate **Wind** section is **removed** and its controls are folded into Solving: **Speed / θ / φ** base values + the three per-quantity sweeps (item 25), then model + iterations. **Mesh sits above Solving.** Sections start collapsed; a section's open/closed choice **carries across the object switcher** (the Viewer's `priorOpen` pattern — the last state per section id, not a per-object store). The object switcher itself stays always visible (it is the selector, not a group). ✅
45. **S (2026-11-04)** The SETUP **object switcher is a `<select>` dropdown** — the same themed control as the Viewer's case/velocity picker (the shared `<select>` skin), not a segmented button row. Clicking it lists the workbench's objects to pick which one the per-object settings + preview target. The option set updates as objects are added/removed; selecting one rebuilds the per-object section for **that object's own config** (each object keeps its own flip/scale/domain/ground — switching doesn't leak one object's settings into another). ✅
46. **S (2026-11-04)** The SETUP preview has a **Ground grid on/off toggle** — a **session display setting** (like the Viewer's ground-plane overlay), NOT part of the per-object `BakeConfig` or the `.wcc`: it starts **on**, resets on reload, and is shared across the workbench's objects (it hides the preview's 3D ground grid, not a solve setting). It lives in the **Domain** section (under Elevation, above the Preset). ✅
47. **S (2026-11-04)** **Self-labelled buttons take the label slot and are full-width**: a button whose own text already names the control gets **no separate label word to its left** — it sits in the label position and keeps the shared `.tgl` `width: 100%` skin, so it stretches across the row's full horizontal space, **exactly like the Viewer's Display-overlay toggles**. Applies to all of them: **Ground, Grid, Boundary layer, Sweep speed, Sweep θ, Sweep φ**. The `display-rowlabel` shape stays for generic controls (a bare slider under "Speed", a Coarse/Medium/Fine seg under "Refinement"). Convention recorded in UI-GUIDE §3b + §7.6 (the earlier shrink-to-text `.display-row > .tgl { width: auto }` override is gone). ✅
48. **S (2026-11-04)** **Constant space between the SETUP panel's sections**: every section boundary — object picker → **Object setting** → **Domain** → **Mesh** → **Solving** — has the same gap (`.wb-perobj` gap raised 0.2rem → 0.4rem to match `.wb-configpanel`). ✅

## 8. Invariants & out of scope

39. **S** The **server is unchanged** — one active job at a time, the SSE progress contract; the app queues jobs client-side. ✅
40. **D** Out of scope (flag if you want any in): folder-based archive, parallel server-side jobs, sweeping θ or speed, per-job results landing in the Gallery, six independent domain offsets (a single shared ratio instead — §5.27), editing two workbenches at once.

## 9. Open questions — your call

1. **Groups** — flat batch (current) or named groups you browse between (your original ask)?
2. **Name** — ~~free-editable (current) or follows the first group (original rule)?~~ **Resolved 2026-11-03:** free-editable — shown in the header, edited by double-click (§3.13).
3. **Object delete** — from this workbench only (safe), or also from the global library (destructive)?
4. **Domain** — ~~one shared multiple: uniform "× N" or per axis? replace presets or alongside?~~ **Resolved 2026-11-04:** fully per-axis and **per-object** — six independent multipliers (+x/−x off width, +y/−y off depth, +z/−z off height), each N × the object's own dimension along that axis, stored per object (`BakeConfig.domainMult`, def 3×). This supersedes the shared "× N" ratio; the **S/M/L presets return as per-object quick-sets** (Small/Medium/Large = 2×/4×/8× all six faces of the current object) alongside the multipliers, with the ground rule still forcing the −z offset to 0 while grounded (§5.27). Legacy files (with `domainRatio`/`domainPreset`) still load (lenient extra-field drop, no version bump) and each object gets the 3× defaults. ✅
5. **Solving panel contents** — "choosing model" = turbulence model only, or also refinement / boundary layer / iterations?
6. **Sweep + per-object plots** — with a sweep, an object has one job per angle. Does its convergence view show **one plot per angle** (listed under the object), or only the base angle?
7. **Per-object ground/height** — keep the ground toggle + float height per object (current), or drop it from the redesign?
8. **"Looks buggy"** — anything specific you've hit beyond the small cards / dead space — state loss, breaks, weird values? Tell me and I'll log it in §10.

## 10. Known issues (why we're redesigning)

Confirmed from the live app + CSS, 2026-11-03:

- ~~The **"← New" button stretches ~1000px across the header**~~ — **fixed 2026-11-03** (`.wb-header .reset-view { width: auto }`).
- ~~**The cards are small and don't fill the page**~~ — **fixed 2026-11-03**: three **big** rectangles in a row with arrows fill the page (§7, verified on :5174).
- ~~**A fresh workbench is barren**: empty name box, "0 objects", "0 × 1 = 0 jobs" — nothing tells you what to do first.~~ **Mostly fixed 2026-11-03**: the red step badges now say `"no object loaded"` on all three cards and lock 2 & 3, so the first action is legible (name shows "(untitled)" until edited).
- ~~Minor: card titles "1 · Object / 3 · Solve"~~ — **fixed**: the panels are **OBJECTS / SETUP / SOLVING** (and plural-consistent).
- **Delete-confirm message is misleading** (logged 2026-11-03 while verifying the delete flow): the confirm says *"It is removed from this workbench"* but the current code also deletes the object from the **global library** (destructive — the §9.3 question is still open). Fix the message or the behaviour once §9.3 is answered.

- ~~_Pending: a full code audit (state-loss on refresh/switch, archive flows, mid-run navigation, delete cascade) — findings appended here before the redesign starts._~~ **Done 2026-11-03** (two-axis `/code-review`, fixed point `555047b`): the archive row-Save left the open workbench's header "not saved" (stale snapshot — fixed: the open row's Save now runs in place); the file name was never back-filled to the project name (fixed); two stale docs (fixed). Delete cascade stays open as §9.3.

## 11. Decision history (so we don't re-litigate)

| Date | Decision | Status |
|---|---|---|
| 2026-11-02 | Named groups + browse-between-groups + archive + multi-object + name-follows-first-group | superseded? → §9.1 |
| 2026-11-02 | Layout: three side-by-side panels + arrows, all visible | **revived in part** → §7 (arrows + big rectangles; but click-to-full-view, not all-at-once editing) |
| 2026-11-02 | Base name + single-file-no-suffix; sweep range+step; per-object ⚙ | in force |
| 2026-11-03 | Card overview + full-screen details; flatten to no-groups; free-editable name | refined → §7 (three big rectangles + arrows, click → full view) |
| 2026-11-03 | Panels re-roled: **OBJECTS** (upload) / **SETUP** (preview + per-object scale/flip + shared domain ratio + sweep) / **SOLVING** (model + run + per-object convergence) | in force (new) |
| 2026-11-03 | Scaffolding step: three-rectangle overview + arrows shipped; SETUP = restored Setup-page per-object controls (flip/scale/ground/height, on the object's own BakeConfig) + shared ×N domain ratio (replaces presets; legacy files soft-migrate); SOLVING = blank placeholder (run + per-object convergence come next) | implemented (this step) |
| 2026-11-03 | Walkthrough gating: red/green step badges + click-locked cards (`cardGates`); "no object loaded" / "no setup is configured" hints; SETUP-opened flag (`setupDone`, persisted); removing all objects resets the walkthrough; card meta trimmed (no wind line, count-only) | implemented (this step) |
| 2026-11-03 | Header: name as display text + double-click inline edit (resolves §9.2) + red/green saved state beside it (`fileSnapshot` on the record); ⤓ Save between ＋ New and the archive; panel-level Save removed from the archive | implemented (this step) |
| 2026-11-03 | Upload naming = `group-ply-name` (`dropNames`: base + each file's own stem; single file → the plain base; **blank base → the file's stem name** (no more `Object`); collisions → `-2/-3…`); **`＋ New` guard** — confirm popup when leaving a workbench that has unsaved progress (`isDefaultProject` + `fileSnapshot`), Cancel keeps the current; a still-blank project name is written back from the `.wcc` file name on save; the open row's archive Save runs in place (no stale "not saved"); every New auto-registers in the archive at once (§3.14) | implemented (this step) |
| 2026-11-04 | SETUP refinements: **3-quantity sweep** (Speed/θ/φ each with its own on/off sweep; job count = objects × speed × θ × φ; legacy `sweep` field soft-migrates to the φ sweep); **Wind section removed** (wind folded into Solving; **Mesh above Solving**); **object switcher → `<select>` dropdown** (Viewer's case/velocity picker, shared skin); **ground off → object centred on the origin** (no longer measured from the ground; `floatHeight` ignored free-air) | implemented (this step) |
| 2026-11-04 | Sweep refined twice same day: **no Start control** (the base value IS the sweep's start) then **fixed step → "Number of steps"** — the range base → End is divided into N **equal** parts, sweeping N + 1 values (first base, last End); legacy per-sweep `step` / `stepDeg` map to a step count (N = span ÷ step, rounded + clamped); defaults speed 10→15 (1 part), θ 90→135 (1 part), φ 0→315 (7 parts = the 8-direction circle) | implemented (this step) |
| 2026-11-04 | SETUP panel reshaped: **3-quantity sweep toggles self-labelled** ("Sweep speed" / "Sweep θ" / "Sweep φ" — no left word); **self-labelled buttons full-width** (the shared `.tgl` 100% skin, like the Viewer's Display overlays — the shrink-to-text override is gone) covering Ground / Grid / Boundary layer / the sweeps; **grid on/off toggle** (session view state, def on, resets on reload) in the Domain section; **"Object setting" merge** (flip X/Y/Z + Reset — resets flip AND scale — + Scale + size readout, one section); **no "Ground & elevation" tab** — Ground + Elevation (was "Height") + Grid + Preset + the six multipliers all live under **Domain**; **S/M/L presets** (2×/4×/8×) back as per-object quick-sets of the six multipliers (ground rule: −z offset forced 0 while grounded); **constant 0.4rem gap** between every SETUP section (`.wb-perobj` 0.2 → 0.4); UI-GUIDE §3b/§7.6 carry the self-label rule | implemented (this step) |

## 12. Process notes (for the implementation step)

- This refined document becomes the **spec source** for the redesign's `/code-review` (repo convention: the relevant `.claude/*.md` section is the spec).
- If §9 answers change the data model (groups back, embedded objects, …), the `.wcc` schema bumps to `version: 3` with the same no-migration stance.
- The house per-stage loop is unchanged: TDD at pure seams → `node ../node_modules/typescript/lib/tsc.js --noEmit` → eslint → headless :5174 fact-check → two-axis `/code-review` → commit + push.
