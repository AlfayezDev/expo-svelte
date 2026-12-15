/**
 * The class resolver: a class list to a React Native style, from the class table the build wrote (`table.ts`; `build.ts` makes it, `load-table.ts`
 * hands it over). A class has rules, each with the condition it applies under; the style of a list is the rules that apply, merged in cascade order.
 *
 * It runs in a component's template (`classes.ts`), so what it reads is tracked there: a rule that depends on the color scheme, the window or the
 * insets subscribes the view to that source, and the view draws again when it changes. Each source is one `createSubscriber`, listened to
 * while a view reads it and not after, as `colorScheme` is. A source is read only when a rule of the list depends on it, matching or not
 * (a `md:` rule that does not apply yet still has to notice the window grow), so a plain `p-4` listens to nothing.
 *
 * A list is worked out once per condition state: what it resolves to is cached by the list and which of its conditional rules apply, so a
 * resize that crosses no breakpoint gives back the very same object, and so does every other view with the same classes.
 */
import { createSubscriber } from "svelte/reactivity";
import { attachStateStyles, stateStylesOf, type StateStyleKey, type StateStyleMap } from "../classes.ts";
import { colorScheme } from "../color-scheme.ts";
import { direction } from "../direction.ts";
import { subscribeInsets } from "../fabric/insets.ts";
import { Dimensions, Platform } from "../platform.ts";
import { TRANSFORM_KEYS, type ClassRule, type ClassTable, type DynamicValue, type InteractiveState } from "./table.ts";

const dev = () => typeof __DEV__ !== "undefined" && __DEV__;

/** Not set by the element's style or a `font-size` class: what `fontRelative` values (a unitless `line-height`, an `em` `letter-spacing`) are relative to, React Native's own default text size. */
const DEFAULT_FONT_SIZE = 14;

/** The generic families Tailwind's `font-mono` and `font-serif` name, and what iOS has instead (Android has the generic names). */
const IOS_FONTS: Record<string, string> = { monospace: "Menlo", serif: "Georgia" };

/** How many styles a variant keeps for the device values and font sizes it was asked for. */
const MAX_RESOLVED = 32;
/** Hard upper bound on cached class-list analyses so dynamic class strings cannot grow memory without bound. */
const MAX_ANALYSES = 2048;

/** `group`, `peer` (and `group/name`, `peer/name`) and Lucide SVG marker classes (`lucide`, `lucide-*`) carry no native CSS of their own. */
const MARKER = /^(?:(?:group|peer)(?:\/.+)?|lucide(?:-[a-z0-9-]+)?)$/;

type StateKey = StateStyleKey;
const INTERACTIVE_STATES: readonly InteractiveState[] = ["disabled", "focus", "active"];
const ALL_STATE_KEYS: readonly StateKey[] = ["disabled", "focus", "active", "focus+active"];

// Packed bitmask for Analysis dependency flags (avoids 4 separate boolean slots per Analysis).
const A_SCHEME = 1 << 0;
const A_WIDTH = 1 << 1;
const A_DIR = 1 << 2;
const A_STATE = 1 << 3;

type Style = Record<string, unknown>;
/** Shared empty style sentinel for state variants that remove all base properties (e.g. `disabled:shadow-none`), preserving `===` identity. */
const EMPTY_STYLE: Style = Object.freeze({});

/** One of the styles a class list can have: the merged rules of one set of conditions, and the values of that set that only the device knows. */
type Variant = {
  style: Style | undefined;
  dynamic: Record<string, DynamicValue> | undefined;
  /** The line height and letter spacing that are relative to the font size, which is the element's, so they wait for it. */
  relative: Partial<Record<"lineHeight" | "letterSpacing", number>> | undefined;
  /** Complete cascade-merged styles for each reachable interactive state (`disabled`, `focus`, `active`, `focus+active`), preserving `!important` and `null`-resets. */
  states: Partial<Record<StateKey, Variant>> | undefined;
  /** True when any interactive state sub-variant has device-dynamic values (insets/window). */
  statesDynamic: boolean;
  /** True when any interactive state sub-variant has font-relative values (`lineHeight`/`letterSpacing`). */
  statesRelative: boolean;
  /** Monomorphic O(1) cache for static non-deferred stateful styles (`dynamic === undefined && relative === undefined && !statesDynamic && !statesRelative`). */
  staticStyle: Style | undefined;
  /** Monomorphic O(1) cache for deferred HTML styles with no device-dynamic values (`defer && dynamic === undefined && !statesDynamic`). */
  deferredStyle: Style | undefined;
  /** What `finish` made of it, by the device values and font size it was made for: the same object for the same ones (a few, and a resize makes many: `finish` empties it). */
  resolved: Map<string, Style> | undefined;
};

/** A class list against the table: its rules in cascade order, what they depend on, and the styles worked out so far. */
type Analysis = {
  flags: number;
  rules: readonly ClassRule[];
  /** The rules whose condition is the color scheme, direction or the window's width: which of them apply is what tells the variants apart. */
  conditional: readonly ClassRule[];
  /** Contiguous 4-slot `(scheme | dir<<1)` cache used whenever there are no width breakpoints (O(1) array load, zero string/Map overhead). */
  fast: (Variant | undefined)[] | undefined;
  /** Fallback variant map when width breakpoints are present (keyed by integer bitmask for <=30 conditional rules, string otherwise). */
  variants: Map<number | string, Variant> | undefined;
};

let table: ClassTable = { version: 1, classes: {} };
let empty = true;
const analyses = new Map<string, Analysis>();

// --- The state a rule can depend on ---

// The window: one listener for every reader. It tells the readers when the size changed, not for each scale or font scale event.
const subscribeWindow = createSubscriber((update) => {
  const size = () => {
    const { width, height } = Dimensions.get("window");
    return `${width}x${height}`;
  };
  let last = size();
  const subscription = Dimensions.addEventListener("change", () => {
    const now = size();
    if (now === last) return;
    last = now;
    update();
  });
  return () => subscription.remove();
});

function windowSize(): { width: number; height: number } {
  subscribeWindow();
  return Dimensions.get("window");
}

// The safe area: connected to the engine on the first read and kept (as the `insets` store of `SafeAreaView` is), so what a read sees is current whether or not
// a template is reading. The views that read it are told when one of the four values changes; the keyboard moving is an insets event too, and tells them nothing.
let insets = { top: 0, right: 0, bottom: 0, left: 0 };
let insetsConnected = false;
const insetListeners = new Set<() => void>();
const subscribeInsetValues = createSubscriber((update) => {
  insetListeners.add(update);
  return () => insetListeners.delete(update);
});

function safeArea(): typeof insets {
  // Without the engine module (it is not linked) there is nothing to connect to: the next read tries again.
  if (!insetsConnected) {
    insetsConnected =
      subscribeInsets(({ top, right, bottom, left }) => {
        if (top === insets.top && right === insets.right && bottom === insets.bottom && left === insets.left) return;
        insets = { top, right, bottom, left };
        for (const update of [...insetListeners]) update();
      }) !== null;
  }
  subscribeInsetValues();
  return insets;
}

// The table itself, in development only: the build writes it again when a source or the CSS changes (`load-table.ts`).
const tableListeners = new Set<() => void>();
const subscribeTable = createSubscriber((update) => {
  tableListeners.add(update);
  return () => tableListeners.delete(update);
});

/**
 * Replaces the class table: the lists are worked out again, and the views that read a class draw again (in development, where a table can change
 * while the app runs).
 */
export function setClassTable(next: ClassTable): void {
  table = next;
  empty = Object.keys(next.classes).length === 0;
  analyses.clear();
  for (const update of [...tableListeners]) update();
}

// --- Warnings (development) ---

let warnedEmpty = false;
const reportedMissing = new Set<string>();
const pending = new Set<string>();
let pendingTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * How long a used class that has no rules, or only some, waits before it is reported. In development the build writes a new table after an edit, and
 * Metro applies the edited file first: a class the edit just added would be reported for as long as the build takes.
 */
export const UNKNOWN_CLASS_DELAY = 500;

/** Used classes the table does not fully express: one that has no rules, or one the converter left parts of out (`truncate`, `line-clamp-2`). */
function reportMissing(names: readonly string[]): void {
  for (const name of names) {
    if (reportedMissing.has(name)) continue;
    reportedMissing.add(name);
    pending.add(name);
  }
  if (pending.size === 0 || pendingTimer !== undefined) return;
  pendingTimer = setTimeout(() => {
    pendingTimer = undefined;
    for (const name of pending) {
      const expressed = Object.hasOwn(table.classes, name);
      // The converter knew it and could not express it, or some of it (`hover:bg-sky-600`, `truncate`): the table says why. Otherwise the build never saw it.
      const reason = table.unsupported !== undefined && Object.hasOwn(table.unsupported, name) ? table.unsupported[name] : undefined;
      if (expressed && reason === undefined) continue;
      console.warn(
        expressed
          ? `expo-svelte: class "${name}" is partly supported on native: ${reason}`
          : reason === undefined
            ? `expo-svelte: class "${name}" is not in the class table: is the file under src/, and is the css option set?`
            : `expo-svelte: class "${name}" is not supported on native: ${reason}`,
      );
    }
    pending.clear();
  }, UNKNOWN_CLASS_DELAY);
}

// --- A list against the table ---

const isWidthCondition = (rule: ClassRule): boolean => rule.when?.minWidth !== undefined || rule.when?.maxWidth !== undefined;

function analyze(className: string): Analysis {
  const rules: ClassRule[] = [];
  const flagged: string[] = [];
  for (const name of new Set(className.split(/\s+/))) {
    if (!Object.hasOwn(table.classes, name)) {
      if (!MARKER.test(name)) flagged.push(name);
      continue;
    }
    if (table.unsupported !== undefined && Object.hasOwn(table.unsupported, name)) flagged.push(name);
    // A rule for the other system never applies: the platform does not change while the app runs.
    for (const rule of table.classes[name] ?? []) if (rule.when?.platform === undefined || rule.when.platform === Platform.OS) rules.push(rule);
  }
  if (dev() && flagged.length > 0) reportMissing(flagged);
  rules.sort((a, b) => a.order - b.order);
  let flags = 0;
  const conditional: ClassRule[] = [];
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i] as ClassRule;
    const when = rule.when;
    if (when === undefined) continue;
    let isCond = false;
    if (when.scheme !== undefined) { flags |= A_SCHEME; isCond = true; }
    if (when.dir !== undefined) { flags |= A_DIR; isCond = true; }
    if (isWidthCondition(rule)) { flags |= A_WIDTH; isCond = true; }
    if (when.state !== undefined) flags |= A_STATE;
    if (isCond) conditional.push(rule);
  }
  const hasWidth = (flags & A_WIDTH) !== 0;
  return {
    flags,
    rules,
    conditional,
    fast: hasWidth ? undefined : [undefined, undefined, undefined, undefined],
    variants: hasWidth ? new Map() : undefined,
  };
}

/** Whether a conditional rule's environmental conditions (scheme, width, dir) apply. */
function applies(rule: ClassRule, scheme: string, width: number, dir: "ltr" | "rtl"): boolean {
  const when = rule.when;
  if (when === undefined) return true;
  if (when.scheme !== undefined && when.scheme !== scheme) return false;
  if (when.dir !== undefined && when.dir !== dir) return false;
  if (when.minWidth !== undefined && width < when.minWidth) return false;
  if (when.maxWidth !== undefined && width >= when.maxWidth) return false;
  return true;
}

const RELATIVE_KEYS = ["lineHeight", "letterSpacing"] as const;
const TRANSFORM_PREFIX = "transform:";

/**
 * The rules that apply, merged in cascade order: a later rule wins a key, whether it is a plain value, a device value or relative to the font size
 * (`text-lg`'s font-relative line height and `leading-6`'s own are one key), and a `null` removes the key.
 */
function merge(rules: readonly ClassRule[]): Variant {
  const style: Style = {};
  const dynamic: Record<string, DynamicValue> = {};
  const relative: Partial<Record<(typeof RELATIVE_KEYS)[number], number>> = {};
  const forget = (key: string) => {
    delete style[key];
    delete dynamic[key];
    delete (relative as Record<string, number>)[key];
  };
  for (const rule of rules) {
    // A null takes the key away from what the rules before it set (`dark:shadow-none`): a later rule can set it again.
    for (const key in rule.style) {
      forget(key);
      const value = rule.style[key];
      if (value !== null && value !== undefined) style[key] = value;
    }
    for (const key in rule.dynamic) {
      forget(key);
      dynamic[key] = rule.dynamic[key] as DynamicValue;
    }
    for (const key of RELATIVE_KEYS) {
      const value = rule.fontRelative?.[key];
      if (value === undefined) continue;
      forget(key);
      relative[key] = value;
    }
  }
  if (Platform.OS === "ios" && typeof style.fontFamily === "string" && Object.hasOwn(IOS_FONTS, style.fontFamily)) style.fontFamily = IOS_FONTS[style.fontFamily];
  // CSS's `translate`, `rotate` and `scale` are properties of their own, applied in that order before `transform`: React Native has the one list.
  const transform: Record<string, string | number>[] = [];
  for (const key of TRANSFORM_KEYS) {
    if (!(key in style)) continue;
    transform.push({ [key.slice(TRANSFORM_PREFIX.length)]: style[key] as string | number });
    delete style[key];
  }
  if (transform.length > 0) style.transform = [...transform, ...(Array.isArray(style.transform) ? (style.transform as typeof transform) : [])];
  return {
    style: Object.keys(style).length > 0 ? style : undefined,
    dynamic: Object.keys(dynamic).length > 0 ? dynamic : undefined,
    relative: Object.keys(relative).length > 0 ? relative : undefined,
    states: undefined,
    statesDynamic: false,
    statesRelative: false,
    staticStyle: undefined,
    deferredStyle: undefined,
    resolved: undefined,
  };
}

/** The font size of an element's own style (an object, or arrays and falsy values of them: the last one that has a size wins), which is the size its text is drawn at. */
function fontSizeOf(style: unknown): number | undefined {
  if (Array.isArray(style)) {
    let size: number | undefined;
    for (const item of style) size = fontSizeOf(item) ?? size;
    return size;
  }
  const size = style !== null && typeof style === "object" ? (style as Style).fontSize : undefined;
  return typeof size === "number" ? size : undefined;
}

function sameStateMap(a: StateStyleMap | undefined, b: StateStyleMap | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  for (let i = 0; i < ALL_STATE_KEYS.length; i++) {
    const key = ALL_STATE_KEYS[i] as StateKey;
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/**
 * The variant's style with what only the element or the device knows filled in: the values of the safe area and the window, and the line height and letter
 * spacing that are relative to the font size (the element's own style's, else the classes', else 14). The same object while those are the same.
 */
function finish(variant: Variant, elementStyle: unknown, defer: boolean): Style | undefined {
  // Fast path 1: completely static style with no interactive states.
  if (variant.dynamic === undefined && variant.relative === undefined && variant.states === undefined) return variant.style;
  // Fast path 2: lowered HTML (`defer === true`) with no device-dynamic values anywhere — fully cacheable in one slot (0 allocs on hit).
  if (defer && variant.dynamic === undefined && !variant.statesDynamic) {
    if (variant.deferredStyle !== undefined) return variant.deferredStyle;
    const style: Style = variant.relative !== undefined ? { ...variant.style, fontRelative: variant.relative } : { ...variant.style };
    if (variant.states !== undefined) {
      const stateMap: StateStyleMap = {};
      for (let i = 0; i < ALL_STATE_KEYS.length; i++) {
        const stateKey = ALL_STATE_KEYS[i] as StateKey;
        const sub = variant.states[stateKey];
        if (sub !== undefined) stateMap[stateKey] = finish(sub, undefined, true) ?? EMPTY_STYLE;
      }
      attachStateStyles(style, stateMap);
    }
    variant.deferredStyle = style;
    return style;
  }
  // Fast path 3: non-deferred static stateful style (no dynamic or font-relative values in base or states) — 0 allocs on hit.
  if (!defer && variant.dynamic === undefined && variant.relative === undefined && !variant.statesDynamic && !variant.statesRelative) {
    if (variant.staticStyle !== undefined) return variant.staticStyle;
    const stateMap: StateStyleMap = {};
    for (let i = 0; i < ALL_STATE_KEYS.length; i++) {
      const stateKey = ALL_STATE_KEYS[i] as StateKey;
      const sub = variant.states![stateKey];
      if (sub !== undefined) stateMap[stateKey] = sub.style ?? EMPTY_STYLE;
    }
    const style: Style = { ...variant.style };
    attachStateStyles(style, stateMap);
    variant.staticStyle = style;
    return style;
  }
  let stateMap: StateStyleMap | undefined;
  if (variant.states !== undefined) {
    for (let i = 0; i < ALL_STATE_KEYS.length; i++) {
      const stateKey = ALL_STATE_KEYS[i] as StateKey;
      const sub = variant.states[stateKey];
      if (sub === undefined) continue;
      stateMap ??= {};
      // Reuse `EMPTY_STYLE` sentinel when a state strips every base property (e.g. `disabled:shadow-none`) so `===` cache hits hold.
      stateMap[stateKey] = finish(sub, elementStyle, defer) ?? EMPTY_STYLE;
    }
  }
  const values: Record<string, unknown> = {};
  let key = "";
  // Each source is read once, so a view listens to it once.
  let size: { width: number; height: number } | undefined;
  let area: typeof insets | undefined;
  for (const property in variant.dynamic) {
    const value = variant.dynamic[property] as DynamicValue;
    let base: number;
    if ("inset" in value) {
      area ??= safeArea();
      base = area[value.inset] * (value.scale ?? 1);
    } else {
      size ??= windowSize();
      base = size[value.window] * value.scale;
    }
    values[property] = base + (value.add ?? 0);
    key += `${values[property]},`;
  }
  if (variant.relative !== undefined && defer) {
    // The element inherits its font size (a lowered HTML element, `fabric/text-inherit.ts`): the host works the values out, so they stay what the classes said.
    values.fontRelative = variant.relative;
    key += "d";
  } else if (variant.relative !== undefined) {
    const own = variant.style?.fontSize;
    const fontSize = fontSizeOf(elementStyle) ?? (typeof own === "number" ? own : DEFAULT_FONT_SIZE);
    for (const property of RELATIVE_KEYS) {
      const factor = variant.relative[property];
      if (factor !== undefined) values[property] = Math.round(factor * fontSize * 10_000) / 10_000;
    }
    key += `f${fontSize}`;
  } else if (!defer && variant.statesRelative) {
    key += `sf${fontSizeOf(elementStyle) ?? ""}`;
  }
  if (stateMap !== undefined) key += "|s";
  const known = variant.resolved?.get(key);
  if (known !== undefined && sameStateMap(stateStylesOf(known), stateMap)) return known;
  variant.resolved ??= new Map();
  if (variant.resolved.size >= MAX_RESOLVED) variant.resolved.clear();
  const style: Style = { ...variant.style, ...values };
  if (stateMap !== undefined) attachStateStyles(style, stateMap);
  variant.resolved.set(key, style);
  return style;
}

function buildVariant(analysis: Analysis, scheme: string, width: number, dir: "ltr" | "rtl"): Variant {
  const activeRules = analysis.rules.filter((rule) => applies(rule, scheme, width, dir));
  if ((analysis.flags & A_STATE) === 0) return merge(activeRules);
  const base = merge(activeRules.filter((rule) => rule.when?.state === undefined));
  const states: Partial<Record<StateKey, Variant>> = {};
  let hasAny = false;
  let statesDynamic = false;
  let statesRelative = false;
  for (const stateName of INTERACTIVE_STATES) {
    if (activeRules.some((rule) => rule.when?.state === stateName)) {
      // Merge the full base + state rule set in exact CSS cascade order so `!important` and `null`-resets (`disabled:shadow-none`) hold.
      const sub = merge(activeRules.filter((rule) => rule.when?.state === undefined || rule.when.state === stateName));
      states[stateName] = sub;
      hasAny = true;
      if (sub.dynamic !== undefined) statesDynamic = true;
      if (sub.relative !== undefined) statesRelative = true;
    }
  }
  if (states.focus !== undefined && states.active !== undefined) {
    const combo = merge(activeRules.filter((rule) => rule.when?.state === undefined || rule.when.state === "focus" || rule.when.state === "active"));
    states["focus+active"] = combo;
    if (combo.dynamic !== undefined) statesDynamic = true;
    if (combo.relative !== undefined) statesRelative = true;
  }
  if (!hasAny) return base;
  base.states = states;
  base.statesDynamic = statesDynamic;
  base.statesRelative = statesRelative;
  return base;
}

function conditionKey(conditional: readonly ClassRule[], scheme: string, width: number, dir: "ltr" | "rtl"): number | string {
  if (conditional.length <= 30) {
    let mask = 0;
    for (let i = 0; i < conditional.length; i++) mask = (mask << 1) | (applies(conditional[i] as ClassRule, scheme, width, dir) ? 1 : 0);
    return mask;
  }
  let key = "";
  for (let i = 0; i < conditional.length; i++) key += applies(conditional[i] as ClassRule, scheme, width, dir) ? "1" : "0";
  return key;
}

/**
 * The style of a class list (the names separated by spaces, not empty), or `undefined` when none of its classes gives one. `style` is the element's own
 * style, which sets the font size its relative line height is made from. With `defer` the relative values stay in the result, under a `fontRelative` key (see `ClassResolver`).
 * Call it where a template or a `$derived` tracks it: what the rules depend on is read here.
 */
export function resolveClasses(className: string, style?: unknown, defer?: boolean): unknown {
  if (dev()) subscribeTable();
  if (empty) {
    if (dev() && !warnedEmpty) {
      warnedEmpty = true;
      console.warn(`expo-svelte: class="${className}" has no effect: the class table is empty. Set the css option of withExpoSvelte to your CSS file (css: "src/global.css") and use the classes in files under src/ (docs: styling#classes).`);
    }
    return undefined;
  }
  let analysis = analyses.get(className);
  if (analysis === undefined) {
    if (analyses.size >= MAX_ANALYSES) analyses.clear();
    analysis = analyze(className);
    analyses.set(className, analysis);
  }
  const flags = analysis.flags;
  const scheme = (flags & A_SCHEME) !== 0 ? colorScheme.current : "light";
  const dir = (flags & A_DIR) !== 0 ? direction.current : "ltr";
  let variant: Variant | undefined;
  if (analysis.fast !== undefined) {
    const slot = (scheme === "dark" ? 1 : 0) | (dir === "rtl" ? 2 : 0);
    variant = analysis.fast[slot];
    if (variant === undefined) {
      variant = buildVariant(analysis, scheme, 0, dir);
      analysis.fast[slot] = variant;
    }
  } else {
    const width = windowSize().width;
    const key = conditionKey(analysis.conditional, scheme, width, dir);
    const map = analysis.variants!;
    variant = map.get(key);
    if (variant === undefined) {
      variant = buildVariant(analysis, scheme, width, dir);
      map.set(key, variant);
    }
  }
  return finish(variant, style, defer === true);
}
