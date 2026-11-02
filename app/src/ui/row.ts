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
