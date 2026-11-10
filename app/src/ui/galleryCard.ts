// The unified gallery card model (Phase 3, P3.5; workbench cards 2026-11-07).
// One shape — { id, title, kind, stats, actions, variations?, thumb?,
// carousel?, jobRows? } — for a baked *object* (one card per building+facade,
// with its solved wind-configurations as variations) or an ARCHIVED WORKBENCH
// that has at least one done solve (its objects as a thumbnail carousel + its
// done results as job rows). The gallery page renders the cards; hovering a
// baked card reveals its solved cases, hovering a workbench card reveals its
// job rows, and clicking one of those rows opens it. Pure (no DOM / three.js)
// — node-tested. The mappers return the SAME GalleryCard: a baked object is
// baked data (its variation rows open a solved case), a workbench card's one
// action is Open (load it in the Workbench tab). Per-object "Yours" cards were
// removed 2026-11-07 — the Gallery is workbench-centric; objects are managed
// in Workbench → OBJECTS. The thin DOM that renders these cards (ui/gallery.ts)
// is fact-checked on :5174. See .claude/archive/PHASE-3.md §1/§5 +
// .claude/GALLERY-REQUIREMENTS.md.
import { elFromThetaDeg, floatSuffix, type CaseEntry } from "../data/cases";
import type { FluidPhase } from "../data/bakeConfig";
import type { SolvedJob, WorkbenchProject } from "../data/workbenchModel";
import type { UploadedObject } from "../data/objectModel";

/** What a card represents. */
export type CardKind = "baked" | "workbench";
/** A label/value row shown on a card. */
export interface CardStat { label: string; value: string; }
/** The card's actions (a workbench card's Open + Delete; baked cards have
 *  none — their variation rows are the open-a-case path). */
export type CardAction = "open" | "delete";
/** A baked object's thumbnail mesh source: the PLY fetched by URL, the float
 *  height lifting it. Workbench cards carry no `thumb` — their `carousel`
 *  objects are the (cycled) thumbnails. */
export interface ThumbSource {
  url: string;
  zOffset: number;
}

/** One solved wind-configuration inside a baked object's card — the row the
 *  hover overlay lists, and the thing "opening" loads. */
export interface CaseVariation {
  key: string;
  speed: number;
  az: number;
  el: number;
  /** drag coefficient, when the case carries a forces block. */
  cd: number | null;
  /** number of voxels in the sampled grid (the case's full field size). */
  voxels: number;
}

/** One solved RESULT of a workbench — the row a workbench card's hover panel
 *  lists (not a cascading dropdown). A row is a `done` result that carries a
 *  result key: a failed solve has no field to load, and a done that never
 *  converted has none either. `objectId` + `resultKey` pin the exact solved
 *  config, so clicking the row opens that field via viewSolvedResult even if
 *  the object's setup changed afterwards. */
export interface WorkbenchJobRow {
  objectId: string;
  /** The object's library name; a deleted object falls back to a truncated
   *  id (its name is gone from the library, but its result still loads). */
  objectName: string;
  speed: number;
  thetaDeg: number;
  phiDeg: number;
  /** The job's fluid phase (part of its combo identity) — the row's tag
   *  source (`fluidLabel`); absent on pre-fluid records (reads as Air). */
  fluid?: FluidPhase;
  cd: number | null;
  resultKey: string;
  /** When the job finished (ms) — the row's order within its object. */
  at: number;
}

/** The unified card: a stable id + a heading + text stats + an action set.
 *  A baked object card carries its solved `variations` (revealed on hover) +
 *  a `thumb` source for the object preview. A workbench card carries a
 *  `carousel` (the objects the thumbnail cycles through) and `jobRows` (its
 *  done results, revealed on hover). */
export interface GalleryCard {
  /** The card's object id: the group key (baked), the object id (uploaded), or
   *  the workbench RECORD id (workbench). The gallery uses it to resolve which
   *  object / workbench an action acts on. */
  id: string;
  /** The card's heading. */
  title: string;
  /** What kind of object this is — it decides the action set. */
  kind: CardKind;
  /** Label/value rows, shown as text. */
  stats: CardStat[];
  /** The actions available on this card (differ by kind). */
  actions: CardAction[];
  /** The solved wind-configurations of a baked object (absent for uploads). */
  variations?: CaseVariation[];
  /** The object's mesh source for the card thumbnail. */
  thumb?: ThumbSource;
  /** A workbench card's thumbnail CYCLE: the workbench's objects that are
   *  present in the object library, in the workbench's `objectIds` order
   *  (a referenced-but-deleted object is skipped, never a blank frame). The
   *  DOM renders a static thumbnail for one, and a 2 s carousel for more. */
  carousel?: UploadedObject[];
  /** A workbench card's done results as hover-panel rows — spanning ALL the
   *  workbench's objects, in `objectIds` order then by `at` (oldest→newest
   *  within an object). */
  jobRows?: WorkbenchJobRow[];
}

/** The group key two cases share when they are the *same object* — the same
 *  building + facade + placement (ground vs a float height). Speed / azimuth /
 *  elevation are variations *within* a card, not separate cards. */
export function groupKey(c: CaseEntry): string {
  return `${c.building}_${c.facade}_${c.floatHeight ?? 0}`;
}

/** The voxel count of a case's sampled grid (its full field size). */
function voxelsOf(c: CaseEntry): number {
  return c.grid.dims[0] * c.grid.dims[1] * c.grid.dims[2];
}

/** Map a case to its hover-revealed variation row. */
export function variationOf(c: CaseEntry): CaseVariation {
  return {
    key: c.key,
    speed: c.speed,
    az: c.az,
    el: c.el,
    cd: c.forces?.Cd ?? null,
    voxels: voxelsOf(c),
  };
}

/** The workbench → top-bar bridge: the finished jobs of a live-solved object
 *  as the SAME variations the gallery cascade consumes, so the Viewer's
 *  solved-mode Speed/φ/θ selectors and the gallery hover panel can't drift.
 *  Only `done` jobs with a result key are variations (a failed solve has no
 *  field to load). The convention flip happens here and ONLY here: a SolvedJob
 *  stores polar θ + azimuth φ, a CaseVariation stores data az/el with
 *  el = 90 − θ (`elFromThetaDeg` — the inverse of `thetaDeg`, kept in cases.ts
 *  with the forward half). `voxels` is 0 — a SolvedJob doesn't record the grid
 *  size, and the top-bar selectors don't display it. */
export function solvedVariations(jobs: SolvedJob[]): CaseVariation[] {
  return jobs
    .filter((j): j is SolvedJob & { resultKey: string } => j.status === "done" && j.resultKey !== null)
    .map((j) => ({
      key: j.resultKey,
      speed: j.speed,
      az: j.phiDeg,
      el: elFromThetaDeg(j.thetaDeg),
      cd: j.cd,
      voxels: 0,
    }));
}

// -- the hover panel's dropdown option lists + resolution (pure, tested) --
// The cascade mirrors the viewer picker (speed → azimuth → elevation); each
// level lists only what the levels above it keep solved, and `resolveVariation`
// maps a full pick back to a case key (null when the combo isn't solved, which
// disables the panel's View button). Operates on the data az/el — the θ/φ
// display conversion is the DOM layer's concern (ui/gallery.ts).

/** Distinct, ascending values of a variation field. */
function distinct(nums: number[]): number[] {
  return [...new Set(nums)].sort((a, b) => a - b);
}

/** All solved speeds, ascending. */
export function speedsOf(variations: CaseVariation[]): number[] {
  return distinct(variations.map((v) => v.speed));
}

/** Solved azimuths for a given speed (the cascade's next level), ascending. */
export function azimuthsOf(variations: CaseVariation[], speed: number): number[] {
  return distinct(variations.filter((v) => v.speed === speed).map((v) => v.az));
}

/** Solved elevations for a given speed + azimuth, ascending. */
export function elevationsOf(
  variations: CaseVariation[],
  speed: number,
  az: number
): number[] {
  return distinct(
    variations.filter((v) => v.speed === speed && v.az === az).map((v) => v.el)
  );
}

/** The variation matching speed + azimuth + elevation, or null when no such case
 *  is solved (the panel's View button disables when this is null). */
export function resolveVariation(
  variations: CaseVariation[],
  speed: number,
  az: number,
  el: number
): CaseVariation | null {
  return (
    variations.find((v) => v.speed === speed && v.az === az && v.el === el) ?? null
  );
}

/** Resolve a quick-scrub click into a concrete (speed, az, el): apply ONE
 *  changed axis from `next` (the chip the user picked), keeping the other axes
 *  at `cur` where they are still solved for the result, else cascading down to
 *  the first valid value (speed → az → el). The cascade order matters — a new
 *  speed can invalidate the current azimuth, which in turn can invalidate the
 *  current elevation — so each level re-falls back off the RESOLVED level above
 *  it. Returns null when there are no variations. This is the pure heart of the
 *  solved-mode quick-scrub chips (C8): the chip DOM calls it on every click,
 *  then `resolveVariation` to get the field key. */
export function resolveScrub(
  variations: CaseVariation[],
  cur: { speed: number; az: number; el: number },
  next: { speed?: number; az?: number; el?: number }
): { speed: number; az: number; el: number } | null {
  if (variations.length === 0) return null;
  const speeds = speedsOf(variations);
  const speed = speeds.includes(next.speed ?? cur.speed)
    ? (next.speed ?? cur.speed)!
    : (speeds[0] ?? 0);
  const azs = azimuthsOf(variations, speed);
  const az = azs.includes(next.az ?? cur.az) ? (next.az ?? cur.az)! : (azs[0] ?? 0);
  const els = elevationsOf(variations, speed, az);
  const el = els.includes(next.el ?? cur.el) ? (next.el ?? cur.el)! : (els[0] ?? 0);
  return { speed, az, el };
}

/** Map a baked *object* (all cases that share a group key) to one card. The
 *  title matches casePicker's convention (building facade, + a float suffix);
 *  the solved cases become its variations, sorted speed → azimuth → elevation.
 *  A grouped card has no single "view" action — its variation rows are the
 *  open-a-case triggers, revealed on hover. */
export function cardForBuildingGroup(group: CaseEntry[]): GalleryCard {
  const first = group[0]!;
  const variations = [...group]
    .sort((a, b) => a.speed - b.speed || a.az - b.az || a.el - b.el)
    .map(variationOf);
  return {
    id: groupKey(first),
    title: `${first.building} ${first.facade}${floatSuffix(first)}`,
    kind: "baked",
    stats: [{ label: "Solved", value: `${variations.length} cases` }],
    actions: [],
    variations,
    thumb: {
      url: `meshes/${first.building}_${first.facade}.ply`,
      zOffset: first.floatHeight ?? 0,
    },
  };
}

// -- workbench cards (the "Yours" section, relabelled Workbench) --
//
// The Gallery is workbench-centric: an object is browsed through the card of
// the workbench that solved it, and managed (rename/delete) in Workbench →
// OBJECTS. One card per ARCHIVED workbench that has ≥1 done result — a
// workbench with objects but no solved result has no card at all. See
// .claude/GALLERY-REQUIREMENTS.md.

/** The archived-workbench data a gallery card is built from: the record's
 *  identity (id / name / savedAt) + its parsed project. Structural on purpose
 *  — the seam doesn't need the store's record type (a fileHandle would just
 *  ride along un-used). */
export interface WorkbenchCardInput {
  id: string;
  name: string;
  savedAt: number;
  project: WorkbenchProject;
}

/** A workbench's done results as hover-panel rows: done + resultKey only,
 *  spanning all the workbench's objects, in `objectIds` order then by `at`
 *  (oldest→newest within an object). A result for an object that is no longer
 *  in `objectIds` (or not in the library) still gets a row — its name falls
 *  back to a truncated id and it sorts after the listed objects. */
export function jobRowsOf(
  project: WorkbenchProject,
  byId: Map<string, UploadedObject>
): WorkbenchJobRow[] {
  const pos = new Map(project.objectIds.map((id, i) => [id, i]));
  const rows = project.results
    .filter(
      (r): r is SolvedJob & { resultKey: string } =>
        r.status === "done" && r.resultKey !== null
    )
    .map((r) => ({
      objectId: r.objectId,
      objectName: byId.get(r.objectId)?.name ?? r.objectId.slice(0, 8),
      speed: r.speed,
      thetaDeg: r.thetaDeg,
      phiDeg: r.phiDeg,
      fluid: r.fluid,
      cd: r.cd,
      resultKey: r.resultKey,
      at: r.at,
    }));
  return rows.sort(
    (a, b) =>
      (pos.get(a.objectId) ?? Number.MAX_SAFE_INTEGER) -
        (pos.get(b.objectId) ?? Number.MAX_SAFE_INTEGER) ||
      a.objectId.localeCompare(b.objectId) ||
      a.at - b.at
  );
}

/** Map an archived workbench to its gallery card, or null when it has no done
 *  result (the gate: no solved result → no card, ever). The card's id is the
 *  workbench RECORD id (the archive row the Open action loads); its title is
 *  the workbench name; its stats are how many of its objects are present in
 *  the library and how many done results it has; its actions are Open (load it
 *  in the Workbench tab) + Delete (remove it from the archive). */
export function cardForWorkbench(
  wb: WorkbenchCardInput,
  objects: UploadedObject[]
): GalleryCard | null {
  const done = wb.project.results.filter((r) => r.status === "done");
  if (done.length === 0) return null;
  const byId = new Map(objects.map((o) => [o.id, o]));
  const carousel = wb.project.objectIds
    .map((id) => byId.get(id))
    .filter((o): o is UploadedObject => o !== undefined);
  return {
    id: wb.id,
    title: wb.name,
    kind: "workbench",
    stats: [
      { label: "Objects", value: String(carousel.length) },
      { label: "Solved", value: String(done.length) },
    ],
    actions: ["open", "delete"],
    carousel,
    jobRows: jobRowsOf(wb.project, byId),
  };
}

/** The gallery's ordered workbench-card list: most-recently-solved first (the
 *  newest done result's `at`, descending), ties by the workbench's `savedAt`
 *  descending. Cards without a done result drop out (the gate). Does not
 *  mutate its inputs. */
export function workbenchCards(
  workbenches: WorkbenchCardInput[],
  objects: UploadedObject[]
): GalleryCard[] {
  const latestDone = (w: WorkbenchCardInput): number =>
    w.project.results.reduce(
      (m, r) => (r.status === "done" ? Math.max(m, r.at) : m),
      0
    );
  return [...workbenches]
    .sort((a, b) => latestDone(b) - latestDone(a) || b.savedAt - a.savedAt)
    .map((w) => cardForWorkbench(w, objects))
    .filter((c): c is GalleryCard => c !== null);
}

// -- small pure display formatters, kept here so the card is self-contained --

/** The gallery's ordered card list: the baked objects (grouped, one card each,
 *  ordered by group key), then the visitor's WORKBENCHES (one card each, only
 *  those with ≥1 done result — see {@link workbenchCards}, most-recently-
 *  solved first). One source of truth for card order, so the DOM
 *  (ui/gallery.ts) only renders the list; pinning the "one card per object" +
 *  "workbench gate" rules here (tested) keeps them out of the DOM. Does not
 *  mutate its inputs. */
export function galleryCards(
  cases: CaseEntry[],
  workbenches: WorkbenchCardInput[],
  objects: UploadedObject[],
): GalleryCard[] {
  const groups = new Map<string, CaseEntry[]>();
  for (const c of cases) {
    const k = groupKey(c);
    const arr = groups.get(k);
    if (arr) arr.push(c);
    else groups.set(k, [c]);
  }
  const baked = [...groups.values()]
    .sort((a, b) => groupKey(a[0]!).localeCompare(groupKey(b[0]!)))
    .map(cardForBuildingGroup);
  return [...baked, ...workbenchCards(workbenches, objects)];
}

