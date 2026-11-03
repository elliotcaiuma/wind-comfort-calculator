// A labelled row — the shared `.display-row` builder: a fixed-width label on the
// left + a `.display-rowctrl` slot for the control(s) on the right. This is one
// of the UI-GUIDE primitives (§3d); the Display panel (controls.ts) and the
// upload page (upload.ts) both lay out rows this way, so the shape lives here in
// one place instead of being hand-built at each call site. Thin DOM, no state.
export function makeLabelledRow(
  label: string
): { row: HTMLElement; slot: HTMLElement } {
  const row = document.createElement("div");
  row.className = "display-row";
  const lbl = document.createElement("span");
  lbl.className = "display-rowlabel";
  lbl.textContent = label;
  const slot = document.createElement("span");
  slot.className = "display-rowctrl";
  row.append(lbl, slot);
  return { row, slot };
}

/** Build a `.seg` group from `[value, label]` pairs and wire each button to
 *  `onSelect(value)`. The highlight class is the caller's to maintain (toggle it
 *  when re-pointing the group at a state); the buttons are the group's whole
 *  DOM — query them for state, not the container. Thin DOM, no state — the
 *  same seam `makeLabelledRow` is, for the UI-GUIDE §3a segmented group. */
export function makeSegGroup<K extends string>(
  options: readonly (readonly [K, string])[],
  onSelect: (value: K) => void
): { seg: HTMLSpanElement; btns: Map<K, HTMLButtonElement> } {
  const seg = document.createElement("span");
  seg.className = "seg";
  const btns = new Map<K, HTMLButtonElement>();
  for (const [value, label] of options) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "seg-btn";
    b.textContent = label;
    b.addEventListener("click", () => onSelect(value));
    seg.appendChild(b);
    btns.set(value, b);
  }
  return { seg, btns };
}
