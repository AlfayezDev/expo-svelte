/**
 * A small CSS parser for what Tailwind 4 compiles to (and the hand-written CSS next to it): rules, at-rules, declarations, and rules and
 * at-rules nested inside rules. It keeps the source order and nothing else: no specificity, no validation, no value parsing. Comments are
 * dropped, whitespace runs collapse to one space (outside strings), strings and escapes (`\:`, `\/`, `\(`, `\31 0`) stay as written.
 */

export type Declaration = { kind: "decl"; property: string; value: string; important: boolean };
export type Rule = { kind: "rule"; selector: string; body: Item[] };
/** `body` is `null` for a statement (`@layer a, b;`, `@import "x";`). */
export type AtRule = { kind: "at"; name: string; prelude: string; body: Item[] | null };
export type Item = Declaration | Rule | AtRule;

/** Reads from `from` to the first `;`, `{` or `}` outside strings, parentheses, brackets and escapes and returns the text before it (`end` is that character's index). Stops at `;`, `{` or `}` outside strings, parentheses, brackets and escapes, and returns the text before it. */
function readChunk(css: string, from: number): { text: string; end: number } {
  let text = "";
  let depth = 0;
  let i = from;
  let space = false;
  while (i < css.length) {
    const c = css[i] as string;
    if (c === "/" && css[i + 1] === "*") {
      const close = css.indexOf("*/", i + 2);
      i = close < 0 ? css.length : close + 2;
      space = true;
      continue;
    }
    if (c === "\\") {
      // An escape: the next character is part of the text whatever it is.
      if (space && text !== "") text += " ";
      space = false;
      text += c + (css[i + 1] ?? "");
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      if (space && text !== "") text += " ";
      space = false;
      let j = i + 1;
      while (j < css.length && css[j] !== c) j += css[j] === "\\" ? 2 : 1;
      text += css.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (depth === 0 && (c === ";" || c === "{" || c === "}")) break;
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
    if (c === " " || c === "\n" || c === "\t" || c === "\r" || c === "\f") {
      space = true;
      i++;
      continue;
    }
    if (space && text !== "") text += " ";
    space = false;
    text += c;
    i++;
  }
  return { text, end: i };
}

function skipBlank(css: string, from: number): number {
  let i = from;
  while (i < css.length) {
    const c = css[i] as string;
    if (c === " " || c === "\n" || c === "\t" || c === "\r" || c === "\f") i++;
    else if (c === "/" && css[i + 1] === "*") {
      const close = css.indexOf("*/", i + 2);
      i = close < 0 ? css.length : close + 2;
    } else break;
  }
  return i;
}

function parseBody(css: string, from: number, nested: boolean): { items: Item[]; end: number } {
  const items: Item[] = [];
  let i = from;
  while (true) {
    i = skipBlank(css, i);
    if (i >= css.length) return { items, end: i };
    const c = css[i] as string;
    if (c === "}" && nested) return { items, end: i + 1 };
    if (c === ";" || c === "}") {
      i++;
      continue;
    }
    if (c === "@") {
      const { text, end } = readChunk(css, i + 1);
      const space = text.search(/[\s(]/);
      const name = (space < 0 ? text : text.slice(0, space)).toLowerCase();
      const prelude = space < 0 ? "" : text.slice(space).trim();
      if (css[end] === "{") {
        const inner = parseBody(css, end + 1, true);
        items.push({ kind: "at", name, prelude, body: inner.items });
        i = inner.end;
      } else {
        items.push({ kind: "at", name, prelude, body: null });
        i = end + 1;
      }
      continue;
    }
    const { text, end } = readChunk(css, i);
    if (css[end] === "{") {
      const inner = parseBody(css, end + 1, true);
      items.push({ kind: "rule", selector: text, body: inner.items });
      i = inner.end;
      continue;
    }
    i = css[end] === ";" ? end + 1 : end;
    const colon = indexOfTop(text, ":");
    if (colon <= 0) continue;
    const property = text.slice(0, colon).trim();
    let value = text.slice(colon + 1).trim();
    let important = false;
    const bang = /\s*!\s*important\s*$/i.exec(value);
    if (bang) {
      important = true;
      value = value.slice(0, bang.index);
    }
    items.push({ kind: "decl", property: property.startsWith("--") ? property : property.toLowerCase(), value, important });
  }
}

export function parseCss(css: string): Item[] {
  return parseBody(css, 0, false).items;
}

/** The index of the first `char` outside strings, parentheses, brackets and escapes, or -1. */
export function indexOfTop(text: string, char: string): number {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === "\\") i++;
    else if (c === '"' || c === "'") {
      i++;
      while (i < text.length && text[i] !== c) i += text[i] === "\\" ? 2 : 1;
    } else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (depth === 0 && c === char) return i;
  }
  return -1;
}

/** Splits at every `separator` (a comma, a space) outside strings, parentheses, brackets and escapes; empty parts are kept for commas, dropped for spaces. */
export function splitTop(text: string, separator: "," | " "): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  const push = (end: number) => {
    const part = text.slice(start, end).trim();
    if (part !== "" || separator === ",") parts.push(part);
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === "\\") i++;
    else if (c === '"' || c === "'") {
      i++;
      while (i < text.length && text[i] !== c) i += text[i] === "\\" ? 2 : 1;
    } else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (depth === 0 && (separator === "," ? c === "," : c === " ")) {
      push(i);
      start = i + 1;
    }
  }
  push(text.length);
  return parts;
}

/** An identifier with its CSS escapes resolved: `md\:p-10` is `md:p-10`, `\32 xl` is `2xl`. Reads from `from` while characters are identifier characters or escapes. */
export function readIdent(text: string, from: number): { name: string; end: number } {
  let name = "";
  let i = from;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === "\\") {
      const hex = /^[0-9a-fA-F]{1,6}/.exec(text.slice(i + 1, i + 7));
      if (hex) {
        const code = Number.parseInt(hex[0], 16);
        name += String.fromCodePoint(code === 0 || code > 0x10ffff ? 0xfffd : code);
        i += 1 + hex[0].length;
        if (/\s/.test(text[i] ?? "")) i++;
      } else {
        name += text[i + 1] ?? "";
        i += 2;
      }
    } else if (/[\w-]/.test(c) || c.charCodeAt(0) > 0x7f) {
      name += c;
      i++;
    } else break;
  }
  return { name, end: i };
}

import type { AttrPredicate, ClassCondition, InteractiveState } from "./table.ts";

export type SelectorKind =
  | { kind: "class"; className: string; when?: ClassCondition; placeholder?: true; spec: number }
  /** A selector the class table cannot express; `className` is the first class in it (what a markup `class` would name), if any. */
  | { kind: "unsupported"; className: string | null; reason: string }
  /** `:root`, `:host`, `html`, `.dark`, `[data-theme="dark"]`, `:root[lang="ar"]`: where theme variables live, with W3C `(B*10 + C)` specificity. */
  | { kind: "root"; scheme?: "light" | "dark"; lang?: string; spec: number };

const ROOT_QUAL_DARK_RE = /^(?:\.dark|\[data-theme=(?:"dark"|'dark'|dark)\])/;
const ROOT_QUAL_LIGHT_RE = /^(?:\.light|\[data-theme=(?:"light"|'light'|light)\])/;
const ROOT_QUAL_LANG_ATTR_RE = /^\[lang\|?=(?:"([^"]+)"|'([^']+)'|([^\s\]"']+))(?:\s+[is])?\]/i;
const ROOT_QUAL_LANG_PSEUDO_RE = /^:lang\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s,"']+))\s*\)/i;

/** Parses `:root`, `:host`, `html` and optional chained scheme (`.dark`/`.light`/`[data-theme=...]`) and language (`[lang="..."]`/`:lang(...)`) qualifiers. */
function parseRootSelector(text: string): { scheme?: "light" | "dark"; lang?: string; spec: number } | null {
  let rest = text;
  let spec = 0;
  let hasBase = false;
  if (rest.startsWith(":root") && (rest.length === 5 || /[.[#:]/.test(rest[5] as string))) {
    spec += 10;
    rest = rest.slice(5);
    hasBase = true;
  } else if (rest.startsWith(":host") && (rest.length === 5 || /[.[#:]/.test(rest[5] as string))) {
    spec += 10;
    rest = rest.slice(5);
    hasBase = true;
  } else if (rest.startsWith("html") && (rest.length === 4 || /[.[#:]/.test(rest[4] as string))) {
    spec += 1;
    rest = rest.slice(4);
    hasBase = true;
  }
  let scheme: "light" | "dark" | undefined;
  let lang: string | undefined;
  let qualifiers = 0;
  while (rest.length > 0) {
    let m: RegExpExecArray | null;
    if ((m = ROOT_QUAL_DARK_RE.exec(rest))) {
      if (scheme !== undefined && scheme !== "dark") return null;
      scheme = "dark";
      spec += 10;
      qualifiers++;
      rest = rest.slice(m[0].length);
    } else if ((m = ROOT_QUAL_LIGHT_RE.exec(rest))) {
      if (scheme !== undefined && scheme !== "light") return null;
      scheme = "light";
      spec += 10;
      qualifiers++;
      rest = rest.slice(m[0].length);
    } else if ((m = ROOT_QUAL_LANG_ATTR_RE.exec(rest)) || (m = ROOT_QUAL_LANG_PSEUDO_RE.exec(rest))) {
      const tag = (m[1] ?? m[2] ?? m[3] ?? "").trim().toLowerCase();
      if (tag === "") return null;
      if (lang !== undefined && lang !== tag) return null;
      lang = tag;
      spec += 10;
      qualifiers++;
      rest = rest.slice(m[0].length);
    } else {
      return null;
    }
  }
  if (!hasBase && qualifiers === 0) return null;
  return { ...(scheme !== undefined ? { scheme } : {}), ...(lang !== undefined ? { lang } : {}), spec };
}

/** Optional ancestor prefix before `.class` that expresses scheme, direction, or language (`.dark .foo`, `:root[dir="rtl"] .foo`, `:root[lang="ar"] .foo`). */
const ANCESTOR_DARK_RE = /^(?:\.dark|:root\.dark|html\.dark|:host\.dark|(?::root|html|:host)?\[data-theme=(?:"dark"|'dark'|dark)\])\s+(?=\.)/;
const ANCESTOR_LIGHT_RE = /^(?:\.light|:root\.light|html\.light|:host\.light|(?::root|html|:host)?\[data-theme=(?:"light"|'light'|light)\])\s+(?=\.)/;
const ANCESTOR_DIR_RE = /^(?::root|html|:host)?\[dir=(?:"(rtl|ltr)"|'(rtl|ltr)'|(rtl|ltr))\]\s+(?=\.)/;
const ANCESTOR_LANG_RE = /^(?:(?::root|html|:host)?\[lang\|?=(?:"([^"]+)"|'([^']+)'|([^\s\]"']+))(?:\s+[is])?\]|(?::root|html|:host)?:lang\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s,"']+))\s*\))\s+(?=\.)/i;

/** Recognized single-class suffixes emitted by Tailwind 4 (`dark:`, `rtl:`, `ltr:`, `active:`, `disabled:`, `focus:`, `aria-*:`, `data-*:`, `not-*:`, `:lang()`, `placeholder:`). */
const SUFFIX_DARK_RE = /^:((?:where|is))\(\s*(?:\.dark\s*,\s*\.dark\s*\*|\.dark\s*\*\s*,\s*\.dark|\[data-theme=(?:"dark"|'dark'|dark)\](?:\s*,\s*\[data-theme=(?:"dark"|'dark'|dark)\]\s*\*)?)\s*\)/;
const SUFFIX_LIGHT_RE = /^:((?:where|is))\(\s*(?:\.light\s*,\s*\.light\s*\*|\.light\s*\*\s*,\s*\.light|\[data-theme=(?:"light"|'light'|light)\](?:\s*,\s*\[data-theme=(?:"light"|'light'|light)\]\s*\*)?)\s*\)/;
const SUFFIX_DIR_WRAPPER_RE = /^:((?:where|is))\(\s*:dir\((rtl|ltr)\)(?:\s*,\s*\[dir=(?:"\2"|'\2'|\2)\](?:\s*,\s*\[dir=(?:"\2"|'\2'|\2)\]\s*\*)?)?\s*\)/;
const SUFFIX_DIR_RE = /^:dir\((rtl|ltr)\)/;
const SUFFIX_LANG_RE = /^:lang\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s,"']+))\s*\)/i;
const SUFFIX_STATE_RE = /^:(active|disabled|focus-visible|focus-within|focus)(?![\w-])/;
const SUFFIX_ATTR_RE = /^\[((?:aria|data)-[a-z0-9-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]"']+))(?:\s+[is])?)?\]/i;
const SUFFIX_NOT_STATE_RE = /^:not\(\s*:(active|disabled|focus-visible|focus-within|focus)\s*\)/;
const SUFFIX_NOT_DIR_RE = /^:not\(\s*:dir\((rtl|ltr)\)\s*\)/;
const SUFFIX_NOT_ATTR_RE = /^:not\(\s*\[((?:aria|data)-[a-z0-9-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]"']+))(?:\s+[is])?)?\]\s*\)/i;
const SUFFIX_PLACEHOLDER_RE = /^::placeholder(?![\w-])/;

/** Parses an own-element `[aria-*]`/`[data-*]` regex match into a compact `AttrPredicate`. */
function toAttrPredicate(match: RegExpExecArray, negated?: true): AttrPredicate {
  const name = (match[1] as string).toLowerCase();
  const value = match[2] ?? match[3] ?? match[4];
  return { name, ...(value !== undefined ? { value } : {}), ...(negated ? { negated } : {}) };
}

function prefixSpecificity(prefix: string): number {
  if (prefix.startsWith(":root.") || prefix.startsWith(":host.") || prefix.startsWith(":root[") || prefix.startsWith(":host[") || prefix.startsWith(":root:") || prefix.startsWith(":host:")) return 20;
  if (prefix.startsWith("html.") || prefix.startsWith("html[") || prefix.startsWith("html:")) return 11;
  return 10;
}

/** What one selector (no commas) is: a single class (optionally scoped by dark/dir/lang/state/own-attrs or `::placeholder`), the document root, or something else. */
export function classifySelector(selector: string): SelectorKind {
  const text = selector.trim();
  const root = parseRootSelector(text);
  if (root !== null) return { kind: "root", ...root };

  let rest = text;
  const when: ClassCondition = {};
  const attrs: AttrPredicate[] = [];
  const notStates: InteractiveState[] = [];
  let placeholder = false;
  let valid = true;
  let spec = 0;

  // Allow up to three ancestor prefixes (e.g. `.dark :root[dir="rtl"] :root[lang="ar"] .foo`).
  for (let i = 0; i < 3; i++) {
    let m: RegExpExecArray | null;
    if ((m = ANCESTOR_DARK_RE.exec(rest))) {
      if (when.scheme && when.scheme !== "dark") { valid = false; break; }
      when.scheme = "dark";
      spec += prefixSpecificity(m[0].trim());
      rest = rest.slice(m[0].length);
    } else if ((m = ANCESTOR_LIGHT_RE.exec(rest))) {
      if (when.scheme && when.scheme !== "light") { valid = false; break; }
      when.scheme = "light";
      spec += prefixSpecificity(m[0].trim());
      rest = rest.slice(m[0].length);
    } else if ((m = ANCESTOR_DIR_RE.exec(rest))) {
      const dir = (m[1] ?? m[2] ?? m[3]) as "rtl" | "ltr";
      if (when.dir && when.dir !== dir) { valid = false; break; }
      when.dir = dir;
      spec += prefixSpecificity(m[0].trim());
      rest = rest.slice(m[0].length);
    } else if ((m = ANCESTOR_LANG_RE.exec(rest))) {
      const tag = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? "").trim().toLowerCase();
      if (tag === "" || (when.lang && when.lang !== tag)) { valid = false; break; }
      when.lang = tag;
      spec += prefixSpecificity(m[0].trim());
      rest = rest.slice(m[0].length);
    } else break;
  }

  if (valid && rest[0] === "." && rest.length > 1) {
    const { name, end } = readIdent(rest, 1);
    if (name !== "") {
      spec += 10; // the `.class` itself has specificity (0, 1, 0)
      let tail = rest.slice(end);
      while (tail.length > 0) {
        let m: RegExpExecArray | null;
        if ((m = SUFFIX_DARK_RE.exec(tail))) {
          if (when.scheme && when.scheme !== "dark") { valid = false; break; }
          when.scheme = "dark";
          if (m[1] === "is") spec += 10; // `:where()` has 0 specificity; `:is()` takes the highest argument
          tail = tail.slice(m[0].length);
        } else if ((m = SUFFIX_LIGHT_RE.exec(tail))) {
          if (when.scheme && when.scheme !== "light") { valid = false; break; }
          when.scheme = "light";
          if (m[1] === "is") spec += 10;
          tail = tail.slice(m[0].length);
        } else if ((m = SUFFIX_DIR_WRAPPER_RE.exec(tail))) {
          const dir = m[2] as "rtl" | "ltr";
          if (when.dir && when.dir !== dir) { valid = false; break; }
          when.dir = dir;
          if (m[1] === "is") spec += 10;
          tail = tail.slice(m[0].length);
        } else if ((m = SUFFIX_DIR_RE.exec(tail))) {
          const dir = m[1] as "rtl" | "ltr";
          if (when.dir && when.dir !== dir) { valid = false; break; }
          when.dir = dir;
          spec += 10;
          tail = tail.slice(m[0].length);
        } else if ((m = SUFFIX_LANG_RE.exec(tail))) {
          const tag = (m[1] ?? m[2] ?? m[3] ?? "").trim().toLowerCase();
          if (tag === "" || (when.lang && when.lang !== tag)) { valid = false; break; }
          when.lang = tag;
          spec += 10;
          tail = tail.slice(m[0].length);
        } else if ((m = SUFFIX_STATE_RE.exec(tail))) {
          const st = m[1] === "focus-visible" ? "focus" : (m[1] as InteractiveState);
          if (when.state && when.state !== st) { valid = false; break; }
          when.state = st;
          spec += 10;
          tail = tail.slice(m[0].length);
        } else if ((m = SUFFIX_ATTR_RE.exec(tail))) {
          attrs.push(toAttrPredicate(m));
          spec += 10;
          tail = tail.slice(m[0].length);
        } else if ((m = SUFFIX_NOT_STATE_RE.exec(tail))) {
          const st = m[1] === "focus-visible" ? "focus" : (m[1] as InteractiveState);
          if (!notStates.includes(st)) notStates.push(st);
          spec += 10;
          tail = tail.slice(m[0].length);
        } else if ((m = SUFFIX_NOT_DIR_RE.exec(tail))) {
          const flipped = m[1] === "rtl" ? "ltr" : "rtl";
          if (when.dir && when.dir !== flipped) { valid = false; break; }
          when.dir = flipped;
          spec += 10;
          tail = tail.slice(m[0].length);
        } else if ((m = SUFFIX_NOT_ATTR_RE.exec(tail))) {
          attrs.push(toAttrPredicate(m, true));
          spec += 10;
          tail = tail.slice(m[0].length);
        } else if ((m = SUFFIX_PLACEHOLDER_RE.exec(tail))) {
          placeholder = true;
          spec += 1; // pseudo-element has specificity (0, 0, 1)
          tail = tail.slice(m[0].length);
        } else {
          valid = false;
          break;
        }
      }
      if (valid && tail.length === 0) {
        if (attrs.length > 0) when.attrs = attrs;
        if (notStates.length > 0) when.notStates = notStates;
        return {
          kind: "class",
          className: name,
          spec,
          ...(Object.keys(when).length > 0 ? { when } : {}),
          ...(placeholder ? { placeholder: true as const } : {}),
        };
      }
    }
  }
  // Tailwind 4.3.5 writes `group-*` and `peer-*` as `:is(:where(.group):hover .group-hover\:p-2)`: the class the rule is for comes last, after the one it depends on.
  const last = /^:is\(:where\(\.(?:group|peer)\b/.test(text);
  return { kind: "unsupported", className: classOf(text, last), reason: describeSelector(text) };
}

/** The first `.class` in a selector, or the last, outside attribute brackets and strings (`:where(.space-x-4 > :not(:last-child))` is `space-x-4`). */
function classOf(text: string, last = false): string | null {
  let found: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === "\\") i++;
    else if (c === '"' || c === "'") {
      i++;
      while (i < text.length && text[i] !== c) i += text[i] === "\\" ? 2 : 1;
    } else if (c === "[") {
      const close = text.indexOf("]", i);
      i = close < 0 ? text.length : close;
    } else if (c === ".") {
      const { name, end } = readIdent(text, i + 1);
      if (name !== "") {
        if (!last) return name;
        found = name;
      }
      i = end;
    }
  }
  return found;
}

/** Why a selector is not a single class: the pseudo-element or the first pseudo-class that is not just a wrapper (`:is`, `:where`, `:not`), else the combinator. */
function describeSelector(text: string): string {
  const pseudo: { element: boolean; name: string }[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === "\\") i++;
    else if (c === ":") {
      const element = text[i + 1] === ":";
      const { name, end } = readIdent(text, i + (element ? 2 : 1));
      pseudo.push({ element, name });
      i = end - 1;
    }
  }
  const element = pseudo.find((p) => p.element);
  if (element) return `pseudo-element ::${element.name} (selector ${text})`;
  if (/[>~]|\s\+\s/.test(text)) return `combinator in selector ${text}`;
  const wrappers = new Set(["is", "where", "not", "has", "matches"]);
  const named = pseudo.find((p) => !wrappers.has(p.name));
  if (named) return `pseudo-class :${named.name} (selector ${text})`;
  if (pseudo.length > 0) return `functional pseudo-class :${(pseudo[0] as { name: string }).name}() depends on other elements (selector ${text})`;
  if (splitTop(text, " ").length > 1) return `combinator in selector ${text}`;
  if (text.startsWith(".") && text.indexOf(".", 1) > 0) return `several classes in selector ${text}`;
  if (text[0] !== ".") return `not a class selector (${text})`;
  return `selector ${text} is not a single class`;
}
