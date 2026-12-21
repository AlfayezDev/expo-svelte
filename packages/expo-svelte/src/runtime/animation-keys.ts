/**
 * Shared animation-prop detectors for Fabric and Direct Engine hosts.
 * Zero React Native, Reanimated, or Fabric imports.
 */

export const ANIMATION_ATTRIBUTES = new Set(["animatedStyle", "animatedProps", "entering", "exiting", "layout"]);
// Reanimated's CSS keys: `animationName`, `animationDuration`, ... and `transitionProperty`, ... and the `transition` shorthand.
export const CSS_ANIMATION_KEY = /^(?:animation[A-Z]|transition(?:[A-Z]|$))/;

export function styleWantsAnimation(style: unknown): boolean {
  if (Array.isArray(style)) {
    for (let i = 0; i < style.length; i++) if (styleWantsAnimation(style[i])) return true;
    return false;
  }
  if (!style || typeof style !== "object") return false;
  for (const key in style as Record<string, unknown>) {
    const first = key.charCodeAt(0);
    if ((first === 97 || first === 116) && CSS_ANIMATION_KEY.test(key)) return true;
  }
  return false;
}

/** Whether a style contains only primitive values (no shared values and no CSS animation/transition keys). */
export function plainStyle(style: unknown): boolean {
  if (Array.isArray(style)) {
    for (let i = 0; i < style.length; i++) if (!plainStyle(style[i])) return false;
    return true;
  }
  if (!style || typeof style !== "object") return true;
  const obj = style as Record<string, unknown>;
  for (const key in obj) {
    const value = obj[key];
    if (value !== null && (typeof value === "object" || typeof value === "function")) return false;
    const first = key.charCodeAt(0);
    if ((first === 97 || first === 116) && CSS_ANIMATION_KEY.test(key)) return false;
  }
  return true;
}

/** Whether top-level attributes or nested styles request Reanimated before it has been loaded. */
export function wantsAnimation(attributes: Readonly<Record<string, unknown>>): boolean {
  for (const key in attributes) {
    if (ANIMATION_ATTRIBUTES.has(key)) return true;
    const first = key.charCodeAt(0);
    if ((first === 97 || first === 116) && CSS_ANIMATION_KEY.test(key)) return true;
  }
  return styleWantsAnimation(attributes.style);
}

/** Whether a node can need Reanimated once loaded (animation attributes, CSS keys, or possible shared values). */
export function mayAnimate(attributes: Readonly<Record<string, unknown>>): boolean {
  for (const key in attributes) {
    if (ANIMATION_ATTRIBUTES.has(key)) return true;
    const first = key.charCodeAt(0);
    if ((first === 97 || first === 116) && CSS_ANIMATION_KEY.test(key)) return true;
  }
  return !plainStyle(attributes.style);
}
