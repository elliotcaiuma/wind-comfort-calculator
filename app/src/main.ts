// Entry point — the three.js viewer arrives in Phase 1 (T1.x).
// (named statusEl: `status` is a legacy DOM global (string) in lib.dom)
const statusEl = document.getElementById('status');
if (statusEl) {
  statusEl.textContent = `Phase 0 scaffold OK — three.js will mount here.`;
}
