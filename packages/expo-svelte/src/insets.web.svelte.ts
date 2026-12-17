export type KeyboardState = "closed" | "opening" | "open" | "closing";
export type Frame = { x: number; y: number; width: number; height: number };
export type InsetsEvent = {
  top: number;
  right: number;
  bottom: number;
  left: number;
  keyboardHeight: number;
  keyboardVisible: boolean;
  keyboardAnimating: boolean;
  frame: Frame;
};

/**
 * Web counterpart of `insets`: SSR-safe zeros on the server, reading CSS `env(safe-area-inset-*)` and
 * `window.visualViewport` metrics reactively in the browser.
 */
export const insets = $state<{
  top: number;
  right: number;
  bottom: number;
  left: number;
  keyboardHeight: number;
  keyboardVisible: boolean;
  keyboardState: KeyboardState;
  frame: Frame;
}>({
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  keyboardHeight: 0,
  keyboardVisible: false,
  keyboardState: "closed",
  frame: { x: 0, y: 0, width: 0, height: 0 },
});

let connected = false;
let cleanupFn: (() => void) | null = null;
let probeEl: HTMLDivElement | null = null;

function parsePx(raw: string): number {
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function ensureProbe(): HTMLDivElement | null {
  if (typeof document === "undefined" || !document.body) return null;
  if (probeEl && probeEl.isConnected) return probeEl;
  const el = document.createElement("div");
  el.setAttribute("aria-hidden", "true");
  el.style.cssText =
    "position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;"
    + "padding-top:env(safe-area-inset-top,0px);padding-right:env(safe-area-inset-right,0px);"
    + "padding-bottom:env(safe-area-inset-bottom,0px);padding-left:env(safe-area-inset-left,0px);";
  document.body.appendChild(el);
  probeEl = el;
  return el;
}

function measureBrowserInsets(): void {
  if (typeof window === "undefined") return;
  const width = window.innerWidth;
  const height = window.innerHeight;
  let top = 0;
  let right = 0;
  let bottom = 0;
  let left = 0;
  const probe = ensureProbe();
  if (probe && typeof getComputedStyle === "function") {
    const cs = getComputedStyle(probe);
    top = parsePx(cs.paddingTop);
    right = parsePx(cs.paddingRight);
    bottom = parsePx(cs.paddingBottom);
    left = parsePx(cs.paddingLeft);
  }
  const vv = window.visualViewport;
  const rawKb = vv ? Math.max(0, Math.round(height - vv.height - vv.offsetTop)) : 0;
  const keyboardVisible = rawKb > 100;
  const keyboardHeight = keyboardVisible ? rawKb : 0;
  applyInsets({
    top,
    right,
    bottom,
    left,
    keyboardHeight,
    keyboardVisible,
    keyboardAnimating: false,
    frame: { x: 0, y: 0, width, height },
  });
}

/** Applies one inset snapshot; fields are compared one by one so unchanged values trigger no effects. */
export function applyInsets(event: InsetsEvent): void {
  if (insets.top !== event.top) insets.top = event.top;
  if (insets.right !== event.right) insets.right = event.right;
  if (insets.bottom !== event.bottom) insets.bottom = event.bottom;
  if (insets.left !== event.left) insets.left = event.left;
  if (insets.keyboardHeight !== event.keyboardHeight) insets.keyboardHeight = event.keyboardHeight;
  if (insets.keyboardVisible !== event.keyboardVisible) insets.keyboardVisible = event.keyboardVisible;
  const nextState: KeyboardState = event.keyboardAnimating
    ? (event.keyboardVisible ? "opening" : "closing")
    : event.keyboardVisible
      ? "open"
      : "closed";
  if (insets.keyboardState !== nextState) insets.keyboardState = nextState;
  if (insets.frame.x !== event.frame.x) insets.frame.x = event.frame.x;
  if (insets.frame.y !== event.frame.y) insets.frame.y = event.frame.y;
  if (insets.frame.width !== event.frame.width) insets.frame.width = event.frame.width;
  if (insets.frame.height !== event.frame.height) insets.frame.height = event.frame.height;
}

/** Subscribes `insets` to browser viewport/safe-area changes once; a safe no-op during SSR. */
export function connectInsets(): void {
  if (connected || typeof window === "undefined") return;
  connected = true;
  measureBrowserInsets();
  const onChange = () => measureBrowserInsets();
  window.addEventListener("resize", onChange, { passive: true });
  window.addEventListener("orientationchange", onChange, { passive: true });
  window.visualViewport?.addEventListener("resize", onChange, { passive: true });
  cleanupFn = () => {
    window.removeEventListener("resize", onChange);
    window.removeEventListener("orientationchange", onChange);
    window.visualViewport?.removeEventListener("resize", onChange);
    probeEl?.remove();
    probeEl = null;
  };
}

/** Test hook: detach listeners and reset connection flag. */
export function resetInsets(): void {
  cleanupFn?.();
  cleanupFn = null;
  connected = false;
}

if (typeof window !== "undefined") connectInsets();
