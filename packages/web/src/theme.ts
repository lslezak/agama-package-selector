// Follow Agama's theme setting (§8.5). index.html applies it before the first paint; this keeps it
// in step with changes made in an open Agama tab (storage events) and with the system setting.

import { useSyncExternalStore } from "react";

const DARK_CLASS = "pf-v6-theme-dark";
const KEYS = ["agm-color-scheme", "agm-contrast"];

function read(key: string): string {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '"system"') as string;
  } catch {
    return "system";
  }
}

export function applyAgamaTheme(): void {
  const root = document.documentElement;
  const colorScheme = read("agm-color-scheme");
  const contrast = read("agm-contrast");
  const dark =
    colorScheme === "dark" || (colorScheme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  const high = contrast === "high" || (contrast === "system" && matchMedia("(prefers-contrast: more)").matches);
  root.classList.toggle(DARK_CLASS, dark);
  root.classList.toggle("pf-v6-theme-high-contrast", high);
  root.style.colorScheme = colorScheme === "system" ? "light dark" : colorScheme;
}

export function followAgamaTheme(): void {
  applyAgamaTheme();
  window.addEventListener("storage", (e) => {
    if (e.key === null || KEYS.includes(e.key)) applyAgamaTheme();
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyAgamaTheme);
  matchMedia("(prefers-contrast: more)").addEventListener("change", applyAgamaTheme);
}

function subscribeToTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: ["class"] });
  return () => observer.disconnect();
}

/** Whether the dark theme is applied now. */
export const useDarkTheme = (): boolean =>
  useSyncExternalStore(subscribeToTheme, () => document.documentElement.classList.contains(DARK_CLASS));
