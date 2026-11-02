// The unified gallery card model (Phase 3, P3.5). One shape —
// { id, title, kind, stats, actions } — for a baked case (data/CaseEntry) or an
// uploaded object (data/UploadedObject), so the gallery page (P3.6) renders one
// kind of card for both. Pure (no DOM / three.js) — node-tested. The two mappers
// return the SAME GalleryCard; the actions differ by kind: a baked case is baked
// data (view-only), an uploaded object is the visitor's (view/rename/delete).
// The thin DOM that renders these cards (ui/gallery.ts, P3.6) is fact-checked
// on :5174. See .claude/PHASE-3.md §1/§5.
import { floatSuffix, type CaseEntry } from "../data/cases";
import type { UploadedObject } from "../data/objectModel";

/** What a card represents. */
export type CardKind = "baked" | "uploaded";
/** A label/value row shown on a card. */
export interface CardStat { label: string; value: string; }
/** What the gallery can do to a card's object. */
export type CardAction = "view" | "rename" | "delete";

/** The unified card: a stable id + a heading + text stats + an action set.
 *  No 3D thumbnail (P3 scope — text stat cards, per PHASE-3 §2). */
export interface GalleryCard {
  /** The card's object id: the case key (baked) or the object id (uploaded).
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
}

/** Map a baked case to a card. A case is baked data — view-only. The title
 *  matches casePicker's convention (building facade, + a float suffix). */
export function cardForCase(c: CaseEntry): GalleryCard {
  return {
    id: c.key,
    title: `${c.building} ${c.facade}${floatSuffix(c)}`,
    kind: "baked",
    stats: [
      { label: "Wind", value: `${c.speed} m/s` },
      { label: "Azimuth", value: `${c.az}°` },
      { label: "Elevation", value: `${c.el}°` },
    ],
    actions: ["view"],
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
  };
}

// -- small pure display formatters, kept here so the card is self-contained --

/** The gallery's ordered card list: every baked case, then the visitor's uploads
 *  newest-first (createdAt desc). One source of truth for card order, so the DOM
 *  (ui/gallery.ts) only renders the list; pinning the "uploads sort newest-first"
 *  rule here (tested) keeps it out of the DOM. Does not mutate `objects`. */
export function galleryCards(
  cases: CaseEntry[],
  objects: UploadedObject[],
): GalleryCard[] {
  const uploaded = [...objects]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(cardForObject);
  return [...cases.map(cardForCase), ...uploaded];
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
