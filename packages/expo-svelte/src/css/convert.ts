/**
 * Tailwind 4's compiled CSS to a class table: one entry per class, each a list of rules in cascade order, with the conditions
 * (`dark:`, `md:`) kept as data and everything else (`var()`, `calc()`, colors, units) resolved here, at build time.
 *
 * Only a selector that is a single class (with Tailwind's escapes) is a class; `:hover`, `group-*`, `space-x-*` and the like are reported
 * in `unsupported` and left out. The cascade is `order`: layer first (theme < base < components < utilities < unlayered, in the order
 * `@layer` names first appear, `!important` above all of them), then source order. A rule nested in a rule (`@media` inside `.card`)
 * is its own rule after its parent's, and declarations after a nested block come after it.
 */
import { matchesLang } from "../lang.ts";
import { convertColor } from "./color.ts";
import { classifySelector, type Declaration, type Item, parseCss, type SelectorKind } from "./parse.ts";
import { convertDeclaration, emptyResult, isEmptyResult, type Result } from "./properties.ts";
import { splitTop } from "./split.ts";
import { TRANSFORM_KEYS, type AttrPredicate, type ClassCondition, type ClassRule, type ClassTable, type CssVarTable, type CssVarValue, type InteractiveState, type KeyframeBlock, type KeyframeMap, type KeyframePropValue, type StyleValue, type Unsupported } from "./table.ts";
import { evaluate, evaluateLength, substituteVars, type VarLookup } from "./values.ts";

type Scheme = "light" | "dark";
type Cond = ClassCondition;

/** A theme variable's definition on `:root`/`:host`/`.dark`/`:root[lang=...]`: its value, scheme, lang, layer rank, W3C selector specificity, and source order. */
type VarDef = { value: string; scheme?: Scheme; lang?: string; rank: number; spec: number; seq: number };

/** A rule before `order` is assigned. `rank`, `spec` and `seq` sort it; the light and dark twin of a scheme-dependent rule share all three. */
type Pending = { className: string; rank: number; spec: number; seq: number; rule: Omit<ClassRule, "order"> };

/** Why the rules of a block cannot be used: its at-rule (`@media (hover: hover)`, `@supports ...`) and the reason. */
type Blocked = { property: string; reason: string };

type Ctx = { layer: string | null; when: Cond; blocked: Blocked | null; placeholder?: boolean; spec?: number };

// --- At-rule conditions ------------------------------------------------------------------------------------------------------

function mergeLang(a: string, b: string): string | null {
  if (matchesLang(a, b)) return a;
  if (matchesLang(b, a)) return b;
  return null;
}

function mergeAttrs(a: readonly AttrPredicate[] | undefined, b: readonly AttrPredicate[] | undefined): readonly AttrPredicate[] | null | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  const merged: AttrPredicate[] = [...a];
  for (const pred of b) {
    for (const existing of merged) {
      if (existing.name === pred.name && existing.value === pred.value) {
        if (Boolean(existing.negated) !== Boolean(pred.negated)) return null;
      }
    }
    if (!merged.some((e) => e.name === pred.name && e.value === pred.value && Boolean(e.negated) === Boolean(pred.negated))) {
      merged.push(pred);
    }
  }
  return merged;
}

/** Both conditions at once, or null when no width, scheme, direction, motion, lang, attribute or state can satisfy both. */
function combine(a: Cond, b: Cond): Cond | null {
  const out: Cond = { ...a };
  if (b.scheme !== undefined) {
    if (out.scheme !== undefined && out.scheme !== b.scheme) return null;
    out.scheme = b.scheme;
  }
  if (b.platform !== undefined) {
    if (out.platform !== undefined && out.platform !== b.platform) return null;
    out.platform = b.platform;
  }
  if (b.dir !== undefined) {
    if (out.dir !== undefined && out.dir !== b.dir) return null;
    out.dir = b.dir;
  }
  if (b.reducedMotion !== undefined) {
    if (out.reducedMotion !== undefined && out.reducedMotion !== b.reducedMotion) return null;
    out.reducedMotion = b.reducedMotion;
  }
  if (b.lang !== undefined) {
    if (out.lang !== undefined) {
      const merged = mergeLang(out.lang, b.lang);
      if (merged === null) return null;
      out.lang = merged;
    } else {
      out.lang = b.lang;
    }
  }
  if (b.state !== undefined) {
    if (out.state !== undefined && out.state !== b.state) return null;
    out.state = b.state;
  }
  if (b.notStates !== undefined) {
    const merged: InteractiveState[] = out.notStates ? [...out.notStates] : [];
    for (const st of b.notStates) if (!merged.includes(st)) merged.push(st);
    out.notStates = merged;
  }
  if (out.state !== undefined && out.notStates?.includes(out.state)) return null;
  const attrs = mergeAttrs(out.attrs, b.attrs);
  if (attrs === null) return null;
  if (attrs !== undefined) out.attrs = attrs;
  if (b.minWidth !== undefined) out.minWidth = Math.max(out.minWidth ?? 0, b.minWidth);
  if (b.maxWidth !== undefined) out.maxWidth = Math.min(out.maxWidth ?? Number.POSITIVE_INFINITY, b.maxWidth);
  if (out.minWidth !== undefined && out.maxWidth !== undefined && out.minWidth >= out.maxWidth) return null;
  return out;
}

/**
 * `base` narrowed by an `@media` prelude: the combined condition, null when no device/window satisfies both, or why the prelude is not supported.
 * `width >` and `<=` take the same boundary as `>=` and `<` (a pixel off at most), like `min-width` and `max-width`.
 */
function narrow(base: Cond, prelude: string, remPx: number): { when: Cond | null } | { error: string } {
  let when: Cond | null = base;
  const queries = splitTop(prelude.toLowerCase(), ",");
  if (queries.length !== 1) return { error: `media query list ${prelude} is not supported` };
  const text = (queries[0] as string).replace(/^only\s+/, "");
  if (/^not\s/.test(text)) return { error: `@media ${prelude} is not supported` };
  for (const part of text.split(/\s+and\s+/)) {
    const word = part.trim();
    if (word === "all" || word === "screen") continue;
    const feature = /^\((.*)\)$/.exec(word);
    if (!feature) return { error: `media type ${word} is not supported` };
    const next = parseFeature((feature[1] as string).trim(), remPx);
    if ("error" in next) return next;
    when = when === null || next.when === null ? null : combine(when, next.when);
  }
  return { when };
}

function pixels(text: string, remPx: number): number | null {
  const q = evaluate(text, remPx);
  if ("error" in q) return null;
  const dims = Object.keys(q.q).filter((k) => q.q[k] !== 0);
  if (dims.length === 0) return 0;
  return dims.length === 1 && dims[0] === "px" ? (q.q.px as number) : null;
}

function parseFeature(feature: string, remPx: number): { when: Cond | null } | { error: string } {
  const unsupported = { error: `media feature (${feature}) is not supported` };
  const scheme = /^prefers-color-scheme\s*:\s*(dark|light)$/.exec(feature);
  if (scheme) return { when: { scheme: scheme[1] as Scheme } };
  const motion = /^prefers-reduced-motion\s*:\s*(reduce|no-preference)$/.exec(feature);
  if (motion) return { when: { reducedMotion: motion[1] === "reduce" } };
  // Native mobile touch devices are coarse pointers: fold `(pointer: coarse)` to true and prune `(pointer: fine)` / `none` at build time (0 bytes shipped).
  const pointer = /^(?:any-)?pointer\s*:\s*(coarse|fine|none)$/.exec(feature);
  if (pointer) return { when: pointer[1] === "coarse" ? {} : null };
  const platform = /^platform\s*:\s*(ios|android)$/.exec(feature);
  if (platform) return { when: { platform: platform[1] as "ios" | "android" } };
  const legacy = /^(min|max)-width\s*:\s*(.+)$/.exec(feature);
  if (legacy) {
    const px = pixels(legacy[2] as string, remPx);
    if (px === null) return unsupported;
    return { when: legacy[1] === "min" ? { minWidth: px } : { maxWidth: px } };
  }
  // Range syntax: `width >= 48rem`, `48rem <= width`, `48rem <= width < 64rem`.
  const double = /^(.+?)\s*(<=|<)\s*width\s*(<=|<)\s*(.+)$/.exec(feature);
  if (double) {
    const low = pixels(double[1] as string, remPx);
    const high = pixels(double[4] as string, remPx);
    return low === null || high === null ? unsupported : { when: { minWidth: low, maxWidth: high } };
  }
  const feat = /^width\s*(>=|<=|>|<)\s*(.+)$/.exec(feature);
  if (feat) {
    const px = pixels(feat[2] as string, remPx);
    if (px === null) return unsupported;
    return { when: feat[1] === ">=" || feat[1] === ">" ? { minWidth: px } : { maxWidth: px } };
  }
  const reversed = /^(.+?)\s*(>=|<=|>|<)\s*width$/.exec(feature);
  if (reversed) {
    const px = pixels(reversed[1] as string, remPx);
    if (px === null) return unsupported;
    return { when: reversed[2] === "<=" || reversed[2] === "<" ? { minWidth: px } : { maxWidth: px } };
  }
  return unsupported;
}

/** `@supports (color: color-mix(...))` is how Tailwind offers its oklab variants; the converter computes color-mix, so it holds. */
function supportsColorMix(prelude: string): boolean {
  return /^\(\s*color\s*:\s*color-mix\(.*\)\s*\)$/i.test(prelude.trim());
}

/** The rules of the transparent `@supports` blocks inlined: their declarations count as the rule's own, in order. */
function inlineSupports(items: Item[]): Item[] {
  return items.flatMap((item) => (item.kind === "at" && item.name === "supports" && item.body !== null && supportsColorMix(item.prelude) ? inlineSupports(item.body) : [item]));
}

/** At-rules with no class selectors inside: skipped without a word. */
const SILENT_AT_RULES = new Set(["property", "keyframes", "font-face", "import", "charset", "namespace", "page", "counter-style", "font-palette-values", "font-feature-values", "view-transition"]);

/** Tailwind v4 ring & filter custom properties that compose via runtime slots instead of being dropped. */
const COMPOSABLE_CUSTOM_PROPS = new Set(["--tw-ring-color", "--tw-ring-inset", "--tw-ring-offset-width", "--tw-ring-offset-color", "--tw-drop-shadow-color"]);
const COMPOSABLE_AUX_PROPS = new Set(["--tw-ring-offset-shadow", "--tw-drop-shadow", "--tw-drop-shadow-alpha", "--tw-drop-shadow-size"]);

/** Radius style keys that opt into iOS `borderCurve: "continuous"` when `continuousCorners: true` is configured. */
const RADIUS_KEY_RE = /^border.*Radius$/;

// --- The converter -----------------------------------------------------------------------------------------------------------

class Converter {
  private readonly layers = new Map<string, number>();
  private readonly themeVars = new Map<string, VarDef[]>();
  private readonly propertyDefaults = new Map<string, string>();
  private readonly rawKeyframes = new Map<string, Item[]>();
  private readonly keyframes = new Map<string, KeyframeMap>();
  private readonly fontRanges = new Map<string, string>();
  private readonly pending: Pending[] = [];
  private readonly unsupported: Unsupported[] = [];
  private readonly seen = new Set<string>();
  private seq = 0;

  private readonly remPx: number;
  private readonly continuousCorners: boolean;
  private readonly skipVars: boolean;

  constructor(remPx: number, continuousCorners = false, skipVars = false) {
    this.remPx = remPx;
    this.continuousCorners = continuousCorners;
    this.skipVars = skipVars;
  }

  run(css: string, prefixCss?: string): { table: ClassTable; unsupported: Unsupported[] } {
    if (prefixCss) {
      const prefixItems = parseCss(prefixCss);
      this.registerLayers(prefixItems, null);
      this.collect(prefixItems, { layer: null, when: {}, blocked: null });
    }
    const items = parseCss(css);
    this.registerLayers(items, null);
    this.collect(items, { layer: null, when: {}, blocked: null });
    this.buildKeyframes();
    this.emit(items, { layer: null, when: {}, blocked: null });
    return { table: this.table(), unsupported: this.unsupported };
  }

  // Layers: ranked by the first time a name appears, in a statement or a block.
  private registerLayers(items: Item[], parent: string | null): void {
    for (const item of items) {
      if (item.kind === "at" && item.name === "layer") {
        const names = splitTop(item.prelude, ",").filter((name) => name !== "");
        for (const name of names) {
          const qualified = parent === null ? name : `${parent}.${name}`;
          if (!this.layers.has(qualified)) this.layers.set(qualified, this.layers.size);
          if (item.body !== null && names.length === 1) this.registerLayers(item.body, qualified);
        }
      } else if (item.kind === "at" && item.body !== null) this.registerLayers(item.body, parent);
      else if (item.kind === "rule") this.registerLayers(item.body, parent);
    }
  }

  private rank(layer: string | null, important: boolean): number {
    if (important) return this.layers.size + 1;
    return layer === null ? this.layers.size : (this.layers.get(layer) ?? this.layers.size);
  }

  /** The layer a `@layer` block puts its rules in (an anonymous block stays in the layer around it). */
  private qualify(layer: string | null, prelude: string): string | null {
    if (prelude === "") return layer;
    return layer === null ? prelude : `${layer}.${prelude}`;
  }

  // --- Pass 1: variables ---------------------------------------------------------------------------------------------------

  /** Theme variables (`:root`, `:host`), `@property` initial values and the `@layer properties` defaults. */
  private collect(items: Item[], ctx: Ctx): void {
    for (const item of items) {
      if (item.kind === "at") {
        if (item.name === "layer" && item.body !== null) this.collect(item.body, { ...ctx, layer: this.qualify(ctx.layer, item.prelude) });
        else if (item.name === "property") this.collectProperty(item);
        else if (item.name === "theme" && item.body !== null) {
          // Tailwind has compiled these to `:root`, except in the app's CSS file that component styles are read with.
          this.collectRule(":root", item.body, ctx);
          this.collect(item.body, ctx);
        }
        else if (item.name === "keyframes" && item.body !== null) this.collectKeyframes(item);
        else if (item.name === "font-face" && item.body !== null) this.collectFontFace(item.body);
        else if (item.name === "media" && item.body !== null) {
          const media = narrow(ctx.when, item.prelude, this.remPx);
          if (!("error" in media) && media.when !== null) this.collect(item.body, { ...ctx, when: media.when });
        } else if (item.name === "supports" && item.body !== null) {
          // The `properties` layer's defaults sit in a `@supports` for old browsers; they are the defaults either way.
          if (supportsColorMix(item.prelude) || ctx.layer === "properties") this.collect(item.body, ctx);
        }
      } else if (item.kind === "rule") this.collectRule(item.selector, item.body, ctx);
    }
  }

  private collectKeyframes(item: Extract<Item, { kind: "at" }>): void {
    const name = item.prelude.trim().replace(/^["']|["']$/g, "");
    if (name !== "" && item.body !== null) this.rawKeyframes.set(name, item.body);
  }

  private collectFontFace(body: Item[]): void {
    let family: string | undefined;
    let range: string | undefined;
    for (const item of body) {
      if (item.kind !== "decl") continue;
      if (item.property === "font-family") family = item.value.trim().replace(/^["']|["']$/g, "").trim();
      else if (item.property === "unicode-range") range = item.value.trim();
    }
    if (family && range) {
      const prev = this.fontRanges.get(family);
      this.fontRanges.set(family, prev ? `${prev}, ${range}` : range);
    }
  }

  private buildKeyframes(): void {
    const lookup: VarLookup = (name) => {
      const defs = this.themeVars.get(name);
      if (defs !== undefined) {
        const applicable = defs.filter((def) => (def.scheme === undefined || def.scheme === "light") && def.lang === undefined);
        const best = applicable.reduce<VarDef | undefined>(
          (a, b) => (a === undefined || b.rank > a.rank || (b.rank === a.rank && (b.spec > a.spec || (b.spec === a.spec && b.seq > a.seq))) ? b : a),
          undefined,
        );
        if (best !== undefined) return { value: best.value, source: "theme" };
      }
      const fallback = this.propertyDefaults.get(name);
      return fallback === undefined ? undefined : { value: fallback, source: "default" };
    };
    const transformPrefix = "transform:";
    for (const [name, body] of this.rawKeyframes) {
      const map: KeyframeMap = {};
      for (const item of inlineSupports(body)) {
        if (item.kind !== "rule") continue;
        const stops: string[] = [];
        for (const rawStop of splitTop(item.selector, ",")) {
          const lower = rawStop.trim().toLowerCase();
          if (lower === "from") stops.push("0%");
          else if (lower === "to") stops.push("100%");
          else if (/^\d+(?:\.\d+)?%$/.test(lower)) stops.push(lower);
        }
        if (stops.length === 0) continue;
        const result = emptyResult();
        for (const decl of inlineSupports(item.body)) {
          if (decl.kind !== "decl" || decl.property.startsWith("--")) continue;
          convertDeclaration(decl.property, decl.value, { remPx: this.remPx, lookup, inKeyframe: true }, result, () => {});
        }
        const transformParts: Record<string, string | number>[] = [];
        for (const key of TRANSFORM_KEYS) {
          if (!(key in result.style)) continue;
          const val = result.style[key];
          if (val !== null && val !== undefined) transformParts.push({ [key.slice(transformPrefix.length)]: val as string | number });
          delete result.style[key];
        }
        if (transformParts.length > 0) {
          const existing = Array.isArray(result.style.transform) ? (result.style.transform as Record<string, string | number>[]) : [];
          result.style.transform = [...transformParts, ...existing];
        }
        if ("visibility" in result.style) {
          const vis = result.style.visibility;
          delete result.style.visibility;
          if (vis === "hidden" || vis === "collapse") result.style.opacity = 0;
        }
        const block: KeyframeBlock = {};
        for (const [key, val] of Object.entries(result.style)) {
          if (val !== null && val !== undefined) block[key] = val as KeyframePropValue;
        }
        if (Object.keys(block).length === 0) continue;
        for (const stop of stops) map[stop] = { ...map[stop], ...block };
      }
      if (Object.keys(map).length > 0) this.keyframes.set(name, map);
    }
  }

  private collectProperty(item: Extract<Item, { kind: "at" }>): void {
    const initial = item.body?.find((i): i is Declaration => i.kind === "decl" && i.property === "initial-value");
    if (initial !== undefined) this.propertyDefaults.set(item.prelude.trim(), initial.value);
  }

  private collectRule(selector: string, body: Item[], ctx: Ctx): void {
    const parts = splitTop(selector, ",").map((part) => classifySelector(part));
    if (ctx.layer === "properties") {
      for (const decl of inlineSupports(body)) {
        if (decl.kind !== "decl" || !decl.property.startsWith("--")) continue;
        // `initial` is the guaranteed-invalid value: the default is that there is none.
        if (decl.value.trim() === "initial") this.propertyDefaults.delete(decl.property);
        else this.propertyDefaults.set(decl.property, decl.value);
      }
      return;
    }
    const roots = parts.filter((part): part is Extract<SelectorKind, { kind: "root" }> => part.kind === "root");
    if (roots.length === 0) return;
    // Keep the highest specificity per (scheme, lang) pair in a selector list (e.g. `:root, :host { ... }` -> max spec once).
    const byKey = new Map<string, { scheme?: Scheme; lang?: string; spec: number }>();
    for (const root of roots) {
      const key = `${root.scheme ?? ""}\u0000${root.lang ?? ""}`;
      const prev = byKey.get(key);
      if (prev === undefined || root.spec > prev.spec) byKey.set(key, { scheme: root.scheme, lang: root.lang, spec: root.spec });
    }
    for (const { scheme, lang, spec } of byKey.values()) {
      const extra: Cond = { ...(scheme !== undefined ? { scheme } : {}), ...(lang !== undefined ? { lang } : {}) };
      const nextWhen = Object.keys(extra).length > 0 ? combine(ctx.when, extra) : ctx.when;
      if (nextWhen !== null) this.collectRootBody(body, { ...ctx, when: nextWhen, spec });
    }
  }

  private collectRootBody(body: Item[], ctx: Ctx): void {
    for (const item of inlineSupports(body)) {
      if (item.kind === "decl") {
        if (!item.property.startsWith("--")) continue;
        // Scheme and language conditions can scope root variables; width/platform-dependent variables are not expressible.
        if (ctx.when.minWidth !== undefined || ctx.when.maxWidth !== undefined || ctx.when.platform !== undefined || ctx.when.reducedMotion !== undefined) continue;
        const defs = this.themeVars.get(item.property) ?? [];
        defs.push({
          value: item.value,
          ...(ctx.when.scheme !== undefined ? { scheme: ctx.when.scheme } : {}),
          ...(ctx.when.lang !== undefined ? { lang: ctx.when.lang } : {}),
          rank: this.rank(ctx.layer, item.important),
          spec: ctx.spec ?? 10,
          seq: this.seq++,
        });
        this.themeVars.set(item.property, defs);
      } else if (item.kind === "at" && item.name === "media" && item.body !== null) {
        const media = narrow(ctx.when, item.prelude, this.remPx);
        if (!("error" in media) && media.when !== null) this.collectRootBody(item.body, { ...ctx, when: media.when });
      }
    }
  }

  // --- Pass 2: classes -----------------------------------------------------------------------------------------------------

  private emit(items: Item[], ctx: Ctx): void {
    for (const item of items) {
      if (item.kind === "decl") continue;
      if (item.kind === "rule") this.emitRule(item.selector, item.body, ctx);
      else if (item.body === null || SILENT_AT_RULES.has(item.name)) continue;
      else if (item.name === "layer") this.emit(item.body, { ...ctx, layer: this.qualify(ctx.layer, item.prelude) });
      else if (item.name === "media") {
        const media = narrow(ctx.when, item.prelude, this.remPx);
        if ("error" in media) this.emit(item.body, { ...ctx, blocked: ctx.blocked ?? { property: "@media", reason: media.error } });
        else if (media.when !== null) this.emit(item.body, { ...ctx, when: media.when });
      } else if (item.name === "supports") {
        if (supportsColorMix(item.prelude)) this.emit(item.body, ctx);
        else this.emit(item.body, { ...ctx, blocked: ctx.blocked ?? { property: "@supports", reason: `@supports ${item.prelude} is not supported` } });
      } else this.emit(item.body, { ...ctx, blocked: ctx.blocked ?? { property: `@${item.name}`, reason: `@${item.name} is not supported` } });
    }
  }

  private report(className: string, property: string, reason: string): void {
    const key = `${className}\u0000${property}\u0000${reason}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.unsupported.push({ className, property, reason });
  }

  /** What to say about a selector the table cannot hold; element selectors in Tailwind's own layers are not classes and not worth a word. */
  private reportSelector(sel: Extract<SelectorKind, { kind: "unsupported" }>, part: string, ctx: Ctx): void {
    if (sel.className === null) {
      if (ctx.layer === "theme" || ctx.layer === "base" || ctx.layer === "properties") return;
      this.report(part.trim(), "selector", sel.reason);
      return;
    }
    this.report(sel.className, "selector", sel.reason);
  }

  private emitRule(selector: string, body: Item[], ctx: Ctx): void {
    for (const part of splitTop(selector, ",")) {
      const sel = classifySelector(part);
      if (sel.kind === "root") continue;
      if (sel.kind === "unsupported") this.reportSelector(sel, part, ctx);
      else if (ctx.blocked !== null) this.report(sel.className, ctx.blocked.property, ctx.blocked.reason);
      else {
        const nextWhen = sel.when ? combine(ctx.when, sel.when) : ctx.when;
        if (nextWhen === null) continue;
        this.emitBody(sel.className, part.trim(), body, { ...ctx, when: nextWhen, spec: sel.spec, placeholder: ctx.placeholder || sel.placeholder }, new Map());
      }
    }
  }

  /** The rules of one class from a rule body: its declarations in runs, a nested block ending the run before it. */
  private emitBody(className: string, selector: string, body: Item[], ctx: Ctx, inherited: Map<string, string>): void {
    const items = inlineSupports(body);
    // The rule's own custom properties, wherever they are in the body, are what its declarations and nested blocks see.
    const own = new Map(inherited);
    for (const item of items) if (item.kind === "decl" && item.property.startsWith("--")) own.set(item.property, item.value);
    // A class that only sets custom properties (`shadow-sky-500`, `from-red-500`) works through another class's declaration,
    // which a table cannot compose, except composable Tailwind v4 modifier properties (`COMPOSABLE_CUSTOM_PROPS`: `ring-*`
    // and `--tw-drop-shadow-color`), which map directly onto composable slots resolved at runtime.
    if (items.length > 0 && items.every((item) => item.kind === "decl" && item.property.startsWith("--"))) {
      const composableByProp = new Map<string, Declaration>();
      const otherProps = new Set<string>();
      for (const item of items) {
        const decl = item as Declaration;
        if (COMPOSABLE_CUSTOM_PROPS.has(decl.property)) composableByProp.set(decl.property, decl);
        else if (!COMPOSABLE_AUX_PROPS.has(decl.property)) otherProps.add(decl.property);
      }
      if (composableByProp.size > 0) {
        this.emitDeclarations(className, [...composableByProp.values()], ctx, own);
        if (otherProps.size > 0) {
          this.report(className, [...otherProps].join(", "), "sets only custom properties, which another class's declaration would read; a class table does not compose classes");
        }
        return;
      }
      this.report(className, [...new Set(items.map((item) => (item as Declaration).property))].join(", "), "sets only custom properties, which another class's declaration would read; a class table does not compose classes");
    }
    let run: Declaration[] = [];
    const flush = () => {
      if (run.length > 0) this.emitDeclarations(className, run, ctx, own);
      run = [];
    };
    for (const item of items) {
      if (item.kind === "decl") {
        if (!item.property.startsWith("--")) run.push(item);
        continue;
      }
      flush();
      this.emitNested(className, selector, item, ctx, own);
    }
    flush();
  }

  private emitNested(className: string, selector: string, item: Exclude<Item, Declaration>, ctx: Ctx, own: Map<string, string>): void {
    if (item.kind === "rule") {
      for (const part of splitTop(item.selector, ",")) {
        const full = part.includes("&") ? part.replaceAll("&", selector) : `${selector} ${part}`;
        const sel = classifySelector(full);
        if (sel.kind === "class") {
          const nextWhen = sel.when ? combine(ctx.when, sel.when) : ctx.when;
          if (nextWhen !== null) this.emitBody(sel.className, full.trim(), item.body, { ...ctx, when: nextWhen, spec: sel.spec, placeholder: ctx.placeholder || sel.placeholder }, own);
        } else if (sel.kind === "unsupported") this.report(sel.className ?? className, "selector", sel.reason);
      }
      return;
    }
    if (item.body === null || SILENT_AT_RULES.has(item.name)) return;
    if (item.name === "layer") this.emitBody(className, selector, item.body, ctx, own);
    else if (item.name === "media") {
      const media = narrow(ctx.when, item.prelude, this.remPx);
      if ("error" in media) this.report(className, "@media", media.error);
      else if (media.when !== null) this.emitBody(className, selector, item.body, { ...ctx, when: media.when }, own);
    } else this.report(className, `@${item.name}`, `@${item.name} ${item.prelude} is not supported`);
  }

  /** Converts one run of declarations (normal ones, then the `!important` ones above every layer) into rules, once per scheme/lang combination the values depend on. */
  private emitDeclarations(className: string, decls: Declaration[], ctx: Ctx, own: Map<string, string>): void {
    for (const important of [false, true]) {
      const group = decls.filter((decl) => decl.important === important);
      if (group.length === 0) continue;
      const seq = this.seq++;
      const rank = this.rank(ctx.layer, important);
      const results = this.resultsFor(className, group, ctx.when.scheme, ctx.when.lang, own, ctx.placeholder === true);
      for (const { scheme, lang, specBoost, result } of results) {
        if (isEmptyResult(result)) continue;
        const when: Cond = {
          ...ctx.when,
          ...(scheme !== undefined ? { scheme } : {}),
          ...(lang !== undefined ? { lang } : {}),
        };
        const rule: Omit<ClassRule, "order"> = { ...(Object.keys(when).length > 0 ? { when } : {}), style: result.style };
        if (Object.keys(result.dynamic).length > 0) rule.dynamic = result.dynamic;
        if (Object.keys(result.fontRelative).length > 0) rule.fontRelative = result.fontRelative;
        this.pending.push({ className, rank, spec: (ctx.spec ?? 10) + (specBoost ?? 0), seq, rule });
      }
    }
  }

  /**
   * The declarations' style under each `(scheme, lang)` they could apply in: one result when no variable they read varies by scheme or lang,
   * otherwise only the distinct variants whose resolved style actually differs from the base.
   */
  private resultsFor(
    className: string,
    decls: Declaration[],
    ctxScheme: Scheme | undefined,
    ctxLang: string | undefined,
    own: Map<string, string>,
    placeholder: boolean,
  ): { scheme?: Scheme; lang?: string; specBoost?: number; result: Result }[] {
    const baseScheme: Scheme = ctxScheme ?? "light";
    const base = this.evaluateDecls(className, decls, baseScheme, ctxLang, own, placeholder);
    const langs = ctxLang !== undefined ? [] : [...base.referencedLangs].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
    const branchesScheme = ctxScheme === undefined && base.dependsOnScheme;
    if (!branchesScheme && langs.length === 0) return [{ result: base.result }];

    const out: { scheme?: Scheme; lang?: string; specBoost?: number; result: Result }[] = [];
    const baseLightJson = JSON.stringify(base.result);
    let baseDarkJson = baseLightJson;

    if (branchesScheme) {
      const dark = this.evaluateDecls(className, decls, "dark", ctxLang, own, placeholder);
      baseDarkJson = JSON.stringify(dark.result);
      if (baseDarkJson === baseLightJson) {
        out.push({ result: base.result });
      } else {
        out.push({ scheme: "light", result: base.result });
        out.push({ scheme: "dark", result: dark.result });
      }
    } else {
      out.push({ result: base.result });
    }

    // Per-lang overrides get a specificity boost (+10, and +20 for subtag overrides like `ar-sa`) so they sort strictly after the base rule.
    for (const tag of langs) {
      const boost = tag.includes("-") ? 20 : 10;
      const langLight = this.evaluateDecls(className, decls, baseScheme, tag, own, placeholder);
      const langLightJson = JSON.stringify(langLight.result);
      if (branchesScheme || (ctxScheme === undefined && langLight.dependsOnScheme)) {
        const langDark = this.evaluateDecls(className, decls, "dark", tag, own, placeholder);
        const langDarkJson = JSON.stringify(langDark.result);
        if (langLightJson === langDarkJson) {
          if (langLightJson !== baseLightJson || langDarkJson !== baseDarkJson) out.push({ lang: tag, specBoost: boost, result: langLight.result });
        } else {
          if (langLightJson !== baseLightJson) out.push({ scheme: "light", lang: tag, specBoost: boost, result: langLight.result });
          if (langDarkJson !== baseDarkJson) out.push({ scheme: "dark", lang: tag, specBoost: boost, result: langDark.result });
        }
      } else if (langLightJson !== baseLightJson) {
        out.push({ lang: tag, specBoost: boost, result: langLight.result });
      }
    }
    return out;
  }

  private evaluateDecls(
    className: string,
    decls: Declaration[],
    scheme: Scheme,
    lang: string | undefined,
    own: Map<string, string>,
    placeholder: boolean,
  ): { result: Result; dependsOnScheme: boolean; referencedLangs: Set<string> } {
    let dependsOnScheme = false;
    const referencedLangs = new Set<string>();
    const lookup: VarLookup = (name) => {
      const mine = own.get(name);
      if (mine !== undefined) return mine.trim() === "initial" ? undefined : { value: mine, source: "own" };
      const defs = this.themeVars.get(name);
      if (defs !== undefined) {
        for (const def of defs) {
          if (def.scheme !== undefined) dependsOnScheme = true;
          if (def.lang !== undefined) referencedLangs.add(def.lang);
        }
        const applicable = defs.filter(
          (def) => (def.scheme === undefined || def.scheme === scheme) && (def.lang === undefined || (lang !== undefined && matchesLang(lang, def.lang))),
        );
        const best = applicable.reduce<VarDef | undefined>(
          (a, b) => (a === undefined || b.rank > a.rank || (b.rank === a.rank && (b.spec > a.spec || (b.spec === a.spec && b.seq > a.seq))) ? b : a),
          undefined,
        );
        if (best !== undefined) return { value: best.value, source: "theme" };
      }
      const fallback = this.propertyDefaults.get(name);
      return fallback === undefined ? undefined : { value: fallback, source: "default" };
    };
    const result = emptyResult();
    const hasKeyframe = (name: string) => this.keyframes.has(name);
    for (const decl of decls) {
      if (placeholder) {
        if (decl.property === "color") convertDeclaration("placeholder-text-color", decl.value, { remPx: this.remPx, lookup, hasKeyframe }, result, (property, reason) => this.report(className, property, reason));
        else this.report(className, decl.property, `::placeholder only supports color on native (not ${decl.property})`);
      } else {
        convertDeclaration(decl.property, decl.value, { remPx: this.remPx, lookup, hasKeyframe }, result, (property, reason) => this.report(className, property, reason));
      }
    }
    if (this.continuousCorners && result.style.borderCurve === undefined) {
      for (const [key, val] of Object.entries(result.style)) {
        if (RADIUS_KEY_RE.test(key) && val !== null && val !== 0 && val !== "0%") {
          result.style.borderCurve = "continuous";
          break;
        }
      }
    }
    return { result, dependsOnScheme, referencedLangs };
  }

  private parseVarValue(text: string): CssVarValue | undefined {
    const trimmed = text.trim();
    if (trimmed === "" || /^(?:inherit|initial|unset|revert|revert-layer)$/i.test(trimmed)) return undefined;
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return Number(trimmed);
    const color = convertColor(trimmed);
    if ("color" in color) return color.color;
    const len = evaluateLength(trimmed, this.remPx, { percent: false });
    if ("value" in len) return len.value;
    if ("dynamic" in len) return len.dynamic;
    return trimmed;
  }

  private resolveThemeVar(name: string, scheme: Scheme, lang: string | undefined): { value: CssVarValue | undefined; dependsOnScheme: boolean; referencedLangs: Set<string> } {
    let dependsOnScheme = false;
    const referencedLangs = new Set<string>();
    const lookup: VarLookup = (varName) => {
      const defs = this.themeVars.get(varName);
      if (defs !== undefined) {
        for (const def of defs) {
          if (def.scheme !== undefined) dependsOnScheme = true;
          if (def.lang !== undefined) referencedLangs.add(def.lang);
        }
        const applicable = defs.filter(
          (def) => (def.scheme === undefined || def.scheme === scheme) && (def.lang === undefined || (lang !== undefined && matchesLang(lang, def.lang))),
        );
        const best = applicable.reduce<VarDef | undefined>(
          (a, b) => (a === undefined || b.rank > a.rank || (b.rank === a.rank && (b.spec > a.spec || (b.spec === a.spec && b.seq > a.seq))) ? b : a),
          undefined,
        );
        if (best !== undefined) return { value: best.value, source: "theme" };
      }
      const fallback = this.propertyDefaults.get(varName);
      return fallback === undefined ? undefined : { value: fallback, source: "default" };
    };
    const root = lookup(name);
    if (root === undefined) return { value: undefined, dependsOnScheme, referencedLangs };
    const sub = substituteVars(root.value, lookup);
    if ("error" in sub) return { value: undefined, dependsOnScheme, referencedLangs };
    return { value: this.parseVarValue(sub.text), dependsOnScheme, referencedLangs };
  }

  private buildVars(): CssVarTable | undefined {
    const light: Record<string, CssVarValue> = {};
    const dark: Record<string, CssVarValue> = {};
    const langMap: Record<string, { light?: Record<string, CssVarValue>; dark?: Record<string, CssVarValue> }> = {};
    for (const name of [...this.themeVars.keys()].sort()) {
      if (name.startsWith("--tw-")) continue;
      const baseLight = this.resolveThemeVar(name, "light", undefined);
      const baseLightJson = JSON.stringify(baseLight.value);
      if (baseLight.value !== undefined) light[name] = baseLight.value;
      let baseDarkVal = baseLight.value;
      let baseDarkJson = baseLightJson;
      if (baseLight.dependsOnScheme) {
        const baseDark = this.resolveThemeVar(name, "dark", undefined);
        const json = JSON.stringify(baseDark.value);
        if (baseDark.value !== undefined && json !== baseLightJson) {
          dark[name] = baseDark.value;
          baseDarkVal = baseDark.value;
          baseDarkJson = json;
        }
      }
      const langs = [...baseLight.referencedLangs].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
      for (const tag of langs) {
        const langLight = this.resolveThemeVar(name, "light", tag);
        const langLightJson = JSON.stringify(langLight.value);
        if (langLight.value !== undefined && langLightJson !== baseLightJson) {
          const entry = (langMap[tag] ??= {});
          (entry.light ??= {})[name] = langLight.value;
        }
        if (baseLight.dependsOnScheme || langLight.dependsOnScheme) {
          const langDark = this.resolveThemeVar(name, "dark", tag);
          const langDarkJson = JSON.stringify(langDark.value);
          if (langDark.value !== undefined && langDarkJson !== baseDarkJson && langDarkJson !== langLightJson) {
            const entry = (langMap[tag] ??= {});
            (entry.dark ??= {})[name] = langDark.value;
          } else if (baseDarkVal !== undefined && langLight.value !== undefined && langLightJson !== baseLightJson && langDark.value !== undefined && langDarkJson === baseDarkJson) {
            const entry = (langMap[tag] ??= {});
            (entry.dark ??= {})[name] = langDark.value;
          }
        }
      }
    }
    const hasLight = Object.keys(light).length > 0;
    const hasDark = Object.keys(dark).length > 0;
    const hasLang = Object.keys(langMap).length > 0;
    if (!hasLight && !hasDark && !hasLang) return undefined;
    return {
      light,
      ...(hasDark ? { dark } : {}),
      ...(hasLang ? { lang: langMap } : {}),
    };
  }

  // --- Output --------------------------------------------------------------------------------------------------------------

  /** Orders the rules by layer, W3C specificity, then source (the light and dark twins of one rule share a place), and groups them by class. */
  private table(): ClassTable {
    const sorted = [...this.pending].sort((a, b) => a.rank - b.rank || a.spec - b.spec || a.seq - b.seq);
    const classes = new Map<string, ClassRule[]>();
    const referencedKeyframes = new Set<string>();
    const recordKf = (val: StyleValue | null | undefined) => {
      if (typeof val === "string" && val.startsWith("@kf:")) referencedKeyframes.add(val.slice(4));
      else if (Array.isArray(val)) {
        for (const item of val) if (typeof item === "string" && item.startsWith("@kf:")) referencedKeyframes.add(item.slice(4));
      }
    };
    let order = 0;
    let last = "";
    for (const { className, rank, spec, seq, rule } of sorted) {
      const key = `${rank}:${spec}:${seq}`;
      if (key !== last) order++;
      last = key;
      recordKf(rule.style.animationName);
      const rules = classes.get(className) ?? [];
      rules.push({ order, ...rule });
      classes.set(className, rules);
    }
    const keyframes: Record<string, KeyframeMap> = {};
    for (const name of [...referencedKeyframes].sort()) {
      const map = this.keyframes.get(name);
      if (map !== undefined) keyframes[name] = map;
    }
    const vars = this.skipVars ? undefined : this.buildVars();
    const fontRanges = this.fontRanges.size > 0 ? Object.fromEntries([...this.fontRanges.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : undefined;
    return {
      version: 1,
      classes: Object.fromEntries(classes),
      ...(Object.keys(keyframes).length > 0 ? { keyframes } : {}),
      ...(vars !== undefined ? { vars } : {}),
      ...(fontRanges !== undefined ? { fontRanges } : {}),
    };
  }
}

/**
 * Converts Tailwind 4's compiled CSS (and any CSS written next to it) into a class table. `remPx` is what `1rem` is in dp.
 * `unsupported` lists what was left out: classes with a pseudo-class or a combinator in their selector, at-rules and properties
 * with no React Native counterpart, values that cannot be resolved.
 */
export function convertCss(
  css: string,
  options: { remPx?: number; continuousCorners?: boolean; prefixCss?: string; skipVars?: boolean } = {},
): { table: ClassTable; unsupported: Unsupported[] } {
  return new Converter(options.remPx ?? 16, options.continuousCorners === true, options.skipVars === true).run(css, options.prefixCss);
}
