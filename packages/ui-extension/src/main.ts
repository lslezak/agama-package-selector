// agama-package-selector: the packages summary in the Software card of Agama's overview page and
// the "Additional packages" section of its Software page (SPECIFICATION.md §8.9).
// Loaded by the script tag the daemon adds to Agama's index.html (§6.6). It must never break the
// Agama UI: every entry point is guarded, and on an unexpected error it logs one warning and
// switches itself off. It defines no globals (esbuild wraps it in an IIFE).

import { Controller, type Guard } from "./controller.ts";

let controller: Controller | undefined;
let observer: MutationObserver | undefined;
let failed = false;

function fail(e: unknown): void {
  if (failed) return;
  failed = true;
  observer?.disconnect();
  try {
    controller?.disable();
  } catch {
    // Already failing; nothing more to do.
  }
  console.warn("agama-package-selector: the UI extension is disabled after an error:", e);
}

const guard: Guard =
  (fn) =>
  (...args) => {
    if (failed) return;
    try {
      const r = fn(...args);
      if (r instanceof Promise) r.catch(fail);
    } catch (e) {
      fail(e);
    }
  };

guard(() => {
  controller = new Controller(document, guard);
  const c = controller;
  const onMutation = guard(() => c.onMutation());
  observer = new MutationObserver(onMutation);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  onMutation();
})();
