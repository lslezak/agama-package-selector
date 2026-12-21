// The extension's own React (§8.9): it renders the packages summary and the Software page section
// into containers of their own, which are foreign nodes inside Agama's React-managed markup.

import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

/** One root per container id; Agama drops a container when it re-creates its page. */
const roots = new Map<string, { container: HTMLElement; root: Root }>();

/**
 * Renders into the container, synchronously, so that the DOM is up to date when this returns.
 * React only touches the nodes that change, so an unchanged view does not wake the
 * MutationObserver.
 */
export function renderInto(container: HTMLElement, node: ReactNode): void {
  let mounted = roots.get(container.id);
  if (mounted?.container !== container) {
    mounted?.root.unmount();
    mounted = { container, root: createRoot(container) };
    roots.set(container.id, mounted);
  }
  const { root } = mounted;
  flushSync(() => root.render(node));
}
