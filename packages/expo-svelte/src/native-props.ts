/**
 * Copies attributes and styles out of Svelte's reactive proxies (the host must never read a live proxy)
 * and keeps the identity of unchanged style objects between renders, so memoised branches skip work.
 */
import { classStyle, dynamicStyleOf, stateStylesOf } from "./classes.ts";
import { parseStyleStrings } from "./html-style.ts";
import { extractUiStyle, hasUiSignal, isUiSignal } from "./ui-state-core.ts";

function plainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype && !("_isReanimatedSharedValue" in value) && !isUiSignal(value);
}

function retainStyle(value: unknown, previous: unknown): unknown {
  if (Array.isArray(value)) {
    const old: unknown[] = Array.isArray(previous) ? previous : [];
    let same = old.length === value.length;
    const next: unknown[] = new Array(value.length);
    for (let index = 0; index < value.length; index++) {
      const item = retainStyle(value[index], old[index]);
      next[index] = item;
      if (same && !Object.is(item, old[index])) same = false;
    }
    return same && Array.isArray(previous) ? previous : next;
  }
  if (plainRecord(value)) {
    // Cached class styles with out-of-band interactive/attribute state maps are immutable; keep their WeakMap identity.
    if (stateStylesOf(value) !== undefined || dynamicStyleOf(value) !== undefined) return value;
    const prevIsPlain = plainRecord(previous);
    const old = prevIsPlain ? previous : {};
    const next: Record<string, unknown> = {};
    let count = 0;
    let same = prevIsPlain;
    for (const key in value) {
      const item = retainStyle(value[key], old[key]);
      next[key] = item;
      count++;
      if (same && (!Object.hasOwn(old, key) || !Object.is(item, old[key]))) same = false;
    }
    return same && count === Object.keys(old).length ? previous : next;
  }
  return value;
}

function prependStyle(existing: unknown, layer: unknown): unknown {
  return existing == null ? layer : [layer, existing];
}

/**
 * One resolver per component instance; call it with the component's attributes on every update, in the component's template (the
 * style of `class` is worked out here, so what the class resolver reads is tracked by the template: see `classes.ts`).
 */
export function createNativeProps() {
  let previous: Record<string, unknown> | undefined;
  return (attributes: object): Record<string, unknown> => {
    const old = previous ?? {};
    const next: Record<string, unknown> = { ...attributes };
    if ("class" in next) {
      const fromClass = classStyle(next.class, next.style);
      delete next.class;
      if (fromClass !== undefined) next.style = prependStyle(next.style, fromClass);
    }
    if ("style" in next) next.style = retainStyle(next.style, old.style);
    if (previous) {
      const keys = Object.keys(next);
      if (keys.length === Object.keys(old).length && keys.every((key) => Object.hasOwn(old, key) && Object.is(next[key], old[key]))) return previous;
    }
    previous = next;
    return next;
  };
}

/** The press handlers a lowered tag passes as attributes (`lower.ts`, `PRESS_HANDLERS`), by the prop they are. */
const PRESS_ATTRIBUTES: Readonly<Record<string, string>> = {
  nativeOnPress: "onPress", nativeOnPressIn: "onPressIn", nativeOnPressOut: "onPressOut", nativeOnLongPress: "onLongPress", nativeOnPressChange: "onPressChange",
};

const HIDDEN_PROPS = new Set([
  "nativeProps", "nativeClass", "nativeBase", "nativeStyle", "nativeHtml", "nativeRasterIcon",
  "nativeForm", "nativeButton", "nativeUiDrive", "nativeUiStyle", "children", "class", "id",
]);

function hidden(key: string): boolean {
  return HIDDEN_PROPS.has(key) || key.startsWith("$$") || key.startsWith("data-");
}

/**
 * The React Native props of a host element: the legacy `nativeProps` object overlaid with every other attribute.
 * Svelte internals, `class`, `id`, `children`, and `data-*` are omitted, except `data-testid` which forwards to native
 * `testID` when no explicit `testID` is set. `ref` stays in the result for the host to peel off (callback or boxed
 * object ref). Svelte stringifies a `style` attribute on every element, so a string `style` is dropped and
 * `nativeStyle` (or `nativeUiStyle` for UI-thread drive bindings) carries the style object. Host markers
 * (`nativeHtml`, `nativeRasterIcon`, `nativeForm`, `nativeButton`, `nativeUiDrive`) stay on the node for the host and
 * renderer to read, `nativeClass` carries compiled class styles, and `nativeBase` carries element defaults (e.g. `hr`).
 */
export function mergeHostProps(attributes: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const legacy = attributes.nativeProps;
  const merged: Record<string, unknown> = legacy && typeof legacy === "object" ? { ...legacy } : {};
  let dataTestId: string | undefined;
  if ("data-testid" in merged) {
    if (typeof merged["data-testid"] === "string") dataTestId = merged["data-testid"];
    delete merged["data-testid"];
  }
  for (const key in attributes) {
    if (key === "data-testid") {
      const value = attributes[key];
      if (typeof value === "string") dataTestId = value;
      continue;
    }
    if (hidden(key)) continue;
    const value = attributes[key];
    // A press handler is a prop while it is a function and none when it is not (`undefined`), so a node whose handlers have gone is no responder.
    const pressProp = Object.hasOwn(PRESS_ATTRIBUTES, key) ? PRESS_ATTRIBUTES[key] : undefined;
    if (pressProp !== undefined) {
      if (typeof value === "function") merged[pressProp] = value;
      continue;
    }
    if (key === "style" && typeof value === "string") continue;
    if (key === "ref" && typeof value !== "function" && (value === null || typeof value !== "object")) continue;
    merged[key] = value;
  }
  if (merged.testID === undefined && dataTestId !== undefined) merged.testID = dataTestId;
  // A style that is text only when the app runs (`style={text}` of an HTML element, alone or beside `style:` directives, which makes an array of it) is parsed; one written in the source was converted when the file was built.
  const rawStyle = attributes.nativeUiStyle !== undefined ? attributes.nativeUiStyle : attributes.nativeStyle;
  if (rawStyle !== undefined) {
    const parsed = parseStyleStrings(rawStyle);
    merged.style = hasUiSignal(parsed) ? extractUiStyle(parsed).staticStyle : parsed;
  } else if (merged.style !== undefined && hasUiSignal(merged.style)) {
    merged.style = extractUiStyle(merged.style).staticStyle;
  }
  // The style of a lowered tag's `class` (`hostClass`), under its own style as on a component.
  const fromClass = attributes.nativeClass;
  if (fromClass != null) merged.style = prependStyle(merged.style, fromClass);
  const base = attributes.nativeBase;
  if (base != null) merged.style = prependStyle(merged.style, base);
  return merged;
}
