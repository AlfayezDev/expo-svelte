import { createSubscriber } from "svelte/reactivity";
import { getColorSchemeOverride, onColorSchemeOverride, setColorScheme as setOverride } from "./color-scheme-state.ts";

export { getColorSchemeOverride, onColorSchemeOverride };

function systemScheme(): "light" | "dark" {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "light";
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

function syncRootClass(effective: "light" | "dark"): void {
  if (typeof document === "undefined" || !document.documentElement?.classList) return;
  document.documentElement.classList.toggle("dark", effective === "dark");
}

/**
 * Web counterpart of `setColorScheme`: overrides reactive `colorScheme.current` and synchronizes
 * `document.documentElement.classList` (`.dark`) for Tailwind dark-mode styling. Pass `null` to follow OS preference.
 */
export function setColorScheme(next: "light" | "dark" | null): void {
  setOverride(next);
  syncRootClass(next ?? systemScheme());
}

const subscribe = createSubscriber((update) => {
  const stopOverride = onColorSchemeOverride(update);
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return stopOverride;
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => {
    if (getColorSchemeOverride() === null) syncRootClass(mq.matches ? "dark" : "light");
    update();
  };
  if (typeof mq.addEventListener === "function") {
    mq.addEventListener("change", onChange);
    return () => {
      mq.removeEventListener("change", onChange);
      stopOverride();
    };
  }
  mq.addListener?.(onChange);
  return () => {
    mq.removeListener?.(onChange);
    stopOverride();
  };
});

/** Web counterpart of `colorScheme`: SSR-safe (`"light"` on the server), reactive to `prefers-color-scheme` and `setColorScheme` in the browser. */
export const colorScheme = {
  get current(): "light" | "dark" {
    subscribe();
    const override = getColorSchemeOverride();
    if (override !== null) return override;
    return systemScheme();
  },
};
