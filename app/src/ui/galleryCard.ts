// The unified gallery card model (Phase 3, P3.5). One shape — { id, title,
// kind, stats, actions, variations?, thumb? } — for a baked *object* (one card
// per building+facade, with its solved wind-configurations as variations) or an
// uploaded object (the visitor's PLY). The gallery page (P3.6) renders one kind
// of card for both; hovering a baked card reveals its solved cases, and
// clicking one of those rows opens it. Pure (no DOM / three.js) — node-tested.
// The two mappers return the SAME GalleryCard; the actions differ by kind: a
// baked object is baked data (open a solved case), an uploaded object is the
// visitor's (view/rename/delete). The thin DOM that renders these cards
// (ui/gallery.ts, P3.6) is fact-checked on :5174. See .claude/archive/PHASE-3.md §1/§5.
import { elFromThetaDeg, floatSuffix, type CaseEntry } from "../data/cases";
import type { SolvedJob } from "../data/workbenchModel";
import type { UploadedObject } from "../data/objectModel";

/** What a card represents. */
export type CardKind = "baked" | "uploaded";
/** A label/value row shown on a card. */
export interface CardStat { label: string; value: string; }
/** What the gallery can do to a card's object. */
export type CardAction = "view" | "rename" | "delete";
/** Where a card's thumbnail mesh comes from. A baked object's PLY is fetched by
 *  URL (the float height lifts it); an uploaded object's PLY is already in hand. */
export type ThumbSource =
  | { kind: "baked"; url: string; zOffset: number }
  | { kind: "uploaded"; ply: ArrayBuffer };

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

/** The unified card: a stable id + a heading + text stats + an action set.
 *  A baked object card also carries its solved `variations` (revealed on hover)
 *  and a `thumb` source for the object preview. An uploaded card carries a
 *  `thumb` source too. */
export interface GalleryCard {
  /** The card's object id: the group key (baked) or the object id (uploaded).
   *  The gallery uses it to resolve which object an action acts on. */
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
      kind: "baked",
      url: `meshes/${first.building}_${first.facade}.ply`,
      zOffset: first.floatHeight ?? 0,
    },
  };
}

/** Map an uploaded object to a card. It's the visitor's — view/rename/delete.
 *  Only honest stats are shown: when it was uploaded and its PLY size. */
export function cardForObject(obj: UploadedObject): GalleryCard {
  return {
    id: obj.id,
    title: obj.name,
    kind: "uploaded",
    stats: [
      { label: "Uploaded", value: isoDate(obj.createdAt) },
      { label: "Size", value: formatBytes(obj.ply.byteLength) },
    ],
    actions: ["view", "rename", "delete"],
    thumb: { kind: "uploaded", ply: obj.ply },
  };
}

// -- small pure display formatters, kept here so the card is self-contained --

/** The gallery's ordered card list: the baked objects (grouped, one card each,
 *  ordered by group key), then the visitor's uploads newest-first (createdAt
 *  desc). One source of truth for card order, so the DOM (ui/gallery.ts) only
 *  renders the list; pinning the "one card per object" + "uploads newest-first"
 *  rules here (tested) keeps them out of the DOM. Does not mutate `cases`/`objects`. */
export function galleryCards(
  cases: CaseEntry[],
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
  const uploaded = [...objects]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(cardForObject);
  return [...baked, ...uploaded];
}

/** epoch ms -> "YYYY-MM-DD" (stable for tests; a gallery date needn't localize). */
function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** A byte count as a human size: "512 B", "4 KB", "1.4 MB". */
function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${round1(kb)} KB`;
  return `${round1(kb / 1024)} MB`;
}

function round1(x: number): string {
  return String(Math.round(x * 10) / 10);
}
