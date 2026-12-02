// Installed only in companion-owned documents. No field values or page text
// are collected. A missing observer is a reason to SKIP automatic cleanup.
(() => {
  if (globalThis.__piBrowserLife) return;
  const state = { documentId: crypto.randomUUID(), dirty: false };
  globalThis.__piBrowserLife = state;
  for (const type of ['beforeinput', 'input', 'change', 'keydown', 'pointerdown']) {
    document.addEventListener(type, event => { if (event.isTrusted) state.dirty = true; }, true);
  }
})();
