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
import { attachDynamicStyle, attachStateStyles, stateStylesOf, type DynamicStyleSpec, type StateStyleKey, type StateStyleMap } from "../classes.ts";
import { colorScheme } from "../color-scheme.ts";
import { direction } from "../direction.ts";
import { setFontRanges } from "../fabric/font-stack.ts";
import { subscribeInsets } from "../fabric/insets.ts";
import { lang as appLang, matchesLang } from "../lang.ts";
import { Dimensions, PixelRatio, Platform } from "../platform.ts";
import { readReducedMotion } from "../reduced-motion.ts";
import { FILTER_KEYS, RING_KEYS, TRANSFORM_KEYS, type AttrPredicate, type ClassRule, type ClassTable, type CssEasingSpec, type DropShadowFilter, type DynamicValue, type FilterEntry, type InteractiveState, type KeyframeBlock, type KeyframeMap } from "./table.ts";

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
const INTERACTIVE_STATES: readonly ("disabled" | "focus" | "active")[] = ["disabled", "focus", "active"];
const ALL_STATE_KEYS: readonly StateKey[] = ["disabled", "focus", "active", "focus+active"];

// Packed bitmask for Analysis dependency flags (avoids separate boolean slots per Analysis).
const A_SCHEME = 1 << 0;
const A_WIDTH = 1 << 1;
const A_DIR = 1 << 2;
const A_STATE = 1 << 3;
const A_MOTION = 1 << 4;
const A_LANG = 1 << 5;
const A_ATTR = 1 << 6;
const A_SLOW = A_WIDTH | A_MOTION | A_LANG;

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
  /** Environmentally-active rules retained only when `A_ATTR` is set (own-element `[aria-*]`/`[data-*]` or `:not(...)` selectors). */
  attrRules: readonly ClassRule[] | undefined;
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
const scopedTables = new Map<string, ClassTable>();
const analyses = new Map<string, Analysis>();
const hydratedKeyframes = new Map<string, KeyframeMap>();
const SCOPED_PREFIX = "__sc:";
const SCOPED_ORDER_OFFSET = 1_000_000;

// --- Reanimated CSS easing & keyframe hydration (cached per table/variant for O(1) shallowEqual) -----------------------------

function isEasingSpec(value: unknown): value is CssEasingSpec {
  return value !== null && typeof value === "object" && "__easing" in value;
}

function normalizeSteps(stepsNumber: number, modifier: Extract<CssEasingSpec, { __easing: "steps" }>["modifier"]) {
  if (modifier === "jump-none" && stepsNumber === 1) return "linear" as const;
  const points: { x: number; y: number }[] = [];
  if (modifier === "jump-start" || modifier === "start") {
    for (let i = 0; i < stepsNumber; i++) points.push({ x: i / stepsNumber, y: (i + 1) / stepsNumber });
  } else if (modifier === "jump-both") {
    const div = stepsNumber + 1;
    for (let i = 0; i < stepsNumber; i++) points.push({ x: i / stepsNumber, y: (i + 1) / div });
    points.push({ x: 1, y: 1 });
  } else if (modifier === "jump-none") {
    const div = stepsNumber - 1;
    for (let i = 0; i < stepsNumber; i++) points.push({ x: i / stepsNumber, y: i / div });
  } else {
    for (let i = 0; i < stepsNumber; i++) points.push({ x: i / stepsNumber, y: i / stepsNumber });
    points.push({ x: 1, y: 1 });
  }
  return { name: "steps" as const, points };
}

function extrapolateLinear(x: number, p1: { x: number; y: number }, p2: { x: number; y: number }): number {
  if (p1.x === p2.x) return x <= p1.x ? p1.y : p2.y;
  return p1.y + ((p2.y - p1.y) / (p2.x - p1.x)) * (x - p1.x);
}

function normalizeLinear(rawPoints: readonly (number | readonly [number, string])[]) {
  const result: { x?: number; y: number }[] = [];
  for (let i = 0; i < rawPoints.length; i++) {
    const pt = rawPoints[i]!;
    if (Array.isArray(pt)) {
      const pct = Number.parseFloat(pt[1]) / 100;
      result.push({ x: pct, y: pt[0] });
    } else {
      result.push({ y: pt as number });
    }
  }
  if (result.length === 0) return { name: "linear" as const, points: [] as { x: number; y: number }[] };
  if (result[0]!.x === undefined) result[0]!.x = 0;
  if (result[result.length - 1]!.x === undefined) result[result.length - 1]!.x = 1;
  let maxX = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < result.length; i++) {
    const x = result[i]!.x;
    if (x !== undefined) {
      if (x < maxX) result[i]!.x = maxX;
      else maxX = x;
    }
  }
  let prevX = result[0]!.x as number;
  let missing = 0;
  for (let i = 1; i < result.length; i++) {
    const x = result[i]!.x;
    if (x === undefined) {
      missing++;
      continue;
    }
    if (missing > 0) {
      const span = x - prevX;
      for (let j = 0; j < missing; j++) result[i - missing + j]!.x = prevX + (span * (j + 1)) / (missing + 1);
    }
    prevX = x;
    missing = 0;
  }
  const points = result as { x: number; y: number }[];
  if (points.length >= 2) {
    if (points[0]!.x > 0) points.unshift({ x: 0, y: extrapolateLinear(0, points[0]!, points[1]!) });
    if (points[points.length - 1]!.x < 1) {
      points.push({ x: 1, y: extrapolateLinear(1, points[points.length - 2]!, points[points.length - 1]!) });
    }
  }
  return { name: "linear" as const, points };
}

/**
 * Hydrates a serialized `CssEasingSpec` into a frozen object satisfying Reanimated's `ParametrizedTimingFunction` protocol:
 * enumerable parameter keys (so `CSSAnimationsManager`'s `JSON.stringify` cache never collides) plus a non-enumerable `.normalize()`.
 */
function hydrateEasing(spec: CssEasingSpec): object {
  if (spec.__easing === "cubicBezier") {
    const { x1, y1, x2, y2 } = spec;
    const obj = { x1, y1, x2, y2 };
    Object.defineProperties(obj, {
      normalize: { value: () => ({ name: "cubicBezier", x1, y1, x2, y2 }) },
      toString: { value: () => `cubicBezier(${x1}, ${y1}, ${x2}, ${y2})` },
    });
    return Object.freeze(obj);
  }
  if (spec.__easing === "steps") {
    const { stepsNumber, modifier } = spec;
    const obj = { stepsNumber, modifier };
    Object.defineProperties(obj, {
      normalize: { value: () => normalizeSteps(stepsNumber, modifier) },
      toString: { value: () => `steps(${stepsNumber}, ${modifier})` },
    });
    return Object.freeze(obj);
  }
  const points = spec.points;
  const obj = { points };
  Object.defineProperties(obj, {
    normalize: { value: () => normalizeLinear(points) },
    toString: { value: () => `linear(${points.map((p) => (Array.isArray(p) ? `[${p[0]}, "${p[1]}"]` : String(p))).join(", ")})` },
  });
  return Object.freeze(obj);
}

function hydrateTimingValue(value: unknown): unknown {
  if (isEasingSpec(value)) return hydrateEasing(value);
  if (Array.isArray(value) && value.some(isEasingSpec)) return value.map((item) => (isEasingSpec(item) ? hydrateEasing(item) : item));
  return value;
}

function resolveKeyframeRef(ref: unknown): unknown {
  if (typeof ref !== "string" || !ref.startsWith("@kf:")) return ref;
  const key = ref.slice(4);
  const cached = hydratedKeyframes.get(key);
  if (cached !== undefined) return cached;
  let raw: KeyframeMap | undefined;
  const colon = key.indexOf(":");
  if (colon > 0) {
    const scopeId = key.slice(0, colon);
    const name = key.slice(colon + 1);
    raw = scopedTables.get(scopeId)?.keyframes?.[name];
  }
  raw ??= table.keyframes?.[key];
  if (raw === undefined) return "none";
  const hydrated: KeyframeMap = {};
  for (const stop in raw) {
    const src = raw[stop] as KeyframeBlock;
    const next: KeyframeBlock = { ...src };
    if ("animationTimingFunction" in next) next.animationTimingFunction = hydrateTimingValue(next.animationTimingFunction) as KeyframeBlock[string];
    hydrated[stop] = Object.freeze(next);
  }
  const frozen = Object.freeze(hydrated);
  hydratedKeyframes.set(key, frozen);
  return frozen;
}

const TRANSITION_KEYS = ["transitionProperty", "transitionDuration", "transitionTimingFunction", "transitionDelay", "transitionBehavior"] as const;
const ANIMATION_KEYS = ["animationName", "animationDuration", "animationDelay", "animationTimingFunction", "animationIterationCount", "animationDirection", "animationFillMode", "animationPlayState"] as const;

// --- Dynamic length evaluation (`min`/`max`/`clamp` + multi-device `calc`) ---------------------------------------------------

const D_WINDOW = 1 << 0;
const D_INSET = 1 << 1;

function dynamicDeps(value: DynamicValue): number {
  if ("inset" in value) return D_INSET;
  if ("window" in value) return D_WINDOW;
  if ("px" in value || "hairline" in value) return 0;
  if ("terms" in value) {
    let mask = 0;
    for (let i = 0; i < value.terms.length; i++) mask |= dynamicDeps(value.terms[i] as DynamicValue);
    return mask;
  }
  let mask = 0;
  for (let i = 0; i < value.args.length; i++) mask |= dynamicDeps(value.args[i] as DynamicValue);
  return mask;
}

/** Physical hairline thickness in dp matching `<hr>` (`host.ts`), lazy on `PixelRatio`. */
function hairlineDp(): number {
  try {
    const ratio = PixelRatio.get();
    const rounded = typeof PixelRatio.roundToNearestPixel === "function" ? PixelRatio.roundToNearestPixel(0.4) : 0;
    return ratio > 0 ? Math.max(rounded, 1 / ratio) : 0.5;
  } catch {
    return 0.5;
  }
}

function evalDynamic(value: DynamicValue, size: { width: number; height: number } | undefined, area: typeof insets | undefined): number {
  if ("px" in value) return value.px;
  if ("hairline" in value) return hairlineDp() * value.hairline + (value.add ?? 0);
  if ("inset" in value) return (area![value.inset] * (value.scale ?? 1)) + (value.add ?? 0);
  if ("window" in value) return (size![value.window] * value.scale) + (value.add ?? 0);
  if ("terms" in value) {
    let total = value.add ?? 0;
    for (let i = 0; i < value.terms.length; i++) total += evalDynamic(value.terms[i] as DynamicValue, size, area);
    return total;
  }
  if (value.op === "min") {
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < value.args.length; i++) {
      const v = evalDynamic(value.args[i] as DynamicValue, size, area);
      if (v < best) best = v;
    }
    return best;
  }
  if (value.op === "max") {
    let best = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < value.args.length; i++) {
      const v = evalDynamic(value.args[i] as DynamicValue, size, area);
      if (v > best) best = v;
    }
    return best;
  }
  const lo = evalDynamic(value.args[0] as DynamicValue, size, area);
  const mid = evalDynamic(value.args[1] as DynamicValue, size, area);
  const hi = evalDynamic(value.args[2] as DynamicValue, size, area);
  return Math.max(lo, Math.min(mid, hi));
}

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

/** Evaluates a `DynamicValue` against the current window and safe-area insets; subscribes reactively only when `track` is true. */
export function resolveDynamicValue(value: DynamicValue, track: boolean): number {
  const deps = dynamicDeps(value);
  let size: { width: number; height: number } | undefined;
  let area: typeof insets | undefined;
  if ((deps & D_WINDOW) !== 0) size = track ? windowSize() : Dimensions.get("window");
  if ((deps & D_INSET) !== 0) area = track ? safeArea() : insets;
  return evalDynamic(value, size, area);
}

/** Returns the active class table (for `css/tokens.ts` reactive CSS custom property reads). */
export function getClassTable(): ClassTable {
  return table;
}

/** Subscribes the active Svelte tracking scope to class table HMR updates in development. */
export function subscribeClassTable(): void {
  if (dev()) subscribeTable();
}

const tableChangeListeners = new Set<() => void>();

/** Imperative listener notified whenever `setClassTable()` replaces the table (used lazily by `cssVarShared`). */
export function onClassTableChange(listener: () => void): () => void {
  tableChangeListeners.add(listener);
  return () => tableChangeListeners.delete(listener);
}

/**
 * Registers a component's scoped `<style>` rules when it has conditional, stateful,
 * or device-dynamic rules (unconditional static rules are const-hoisted at compile time).
 */
export function registerScopedTable(scopeId: string, scoped: ClassTable): void {
  const replacing = scopedTables.has(scopeId);
  scopedTables.set(scopeId, scoped);
  if (replacing) {
    analyses.clear();
    hydratedKeyframes.clear();
    for (const update of [...tableListeners]) update();
  }
}

/** Removes a component's scoped `<style>` table on HMR module disposal. */
export function unregisterScopedTable(scopeId: string): void {
  if (!scopedTables.delete(scopeId)) return;
  analyses.clear();
  hydratedKeyframes.clear();
  for (const update of [...tableListeners]) update();
}

/**
 * Replaces the class table: the lists are worked out again, and the views that read a class draw again (in development, where a table can change
 * while the app runs).
 */
export function setClassTable(next: ClassTable): void {
  table = next;
  empty = Object.keys(next.classes).length === 0;
  analyses.clear();
  hydratedKeyframes.clear();
  setFontRanges(next.fontRanges);
  for (const update of [...tableListeners]) update();
  for (const listener of [...tableChangeListeners]) listener();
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
    if (name.startsWith(SCOPED_PREFIX)) {
      const sep = name.indexOf(":", SCOPED_PREFIX.length);
      if (sep > SCOPED_PREFIX.length) {
        const scopeId = name.slice(SCOPED_PREFIX.length, sep);
        const localName = name.slice(sep + 1);
        const scopedRules = scopedTables.get(scopeId)?.classes[localName];
        if (scopedRules !== undefined) {
          for (const rule of scopedRules) {
            if (rule.when?.platform === undefined || rule.when.platform === Platform.OS) {
              rules.push({ ...rule, order: rule.order + SCOPED_ORDER_OFFSET });
            }
          }
        }
      }
      continue;
    }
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
    if (when.reducedMotion !== undefined) { flags |= A_MOTION; isCond = true; }
    if (when.lang !== undefined) { flags |= A_LANG; isCond = true; }
    if (when.state !== undefined) {
      flags |= A_STATE;
      if (when.state === "focus-within") flags |= A_ATTR;
    }
    if (when.attrs !== undefined || when.notStates !== undefined) flags |= A_ATTR;
    if (isCond) conditional.push(rule);
  }
  const slow = (flags & A_SLOW) !== 0;
  return {
    flags,
    rules,
    conditional,
    fast: slow ? undefined : [undefined, undefined, undefined, undefined],
    variants: slow ? new Map() : undefined,
  };
}

/** Whether a conditional rule's environmental conditions (scheme, width, dir, motion, lang) apply. */
function applies(rule: ClassRule, scheme: string, width: number, dir: "ltr" | "rtl", reducedMotion: boolean, currentLang: string): boolean {
  const when = rule.when;
  if (when === undefined) return true;
  if (when.scheme !== undefined && when.scheme !== scheme) return false;
  if (when.dir !== undefined && when.dir !== dir) return false;
  if (when.minWidth !== undefined && width < when.minWidth) return false;
  if (when.maxWidth !== undefined && width >= when.maxWidth) return false;
  if (when.reducedMotion !== undefined && when.reducedMotion !== reducedMotion) return false;
  if (when.lang !== undefined && !matchesLang(currentLang, when.lang)) return false;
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
  // CSS `visibility: hidden|collapse` hides the view and disables touches while preserving layout box; `visible` restores underlying `opacity`/`pointerEvents`.
  if ("visibility" in style) {
    const vis = style.visibility;
    delete style.visibility;
    if (vis === "hidden" || vis === "collapse") {
      style.opacity = 0;
      style.pointerEvents = "none";
    }
  }
  // Compose Tailwind v4 `ring-*` slots (`ring:width`, `ring:color`, `ring:inset`, `ring:offset*`) alongside `boxShadow` without leaking internal keys.
  const ringWidth = style["ring:width"];
  const ringColor = style["ring:color"];
  const ringInset = style["ring:inset"];
  const ringOffsetWidth = style["ring:offsetWidth"];
  const ringOffsetColor = style["ring:offsetColor"];
  for (let i = 0; i < RING_KEYS.length; i++) delete style[RING_KEYS[i] as string];
  if (typeof ringWidth === "number" && ringWidth > 0) {
    const insetPrefix = ringInset === "inset" ? "inset " : "";
    const color = typeof ringColor === "string" ? ringColor : "currentColor";
    const layers: string[] = [];
    if (typeof ringOffsetWidth === "number" && ringOffsetWidth > 0) {
      const offsetColor = typeof ringOffsetColor === "string" ? ringOffsetColor : "#ffffff";
      layers.push(`${insetPrefix}0px 0px 0px ${ringOffsetWidth}px ${offsetColor}`);
      layers.push(`${insetPrefix}0px 0px 0px ${ringWidth + ringOffsetWidth}px ${color}`);
    } else {
      layers.push(`${insetPrefix}0px 0px 0px ${ringWidth}px ${color}`);
    }
    if (typeof style.boxShadow === "string" && style.boxShadow !== "") layers.push(style.boxShadow);
    style.boxShadow = layers.join(", ");
  }
  // Compose Tailwind v4 `filter:*` slots (`blur-*`, `grayscale`, `brightness-*`, `drop-shadow-*`, `drop-shadow-<color>`) into React Native's `filter` array.
  const filterEntries: FilterEntry[] = [];
  const dsColorOverride = typeof style["filter:dropShadowColor"] === "string" ? style["filter:dropShadowColor"] : undefined;
  for (let i = 0; i < FILTER_KEYS.length; i++) {
    const key = FILTER_KEYS[i] as string;
    const val = style[key];
    delete style[key];
    if (val === undefined || val === null || key === "filter:dropShadowColor") continue;
    if (key === "filter:dropShadow") {
      const shadows = (Array.isArray(val) ? val : [val]) as DropShadowFilter[];
      for (let j = 0; j < shadows.length; j++) {
        const s = shadows[j] as DropShadowFilter;
        filterEntries.push({
          dropShadow: dsColorOverride !== undefined ? { ...s, color: dsColorOverride } : s,
        });
      }
    } else if (typeof val === "number") {
      filterEntries.push({ [key.slice("filter:".length)]: val } as FilterEntry);
    }
  }
  if (filterEntries.length > 0) {
    style.filter = [...filterEntries, ...(Array.isArray(style.filter) ? (style.filter as FilterEntry[]) : [])];
  }
  // Strip orphan transition settings when no `transitionProperty` is active (or `"none"`) so stray `duration-*`/`ease-*` never boot Reanimated.
  if (style.transitionProperty === undefined || style.transitionProperty === "none") {
    for (let i = 0; i < TRANSITION_KEYS.length; i++) delete style[TRANSITION_KEYS[i] as string];
  } else if ("transitionTimingFunction" in style) {
    style.transitionTimingFunction = hydrateTimingValue(style.transitionTimingFunction);
  }
  // Resolve `@kf:<name>` keyframe references and strip `animation*` when `animationName` is absent or `"none"`.
  if (style.animationName === undefined || style.animationName === "none") {
    for (let i = 0; i < ANIMATION_KEYS.length; i++) delete style[ANIMATION_KEYS[i] as string];
  } else {
    const resolvedName = Array.isArray(style.animationName) ? style.animationName.map(resolveKeyframeRef) : resolveKeyframeRef(style.animationName);
    const allNone = Array.isArray(resolvedName) ? resolvedName.every((n) => n === "none") : resolvedName === "none";
    if (allNone) {
      for (let i = 0; i < ANIMATION_KEYS.length; i++) delete style[ANIMATION_KEYS[i] as string];
    } else {
      style.animationName = resolvedName;
      if ("animationTimingFunction" in style) style.animationTimingFunction = hydrateTimingValue(style.animationTimingFunction);
    }
  }
  // CSS's `translate`, `rotate` and `scale` are properties of their own, applied in that order before `transform`: React Native has the one list.
  const transform: Record<string, string | number>[] = [];
  for (const key of TRANSFORM_KEYS) {
    if (!(key in style)) continue;
    transform.push({ [key.slice(TRANSFORM_PREFIX.length)]: style[key] as string | number });
    delete style[key];
  }
  if (transform.length > 0) style.transform = [...transform, ...(Array.isArray(style.transform) ? (style.transform as typeof transform) : [])];
  // CSS Grid: `grid-cols-2..24` defaults to a wrapping row container; `grid-cols-1` stacks vertically.
  if (typeof style.gridCols === "number") {
    if (style.gridCols >= 2) {
      if (style.flexDirection === undefined) style.flexDirection = "row";
      if (style.flexWrap === undefined) style.flexWrap = "wrap";
    } else {
      if (style.flexDirection === undefined) style.flexDirection = "column";
      if (style.flexWrap === undefined) style.flexWrap = "nowrap";
    }
  }
  return {
    style: Object.keys(style).length > 0 ? style : undefined,
    dynamic: Object.keys(dynamic).length > 0 ? dynamic : undefined,
    relative: Object.keys(relative).length > 0 ? relative : undefined,
    states: undefined,
    statesDynamic: false,
    statesRelative: false,
    attrRules: undefined,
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

function isElementRule(rule: ClassRule): boolean {
  const when = rule.when;
  return when !== undefined && (when.state !== undefined || when.notStates !== undefined || when.attrs !== undefined);
}

function matchesAttrPredicate(
  pred: AttrPredicate,
  effectiveDisabled: boolean,
  attributes: Readonly<Record<string, unknown>>,
  rawProps?: Readonly<Record<string, unknown>>,
): boolean {
  let raw = attributes[pred.name];
  if (raw === undefined && rawProps !== undefined) raw = rawProps[pred.name];
  if (raw === undefined && pred.name === "aria-disabled" && effectiveDisabled) raw = true;
  let matched: boolean;
  if (pred.value === undefined) {
    matched = raw !== undefined && raw !== null && raw !== false;
  } else if (typeof raw === "boolean") {
    matched = (raw ? "true" : "false") === pred.value;
  } else if (typeof raw === "number") {
    matched = String(raw) === pred.value;
  } else if (typeof raw === "string") {
    matched = raw === pred.value;
  } else {
    matched = false;
  }
  return pred.negated ? !matched : matched;
}

function matchesElementRule(
  rule: ClassRule,
  effectiveDisabled: boolean,
  isFocused: boolean,
  isPressed: boolean,
  isFocusWithin: boolean,
  attributes: Readonly<Record<string, unknown>>,
  rawProps?: Readonly<Record<string, unknown>>,
): boolean {
  const when = rule.when;
  if (when === undefined) return true;
  if (when.state !== undefined) {
    if (when.state === "disabled" && !effectiveDisabled) return false;
    if (when.state === "focus" && (effectiveDisabled || !isFocused)) return false;
    if (when.state === "focus-within" && !isFocusWithin) return false;
    if (when.state === "active" && (effectiveDisabled || !isPressed)) return false;
  }
  if (when.notStates !== undefined) {
    for (let i = 0; i < when.notStates.length; i++) {
      const st = when.notStates[i] as InteractiveState;
      if (st === "disabled" && effectiveDisabled) return false;
      if (st === "focus" && !effectiveDisabled && isFocused) return false;
      if (st === "focus-within" && isFocusWithin) return false;
      if (st === "active" && !effectiveDisabled && isPressed) return false;
    }
  }
  if (when.attrs !== undefined) {
    for (let i = 0; i < when.attrs.length; i++) {
      if (!matchesAttrPredicate(when.attrs[i] as AttrPredicate, effectiveDisabled, attributes, rawProps)) return false;
    }
  }
  return true;
}

/** Creates an O(1) bitmask-cached resolver for classes containing own-element `[aria-*]`/`[data-*]`, `:focus-within`, or `:not(...)` rules. */
function makeDynamicSpec(activeRules: readonly ClassRule[], elementStyle: unknown, defer: boolean): DynamicStyleSpec {
  const predRules: ClassRule[] = [];
  let hasActive = false;
  let hasFocus = false;
  let hasFocusWithin = false;
  let hasDataAttr = false;
  for (let i = 0; i < activeRules.length; i++) {
    const rule = activeRules[i] as ClassRule;
    if (!isElementRule(rule)) continue;
    predRules.push(rule);
    const when = rule.when!;
    if (when.state === "active" || when.notStates?.includes("active")) hasActive = true;
    if (when.state === "focus" || when.notStates?.includes("focus")) hasFocus = true;
    if (when.state === "focus-within" || when.notStates?.includes("focus-within")) hasFocusWithin = true;
    if (when.attrs?.some((a) => a.name.startsWith("data-"))) hasDataAttr = true;
  }
  const cache = new Map<number | string, Style>();
  const useMask = predRules.length <= 30;
  return {
    hasActive,
    hasFocus,
    hasFocusWithin,
    hasDataAttr,
    resolve(isDisabled, isFocused, isPressed, isFocusWithin, attributes, rawProps) {
      const ariaDisabled = attributes["aria-disabled"];
      const effectiveDisabled = isDisabled || ariaDisabled === true || ariaDisabled === "true";
      let key: number | string;
      if (useMask) {
        let mask = 0;
        for (let i = 0; i < predRules.length; i++) {
          if (matchesElementRule(predRules[i] as ClassRule, effectiveDisabled, isFocused, isPressed, isFocusWithin, attributes, rawProps)) mask |= 1 << i;
        }
        key = mask;
      } else {
        let bits = "";
        for (let i = 0; i < predRules.length; i++) {
          bits += matchesElementRule(predRules[i] as ClassRule, effectiveDisabled, isFocused, isPressed, isFocusWithin, attributes, rawProps) ? "1" : "0";
        }
        key = bits;
      }
      const cached = cache.get(key);
      if (cached !== undefined) return cached;
      if (cache.size >= MAX_RESOLVED) cache.clear();
      const matched: ClassRule[] = [];
      let pIdx = 0;
      for (let i = 0; i < activeRules.length; i++) {
        const rule = activeRules[i] as ClassRule;
        if (!isElementRule(rule)) {
          matched.push(rule);
        } else {
          const hit = useMask ? ((key as number) & (1 << pIdx)) !== 0 : (key as string)[pIdx] === "1";
          pIdx++;
          if (hit) matched.push(rule);
        }
      }
      const resolved = finish(merge(matched), elementStyle, defer) ?? EMPTY_STYLE;
      cache.set(key, resolved);
      return resolved;
    },
  };
}

/**
 * The variant's style with what only the element or the device knows filled in: the values of the safe area and the window, and the line height and letter
 * spacing that are relative to the font size (the element's own style's, else the classes', else 14). The same object while those are the same.
 */
function finish(variant: Variant, elementStyle: unknown, defer: boolean): Style | undefined {
  // Fast path 1: completely static style with no interactive states or own-element predicates.
  if (variant.dynamic === undefined && variant.relative === undefined && variant.states === undefined && variant.attrRules === undefined) return variant.style;
  if (variant.attrRules !== undefined) {
    let key = defer ? "attr:d" : `attr:f${fontSizeOf(elementStyle) ?? ""}`;
    let deps = 0;
    for (let i = 0; i < variant.attrRules.length; i++) {
      const dyn = variant.attrRules[i]?.dynamic;
      if (dyn === undefined) continue;
      for (const prop in dyn) deps |= dynamicDeps(dyn[prop] as DynamicValue);
    }
    if ((deps & D_WINDOW) !== 0) {
      const sz = windowSize();
      key += `|w${sz.width}x${sz.height}`;
    }
    if ((deps & D_INSET) !== 0) {
      const ar = safeArea();
      key += `|i${ar.top},${ar.right},${ar.bottom},${ar.left}`;
    }
    const known = variant.resolved?.get(key);
    if (known !== undefined) return known;
    const style: Style = variant.style ? { ...variant.style } : {};
    attachDynamicStyle(style, makeDynamicSpec(variant.attrRules, elementStyle, defer));
    variant.resolved ??= new Map();
    if (variant.resolved.size >= MAX_RESOLVED) variant.resolved.clear();
    variant.resolved.set(key, style);
    return style;
  }
  // Fast path 2: lowered HTML (`defer === true`) with no device-dynamic values anywhere, cached in one slot.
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
  // Fast path 3: non-deferred static stateful style (no dynamic or font-relative values in base or states).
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
  // Each source is read once, so a view listens to it once (only subscribing to window or insets when referenced in the dynamic AST).
  let size: { width: number; height: number } | undefined;
  let area: typeof insets | undefined;
  for (const property in variant.dynamic) {
    const value = variant.dynamic[property] as DynamicValue;
    const deps = dynamicDeps(value);
    if ((deps & D_WINDOW) !== 0) size ??= windowSize();
    if ((deps & D_INSET) !== 0) area ??= safeArea();
    values[property] = evalDynamic(value, size, area);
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

function buildVariant(analysis: Analysis, scheme: string, width: number, dir: "ltr" | "rtl", reducedMotion: boolean, currentLang: string): Variant {
  const activeRules = analysis.rules.filter((rule) => applies(rule, scheme, width, dir, reducedMotion, currentLang));
  if ((analysis.flags & A_ATTR) !== 0 && activeRules.some((rule) => rule.when?.attrs !== undefined || rule.when?.notStates !== undefined || rule.when?.state === "focus-within")) {
    const base = merge(activeRules.filter((rule) => !isElementRule(rule)));
    base.attrRules = activeRules;
    return base;
  }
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

function conditionKey(
  conditional: readonly ClassRule[],
  scheme: string,
  width: number,
  dir: "ltr" | "rtl",
  reducedMotion: boolean,
  currentLang: string,
): number | string {
  if (conditional.length <= 30) {
    let mask = 0;
    for (let i = 0; i < conditional.length; i++) mask = (mask << 1) | (applies(conditional[i] as ClassRule, scheme, width, dir, reducedMotion, currentLang) ? 1 : 0);
    return mask;
  }
  let key = "";
  for (let i = 0; i < conditional.length; i++) key += applies(conditional[i] as ClassRule, scheme, width, dir, reducedMotion, currentLang) ? "1" : "0";
  return key;
}

/**
 * The style of a class list (the names separated by spaces, not empty), or `undefined` when none of its classes gives one. `style` is the element's own
 * style, which sets the font size its relative line height is made from. With `defer` the relative values stay in the result, under a `fontRelative` key (see `ClassResolver`).
 * Call it where a template or a `$derived` tracks it: what the rules depend on is read here.
 */
export function resolveClasses(className: string, style?: unknown, defer?: boolean): unknown {
  if (dev()) subscribeTable();
  if (empty && scopedTables.size === 0) {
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
      variant = buildVariant(analysis, scheme, 0, dir, false, "");
      analysis.fast[slot] = variant;
    }
  } else {
    const width = (flags & A_WIDTH) !== 0 ? windowSize().width : 0;
    const motion = (flags & A_MOTION) !== 0 ? readReducedMotion() : false;
    const currentLang = (flags & A_LANG) !== 0 ? appLang.current : "";
    const key = conditionKey(analysis.conditional, scheme, width, dir, motion, currentLang);
    const map = analysis.variants!;
    variant = map.get(key);
    if (variant === undefined) {
      variant = buildVariant(analysis, scheme, width, dir, motion, currentLang);
      map.set(key, variant);
    }
  }
  return finish(variant, style, defer === true);
}
