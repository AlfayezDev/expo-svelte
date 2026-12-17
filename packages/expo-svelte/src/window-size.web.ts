import { createSubscriber } from "svelte/reactivity";

type Metrics = { width: number; height: number; scale: number; fontScale: number };

const SSR_METRICS: Metrics = { width: 0, height: 0, scale: 1, fontScale: 1 };

function currentFontScale(): number {
  if (typeof window === "undefined" || typeof document === "undefined" || typeof getComputedStyle !== "function") return 1;
  try {
    const px = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    return Number.isFinite(px) && px > 0 ? px / 16 : 1;
  } catch {
    return 1;
  }
}

function readWindow(): Metrics {
  if (typeof window === "undefined") return SSR_METRICS;
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    scale: window.devicePixelRatio || 1,
    fontScale: currentFontScale(),
  };
}

const subscribe = createSubscriber((update) => {
  if (typeof window === "undefined") return () => {};
  const onResize = () => update();
  window.addEventListener("resize", onResize, { passive: true });
  window.visualViewport?.addEventListener("resize", onResize, { passive: true });
  return () => {
    window.removeEventListener("resize", onResize);
    window.visualViewport?.removeEventListener("resize", onResize);
  };
});

/**
 * Web counterpart of `windowSize`: reactive viewport metrics (`width`, `height`, `scale`, `fontScale`, `screen`),
 * backed by `window.innerWidth` / `innerHeight` / `devicePixelRatio` + `resize` listener with SSR-safe zero/1 defaults.
 */
export const windowSize = {
  get width(): number {
    subscribe();
    return readWindow().width;
  },
  get height(): number {
    subscribe();
    return readWindow().height;
  },
  get scale(): number {
    subscribe();
    return readWindow().scale;
  },
  get fontScale(): number {
    subscribe();
    return readWindow().fontScale;
  },
  get screen(): { width: number; height: number } {
    subscribe();
    if (typeof window === "undefined") return { width: 0, height: 0 };
    return {
      width: window.screen?.width ?? window.innerWidth,
      height: window.screen?.height ?? window.innerHeight,
    };
  },
};
