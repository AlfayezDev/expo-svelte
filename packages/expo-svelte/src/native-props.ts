/**
 * Copies attributes and styles out of Svelte's reactive proxies (the host must never read a live proxy)
 * and keeps the identity of unchanged style objects between renders, so memoised branches skip work.
 */
import { classStyle, dynamicStyleOf, stateStylesOf } from "./classes.ts";
import { parseStyleStrings } from "./html-style.ts";

function plainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function cloneFirstStyle(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i++) out[i] = cloneFirstStyle(value[i]);
    return out;
  }
  if (!plainRecord(value)) return value;
  if (stateStylesOf(value) !== undefined || dynamicStyleOf(value) !== undefined) return value;
  const next: Record<string, unknown> = {};
  for (const key in value) {
    const v = value[key];
    next[key] = v !== null && typeof v === "object" ? cloneFirstStyle(v) : v;
  }
  return next;
}

function retainStyle(value: unknown, previous: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (previous === undefined) return cloneFirstStyle(value);
  if (Array.isArray(value)) {
    const old: unknown[] | null = Array.isArray(previous) ? previous : null;
    if (old === null || old.length !== value.length) {
      const next: unknown[] = new Array(value.length);
      for (let index = 0; index < value.length; index++) {
        next[index] = retainStyle(value[index], old ? old[index] : undefined);
      }
      return next;
    }
    let next: unknown[] | null = null;
    for (let index = 0; index < value.length; index++) {
      const item = retainStyle(value[index], old[index]);
      if (next !== null) {
        next[index] = item;
      } else if (!Object.is(item, old[index])) {
        next = new Array(value.length);
        for (let k = 0; k < index; k++) next[k] = old[k];
        next[index] = item;
      }
    }
    return next ?? previous;
  }
  if (plainRecord(value)) {
    // Cached class styles with out-of-band interactive/attribute state maps are immutable; keep their WeakMap identity.
    if (stateStylesOf(value) !== undefined || dynamicStyleOf(value) !== undefined) return value;
    if (!plainRecord(previous)) return cloneFirstStyle(value);
    const old = previous;
    let count = 0;
    let next: Record<string, unknown> | null = null;
    for (const key in value) {
      const raw = value[key];
      const prevVal = old[key];
      const item = raw !== null && typeof raw === "object" ? retainStyle(raw, prevVal) : raw;
      if (next !== null) {
        next[key] = item;
      } else if (!Object.hasOwn(old, key) || !Object.is(item, prevVal)) {
        next = {};
        for (const prevKey in value) {
          if (prevKey === key) break;
          next[prevKey] = old[prevKey];
        }
        next[key] = item;
      }
      count++;
    }
    if (next !== null) return next;
    let oldCount = 0;
    for (const k in old) {
      if (Object.hasOwn(old, k)) oldCount++;
    }
    if (count === oldCount) return previous;
    const shrunk: Record<string, unknown> = {};
    for (const key in value) shrunk[key] = old[key];
    return shrunk;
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
  return (attributes: object, ref?: unknown): Record<string, unknown> => {
    const attrs = attributes as Record<string, unknown>;
    if (previous === undefined) {
      const next: Record<string, unknown> = { ...attrs };
      if (ref !== undefined) next.ref = ref;
      if ("class" in next) {
        const fromClass = classStyle(next.class, next.style);
        delete next.class;
        if (fromClass !== undefined) next.style = prependStyle(next.style, fromClass);
      }
      if ("style" in next) next.style = retainStyle(next.style, undefined);
      previous = next;
      return next;
    }

    const old = previous;
    const hasClass = "class" in attrs;
    const hasAttrStyle = "style" in attrs;
    let rawStyle = hasAttrStyle ? attrs.style : undefined;
    let fromClass: unknown;
    if (hasClass) {
      fromClass = classStyle(attrs.class, rawStyle);
      if (fromClass !== undefined) rawStyle = prependStyle(rawStyle, fromClass);
    }
    const hasStyle = hasAttrStyle || fromClass !== undefined;
    const retainedStyle = hasStyle ? retainStyle(rawStyle, old.style) : undefined;

    // Zero-allocation equality check against `old`: allocates `next` only when at least one prop differs.
    let same = true;
    let count = 0;
    let sawRef = false;
    for (const key in attrs) {
      if (key === "class") continue;
      count++;
      let val: unknown;
      if (key === "style") {
        val = retainedStyle;
      } else if (key === "ref" && ref !== undefined) {
        sawRef = true;
        val = ref;
      } else {
        val = attrs[key];
      }
      if (!Object.hasOwn(old, key) || !Object.is(val, old[key])) {
        same = false;
        break;
      }
    }
    if (same && hasStyle && !hasAttrStyle) {
      count++;
      if (!Object.hasOwn(old, "style") || !Object.is(retainedStyle, old.style)) same = false;
    }
    if (same && ref !== undefined && !sawRef) {
      count++;
      if (!Object.hasOwn(old, "ref") || !Object.is(ref, old.ref)) same = false;
    }
    if (same) {
      let oldCount = 0;
      for (const k in old) {
        if (Object.hasOwn(old, k)) oldCount++;
      }
      if (count === oldCount) return old;
    }

    const next: Record<string, unknown> = { ...attrs };
    if (ref !== undefined) next.ref = ref;
    if (hasClass) delete next.class;
    if (hasStyle) next.style = retainedStyle;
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
  "nativeForm", "nativeButton", "children", "class", "id",
]);

function hidden(key: string): boolean {
  return HIDDEN_PROPS.has(key) || key.startsWith("$$") || key.startsWith("data-");
}

/**
 * The React Native props of a host element: the legacy `nativeProps` object overlaid with every other attribute.
 * Svelte internals, `class`, `id`, `children`, and `data-*` are omitted, except `data-testid` which forwards to native
 * `testID` when no explicit `testID` is set. `ref` stays in the result for the host to peel off (callback or boxed
 * object ref). Svelte stringifies a `style` attribute on every element, so a string `style` is dropped and
 * `nativeStyle` carries the style object. Host markers (`nativeHtml`, `nativeRasterIcon`, `nativeForm`,
 * `nativeButton`) stay on the node for the host and renderer to read, `nativeClass` carries compiled class
 * styles, and `nativeBase` carries element defaults (e.g. `hr`).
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
  if (attributes.nativeStyle !== undefined) {
    merged.style = parseStyleStrings(attributes.nativeStyle);
  }
  // The style of a lowered tag's `class` (`hostClass`), under its own style as on a component.
  const fromClass = attributes.nativeClass;
  if (fromClass != null) merged.style = prependStyle(merged.style, fromClass);
  const base = attributes.nativeBase;
  if (base != null) merged.style = prependStyle(merged.style, base);
  return merged;
}

const EMPTY_READONLY_PROPS: Readonly<Record<string, unknown>> = Object.freeze({});

/**
 * Zero-allocation read-only fast path of `mergeHostProps` for callers that NEVER mutate the returned
 * record (e.g. `DirectHost`). When an element carries only `nativeProps` without `data-testid` or UI
 * signals (the exact shape `<View>`, `<Text>`, and `<native-view nativeProps={...}>` emit), returns
 * `attributes.nativeProps` directly with zero object clones or key iterations.
 */
export function peekMergedHostProps(attributes: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const legacy = attributes.nativeProps;
  let extraKeys = false;
  let anyKeys = false;
  for (const key in attributes) {
    anyKeys = true;
    if (key !== "nativeProps") {
      extraKeys = true;
      break;
    }
  }
  if (!anyKeys) return EMPTY_READONLY_PROPS;
  if (!extraKeys && legacy && typeof legacy === "object") {
    const rec = legacy as Record<string, unknown>;
    if (!("data-testid" in rec)) {
      return rec;
    }
  }
  return mergeHostProps(attributes);
}
