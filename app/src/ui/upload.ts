// The upload page (Phase 3, P3.7): a file picker + name field that validates a
// PLY and stores it in the object store, then hands back to the caller — which
// navigates (main.ts wires `onUploaded` → `targetPage({type:"after-upload"})`
// → the gallery, in P3.8). Thin DOM over the pure `uploadName`
// (data/objectModel.ts, node-tested) + the object store (data/objectStore.ts):
// the naming logic lives in the pure seam; this module is a scene (it touches a
// `<File>` input, `crypto`, and IndexedDB), so it is fact-checked on :5174, not
// node-tested.
import { objectStore } from "../data/objectStore";
import {
  defaultName,
  MAX_NAME_LEN,
  uploadName,
  type UploadedObject,
} from "../data/objectModel";
import { parseBuildingPly } from "../viewer/building";
import { makeLabelledRow } from "./row";

export interface UploadCallbacks {
  /** Fired once a store.add succeeds; main.ts (P3.8) navigates to the gallery. */
  onUploaded: () => void;
}

/** Build the upload form into `container`. The user picks a `.ply` (the name
 *  field prefills from the file name and stays editable up to `MAX_NAME_LEN`),
 *  then clicks Upload: the bytes are validated by `parseBuildingPly` — a file
 *  that isn't a parseable building PLY is rejected with an inline message,
 *  nothing is stored — and otherwise stored via `objectStore.add`, which fires
 *  `onUploaded` and clears the form. Returns `{ clear }` to reset the form. */
export function makeUpload(
  container: HTMLElement,
  cbs: UploadCallbacks,
): { clear: () => void } {
  const form = document.createElement("div");
  form.className = "upload";

  const hint = document.createElement("p");
  hint.className = "upload-hint";
  hint.textContent = "Choose a building PLY to add it to your gallery.";

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = ".ply";
  fileInput.className = "upload-file";

  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.className = "upload-name";
  nameInput.maxLength = MAX_NAME_LEN;
  nameInput.placeholder = "Name";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "reset-view";
  btn.textContent = "Upload";
  btn.disabled = true;

  const status = document.createElement("p");
  status.className = "upload-status";

  const fileRow = makeLabelledRow("File");
  fileRow.slot.appendChild(fileInput);
  const nameRow = makeLabelledRow("Name");
  nameRow.slot.appendChild(nameInput);
  form.append(hint, fileRow.row, nameRow.row, btn, status);
  container.appendChild(form);

  let pending: File | null = null;
  let busy = false;
  const sync = (): void => {
    btn.disabled = busy || !pending;
  };

  fileInput.addEventListener("change", () => {
    pending = fileInput.files?.[0] ?? null;
    status.textContent = "";
    if (pending) nameInput.value = defaultName(pending.name);
    sync();
  });
  btn.addEventListener("click", () => void submit());

  async function submit(): Promise<void> {
    if (!pending || busy) return;
    const file = pending;
    busy = true;
    sync();
    status.textContent = "Uploading…";
    try {
      const ply = await file.arrayBuffer();
      parseBuildingPly(ply); // validate: throws if it isn't a parseable, non-empty PLY
      const obj: UploadedObject = {
        id: crypto.randomUUID(),
        name: uploadName(file.name, nameInput.value),
        ply,
        createdAt: Date.now(),
      };
      await objectStore.add(obj);
      clear();
      cbs.onUploaded();
    } catch (e) {
      // "no vertices" (from parseBuildingPly) covers both an empty PLY and a
      // non-PLY buffer, which PLYLoader mis-parses to empty geometry.
      status.textContent = `Couldn't use that file: ${errMsg(e)}`;
      busy = false;
      sync();
    }
  }

  function clear(): void {
    pending = null;
    busy = false;
    fileInput.value = "";
    nameInput.value = "";
    status.textContent = "";
    sync();
  }

  sync();
  return { clear };
}

function errMsg(e: unknown): string {
  return String((e as { message?: string })?.message ?? e);
}
