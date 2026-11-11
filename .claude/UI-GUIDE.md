# UI Guide — the viewer's control system

Canonical reference for the web viewer's UI (the three.js app in `app/`). Every
future UI feature should be built from the **primitives below**, not by inventing
new control shapes. If a new primitive seems necessary, that's a signal to stop
and reconsider — the panel should stay one visual family.

All CSS lives in the inline `<style>` in **`app/index.html`** (there is no
`.css` file). Control DOM is built in **`app/src/ui/controls.ts`** (the Viewer's
case picker + the Display panel), **`app/src/ui/metricsPanel.ts`** (the metric
sections), the page nav (**`ui/nav.ts`**), the gallery page (**`ui/gallery.ts`**),
and the Workbench page (**`ui/workbench.ts`** — its Objects/Setup/Solving
details + the `ui/preview.ts` 3D preview + the SOLVING run engine, job rows and
header run chip); the always-on typeable number box is
**`ui/editableValue.ts`** and the labelled row + segmented group are
**`ui/row.ts`**. The Viewer's object-mode
top-bar block (object name + the **Re-solve** button, the **Object**
`<select>` + **Speed / φ / θ** solved-mode pickers — solved views only) is assembled
in **`main.ts`** (`setObjectModeBlock`) around the shared
**`ui/solvedPickers.ts`** picker trio — the Object select switches between the
workbench's objects' solved fields (each object's newest done result via
`latestDoneKey`), so a portable multi-object `.wcc`'s results are browsable from
the Viewer.
Every one of these composes the primitives below.

## 1. Layout

The app is **three pages** (Gallery / Workbench / Viewer) under one top bar; the
nav drives which page is shown (`.active`), and `main.ts`'s `showPage` /
`syncTopbar` wire the pages + the top-bar blocks to the current
`(page, viewerMode)` pair — that mapping is the pure, node-tested
`topbarVisibility` in **`ui/pages.ts`**. The Workbench page itself is an internal
card-based view router (`overview` / `object` / `conditions` / `solve`) — see
`ui/workbench.ts`.

```
#app (flex column)
├─ h1  (title)
├─ #topbar
│  ├─ #nav          (the .seg Gallery/Workbench/Viewer page nav — ui/nav.ts)
│  ├─ #controls     (the Viewer's case picker: building / facade / placement /
│  │                 speed / φ / θ; shown ONLY in the Viewer's case mode)
│  └─ #object-mode  (the object-mode block — built in main.ts. One variant:
│                    "Solved: <name>" + the Object <select> (switch between the
│                    workbench's solved objects) + the Speed / φ / θ pickers +
│                    Re-solve; shown in the Viewer's
│                    solved mode only)
├─ #pages  (only the .active .page is shown)
│  ├─ #page-gallery    (the gallery — .gallery-header (⤒ Upload workbench +
│  │                     status) + the card grid: baked cards + workbench cards,
│  │                     hover slide-out panels — §3k)
│  ├─ #page-workbench  (the Workbench: a persistent header — back + the
│  │                    workbench name (double-click → inline rename) + save
│  │                    state (red "not saved" / green "saved") … ＋ New / ⤓ Save /
│  │                    ⊞ archive — + a view: the three-card overview
│  │                    (OBJECTS → SETUP → SOLVING) / Object detail / Setup detail
│  │                    (3D preview + per-object + shared config) / Solving detail)
│  └─ #page-viewer   (the viewer body)
│     └─ #main (flex row)
│        ├─ #viewport (the three.js canvas; flex:1)
│        │  ├─ .legend         (top-right colorbar overlay)
│        │  ├─ .gizmo-readout  (bottom-left camera/axis readout)
│        │  └─ .probe-readout  (click-to-probe tooltip, positioned by JS)
│        └─ #metrics  (right aside, fixed 244px, scrolls; the metric + control
│                      stack — shown only while a case's field is loaded)
└─ #status  (bottom status bar: case label + voxel count + Cd — shown only on
             the Viewer page; hidden on Gallery / Workbench)
```

**Top-bar block visibility** (from `topbarVisibility(page, viewerMode)`): the
case picker `#controls` shows only in the Viewer's `case` mode, the object-mode
block `#object-mode` in the Viewer's `solved` mode (a solved upload
has no case picker, so it never shows `#controls`), and the `#metrics` aside only
while a case's field is loaded — `case` or `solved` (any page). Off the Viewer
page the top-bar blocks are always hidden.

### The `#metrics` aside — order (top to bottom)

`main.ts` + `metricsPanel.ts` assemble it. The **first two are persistent**
(created once, updated in place on each load); the rest are rebuilt inside
`.metrics-body` on each load. Keep the order:

1. `.metrics-badge` — the Lawson comfort badge (e.g. "sitting (p10 1.91 m/s)"),
   a persistent slot updated in place.
2. `.display-menu` — the **Display** `<details>` (a `metrics-section`
   collapsible, see §2). A persistent sibling `main.ts` inserts between the
   badge and `.metrics-body`. This is where all the flow/slice/overlay controls
   live (§4).
3. `.metrics-body` — the metric sections (FORCES, FLOW CONDITIONS, **FLUID PHASE**,
   CONVERGENCE, MESH QUALITY, COORDINATES, …), each a `metrics-section`
   collapsible (§2), plus the `.coord-control` (Coordinate frame select). The
   Fluid phase section (preset name + ρ + μ + derived ν) is present only when
   the caller has a fluid context — the selected object's own `BakeConfig.fluid`
   in a solved view, standard air for baked cases; `computeMetrics` omits it
   entirely without one.
4. `.roi-block` — region-of-interest sliders + focus/reset buttons.
5. `.point-inspector` — the point-probe inputs + readout.
6. `.wind-climate` — the **Wind climate** block (Phase 6 §4.1, §3l): a site
   wind-rose. A persistent sibling below the point inspector (the same
   `border-top` separator), built once by `ui/windRose.ts` — a city `<select>`
   (shared skin) + a 16-sector polar wind-rose (single accent hue) + a Weibull
   k/A + dominant-direction readout.

When adding an aside block, append it in this order and give it the shared
`border-top: 1px solid #22303c` separator if it's a sibling below the body.

## 2. The collapsible section (`.metrics-section`)

The single container for any grouped, expandable block (FORCES, FLOW, the
Display panel, …). It is a native `<details>`:

```html
<details class="metrics-section">
  <summary>Forces</summary>          <!-- small-caps header, default ▸ marker -->
  <dl class="metrics">               <!-- two-column label/value grid -->
    <dt>Drag</dt><dd>1.401</dd>
  </dl>
</details>
```

- **Collapsed on load** by default (no `open` attr) — the metric sections open
  empty so the badge + the aside stay tidy; opening one persists per-section.
- The `<summary>` gets its small-caps + ▸ styling from the shared
  `details.metrics-section summary` rule. **Do not** restyle a summary
  individually — the Display panel deliberately carries the *same* class
  (`"metrics-section display-menu"`) so it reads as a sibling of FORCES.
- Metric rows use the `dl.metrics` / `dt` / `dd` grid (label left, value right,
  `tabular-nums`).

## 3. Control primitives

These primitives cover every control in the app. Use exactly these.

### 3a. Segmented button group — `.seg` / `.seg-btn`

For a **mutually-exclusive choice** (one active at a time). Used for **Mode
(Streamlines / Vectors)** and **Path (Pinned / Free)**.

```html
<span class="seg">
  <button type="button" class="seg-btn active">Streamlines</button>
  <button type="button" class="seg-btn">Vectors</button>
</span>
```

- One `.seg-btn.active` (filled blue) at a time; exclusivity is **`active`-class
  bookkeeping** in the click handler, not a native radio. The pattern:

  ```ts
  b.addEventListener("click", () => {
    if (b.classList.contains("active")) return;              // no-op if already active
    for (const x of btns.values()) x.classList.toggle("active", x === b);
    // …update state, sync show/hide, emit
  });
  ```

- Use this (not radios) whenever the choices are one-of-N and adjacent.

- **Preset variant (Domain S/M/L, Fluid phase Air/Water):** a seg whose buttons
  are *quick-sets* of slider values, not a mode switch. Two extra rules:
  (a) the off-preset ("Custom") state is **no active button** — there is no
  Custom button because it could never be active (clicking it changes
  nothing); the handler toggles each button on exact value match
  (`fluidPresetOf`, `presetOf`). (b) a preset click **must push the preset's
  values into the slider rows** (`slider.value = …; box.set(…)`) before
  committing — otherwise a later drag commits the *stale* slider value over
  the preset. The preset is the source of truth only while its values are in
  the rows.

### 3b. Toggle button — `.tgl`

For an **independent ON/OFF** (not mutually exclusive). Used for the overlays
(Slice, Force arrows, Wind indicator, Ground plane).

```html
<button type="button" class="tgl active">Wind indicator</button>
```

- `.active` = ON (filled, blue indicator dot via `::before`); no `.active` = OFF
  (dim). Clicking flips the class and state.
- A toggle can be `disabled` (`.tgl:disabled`, opacity 0.45) — e.g. the Force
  arrows button is disabled when the loaded case has no forces block.
- **Self-labelled: no redundant left word.** When the toggle's own text already
  says what it switches, it does NOT also get a `display-rowlabel` to its left
  ("Ground [Ground]" is wrong). Use `makeTglRow(text)` (ui/row.ts): the button
  is the row's only child and keeps the shared `.tgl` `width: 100%` skin, so it
  stretches across the row's full horizontal space — the same full-width skin
  the Viewer's Display-overlay toggles use. The labelled `makeLabelledRow` shape is for generic
  controls whose label carries the meaning (a bare slider under "Speed", a
  Coarse/Medium/Fine seg under "Refinement"). This self-labelling rule applies
  to **all** buttons, not just toggles (see §7). The full-width skin is for
  **rows**; in an **inline action cluster** the shared `.tgl` is shrunk to
  `width: auto` (the SOLVING run-row **Skip solved** toggle — `.wb-runrow .tgl`,
  the same override the run-row applies to its `.reset-view` action buttons).

### 3c. Themed dropdown — any `<select>`

Every `<select>` in the app (top-bar case selector **and** the aside's
Plane / Axis / Colour / Coordinates selects) shares **one** skin via the
`#metrics select` / `#controls select` / `.coord-control select` rules. Never
ship a native unstyled select. Set `title` for a tooltip.

### 3d. Labelled slider row with typeable number box

The shape for any continuous value (Density, Position, Vector size, the ROI
sliders). A `.display-row` with a fixed-width label on the left and a `slot` for
the control on the right; for a range, append the slider **and** an always-on
typeable number box:

```html
<div class="display-row">
  <span class="display-rowlabel">Density</span>
  <span class="display-rowctrl">
    <input type="range" …>
    <input type="number" class="display-val" step="any">   <!-- live, typeable -->
    <span class="display-unit"> m</span>                   <!-- only when the box has a unit -->
  </span>
</div>
```

- **Use the shared helpers, don't hand-build the row.** The `.display-row`
  itself comes from **`ui/row.ts`**: `makeLabelledRow(label)` → `{ row, slot }`
  (a row + an empty control slot; the caller appends the row and fills the slot)
  — used by the Display panel, the Workbench's Setup detail (shared conditions
  + the per-object settings section). `controls.ts` wraps it
  for sliders: `labelledRow(label, parent)` (builds the row and appends it to
  `parent`), `mkRange(min,max,step,value,title)`;
  `liveSliderRow(label, slider, opts, parent)` (row + slider + box, returns the
  `NumberBox` handle); `liveValue(slot, slider, opts)` for the box alone. `opts`
  is `{ unit?, decimals? }`.
- The box is backed by **`ui/editableValue.ts`** (`makeNumberBox`): a plain
  `type="number"` input that shows the slider's value (mirroring it as it's
  dragged) and can be typed into — it commits to the slider on `change` (Enter /
  blur) and reverts an invalid or out-of-range entry. Every value readout uses
  this one helper.
- The box owns its formatting: refresh it with `box.set(v)` (writes `v` at its
  own `decimals`, reveals the unit) or `box.blank()` (clears it, hides the unit)
  — **never** write `box.input.value` directly with a hand-rolled `toFixed`.
- A slider whose domain is set later (Position) is built on a plain `labelledRow`
  (not `liveSliderRow`) when a `sync*` must be able to hide the whole row; its box
  is `blank()`ed until the domain is resolved so the first paint shows neither a
  stale "0.5 m" nor an orphan unit.
- **Log-scale variant** (a control spanning many orders of magnitude — the
  Workbench **Scale** slider, 0.001–1000 = six decades). A LINEAR range over that
  span parks a mm-scale value at the far-left end where 1% of the track = ×10, so
  the thumb can't be dragged to a sane value. Instead the range's RAW value is a
  position in `0..steps` (600 → 100 per decade, ×1.023/step) and **`logScaleMap`**
  in `editableValue.ts` maps raw ↔ actual value; the Workbench's `sliderRow(label,
  min, max, step, unit, decimals, { log: true })` builds it and passes
  `rawToValue`/`valueToRaw` to `makeNumberBox` so the box shows the real value
  (with `logScaleFormat` adaptive decimals) while the `<input>` stays a plain
  0..600 track. A typed entry snaps to the log grid via `valueToRaw`. Every
  other slider is linear (identity defaults — same shape, different mapping).

### 3e. Action button — `.reset-view`

For a one-shot **action** (not a state toggle) — currently "Back to default
view". Outlined with accent text (distinct from the filled `.tgl` overlays).
Reuse this class for future action buttons.

### 3f. Text field — `.gallery-rename-input` / `.upload-name`

For free **text entry** (distinct from the §3d number readout). Three uses today:
the gallery's inline Rename (a card's title swapped for a text box that commits
on Enter/blur and reverts on Escape / empty), the Workbench's **header name**
(display text in a `.wb-name` span — **double-click** swaps it for a
`.gallery-rename-input` text box; the same Enter/blur-commit, Escape/empty-revert
pattern, committing through `renameWorkbench` + persist), and the Workbench
Object detail's object base-name field (`.wb-basefield`). All are plain
`type="text"` inputs that carry the **shared input skin** (they join the same
`<style>` skin selector list as the `type="number"` boxes) and are capped at
`MAX_NAME_LEN` via `maxlength`; committing routes through `cleanName` (trimmed,
capped).

### 3g. File picker — `.upload-file`

For choosing a file (the Workbench Object detail's multi-file PLY picker). A plain
`type="file"` input with `accept=".ply"` (the app's only file input today),
restyled to the shared
skin: the native button gets a `.upload-file::file-selector-button` rule and the
whole input sits in a `.display-row` via `makeLabelledRow` (§3d) so it reads as
a sibling of the name field above it. Picking a file enables the Upload
(`.reset-view` action button) and prefills the name field (§3f).

### 3h. Workbench overview card — `.wb-card`

The Workbench page's step cards: `1 · OBJECTS → 2 · SETUP → 3 · SOLVING`, three
big rectangles in a row joined by `.wb-arrow` chevrons inside the `.wb-flow`
row. Each is a `button` (not a `div`) styled as a titled card — `.wb-cardhead`
(a `.wb-cardnum` chip + `.wb-cardtitle`), then a `.wb-cardmeta` summary line and
a `.wb-cardsub` hint (either may be omitted). Clicking a card routes to its
full-screen detail. The cards are a **walkthrough** (`cardGates` in
`data/workbenchModel.ts` — pure, tested): each card carries a top-left step
badge (`.wb-badge` = a `.wb-dot` + an optional `.wb-hint` red text) — red dot +
hint (`"no object loaded"` / `"no setup is configured"`) while the step is
incomplete, green dot once done — and a not-yet-reached card is a **disabled**
button (`.wb-card:disabled` — dimmed, `cursor: not-allowed`, no hover). Card 1
is always clickable; card 2 unlocks on the first object; card 3 unlocks once
SETUP has been opened.
This is the one sanctioned **card** shape in the app, and it is **page-level
only** (§7.3's "no bespoke cards" rule applies to the Viewer's `#metrics` aside,
not to the Workbench's own overview). Its title/heading is small-caps + accent,
matching the `metrics-section` summary, so the card reads as a sibling of the
other panels.

The card text carries the step's live state, one fact per line: a **bold
`.wb-cardmeta` main line** (the headline number/state) + an optional **small
`.wb-cardsub` sub line** (detail, 0.78rem/0.6 opacity — use it for anything
secondary; don't cram it into the meta line). The Workbench's own convention:
card 1 `2 objects` + sub `upload · rename · delete`; card 2 `sweep: off` /
`sweep: on` (off = no quantity swept on ANY object) + sub `speed: 1 object ·
θ: 0 objects · φ: 1 object` (the per-quantity object counts — each object
counts when its OWN sweep for that quantity is on); card 3 `17 jobs` (the SUM
of each object's own speed×θ×φ combos) + sub `model · run · convergence per
object`. While the per-object configs are being resolved the lines read
`…` (never a stale number).

### 3i. Workbench run chip — `.wb-runchip`

The Workbench header's live-run indicator (the SOLVING tab, §4.17 of
`.claude/SOLVING-REQUIREMENTS.md`): a `button` in the header row (back + name +
save-state … chip … New/Save/archive) that is **mounted in every Workbench view**
and `hidden` while no run is in flight. Shape: the shared **`.reset-view`** skin
carrying a compact `.wb-runchip-bar` (a 4px-tall track holding a
`.wb-runchip-fill` accent bar) + a `.wb-runchip-text` label —
`Solving N of M · <object>…`. The bar is **determinate on the running job's own
iteration fraction** (it moves during a solve, not only when jobs settle) and
switches to the shared **indeterminate `.meshing` slide** while that job is
meshing (no iteration total exists yet — same `.meshing` class the SOLVING job
rows' progress fills use; one shared CSS rule owns the slide). Clicking the chip
routes back to the SOLVING view (`navTo("solve")`); the run itself continues in
the background regardless of which view is shown. `syncRunChip()` is the single
show/hide + fill + label sync — called on every queue/state change, not per
frame.

### 3j. Workbench SOLVING job row — status, hint, log, actions

One row per job under the SOLVING big plot: `object · speed m/s · θ° · φ° ·
fluid` (the preset name — Air / Water — or `ρ … · μ …` off-preset, the shared
`fluidLabel`) + a
`.wb-jobstatus` chip (queued / running + progress — the determinate
iter/iters fill, or the shared indeterminate **`.meshing`** slide while that
stage has no iteration total — / done ✓ + Cd / failed) ; a **done** row adds a
label-shrunk **View** action (`.wb-jobview`, opened via
`viewSolvedResult`) and the row click selects that job for the plot. A
**failed** row carries an actionable block instead of raw log text
(SOLVING-REQUIREMENTS §8, classified by the pure `solve/failure.ts`):

- **`.wb-jobhint`** — the classifier's one-line summary + actionable SETUP
  fix, in **warning amber** (§6) — "fix this and re-run", not an alarm.
- **`.wb-joblog`** — the raw error tail kept available in a collapsible
  `<details>`; its `<pre>` is the palette's darkest surface (`#10151a`, one
  shade under `bg`, `border-soft` border) + `pre-wrap`, capped at 180px
  scroll — machine output reads as machine output, not UI.
- **`.wb-jobacts`** — the row's action cluster (`Re-run` with the object's
  CURRENT setup · `Fix in SETUP`), a flex row of label-shrunk `.reset-view`
  buttons — the same shrunk skin as `.wb-jobview` (one grouped CSS rule).
- **`.wb-meshplan`** — the SETUP Mesh section's predicted per-zone cell sizes
  (`background X m · wake Y m · surface Z m` — muted small tabular-nums, the line
  ABOVE the `~N cells` total) — from the SAME `meshEstimate.meshCellBreakdown`
  as the total (Phase 6 B1a, so the two can't drift).
- **Mesh display selector** (Phase 7 S7b) — a `makeSegGroup` one-of-N (§3a):
  **None / Surface / Wake / Background** (default Surface), created panel-level
  (survives object switches) and appended into the Mesh section; **session-only
  display state** (not in the `BakeConfig` / `.wcc`). Each pick routes
  `preview.setMeshDisplay(mode)`: **Surface** = the BUILT refined wall wireframe
  (`#e6edf3`, `setSurfaceMesh` — shown only once a mesh is built); **Wake** = the
  wake box as a regular lattice grid at the wake cell (warning amber `#e8b45a`,
  `wakeBoxOf` — placed bbox ± `WAKE_MARGIN_FACTOR` × the object dim, clamped to
  the domain); **Background** = the domain box as a regular lattice grid at the
  base cell (dimmed accent-blue `#3a78b0`, distinct from the solid `#2a9df4`
  domain box). Replaces the two former toggles ("Mesh preview" wireframe +
  amber "Wake region" box).
- **`.wb-zonecell`** — the Wake/Surface refinement seg's inline computed-cell
  readout (`→ X m`, muted small tabular-nums, `margin-left: 0.5rem`) — the cell
  that level actually builds (`baseCell / 2^level` via `meshCells`), re-synced
  when the base cell or either level changes.
- **`.wb-estcells`** — the SETUP Mesh section's live cell-count estimate
  (`~N cells`, tabular-nums, the number the pre-solve cap block tests);
  **danger** red + `— over the 2,500,000-cell solver cap` when the job would
  be blocked (`.over`).
- **`.wb-scalewarn`** — the one-line **warning-amber** scale-sanity line
  under the Object-setting size readout (placed object ≥ 1000 m → "likely a
  PLY in millimetres at Scale 1.0; try Scale 0.001"); empty when sane.

### 3k. Gallery page — header, workbench card, hover panel, job row

The Gallery (workbench-centric since 2026-11-07 — spec
`.claude/GALLERY-REQUIREMENTS.md`): the page header `.gallery-header` holds the
**⤒ Upload workbench** button (`.reset-view` skin, `width: auto` — the
page-level action, not a card action) + a `.gallery-status` line (the
import's honest result — 0.78rem, 0.7 opacity, `overflow-wrap: anywhere`).
Cards keep the existing `.gallery-card` shape (kind chip + title +
`.metrics` stats + `.gallery-cardactions`) — a **workbench** card (`kind =
"Workbench"`) shows **Objects / Solved** stats, a single **Open** action, a
thumbnail that is a **2 s carousel** over the workbench's objects (multi-object)
or a static thumbnail (single), and its hover panel is a **job-row list**:
one `.gallery-jobrow` per done result — `object · <speed> m/s · θ <θ>° ·
φ <φ>° · fluid` (preset name or `ρ … · μ …`, the shared `fluidLabel`) (+
`Cd <value>`, `.gallery-jobrowcd` tabular-nums) — a click opens
that job's field (the same label shape, compacted, as the SOLVING tab's job
rows, §3j). The hover slide-out panel (`.gallery-cardpanel`, baked cards'
speed/φ/θ cascade + workbench cards' job rows) slides out to the card's RIGHT
on hover, floats over the next card (z 6) without reflow — and the 0.5rem gap
between card and panel is an **invisible hover bridge**
(`.gallery-cardpanel::before`, a transparent 8px strip that is part of the
panel, so it inherits the panel's `pointer-events`: none while hidden, auto
while open) + a `.gallery-cardpanel:hover` keep-open rule. **Without the
bridge the panel is unreachable** — the mouse crosses 8px that belong to
neither card nor panel, the card's `:hover` drops, and the panel's
`pointer-events: none` kicks in before the pointer can land on it. New
hover-reveal surfaces must bridge their gap the same way.

### 3l. Viewer Wind climate — site wind-rose (`.wind-climate`)

Phase 6 §4.1. A PERSISTENT aside block below the point inspector (§1 item 6) —
`ui/windRose.ts` `mountWindClimate` appends it once; `renderMetricsPanel` never
rebuilds it, so the chosen city survives case reloads. It is the **site** wind
climate (independent of the loaded field): a **city `<select>`** (the shared
`#metrics select` skin) picking from the 10 built-in cities in `data/windRose.ts`
(the default, index 0, is London), then a **polar wind-rose** (`.wr-rose`
inline SVG, `max-width: 196px`, square via its viewBox) + a `dl.metrics` readout
(Weibull `k` / `A` / **Dominant** direction + its share of time).

The chart is dataviz "compare magnitude, one hue": a **single-series radial bar
chart** — 16 thin accent (`#2a9df4`) spokes (`.wr-bar`, round caps), one per
sector, bar length ∝ the share of time the wind comes from that direction (the
most-frequent sector spans to the outer ring). It is CVD-immune by construction
(one hue) and so needs **no legend** (the title + compass labels name it).
Recessive concentric rings (`.wr-ring`, border-soft) mark 50% / 100% of the peak;
8 compass labels (`.wr-label` — N NE E SE S SW W NW, text ink, never the series
color) are the direct labels; each bar carries a native SVG `<title>` tooltip
(`"SW · 14% of time"`). A one-line caption under the chart is the honest axis
title ("bar length ∝ share of time … outer ring = most frequent") AND the
honest-claims note that the datasets are approximate demo profiles.

The chosen city is **session state** in a closure (a display choice, like the
Grid toggle) — not persisted in the `BakeConfig`/`.wcc`. A1/A2 (comfort maps, a
full wind-climate study) will sample the same `data/windRose.ts` seams.

## 4. The Display panel, row by row

`controls.ts` builds it as a `metrics-section` (`"metrics-section display-menu"`)
whose body is a `.display-panel`. Rows are grouped under `.display-section`
small-caps headers:

- **Flow** — `Mode` (segmented Streamlines/Vectors), `Plane` (themed dropdown
  3D/XY/YZ/XZ/Custom), `Position` (slider, hidden on 3D; label rewords per plane:
  "Height (z)" / "Depth (y)" / "Across (x)"), `Plane equation` (a/b/c/d sliders +
  a derived normal-direction readout, **Custom plane only** — tilts/slides the
  self-defined plane around the building centre), `Density` (slider + box),
  `Vector` (slider + box, **Vectors mode only**), `Path` (segmented Pinned/Free,
  **Streamlines + a cut plane only**), `Contour plane` (self-labelled `.tgl` §3b,
  **a cut plane only** — hidden on 3D; textures the plane by |U|, additive to the
  mode, off by default).
- **Overlays** — `Force arrows`, `Wind indicator`, `Ground plane` (toggle
  buttons).

**Show/hide pattern:** rows that depend on other state use a hoisted `sync*()`
function (e.g. `syncFlowOptions`, `syncPlaneOptions`, `syncPathOptions`) that
sets `row.style.display`. Call it on **build**, on every relevant control's
handler, and inside `sync()` (the re-sync after a case load). Never leave a
row's visibility set in one place only.

The flow sub-state (mode, plane, density, size, position, pin) lives in
`FlowChange` (`ui/flowConfig.ts`) / `DisplayState` (`ui/displayConfig.ts`) —
**pure, unit-tested**. The DOM is a thin layer: a click updates the pure state
via its setter, then emits; `main.ts` reacts by rebuilding the scene. Add a new
flow control by (1) adding the field to the pure type + a test, (2) building the
control, (3) reading it in `readFlow()` / the emit, (4) consuming it in
`main.ts`.

## 5. Wind direction is θ/φ (spherical)

Wind direction is displayed in **spherical θ/φ**, the same convention the camera
+ point-inspector readouts use: **θ = polar angle from +z (straight up)**, so a
horizontal wind reads θ = 90° and straight up reads θ = 0°; **φ = azimuth** (the
compass direction the wind blows *toward*, 0° = +x) — numerically identical to
the old "azimuth".

- Convert with **`windThetaPhi(az, el)`** in `data/cases.ts` → `{ thetaDeg:
  90 − el, phiDeg: az }`. Use it (don't hand-roll `90 − el`) wherever a case's
  direction is shown: the status-bar `caseLabel`, the FLOW-CONDITIONS rows, the
  case picker, the gallery panel, and the Workbench conditions controls. Where
  only an `el` is being turned into a θ label (the picker's θ options, the gallery
  panel's θ select, the Workbench condition sliders), use the **`thetaDeg(el)`**
  helper in the same module — the `90 − el` half, centralized so the convention
  has one home.
- The **data layer keeps `az`/`el`**: `CaseEntry.az/el`, `flowDirection(az, el)`,
  and `cachekey.dirAttr("az=…;el=…")` are the **hash + sidecar contract** — do
  not rename them. θ/φ is a *display* concern only. A `<select>` that presents θ
  keeps its option **values** as `el` (data) and converts only the **label**
  (`${90 − el}°`); its change handler reads the value back as `el`.
- `el: HTMLElement` (a DOM element) is unrelated — it's "element".

## 6. Palette & typography tokens

| Token | Value | Use |
|---|---|---|
| bg | `#101418` | page |
| panel | `#1a2027` | controls, buttons, inputs |
| panel-alt | `#14232f` | active/hover fill |
| border | `#3d4f61` | control borders |
| border-soft | `#22303c` | section/row separators, viewport border |
| accent | `#2a9df4` | active state, focus, links |
| accent-hover | `#4db3ff` | hover border/text |
| text | `#e6edf3` | body |
| dark-on-accent | `#0b0f13` | text on a filled accent button |
| danger | `#e66767` | error/failure state (the Solve block's failed status line, the "not saved" header state, the red step badge, the over-cap cell estimate) — the one non-accent "bad" color, always paired with a text label, never color-alone |
| warning | `#e8b45a` | actionable user-fix state (the SOLVING failed-row hint line, the scale-sanity warning) — amber = "fix this in SETUP and re-run", kept distinct from danger red = "this run failed" |
| success | `#3fb950` | done/ok state (the green step badge, the "saved" header state) — the one non-accent "good" color, always paired with a text label, never color-alone |

- Body `system-ui`; numeric readouts use `font-variant-numeric: tabular-nums`
  so digits don't jitter. Small-caps headers: `text-transform: uppercase`,
  `letter-spacing: ~0.06–0.09em`, `opacity: ~0.5–0.85`.
- Overlay chips (`.legend`, `.gizmo-readout`, `.probe-readout`) use
  `rgba(16,20,24,0.82)` bg + `border-radius:6px`; the probe readout is the
  accent-blue filled chip.

## 7. Rules for new UI work

1. **Use the primitives** (§3). A new control must be one of: segmented group,
   toggle button, themed dropdown, labelled slider row, action button, text field,
   file picker, the Workbench overview card (§3h), or the Workbench run chip
   (§3i).
2. **Pure state first.** Put new state in a pure, unit-tested module
   (`flowConfig` / `displayConfig` / …); the DOM is a thin adapter. TDD the
   pure seam before wiring the DOM.
3. **Keep the aside order** (§1) and the `metrics-section` pattern (§2) — new
   grouped blocks are collapsible `metrics-section`s, not bespoke cards.
4. **Show/hide via `sync*()`** (§4) on build + every relevant handler + `sync()`.
5. **Value readouts** go through `editableValue.ts` so they stay typeable.
6. **Self-labelled buttons take the label slot.** A button (toggle, action, or
   segmented option) whose own text already names the control gets NO separate
   label word to its left. A row-level toggle uses `makeTglRow` and keeps the
   full-width `.tgl` skin; a compact action cluster (the flip X/Y/Z + Reset
   row) follows the same no-redundant-word rule but keeps its own compact
   `.reset-view` skin. Only add a `display-rowlabel` when the control is
   generic and the label supplies the meaning (a bare slider under "Speed").
   Don't print the same word twice on one row.
7. **Fact-check on :5174** (headless CDP), then `/code-review`, then commit
   (house per-stage loop — see `CLAUDE.md`).
8. **Chart surfaces must fit the pane — both axes.** A canvas/SVG chart lives
   inside a scrolling view, so size it so the WHOLE surface — plus the
   rows/legend that accompany it — fits one unscrolled screen. Height: the
   standard convergence canvas is **140px** (`.wb-jobcanvas`); a taller variant
   (e.g. the SOLVING view's `.wb-bigplot`) is allowed only while plot + its job
   rows still fit without a scrollbar. Width: never let a chart (or the rows
   around it) be full-bleed on a wide monitor — an empty full-width canvas
   reads as "too wide for the screen". Cap the content column
   (`max-width: 1080px; margin-inline: auto`, fluid below the cap) as the
   SOLVING view does for summary + plot + rows. A chart also gets AXIS TITLES
   (the SOLVING plot: rotated `residual` on y, `iteration` on x) — decade
   ticks alone don't say what is being measured. Measure the composed size
   headless before shipping; never let a chart be so tall or wide the user
   scrolls to read its own axis.
