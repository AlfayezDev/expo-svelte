// src/lang.ts
import { createSubscriber } from "svelte/reactivity";
var reactiveUpdates = /* @__PURE__ */ new Set();
function matchesLang(current, target) {
  const cur = current.toLowerCase();
  const tgt = target.toLowerCase();
  return cur === tgt || cur.startsWith(`${tgt}-`);
}
var subscribe = createSubscriber((update) => {
  reactiveUpdates.add(update);
  return () => reactiveUpdates.delete(update);
});

// src/css/split.ts
function indexOfTop(text, char) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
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
function splitTop(text, separator) {
  const parts = [];
  let depth = 0;
  let start = 0;
  const push = (end) => {
    const part = text.slice(start, end).trim();
    if (part !== "" || separator === ",") parts.push(part);
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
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

// src/css/color.ts
var NAMED = {
  aliceblue: "f0f8ff",
  antiquewhite: "faebd7",
  aqua: "00ffff",
  aquamarine: "7fffd4",
  azure: "f0ffff",
  beige: "f5f5dc",
  bisque: "ffe4c4",
  black: "000000",
  blanchedalmond: "ffebcd",
  blue: "0000ff",
  blueviolet: "8a2be2",
  brown: "a52a2a",
  burlywood: "deb887",
  cadetblue: "5f9ea0",
  chartreuse: "7fff00",
  chocolate: "d2691e",
  coral: "ff7f50",
  cornflowerblue: "6495ed",
  cornsilk: "fff8dc",
  crimson: "dc143c",
  cyan: "00ffff",
  darkblue: "00008b",
  darkcyan: "008b8b",
  darkgoldenrod: "b8860b",
  darkgray: "a9a9a9",
  darkgreen: "006400",
  darkgrey: "a9a9a9",
  darkkhaki: "bdb76b",
  darkmagenta: "8b008b",
  darkolivegreen: "556b2f",
  darkorange: "ff8c00",
  darkorchid: "9932cc",
  darkred: "8b0000",
  darksalmon: "e9967a",
  darkseagreen: "8fbc8f",
  darkslateblue: "483d8b",
  darkslategray: "2f4f4f",
  darkslategrey: "2f4f4f",
  darkturquoise: "00ced1",
  darkviolet: "9400d3",
  deeppink: "ff1493",
  deepskyblue: "00bfff",
  dimgray: "696969",
  dimgrey: "696969",
  dodgerblue: "1e90ff",
  firebrick: "b22222",
  floralwhite: "fffaf0",
  forestgreen: "228b22",
  fuchsia: "ff00ff",
  gainsboro: "dcdcdc",
  ghostwhite: "f8f8ff",
  gold: "ffd700",
  goldenrod: "daa520",
  gray: "808080",
  green: "008000",
  greenyellow: "adff2f",
  grey: "808080",
  honeydew: "f0fff0",
  hotpink: "ff69b4",
  indianred: "cd5c5c",
  indigo: "4b0082",
  ivory: "fffff0",
  khaki: "f0e68c",
  lavender: "e6e6fa",
  lavenderblush: "fff0f5",
  lawngreen: "7cfc00",
  lemonchiffon: "fffacd",
  lightblue: "add8e6",
  lightcoral: "f08080",
  lightcyan: "e0ffff",
  lightgoldenrodyellow: "fafad2",
  lightgray: "d3d3d3",
  lightgreen: "90ee90",
  lightgrey: "d3d3d3",
  lightpink: "ffb6c1",
  lightsalmon: "ffa07a",
  lightseagreen: "20b2aa",
  lightskyblue: "87cefa",
  lightslategray: "778899",
  lightslategrey: "778899",
  lightsteelblue: "b0c4de",
  lightyellow: "ffffe0",
  lime: "00ff00",
  limegreen: "32cd32",
  linen: "faf0e6",
  magenta: "ff00ff",
  maroon: "800000",
  mediumaquamarine: "66cdaa",
  mediumblue: "0000cd",
  mediumorchid: "ba55d3",
  mediumpurple: "9370db",
  mediumseagreen: "3cb371",
  mediumslateblue: "7b68ee",
  mediumspringgreen: "00fa9a",
  mediumturquoise: "48d1cc",
  mediumvioletred: "c71585",
  midnightblue: "191970",
  mintcream: "f5fffa",
  mistyrose: "ffe4e1",
  moccasin: "ffe4b5",
  navajowhite: "ffdead",
  navy: "000080",
  oldlace: "fdf5e6",
  olive: "808000",
  olivedrab: "6b8e23",
  orange: "ffa500",
  orangered: "ff4500",
  orchid: "da70d6",
  palegoldenrod: "eee8aa",
  palegreen: "98fb98",
  paleturquoise: "afeeee",
  palevioletred: "db7093",
  papayawhip: "ffefd5",
  peachpuff: "ffdab9",
  peru: "cd853f",
  pink: "ffc0cb",
  plum: "dda0dd",
  powderblue: "b0e0e6",
  purple: "800080",
  rebeccapurple: "663399",
  red: "ff0000",
  rosybrown: "bc8f8f",
  royalblue: "4169e1",
  saddlebrown: "8b4513",
  salmon: "fa8072",
  sandybrown: "f4a460",
  seagreen: "2e8b57",
  seashell: "fff5ee",
  sienna: "a0522d",
  silver: "c0c0c0",
  skyblue: "87ceeb",
  slateblue: "6a5acd",
  slategray: "708090",
  slategrey: "708090",
  snow: "fffafa",
  springgreen: "00ff7f",
  steelblue: "4682b4",
  tan: "d2b48c",
  teal: "008080",
  thistle: "d8bfd8",
  tomato: "ff6347",
  turquoise: "40e0d0",
  violet: "ee82ee",
  wheat: "f5deb3",
  white: "ffffff",
  whitesmoke: "f5f5f5",
  yellow: "ffff00",
  yellowgreen: "9acd32"
};
var clamp01 = (v) => Math.min(1, Math.max(0, v));
function toLinear(c) {
  const s = Math.sign(c);
  const v = Math.abs(c);
  return s * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
}
function toGamma(x) {
  const s = Math.sign(x);
  const v = Math.abs(x);
  return s * (v <= 31308e-7 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
}
function oklabToSrgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    toGamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    toGamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    toGamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  ];
}
function srgbToOklab([r, g, b]) {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ];
}
function hex2(v) {
  return Math.round(clamp01(v) * 255).toString(16).padStart(2, "0");
}
function toRgbString(color) {
  const srgb = color.space === "srgb" ? color.c : oklabToSrgb(color.c);
  const alpha = clamp01(color.alpha);
  if (alpha >= 1) return `#${hex2(srgb[0])}${hex2(srgb[1])}${hex2(srgb[2])}`;
  const channel = (v) => Math.round(clamp01(v) * 255);
  return `rgba(${channel(srgb[0])}, ${channel(srgb[1])}, ${channel(srgb[2])}, ${Number(alpha.toFixed(3))})`;
}
function toOklab(color) {
  return color.space === "oklab" ? color.c : srgbToOklab(color.c);
}
function toSrgb(color) {
  return color.space === "srgb" ? color.c : oklabToSrgb(color.c);
}
var isError = (value) => "error" in value;
function component(text, percentScale) {
  if (text === "none") return 0;
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%?)$/i.exec(text);
  if (!match) return null;
  const n = Number(match[1]);
  return match[2] === "%" ? n / 100 * percentScale : n;
}
function angle(text) {
  if (text === "none") return 0;
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|grad|rad|turn)?$/i.exec(text);
  if (!match) return null;
  const n = Number(match[1]);
  switch ((match[2] ?? "deg").toLowerCase()) {
    case "grad":
      return n * 0.9;
    case "rad":
      return n * 180 / Math.PI;
    case "turn":
      return n * 360;
    default:
      return n;
  }
}
function alphaOf(text) {
  if (text === void 0) return 1;
  const value = component(text, 1);
  return value === null ? null : clamp01(value);
}
function functionArgs(inner) {
  const slash = indexOfTop(inner, "/");
  if (slash >= 0) return { channels: splitTop(inner.slice(0, slash).replaceAll(",", " "), " "), alpha: inner.slice(slash + 1).trim() };
  const commas = splitTop(inner, ",");
  if (commas.length > 1) return { channels: commas.slice(0, 3), alpha: commas[3] };
  const spaced = splitTop(inner, " ");
  return { channels: spaced.slice(0, 3), alpha: spaced[3] };
}
function parseFunction(name, inner) {
  const { channels, alpha: alphaText } = functionArgs(inner);
  if (channels.length !== 3) return { error: `${name}() takes three channels` };
  const alpha = alphaOf(alphaText);
  if (alpha === null) return { error: `alpha ${alphaText} is not a number` };
  const [x, y, z] = channels;
  switch (name) {
    case "rgb":
    case "rgba": {
      const r = component(x, 255);
      const g = component(y, 255);
      const b = component(z, 255);
      if (r === null || g === null || b === null) return { error: `rgb(${inner}) is not understood` };
      return { space: "srgb", c: [r / 255, g / 255, b / 255], alpha };
    }
    case "hsl":
    case "hsla": {
      const h = angle(x);
      const s = component(y, 1);
      const l = component(z, 1);
      if (h === null || s === null || l === null) return { error: `hsl(${inner}) is not understood` };
      return { space: "srgb", c: hslToSrgb(h, clamp01(s), clamp01(l)), alpha };
    }
    case "oklab": {
      const L = component(x, 1);
      const a = component(y, 0.4);
      const b = component(z, 0.4);
      if (L === null || a === null || b === null) return { error: `oklab(${inner}) is not understood` };
      return { space: "oklab", c: [L, a, b], alpha };
    }
    case "oklch": {
      const L = component(x, 1);
      const C = component(y, 0.4);
      const h = angle(z);
      if (L === null || C === null || h === null) return { error: `oklch(${inner}) is not understood` };
      const rad = h * Math.PI / 180;
      return { space: "oklab", c: [L, C * Math.cos(rad), C * Math.sin(rad)], alpha };
    }
    default:
      return { error: `${name}() is not supported` };
  }
}
function hslToSrgb(h, s, l) {
  const hue = (h % 360 + 360) % 360 / 30;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => {
    const k = (n + hue) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}
function parseHex(text) {
  const digits = text.slice(1);
  if (!/^[0-9a-f]+$/i.test(digits) || ![3, 4, 6, 8].includes(digits.length)) return { error: `${text} is not a hex color` };
  const full = digits.length <= 4 ? [...digits].map((d) => d + d).join("") : digits;
  const byte = (i) => Number.parseInt(full.slice(i * 2, i * 2 + 2), 16) / 255;
  return { space: "srgb", c: [byte(0), byte(1), byte(2)], alpha: full.length === 8 ? byte(3) : 1 };
}
function parseColor(text) {
  const value = text.trim();
  const lower = value.toLowerCase();
  if (value.startsWith("#")) return parseHex(value);
  if (lower === "transparent") return { space: "srgb", c: [0, 0, 0], alpha: 0 };
  const hexOfName = Object.hasOwn(NAMED, lower) ? NAMED[lower] : void 0;
  if (hexOfName !== void 0) return parseHex(`#${hexOfName}`);
  if (lower === "currentcolor" || lower === "inherit") return { error: `${lower} depends on the element and is not supported` };
  const open = value.indexOf("(");
  if (open > 0 && value.endsWith(")")) {
    const name = lower.slice(0, open);
    const inner = value.slice(open + 1, -1).trim();
    if (name === "color-mix") return parseColorMix(inner);
    return parseFunction(name, inner);
  }
  return { error: `${value} is not a color this converter understands` };
}
function parseColorMix(inner) {
  const parts = splitTop(inner, ",");
  const method = /^in\s+(\S+)(?:\s+(shorter|longer|increasing|decreasing)\s+hue)?$/i.exec(parts[0] ?? "");
  if (!method || parts.length !== 3) return { error: `color-mix(${inner}) is not understood` };
  const space = method[1].toLowerCase();
  if (space !== "srgb" && space !== "oklab" && space !== "oklch") return { error: `color-mix in ${space} is not supported (srgb, oklab and oklch are)` };
  if (method[2] !== void 0 && method[2].toLowerCase() !== "shorter") return { error: "color-mix hue interpolation other than shorter is not supported" };
  const entries = [];
  for (const part of parts.slice(1)) {
    let percent = null;
    let text = part;
    const lead = /^(\d+\.?\d*|\.\d+)%\s+(.+)$/.exec(part);
    const tail = /^(.+?)\s+(\d+\.?\d*|\.\d+)%$/.exec(part);
    if (lead) {
      percent = Number(lead[1]);
      text = lead[2];
    } else if (tail) {
      percent = Number(tail[2]);
      text = tail[1];
    }
    const color = parseColor(text);
    if (isError(color)) return color;
    entries.push({ color, percent });
  }
  const [first, second] = entries;
  let p1 = first.percent;
  let p2 = second.percent;
  if (p1 === null && p2 === null) {
    p1 = 50;
    p2 = 50;
  } else if (p1 === null) p1 = 100 - p2;
  else if (p2 === null) p2 = 100 - p1;
  const sum = p1 + p2;
  if (sum <= 0) return { error: "color-mix percentages add up to 0" };
  const w1 = p1 / sum;
  const w2 = p2 / sum;
  const multiplier = sum < 100 ? sum / 100 : 1;
  const alpha = first.color.alpha * w1 + second.color.alpha * w2;
  if (alpha === 0) return { space: "srgb", c: [0, 0, 0], alpha: 0 };
  const mixed = mixChannels(space, first.color, second.color, w1, w2, alpha);
  return { space: space === "srgb" ? "srgb" : "oklab", c: mixed, alpha: alpha * multiplier };
}
function mixChannels(space, c1, c2, w1, w2, alpha) {
  const a1 = c1.alpha;
  const a2 = c2.alpha;
  const mixPremultiplied = (x2, y2) => (x2 * a1 * w1 + y2 * a2 * w2) / alpha;
  if (space === "srgb") {
    const x2 = toSrgb(c1);
    const y2 = toSrgb(c2);
    return [mixPremultiplied(x2[0], y2[0]), mixPremultiplied(x2[1], y2[1]), mixPremultiplied(x2[2], y2[2])];
  }
  const x = toOklab(c1);
  const y = toOklab(c2);
  if (space === "oklab") return [mixPremultiplied(x[0], y[0]), mixPremultiplied(x[1], y[1]), mixPremultiplied(x[2], y[2])];
  const polar = (v) => ({ L: v[0], C: Math.hypot(v[1], v[2]), h: Math.atan2(v[2], v[1]) * 180 / Math.PI });
  const p = polar(x);
  const q = polar(y);
  const none1 = p.C < 1e-6 || a1 === 0;
  const none2 = q.C < 1e-6 || a2 === 0;
  let h1 = none1 ? q.h : p.h;
  let h2 = none2 ? p.h : q.h;
  if (none1 && none2) {
    h1 = 0;
    h2 = 0;
  }
  const delta = ((h2 - h1) % 360 + 540) % 360 - 180;
  const hue = (h1 + delta * w2) * Math.PI / 180;
  const L = mixPremultiplied(p.L, q.L);
  const C = mixPremultiplied(p.C, q.C);
  return [L, C * Math.cos(hue), C * Math.sin(hue)];
}
function convertColor(text, options = {}) {
  if (options.allowCurrentColor && text.trim().toLowerCase() === "currentcolor") return { color: "currentColor" };
  const parsed = parseColor(text);
  if (isError(parsed)) return parsed;
  return { color: toRgbString(parsed) };
}
function colorAlpha(color) {
  const match = /^rgba\(.*,\s*([\d.]+)\)$/.exec(color);
  return match ? Number(match[1]) : 1;
}

// src/css/parse.ts
function readChunk(css, from) {
  let text = "";
  let depth = 0;
  let i = from;
  let space = false;
  while (i < css.length) {
    const c = css[i];
    if (c === "/" && css[i + 1] === "*") {
      const close = css.indexOf("*/", i + 2);
      i = close < 0 ? css.length : close + 2;
      space = true;
      continue;
    }
    if (c === "\\") {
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
    if (c === " " || c === "\n" || c === "	" || c === "\r" || c === "\f") {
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
function skipBlank(css, from) {
  let i = from;
  while (i < css.length) {
    const c = css[i];
    if (c === " " || c === "\n" || c === "	" || c === "\r" || c === "\f") i++;
    else if (c === "/" && css[i + 1] === "*") {
      const close = css.indexOf("*/", i + 2);
      i = close < 0 ? css.length : close + 2;
    } else break;
  }
  return i;
}
function parseBody(css, from, nested) {
  const items = [];
  let i = from;
  while (true) {
    i = skipBlank(css, i);
    if (i >= css.length) return { items, end: i };
    const c = css[i];
    if (c === "}" && nested) return { items, end: i + 1 };
    if (c === ";" || c === "}") {
      i++;
      continue;
    }
    if (c === "@") {
      const { text: text2, end: end2 } = readChunk(css, i + 1);
      const space = text2.search(/[\s(]/);
      const name = (space < 0 ? text2 : text2.slice(0, space)).toLowerCase();
      const prelude = space < 0 ? "" : text2.slice(space).trim();
      if (css[end2] === "{") {
        const inner = parseBody(css, end2 + 1, true);
        items.push({ kind: "at", name, prelude, body: inner.items });
        i = inner.end;
      } else {
        items.push({ kind: "at", name, prelude, body: null });
        i = end2 + 1;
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
function parseCss(css) {
  return parseBody(css, 0, false).items;
}
function readIdent(text, from) {
  let name = "";
  let i = from;
  while (i < text.length) {
    const c = text[i];
    if (c === "\\") {
      const hex = /^[0-9a-fA-F]{1,6}/.exec(text.slice(i + 1, i + 7));
      if (hex) {
        const code = Number.parseInt(hex[0], 16);
        name += String.fromCodePoint(code === 0 || code > 1114111 ? 65533 : code);
        i += 1 + hex[0].length;
        if (/\s/.test(text[i] ?? "")) i++;
      } else {
        name += text[i + 1] ?? "";
        i += 2;
      }
    } else if (/[\w-]/.test(c) || c.charCodeAt(0) > 127) {
      name += c;
      i++;
    } else break;
  }
  return { name, end: i };
}
var ROOT_QUAL_DARK_RE = /^(?:\.dark|\[data-theme=(?:"dark"|'dark'|dark)\])/;
var ROOT_QUAL_LIGHT_RE = /^(?:\.light|\[data-theme=(?:"light"|'light'|light)\])/;
var ROOT_QUAL_LANG_ATTR_RE = /^\[lang\|?=(?:"([^"]+)"|'([^']+)'|([^\s\]"']+))(?:\s+[is])?\]/i;
var ROOT_QUAL_LANG_PSEUDO_RE = /^:lang\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s,"']+))\s*\)/i;
function parseRootSelector(text) {
  let rest = text;
  let spec = 0;
  let hasBase = false;
  if (rest.startsWith(":root") && (rest.length === 5 || /[.[#:]/.test(rest[5]))) {
    spec += 10;
    rest = rest.slice(5);
    hasBase = true;
  } else if (rest.startsWith(":host") && (rest.length === 5 || /[.[#:]/.test(rest[5]))) {
    spec += 10;
    rest = rest.slice(5);
    hasBase = true;
  } else if (rest.startsWith("html") && (rest.length === 4 || /[.[#:]/.test(rest[4]))) {
    spec += 1;
    rest = rest.slice(4);
    hasBase = true;
  }
  let scheme;
  let lang;
  let qualifiers = 0;
  while (rest.length > 0) {
    let m;
    if (m = ROOT_QUAL_DARK_RE.exec(rest)) {
      if (scheme !== void 0 && scheme !== "dark") return null;
      scheme = "dark";
      spec += 10;
      qualifiers++;
      rest = rest.slice(m[0].length);
    } else if (m = ROOT_QUAL_LIGHT_RE.exec(rest)) {
      if (scheme !== void 0 && scheme !== "light") return null;
      scheme = "light";
      spec += 10;
      qualifiers++;
      rest = rest.slice(m[0].length);
    } else if ((m = ROOT_QUAL_LANG_ATTR_RE.exec(rest)) || (m = ROOT_QUAL_LANG_PSEUDO_RE.exec(rest))) {
      const tag = (m[1] ?? m[2] ?? m[3] ?? "").trim().toLowerCase();
      if (tag === "") return null;
      if (lang !== void 0 && lang !== tag) return null;
      lang = tag;
      spec += 10;
      qualifiers++;
      rest = rest.slice(m[0].length);
    } else {
      return null;
    }
  }
  if (!hasBase && qualifiers === 0) return null;
  return { ...scheme !== void 0 ? { scheme } : {}, ...lang !== void 0 ? { lang } : {}, spec };
}
var ANCESTOR_DARK_RE = /^(?:\.dark|:root\.dark|html\.dark|:host\.dark|(?::root|html|:host)?\[data-theme=(?:"dark"|'dark'|dark)\])\s+(?=\.)/;
var ANCESTOR_LIGHT_RE = /^(?:\.light|:root\.light|html\.light|:host\.light|(?::root|html|:host)?\[data-theme=(?:"light"|'light'|light)\])\s+(?=\.)/;
var ANCESTOR_DIR_RE = /^(?::root|html|:host)?\[dir=(?:"(rtl|ltr)"|'(rtl|ltr)'|(rtl|ltr))\]\s+(?=\.)/;
var ANCESTOR_LANG_RE = /^(?:(?::root|html|:host)?\[lang\|?=(?:"([^"]+)"|'([^']+)'|([^\s\]"']+))(?:\s+[is])?\]|(?::root|html|:host)?:lang\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s,"']+))\s*\))\s+(?=\.)/i;
var SUFFIX_DARK_RE = /^:((?:where|is))\(\s*(?:\.dark\s*,\s*\.dark\s*\*|\.dark\s*\*\s*,\s*\.dark|\[data-theme=(?:"dark"|'dark'|dark)\](?:\s*,\s*\[data-theme=(?:"dark"|'dark'|dark)\]\s*\*)?)\s*\)/;
var SUFFIX_LIGHT_RE = /^:((?:where|is))\(\s*(?:\.light\s*,\s*\.light\s*\*|\.light\s*\*\s*,\s*\.light|\[data-theme=(?:"light"|'light'|light)\](?:\s*,\s*\[data-theme=(?:"light"|'light'|light)\]\s*\*)?)\s*\)/;
var SUFFIX_DIR_WRAPPER_RE = /^:((?:where|is))\(\s*:dir\((rtl|ltr)\)(?:\s*,\s*\[dir=(?:"\2"|'\2'|\2)\](?:\s*,\s*\[dir=(?:"\2"|'\2'|\2)\]\s*\*)?)?\s*\)/;
var SUFFIX_DIR_RE = /^:dir\((rtl|ltr)\)/;
var SUFFIX_LANG_RE = /^:lang\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s,"']+))\s*\)/i;
var SUFFIX_STATE_RE = /^:(active|disabled|focus-visible|focus-within|focus)(?![\w-])/;
var SUFFIX_ATTR_RE = /^\[((?:aria|data)-[a-z0-9-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]"']+))(?:\s+[is])?)?\]/i;
var SUFFIX_NOT_STATE_RE = /^:not\(\s*:(active|disabled|focus-visible|focus-within|focus)\s*\)/;
var SUFFIX_NOT_DIR_RE = /^:not\(\s*:dir\((rtl|ltr)\)\s*\)/;
var SUFFIX_NOT_ATTR_RE = /^:not\(\s*\[((?:aria|data)-[a-z0-9-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s\]"']+))(?:\s+[is])?)?\]\s*\)/i;
var SUFFIX_PLACEHOLDER_RE = /^::placeholder(?![\w-])/;
function toAttrPredicate(match, negated) {
  const name = match[1].toLowerCase();
  const value = match[2] ?? match[3] ?? match[4];
  return { name, ...value !== void 0 ? { value } : {}, ...negated ? { negated } : {} };
}
function prefixSpecificity(prefix) {
  if (prefix.startsWith(":root.") || prefix.startsWith(":host.") || prefix.startsWith(":root[") || prefix.startsWith(":host[") || prefix.startsWith(":root:") || prefix.startsWith(":host:")) return 20;
  if (prefix.startsWith("html.") || prefix.startsWith("html[") || prefix.startsWith("html:")) return 11;
  return 10;
}
function classifySelector(selector) {
  const text = selector.trim();
  const root = parseRootSelector(text);
  if (root !== null) return { kind: "root", ...root };
  let rest = text;
  const when = {};
  const attrs = [];
  const notStates = [];
  let placeholder = false;
  let valid = true;
  let spec = 0;
  for (let i = 0; i < 3; i++) {
    let m;
    if (m = ANCESTOR_DARK_RE.exec(rest)) {
      if (when.scheme && when.scheme !== "dark") {
        valid = false;
        break;
      }
      when.scheme = "dark";
      spec += prefixSpecificity(m[0].trim());
      rest = rest.slice(m[0].length);
    } else if (m = ANCESTOR_LIGHT_RE.exec(rest)) {
      if (when.scheme && when.scheme !== "light") {
        valid = false;
        break;
      }
      when.scheme = "light";
      spec += prefixSpecificity(m[0].trim());
      rest = rest.slice(m[0].length);
    } else if (m = ANCESTOR_DIR_RE.exec(rest)) {
      const dir = m[1] ?? m[2] ?? m[3];
      if (when.dir && when.dir !== dir) {
        valid = false;
        break;
      }
      when.dir = dir;
      spec += prefixSpecificity(m[0].trim());
      rest = rest.slice(m[0].length);
    } else if (m = ANCESTOR_LANG_RE.exec(rest)) {
      const tag = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? "").trim().toLowerCase();
      if (tag === "" || when.lang && when.lang !== tag) {
        valid = false;
        break;
      }
      when.lang = tag;
      spec += prefixSpecificity(m[0].trim());
      rest = rest.slice(m[0].length);
    } else break;
  }
  if (valid && rest[0] === "." && rest.length > 1) {
    const { name, end } = readIdent(rest, 1);
    if (name !== "") {
      spec += 10;
      let tail = rest.slice(end);
      while (tail.length > 0) {
        let m;
        if (m = SUFFIX_DARK_RE.exec(tail)) {
          if (when.scheme && when.scheme !== "dark") {
            valid = false;
            break;
          }
          when.scheme = "dark";
          if (m[1] === "is") spec += 10;
          tail = tail.slice(m[0].length);
        } else if (m = SUFFIX_LIGHT_RE.exec(tail)) {
          if (when.scheme && when.scheme !== "light") {
            valid = false;
            break;
          }
          when.scheme = "light";
          if (m[1] === "is") spec += 10;
          tail = tail.slice(m[0].length);
        } else if (m = SUFFIX_DIR_WRAPPER_RE.exec(tail)) {
          const dir = m[2];
          if (when.dir && when.dir !== dir) {
            valid = false;
            break;
          }
          when.dir = dir;
          if (m[1] === "is") spec += 10;
          tail = tail.slice(m[0].length);
        } else if (m = SUFFIX_DIR_RE.exec(tail)) {
          const dir = m[1];
          if (when.dir && when.dir !== dir) {
            valid = false;
            break;
          }
          when.dir = dir;
          spec += 10;
          tail = tail.slice(m[0].length);
        } else if (m = SUFFIX_LANG_RE.exec(tail)) {
          const tag = (m[1] ?? m[2] ?? m[3] ?? "").trim().toLowerCase();
          if (tag === "" || when.lang && when.lang !== tag) {
            valid = false;
            break;
          }
          when.lang = tag;
          spec += 10;
          tail = tail.slice(m[0].length);
        } else if (m = SUFFIX_STATE_RE.exec(tail)) {
          const st = m[1] === "focus-visible" ? "focus" : m[1];
          if (when.state && when.state !== st) {
            valid = false;
            break;
          }
          when.state = st;
          spec += 10;
          tail = tail.slice(m[0].length);
        } else if (m = SUFFIX_ATTR_RE.exec(tail)) {
          attrs.push(toAttrPredicate(m));
          spec += 10;
          tail = tail.slice(m[0].length);
        } else if (m = SUFFIX_NOT_STATE_RE.exec(tail)) {
          const st = m[1] === "focus-visible" ? "focus" : m[1];
          if (!notStates.includes(st)) notStates.push(st);
          spec += 10;
          tail = tail.slice(m[0].length);
        } else if (m = SUFFIX_NOT_DIR_RE.exec(tail)) {
          const flipped = m[1] === "rtl" ? "ltr" : "rtl";
          if (when.dir && when.dir !== flipped) {
            valid = false;
            break;
          }
          when.dir = flipped;
          spec += 10;
          tail = tail.slice(m[0].length);
        } else if (m = SUFFIX_NOT_ATTR_RE.exec(tail)) {
          attrs.push(toAttrPredicate(m, true));
          spec += 10;
          tail = tail.slice(m[0].length);
        } else if (m = SUFFIX_PLACEHOLDER_RE.exec(tail)) {
          placeholder = true;
          spec += 1;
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
          ...Object.keys(when).length > 0 ? { when } : {},
          ...placeholder ? { placeholder: true } : {}
        };
      }
    }
  }
  const last = /^:is\(:where\(\.(?:group|peer)\b/.test(text);
  return { kind: "unsupported", className: classOf(text, last), reason: describeSelector(text) };
}
function classOf(text, last = false) {
  let found = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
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
function describeSelector(text) {
  const pseudo = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === ":") {
      const element2 = text[i + 1] === ":";
      const { name, end } = readIdent(text, i + (element2 ? 2 : 1));
      pseudo.push({ element: element2, name });
      i = end - 1;
    }
  }
  const element = pseudo.find((p) => p.element);
  if (element) return `pseudo-element ::${element.name} (selector ${text})`;
  if (/[>~]|\s\+\s/.test(text)) return `combinator in selector ${text}`;
  const wrappers = /* @__PURE__ */ new Set(["is", "where", "not", "has", "matches"]);
  const named = pseudo.find((p) => !wrappers.has(p.name));
  if (named) return `pseudo-class :${named.name} (selector ${text})`;
  if (pseudo.length > 0) return `functional pseudo-class :${pseudo[0].name}() depends on other elements (selector ${text})`;
  if (splitTop(text, " ").length > 1) return `combinator in selector ${text}`;
  if (text.startsWith(".") && text.indexOf(".", 1) > 0) return `several classes in selector ${text}`;
  if (text[0] !== ".") return `not a class selector (${text})`;
  return `selector ${text} is not a single class`;
}

// src/css/table.ts
var TRANSFORM_KEYS = ["transform:translateX", "transform:translateY", "transform:rotate", "transform:rotateX", "transform:rotateY", "transform:scaleX", "transform:scaleY"];
var RING_KEYS = ["ring:width", "ring:color", "ring:inset", "ring:offsetWidth", "ring:offsetColor"];
var FILTER_KEYS = [
  "filter:blur",
  "filter:brightness",
  "filter:contrast",
  "filter:grayscale",
  "filter:hueRotate",
  "filter:invert",
  "filter:opacity",
  "filter:saturate",
  "filter:sepia",
  "filter:dropShadow",
  "filter:dropShadowColor"
];
function composeFilterSlots(style) {
  const entries = [];
  const dsColorOverride = typeof style["filter:dropShadowColor"] === "string" ? style["filter:dropShadowColor"] : void 0;
  for (let i = 0; i < FILTER_KEYS.length; i++) {
    const key = FILTER_KEYS[i];
    const val = style[key];
    delete style[key];
    if (val === void 0 || val === null || key === "filter:dropShadowColor") continue;
    if (key === "filter:dropShadow") {
      const shadows = Array.isArray(val) ? val : [val];
      for (let j = 0; j < shadows.length; j++) {
        const s = shadows[j];
        entries.push({
          dropShadow: dsColorOverride !== void 0 ? { ...s, color: dsColorOverride } : s
        });
      }
    } else if (typeof val === "number" || typeof val === "string") {
      entries.push({ [key.slice("filter:".length)]: val });
    }
  }
  if (entries.length > 0) {
    style.filter = [...entries, ...Array.isArray(style.filter) ? style.filter : []];
  }
}

// src/css/values.ts
function closingParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === '"' || c === "'") {
      i++;
      while (i < text.length && text[i] !== c) i += text[i] === "\\" ? 2 : 1;
    } else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return -1;
}
function nextVar(text, from) {
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      i++;
      while (i < text.length && text[i] !== c) i += text[i] === "\\" ? 2 : 1;
    } else if (c === "v" && text.startsWith("var(", i) && !/[\w-]/.test(text[i - 1] ?? " ")) return i;
  }
  return -1;
}
function substituteVars(text, lookup, depth = 0) {
  if (depth > 32) return { error: "var() references itself" };
  let out = "";
  let i = 0;
  while (i < text.length) {
    const at = nextVar(text, i);
    if (at < 0) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, at);
    const close = closingParen(text, at + 3);
    if (close < 0) return { error: `unbalanced var() in ${text}` };
    const inner = text.slice(at + 4, close);
    const comma = indexOfTop(inner, ",");
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma < 0 ? void 0 : inner.slice(comma + 1).trim();
    const found = lookup(name);
    const source = found !== void 0 ? found.value : fallback;
    if (source === void 0) return { error: `${name} is not defined` };
    const resolved = substituteVars(source, lookup, depth + 1);
    if ("error" in resolved) return resolved;
    out += resolved.text;
    i = close + 1;
  }
  return { text: out };
}
function soleVar(text) {
  const match = /^var\(\s*(--[^\s,()]+)\s*\)$/.exec(text.trim());
  return match ? match[1] : null;
}
var INSETS = ["top", "right", "bottom", "left"];
var ABSOLUTE_PX = { px: 1, pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6 };
var WINDOW_WIDTH_UNITS = /* @__PURE__ */ new Set(["vw", "svw", "lvw", "dvw"]);
var WINDOW_HEIGHT_UNITS = /* @__PURE__ */ new Set(["vh", "svh", "lvh", "dvh"]);
function clean(x) {
  const rounded = Math.round(x * 1e6) / 1e6;
  return Math.abs(rounded - x) < 1e-9 ? rounded : x;
}
var isNumber = (q) => Object.keys(q).every((k) => k === "");
var merge = (a, b, sign) => {
  const hasPlain = (q) => "" in q;
  if (hasPlain(a) !== hasPlain(b)) return null;
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + sign * v;
  return out;
};
var scale = (q, factor) => Object.fromEntries(Object.entries(q).map(([k, v]) => [k, v * factor]));
var Evaluator = class _Evaluator {
  pos = 0;
  // Fields, not parameter properties: Node strips the types of a file it loads itself (the transformer from the sources) and does not do those.
  text;
  remPx;
  constructor(text, remPx) {
    this.text = text;
    this.remPx = remPx;
  }
  run() {
    try {
      const q = this.sum();
      this.blank();
      if (this.pos < this.text.length) throw new Error(`unexpected ${this.text.slice(this.pos, this.pos + 12)} in ${this.text}`);
      return { q };
    } catch (error) {
      if (error instanceof Error) return { error: error.message };
      throw error;
    }
  }
  blank() {
    while (this.pos < this.text.length && /\s/.test(this.text[this.pos])) this.pos++;
  }
  sum() {
    let left = this.product();
    while (true) {
      this.blank();
      const op = this.text[this.pos];
      if (op !== "+" && op !== "-") return left;
      this.pos++;
      const right = this.product();
      const next = merge(left, right, op === "+" ? 1 : -1);
      if (next === null) throw new Error(`cannot add a number and a length in ${this.text}`);
      left = next;
    }
  }
  product() {
    let left = this.unary();
    while (true) {
      this.blank();
      const op = this.text[this.pos];
      if (op !== "*" && op !== "/") return left;
      this.pos++;
      const right = this.unary();
      if (op === "*") {
        if (isNumber(right)) left = scale(left, right[""] ?? 0);
        else if (isNumber(left)) left = scale(right, left[""] ?? 0);
        else throw new Error(`cannot multiply two lengths in ${this.text}`);
      } else {
        if (!isNumber(right)) throw new Error(`cannot divide by a length in ${this.text}`);
        const divisor = right[""] ?? 1;
        left = Object.fromEntries(Object.entries(left).map(([k, v]) => [k, v / divisor]));
      }
    }
  }
  unary() {
    this.blank();
    const sign = this.text[this.pos];
    if ((sign === "+" || sign === "-") && !/[\d.]/.test(this.text[this.pos + 1] ?? "")) {
      this.pos++;
      const value = this.unary();
      return sign === "-" ? scale(value, -1) : value;
    }
    return this.primary();
  }
  primary() {
    this.blank();
    const rest = this.text.slice(this.pos);
    const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i.exec(rest);
    if (number) {
      this.pos += number[0].length;
      const n = Number(number[0]);
      const unit = /^(%|[a-z]+)/i.exec(this.text.slice(this.pos));
      if (!unit) return { "": n };
      this.pos += unit[0].length;
      return this.dimension(n, unit[0].toLowerCase());
    }
    if (rest[0] === "(") {
      this.pos++;
      const inner = this.sum();
      this.blank();
      if (this.text[this.pos] !== ")") throw new Error(`missing ) in ${this.text}`);
      this.pos++;
      return inner;
    }
    const ident = /^[a-z][\w-]*/i.exec(rest);
    if (!ident) throw new Error(`unexpected ${rest.slice(0, 12)} in ${this.text}`);
    const name = ident[0].toLowerCase();
    this.pos += ident[0].length;
    if (this.text[this.pos] === "(") {
      const close = closingParen(this.text, this.pos);
      if (close < 0) throw new Error(`missing ) in ${this.text}`);
      const inner = this.text.slice(this.pos + 1, close);
      this.pos = close + 1;
      return this.call(name, inner);
    }
    if (name === "infinity") return { "": Number.POSITIVE_INFINITY };
    if (name === "pi") return { "": Math.PI };
    if (name === "e") return { "": Math.E };
    if (name === "hairline") return { hairline: 1 };
    throw new Error(`${ident[0]} is not a number or a length`);
  }
  dimension(n, unit) {
    if (unit === "%") return { "%": n };
    if (unit === "rem") return { px: n * this.remPx };
    if (unit === "em") return { em: n };
    const absolute = Object.hasOwn(ABSOLUTE_PX, unit) ? ABSOLUTE_PX[unit] : void 0;
    if (absolute !== void 0) return { px: n * absolute };
    if (WINDOW_WIDTH_UNITS.has(unit)) return { vw: n };
    if (WINDOW_HEIGHT_UNITS.has(unit)) return { vh: n };
    if (unit === "hairline") return { hairline: n };
    if (unit === "deg") return { deg: n };
    if (unit === "grad") return { deg: n * 0.9 };
    if (unit === "rad") return { deg: n * 180 / Math.PI };
    if (unit === "turn") return { deg: n * 360 };
    throw new Error(`the unit ${unit} is not supported`);
  }
  sub(text) {
    const result = new _Evaluator(text, this.remPx).run();
    if ("error" in result) throw new Error(result.error);
    return result.q;
  }
  call(name, inner) {
    if (name === "calc") return this.sub(inner);
    if (name === "env") {
      const [first] = splitTop(inner, ",");
      const trimmedFirst = (first ?? "").trim();
      if (trimmedFirst === "hairline") return { hairline: 1 };
      const match = /^safe-area-inset-(top|right|bottom|left)$/.exec(trimmedFirst);
      if (!match) throw new Error(`env(${first ?? ""}) is not supported (only safe-area insets and hairline are)`);
      return { [match[1]]: 1 };
    }
    if (name === "min" || name === "max" || name === "clamp") {
      const args = splitTop(inner, ",").map((arg) => this.sub(arg));
      const unit = singleUnit(args);
      if (unit === null || INSETS.some((side) => side === unit) || unit === "vw" || unit === "vh" || unit === "hairline") {
        throw new Error(`${name}() over different units, or over the device's insets or window, cannot be resolved at build time`);
      }
      const values = args.map((arg) => arg[unit] ?? 0);
      let result;
      if (name === "min") result = Math.min(...values);
      else if (name === "max") result = Math.max(...values);
      else {
        if (values.length !== 3) throw new Error("clamp() takes three arguments");
        result = Math.max(values[0], Math.min(values[1], values[2]));
      }
      return { [unit]: result };
    }
    throw new Error(`${name}() is not supported`);
  }
};
function singleUnit(args) {
  let unit = null;
  for (const arg of args) {
    const keys = Object.keys(arg);
    if (keys.length !== 1) return null;
    if (unit !== null && unit !== keys[0]) return null;
    unit = keys[0];
  }
  return unit;
}
var DEVICE_UNITS = /* @__PURE__ */ new Set(["vw", "vh", "hairline", ...INSETS]);
function quantityToDynamic(q) {
  const dims = Object.keys(q).filter((k) => q[k] !== 0);
  for (const k of dims) if (k !== "px" && !DEVICE_UNITS.has(k)) return null;
  for (const k of dims) if (!Number.isFinite(q[k])) return null;
  const px = clean(q.px ?? 0);
  const others = dims.filter((k) => k !== "px");
  if (others.length === 0) return { px };
  if (others.length === 1) {
    const unit = others[0];
    const amount = q[unit];
    const add = px !== 0 ? { add: px } : {};
    if (unit === "hairline") return { hairline: clean(amount), ...add };
    if (unit === "vw" || unit === "vh") return { window: unit === "vw" ? "width" : "height", scale: clean(amount / 100), ...add };
    const inset = unit;
    return { inset, ...amount !== 1 ? { scale: clean(amount) } : {}, ...add };
  }
  const terms = others.map((unit) => {
    const amount = q[unit];
    if (unit === "hairline") return { hairline: clean(amount) };
    if (unit === "vw" || unit === "vh") return { window: unit === "vw" ? "width" : "height", scale: clean(amount / 100) };
    const inset = unit;
    return { inset, ...amount !== 1 ? { scale: clean(amount) } : {} };
  });
  return { terms, ...px !== 0 ? { add: px } : {} };
}
function scaleDynamic(node, factor) {
  if (factor === 1) return node;
  if ("px" in node) return { px: clean(node.px * factor) };
  if ("hairline" in node) return { hairline: clean(node.hairline * factor), ...node.add !== void 0 ? { add: clean(node.add * factor) } : {} };
  if ("window" in node) return { window: node.window, scale: clean(node.scale * factor), ...node.add !== void 0 ? { add: clean(node.add * factor) } : {} };
  if ("inset" in node) {
    const nextScale = clean((node.scale ?? 1) * factor);
    return { inset: node.inset, ...nextScale !== 1 ? { scale: nextScale } : {}, ...node.add !== void 0 ? { add: clean(node.add * factor) } : {} };
  }
  if ("terms" in node) {
    const scaled = [];
    for (const term of node.terms) {
      const s = scaleDynamic(term, factor);
      if (s === null) return null;
      scaled.push(s);
    }
    return { terms: scaled, ...node.add !== void 0 ? { add: clean(node.add * factor) } : {} };
  }
  if (factor >= 0) {
    const scaled = [];
    for (const arg of node.args) {
      const s = scaleDynamic(arg, factor);
      if (s === null) return null;
      scaled.push(s);
    }
    return { op: node.op, args: scaled };
  }
  return null;
}
function addDynamic(a, b) {
  if ("px" in a && "px" in b) return { px: clean(a.px + b.px) };
  if ("px" in b) {
    if ("hairline" in a) return { ...a, add: clean((a.add ?? 0) + b.px) };
    if ("window" in a) return { ...a, add: clean((a.add ?? 0) + b.px) };
    if ("inset" in a) return { ...a, add: clean((a.add ?? 0) + b.px) };
    if ("terms" in a) return { ...a, add: clean((a.add ?? 0) + b.px) };
    return { terms: [a], add: b.px };
  }
  if ("px" in a) return addDynamic(b, a);
  const aTerms = "terms" in a ? a.terms : [a];
  const bTerms = "terms" in b ? b.terms : [b];
  const add = clean(("terms" in a ? a.add ?? 0 : 0) + ("terms" in b ? b.add ?? 0 : 0));
  return { terms: [...aTerms, ...bTerms], ...add !== 0 ? { add } : {} };
}
var DynamicEvaluator = class _DynamicEvaluator {
  constructor(text, remPx) {
    this.text = text;
    this.remPx = remPx;
  }
  text;
  remPx;
  pos = 0;
  run() {
    const value = this.sum();
    this.blank();
    return this.pos === this.text.length ? value : null;
  }
  blank() {
    while (this.pos < this.text.length && /\s/.test(this.text[this.pos])) this.pos++;
  }
  sum() {
    let left = this.product();
    if (left === null) return null;
    while (true) {
      this.blank();
      const op = this.text[this.pos];
      if (op !== "+" && op !== "-") return left;
      this.pos++;
      const right = this.product();
      if (right === null) return null;
      const rhs = op === "-" ? scaleDynamic(right, -1) : right;
      if (rhs === null) return null;
      left = addDynamic(left, rhs);
    }
  }
  product() {
    let left = this.unary();
    if (left === null) return null;
    while (true) {
      this.blank();
      const op = this.text[this.pos];
      if (op !== "*" && op !== "/") return left;
      this.pos++;
      const right = this.unary();
      if (right === null) return null;
      if (op === "*") {
        if ("px" in right) {
          left = scaleDynamic(left, right.px);
          if (left === null) return null;
        } else if ("px" in left) {
          left = scaleDynamic(right, left.px);
          if (left === null) return null;
        } else return null;
      } else {
        if (!("px" in right) || right.px === 0) return null;
        left = scaleDynamic(left, 1 / right.px);
        if (left === null) return null;
      }
    }
  }
  unary() {
    this.blank();
    const sign = this.text[this.pos];
    if ((sign === "+" || sign === "-") && !/[\d.]/.test(this.text[this.pos + 1] ?? "")) {
      this.pos++;
      const inner = this.unary();
      if (inner === null) return null;
      return sign === "-" ? scaleDynamic(inner, -1) : inner;
    }
    return this.primary();
  }
  primary() {
    this.blank();
    const rest = this.text.slice(this.pos);
    const num = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i.exec(rest);
    if (num) {
      this.pos += num[0].length;
      const n = Number(num[0]);
      const unit = /^(%|[a-z]+)/i.exec(this.text.slice(this.pos));
      if (!unit) return { px: clean(n) };
      this.pos += unit[0].length;
      const u = unit[0].toLowerCase();
      if (u === "rem") return { px: clean(n * this.remPx) };
      const abs = Object.hasOwn(ABSOLUTE_PX, u) ? ABSOLUTE_PX[u] : void 0;
      if (abs !== void 0) return { px: clean(n * abs) };
      if (WINDOW_WIDTH_UNITS.has(u)) return { window: "width", scale: clean(n / 100) };
      if (WINDOW_HEIGHT_UNITS.has(u)) return { window: "height", scale: clean(n / 100) };
      if (u === "hairline") return { hairline: clean(n) };
      return null;
    }
    if (rest[0] === "(") {
      this.pos++;
      const inner2 = this.sum();
      this.blank();
      if (inner2 === null || this.text[this.pos] !== ")") return null;
      this.pos++;
      return inner2;
    }
    const ident = /^[a-z][\w-]*/i.exec(rest);
    if (!ident) return null;
    const name = ident[0].toLowerCase();
    this.pos += ident[0].length;
    if (name === "hairline" && this.text[this.pos] !== "(") return { hairline: 1 };
    if (this.text[this.pos] !== "(") return null;
    const close = closingParen(this.text, this.pos);
    if (close < 0) return null;
    const inner = this.text.slice(this.pos + 1, close);
    this.pos = close + 1;
    if (name === "calc") return new _DynamicEvaluator(inner.trim(), this.remPx).run();
    if (name === "env") {
      const [first] = splitTop(inner, ",");
      const trimmedFirst = (first ?? "").trim();
      if (trimmedFirst === "hairline") return { hairline: 1 };
      const match = /^safe-area-inset-(top|right|bottom|left)$/.exec(trimmedFirst);
      if (!match) return null;
      return { inset: match[1] };
    }
    if (name === "min" || name === "max" || name === "clamp") {
      const parts = splitTop(inner, ",");
      if (name === "clamp" && parts.length !== 3) return null;
      if (parts.length < 2) return null;
      const args = [];
      for (const part of parts) {
        const parsed = new _DynamicEvaluator(part.trim(), this.remPx).run();
        if (parsed === null) return null;
        args.push(parsed);
      }
      if (args.every((arg) => "px" in arg)) {
        const vals = args.map((a) => a.px);
        const folded = name === "min" ? Math.min(...vals) : name === "max" ? Math.max(...vals) : Math.max(vals[0], Math.min(vals[1], vals[2]));
        return { px: clean(folded) };
      }
      return { op: name, args };
    }
    return null;
  }
};
function evaluate(text, remPx) {
  return new Evaluator(text.trim(), remPx).run();
}
function evaluateLength(text, remPx, options) {
  const evaluated = evaluate(text, remPx);
  if ("q" in evaluated) return toLength(evaluated.q, options);
  const trimmed = text.trim();
  if (/\b(?:min|max|clamp)\s*\(/i.test(trimmed)) {
    const dyn = new DynamicEvaluator(trimmed, remPx).run();
    if (dyn !== null) return "px" in dyn ? { value: dyn.px } : { dynamic: dyn };
  }
  return { error: evaluated.error };
}
function toLength(q, options) {
  const dims = Object.keys(q).filter((k) => q[k] !== 0);
  if (dims.includes("")) return { error: "a number without a unit is not a length" };
  if (dims.includes("deg")) return { error: "an angle is not a length" };
  if (dims.includes("em")) return { error: "em is relative to the font size and is not supported here" };
  for (const k of dims) if (!Number.isFinite(q[k])) return { error: "an infinite length" };
  if (dims.length === 0) return { value: 0 };
  const px = q.px ?? 0;
  const others = dims.filter((k) => k !== "px");
  if (others.length === 0) return { value: clean(px) };
  if (others.length > 1) {
    const dyn = quantityToDynamic(q);
    if (dyn !== null) return "px" in dyn ? { value: dyn.px } : { dynamic: dyn };
    return { error: `mixes ${others.join(" and ")}${px !== 0 ? " and px" : ""}, which cannot be one value` };
  }
  const unit = others[0];
  const amount = q[unit];
  if (unit === "%") {
    if (px !== 0) return { error: "mixes a percentage and a length, which needs the parent's size" };
    return options.percent ? { value: `${Number(amount.toFixed(6))}%` } : { error: "a percentage is not supported here" };
  }
  const add = px !== 0 ? { add: clean(px) } : {};
  if (unit === "hairline") return { dynamic: { hairline: clean(amount), ...add } };
  if (unit === "vw" || unit === "vh") return { dynamic: { window: unit === "vw" ? "width" : "height", scale: clean(amount / 100), ...add } };
  const inset = unit;
  return { dynamic: { inset, ...amount !== 1 ? { scale: clean(amount) } : {}, ...add } };
}
function toNumber(q, options = {}) {
  const dims = Object.keys(q).filter((k) => q[k] !== 0);
  let value;
  if (dims.length === 0) value = 0;
  else if (dims.length === 1 && dims[0] === "") value = q[""];
  else if (dims.length === 1 && dims[0] === "%" && options.percent) value = q["%"] / 100;
  else return { error: "not a number" };
  return Number.isFinite(value) ? { value: clean(value) } : { error: "an infinite number" };
}
function toAngle(q) {
  const dims = Object.keys(q).filter((k) => q[k] !== 0);
  if (dims.length === 0) return { value: "0deg" };
  if (dims.length === 1 && dims[0] === "deg") return { value: `${clean(q.deg)}deg` };
  return { error: "not an angle" };
}

// src/css/properties.ts
var emptyResult = () => ({ style: {}, dynamic: {}, fontRelative: {} });
var isEmptyResult = (result) => Object.keys(result.style).length + Object.keys(result.dynamic).length + Object.keys(result.fontRelative).length === 0;
function own(table, key) {
  return Object.hasOwn(table, key) ? table[key] : void 0;
}
var Declaration = class {
  // Fields, not parameter properties: Node strips the types of a file it loads itself (the transformer from the sources, `lower-html.ts` through `inline.ts`) and does not do those.
  property;
  env;
  out;
  report;
  constructor(property, env, out, report) {
    this.property = property;
    this.env = env;
    this.out = out;
    this.report = report;
  }
  fail(reason) {
    this.report(this.property, reason);
  }
  // A later declaration of the same key replaces an earlier one, whichever of the three places the earlier one put it in.
  set(key, value) {
    delete this.out.dynamic[key];
    if (key === "lineHeight" || key === "letterSpacing") delete this.out.fontRelative[key];
    this.out.style[key] = value;
  }
  setDynamic(key, value) {
    delete this.out.style[key];
    this.out.dynamic[key] = value;
  }
  setRelative(key, value) {
    delete this.out.style[key];
    this.out.fontRelative[key] = value;
  }
  /** Writes a length to `key`: dp, a percentage string, a keyword (`null` for one that resets the key), or a dynamic value. Returns false (after reporting) when it is none of them. */
  length(key, text, options = {}) {
    const keyword = options.keywords === void 0 ? void 0 : own(options.keywords, text.trim().toLowerCase());
    if (keyword !== void 0) {
      this.set(key, keyword);
      return true;
    }
    if (/^[a-z][a-z-]*$/i.test(text.trim()) && !/^(infinity|pi|e|hairline)$/i.test(text.trim())) return this.bad(`${text} has no React Native equivalent`);
    const length = evaluateLength(text, this.env.remPx, { percent: options.percent === true });
    if ("error" in length) return this.bad(`${text}: ${length.error}`);
    if ("dynamic" in length) this.setDynamic(key, length.dynamic);
    else this.set(key, length.value);
    return true;
  }
  number(key, text, options = {}) {
    const evaluated = evaluate(text, this.env.remPx);
    if ("error" in evaluated) return this.bad(evaluated.error);
    const number = toNumber(evaluated.q, options);
    if ("error" in number) return this.bad(`${text} is not a number`);
    this.set(key, number.value);
    return true;
  }
  color(keys, text, options = {}) {
    const color = convertColor(text, options);
    if ("error" in color) return this.bad(color.error);
    for (const key of keys) this.set(key, color.color);
    return true;
  }
  keyword(key, text, map) {
    const value = own(map, text.trim().toLowerCase());
    if (value === void 0) return this.bad(`${text} has no React Native equivalent`);
    this.set(key, value);
    return true;
  }
  quantity(text) {
    const evaluated = evaluate(text, this.env.remPx);
    if ("error" in evaluated) {
      this.bad(evaluated.error);
      return null;
    }
    return evaluated.q;
  }
  bad(reason) {
    this.fail(reason);
    return false;
  }
};
var same = (...words) => Object.fromEntries(words.map((word) => [word, word]));
function around(parts) {
  const [a, b, c, d] = parts;
  if (a === void 0 || parts.length > 4) return null;
  if (b === void 0) return [a, a, a, a];
  if (c === void 0) return [a, b, a, b];
  if (d === void 0) return [a, b, c, b];
  return [a, b, c, d];
}
function pair(parts) {
  const [a, b] = parts;
  if (a === void 0 || parts.length > 2) return null;
  return [a, b ?? a];
}
function edges(keys, write) {
  return (d, text) => {
    const values = around(splitTop(text, " "));
    if (values === null) return d.fail(`${text} is not one to four values`);
    for (const [i, key] of keys.entries()) write(d, key, values[i]);
  };
}
function twoEdges(keys, write) {
  return (d, text) => {
    const values = pair(splitTop(text, " "));
    if (values === null) return d.fail(`${text} is not one or two values`);
    for (const [i, key] of keys.entries()) write(d, key, values[i]);
  };
}
function one(key, write) {
  return (d, text) => write(d, key, text);
}
var spacing = (d, key, text) => d.length(key, text, { percent: true });
var margin = (d, key, text) => d.length(key, text, { percent: true, keywords: { auto: "auto" } });
var sizing = (d, key, text) => d.length(key, text, { percent: true, keywords: { auto: "auto" } });
var maxSizing = (d, key, text) => d.length(key, text, { percent: true, keywords: { auto: "auto", none: null } });
var borderWidth = (d, key, text) => d.length(key, text, { keywords: { thin: 1, medium: 3, thick: 5 } });
var borderColor = (d, key, text) => void d.color([key], text);
var radius = (d, key, text) => {
  const q = d.quantity(text);
  if (q === null) return;
  const px = q.px ?? 0;
  if (Object.keys(q).length === 1 && "px" in q && px > 1e6) d.set(key, 9999);
  else d.length(key, text, { percent: true });
};
var SIDE_KEYS = (prefix, suffix = "") => [`${prefix}Top${suffix}`, `${prefix}Right${suffix}`, `${prefix}Bottom${suffix}`, `${prefix}Left${suffix}`];
function boxFamily(prefix, cssPrefix, suffix, cssSuffix, write, handlers2) {
  const [top, right, bottom, left] = SIDE_KEYS(prefix, suffix);
  const sides = [top, right, bottom, left];
  handlers2[`${cssPrefix}${cssSuffix}`] = edges(sides, write);
  for (const [name, key] of [["top", top], ["right", right], ["bottom", bottom], ["left", left]]) handlers2[`${cssPrefix}-${name}${cssSuffix}`] = one(key, write);
  handlers2[`${cssPrefix}-inline${cssSuffix}`] = twoEdges([left, right], write);
  handlers2[`${cssPrefix}-block${cssSuffix}`] = twoEdges([top, bottom], write);
  handlers2[`${cssPrefix}-inline-start${cssSuffix}`] = one(`${prefix}Start${suffix}`, write);
  handlers2[`${cssPrefix}-inline-end${cssSuffix}`] = one(`${prefix}End${suffix}`, write);
  handlers2[`${cssPrefix}-block-start${cssSuffix}`] = one(top, write);
  handlers2[`${cssPrefix}-block-end${cssSuffix}`] = one(bottom, write);
}
var handlers = {};
boxFamily("padding", "padding", "", "", spacing, handlers);
boxFamily("margin", "margin", "", "", margin, handlers);
boxFamily("border", "border", "Width", "-width", borderWidth, handlers);
boxFamily("border", "border", "Color", "-color", borderColor, handlers);
{
  const keys = ["top", "right", "bottom", "left"];
  handlers.inset = edges(keys, sizing);
  for (const key of keys) handlers[key] = one(key, sizing);
  handlers["inset-inline"] = twoEdges(["left", "right"], sizing);
  handlers["inset-block"] = twoEdges(["top", "bottom"], sizing);
  handlers["inset-inline-start"] = one("start", sizing);
  handlers["inset-inline-end"] = one("end", sizing);
  handlers["inset-block-start"] = one("top", sizing);
  handlers["inset-block-end"] = one("bottom", sizing);
}
for (const [property, key] of [["width", "width"], ["height", "height"], ["min-width", "minWidth"], ["min-height", "minHeight"]]) {
  handlers[property] = one(key, sizing);
}
handlers["max-width"] = one("maxWidth", maxSizing);
handlers["max-height"] = one("maxHeight", maxSizing);
handlers["border-radius"] = (d, text) => {
  if (text.includes("/")) return d.fail("elliptical radii (a / b) are not supported");
  const values = around(splitTop(text, " "));
  if (values === null) return d.fail(`${text} is not one to four values`);
  const keys = ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius"];
  for (const [i, key] of keys.entries()) radius(d, key, values[i]);
};
for (const [property, key] of [
  ["border-top-left-radius", "borderTopLeftRadius"],
  ["border-top-right-radius", "borderTopRightRadius"],
  ["border-bottom-right-radius", "borderBottomRightRadius"],
  ["border-bottom-left-radius", "borderBottomLeftRadius"],
  ["border-start-start-radius", "borderStartStartRadius"],
  ["border-start-end-radius", "borderStartEndRadius"],
  ["border-end-start-radius", "borderEndStartRadius"],
  ["border-end-end-radius", "borderEndEndRadius"]
]) {
  handlers[property] = (d, text) => {
    if (splitTop(text, " ").length > 1) return d.fail("elliptical radii (two values) are not supported");
    radius(d, key, text);
  };
}
function noBorder(d) {
  d.set("borderStyle", null);
  for (const key of SIDE_KEYS("border", "Width")) d.set(key, 0);
}
handlers["border-style"] = (d, text) => {
  const values = splitTop(text, " ");
  if (values.some((value) => value !== values[0])) return d.fail("a different border style per side is not supported");
  if (values[0] === "none" || values[0] === "hidden") return noBorder(d);
  d.keyword("borderStyle", values[0] ?? "", same("solid", "dashed", "dotted"));
};
for (const side of ["top", "right", "bottom", "left", "inline", "block", "inline-start", "inline-end", "block-start", "block-end"]) {
  handlers[`border-${side}-style`] = (d) => d.fail("a border style per side is not supported (React Native has one borderStyle)");
}
function borderShorthand(widthKeys, colorKeys) {
  return (d, text) => {
    for (const part of splitTop(text, " ")) {
      const word = part.toLowerCase();
      if (word === "solid" || word === "dashed" || word === "dotted") d.set("borderStyle", word);
      else if (word === "none" || word === "hidden") {
        d.set("borderStyle", null);
        for (const key of widthKeys) d.set(key, 0);
      } else if (["double", "groove", "ridge", "inset", "outset"].includes(word)) d.fail(`border style ${word} is not supported`);
      else if (["thin", "medium", "thick"].includes(word) || "q" in evaluate(part, d.env.remPx)) for (const key of widthKeys) borderWidth(d, key, part);
      else d.color([...colorKeys], part);
    }
  };
}
handlers.border = borderShorthand(SIDE_KEYS("border", "Width"), SIDE_KEYS("border", "Color"));
for (const side of ["Top", "Right", "Bottom", "Left"]) handlers[`border-${side.toLowerCase()}`] = borderShorthand([`border${side}Width`], [`border${side}Color`]);
handlers["border-inline"] = borderShorthand(["borderLeftWidth", "borderRightWidth"], ["borderLeftColor", "borderRightColor"]);
handlers["border-block"] = borderShorthand(["borderTopWidth", "borderBottomWidth"], ["borderTopColor", "borderBottomColor"]);
handlers["background-color"] = (d, text) => void d.color(["backgroundColor"], text);
handlers["background-image"] = (d, text) => {
  const trimmed = text.trim();
  if (trimmed.toLowerCase() === "none") {
    d.set("backgroundImage", null);
    return;
  }
  if (/^linear-gradient\(/i.test(trimmed)) {
    d.set("backgroundImage", trimmed);
    return;
  }
  d.fail("only linear-gradient() or none is supported for background-image");
};
handlers.color = (d, text) => void d.color(["color"], text);
handlers["placeholder-text-color"] = (d, text) => void d.color(["placeholderTextColor"], text);
handlers.background = (d, text) => {
  const trimmed = text.trim();
  if (/^linear-gradient\(/i.test(trimmed)) {
    d.set("backgroundImage", trimmed);
    return;
  }
  if (splitTop(text, " ").length > 1 || /^(url|radial-gradient|conic-gradient)\(/i.test(trimmed)) return d.fail("only a background color or linear-gradient() is supported");
  d.color(["backgroundColor"], text);
};
handlers.display = (d, text) => {
  const word = text.trim().toLowerCase();
  if (word === "-webkit-box") {
    d.set("display", "flex");
    d.set("htmlDisplay", "block");
    return;
  }
  if (d.keyword("display", text, { flex: "flex", "inline-flex": "flex", grid: "flex", "inline-grid": "flex", block: "flex", "inline-block": "flex", inline: "flex", "flow-root": "flex", none: "none", contents: "contents" })) d.set("htmlDisplay", word);
};
handlers.position = (d, text) => void d.keyword("position", text, same("absolute", "relative", "static"));
handlers.direction = (d, text) => void d.keyword("direction", text, same("ltr", "rtl"));
handlers["z-index"] = (d, text) => text.trim() === "auto" ? d.set("zIndex", null) : void d.number("zIndex", text);
handlers.overflow = (d, text) => {
  const values = splitTop(text, " ");
  if (values.length > 1 && values[0] !== values[1]) return d.fail("a different overflow per axis is not supported");
  d.keyword("overflow", values[0] ?? "", { visible: "visible", hidden: "hidden", clip: "hidden", scroll: "scroll", auto: "scroll" });
};
handlers["object-fit"] = (d, text) => void d.keyword("resizeMode", text, { cover: "cover", contain: "contain", fill: "stretch", none: "center", "scale-down": "center" });
handlers.opacity = (d, text) => void d.number("opacity", text, { percent: true });
handlers["flex-direction"] = (d, text) => void d.keyword("flexDirection", text, same("row", "row-reverse", "column", "column-reverse"));
handlers["flex-wrap"] = (d, text) => void d.keyword("flexWrap", text, same("wrap", "nowrap", "wrap-reverse"));
handlers["flex-grow"] = (d, text) => void d.number("flexGrow", text);
handlers["flex-shrink"] = (d, text) => void d.number("flexShrink", text);
handlers["flex-basis"] = (d, text) => void d.length("flexBasis", text, { percent: true, keywords: { auto: "auto" } });
handlers.flex = (d, text) => {
  const word = text.trim().toLowerCase();
  const presets = { none: [0, 0, "auto"], auto: [1, 1, "auto"], initial: [0, 1, "auto"] };
  const preset = own(presets, word);
  if (preset !== void 0) {
    d.set("flexGrow", preset[0]);
    d.set("flexShrink", preset[1]);
    d.set("flexBasis", preset[2]);
    return;
  }
  const parts = splitTop(text, " ");
  const isFactor = (part) => /^[+-]?(\d+\.?\d*|\.\d+)$/.test(part) || /^calc\(\s*[\d.\s*/+-]+\)$/.test(part);
  const factors = [];
  while (parts.length > 0 && factors.length < 2 && isFactor(parts[0])) factors.push(parts.shift());
  if (parts.length > 1) return d.fail(`${text} is not a flex shorthand`);
  d.number("flexGrow", factors[0] ?? "1");
  d.number("flexShrink", factors[1] ?? "1");
  if (parts[0] === void 0) return d.set("flexBasis", 0);
  d.length("flexBasis", parts[0], { percent: true, keywords: { auto: "auto" } });
  if (d.out.style.flexBasis === "0%") d.set("flexBasis", 0);
};
handlers["align-items"] = (d, text) => void d.keyword("alignItems", text, { "flex-start": "flex-start", start: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", stretch: "stretch", normal: "stretch", baseline: "baseline" });
handlers["align-self"] = (d, text) => void d.keyword("alignSelf", text, { auto: "auto", "flex-start": "flex-start", start: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", stretch: "stretch", baseline: "baseline" });
handlers["align-content"] = (d, text) => {
  d.keyword("alignContent", text, { "flex-start": "flex-start", start: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", stretch: "stretch", normal: "stretch", "space-between": "space-between", "space-around": "space-around", "space-evenly": "space-evenly" });
};
handlers["justify-content"] = (d, text) => {
  d.keyword("justifyContent", text, { "flex-start": "flex-start", start: "flex-start", normal: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", "space-between": "space-between", "space-around": "space-around", "space-evenly": "space-evenly" });
};
var PLACE_ITEM_MAP = { "flex-start": "flex-start", start: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", stretch: "stretch", normal: "stretch", baseline: "baseline" };
var PLACE_CONTENT_MAP = { "flex-start": "flex-start", start: "flex-start", normal: "flex-start", "flex-end": "flex-end", end: "flex-end", center: "center", stretch: "stretch", "space-between": "space-between", "space-around": "space-around", "space-evenly": "space-evenly" };
handlers["place-items"] = (d, text) => {
  const parts = splitTop(text.toLowerCase(), " ");
  if (parts.length < 1 || parts.length > 2) return d.fail(`place-items: ${text} has no React Native equivalent`);
  const align = own(PLACE_ITEM_MAP, parts[0]);
  const justify = parts[1] !== void 0 ? own(PLACE_ITEM_MAP, parts[1]) : align;
  if (align === void 0 || justify === void 0) return d.fail(`place-items: ${text} has no React Native equivalent`);
  d.set("alignItems", align);
};
handlers["place-content"] = (d, text) => {
  const parts = splitTop(text.toLowerCase(), " ");
  if (parts.length < 1 || parts.length > 2) return d.fail(`place-content: ${text} has no React Native equivalent`);
  const align = own(PLACE_CONTENT_MAP, parts[0]);
  const justify = parts[1] !== void 0 ? own(PLACE_CONTENT_MAP, parts[1]) : align;
  if (align === void 0 || justify === void 0) return d.fail(`place-content: ${text} has no React Native equivalent`);
  d.set("alignContent", align);
  d.set("justifyContent", justify === "stretch" ? "flex-start" : justify);
};
handlers["grid-template-columns"] = (d, text) => {
  const normalized = text.trim().toLowerCase();
  if (normalized === "none") return d.set("gridCols", null);
  const rep = /^repeat\(\s*(\d+)\s*,\s*(?:minmax\(\s*0(?:px)?\s*,\s*1fr\s*\)|1fr)\s*\)$/.exec(normalized);
  if (rep !== null) {
    const count = Number(rep[1]);
    if (count >= 1 && count <= 24) return d.set("gridCols", count);
  }
  const tracks = splitTop(normalized, " ");
  if (tracks.length >= 1 && tracks.length <= 24 && tracks.every((t) => t === "1fr" || /^minmax\(\s*0(?:px)?\s*,\s*1fr\s*\)$/.test(t))) {
    return d.set("gridCols", tracks.length);
  }
  return d.fail(`grid-template-columns: ${text} is not supported (only equal-column repeat(N, minmax(0, 1fr)) or 1fr tracks)`);
};
handlers["grid-column"] = (d, text) => {
  const normalized = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (normalized === "auto") return d.set("gridColSpan", null);
  if (normalized === "1 / -1") return d.set("gridColSpan", -1);
  const span = /^span (\d+)(?: \/ span \1)?$/.exec(normalized);
  if (span !== null) {
    const count = Number(span[1]);
    if (count >= 1 && count <= 24) return d.set("gridColSpan", count);
  }
  return d.fail(`grid-column: ${text} is not supported (only span N and 1 / -1)`);
};
handlers.gap = (d, text) => {
  const values = pair(splitTop(text, " "));
  if (values === null) return d.fail(`${text} is not one or two values`);
  d.length("rowGap", values[0]);
  d.length("columnGap", values[1]);
};
handlers["row-gap"] = (d, text) => void d.length("rowGap", text);
handlers["column-gap"] = (d, text) => void d.length("columnGap", text);
handlers["aspect-ratio"] = (d, text) => {
  if (text.trim() === "auto") return d.set("aspectRatio", null);
  const [a, b, extra] = text.split("/");
  if (extra !== void 0 || a?.trim() === "auto") return d.fail(`${text} has no React Native equivalent`);
  const ratio = (part) => {
    const q = d.quantity(part);
    const n = q === null ? null : toNumber(q);
    return n === null || "error" in n ? null : n.value;
  };
  const numerator = ratio(a ?? "");
  const denominator = b === void 0 ? 1 : ratio(b);
  if (numerator === null || denominator === null || denominator === 0) return d.fail(`${text} is not a ratio`);
  d.set("aspectRatio", numerator / denominator);
};
handlers["font-size"] = (d, text) => void d.length("fontSize", text);
handlers["font-weight"] = (d, text) => {
  const word = text.trim().toLowerCase();
  if (word === "normal") return d.set("fontWeight", "400");
  if (word === "bold") return d.set("fontWeight", "700");
  const q = d.quantity(text);
  const n = q === null ? null : toNumber(q);
  if (n === null || "error" in n) return d.fail(`font-weight ${text} is not a number`);
  d.set("fontWeight", String(n.value));
};
handlers["font-style"] = (d, text) => void d.keyword("fontStyle", text, { normal: "normal", italic: "italic", oblique: "italic" });
var FONT_ALIASES = {
  "ui-monospace": "monospace",
  monospace: "monospace",
  "ui-serif": "serif",
  serif: "serif",
  "ui-sans-serif": "System",
  "sans-serif": "System",
  "ui-rounded": "System",
  "system-ui": "System",
  "-apple-system": "System",
  blinkmacsystemfont: "System"
};
var GENERIC_FONTS = /* @__PURE__ */ new Set([
  "sans-serif",
  "serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "ui-rounded",
  "-apple-system",
  "blinkmacsystemfont",
  "emoji",
  "math",
  "fangsong"
]);
handlers["font-family"] = (d, text) => {
  const parts = splitTop(text, ",").map((p) => p.replace(/^["']|["']$/g, "").trim()).filter((p) => p !== "");
  const first = parts[0];
  if (first === void 0) return d.fail("empty font-family");
  const aliased = own(FONT_ALIASES, first.toLowerCase());
  if (aliased !== void 0) {
    d.set("fontFamily", aliased);
    return;
  }
  const custom = [];
  for (const part of parts) {
    if (GENERIC_FONTS.has(part.toLowerCase())) continue;
    if (!custom.includes(part)) custom.push(part);
  }
  d.set("fontFamily", custom.length > 1 ? custom.join(", ") : custom[0] ?? first);
};
handlers["line-height"] = (d, text) => {
  if (text.trim().toLowerCase() === "normal") return d.set("lineHeight", null);
  const q = d.quantity(text);
  if (q === null) return;
  const dims = Object.keys(q).filter((k) => q[k] !== 0);
  if (dims.length === 1 && dims[0] === "") d.setRelative("lineHeight", clean(q[""]));
  else if (dims.length === 1 && dims[0] === "em") d.setRelative("lineHeight", clean(q.em));
  else if (dims.length === 1 && dims[0] === "%") d.setRelative("lineHeight", clean(q["%"] / 100));
  else d.length("lineHeight", text);
};
handlers["letter-spacing"] = (d, text) => {
  if (text.trim().toLowerCase() === "normal") return d.set("letterSpacing", 0);
  const q = d.quantity(text);
  if (q === null) return;
  const dims = Object.keys(q).filter((k) => q[k] !== 0);
  if (dims.length === 1 && dims[0] === "em") d.setRelative("letterSpacing", clean(q.em));
  else d.length("letterSpacing", text);
};
handlers["text-align"] = (d, text) => void d.keyword("textAlign", text, { left: "left", right: "right", center: "center", justify: "justify", start: "auto" });
handlers["text-transform"] = (d, text) => void d.keyword("textTransform", text, same("none", "uppercase", "lowercase", "capitalize"));
var decorationLine = (d, text) => {
  const words = splitTop(text.toLowerCase(), " ");
  if (words.some((word) => !["underline", "line-through", "none"].includes(word))) return d.fail(`${text} is not supported (underline, line-through and none are)`);
  d.set("textDecorationLine", words.join(" "));
};
handlers["text-decoration-line"] = decorationLine;
handlers["text-decoration"] = (d, text) => {
  if (splitTop(text, " ").length > 1) return d.fail("only the decoration line is supported in text-decoration");
  decorationLine(d, text);
};
handlers["white-space"] = (d, text) => {
  const word = text.trim().toLowerCase();
  if (word === "nowrap") d.set("numberOfLines", 1);
  else if (word === "normal") d.set("numberOfLines", null);
  else d.fail(`white-space: ${text} has no React Native equivalent`);
};
handlers["text-overflow"] = (d, text) => {
  const word = text.trim().toLowerCase();
  if (word === "ellipsis") d.set("ellipsizeMode", "tail");
  else if (word === "clip") d.set("ellipsizeMode", "clip");
  else d.fail(`text-overflow: ${text} has no React Native equivalent`);
};
handlers["-webkit-line-clamp"] = (d, text) => {
  const word = text.trim().toLowerCase();
  if (word === "none" || word === "unset") return d.set("numberOfLines", null);
  const n = Number(word);
  if (!Number.isInteger(n) || n < 1) return d.fail(`-webkit-line-clamp: ${text} is not a positive integer`);
  d.set("numberOfLines", n);
  d.set("ellipsizeMode", "tail");
};
handlers["-webkit-box-orient"] = (d, text) => {
  const word = text.trim().toLowerCase();
  if (word !== "vertical" && word !== "horizontal") d.fail(`-webkit-box-orient: ${text} is not supported`);
};
handlers.visibility = (d, text) => void d.keyword("visibility", text, same("visible", "hidden", "collapse"));
handlers["pointer-events"] = (d, text) => void d.keyword("pointerEvents", text, same("auto", "none", "box-none", "box-only"));
handlers["border-curve"] = (d, text) => void d.keyword("borderCurve", text, same("circular", "continuous"));
handlers["-rn-border-curve"] = handlers["border-curve"];
handlers["corner-shape"] = (d, text) => void d.keyword("borderCurve", text, { squircle: "continuous", round: "circular" });
var OUTLINE_WIDTH_KEYWORDS = { thin: 1, medium: 2, thick: 4 };
handlers["outline-width"] = (d, text) => void d.length("outlineWidth", text, { keywords: OUTLINE_WIDTH_KEYWORDS });
handlers["outline-style"] = (d, text) => {
  const word = text.trim().toLowerCase();
  if (word === "none") {
    d.set("outlineStyle", null);
    d.set("outlineWidth", 0);
    return;
  }
  d.keyword("outlineStyle", word, same("solid", "dashed", "dotted"));
};
handlers["outline-color"] = (d, text) => void d.color(["outlineColor"], text, { allowCurrentColor: true });
handlers["outline-offset"] = (d, text) => void d.length("outlineOffset", text);
handlers.outline = (d, text) => {
  const trimmed = text.trim().toLowerCase();
  if (trimmed === "none" || trimmed === "0") {
    d.set("outlineWidth", 0);
    d.set("outlineStyle", null);
    return;
  }
  for (const token of splitTop(text, " ")) {
    const lower = token.toLowerCase();
    if (lower === "none") {
      d.set("outlineStyle", null);
      d.set("outlineWidth", 0);
    } else if (lower === "solid" || lower === "dashed" || lower === "dotted") {
      d.set("outlineStyle", lower);
    } else if (Object.hasOwn(OUTLINE_WIDTH_KEYWORDS, lower)) {
      d.set("outlineWidth", OUTLINE_WIDTH_KEYWORDS[lower]);
    } else {
      const evaluated = evaluate(token, d.env.remPx);
      if ("q" in evaluated) {
        const len = toLength(evaluated.q, { percent: false });
        if ("value" in len) d.set("outlineWidth", len.value);
        else if ("dynamic" in len) d.setDynamic("outlineWidth", len.dynamic);
        else return d.fail(len.error);
      } else {
        const col = convertColor(token, { allowCurrentColor: true });
        if ("error" in col) return d.fail(`outline: ${col.error}`);
        d.set("outlineColor", col.color);
      }
    }
  }
};
handlers["--tw-ring-color"] = (d, text) => void d.color(["ring:color"], text, { allowCurrentColor: true });
handlers["--tw-ring-inset"] = (d, text) => {
  const word = text.trim().toLowerCase();
  if (word === "inset") d.set("ring:inset", "inset");
  else if (word === "" || word === "none") d.set("ring:inset", null);
  else d.fail(`--tw-ring-inset: ${text} is not supported`);
};
handlers["--tw-ring-offset-width"] = (d, text) => void d.length("ring:offsetWidth", text);
handlers["--tw-ring-offset-color"] = (d, text) => void d.color(["ring:offsetColor"], text, { allowCurrentColor: true });
handlers["--tw-drop-shadow-color"] = (d, text) => void d.color(["filter:dropShadowColor"], text);
handlers.fill = (d, text) => {
  if (text.trim().toLowerCase() === "none") return d.set("fill", "none");
  d.color(["fill"], text, { allowCurrentColor: true });
};
handlers.stroke = (d, text) => {
  if (text.trim().toLowerCase() === "none") return d.set("stroke", "none");
  d.color(["stroke"], text, { allowCurrentColor: true });
};
handlers["stroke-width"] = (d, text) => {
  const evaluated = evaluate(text, d.env.remPx);
  if ("error" in evaluated) return d.fail(evaluated.error);
  const num = toNumber(evaluated.q);
  if ("value" in num) return d.set("strokeWidth", num.value);
  const len = toLength(evaluated.q, { percent: false });
  if ("error" in len) return d.fail(len.error);
  if ("dynamic" in len) d.setDynamic("strokeWidth", len.dynamic);
  else d.set("strokeWidth", len.value);
};
var PREDEFINED_EASINGS = /* @__PURE__ */ new Set(["linear", "ease", "ease-in", "ease-out", "ease-in-out", "step-start", "step-end"]);
var STEP_MODIFIERS = /* @__PURE__ */ new Set(["jump-start", "jump-end", "jump-none", "jump-both", "start", "end"]);
function parseTimeMs(text) {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(ms|s)?$/i.exec(text.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const unit = (m[2] ?? "").toLowerCase();
  if (unit === "" && n !== 0) return null;
  const ms = unit === "s" ? clean(n * 1e3) : clean(n);
  return `${ms}ms`;
}
function parseTimingFunction(text) {
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();
  if (PREDEFINED_EASINGS.has(lower)) return lower;
  const cb = /^cubic-bezier\(\s*([^)]+)\s*\)$/i.exec(trimmed);
  if (cb) {
    const nums = splitTop(cb[1], ",").map((p) => Number(p.trim()));
    if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) return null;
    const [x1, y1, x2, y2] = nums;
    if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) return null;
    return { __easing: "cubicBezier", x1, y1, x2, y2 };
  }
  const st = /^steps\(\s*([^)]+)\s*\)$/i.exec(trimmed);
  if (st) {
    const parts = splitTop(st[1], ",").map((p) => p.trim());
    if (parts.length < 1 || parts.length > 2) return null;
    const stepsNumber = Number(parts[0]);
    const modifier = (parts[1] ?? "jump-end").toLowerCase();
    if (!Number.isInteger(stepsNumber) || stepsNumber <= 0 || !STEP_MODIFIERS.has(modifier)) return null;
    return { __easing: "steps", stepsNumber, modifier };
  }
  const lin = /^linear\(\s*([^)]+)\s*\)$/i.exec(trimmed);
  if (lin) {
    const points = [];
    for (const part of splitTop(lin[1], ",")) {
      const toks = splitTop(part.trim(), " ");
      const y = Number(toks[0]);
      if (!Number.isFinite(y)) return null;
      if (toks.length === 1) points.push(y);
      else if (toks.length === 2 && /%$/.test(toks[1])) points.push([y, toks[1]]);
      else return null;
    }
    return points.length > 0 ? { __easing: "linear", points } : null;
  }
  return null;
}
var TRANSITION_PROP_MAP = {
  all: ["all"],
  none: ["none"],
  opacity: ["opacity"],
  color: ["color"],
  "background-color": ["backgroundColor"],
  "box-shadow": ["boxShadow"],
  filter: ["filter"],
  transform: ["transform"],
  translate: ["transform"],
  scale: ["transform"],
  rotate: ["transform"],
  width: ["width"],
  height: ["height"],
  "min-width": ["minWidth"],
  "max-width": ["maxWidth"],
  "min-height": ["minHeight"],
  "max-height": ["maxHeight"],
  top: ["top"],
  right: ["right"],
  bottom: ["bottom"],
  left: ["left"],
  inset: ["top", "right", "bottom", "left"],
  "border-color": ["borderColor", "borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor", "borderStartColor", "borderEndColor"],
  "border-top-color": ["borderTopColor"],
  "border-right-color": ["borderRightColor"],
  "border-bottom-color": ["borderBottomColor"],
  "border-left-color": ["borderLeftColor"],
  "border-width": ["borderWidth", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"],
  "border-radius": ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius"],
  "outline-color": ["outlineColor"],
  "outline-width": ["outlineWidth"],
  "outline-offset": ["outlineOffset"],
  padding: ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"],
  margin: ["marginTop", "marginRight", "marginBottom", "marginLeft"],
  gap: ["rowGap", "columnGap"],
  "font-size": ["fontSize"],
  "letter-spacing": ["letterSpacing"],
  "line-height": ["lineHeight"],
  flex: ["flexGrow", "flexShrink", "flexBasis"],
  "flex-grow": ["flexGrow"],
  "flex-shrink": ["flexShrink"],
  "flex-basis": ["flexBasis"],
  "z-index": ["zIndex"]
};
function mapTransitionProps(list) {
  const out = [];
  for (const part of splitTop(list, ",")) {
    const key = part.trim().toLowerCase();
    if (key === "") continue;
    const mapped = own(TRANSITION_PROP_MAP, key);
    if (mapped !== void 0) {
      for (const rnKey of mapped) if (!out.includes(rnKey)) out.push(rnKey);
    }
  }
  return out;
}
handlers["transition-property"] = (d, text) => {
  const mapped = mapTransitionProps(text);
  if (mapped.length === 0) return d.fail(`transition-property: ${text} has no supported React Native properties`);
  d.set("transitionProperty", mapped.length === 1 ? mapped[0] : mapped);
};
handlers["transition-duration"] = (d, text) => {
  const parsed = splitTop(text, ",").map((p) => parseTimeMs(p)).filter((p) => p !== null);
  if (parsed.length === 0) return d.fail(`transition-duration: ${text} is not a valid time`);
  d.set("transitionDuration", parsed.length === 1 ? parsed[0] : parsed);
};
handlers["transition-delay"] = (d, text) => {
  const parsed = splitTop(text, ",").map((p) => parseTimeMs(p)).filter((p) => p !== null);
  if (parsed.length === 0) return d.fail(`transition-delay: ${text} is not a valid time`);
  d.set("transitionDelay", parsed.length === 1 ? parsed[0] : parsed);
};
handlers["transition-timing-function"] = (d, text) => {
  const parsed = splitTop(text, ",").map((p) => parseTimingFunction(p));
  if (parsed.length === 0 || parsed.some((p) => p === null)) return d.fail(`transition-timing-function: ${text} is not supported`);
  d.set("transitionTimingFunction", parsed.length === 1 ? parsed[0] : parsed);
};
handlers["transition-behavior"] = (d, text) => {
  const vals = splitTop(text.toLowerCase(), ",").map((v) => v.trim());
  if (vals.length === 0 || vals.some((v) => v !== "normal" && v !== "allow-discrete")) return d.fail(`transition-behavior: ${text} is not supported`);
  d.set("transitionBehavior", vals.length === 1 ? vals[0] : vals);
};
handlers.transition = (d, text) => {
  if (text.trim().toLowerCase() === "none") {
    d.set("transitionProperty", "none");
    return;
  }
  const props = [];
  const durations = [];
  const timings = [];
  const delays = [];
  for (const item of splitTop(text, ",")) {
    let propList = ["all"];
    let dur;
    let del;
    let timing;
    let unknownProp = false;
    for (const token of splitTop(item, " ")) {
      const time = parseTimeMs(token);
      if (time !== null) {
        if (dur === void 0) dur = time;
        else if (del === void 0) del = time;
        continue;
      }
      const ease = parseTimingFunction(token);
      if (ease !== null) {
        timing = ease;
        continue;
      }
      const lower = token.toLowerCase();
      if (lower === "normal" || lower === "allow-discrete") continue;
      const mapped = own(TRANSITION_PROP_MAP, lower);
      if (mapped !== void 0) propList = mapped;
      else unknownProp = true;
    }
    if (unknownProp && propList[0] === "all") continue;
    for (const rnProp of propList) {
      props.push(rnProp);
      durations.push(dur ?? "0ms");
      timings.push(timing ?? "ease");
      delays.push(del ?? "0ms");
    }
  }
  if (props.length === 0) return d.fail(`transition: ${text} has no supported React Native properties`);
  d.set("transitionProperty", props.length === 1 ? props[0] : props);
  d.set("transitionDuration", durations.length === 1 ? durations[0] : durations);
  d.set("transitionTimingFunction", timings.length === 1 ? timings[0] : timings);
  if (delays.some((del) => del !== "0ms")) d.set("transitionDelay", delays.length === 1 ? delays[0] : delays);
};
var ANIMATION_DIRECTIONS = /* @__PURE__ */ new Set(["normal", "reverse", "alternate", "alternate-reverse"]);
var ANIMATION_FILL_MODES = /* @__PURE__ */ new Set(["none", "forwards", "backwards", "both"]);
var ANIMATION_PLAY_STATES = /* @__PURE__ */ new Set(["running", "paused"]);
function keyframeRef(d, name) {
  const trimmed = name.trim();
  if (trimmed.toLowerCase() === "none") return "none";
  if (d.env.hasKeyframe && !d.env.hasKeyframe(trimmed)) return null;
  return `@kf:${trimmed}`;
}
handlers["animation-name"] = (d, text) => {
  const names = splitTop(text, ",").map((p) => keyframeRef(d, p));
  if (names.length === 0 || names.some((n) => n === null)) return d.fail(`animation-name: @keyframes ${text} is not defined`);
  d.set("animationName", names.length === 1 ? names[0] : names);
};
handlers["animation-duration"] = (d, text) => {
  const parsed = splitTop(text, ",").map((p) => parseTimeMs(p)).filter((p) => p !== null);
  if (parsed.length === 0) return d.fail(`animation-duration: ${text} is not a valid time`);
  d.set("animationDuration", parsed.length === 1 ? parsed[0] : parsed);
};
handlers["animation-delay"] = (d, text) => {
  const parsed = splitTop(text, ",").map((p) => parseTimeMs(p)).filter((p) => p !== null);
  if (parsed.length === 0) return d.fail(`animation-delay: ${text} is not a valid time`);
  d.set("animationDelay", parsed.length === 1 ? parsed[0] : parsed);
};
handlers["animation-timing-function"] = (d, text) => {
  const parsed = splitTop(text, ",").map((p) => parseTimingFunction(p));
  if (parsed.length === 0 || parsed.some((p) => p === null)) return d.fail(`animation-timing-function: ${text} is not supported`);
  d.set("animationTimingFunction", parsed.length === 1 ? parsed[0] : parsed);
};
handlers["animation-iteration-count"] = (d, text) => {
  const parsed = [];
  for (const part of splitTop(text, ",")) {
    const lower = part.trim().toLowerCase();
    if (lower === "infinite") parsed.push("infinite");
    else {
      const n = Number(lower);
      if (!Number.isFinite(n) || n < 0) return d.fail(`animation-iteration-count: ${part} is invalid`);
      parsed.push(n);
    }
  }
  d.set("animationIterationCount", parsed.length === 1 ? parsed[0] : parsed);
};
handlers["animation-direction"] = (d, text) => {
  const vals = splitTop(text.toLowerCase(), ",").map((v) => v.trim());
  if (vals.length === 0 || vals.some((v) => !ANIMATION_DIRECTIONS.has(v))) return d.fail(`animation-direction: ${text} is not supported`);
  d.set("animationDirection", vals.length === 1 ? vals[0] : vals);
};
handlers["animation-fill-mode"] = (d, text) => {
  const vals = splitTop(text.toLowerCase(), ",").map((v) => v.trim());
  if (vals.length === 0 || vals.some((v) => !ANIMATION_FILL_MODES.has(v))) return d.fail(`animation-fill-mode: ${text} is not supported`);
  d.set("animationFillMode", vals.length === 1 ? vals[0] : vals);
};
handlers["animation-play-state"] = (d, text) => {
  const vals = splitTop(text.toLowerCase(), ",").map((v) => v.trim());
  if (vals.length === 0 || vals.some((v) => !ANIMATION_PLAY_STATES.has(v))) return d.fail(`animation-play-state: ${text} is not supported`);
  d.set("animationPlayState", vals.length === 1 ? vals[0] : vals);
};
handlers.animation = (d, text) => {
  if (text.trim().toLowerCase() === "none") {
    d.set("animationName", "none");
    return;
  }
  const names = [];
  const durations = [];
  const timings = [];
  const delays = [];
  const iterations = [];
  const directions = [];
  const fillModes = [];
  const playStates = [];
  for (const item of splitTop(text, ",")) {
    let name;
    let dur;
    let del;
    let timing;
    let iter;
    let dir;
    let fill;
    let play;
    for (const token of splitTop(item, " ")) {
      const time = parseTimeMs(token);
      if (time !== null) {
        if (dur === void 0) dur = time;
        else if (del === void 0) del = time;
        continue;
      }
      const ease = parseTimingFunction(token);
      if (ease !== null) {
        timing = ease;
        continue;
      }
      const lower = token.toLowerCase();
      if (lower === "infinite") {
        iter = "infinite";
        continue;
      }
      if (/^(?:\d+\.?\d*|\.\d+)$/.test(lower)) {
        iter = Number(lower);
        continue;
      }
      if (ANIMATION_DIRECTIONS.has(lower)) {
        dir = lower;
        continue;
      }
      if (ANIMATION_FILL_MODES.has(lower)) {
        fill = lower;
        continue;
      }
      if (ANIMATION_PLAY_STATES.has(lower)) {
        play = lower;
        continue;
      }
      name = token;
    }
    if (name === void 0) return d.fail(`animation: missing keyframe name in ${item}`);
    const ref = keyframeRef(d, name);
    if (ref === null) return d.fail(`animation: @keyframes ${name} is not defined`);
    names.push(ref);
    durations.push(dur ?? "0ms");
    timings.push(timing ?? "ease");
    delays.push(del ?? "0ms");
    iterations.push(iter ?? 1);
    directions.push(dir ?? "normal");
    fillModes.push(fill ?? "none");
    playStates.push(play ?? "running");
  }
  d.set("animationName", names.length === 1 ? names[0] : names);
  d.set("animationDuration", durations.length === 1 ? durations[0] : durations);
  d.set("animationTimingFunction", timings.length === 1 ? timings[0] : timings);
  if (delays.some((v) => v !== "0ms")) d.set("animationDelay", delays.length === 1 ? delays[0] : delays);
  if (iterations.some((v) => v !== 1)) d.set("animationIterationCount", iterations.length === 1 ? iterations[0] : iterations);
  if (directions.some((v) => v !== "normal")) d.set("animationDirection", directions.length === 1 ? directions[0] : directions);
  if (fillModes.some((v) => v !== "none")) d.set("animationFillMode", fillModes.length === 1 ? fillModes[0] : fillModes);
  if (playStates.some((v) => v !== "running")) d.set("animationPlayState", playStates.length === 1 ? playStates[0] : playStates);
};
function components(d, text) {
  const out = [];
  for (const part of splitTop(text, " ")) {
    const name = soleVar(part);
    if (name !== null && d.env.lookup(name)?.source === "default") {
      out.push(null);
      continue;
    }
    const resolved = substituteVars(part, d.env.lookup);
    if ("error" in resolved) {
      d.fail(resolved.error);
      return null;
    }
    out.push(resolved.text);
  }
  return out;
}
var rawHandlers = {
  translate(d, text) {
    if (text.trim() === "none") {
      d.set("transform:translateX", null);
      d.set("transform:translateY", null);
      return;
    }
    const resolved = components(d, text);
    if (resolved === null) return;
    const [x, y, z] = resolved;
    for (const [key, part] of [["transform:translateX", x], ["transform:translateY", y]]) {
      if (part === null || part === void 0) continue;
      const q = d.quantity(part);
      if (q === null) continue;
      if ((q["%"] ?? 0) !== 0) {
        d.fail("a percentage translation depends on the element's own size, which a style cannot express");
        continue;
      }
      const length = toLength(q, { percent: false });
      if ("error" in length) d.fail(`${part}: ${length.error}`);
      else if ("dynamic" in length) d.setDynamic(key, length.dynamic);
      else d.set(key, length.value);
    }
    if (z !== null && z !== void 0 && z !== "0" && z !== "0px") d.fail("translateZ has no React Native equivalent");
  },
  scale(d, text) {
    if (text.trim() === "none") {
      d.set("transform:scaleX", null);
      d.set("transform:scaleY", null);
      return;
    }
    const resolved = components(d, text);
    if (resolved === null) return;
    const [x, y] = resolved;
    const factor = (part) => {
      const q = d.quantity(part);
      const n = q === null ? null : toNumber(q, { percent: true });
      if (n === null || "error" in n) {
        d.fail(`${part} is not a scale factor`);
        return null;
      }
      return n.value;
    };
    if (x !== null && x !== void 0) {
      const value = factor(x);
      if (value !== null) {
        d.set("transform:scaleX", value);
        if (resolved.length === 1) d.set("transform:scaleY", value);
      }
    }
    if (y !== null && y !== void 0) {
      const value = factor(y);
      if (value !== null) d.set("transform:scaleY", value);
    }
  },
  rotate(d, text) {
    if (text.trim() === "none") {
      for (const key of ["transform:rotate", "transform:rotateX", "transform:rotateY"]) d.set(key, null);
      return;
    }
    const resolved = components(d, text);
    if (resolved === null) return;
    const words = resolved.filter((part) => part !== null).join(" ").split(/\s+/);
    const axis = /^[xyz]$/i.test(words[0] ?? "") ? words.shift().toLowerCase() : "z";
    const q = d.quantity(words.join(" "));
    if (q === null) return;
    const angle2 = toAngle(q);
    if ("error" in angle2) return d.fail(`${words.join(" ")} is not an angle`);
    d.set(axis === "x" ? "transform:rotateX" : axis === "y" ? "transform:rotateY" : "transform:rotate", angle2.value);
  },
  "box-shadow"(d, rawText) {
    const ringDef = d.env.lookup("--tw-ring-shadow");
    if (ringDef?.source === "own") {
      const resolvedRing = substituteVars(ringDef.value, d.env.lookup);
      if (!("error" in resolvedRing)) {
        const tokens = splitTop(resolvedRing.text.trim(), " ");
        let inset = false;
        let colorText;
        const lengths = [];
        for (const token of tokens) {
          if (token.toLowerCase() === "inset") {
            inset = true;
            continue;
          }
          const q = evaluate(token, d.env.remPx);
          if ("q" in q) {
            const len = toLength(q.q, { percent: false });
            if ("value" in len && typeof len.value === "number") lengths.push(len.value);
          } else {
            colorText = token;
          }
        }
        const spread = lengths[3] ?? 0;
        if (spread <= 0) {
          d.set("ring:width", null);
        } else {
          d.set("ring:width", spread);
          if (inset) d.set("ring:inset", "inset");
          if (colorText !== void 0 && colorText.toLowerCase() !== "currentcolor") {
            const c = convertColor(colorText, { allowCurrentColor: true });
            if ("color" in c) d.set("ring:color", c.color);
          }
        }
        if (d.env.lookup("--tw-shadow")?.source !== "own") return;
      }
    }
    const resolved = substituteVars(rawText, d.env.lookup);
    if ("error" in resolved) return d.fail(resolved.error);
    const text = resolved.text.trim();
    if (text.toLowerCase() === "none") return d.set("boxShadow", null);
    const layers = [];
    for (const layer of splitTop(text, ",")) {
      if (layer === "") continue;
      const tokens = splitTop(layer, " ");
      let inset = false;
      let colorText;
      const lengths = [];
      for (const token of tokens) {
        if (token.toLowerCase() === "inset") {
          inset = true;
          continue;
        }
        const q = evaluate(token, d.env.remPx);
        if ("q" in q) {
          const length = toLength(q.q, { percent: false });
          if ("error" in length || "dynamic" in length) return d.fail(`box-shadow length ${token} cannot be resolved at build time`);
          lengths.push(length.value);
        } else colorText = token;
      }
      if (lengths.length < 2 || lengths.length > 4) return d.fail(`box-shadow layer ${layer} needs two to four lengths`);
      if (colorText === void 0) return d.fail("a box-shadow layer without a color takes the text color (currentColor), which is not supported");
      const color = convertColor(colorText, { allowCurrentColor: true });
      if ("error" in color) return d.fail(`box-shadow color: ${color.error}`);
      if (color.color !== "currentColor" && colorAlpha(color.color) === 0) continue;
      const [x, y, blur = 0, spread = 0] = lengths;
      layers.push(`${inset ? "inset " : ""}${x}px ${y}px ${blur}px ${spread}px ${color.color}`);
    }
    d.set("boxShadow", layers.length > 0 ? layers.join(", ") : null);
  },
  filter(d, rawText) {
    if (rawText.includes("var(--tw-blur")) {
      let handledOwn = false;
      for (const [cssVar, slot] of TW_FILTER_SCALAR_SLOTS) {
        const def = d.env.lookup(cssVar);
        if (def?.source !== "own") continue;
        handledOwn = true;
        const resolved2 = substituteVars(def.value, d.env.lookup);
        if ("error" in resolved2) return d.fail(resolved2.error);
        const text2 = resolved2.text.trim();
        if (text2 === "") {
          d.set(slot, null);
          continue;
        }
        const parsed2 = parseFilterList(d, text2);
        if (parsed2 === null || parsed2.length === 0) return d.fail(`filter ${text2} is not supported`);
        const first = parsed2[0];
        const val = Object.values(first)[0];
        if (typeof val !== "number" && typeof val !== "string") return d.fail(`filter ${text2} is not supported`);
        d.set(slot, val);
      }
      const dsSizeDef = d.env.lookup("--tw-drop-shadow-size");
      const dsDef = d.env.lookup("--tw-drop-shadow");
      const preferred = dsSizeDef?.source === "own" ? dsSizeDef : dsDef?.source === "own" ? dsDef : void 0;
      if (preferred) {
        handledOwn = true;
        const resolved2 = substituteVars(preferred.value, d.env.lookup);
        if ("error" in resolved2) return d.fail(resolved2.error);
        const text2 = resolved2.text.trim();
        if (text2 === "") {
          d.set("filter:dropShadow", null);
        } else {
          const parsed2 = parseFilterList(d, text2);
          if (parsed2 === null || parsed2.length === 0) return d.fail(`filter ${text2} is not supported`);
          const shadows = [];
          for (const entry of parsed2) {
            if ("dropShadow" in entry) shadows.push(entry.dropShadow);
          }
          d.set("filter:dropShadow", shadows.length > 0 ? shadows : null);
        }
      }
      if (handledOwn || rawText.trim().startsWith("var(--tw-")) return;
    }
    const resolved = substituteVars(rawText, d.env.lookup);
    if ("error" in resolved) return d.fail(resolved.error);
    const text = resolved.text.trim();
    if (text === "" || text.toLowerCase() === "none") {
      for (const key of FILTER_KEYS) d.set(key, null);
      d.set("filter", null);
      return;
    }
    const parsed = parseFilterList(d, text);
    if (parsed === null || parsed.length === 0) return d.fail(`filter ${text} is not supported`);
    d.set("filter", parsed);
  }
};
var TW_FILTER_SCALAR_SLOTS = [
  ["--tw-blur", "filter:blur"],
  ["--tw-brightness", "filter:brightness"],
  ["--tw-contrast", "filter:contrast"],
  ["--tw-grayscale", "filter:grayscale"],
  ["--tw-hue-rotate", "filter:hueRotate"],
  ["--tw-invert", "filter:invert"],
  ["--tw-opacity", "filter:opacity"],
  ["--tw-saturate", "filter:saturate"],
  ["--tw-sepia", "filter:sepia"]
];
function parseFilterList(d, text) {
  const list = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    while (i < n && /\s/.test(text[i])) i++;
    if (i >= n) break;
    const nameStart = i;
    while (i < n && /[a-z0-9-]/i.test(text[i])) i++;
    const fn = text.slice(nameStart, i).toLowerCase();
    if (!fn || text[i] !== "(") return null;
    let depth = 0;
    const argStart = i + 1;
    for (; i < n; i++) {
      const ch = text[i];
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) return null;
    const rawArg = text.slice(argStart, i).trim();
    i++;
    const entry = parseSingleFilter(d, fn, rawArg);
    if (entry === null) return null;
    list.push(entry);
  }
  return list;
}
function parseFilterAmount(d, rawArg) {
  if (rawArg === "") return 1;
  const q = evaluate(rawArg, d.env.remPx);
  if ("error" in q) return null;
  const n = toNumber(q.q, { percent: true });
  if (!("value" in n) || n.value < 0) return null;
  return n.value;
}
function parseAngleDegrees(d, rawArg) {
  if (rawArg === "") return 0;
  const q = evaluate(rawArg, d.env.remPx);
  if ("error" in q) return null;
  const a = toAngle(q.q);
  if (!("value" in a)) return null;
  const deg = Number(a.value.slice(0, -3));
  return Number.isFinite(deg) ? deg : null;
}
function parseSingleFilter(d, fn, rawArg) {
  switch (fn) {
    case "blur": {
      if (rawArg === "") return { blur: 0 };
      const q = evaluate(rawArg, d.env.remPx);
      if ("error" in q) return null;
      const len = toLength(q.q, { percent: false });
      if (!("value" in len) || typeof len.value !== "number" || len.value < 0) return null;
      return { blur: len.value };
    }
    case "brightness": {
      const v = parseFilterAmount(d, rawArg);
      return v === null ? null : { brightness: v };
    }
    case "contrast": {
      const v = parseFilterAmount(d, rawArg);
      return v === null ? null : { contrast: v };
    }
    case "grayscale": {
      const v = parseFilterAmount(d, rawArg);
      return v === null ? null : { grayscale: Math.min(1, v) };
    }
    case "hue-rotate": {
      const deg = parseAngleDegrees(d, rawArg);
      return deg === null ? null : { hueRotate: `${deg}deg` };
    }
    case "invert": {
      const v = parseFilterAmount(d, rawArg);
      return v === null ? null : { invert: Math.min(1, v) };
    }
    case "opacity": {
      const v = parseFilterAmount(d, rawArg);
      return v === null ? null : { opacity: Math.min(1, v) };
    }
    case "saturate": {
      const v = parseFilterAmount(d, rawArg);
      return v === null ? null : { saturate: v };
    }
    case "sepia": {
      const v = parseFilterAmount(d, rawArg);
      return v === null ? null : { sepia: Math.min(1, v) };
    }
    case "drop-shadow": {
      const tokens = splitTop(rawArg, " ");
      const lengths = [];
      let colorText;
      for (const token of tokens) {
        if (token === "") continue;
        const q = evaluate(token, d.env.remPx);
        if ("q" in q) {
          const len = toLength(q.q, { percent: false });
          if (!("value" in len) || typeof len.value !== "number") return null;
          lengths.push(len.value);
        } else {
          if (colorText !== void 0) return null;
          colorText = token;
        }
      }
      if (lengths.length < 2 || lengths.length > 3) return null;
      const offsetX = lengths[0];
      const offsetY = lengths[1];
      const stdDev = lengths[2];
      if (stdDev !== void 0 && stdDev < 0) return null;
      let color;
      if (colorText !== void 0) {
        const c = convertColor(colorText);
        if ("error" in c) return null;
        color = c.color;
      }
      const shadow = {
        offsetX,
        offsetY,
        ...stdDev !== void 0 ? { standardDeviation: stdDev } : {},
        ...color !== void 0 ? { color } : {}
      };
      return { dropShadow: shadow };
    }
    default:
      return null;
  }
}
function parseTransformList(d, text) {
  const list = [];
  const fnRe = /([a-z][a-z0-9]*)\(\s*([^)]*)\s*\)/gi;
  let lastEnd = 0;
  let match;
  while ((match = fnRe.exec(text)) !== null) {
    if (text.slice(lastEnd, match.index).trim() !== "") return null;
    lastEnd = match.index + match[0].length;
    const fn = match[1].toLowerCase();
    const args = splitTop(match[2], ",");
    const readLen = (raw, allowPercent) => {
      const q = evaluate(raw, d.env.remPx);
      if ("error" in q) return null;
      const len = toLength(q.q, { percent: allowPercent });
      return "value" in len ? len.value : null;
    };
    const readAng = (raw) => {
      const q = evaluate(raw, d.env.remPx);
      if ("error" in q) return null;
      const ang = toAngle(q.q);
      return "value" in ang ? ang.value : null;
    };
    const readNum = (raw) => {
      const q = evaluate(raw, d.env.remPx);
      if ("error" in q) return null;
      const num = toNumber(q.q, { percent: true });
      return "value" in num ? num.value : null;
    };
    if (fn === "rotate" || fn === "rotatez" || fn === "rotatex" || fn === "rotatey") {
      if (args.length !== 1) return null;
      const a = readAng(args[0]);
      if (a === null) return null;
      list.push({ [fn === "rotatex" ? "rotateX" : fn === "rotatey" ? "rotateY" : "rotate"]: a });
    } else if (fn === "scale") {
      if (args.length < 1 || args.length > 2) return null;
      const sx = readNum(args[0]);
      const sy = args[1] !== void 0 ? readNum(args[1]) : sx;
      if (sx === null || sy === null) return null;
      if (sx === sy) list.push({ scale: sx });
      else {
        list.push({ scaleX: sx });
        list.push({ scaleY: sy });
      }
    } else if (fn === "scalex" || fn === "scaley") {
      if (args.length !== 1) return null;
      const s = readNum(args[0]);
      if (s === null) return null;
      list.push({ [fn === "scalex" ? "scaleX" : "scaleY"]: s });
    } else if (fn === "translatex" || fn === "translatey") {
      if (args.length !== 1) return null;
      const v = readLen(args[0], true);
      if (v === null) return null;
      list.push({ [fn === "translatex" ? "translateX" : "translateY"]: v });
    } else if (fn === "translate" || fn === "translate3d") {
      if (args.length < 1 || args.length > 3) return null;
      const x = readLen(args[0], true);
      if (x === null) return null;
      list.push({ translateX: x });
      if (args[1] !== void 0) {
        const y = readLen(args[1], true);
        if (y === null) return null;
        list.push({ translateY: y });
      }
    } else if (fn === "skewx" || fn === "skewy") {
      if (args.length !== 1) return null;
      const a = readAng(args[0]);
      if (a === null) return null;
      list.push({ [fn === "skewx" ? "skewX" : "skewY"]: a });
    } else {
      return null;
    }
  }
  if (lastEnd === 0 || text.slice(lastEnd).trim() !== "") return null;
  return list;
}
handlers.transform = (d, text) => {
  if (text.trim().toLowerCase() === "none") {
    if (d.env.inKeyframe) {
      d.set("transform", []);
    } else {
      for (const key of TRANSFORM_KEYS) d.set(key, null);
      d.set("transform", null);
    }
    return;
  }
  const parsed = parseTransformList(d, text);
  if (parsed === null) return d.fail(`transform: ${text} is not supported (the translate, rotate and scale properties are)`);
  d.set("transform", parsed);
};
function parseOriginAxis(d, token, axis) {
  const word = token.trim().toLowerCase();
  if (word === "center") return "50%";
  if (axis === "x") {
    if (word === "left") return 0;
    if (word === "right") return "100%";
  } else {
    if (word === "top") return 0;
    if (word === "bottom") return "100%";
  }
  if (/^[a-z][a-z-]*$/i.test(word)) return null;
  const len = evaluateLength(token, d.env.remPx, { percent: true });
  if ("error" in len || "dynamic" in len) return null;
  return len.value;
}
function parseOriginZ(d, token) {
  const word = token.trim().toLowerCase();
  if (/^[a-z][a-z-]*$/i.test(word)) return null;
  const len = evaluateLength(token, d.env.remPx, { percent: false });
  if ("error" in len || "dynamic" in len || typeof len.value !== "number") return null;
  return len.value;
}
handlers["transform-origin"] = (d, text) => {
  const tokens = splitTop(text.trim(), " ");
  if (tokens.length < 1 || tokens.length > 3) return d.fail(`transform-origin: ${text} is not valid`);
  if (tokens.length === 1) {
    const word = tokens[0].toLowerCase();
    if (word === "top") return d.set("transformOrigin", ["50%", 0, 0]);
    if (word === "bottom") return d.set("transformOrigin", ["50%", "100%", 0]);
    if (word === "left") return d.set("transformOrigin", [0, "50%", 0]);
    if (word === "right") return d.set("transformOrigin", ["100%", "50%", 0]);
    if (word === "center") return d.set("transformOrigin", ["50%", "50%", 0]);
    const x2 = parseOriginAxis(d, tokens[0], "x");
    if (x2 === null) return d.fail(`transform-origin: ${text} is not supported`);
    return d.set("transformOrigin", [x2, "50%", 0]);
  }
  let rawX = tokens[0];
  let rawY = tokens[1];
  const first = rawX.toLowerCase();
  const second = rawY.toLowerCase();
  const firstV = first === "top" || first === "bottom";
  const secondH = second === "left" || second === "right";
  if (firstV && (secondH || second === "center")) {
    rawX = tokens[1];
    rawY = tokens[0];
  } else if (firstV || secondH) {
    return d.fail(`transform-origin: ${text} is not valid`);
  }
  const x = parseOriginAxis(d, rawX, "x");
  const y = parseOriginAxis(d, rawY, "y");
  const z = tokens[2] !== void 0 ? parseOriginZ(d, tokens[2]) : 0;
  if (x === null || y === null || z === null) return d.fail(`transform-origin: ${text} is not supported`);
  d.set("transformOrigin", [x, y, z]);
};
var GLOBAL_KEYWORDS = /* @__PURE__ */ new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);
var KEEP_DEFAULT_VAR_PROPS = /* @__PURE__ */ new Set(["outline-style"]);
function convertDeclaration(property, value, env, out, report) {
  const raw = own(rawHandlers, property);
  const handler = raw ?? own(handlers, property);
  const declaration = new Declaration(property, env, out, report);
  if (handler === void 0) {
    declaration.fail(`no React Native style for ${property}`);
    return;
  }
  if (raw !== void 0) {
    raw(declaration, value);
    return;
  }
  const sole = soleVar(value);
  if (sole !== null && !KEEP_DEFAULT_VAR_PROPS.has(property) && env.lookup(sole)?.source === "default") return;
  const resolved = substituteVars(value, env.lookup);
  if ("error" in resolved) {
    declaration.fail(resolved.error);
    return;
  }
  const text = resolved.text.trim();
  if (GLOBAL_KEYWORDS.has(text.toLowerCase()) && !(property === "-webkit-line-clamp" && text.toLowerCase() === "unset")) {
    declaration.fail(`${text} has no meaning in a class table`);
  } else if (text === "") declaration.fail("empty value");
  else handler(declaration, text);
}

// src/css/convert.ts
function mergeLang(a, b) {
  if (matchesLang(a, b)) return a;
  if (matchesLang(b, a)) return b;
  return null;
}
function mergeAttrs(a, b) {
  if (a === void 0) return b;
  if (b === void 0) return a;
  const merged = [...a];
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
function combine(a, b) {
  const out = { ...a };
  if (b.scheme !== void 0) {
    if (out.scheme !== void 0 && out.scheme !== b.scheme) return null;
    out.scheme = b.scheme;
  }
  if (b.platform !== void 0) {
    if (out.platform !== void 0 && out.platform !== b.platform) return null;
    out.platform = b.platform;
  }
  if (b.dir !== void 0) {
    if (out.dir !== void 0 && out.dir !== b.dir) return null;
    out.dir = b.dir;
  }
  if (b.reducedMotion !== void 0) {
    if (out.reducedMotion !== void 0 && out.reducedMotion !== b.reducedMotion) return null;
    out.reducedMotion = b.reducedMotion;
  }
  if (b.lang !== void 0) {
    if (out.lang !== void 0) {
      const merged = mergeLang(out.lang, b.lang);
      if (merged === null) return null;
      out.lang = merged;
    } else {
      out.lang = b.lang;
    }
  }
  if (b.state !== void 0) {
    if (out.state !== void 0 && out.state !== b.state) return null;
    out.state = b.state;
  }
  if (b.notStates !== void 0) {
    const merged = out.notStates ? [...out.notStates] : [];
    for (const st of b.notStates) if (!merged.includes(st)) merged.push(st);
    out.notStates = merged;
  }
  if (out.state !== void 0 && out.notStates?.includes(out.state)) return null;
  const attrs = mergeAttrs(out.attrs, b.attrs);
  if (attrs === null) return null;
  if (attrs !== void 0) out.attrs = attrs;
  if (b.minWidth !== void 0) out.minWidth = Math.max(out.minWidth ?? 0, b.minWidth);
  if (b.maxWidth !== void 0) out.maxWidth = Math.min(out.maxWidth ?? Number.POSITIVE_INFINITY, b.maxWidth);
  if (out.minWidth !== void 0 && out.maxWidth !== void 0 && out.minWidth >= out.maxWidth) return null;
  return out;
}
function narrow(base, prelude, remPx) {
  let when = base;
  const queries = splitTop(prelude.toLowerCase(), ",");
  if (queries.length !== 1) return { error: `media query list ${prelude} is not supported` };
  const text = queries[0].replace(/^only\s+/, "");
  if (/^not\s/.test(text)) return { error: `@media ${prelude} is not supported` };
  for (const part of text.split(/\s+and\s+/)) {
    const word = part.trim();
    if (word === "all" || word === "screen") continue;
    const feature = /^\((.*)\)$/.exec(word);
    if (!feature) return { error: `media type ${word} is not supported` };
    const next = parseFeature(feature[1].trim(), remPx);
    if ("error" in next) return next;
    when = when === null || next.when === null ? null : combine(when, next.when);
  }
  return { when };
}
function pixels(text, remPx) {
  const q = evaluate(text, remPx);
  if ("error" in q) return null;
  const dims = Object.keys(q.q).filter((k) => q.q[k] !== 0);
  if (dims.length === 0) return 0;
  return dims.length === 1 && dims[0] === "px" ? q.q.px : null;
}
function parseFeature(feature, remPx) {
  const unsupported = { error: `media feature (${feature}) is not supported` };
  const scheme = /^prefers-color-scheme\s*:\s*(dark|light)$/.exec(feature);
  if (scheme) return { when: { scheme: scheme[1] } };
  const motion = /^prefers-reduced-motion\s*:\s*(reduce|no-preference)$/.exec(feature);
  if (motion) return { when: { reducedMotion: motion[1] === "reduce" } };
  const pointer = /^(?:any-)?pointer\s*:\s*(coarse|fine|none)$/.exec(feature);
  if (pointer) return { when: pointer[1] === "coarse" ? {} : null };
  const platform = /^platform\s*:\s*(ios|android)$/.exec(feature);
  if (platform) return { when: { platform: platform[1] } };
  const legacy = /^(min|max)-width\s*:\s*(.+)$/.exec(feature);
  if (legacy) {
    const px = pixels(legacy[2], remPx);
    if (px === null) return unsupported;
    return { when: legacy[1] === "min" ? { minWidth: px } : { maxWidth: px } };
  }
  const double = /^(.+?)\s*(<=|<)\s*width\s*(<=|<)\s*(.+)$/.exec(feature);
  if (double) {
    const low = pixels(double[1], remPx);
    const high = pixels(double[4], remPx);
    return low === null || high === null ? unsupported : { when: { minWidth: low, maxWidth: high } };
  }
  const feat = /^width\s*(>=|<=|>|<)\s*(.+)$/.exec(feature);
  if (feat) {
    const px = pixels(feat[2], remPx);
    if (px === null) return unsupported;
    return { when: feat[1] === ">=" || feat[1] === ">" ? { minWidth: px } : { maxWidth: px } };
  }
  const reversed = /^(.+?)\s*(>=|<=|>|<)\s*width$/.exec(feature);
  if (reversed) {
    const px = pixels(reversed[1], remPx);
    if (px === null) return unsupported;
    return { when: reversed[2] === "<=" || reversed[2] === "<" ? { minWidth: px } : { maxWidth: px } };
  }
  return unsupported;
}
function supportsColorMix(prelude) {
  return /^\(\s*color\s*:\s*color-mix\(.*\)\s*\)$/i.test(prelude.trim());
}
function inlineSupports(items) {
  return items.flatMap((item) => item.kind === "at" && item.name === "supports" && item.body !== null && supportsColorMix(item.prelude) ? inlineSupports(item.body) : [item]);
}
var SILENT_AT_RULES = /* @__PURE__ */ new Set(["property", "keyframes", "font-face", "import", "charset", "namespace", "page", "counter-style", "font-palette-values", "font-feature-values", "view-transition"]);
var COMPOSABLE_CUSTOM_PROPS = /* @__PURE__ */ new Set(["--tw-ring-color", "--tw-ring-inset", "--tw-ring-offset-width", "--tw-ring-offset-color", "--tw-drop-shadow-color"]);
var COMPOSABLE_AUX_PROPS = /* @__PURE__ */ new Set(["--tw-ring-offset-shadow", "--tw-drop-shadow", "--tw-drop-shadow-alpha", "--tw-drop-shadow-size"]);
var RADIUS_KEY_RE = /^border.*Radius$/;
var Converter = class {
  layers = /* @__PURE__ */ new Map();
  themeVars = /* @__PURE__ */ new Map();
  propertyDefaults = /* @__PURE__ */ new Map();
  rawKeyframes = /* @__PURE__ */ new Map();
  keyframes = /* @__PURE__ */ new Map();
  fontRanges = /* @__PURE__ */ new Map();
  pending = [];
  unsupported = [];
  seen = /* @__PURE__ */ new Set();
  seq = 0;
  remPx;
  continuousCorners;
  skipVars;
  constructor(remPx, continuousCorners = false, skipVars = false) {
    this.remPx = remPx;
    this.continuousCorners = continuousCorners;
    this.skipVars = skipVars;
  }
  run(css, prefixCss) {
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
  registerLayers(items, parent) {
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
  rank(layer, important) {
    if (important) return this.layers.size + 1;
    return layer === null ? this.layers.size : this.layers.get(layer) ?? this.layers.size;
  }
  /** The layer a `@layer` block puts its rules in (an anonymous block stays in the layer around it). */
  qualify(layer, prelude) {
    if (prelude === "") return layer;
    return layer === null ? prelude : `${layer}.${prelude}`;
  }
  // --- Pass 1: variables ---------------------------------------------------------------------------------------------------
  /** Theme variables (`:root`, `:host`), `@property` initial values and the `@layer properties` defaults. */
  collect(items, ctx) {
    for (const item of items) {
      if (item.kind === "at") {
        if (item.name === "layer" && item.body !== null) this.collect(item.body, { ...ctx, layer: this.qualify(ctx.layer, item.prelude) });
        else if (item.name === "property") this.collectProperty(item);
        else if (item.name === "theme" && item.body !== null) {
          this.collectRule(":root", item.body, ctx);
          this.collect(item.body, ctx);
        } else if (item.name === "keyframes" && item.body !== null) this.collectKeyframes(item);
        else if (item.name === "font-face" && item.body !== null) this.collectFontFace(item.body);
        else if (item.name === "media" && item.body !== null) {
          const media = narrow(ctx.when, item.prelude, this.remPx);
          if (!("error" in media) && media.when !== null) this.collect(item.body, { ...ctx, when: media.when });
        } else if (item.name === "supports" && item.body !== null) {
          if (supportsColorMix(item.prelude) || ctx.layer === "properties") this.collect(item.body, ctx);
        }
      } else if (item.kind === "rule") this.collectRule(item.selector, item.body, ctx);
    }
  }
  collectKeyframes(item) {
    const name = item.prelude.trim().replace(/^["']|["']$/g, "");
    if (name !== "" && item.body !== null) this.rawKeyframes.set(name, item.body);
  }
  collectFontFace(body) {
    let family;
    let range;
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
  buildKeyframes() {
    const lookup = (name) => {
      const defs = this.themeVars.get(name);
      if (defs !== void 0) {
        const applicable = defs.filter((def) => (def.scheme === void 0 || def.scheme === "light") && def.lang === void 0);
        const best = applicable.reduce(
          (a, b) => a === void 0 || b.rank > a.rank || b.rank === a.rank && (b.spec > a.spec || b.spec === a.spec && b.seq > a.seq) ? b : a,
          void 0
        );
        if (best !== void 0) return { value: best.value, source: "theme" };
      }
      const fallback = this.propertyDefaults.get(name);
      return fallback === void 0 ? void 0 : { value: fallback, source: "default" };
    };
    const transformPrefix = "transform:";
    for (const [name, body] of this.rawKeyframes) {
      const map = {};
      for (const item of inlineSupports(body)) {
        if (item.kind !== "rule") continue;
        const stops = [];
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
          convertDeclaration(decl.property, decl.value, { remPx: this.remPx, lookup, inKeyframe: true }, result, () => {
          });
        }
        const transformParts = [];
        for (const key of TRANSFORM_KEYS) {
          if (!(key in result.style)) continue;
          const val = result.style[key];
          if (val !== null && val !== void 0) transformParts.push({ [key.slice(transformPrefix.length)]: val });
          delete result.style[key];
        }
        if (transformParts.length > 0) {
          const existing = Array.isArray(result.style.transform) ? result.style.transform : [];
          result.style.transform = [...transformParts, ...existing];
        }
        if ("visibility" in result.style) {
          const vis = result.style.visibility;
          delete result.style.visibility;
          if (vis === "hidden" || vis === "collapse") result.style.opacity = 0;
        }
        const block = {};
        for (const [key, val] of Object.entries(result.style)) {
          if (val !== null && val !== void 0) block[key] = val;
        }
        if (Object.keys(block).length === 0) continue;
        for (const stop of stops) map[stop] = { ...map[stop], ...block };
      }
      if (Object.keys(map).length > 0) this.keyframes.set(name, map);
    }
  }
  collectProperty(item) {
    const initial = item.body?.find((i) => i.kind === "decl" && i.property === "initial-value");
    if (initial !== void 0) this.propertyDefaults.set(item.prelude.trim(), initial.value);
  }
  collectRule(selector, body, ctx) {
    const parts = splitTop(selector, ",").map((part) => classifySelector(part));
    if (ctx.layer === "properties") {
      for (const decl of inlineSupports(body)) {
        if (decl.kind !== "decl" || !decl.property.startsWith("--")) continue;
        if (decl.value.trim() === "initial") this.propertyDefaults.delete(decl.property);
        else this.propertyDefaults.set(decl.property, decl.value);
      }
      return;
    }
    const roots = parts.filter((part) => part.kind === "root");
    if (roots.length === 0) return;
    const byKey = /* @__PURE__ */ new Map();
    for (const root of roots) {
      const key = `${root.scheme ?? ""}\0${root.lang ?? ""}`;
      const prev = byKey.get(key);
      if (prev === void 0 || root.spec > prev.spec) byKey.set(key, { scheme: root.scheme, lang: root.lang, spec: root.spec });
    }
    for (const { scheme, lang, spec } of byKey.values()) {
      const extra = { ...scheme !== void 0 ? { scheme } : {}, ...lang !== void 0 ? { lang } : {} };
      const nextWhen = Object.keys(extra).length > 0 ? combine(ctx.when, extra) : ctx.when;
      if (nextWhen !== null) this.collectRootBody(body, { ...ctx, when: nextWhen, spec });
    }
  }
  collectRootBody(body, ctx) {
    for (const item of inlineSupports(body)) {
      if (item.kind === "decl") {
        if (!item.property.startsWith("--")) continue;
        if (ctx.when.minWidth !== void 0 || ctx.when.maxWidth !== void 0 || ctx.when.platform !== void 0 || ctx.when.reducedMotion !== void 0) continue;
        const defs = this.themeVars.get(item.property) ?? [];
        defs.push({
          value: item.value,
          ...ctx.when.scheme !== void 0 ? { scheme: ctx.when.scheme } : {},
          ...ctx.when.lang !== void 0 ? { lang: ctx.when.lang } : {},
          rank: this.rank(ctx.layer, item.important),
          spec: ctx.spec ?? 10,
          seq: this.seq++
        });
        this.themeVars.set(item.property, defs);
      } else if (item.kind === "at" && item.name === "media" && item.body !== null) {
        const media = narrow(ctx.when, item.prelude, this.remPx);
        if (!("error" in media) && media.when !== null) this.collectRootBody(item.body, { ...ctx, when: media.when });
      }
    }
  }
  // --- Pass 2: classes -----------------------------------------------------------------------------------------------------
  emit(items, ctx) {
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
  report(className, property, reason) {
    const key = `${className}\0${property}\0${reason}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.unsupported.push({ className, property, reason });
  }
  /** What to say about a selector the table cannot hold; element selectors in Tailwind's own layers are not classes and not worth a word. */
  reportSelector(sel, part, ctx) {
    if (sel.className === null) {
      if (ctx.layer === "theme" || ctx.layer === "base" || ctx.layer === "properties") return;
      this.report(part.trim(), "selector", sel.reason);
      return;
    }
    this.report(sel.className, "selector", sel.reason);
  }
  emitRule(selector, body, ctx) {
    for (const part of splitTop(selector, ",")) {
      const sel = classifySelector(part);
      if (sel.kind === "root") continue;
      if (sel.kind === "unsupported") this.reportSelector(sel, part, ctx);
      else if (ctx.blocked !== null) this.report(sel.className, ctx.blocked.property, ctx.blocked.reason);
      else {
        const nextWhen = sel.when ? combine(ctx.when, sel.when) : ctx.when;
        if (nextWhen === null) continue;
        this.emitBody(sel.className, part.trim(), body, { ...ctx, when: nextWhen, spec: sel.spec, placeholder: ctx.placeholder || sel.placeholder }, /* @__PURE__ */ new Map());
      }
    }
  }
  /** The rules of one class from a rule body: its declarations in runs, a nested block ending the run before it. */
  emitBody(className, selector, body, ctx, inherited) {
    const items = inlineSupports(body);
    const own2 = new Map(inherited);
    for (const item of items) if (item.kind === "decl" && item.property.startsWith("--")) own2.set(item.property, item.value);
    if (items.length > 0 && items.every((item) => item.kind === "decl" && item.property.startsWith("--"))) {
      const composableByProp = /* @__PURE__ */ new Map();
      const otherProps = /* @__PURE__ */ new Set();
      for (const item of items) {
        const decl = item;
        if (COMPOSABLE_CUSTOM_PROPS.has(decl.property)) composableByProp.set(decl.property, decl);
        else if (!COMPOSABLE_AUX_PROPS.has(decl.property)) otherProps.add(decl.property);
      }
      if (composableByProp.size > 0) {
        this.emitDeclarations(className, [...composableByProp.values()], ctx, own2);
        if (otherProps.size > 0) {
          this.report(className, [...otherProps].join(", "), "sets only custom properties, which another class's declaration would read; a class table does not compose classes");
        }
        return;
      }
      this.report(className, [...new Set(items.map((item) => item.property))].join(", "), "sets only custom properties, which another class's declaration would read; a class table does not compose classes");
    }
    let run = [];
    const flush = () => {
      if (run.length > 0) this.emitDeclarations(className, run, ctx, own2);
      run = [];
    };
    for (const item of items) {
      if (item.kind === "decl") {
        if (!item.property.startsWith("--")) run.push(item);
        continue;
      }
      flush();
      this.emitNested(className, selector, item, ctx, own2);
    }
    flush();
  }
  emitNested(className, selector, item, ctx, own2) {
    if (item.kind === "rule") {
      for (const part of splitTop(item.selector, ",")) {
        const full = part.includes("&") ? part.replaceAll("&", selector) : `${selector} ${part}`;
        const sel = classifySelector(full);
        if (sel.kind === "class") {
          const nextWhen = sel.when ? combine(ctx.when, sel.when) : ctx.when;
          if (nextWhen !== null) this.emitBody(sel.className, full.trim(), item.body, { ...ctx, when: nextWhen, spec: sel.spec, placeholder: ctx.placeholder || sel.placeholder }, own2);
        } else if (sel.kind === "unsupported") this.report(sel.className ?? className, "selector", sel.reason);
      }
      return;
    }
    if (item.body === null || SILENT_AT_RULES.has(item.name)) return;
    if (item.name === "layer") this.emitBody(className, selector, item.body, ctx, own2);
    else if (item.name === "media") {
      const media = narrow(ctx.when, item.prelude, this.remPx);
      if ("error" in media) this.report(className, "@media", media.error);
      else if (media.when !== null) this.emitBody(className, selector, item.body, { ...ctx, when: media.when }, own2);
    } else this.report(className, `@${item.name}`, `@${item.name} ${item.prelude} is not supported`);
  }
  /** Converts one run of declarations (normal ones, then the `!important` ones above every layer) into rules, once per scheme/lang combination the values depend on. */
  emitDeclarations(className, decls, ctx, own2) {
    for (const important of [false, true]) {
      const group = decls.filter((decl) => decl.important === important);
      if (group.length === 0) continue;
      const seq = this.seq++;
      const rank = this.rank(ctx.layer, important);
      const results = this.resultsFor(className, group, ctx.when.scheme, ctx.when.lang, own2, ctx.placeholder === true);
      for (const { scheme, lang, specBoost, result } of results) {
        if (isEmptyResult(result)) continue;
        const when = {
          ...ctx.when,
          ...scheme !== void 0 ? { scheme } : {},
          ...lang !== void 0 ? { lang } : {}
        };
        const rule = { ...Object.keys(when).length > 0 ? { when } : {}, style: result.style };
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
  resultsFor(className, decls, ctxScheme, ctxLang, own2, placeholder) {
    const baseScheme = ctxScheme ?? "light";
    const base = this.evaluateDecls(className, decls, baseScheme, ctxLang, own2, placeholder);
    const langs = ctxLang !== void 0 ? [] : [...base.referencedLangs].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
    const branchesScheme = ctxScheme === void 0 && base.dependsOnScheme;
    if (!branchesScheme && langs.length === 0) return [{ result: base.result }];
    const out = [];
    const baseLightJson = JSON.stringify(base.result);
    let baseDarkJson = baseLightJson;
    if (branchesScheme) {
      const dark = this.evaluateDecls(className, decls, "dark", ctxLang, own2, placeholder);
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
    for (const tag of langs) {
      const boost = tag.includes("-") ? 20 : 10;
      const langLight = this.evaluateDecls(className, decls, baseScheme, tag, own2, placeholder);
      const langLightJson = JSON.stringify(langLight.result);
      if (branchesScheme || ctxScheme === void 0 && langLight.dependsOnScheme) {
        const langDark = this.evaluateDecls(className, decls, "dark", tag, own2, placeholder);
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
  evaluateDecls(className, decls, scheme, lang, own2, placeholder) {
    let dependsOnScheme = false;
    const referencedLangs = /* @__PURE__ */ new Set();
    const lookup = (name) => {
      const mine = own2.get(name);
      if (mine !== void 0) return mine.trim() === "initial" ? void 0 : { value: mine, source: "own" };
      const defs = this.themeVars.get(name);
      if (defs !== void 0) {
        for (const def of defs) {
          if (def.scheme !== void 0) dependsOnScheme = true;
          if (def.lang !== void 0) referencedLangs.add(def.lang);
        }
        const applicable = defs.filter(
          (def) => (def.scheme === void 0 || def.scheme === scheme) && (def.lang === void 0 || lang !== void 0 && matchesLang(lang, def.lang))
        );
        const best = applicable.reduce(
          (a, b) => a === void 0 || b.rank > a.rank || b.rank === a.rank && (b.spec > a.spec || b.spec === a.spec && b.seq > a.seq) ? b : a,
          void 0
        );
        if (best !== void 0) return { value: best.value, source: "theme" };
      }
      const fallback = this.propertyDefaults.get(name);
      return fallback === void 0 ? void 0 : { value: fallback, source: "default" };
    };
    const result = emptyResult();
    const hasKeyframe = (name) => this.keyframes.has(name);
    for (const decl of decls) {
      if (placeholder) {
        if (decl.property === "color") convertDeclaration("placeholder-text-color", decl.value, { remPx: this.remPx, lookup, hasKeyframe }, result, (property, reason) => this.report(className, property, reason));
        else this.report(className, decl.property, `::placeholder only supports color on native (not ${decl.property})`);
      } else {
        convertDeclaration(decl.property, decl.value, { remPx: this.remPx, lookup, hasKeyframe }, result, (property, reason) => this.report(className, property, reason));
      }
    }
    if (this.continuousCorners && result.style.borderCurve === void 0) {
      for (const [key, val] of Object.entries(result.style)) {
        if (RADIUS_KEY_RE.test(key) && val !== null && val !== 0 && val !== "0%") {
          result.style.borderCurve = "continuous";
          break;
        }
      }
    }
    return { result, dependsOnScheme, referencedLangs };
  }
  parseVarValue(text) {
    const trimmed = text.trim();
    if (trimmed === "" || /^(?:inherit|initial|unset|revert|revert-layer)$/i.test(trimmed)) return void 0;
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return Number(trimmed);
    const color = convertColor(trimmed);
    if ("color" in color) return color.color;
    const len = evaluateLength(trimmed, this.remPx, { percent: false });
    if ("value" in len) return len.value;
    if ("dynamic" in len) return len.dynamic;
    return trimmed;
  }
  resolveThemeVar(name, scheme, lang) {
    let dependsOnScheme = false;
    const referencedLangs = /* @__PURE__ */ new Set();
    const lookup = (varName) => {
      const defs = this.themeVars.get(varName);
      if (defs !== void 0) {
        for (const def of defs) {
          if (def.scheme !== void 0) dependsOnScheme = true;
          if (def.lang !== void 0) referencedLangs.add(def.lang);
        }
        const applicable = defs.filter(
          (def) => (def.scheme === void 0 || def.scheme === scheme) && (def.lang === void 0 || lang !== void 0 && matchesLang(lang, def.lang))
        );
        const best = applicable.reduce(
          (a, b) => a === void 0 || b.rank > a.rank || b.rank === a.rank && (b.spec > a.spec || b.spec === a.spec && b.seq > a.seq) ? b : a,
          void 0
        );
        if (best !== void 0) return { value: best.value, source: "theme" };
      }
      const fallback = this.propertyDefaults.get(varName);
      return fallback === void 0 ? void 0 : { value: fallback, source: "default" };
    };
    const root = lookup(name);
    if (root === void 0) return { value: void 0, dependsOnScheme, referencedLangs };
    const sub = substituteVars(root.value, lookup);
    if ("error" in sub) return { value: void 0, dependsOnScheme, referencedLangs };
    return { value: this.parseVarValue(sub.text), dependsOnScheme, referencedLangs };
  }
  buildVars() {
    const light = {};
    const dark = {};
    const langMap = {};
    for (const name of [...this.themeVars.keys()].sort()) {
      if (name.startsWith("--tw-")) continue;
      const baseLight = this.resolveThemeVar(name, "light", void 0);
      const baseLightJson = JSON.stringify(baseLight.value);
      if (baseLight.value !== void 0) light[name] = baseLight.value;
      let baseDarkVal = baseLight.value;
      let baseDarkJson = baseLightJson;
      if (baseLight.dependsOnScheme) {
        const baseDark = this.resolveThemeVar(name, "dark", void 0);
        const json = JSON.stringify(baseDark.value);
        if (baseDark.value !== void 0 && json !== baseLightJson) {
          dark[name] = baseDark.value;
          baseDarkVal = baseDark.value;
          baseDarkJson = json;
        }
      }
      const langs = [...baseLight.referencedLangs].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
      for (const tag of langs) {
        const langLight = this.resolveThemeVar(name, "light", tag);
        const langLightJson = JSON.stringify(langLight.value);
        if (langLight.value !== void 0 && langLightJson !== baseLightJson) {
          const entry = langMap[tag] ??= {};
          (entry.light ??= {})[name] = langLight.value;
        }
        if (baseLight.dependsOnScheme || langLight.dependsOnScheme) {
          const langDark = this.resolveThemeVar(name, "dark", tag);
          const langDarkJson = JSON.stringify(langDark.value);
          if (langDark.value !== void 0 && langDarkJson !== baseDarkJson && langDarkJson !== langLightJson) {
            const entry = langMap[tag] ??= {};
            (entry.dark ??= {})[name] = langDark.value;
          } else if (baseDarkVal !== void 0 && langLight.value !== void 0 && langLightJson !== baseLightJson && langDark.value !== void 0 && langDarkJson === baseDarkJson) {
            const entry = langMap[tag] ??= {};
            (entry.dark ??= {})[name] = langDark.value;
          }
        }
      }
    }
    const hasLight = Object.keys(light).length > 0;
    const hasDark = Object.keys(dark).length > 0;
    const hasLang = Object.keys(langMap).length > 0;
    if (!hasLight && !hasDark && !hasLang) return void 0;
    return {
      light,
      ...hasDark ? { dark } : {},
      ...hasLang ? { lang: langMap } : {}
    };
  }
  // --- Output --------------------------------------------------------------------------------------------------------------
  /** Orders the rules by layer, W3C specificity, then source (the light and dark twins of one rule share a place), and groups them by class. */
  table() {
    const sorted = [...this.pending].sort((a, b) => a.rank - b.rank || a.spec - b.spec || a.seq - b.seq);
    const classes = /* @__PURE__ */ new Map();
    const referencedKeyframes = /* @__PURE__ */ new Set();
    const recordKf = (val) => {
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
    const keyframes = {};
    for (const name of [...referencedKeyframes].sort()) {
      const map = this.keyframes.get(name);
      if (map !== void 0) keyframes[name] = map;
    }
    const vars = this.skipVars ? void 0 : this.buildVars();
    const fontRanges = this.fontRanges.size > 0 ? Object.fromEntries([...this.fontRanges.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : void 0;
    return {
      version: 1,
      classes: Object.fromEntries(classes),
      ...Object.keys(keyframes).length > 0 ? { keyframes } : {},
      ...vars !== void 0 ? { vars } : {},
      ...fontRanges !== void 0 ? { fontRanges } : {}
    };
  }
};
function convertCss(css, options = {}) {
  return new Converter(options.remPx ?? 16, options.continuousCorners === true, options.skipVars === true).run(css, options.prefixCss);
}

export {
  splitTop,
  parseCss,
  TRANSFORM_KEYS,
  RING_KEYS,
  composeFilterSlots,
  emptyResult,
  convertDeclaration,
  convertCss
};
