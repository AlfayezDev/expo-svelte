/**
 * Compiles scoped Svelte `<style>` blocks for native (`#163`):
 *
 * - Strips `:global(...)` wrappers on ancestor/root selectors (e.g. `:global(.dark) .card`) and normalizes bare HTML element
 *   selectors (`button`, `p`, `div:active`) to synthetic scoped classes (`__el_button`) so they run through `convertCss()`.
 * - Shares `:root` / `.dark` / `@theme` / `@keyframes` definitions from the app's global CSS via `prefixCss`.
 * - Splits compiled scoped classes into:
 *   1. `staticStyles`: unconditional single-pass static styles const-hoisted directly in the component module (zero runtime lookup,
 *      zero `registerScopedTable` call, 100% tree-shakeable).
 *   2. `dynamicTable`: conditional/stateful/dynamic/animated rules registered once per module via `registerScopedTable(scopeId, ...)`.
 * - Reports unsupported web-only rules (`:hover`, `grid`, `cursor`, combinators) as dev warnings without failing the build.
 */
import { convertCss } from "./convert.ts";
import { splitTop } from "./parse.ts";
import { RING_KEYS, TRANSFORM_KEYS, type ClassRule, type ClassTable, type KeyframeMap, type StyleValue, type Unsupported } from "./table.ts";

export type ScopedStyleResult = {
  scopeId: string;
  /** Unconditional static styles (pre-composed, const-hoisted in `<script module>`). */
  staticStyles: Record<string, Record<string, unknown>>;
  /** Conditional/stateful/dynamic rules requiring `registerScopedTable(scopeId, ...)`, or `undefined` if none. */
  dynamicTable: ClassTable | undefined;
  /** HTML element tag names styled directly by bare element selectors in `<style>` (e.g. `"button"` -> `"__el_button"`). */
  elementClasses: Record<string, string>;
  /** All class names declared in `<style>` (both static and dynamic, excluding synthetic `__el_*`). */
  classNames: ReadonlySet<string>;
  /** Web-only / unsupported diagnostics reported as dev warnings. */
  unsupported: Unsupported[];
  /** True when the `<style>` source contains `var(--...)` (so HMR recompiles the component if the global CSS changes). */
  usesVars: boolean;
};

/** FNV-1a 32-bit hash encoded as short deterministic base36 scope id (`s1a2b3c`). */
export function scopeHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `s${(h >>> 0).toString(36)}`;
}

const ELEMENT_TAG_PREFIX_RE = /^([a-z][a-z0-9]*)((?::(?:active|disabled|focus|focus-visible|placeholder|dir\([^)]*\)|lang\([^)]*\)|not\([^)]*\))|\[[^\]]+\])*)$/i;
const SPECIAL_RUNTIME_KEYS = new Set<string>([
  "visibility",
  "fontFamily",
  "transitionProperty",
  "transitionDuration",
  "transitionTimingFunction",
  "transitionDelay",
  "transitionBehavior",
  "animationName",
  "animationDuration",
  "animationDelay",
  "animationTimingFunction",
  "animationIterationCount",
  "animationDirection",
  "animationFillMode",
  "animationPlayState",
  ...RING_KEYS,
]);
const TRANSFORM_PREFIX = "transform:";

/**
 * Unwraps Svelte `:global(...)` around ancestor/root/class selectors and rewrites bare HTML element selectors
 * (e.g. `button`, `p:active`, `.dark button`) to synthetic `.__el_<tag>` class selectors before `convertCss()`.
 */
function preprocessScopedCss(rawCss: string, elementTags: Set<string>): string {
  // Unwrap `:global(...)` wrappers (non-nested) cleanly so `:global(.dark) .card` -> `.dark .card` and `:global(:root[lang="ar"]) .card` -> `:root[lang="ar"] .card`.
  const css = rawCss.replace(/:global\(\s*([^()]+(?:\([^()]*\)[^()]*)*)\s*\)/g, "$1");

  // Rewrite bare HTML tag selectors at rule headers (outside `@` at-rules and declaration blocks).
  // Walk top-level + nested rule selectors safely while skipping strings & comments.
  let out = "";
  let i = 0;
  const len = css.length;
  const skipComment = () => {
    const start = i;
    i += 2;
    while (i + 1 < len && !(css[i] === "*" && css[i + 1] === "/")) i++;
    i = Math.min(len, i + 2);
    return css.slice(start, i);
  };
  const skipString = () => {
    const start = i;
    const q = css[i]!;
    i++;
    while (i < len) {
      if (css[i] === "\\") i += 2;
      else if (css[i] === q) { i++; break; }
      else i++;
    }
    return css.slice(start, i);
  };

  const rewriteSelectorList = (rawSel: string): string => {
    return splitTop(rawSel, ",")
      .map((part) => {
        const trimmed = part.trim();
        if (trimmed === "" || trimmed.startsWith(":root") || trimmed.startsWith(":host") || trimmed.startsWith("html") || trimmed.startsWith("from") || trimmed.startsWith("to") || /^\d/.test(trimmed)) {
          return part;
        }
        // Check trailing simple selector after optional ancestor prefix (e.g. `.dark button:active` or bare `button:active`).
        const ancestorMatch = /^((?:\.(?:dark|light)|\[(?:dir|data-theme|lang)[^\]]*\]|:root(?:\.(?:dark|light)|\[[^\]]*\])*|:lang\([^)]+\))\s+)(.+)$/i.exec(trimmed);
        const prefix = ancestorMatch ? (ancestorMatch[1] as string) : "";
        const target = ancestorMatch ? (ancestorMatch[2] as string).trim() : trimmed;
        if (target.startsWith(".") || target.startsWith(":") || target.startsWith("[") || target.startsWith("&") || target.startsWith("#")) return part;
        const tagMatch = ELEMENT_TAG_PREFIX_RE.exec(target);
        if (!tagMatch) return part;
        const tag = (tagMatch[1] as string).toLowerCase();
        const suffix = tagMatch[2] ?? "";
        if (tag === "html" || tag === "body" || tag === "from" || tag === "to") return part;
        elementTags.add(tag);
        return `${prefix}.__el_${tag}${suffix}`;
      })
      .join(", ");
  };

  // Track block stack: `"at"` (@media/@supports/@layer), `"kf"` (@keyframes), `"rule"` (declaration block).
  const stack: Array<"at" | "kf" | "rule"> = [];
  let buf = "";
  const flushBuf = () => { out += buf; buf = ""; };

  while (i < len) {
    const ch = css[i]!;
    if (ch === "/" && css[i + 1] === "*") {
      buf += skipComment();
      continue;
    }
    if (ch === '"' || ch === "'") {
      buf += skipString();
      continue;
    }
    if (ch === "{") {
      const header = buf.trim();
      const top = stack[stack.length - 1];
      if (header.startsWith("@")) {
        const atName = /^@([a-z-]+)/i.exec(header)?.[1]?.toLowerCase() ?? "";
        stack.push(atName === "keyframes" || atName === "-webkit-keyframes" ? "kf" : "at");
        flushBuf();
      } else if (top === "kf" || top === "rule") {
        // Inside @keyframes or nested CSS rule — keep header untouched unless it's a nested selector.
        stack.push("rule");
        flushBuf();
      } else {
        out += buf.replace(header, rewriteSelectorList(header));
        buf = "";
        stack.push("rule");
      }
      out += "{";
      i++;
      continue;
    }
    if (ch === "}") {
      flushBuf();
      stack.pop();
      out += "}";
      i++;
      continue;
    }
    if (ch === ";") {
      buf += ";";
      flushBuf();
      i++;
      continue;
    }
    buf += ch;
    i++;
  }
  flushBuf();
  return out;
}

/** True when every rule for a class is completely unconditional and needs no runtime hydration or merge logic. */
function tryBuildStaticStyle(rules: readonly ClassRule[]): Record<string, unknown> | null {
  if (rules.length === 0) return null;
  const merged: Record<string, unknown> = {};
  for (const rule of rules) {
    if (rule.when !== undefined || rule.dynamic !== undefined || rule.fontRelative !== undefined) return null;
    for (const [key, val] of Object.entries(rule.style)) {
      if (SPECIAL_RUNTIME_KEYS.has(key)) return null;
      if (val === null) delete merged[key];
      else if (val !== undefined) merged[key] = val;
    }
  }
  // Compose `transform:*` into a static `transform` array so static transform classes (`rotate-45`, `scale-95`) stay zero-cost!
  const transforms: Record<string, string | number>[] = [];
  for (const key of TRANSFORM_KEYS) {
    if (!(key in merged)) continue;
    transforms.push({ [key.slice(TRANSFORM_PREFIX.length)]: merged[key] as string | number });
    delete merged[key];
  }
  if (transforms.length > 0) {
    const existing = Array.isArray(merged.transform) ? (merged.transform as Record<string, string | number>[]) : [];
    merged.transform = [...transforms, ...existing];
  }
  return Object.keys(merged).length > 0 ? merged : null;
}

/** Prefixes `@kf:<name>` refs inside scoped rules with `scopeId` so component-local `@keyframes` never collide globally. */
function namespaceRuleKeyframes(rules: readonly ClassRule[], scopeId: string, localKeyframes: Record<string, KeyframeMap> | undefined): ClassRule[] {
  if (!localKeyframes) return [...rules];
  return rules.map((rule) => {
    const anim = rule.style.animationName;
    if (anim === undefined) return rule;
    const rewrite = (v: StyleValue | null): StyleValue | null => {
      if (typeof v === "string" && v.startsWith("@kf:") && Object.hasOwn(localKeyframes, v.slice(4))) {
        return `@kf:${scopeId}:${v.slice(4)}`;
      }
      if (Array.isArray(v)) {
        return v.map((item) => (typeof item === "string" && item.startsWith("@kf:") && Object.hasOwn(localKeyframes, item.slice(4)) ? `@kf:${scopeId}:${item.slice(4)}` : item)) as StyleValue;
      }
      return v;
    };
    const nextAnim = rewrite(anim);
    if (nextAnim === anim) return rule;
    return { ...rule, style: { ...rule.style, animationName: nextAnim } };
  });
}

export function compileScopedStyle(
  rawCss: string,
  filename: string,
  options: { prefixCss?: string; continuousCorners?: boolean; remPx?: number } = {},
): ScopedStyleResult {
  const scopeId = scopeHash(`${filename}\u0000${rawCss}`);
  const elementTags = new Set<string>();
  const processed = preprocessScopedCss(rawCss, elementTags);
  const usesVars = /\bvar\(\s*--/.test(rawCss);
  const { table, unsupported } = convertCss(processed, {
    remPx: options.remPx,
    continuousCorners: options.continuousCorners,
    prefixCss: options.prefixCss,
    skipVars: true,
  });

  const staticStyles: Record<string, Record<string, unknown>> = {};
  const dynamicClasses: Record<string, readonly ClassRule[]> = {};
  const elementClasses: Record<string, string> = {};
  const classNames = new Set<string>();

  for (const [name, rules] of Object.entries(table.classes)) {
    const isElement = name.startsWith("__el_") && elementTags.has(name.slice(5));
    if (isElement) elementClasses[name.slice(5)] = name;
    else classNames.add(name);

    const staticStyle = tryBuildStaticStyle(rules);
    if (staticStyle !== null) {
      staticStyles[name] = staticStyle;
    } else {
      dynamicClasses[name] = namespaceRuleKeyframes(rules, scopeId, table.keyframes);
    }
  }

  const hasDynamic = Object.keys(dynamicClasses).length > 0;
  const dynamicTable: ClassTable | undefined = hasDynamic
    ? {
        version: 1,
        classes: dynamicClasses,
        ...(table.keyframes !== undefined ? { keyframes: table.keyframes } : {}),
      }
    : undefined;

  return { scopeId, staticStyles, dynamicTable, elementClasses, classNames, unsupported, usesVars };
}
