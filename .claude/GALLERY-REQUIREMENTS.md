# Gallery — workbench cards + .wcc upload — requirements

> Compiled 2026-11-07 from the gallery design discussion. Tag per item:
> **S** = you stated/confirmed this · **D** = decided in planning (confirm or strike) · **O** = open — your call, see §7.
> A ✅ at the right of a line means implemented AND live-verified.
>
> This doc flips the "solved results landing in the Gallery" item that
> `.claude/WORKBENCH-REQUIREMENTS.md` §5.40 and `.claude/SOLVING-REQUIREMENTS.md`
> §7.3 listed as out-of-scope — it is now in scope, owned here.

## 1. Concept

1. **S** The Gallery's **"Yours" section is grouped by workbench, not by object** — a workbench's objects sit on ONE card (e.g. `demo-1` / `demo-2` / `demo-3` → one card). ✅
2. **S** A workbench card appears in the Gallery **only once the workbench has at least one DONE solve**. A new workbench with objects just added (nothing solved yet) shows **no card**. ✅
3. **S** The **baked cards** (the pre-baked building groups, one card per building+facade) are **unchanged** — this doc is only about the "Yours" section. ✅
4. **D** The "Yours" section is relabelled **Workbench** (the card-kind chip), to match what the card now is. ✅
5. **D** Per-object cards are **removed** from the Gallery (see §6). Per-object rename/delete already lives in **Workbench → OBJECTS**, so nothing is lost. ✅

## 2. The workbench card

6. **D** One card per **archived workbench that has ≥1 done result** (`results[].status === "done"`). The card's `id` is the workbench record id; its title is the workbench name. ✅
7. **D** Card stats: **Objects** (how many of the workbench's objects are present in the library) and **Solved** (how many done results). ✅
8. **D** Card actions: **Open** + **Delete**. Open loads that workbench in the **Workbench tab** (the same path the archive's **Load** uses), so the user can manage objects / re-solve there. Delete removes the workbench from the **archive** — the same guard + side effects as the Workbench tab's archive **Delete** (a `confirm`; its objects stay in the library; its remembered embedded fields are forgotten; the card re-renders away). Only workbench cards have actions — a **baked** card does not (it's pre-baked demo data, not an archive record). ✅ (2026-11-10)
9. **D** The card is **hover-reveal** like the baked cards: hovering slides out the solved-results panel (§4). ✅

## 3. Thumbnail + carousel

10. **S** A workbench with **>1 object** shows a **carousel** — the card's thumbnail **changes to the next object once every 2 seconds**. A single-object workbench shows a static thumbnail. ✅
11. **D** The carousel cycles through the workbench's objects **that are present in the object library** (a referenced-but-deleted object is skipped, never a blank frame). Object order = the workbench's `objectIds` order.
12. **D** Each thumbnail reflects the object's **saved placement config (flip)** — the same rule the old per-object card used (orientation shown, scale/float dropped because the thumb re-frames on the mesh bbox). Thumbnails are rendered once and cached (the existing `id@updatedAt` cache), then cycled — no re-render per tick. ✅
13. **D** The carousel is a **2 s interval** over the pre-rendered set; it keeps running while the panel is hovered (no pause) — the 2 s cadence is the stated behaviour. ✅

## 4. Solved results — the hover panel (job rows)

14. **S (2026-11-07 choice)** The panel is a **list of job rows, one per done result** — `object · <speed> m/s · θ <θ>° · φ <φ>° · fluid` (the preset name — Air / Water — or `ρ … · μ …` off-preset; a water solve of the same wind is its own row, 2026-11-07 fluid-identity follow-up) (+ `Cd <value>` when the job carries one) — **not** a cascading dropdown. This matches the SOLVING tab's job rows and stays clear when several objects in the workbench are solved. ✅
15. **D** A row's **click opens that job's solved field** in the Viewer (`viewSolvedResult(objectId, resultKey)` — the existing solved-result flow; the `resultKey` pins the exact solved config). Only **done** results with a `resultKey` are rows (a failed solve has no field to load; a done that never converted is skipped). ✅
16. **D** Rows span **all objects** in the workbench, in `objectIds` order then by result `at` (oldest→newest within an object). The row's object name comes from the object library (a missing object's name falls back to a truncated id). ✅
17. **D** A panel header line counts them: `N solved results` (matching the baked panel's `<n> solved cases` shape). ✅

## 5. Visibility rules (the gate)

18. **S** A workbench shows a card **iff it has ≥1 done result**. No done result → no card, ever. ✅
19. **S** Adding objects to a fresh workbench (nothing solved) adds **nothing** to the Gallery; the first **done** solve is what makes the card appear.
20. **D** When the Gallery is re-rendered (after a solve finishes, a .wcc upload, or a workbench/object change), the card set is **recomputed from the archive** — a workbench that gains its first done result appears; one whose last done result is removed disappears. ✅
21. **D** If **no** workbench has a done result, the "Yours"/Workbench section shows a single **empty-state line** (the existing `.gallery-empty` shape): *"No solved workbenches yet — add objects in the Workbench and run a solve to see results here."* (No per-workbench "no solution" stub cards — §18 says no card.)

## 6. What this replaces

22. **S (2026-11-07 choice)** The Gallery's **per-object "Yours" cards (View / Rename / Delete) are removed.** The Gallery is workbench-centric: an object is browsed through its workbench's card, and managed (rename/delete) in **Workbench → OBJECTS** (which already has both, plus double-click rename). ✅
23. **D** Consequently the Gallery no longer imports/uses the per-object card shape (`cardForObject`) or the `onDeleteObject`/`onObjectsChanged` object-cleanup callbacks for the "Yours" section (the baked cards are untouched).
24. **D** An object that belongs to **no** workbench (or only to workbenches with no done result) simply does not appear in the Gallery — it is still fully usable from the Workbench.

## 7. .wcc upload into the Gallery

25. **S (2026-11-07 choice)** A new **"Upload workbench"** button on the Gallery page. It opens a **`.wcc` file picker** (File System Access `showOpenFilePicker` when available, `<input type=file>` fallback — the same path the Workbench archive's *Open file…* uses). ✅
26. **D** Picking a file **imports the workbench into the archive** (the existing portable-`.wcc` adopt path: embedded objects → object library id-preservingly, embedded fields → session registry, the project → a deduped archive record). The import is **shared** with the Workbench's own open flow, not duplicated. ✅
27. **S** After the import the Gallery **re-renders**: the workbench **appears as a card iff it has ≥1 done result**. If the file has **no done result**, the Gallery shows an honest status — *"no solved results in that workbench file"* — and adds **no card** (§18/§21). ✅
28. **D** Uploading does **not** navigate away from the Gallery (unlike the Workbench's open flow, which also makes the file the active workbench). It registers + refreshes; the user opens the card to work in it. ✅
29. **D** Re-uploading a file whose content already matches an archived record is a **no-op** (the existing `source==="file" && projectJSON===json` dedupe) — no duplicate card. ✅

## 8. Ordering

30. **D** Workbench cards are listed **most-recently-solved first** (the newest done result's `at`, descending). Ties break by workbench `savedAt` descending. (The old per-object `createdAt` ordering is gone with the per-object cards.)

## 9. Open questions — your call

1. **Carousel while hovered** — keep the 2 s cycling running while the solved-results panel is open (§13), or **pause** it on hover so the user can read the panel against a stable image? (Default: keep running.)
2. **Open action target** — "Open" loads the workbench as the **active** Workbench (§8). Confirm that's the desired behaviour (vs. a read-only preview).
3. **Workbench with a done result whose object was later deleted** — the row falls back to a truncated object id (§16). Accept the fallback, or drop such rows?
4. (Out of scope — flag if wanted): ~~per-card delete of a workbench from the Gallery~~ (now in — §8, 2026-11-10), grouping a workbench's objects into sub-cards, a lightbox/zoom on the carousel.

## 10. Decision log

| Date | Decision |
|---|---|
| 2026-11-07 | Job **rows** (not a cascade) for the solved-results panel · Gallery is **workbench-only** (per-object cards removed) · a **new "Upload workbench"** button on the Gallery (imports the `.wcc` in place, no navigation). |
| 2026-11-10 | **Per-card Delete** added to workbench cards (§8) — the same guard + side effects as the archive's Delete (confirm; objects stay in the library; remembered fields forgotten). Was the "out of scope" item §9.4, promoted by request. |
