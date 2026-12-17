import {
  FILTER_KEYS,
  RING_KEYS,
  TRANSFORM_KEYS,
  convertCss,
  convertDeclaration,
  emptyResult,
  parseCss,
  splitTop
} from "./chunk-U33AQFPB.js";

// src/lower.ts
import { parse } from "svelte/compiler";

// src/css/scoped.ts
function scopeHash(input) {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `s${(h >>> 0).toString(36)}`;
}
var ELEMENT_TAG_PREFIX_RE = /^([a-z][a-z0-9]*)((?::(?:active|disabled|focus|focus-visible|placeholder|dir\([^)]*\)|lang\([^)]*\)|not\([^)]*\))|\[[^\]]+\])*)$/i;
var SPECIAL_RUNTIME_KEYS = /* @__PURE__ */ new Set([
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
  ...RING_KEYS
]);
var TRANSFORM_PREFIX = "transform:";
function preprocessScopedCss(rawCss, elementTags) {
  const css = rawCss.replace(/:global\(\s*([^()]+(?:\([^()]*\)[^()]*)*)\s*\)/g, "$1");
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
    const q = css[i];
    i++;
    while (i < len) {
      if (css[i] === "\\") i += 2;
      else if (css[i] === q) {
        i++;
        break;
      } else i++;
    }
    return css.slice(start, i);
  };
  const rewriteSelectorList = (rawSel) => {
    return splitTop(rawSel, ",").map((part) => {
      const trimmed = part.trim();
      if (trimmed === "" || trimmed.startsWith(":root") || trimmed.startsWith(":host") || trimmed.startsWith("html") || trimmed.startsWith("from") || trimmed.startsWith("to") || /^\d/.test(trimmed)) {
        return part;
      }
      const ancestorMatch = /^((?:\.(?:dark|light)|\[(?:dir|data-theme|lang)[^\]]*\]|:root(?:\.(?:dark|light)|\[[^\]]*\])*|:lang\([^)]+\))\s+)(.+)$/i.exec(trimmed);
      const prefix = ancestorMatch ? ancestorMatch[1] : "";
      const target = ancestorMatch ? ancestorMatch[2].trim() : trimmed;
      if (target.startsWith(".") || target.startsWith(":") || target.startsWith("[") || target.startsWith("&") || target.startsWith("#")) return part;
      const tagMatch = ELEMENT_TAG_PREFIX_RE.exec(target);
      if (!tagMatch) return part;
      const tag = tagMatch[1].toLowerCase();
      const suffix = tagMatch[2] ?? "";
      if (tag === "html" || tag === "body" || tag === "from" || tag === "to") return part;
      elementTags.add(tag);
      return `${prefix}.__el_${tag}${suffix}`;
    }).join(", ");
  };
  const stack = [];
  let buf = "";
  const flushBuf = () => {
    out += buf;
    buf = "";
  };
  while (i < len) {
    const ch = css[i];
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
function tryBuildStaticStyle(rules) {
  if (rules.length === 0) return null;
  const merged = {};
  for (const rule of rules) {
    if (rule.when !== void 0 || rule.dynamic !== void 0 || rule.fontRelative !== void 0) return null;
    for (const [key, val] of Object.entries(rule.style)) {
      if (SPECIAL_RUNTIME_KEYS.has(key)) return null;
      if (val === null) delete merged[key];
      else if (val !== void 0) merged[key] = val;
    }
  }
  const transforms = [];
  for (const key of TRANSFORM_KEYS) {
    if (!(key in merged)) continue;
    transforms.push({ [key.slice(TRANSFORM_PREFIX.length)]: merged[key] });
    delete merged[key];
  }
  if (transforms.length > 0) {
    const existing = Array.isArray(merged.transform) ? merged.transform : [];
    merged.transform = [...transforms, ...existing];
  }
  return Object.keys(merged).length > 0 ? merged : null;
}
function namespaceRuleKeyframes(rules, scopeId, localKeyframes) {
  if (!localKeyframes) return [...rules];
  return rules.map((rule) => {
    const anim = rule.style.animationName;
    if (anim === void 0) return rule;
    const rewrite = (v) => {
      if (typeof v === "string" && v.startsWith("@kf:") && Object.hasOwn(localKeyframes, v.slice(4))) {
        return `@kf:${scopeId}:${v.slice(4)}`;
      }
      if (Array.isArray(v)) {
        return v.map((item) => typeof item === "string" && item.startsWith("@kf:") && Object.hasOwn(localKeyframes, item.slice(4)) ? `@kf:${scopeId}:${item.slice(4)}` : item);
      }
      return v;
    };
    const nextAnim = rewrite(anim);
    if (nextAnim === anim) return rule;
    return { ...rule, style: { ...rule.style, animationName: nextAnim } };
  });
}
function compileScopedStyle(rawCss, filename, options = {}) {
  const scopeId = scopeHash(`${filename}\0${rawCss}`);
  const elementTags = /* @__PURE__ */ new Set();
  const processed = preprocessScopedCss(rawCss, elementTags);
  const usesVars = /\bvar\(\s*--/.test(rawCss);
  const { table: table2, unsupported } = convertCss(processed, {
    remPx: options.remPx,
    continuousCorners: options.continuousCorners,
    prefixCss: options.prefixCss,
    skipVars: true
  });
  const staticStyles = {};
  const dynamicClasses = {};
  const elementClasses = {};
  const classNames = /* @__PURE__ */ new Set();
  for (const [name, rules] of Object.entries(table2.classes)) {
    const isElement = name.startsWith("__el_") && elementTags.has(name.slice(5));
    if (isElement) elementClasses[name.slice(5)] = name;
    else classNames.add(name);
    const staticStyle = tryBuildStaticStyle(rules);
    if (staticStyle !== null) {
      staticStyles[name] = staticStyle;
    } else {
      dynamicClasses[name] = namespaceRuleKeyframes(rules, scopeId, table2.keyframes);
    }
  }
  const hasDynamic = Object.keys(dynamicClasses).length > 0;
  const dynamicTable = hasDynamic ? {
    version: 1,
    classes: dynamicClasses,
    ...table2.keyframes !== void 0 ? { keyframes: table2.keyframes } : {}
  } : void 0;
  return { scopeId, staticStyles, dynamicTable, elementClasses, classNames, unsupported, usesVars };
}

// src/css/inline.ts
var TRANSFORM_PREFIX2 = "transform:";
function convertInlineStyle(text) {
  const out = emptyResult();
  const problems = [];
  const env = { remPx: 16, lookup: () => void 0 };
  for (const item of parseCss(text)) {
    if (item.kind !== "decl") {
      problems.push(`${item.kind === "rule" ? item.selector : `@${item.name}`} is not a declaration`);
      continue;
    }
    convertDeclaration(item.property, item.value, env, out, (property, reason) => problems.push(`${property}: ${reason}`));
  }
  for (const key in out.dynamic) problems.push(`${key}: a viewport or safe-area unit is only for classes (\`w-[50vw]\`); a style written at build time cannot know the device`);
  if (problems.length > 0) return { error: problems.join("; ") };
  const style = {};
  for (const key in out.style) {
    const value = out.style[key];
    if (value !== null && value !== void 0) style[key] = value;
  }
  const transform = [];
  for (const key of TRANSFORM_KEYS) {
    if (!(key in style)) continue;
    transform.push({ [key.slice(TRANSFORM_PREFIX2.length)]: style[key] });
    delete style[key];
  }
  if (transform.length > 0) style.transform = [...transform, ...Array.isArray(style.transform) ? style.transform : []];
  const filters = [];
  const dsColor = typeof style["filter:dropShadowColor"] === "string" ? style["filter:dropShadowColor"] : void 0;
  for (const key of FILTER_KEYS) {
    const val = style[key];
    delete style[key];
    if (val === void 0 || val === null || key === "filter:dropShadowColor") continue;
    if (key === "filter:dropShadow") {
      for (const s of Array.isArray(val) ? val : [val]) {
        filters.push({ dropShadow: dsColor !== void 0 ? { ...s, color: dsColor } : s });
      }
    } else if (typeof val === "number") {
      filters.push({ [key.slice("filter:".length)]: val });
    }
  }
  if (filters.length > 0) style.filter = [...filters, ...Array.isArray(style.filter) ? style.filter : []];
  if (Object.keys(out.fontRelative).length > 0) style.fontRelative = out.fontRelative;
  return { style };
}

// src/html-tags.ts
var ELEMENTS = {};
for (const name of "div section header footer main nav article aside ul ol li form label figure fieldset dl dd".split(" ")) ELEMENTS[name] = "view";
for (const name of "p span h1 h2 h3 h4 h5 h6 strong b em i small code blockquote figcaption dt mark kbd time abbr s u del ins q cite sub sup var samp dfn data".split(" ")) ELEMENTS[name] = "text";
Object.assign(ELEMENTS, { button: "button", a: "link", img: "image", input: "input", textarea: "textarea", dialog: "dialog", svg: "svg", pre: "pre", br: "br", hr: "rule" });
var INLINE = new Set("span strong b em i small code a br mark kbd time abbr s u del ins q cite sub sup var samp dfn data".split(" "));
var HOST_TAGS = {
  view: "native-view",
  rule: "native-view",
  text: "native-text",
  pre: "native-text",
  button: "native-pressable",
  link: "native-pressable",
  image: "native-image"
};
function hostTagOf(name) {
  const kind = Object.hasOwn(ELEMENTS, name) ? ELEMENTS[name] : void 0;
  return kind === void 0 ? void 0 : HOST_TAGS[kind];
}
var USER_AGENT_STYLES = new Set("b strong em i cite dfn var u ins s del code kbd samp pre small sub sup mark h1 h2 h3 h4 h5 h6".split(" "));

// src/lower-html.ts
var PACKAGE = "expo-svelte";
var CORE = `${PACKAGE}/core`;
var FOREIGN = `${PACKAGE}/foreign`;
var ROUTER = `${PACKAGE}/router`;
var SOURCE_HELPER = "__expoSvelteSource";
var INPUT_EVENT_HELPER = "__expoSvelteInputEvent";
var WEB_SPREAD_HELPER = "__expoSvelteWebSpread";
var WEB_CLICK_SPREAD_HELPER = "__expoSvelteWebClickSpread";
var HTML_CLASS_HELPER = "__expoSvelteHtmlClass";
var CLICK_HELPER = "__expoSvelteClick";
var SUBMIT_HELPER = "__expoSvelteSubmit";
var HREF_HELPER = "__expoSvelteHref";
var STYLE_HELPER = "__expoSvelteStyleProps";
var BIND_HELPER = "__expoSvelteBind";
var TAG_HELPER = "__expoSvelteTag";
var INLINE_HELPER = "__expoSvelteInline";
var VALUE_HELPER = "__expoSvelteValue";
var HTML_HELPER_EXPORTS = {
  [SOURCE_HELPER]: "hostSource",
  [INPUT_EVENT_HELPER]: "hostInputEvent",
  [WEB_SPREAD_HELPER]: "hostWebSpread",
  [WEB_CLICK_SPREAD_HELPER]: "hostWebClickSpread",
  [HTML_CLASS_HELPER]: "hostHtmlClass",
  [CLICK_HELPER]: "hostClick",
  [SUBMIT_HELPER]: "hostSubmit",
  [HREF_HELPER]: "hostHref",
  [STYLE_HELPER]: "hostStyleProps",
  [BIND_HELPER]: "hostBind",
  [TAG_HELPER]: "hostTag",
  [INLINE_HELPER]: "hostInline"
};
var LINK = "__expoSvelteLink";
var COMPONENTS = { TextInput: "ExpoSvelteTextInput", Switch: "ExpoSvelteSwitch", Modal: "ExpoSvelteModal" };
var SVG_EXPORTS = {
  svg: "Svg",
  g: "G",
  path: "Path",
  rect: "Rect",
  circle: "Circle",
  ellipse: "Ellipse",
  line: "Line",
  polygon: "Polygon",
  polyline: "Polyline",
  text: "SvgText",
  tspan: "TSpan",
  textPath: "TextPath",
  use: "Use",
  image: "SvgImage",
  defs: "Defs",
  clipPath: "ClipPath",
  linearGradient: "SvgLinearGradient",
  radialGradient: "RadialGradient",
  stop: "Stop",
  pattern: "Pattern",
  mask: "Mask",
  marker: "SvgMarker",
  symbol: "Symbol",
  foreignObject: "ForeignObject",
  filter: "Filter",
  feBlend: "FeBlend",
  feColorMatrix: "FeColorMatrix",
  feComposite: "FeComposite",
  feDropShadow: "FeDropShadow",
  feFlood: "FeFlood",
  feGaussianBlur: "FeGaussianBlur",
  feMerge: "FeMerge",
  feMergeNode: "FeMergeNode",
  feOffset: "FeOffset"
};
var SVG_IGNORED = /* @__PURE__ */ new Set(["title", "desc", "metadata"]);
var table = "tables have no native equivalent: lay the rows out with flex `div`s (`flex flex-row`)";
var select = "there is no native select: show the choices as a list of `button`s, in a `Modal` if they should cover the screen";
var web = "use `WebView` from `expo-svelte/foreign`";
var textLike = "use a `span` (or `p`)";
var blockLike = "use a `div`";
var HINTS = {
  table,
  thead: table,
  tbody: table,
  tfoot: table,
  tr: table,
  td: table,
  th: table,
  caption: table,
  colgroup: table,
  col: table,
  canvas: "there is no canvas: draw with the SVG components of `expo-svelte` (react-native-svg)",
  video: "use `Video` (react-native-video) or `VideoView` (expo-video) from `expo-svelte/foreign`",
  audio: "there is no audio element: play sound with a native module such as expo-audio",
  iframe: web,
  embed: web,
  object: web,
  select,
  option: select,
  optgroup: select,
  datalist: select,
  progress: "use `ActivityIndicator`, or a `div` whose width follows the value",
  meter: "use a `div` whose width follows the value",
  picture: "use an `img`",
  source: "use `img`, or `Video` from `expo-svelte/foreign`",
  details: blockLike,
  summary: blockLike,
  menu: "use a `ul`",
  legend: textLike,
  address: blockLike,
  hgroup: blockLike,
  search: blockLike,
  bdi: textLike,
  bdo: textLike,
  rp: textLike,
  rt: textLike,
  ruby: textLike,
  wbr: textLike,
  output: textLike,
  map: "image maps have no native equivalent",
  area: "image maps have no native equivalent",
  track: "use `Video` from `expo-svelte/foreign`",
  template: "there is no template element: use a snippet (`{#snippet}`)",
  noscript: "there is no noscript on a device",
  link: "there is nothing to link on a device",
  meta: "there is nothing to describe on a device",
  base: "there is no base URL on a device",
  param: "use `WebView` from `expo-svelte/foreign`"
};
var DEFAULT_HINT = "use a `div` (View) or a `span` (Text), or a component of `expo-svelte`";
var HTML_NAMES = /* @__PURE__ */ new Set([...Object.keys(ELEMENTS), ...Object.keys(HINTS)]);
var OPENING = /<(?!native-|script[\s>]|style[\s>])[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?=[\s/>])|<svelte:(?:head|window|document|body|element)(?=[\s/>])/;
function mayHaveHtml(content) {
  return OPENING.test(content);
}
var UNSUPPORTED_TYPES = {
  radio: "there is no native radio: use a `button` per choice and keep the chosen one in state",
  submit: "use a `button`",
  reset: "use a `button`",
  button: "use a `button`",
  image: "use a `button` around an `img`",
  file: "there is no file input: pick files with a native module such as expo-document-picker",
  range: "there is no slider here: build one with gestures (`Gesture` from `expo-svelte`)",
  color: "there is no color picker",
  hidden: "keep the value in a variable",
  date: "use `DateTimePicker` from `expo-svelte/foreign`",
  time: "use `DateTimePicker` from `expo-svelte/foreign`",
  "datetime-local": "use `DateTimePicker` from `expo-svelte/foreign`",
  month: "use `DateTimePicker` from `expo-svelte/foreign`",
  week: "use `DateTimePicker` from `expo-svelte/foreign`"
};
var TRANSITION_EVENTS = ["introstart", "introend", "outrostart", "outroend"];
var INPUT_EVENTS = ["input", "change", "focus", "blur", "keydown", "keyup"];
var lines = (text) => text.split("\n").length - 1;
var WHITESPACE = /^[ \t\n\r\f]*$/;
var NUMBER = /^\d+(?:\.\d+)?(?:px)?$/;
function unflattenable(text) {
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === '"' || char === "'") {
      for (at++; at < text.length && text[at] !== char; at++) if (text[at] === "\\") at++;
    } else if (char === "`") {
      const from = at;
      for (at++; at < text.length && text[at] !== "`"; at++) if (text[at] === "\\") at++;
      if (text.slice(from, at).includes("\n")) return true;
    } else if (char === "/" && text[at + 1] === "/") return true;
    else if (char === "/" && text[at + 1] === "*") {
      const end = text.indexOf("*/", at + 2);
      at = end < 0 ? text.length : end + 1;
    }
  }
  return false;
}
function isFunctionLiteral(expression) {
  return expression.type === "ArrowFunctionExpression" || expression.type === "FunctionExpression";
}
function oneLine(text) {
  return unflattenable(text) ? text : text.replace(/[ \t]*\r?\n[ \t]*/g, " ");
}
var READ_ONLY = /* @__PURE__ */ new Set(["Identifier", "Literal", "ObjectExpression", "ArrayExpression", "Property", "SpreadElement", "MemberExpression", "ChainExpression", "ConditionalExpression", "LogicalExpression", "BinaryExpression", "TemplateLiteral", "TemplateElement"]);
function repeatableSource(content, expression) {
  const reads = (node) => {
    if (!READ_ONLY.has(node.type) || node.type === "TemplateElement" && node.value.raw.includes("\n")) return false;
    for (const key in node) {
      if (key === "metadata" || key === "type" || key === "start" || key === "end" || key === "loc") continue;
      const value = node[key];
      if (value && typeof value === "object" && !(Array.isArray(value) ? value.every((item) => item === null || typeof item !== "object" || reads(item)) : typeof value.type !== "string" || reads(value))) return false;
    }
    return true;
  };
  const source = content.slice(expression.start, expression.end);
  if (!reads(expression)) return void 0;
  const flat = oneLine(source);
  return flat.includes("\n") ? void 0 : flat;
}
function bindThisText(content, attribute, spreads) {
  const expression = attribute.expression;
  if (expression.type === "SequenceExpression") return void 0;
  const keys = [];
  const collect = (node) => {
    if (node.type !== "MemberExpression") return;
    collect(node.object);
    if (node.computed && node.property.type !== "Literal") keys.push(node.property);
  };
  collect(expression);
  let target = content.slice(expression.start, expression.end);
  for (let index = keys.length - 1; index >= 0; index--) {
    const key = keys[index];
    target = `${target.slice(0, key.start - expression.start)}__k[${index}]${target.slice(key.end - expression.start)}`;
  }
  target = oneLine(target);
  const call = `${BIND_HELPER}((__k, __v) => (${target} = __v), (__k) => ${target}, [${keys.map((key) => content.slice(key.start, key.end)).join(", ")}])`;
  return `ref={${spreads ? `${VALUE_HELPER}(${call})` : call}}`;
}
function lowerHtml(ast, content, filename, warn = () => {
}, htmlImage = "native") {
  const out = { elements: /* @__PURE__ */ new Map(), edits: [], helpers: /* @__PURE__ */ new Set(), imports: [], setup: [] };
  const problems = [];
  const components = /* @__PURE__ */ new Set();
  const foreignComponents = /* @__PURE__ */ new Set();
  const svgComponents = /* @__PURE__ */ new Set();
  let link = false;
  const slice = (node) => content.slice(node.start, node.end);
  const where = (node) => {
    const before = content.slice(0, node.start);
    return `${filename ?? "component"}:${lines(before) + 1}:${node.start - before.lastIndexOf("\n")}`;
  };
  const fail = (node, message) => {
    problems.push(`${where(node)} ${message}`);
  };
  const replace = (start, end, text) => {
    const lost = lines(content.slice(start, end)) - lines(text);
    out.edits.push({ start, end, text: lost > 0 ? text + "\n".repeat(lost) : text });
  };
  const edited = /* @__PURE__ */ new Set();
  const replaceNode = (node, text) => {
    edited.add(node);
    replace(node.start, node.end, text);
  };
  const moveOut = (node, written) => {
    edited.add(node);
    out.edits.push({ start: node.start, end: node.end, text: "" });
    const lost = lines(slice(node)) - lines(written);
    return lost > 0 ? written + "\n".repeat(lost) : written;
  };
  const rename = (attribute, to) => {
    edited.add(attribute);
    if (content[attribute.start] === "{") out.edits.push({ start: attribute.start, end: attribute.start, text: `${to}=` });
    else out.edits.push({ start: attribute.start, end: attribute.start + attribute.name.length, text: to });
  };
  const helper = (name) => {
    out.helpers.add(name);
    return name;
  };
  const attributeNamed = (node, name) => node.attributes.find((attribute) => attribute.type === "Attribute" && attribute.name === name);
  const directive = (node, type, name) => node.attributes.find((attribute) => attribute.type === type && attribute.name === name);
  const expressionSource = (expression) => content.slice(expression.start, expression.end);
  const staticText = (attribute) => {
    const value = attribute.value;
    if (value === true) return void 0;
    if (Array.isArray(value)) return value.every((part) => part.type === "Text") ? value.map((part) => part.data).join("") : void 0;
    return value.type === "ExpressionTag" && value.expression.type === "Literal" && typeof value.expression.value === "string" ? value.expression.value : void 0;
  };
  const valueSource = (attribute) => {
    const value = attribute.value;
    if (value === true) return "true";
    if (!Array.isArray(value)) return expressionSource(value.expression);
    const parts = value;
    if (parts.length === 1 && parts[0].type === "ExpressionTag") return expressionSource(parts[0].expression);
    if (parts.every((part) => part.type === "Text")) return JSON.stringify(parts.map((part) => part.data).join(""));
    let template = "`";
    for (const part of parts) template += part.type === "Text" ? part.data.replace(/[`\\$]/g, (match) => `\\${match}`) : `\${(${expressionSource(part.expression)}) ?? ""}`;
    return `${template}\``;
  };
  const handlerSource = (attribute, web2) => {
    if (attribute.type === "Attribute" && attribute.name === `on${web2}` && attribute.value !== true && !Array.isArray(attribute.value)) return { source: expressionSource(attribute.value.expression), expression: attribute.value.expression };
    if (attribute.type === "OnDirective" && attribute.name === web2 && attribute.expression && attribute.modifiers.length === 0) return { source: expressionSource(attribute.expression), expression: attribute.expression };
    return void 0;
  };
  const handlerOf = (node, web2) => {
    const spread = node.attributes.some((attribute) => attribute.type === "SpreadAttribute");
    for (const attribute of node.attributes) {
      const found = handlerSource(attribute, web2);
      if (found !== void 0) return { attribute, ...found, spread };
    }
    return void 0;
  };
  const nativeHandler = (found, to) => {
    const name = to === "onPress" && !found.spread && !isFunctionLiteral(found.expression) ? "nativeOnPress" : to;
    if (found.attribute.type === "Attribute") rename(found.attribute, name);
    else replaceNode(found.attribute, `${name}={${found.source}}`);
  };
  const wrappedHandler = (found, to, parameter, call) => {
    replaceNode(found.attribute, `${to}={(${parameter}) => (${found.source})?.(${call})}`);
  };
  const numberAttribute = (attribute, name = attribute.name) => {
    const text = staticText(attribute);
    if (text === void 0 || !NUMBER.test(text.trim())) return false;
    replaceNode(attribute, `${name}={${Number.parseFloat(text)}}`);
    return true;
  };
  const unsupportedBinding = (node, attribute, hint) => {
    fail(attribute, `bind:${attribute.name} on <${node.name}> is not supported on native: ${hint}`);
  };
  const rejectDirectives = (node, allowed = () => false) => {
    for (const attribute of node.attributes) {
      if (attribute.type === "ClassDirective" && !allowed(attribute)) fail(attribute, `class:${attribute.name} on <${node.name}> is not supported on native here: give \`class\` an array or an object (\`class={[...]}\`)`);
      else if (attribute.type === "BindDirective" && attribute.name !== "this" && !allowed(attribute)) {
        const sizes = /^(?:client|offset)(?:Width|Height)$|^contentRect$|^contentBoxSize$|^borderBoxSize$|^devicePixelContentBoxSize$/;
        unsupportedBinding(node, attribute, sizes.test(attribute.name) ? "measure with `onLayout`" : "there is nothing to bind to on a native view");
      }
    }
  };
  const warnUnhandled = (node, handled) => {
    for (const attribute of node.attributes) {
      if (attribute.type === "OnDirective" && !edited.has(attribute)) {
        const modifiers = attribute.modifiers.map((modifier) => `|${modifier}`).join("");
        const source = handlerSource(attribute, attribute.name);
        if (source === void 0) {
          fail(attribute, `on:${attribute.name}${modifiers} on <${node.name}> is not supported on native: write the \`on${attribute.name}\` attribute with a function, and call \`event.preventDefault()\` in it for a modifier`);
          continue;
        }
        replaceNode(attribute, `on${attribute.name}={${source.source}}`);
      }
      const event = attribute.type === "Attribute" && attribute.value !== true && /^on[a-z]+$/.test(attribute.name) ? attribute.name.slice(2) : attribute.type === "OnDirective" ? attribute.name : void 0;
      if (event === void 0 || handled.includes(event)) continue;
      warn(`${where(attribute)} ${attribute.type === "Attribute" ? attribute.name : `on:${event}`} on <${node.name}> never runs on a device: a native element has no "${event}" event (the web still calls it)`);
    }
  };
  const lowerStyle = (node, property, handled, generated) => {
    const attribute = attributeNamed(node, "style");
    const directives = node.attributes.filter((other) => other.type === "StyleDirective");
    let own;
    let rewrite = directives.length > 0;
    if (attribute && attribute.value !== true) {
      if (!Array.isArray(attribute.value)) own = expressionSource(attribute.value.expression);
      else {
        const text2 = staticText(attribute);
        if (text2 === void 0) {
          fail(attribute, `style="..." with {...} in it is not supported on native: write the style as an object (\`style={{ ... }}\`), give the element a class, or use \`style:property={value}\``);
          return;
        }
        const converted = convertInlineStyle(text2);
        if ("error" in converted) {
          fail(attribute, `style="${text2.trim()}" on <${node.name}> cannot be converted: ${converted.error}`);
          return;
        }
        if (Object.keys(converted.style).length > 0) own = JSON.stringify(converted.style);
        rewrite = true;
      }
    }
    if (!rewrite) return;
    const parts = own === void 0 ? [] : [own];
    if (directives.length > 0) {
      const entries = [];
      for (const style of directives) {
        if (style.value === true && !/^[A-Za-z_$][\w$]*$/.test(style.name)) fail(style, `style:${style.name} needs a value: write style:${style.name}={...}`);
        entries.push(moveOut(style, `${JSON.stringify(style.name)}: ${style.value === true ? style.name : valueSource(style)}`));
        handled?.add(style);
      }
      parts.push(`${helper(STYLE_HELPER)}({ ${entries.join(", ")} })`);
    }
    const text = parts.length === 0 ? void 0 : parts.length === 1 ? parts[0] : `[${parts.join(", ")}]`;
    if (attribute) {
      handled?.add(attribute);
      replaceNode(attribute, text === void 0 ? "" : `${property}={${text}}`);
    } else if (text !== void 0) generated.push(`${property}={${text}}`);
  };
  const hasRole = (node) => node.attributes.some((attribute) => attribute.type === "Attribute" && (attribute.name === "role" || attribute.name === "accessibilityRole"));
  const press = (node, handled, generated, after) => {
    const click = handlerOf(node, "click");
    if (click) handled.add(click.attribute);
    if (after === void 0) {
      if (click) nativeHandler(click, "onPress");
      return click !== void 0;
    }
    const call = `onPress={(__event) => ${helper(CLICK_HELPER)}(__event, ${click ? click.source : "undefined"}, ${after})}`;
    if (click) replaceNode(click.attribute, call);
    else generated.push(call);
    return click !== void 0;
  };
  const host = (node, kind, context) => {
    const handled = /* @__PURE__ */ new Set();
    const inline = kind === "text" && INLINE.has(node.name) || kind === "link" && context === "text";
    const generated = kind === "image" ? [] : [inline ? 'nativeHtml="inline"' : "nativeHtml={true}"];
    if (USER_AGENT_STYLES.has(node.name)) generated.push(`nativeBase="${node.name}"`);
    const events = ["click", ...TRANSITION_EVENTS];
    const role = (name) => {
      if (!hasRole(node)) generated.push(`accessibilityRole="${name}"`);
    };
    let tag = "native-view";
    let inside = "view";
    let isVoid = false;
    let spreadHelper = WEB_SPREAD_HELPER;
    if (kind === "text" || kind === "pre") {
      tag = "native-text";
      inside = "text";
      if (/^h[1-6]$/.test(node.name)) role("header");
      press(node, handled, generated);
    } else if (kind === "link") {
      const inText = context === "text";
      tag = inText ? "native-text" : "native-pressable";
      inside = inText ? "text" : "view";
      role("link");
      link = true;
      spreadHelper = WEB_CLICK_SPREAD_HELPER;
      press(node, handled, generated, `(__event) => ${LINK}(${helper(HREF_HELPER)}(__event))`);
    } else if (kind === "button") {
      tag = "native-pressable";
      role("button");
      generated.push("nativeButton={true}");
      spreadHelper = WEB_CLICK_SPREAD_HELPER;
      press(node, handled, generated, `(__event) => ${helper(SUBMIT_HELPER)}(__event)`);
    } else if (kind === "image") {
      tag = "native-image";
      isVoid = true;
      imageAttributes(node, handled);
      press(node, handled, generated);
      events.push("load", "error");
    } else if (kind === "rule") {
      isVoid = true;
      generated.push('nativeBase="hairline"');
    } else {
      if (node.name === "form") {
        generated.push("nativeForm={true}");
        events.push("submit");
      }
      if (press(node, handled, generated)) tag = "native-pressable";
    }
    lowerStyle(node, "nativeStyle", handled, generated);
    rejectDirectives(node, (attribute) => attribute.type === "ClassDirective");
    warnUnhandled(node, events);
    out.elements.set(node, { tag, handled, attributes: generated.map((attribute) => ` ${attribute}`).join(""), isVoid, spreadHelper });
    return kind === "image" || kind === "rule" ? "unknown" : inside;
  };
  const imageAttributes = (node, handled) => {
    for (const attribute of node.attributes) {
      if (attribute.type !== "Attribute") continue;
      if (attribute.name === "src" && attribute.value !== true) {
        handled.add(attribute);
        const text = staticText(attribute);
        replaceNode(attribute, `source={${text === void 0 ? `${helper(SOURCE_HELPER)}(${valueSource(attribute)})` : `{ uri: ${JSON.stringify(text)} }`}}`);
      } else if ((attribute.name === "width" || attribute.name === "height") && numberAttribute(attribute)) handled.add(attribute);
      else if (attribute.name === "onload" || attribute.name === "onerror") {
        handled.add(attribute);
        rename(attribute, attribute.name === "onload" ? "onLoad" : "onError");
      }
    }
  };
  const asComponent = (node, component, generated) => {
    components.add(component);
    for (const attribute of node.attributes) {
      if (attribute.type !== "UseDirective" && attribute.type !== "TransitionDirective" && attribute.type !== "AnimateDirective") continue;
      const kind = attribute.type === "UseDirective" ? "use:" : attribute.type === "AnimateDirective" ? "animate:" : attribute.intro && !attribute.outro ? "in:" : attribute.outro && !attribute.intro ? "out:" : "transition:";
      warn(`${where(attribute)} ${kind}${attribute.name} on <${node.name}> is left out on native: the control is a component, which takes no DOM directive, and a native element runs none`);
      replaceNode(attribute, "");
    }
    out.edits.push({ start: node.start + 1, end: node.start + 1 + node.name.length, text: COMPONENTS[component] + generated.map((attribute) => ` ${attribute}`).join("") });
    if (slice(node).endsWith("/>")) return;
    if (node.name === "input") out.edits.push({ start: node.end - 1, end: node.end - 1, text: " /" });
    else {
      const close = content.lastIndexOf(`</${node.name}`, node.end - 1);
      if (close > node.start) out.edits.push({ start: close + 2, end: close + 2 + node.name.length, text: COMPONENTS[component] });
    }
  };
  const thisAsRef = (attribute, spreads = false) => {
    const text = bindThisText(content, attribute, spreads);
    if (text === void 0) return;
    helper(BIND_HELPER);
    if (spreads) helper(VALUE_HELPER);
    replaceNode(attribute, text);
  };
  const textareaValue = (node, generated) => {
    const nodes = node.fragment.nodes;
    if (nodes.length === 0 || attributeNamed(node, "value") || directive(node, "BindDirective", "value")) return;
    if (!nodes.every((child) => child.type === "Text" || child.type === "ExpressionTag")) return;
    let template = "`";
    let lost = 0;
    for (const [index, child] of nodes.entries()) {
      if (child.type === "Text") {
        let data = child.data;
        if (index === 0 && data.startsWith("\n")) {
          data = data.slice(1);
          lost++;
        }
        template += data.replace(/[`\\]|\$\{/g, (match) => `\\${match}`);
      } else template += `\${(${expressionSource(child.expression)}) ?? ""}`;
    }
    const written = `value={${template}\`}${"\n".repeat(lost)}`;
    const range = { start: nodes[0].start, end: nodes[nodes.length - 1].end };
    generated.push(moveOut(range, written));
  };
  const lowerTextInput = (node, multiline) => {
    const generated = ["nativeHtml={true}"];
    const typeAttribute = multiline ? void 0 : attributeNamed(node, "type");
    if (typeAttribute && typeAttribute.value !== true) {
      const text = staticText(typeAttribute);
      if (text !== void 0) {
        const type = text.trim().toLowerCase();
        if (type === "checkbox") {
          lowerCheckbox(node, typeAttribute);
          return;
        }
        if (Object.hasOwn(UNSUPPORTED_TYPES, type)) {
          fail(node, `<input type="${text}"> is not supported on native: ${UNSUPPORTED_TYPES[type]}`);
          return;
        }
      }
    }
    if (multiline) {
      if (!attributeNamed(node, "multiline")) generated.push("multiline={true}");
      textareaValue(node, generated);
    }
    for (const attribute of node.attributes) {
      if (attribute.type === "OnDirective" && INPUT_EVENTS.includes(attribute.name)) {
        const found = handlerOf(node, attribute.name);
        if (found?.attribute === attribute) replaceNode(attribute, `on${attribute.name}={${found.source}}`);
      } else if (attribute.type === "BindDirective") {
        if (attribute.name === "this") thisAsRef(attribute);
        else if (attribute.name !== "value") unsupportedBinding(node, attribute, "bind:value is the one a text input has");
      }
    }
    lowerStyle(node, "style", void 0, generated);
    rejectDirectives(node, (attribute) => attribute.type === "BindDirective");
    warnUnhandled(node, INPUT_EVENTS);
    asComponent(node, "TextInput", generated);
  };
  const lowerCheckbox = (node, typeAttribute) => {
    replaceNode(typeAttribute, "");
    const element = [`type: "checkbox"`];
    for (const name of ["name", "id"]) {
      const text = attributeNamed(node, name);
      const value = text && staticText(text);
      if (value !== void 0 && value !== "") element.push(`${name}: ${JSON.stringify(value)}`);
    }
    const change = () => `${helper(INPUT_EVENT_HELPER)}("change", __value, { ${element.join(", ")} })`;
    for (const attribute of node.attributes) {
      if (attribute.type === "Attribute") {
        if (attribute.name === "checked") {
          if (attribute.value === true || staticText(attribute) !== void 0) replaceNode(attribute, "value={true}");
          else rename(attribute, "value");
        } else if (attribute.name === "value") replaceNode(attribute, "");
        else if (attribute.name === "onchange") {
          const found = handlerOf(node, "change");
          if (found?.attribute === attribute) wrappedHandler(found, "onValueChange", "__value", change());
        }
      } else if (attribute.type === "OnDirective" && attribute.name === "change") {
        const found = handlerOf(node, "change");
        if (found) wrappedHandler(found, "onValueChange", "__value", change());
      } else if (attribute.type === "BindDirective") {
        if (attribute.name === "checked") replaceNode(attribute, `bind:value={${expressionSource(attribute.expression)}}`);
        else if (attribute.name === "this") thisAsRef(attribute);
        else unsupportedBinding(node, attribute, attribute.name === "group" ? "keep the choice in state" : "`bind:checked` is the one a checkbox has");
      }
    }
    const generated = [];
    lowerStyle(node, "style", void 0, generated);
    rejectDirectives(node, (attribute) => attribute.type === "BindDirective");
    warnUnhandled(node, ["change"]);
    asComponent(node, "Switch", generated);
  };
  const asSvgComponent = (node, exportName, generated) => {
    const alias = `ExpoSvelte${exportName}`;
    svgComponents.add(exportName);
    for (const attribute of node.attributes) {
      if (attribute.type !== "UseDirective" && attribute.type !== "TransitionDirective" && attribute.type !== "AnimateDirective") continue;
      const kind = attribute.type === "UseDirective" ? "use:" : attribute.type === "AnimateDirective" ? "animate:" : attribute.intro && !attribute.outro ? "in:" : attribute.outro && !attribute.intro ? "out:" : "transition:";
      warn(`${where(attribute)} ${kind}${attribute.name} on <${node.name}> is left out on native: the SVG element is a component, which takes no DOM directive`);
      replaceNode(attribute, "");
    }
    out.edits.push({ start: node.start + 1, end: node.start + 1 + node.name.length, text: alias + generated.map((attribute) => ` ${attribute}`).join("") });
    if (slice(node).endsWith("/>")) return;
    const close = content.lastIndexOf(`</${node.name}`, node.end - 1);
    if (close > node.start) out.edits.push({ start: close + 2, end: close + 2 + node.name.length, text: alias });
  };
  const lowerExpoImage = (node) => {
    foreignComponents.add("ExpoImage");
    const generated = [];
    const handled = /* @__PURE__ */ new Set();
    imageAttributes(node, handled);
    const click = handlerOf(node, "click");
    if (click) nativeHandler(click, "onPress");
    const classDirectives = [];
    for (const attribute of node.attributes) {
      if (attribute.type === "BindDirective" && attribute.name === "this") thisAsRef(attribute);
      else if (attribute.type === "ClassDirective") classDirectives.push(attribute);
      else if (attribute.type === "UseDirective" || attribute.type === "TransitionDirective" || attribute.type === "AnimateDirective") {
        const kind = attribute.type === "UseDirective" ? "use:" : attribute.type === "AnimateDirective" ? "animate:" : attribute.intro && !attribute.outro ? "in:" : attribute.outro && !attribute.intro ? "out:" : "transition:";
        warn(`${where(attribute)} ${kind}${attribute.name} on <img> is left out on native: ExpoImage is a component, which takes no DOM directive`);
        replaceNode(attribute, "");
      }
    }
    if (classDirectives.length > 0) {
      const classParts = [];
      const classAttr = attributeNamed(node, "class");
      if (classAttr) {
        classParts.push(valueSource(classAttr));
        replaceNode(classAttr, "");
      }
      for (const dir of classDirectives) {
        const expr = expressionSource(dir.expression);
        classParts.push(`(${expr}) && ${JSON.stringify(dir.name)}`);
        replaceNode(dir, "");
      }
      generated.push(`class={[${classParts.join(", ")}]}`);
    }
    lowerStyle(node, "style", void 0, generated);
    rejectDirectives(node, (attribute) => attribute.type === "ClassDirective" || attribute.type === "BindDirective" && attribute.name === "this");
    warnUnhandled(node, ["click", "load", "error"]);
    out.edits.push({ start: node.start + 1, end: node.start + 1 + node.name.length, text: `ExpoSvelteExpoImage${generated.map((a) => ` ${a}`).join("")}` });
    if (!slice(node).endsWith("/>")) out.edits.push({ start: node.end - 1, end: node.end - 1, text: " /" });
  };
  const lowerSvgElement = (node, exportName) => {
    const generated = node.name === "svg" ? ["nativeHtml={true}"] : [];
    const click = handlerOf(node, "click");
    if (click) nativeHandler(click, "onPress");
    const classDirectives = [];
    for (const attribute of node.attributes) {
      if (attribute.type === "BindDirective" && attribute.name === "this") thisAsRef(attribute);
      else if (attribute.type === "ClassDirective") classDirectives.push(attribute);
    }
    if (classDirectives.length > 0) {
      const classParts = [];
      const classAttr = attributeNamed(node, "class");
      if (classAttr) {
        classParts.push(valueSource(classAttr));
        replaceNode(classAttr, "");
      }
      for (const dir of classDirectives) {
        const expr = expressionSource(dir.expression);
        classParts.push(`(${expr}) && ${JSON.stringify(dir.name)}`);
        replaceNode(dir, "");
      }
      generated.push(`class={[${classParts.join(", ")}]}`);
    }
    lowerStyle(node, "style", void 0, generated);
    rejectDirectives(node, (attribute) => attribute.type === "ClassDirective");
    warnUnhandled(node, ["click"]);
    asSvgComponent(node, exportName, generated);
  };
  const visitDynamicSvg = (node) => {
    const alias = "ExpoSvelteSvgElement";
    svgComponents.add("SvgElement");
    out.edits.push({ start: node.start + 1, end: node.start + 1 + "svelte:element".length, text: alias });
    const headerBeforeTag = content.slice(node.start, node.tag.start);
    const thisMatch = /\bthis(?=\s*=)/.exec(headerBeforeTag);
    if (thisMatch) {
      const at = node.start + thisMatch.index;
      out.edits.push({ start: at, end: at + 4, text: "tag" });
    }
    if (!slice(node).endsWith("/>")) {
      const close = content.lastIndexOf("</svelte:element", node.end - 1);
      if (close > node.start) out.edits.push({ start: close + 2, end: close + 2 + "svelte:element".length, text: alias });
    }
    for (const attribute of node.attributes) {
      if (attribute.type === "BindDirective" && attribute.name === "this") thisAsRef(attribute);
      else if (attribute.type === "Attribute" && attribute.name === "onclick" && attribute.value !== true) rename(attribute, "onPress");
      else if (attribute.type === "OnDirective" && attribute.expression && attribute.modifiers.length === 0) {
        replaceNode(attribute, `on${attribute.name === "click" ? "Press" : attribute.name}={${expressionSource(attribute.expression)}}`);
      }
    }
    visitFragment(node.fragment, "svg");
  };
  const lowerDialog = (node) => {
    const generated = ["nativeHtml={true}"];
    const open = attributeNamed(node, "open");
    const bound = directive(node, "BindDirective", "open");
    if (!open && !bound) generated.push("open={false}");
    const close = handlerOf(node, "close");
    if (close) nativeHandler(close, "onRequestClose");
    for (const attribute of node.attributes) if (attribute.type === "BindDirective" && attribute.name === "this") thisAsRef(attribute);
    lowerStyle(node, "style", void 0, generated);
    rejectDirectives(node, (attribute) => attribute === bound);
    warnUnhandled(node, ["close"]);
    asComponent(node, "Modal", generated);
  };
  const blank = (node) => node.type === "Comment" || node.type === "Text" && WHITESPACE.test(node.data);
  const inlineNode = (node) => node.type === "Text" || node.type === "ExpressionTag" || node.type === "Comment" || node.type === "RegularElement" && INLINE.has(node.name);
  const lineMembers = (nodes) => {
    const members = /* @__PURE__ */ new Set();
    let run = [];
    const finish = () => {
      let from = 0;
      let to = run.length;
      while (from < to && blank(run[from])) from++;
      while (to > from && blank(run[to - 1])) to--;
      const body = run.slice(from, to);
      run = [];
      if (!body.some((node) => node.type === "ExpressionTag" || node.type === "Text" && !WHITESPACE.test(node.data))) return;
      for (const node of body) members.add(node);
    };
    for (const node of nodes) {
      if (inlineNode(node)) run.push(node);
      else finish();
    }
    finish();
    return members;
  };
  const preformatted = (text, first) => {
    let data = text.data;
    let prefix = "";
    if (first && data.startsWith("\n")) {
      data = data.slice(1);
      prefix = "\n";
    }
    if (data === "") return;
    replace(text.start, text.end, `${prefix}{\`${data.replace(/[`\\]|\$\{/g, (match) => `\\${match}`)}\`}`);
  };
  const visitFragment = (fragment, context, pre) => {
    const nodes = fragment.nodes;
    const members = context === "view" ? lineMembers(nodes) : /* @__PURE__ */ new Set();
    for (const [index, node] of nodes.entries()) {
      if (pre && node.type === "Text") preformatted(node, pre === "start" && index === 0);
      else visitNode(node, members.has(node) ? "text" : context, pre === void 0 ? void 0 : "inside");
    }
  };
  const visitDynamic = (node) => {
    const tag = node.tag;
    let marker = " nativeHtml={true}";
    if (tag.type === "Literal" && typeof tag.value === "string") {
      const host2 = tag.value.startsWith("native-") ? tag.value : hostTagOf(tag.value);
      if (host2 === void 0) fail(tag, `<svelte:element this="${tag.value}"> has no native equivalent: ${Object.hasOwn(HINTS, tag.value) ? HINTS[tag.value] : DEFAULT_HINT}`);
      else if (host2 !== tag.value) out.edits.push({ start: tag.start, end: tag.end, text: host2 });
      if (INLINE.has(tag.value) && host2 === "native-text") marker = ' nativeHtml="inline"';
    } else {
      out.edits.push({ start: tag.start, end: tag.start, text: `${helper(TAG_HELPER)}(` }, { start: tag.end, end: tag.end, text: ")" });
      const again = repeatableSource(content, tag);
      if (again !== void 0) marker = ` nativeHtml={${helper(INLINE_HELPER)}(${again})}`;
    }
    out.edits.push({ start: node.start + 1 + "svelte:element".length, end: node.start + 1 + "svelte:element".length, text: marker });
    for (const attribute of node.attributes) {
      if (attribute.type === "BindDirective") {
        if (attribute.name === "this") thisAsRef(attribute, true);
        else unsupportedBinding(node, attribute, "there is nothing to bind to on a native view");
      } else if (attribute.type === "Attribute" && attribute.name === "onclick" && attribute.value !== true) {
        rename(attribute, "onPress");
      } else if (attribute.type === "OnDirective") {
        if (attribute.expression && attribute.modifiers.length === 0) replaceNode(attribute, `on${attribute.name === "click" ? "Press" : attribute.name}={${expressionSource(attribute.expression)}}`);
        else fail(attribute, `on:${attribute.name}${attribute.modifiers.map((modifier) => `|${modifier}`).join("")} on <svelte:element> is not supported on native: write the \`on${attribute.name}\` attribute, and call \`event.preventDefault()\` in it for a modifier`);
      } else if (attribute.type === "Attribute" && (attribute.name === "class" || attribute.name === "style" || /^on[a-z]+$/.test(attribute.name)) || attribute.type === "ClassDirective" || attribute.type === "StyleDirective") {
        warn(`${where(attribute)} ${attribute.type === "Attribute" ? attribute.name : `${attribute.type === "ClassDirective" ? "class" : "style"}:${attribute.name}`} on <svelte:element> is not adapted on native (a class, a style and the web's events are for the elements written out): write the element, or use \`native-*\` attributes`);
      }
    }
    visitFragment(node.fragment, "unknown");
  };
  const visitNode = (node, context, pre) => {
    if (node.type === "RegularElement") {
      visitElement(node, context, pre);
      return;
    }
    if (node.type === "SvelteHead") {
      replaceNode(node, "");
      return;
    }
    if (node.type === "SvelteWindow" || node.type === "SvelteDocument" || node.type === "SvelteBody") {
      const name = node.type === "SvelteWindow" ? "svelte:window" : node.type === "SvelteDocument" ? "svelte:document" : "svelte:body";
      fail(node, `<${name}> is not supported on native: there is no ${name.slice(7)} to listen to (read the window's size with \`windowSize\` or \`svelte/reactivity/window\`, and use the events of the elements)`);
      return;
    }
    if (node.type === "SvelteElement") {
      if (context === "svg") visitDynamicSvg(node);
      else visitDynamic(node);
      return;
    }
    const inherit = node.type === "IfBlock" || node.type === "EachBlock" || node.type === "KeyBlock" || node.type === "AwaitBlock";
    for (const key in node) {
      const value = node[key];
      if (key !== "metadata" && value && typeof value === "object" && value.type === "Fragment") visitFragment(value, inherit ? context : "unknown", inherit ? pre : void 0);
    }
  };
  const visitElement = (node, context, pre) => {
    const name = node.name;
    if (name.startsWith("native-")) {
      visitFragment(node.fragment, "unknown");
      return;
    }
    if (context === "svg") {
      if (SVG_IGNORED.has(name)) {
        replaceNode(node, "");
        return;
      }
      if (Object.hasOwn(SVG_EXPORTS, name)) {
        lowerSvgElement(node, SVG_EXPORTS[name]);
        visitFragment(node.fragment, name === "foreignObject" ? "view" : "svg");
        return;
      }
      fail(node, `<${name}> inside <svg> is not supported on native: use standard SVG elements (path, circle, rect, line, g, ...)`);
      return;
    }
    if (!HTML_NAMES.has(name)) {
      fail(node, name.includes("-") ? `<${name}> is a custom element, which is not supported on native: write a component, or a host tag (\`native-view\`)` : `<${name}> is not supported on native: ${DEFAULT_HINT}`);
      return;
    }
    const kind = ELEMENTS[name];
    if (kind === void 0) fail(node, `<${name}> is not supported on native: ${Object.hasOwn(HINTS, name) ? HINTS[name] : DEFAULT_HINT}`);
    else if (kind === "svg") {
      lowerSvgElement(node, "Svg");
      visitFragment(node.fragment, "svg");
    } else if (kind === "input" || kind === "textarea") lowerTextInput(node, kind === "textarea");
    else if (kind === "image" && htmlImage === "expo-image") lowerExpoImage(node);
    else if (kind === "dialog") {
      lowerDialog(node);
      visitFragment(node.fragment, "view");
    } else if (kind === "br") {
      if (context === "text") replaceNode(node, `{"\\n"}`);
      else fail(node, '<br> is not supported on native outside text: put a newline in the text instead (`{"\\n"}`), or use a margin');
    } else {
      const inside = host(node, kind, context);
      if (kind !== "image" && kind !== "rule") visitFragment(node.fragment, inside, kind === "pre" ? "start" : pre ? "inside" : void 0);
    }
  };
  visitFragment(ast.fragment, "unknown");
  if (problems.length) throw new Error(problems.length === 1 ? problems[0] : `${problems.length} HTML elements or attributes have no native equivalent:
${problems.map((problem) => `  ${problem}`).join("\n")}`);
  if (components.size) out.imports.push(`import { ${[...components].sort().map((component) => `${component} as ${COMPONENTS[component]}`).join(", ")} } from "${CORE}";`);
  if (foreignComponents.size) out.imports.push(`import { ${[...foreignComponents].sort().map((component) => `${component} as ExpoSvelte${component}`).join(", ")} } from "${FOREIGN}";`);
  if (svgComponents.size) out.imports.push(`import { ${[...svgComponents].sort().map((component) => `${component} as ExpoSvelte${component}`).join(", ")} } from "${PACKAGE}";`);
  if (link) {
    out.imports.push(`import { useLink as __expoSvelteUseLink } from "${ROUTER}";`);
    out.setup.push(`const ${LINK} = __expoSvelteUseLink();`);
  }
  return out;
}

// src/lower.ts
var PACKAGE2 = "expo-svelte";
var RENDERER = `${PACKAGE2}/renderer`;
var SPREAD_HELPER = "__expoSvelteSpread";
var VALUE_HELPER2 = "__expoSvelteValue";
var CLASS_HELPER = "__expoSvelteClass";
var SCOPED_CLASS_HELPER = "__expoSvelteScopedClass";
var HELPER_EXPORTS = {
  [SPREAD_HELPER]: "hostSpread",
  [VALUE_HELPER2]: "hostValue",
  [CLASS_HELPER]: "hostClass",
  [SCOPED_CLASS_HELPER]: "hostScopedClass",
  ...HTML_HELPER_EXPORTS
};
var LOWERED_TAGS = {
  View: "native-view",
  Text: "native-text",
  ScrollView: "native-scroll",
  Image: "native-image",
  ActivityIndicator: "native-spinner",
  Pressable: "native-pressable"
};
var PRESS_HANDLERS = /* @__PURE__ */ new Set(["onPress", "onPressIn", "onPressOut", "onLongPress", "onPressChange"]);
function fromPackage(source) {
  return typeof source === "string" && (source === PACKAGE2 || source.startsWith(`${PACKAGE2}/`));
}
var UI_SIGNAL_IMPORTS = /* @__PURE__ */ new Set(["uiState", "scrollY", "scrollX", "keyboardHeight", "interpolate", "interpolateColor"]);
function collectImports(program, locals, actions, uiSignals) {
  for (const statement of program?.body ?? []) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type" || !fromPackage(statement.source?.value)) continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue;
      const imported = specifier.imported.name ?? specifier.imported.value;
      if (Object.hasOwn(LOWERED_TAGS, imported)) locals.set(specifier.local.name, imported);
      if ((imported === "gesture" || imported === "uiDrive") && statement.source?.value === PACKAGE2) actions.add(specifier.local.name);
      if (UI_SIGNAL_IMPORTS.has(imported) && statement.source?.value === PACKAGE2) uiSignals.add(specifier.local.name);
    }
  }
}
function exprReferencesUiSignal(expr, uiBindings) {
  if (!expr || uiBindings.size === 0) return false;
  let found = false;
  walk(expr, (node) => {
    if (found) return;
    if (node.type === "Identifier" && uiBindings.has(node.name)) {
      found = true;
    }
  });
  return found;
}
function collectUiBindings(program, uiBindings) {
  if (!program || uiBindings.size === 0) return;
  for (const statement of program.body ?? []) {
    if (statement.type !== "VariableDeclaration") continue;
    for (const decl of statement.declarations ?? []) {
      if (decl.id?.type === "Identifier" && decl.init && exprReferencesUiSignal(decl.init, uiBindings)) {
        uiBindings.add(decl.id.name);
      }
    }
  }
}
function mustStayComponent(node, primitive) {
  for (const attribute of node.attributes) {
    if (attribute.type === "LetDirective") return true;
    if (attribute.type === "BindDirective" && attribute.name !== "this") return true;
    if (attribute.type === "Attribute" && attribute.name === "children") return true;
    if (primitive === "Pressable" && attribute.type === "Attribute" && attribute.name === "style") {
      const value = attribute.value;
      const isStatic = value === true || (Array.isArray(value) ? value.every((part) => part.type === "Text") : value.type === "ExpressionTag" && value.expression.type === "ObjectExpression");
      if (!isStatic) return true;
    }
  }
  return (node.fragment?.nodes ?? []).some((child) => child.type === "SnippetBlock");
}
function classExpression(content, attribute) {
  const value = attribute.value;
  if (value === true) return "true";
  if (!Array.isArray(value)) return content.slice(value.expression.start, value.expression.end);
  let template = "`";
  for (const part of value) {
    template += part.type === "Text" ? part.data.replace(/[`\\]/g, (match) => `\\${match}`) : `\${(${content.slice(part.expression.start, part.expression.end)}) ?? ""}`;
  }
  return `${template}\``;
}
function classSpans(attribute) {
  const value = attribute.value;
  if (value === true) return [];
  if (!Array.isArray(value)) return [value.expression];
  return value.filter((part) => part.type !== "Text").map((part) => part.expression);
}
function copiedSpans(content, text, firstAt, spans) {
  const copies = [];
  let from = firstAt;
  for (const span of spans) {
    const source = content.slice(span.start, span.end);
    if (!source) continue;
    const at = text.indexOf(source, from);
    if (at < 0) continue;
    copies.push({ at, source: span.start, length: source.length });
    from = at + source.length;
  }
  return copies;
}
function couldBeFunction(expression) {
  switch (expression.type) {
    case "Literal":
    case "TemplateLiteral":
    case "ObjectExpression":
    case "ArrayExpression":
    case "BinaryExpression":
    case "UnaryExpression":
    case "UpdateExpression":
      return false;
    default:
      return true;
  }
}
function walk(value, visit) {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) walk(item, visit);
    return;
  }
  const node = value;
  if (typeof node.type === "string") visit(node);
  for (const key in node) if (key !== "metadata") walk(node[key], visit);
}
function lowerPrimitives(content, options = {}) {
  return lowerWithMap(content, options).code;
}
function staticClassLiteral(attribute) {
  if (attribute.value === true || !Array.isArray(attribute.value)) return void 0;
  const parts = attribute.value;
  if (!parts.every((part) => part.type === "Text")) return void 0;
  return parts.map((part) => part.data).join("");
}
function lowerWithMap(content, options = {}) {
  const unchanged = () => ({ code: content, original: (line, column) => ({ line, column }) });
  const hasStyleTag = options.scopedStyles !== false && content.includes("<style");
  if (!content.includes(PACKAGE2) && !(options.html && mayHaveHtml(content)) && !hasStyleTag) return unchanged();
  let ast;
  try {
    ast = parse(content, { modern: true, filename: options.filename });
  } catch {
    return unchanged();
  }
  const locals = /* @__PURE__ */ new Map();
  const actions = /* @__PURE__ */ new Set();
  const uiBindings = /* @__PURE__ */ new Set();
  collectImports(ast.instance?.content, locals, actions, uiBindings);
  collectImports(ast.module?.content, locals, actions, uiBindings);
  collectUiBindings(ast.module?.content, uiBindings);
  collectUiBindings(ast.instance?.content, uiBindings);
  const warn = options.warn ?? ((message) => console.warn(message));
  const rawStyleText = hasStyleTag && typeof ast.css?.content?.styles === "string" ? ast.css.content.styles : "";
  let scoped;
  if (rawStyleText.trim() !== "") {
    scoped = compileScopedStyle(rawStyleText, options.filename ?? "component.svelte", {
      prefixCss: options.prefixCss,
      continuousCorners: options.continuousCorners
    });
    for (const u of scoped.unsupported) {
      warn(`${options.filename ?? "component.svelte"} <style> (${u.className}): ${u.property}: ${u.reason}`);
    }
  }
  const html = options.html ? lowerHtml(ast, content, options.filename, warn, options.htmlImage) : void 0;
  if (!locals.size && !html?.elements.size && !html?.edits.length && !scoped) return unchanged();
  const edits = html ? [...html.edits] : [];
  if (scoped && ast.css) {
    const styleLines = content.slice(ast.css.start, ast.css.end).split("\n").length - 1;
    edits.push({ start: ast.css.start, end: ast.css.end, text: "\n".repeat(styleLines) });
  }
  const helpers = new Set(html?.helpers);
  const scopedStaticUsed = /* @__PURE__ */ new Set();
  const scopedDynamicNames = {};
  if (scoped?.dynamicTable) {
    for (const key of Object.keys(scoped.dynamicTable.classes)) scopedDynamicNames[key] = 1;
  }
  let needsStaticMap = false;
  let needsDynamicNameMap = false;
  const hasScopedRules = scoped !== void 0 && (Object.keys(scoped.staticStyles).length > 0 || scoped.dynamicTable !== void 0);
  const overlapsEdit = (start, end) => edits.some((e) => e.start < end && e.end > start);
  const wrap = (expression, helper) => {
    helpers.add(helper);
    edits.push({ start: expression.start, end: expression.start, text: `${helper}(` }, { start: expression.end, end: expression.end, text: ")" });
  };
  const seen = /* @__PURE__ */ new Set();
  walk(ast.fragment, (node) => {
    if (node.type !== "Component" && node.type !== "RegularElement" || seen.has(node)) return;
    seen.add(node);
    const lowered = node.type === "RegularElement" ? html?.elements.get(node) : void 0;
    const primitive = lowered ? void 0 : locals.get(node.name);
    const elKey = hasScopedRules && node.type === "RegularElement" ? scoped.elementClasses[node.name] : void 0;
    if (node.type === "RegularElement" ? !lowered : !primitive || mustStayComponent(node, primitive)) {
      if (hasScopedRules && scoped) {
        const classAttr = node.attributes.find((a) => a.type === "Attribute" && a.name === "class");
        const staticLit = classAttr && !overlapsEdit(classAttr.start, classAttr.end) ? staticClassLiteral(classAttr) : void 0;
        if (staticLit !== void 0 || elKey !== void 0 && !classAttr) {
          const tokens = staticLit ? staticLit.trim().split(/\s+/).filter(Boolean) : [];
          let touched = false;
          const rewritten = [];
          if (elKey !== void 0) {
            if (Object.hasOwn(scoped.staticStyles, elKey)) {
              scoped.dynamicTable ??= { version: 1, classes: {} };
              scoped.dynamicTable.classes[elKey] = [{ order: 1, style: scoped.staticStyles[elKey] }];
            }
            rewritten.push(`__sc:${scoped.scopeId}:${elKey}`);
            touched = true;
          }
          for (const tok of tokens) {
            if (Object.hasOwn(scoped.staticStyles, tok)) {
              scoped.dynamicTable ??= { version: 1, classes: {} };
              scoped.dynamicTable.classes[tok] = [{ order: 1, style: scoped.staticStyles[tok] }];
              rewritten.push(`__sc:${scoped.scopeId}:${tok}`);
              touched = true;
            } else if (Object.hasOwn(scopedDynamicNames, tok)) {
              rewritten.push(`__sc:${scoped.scopeId}:${tok}`);
              touched = true;
            } else {
              rewritten.push(tok);
            }
          }
          if (touched) {
            if (classAttr) edits.push({ start: classAttr.start, end: classAttr.end, text: `class=${JSON.stringify(rewritten.join(" "))}` });
            else edits.push({ start: node.start + 1 + node.name.length, end: node.start + 1 + node.name.length, text: ` class=${JSON.stringify(rewritten.join(" "))}` });
          }
        }
      }
      return;
    }
    const tag = lowered?.tag ?? LOWERED_TAGS[primitive];
    const spreadHelper = lowered ? lowered.spreadHelper : SPREAD_HELPER;
    const classHelper = lowered ? HTML_CLASS_HELPER : CLASS_HELPER;
    const spreads = node.attributes.some((attribute) => attribute.type === "SpreadAttribute");
    const classes = node.attributes.filter((attribute) => attribute.type === "Attribute" && attribute.name === "class" || attribute.type === "ClassDirective");
    const directives = classes.filter((attribute) => attribute.type === "ClassDirective");
    const toggles = directives.length === 0 ? void 0 : `{ ${directives.map((directive) => `${JSON.stringify(directive.name)}: ${oneLine(content.slice(directive.expression.start, directive.expression.end))}`).join(", ")} }`;
    let extraElementClassAttr = "";
    if (classes.length === 0 && elKey !== void 0 && scoped) {
      if (Object.hasOwn(scoped.staticStyles, elKey)) {
        scopedStaticUsed.add(elKey);
        needsStaticMap = true;
        extraElementClassAttr = ` nativeClass={__es_ss[${JSON.stringify(elKey)}]}`;
      } else {
        helpers.add(classHelper);
        extraElementClassAttr = ` nativeClass={${classHelper}(${JSON.stringify(`__sc:${scoped.scopeId}:${elKey}`)})}`;
      }
    }
    if (classes.length > 0) {
      const own = classes.find((attribute) => attribute.type === "Attribute");
      const parts = [...own ? [classExpression(content, own)] : [], ...toggles ? [toggles] : []];
      const style = lowered ? void 0 : node.attributes.find((attribute) => attribute.type === "Attribute" && attribute.name === "style" && attribute.value !== true && !Array.isArray(attribute.value));
      const copy = style === void 0 ? void 0 : repeatableSource(content, style.value.expression);
      const styleArgument = copy === void 0 ? "" : `, ${copy}`;
      let written;
      let prefixLen;
      const staticLit = hasScopedRules && scoped && !spreads && directives.length === 0 && own ? staticClassLiteral(own) : void 0;
      if (hasScopedRules && scoped && staticLit !== void 0) {
        const tokens = staticLit.trim().split(/\s+/).filter(Boolean);
        const globalOrDyn = [];
        const staticRefs = [];
        let elStaticRef;
        if (elKey !== void 0) {
          if (Object.hasOwn(scoped.staticStyles, elKey)) {
            scopedStaticUsed.add(elKey);
            needsStaticMap = true;
            elStaticRef = `__es_ss[${JSON.stringify(elKey)}]`;
          } else {
            globalOrDyn.push(`__sc:${scoped.scopeId}:${elKey}`);
          }
        }
        for (const tok of tokens) {
          if (Object.hasOwn(scoped.staticStyles, tok)) {
            scopedStaticUsed.add(tok);
            needsStaticMap = true;
            staticRefs.push(`__es_ss[${JSON.stringify(tok)}]`);
          } else if (Object.hasOwn(scopedDynamicNames, tok)) {
            globalOrDyn.push(`__sc:${scoped.scopeId}:${tok}`);
          } else {
            globalOrDyn.push(tok);
          }
        }
        const styleParts = [];
        if (elStaticRef !== void 0) styleParts.push(elStaticRef);
        if (globalOrDyn.length > 0) {
          helpers.add(classHelper);
          styleParts.push(`${classHelper}(${JSON.stringify(globalOrDyn.join(" "))}${styleArgument})`);
        }
        styleParts.push(...staticRefs);
        written = styleParts.length === 0 ? "" : `nativeClass={${styleParts.length === 1 ? styleParts[0] : `[${styleParts.join(", ")}]`}}`;
        prefixLen = "nativeClass={".length;
      } else if (hasScopedRules && scoped) {
        const hasStatics = Object.keys(scoped.staticStyles).length > 0;
        const hasDyn = Object.keys(scopedDynamicNames).length > 0;
        if (hasStatics) {
          needsStaticMap = true;
          for (const k of Object.keys(scoped.staticStyles)) scopedStaticUsed.add(k);
        }
        if (hasDyn) needsDynamicNameMap = true;
        helpers.add(SCOPED_CLASS_HELPER);
        const valExpr = parts.length === 1 ? parts[0] : `[${parts.join(", ")}]`;
        const elArg = elKey !== void 0 ? `, ${JSON.stringify(elKey)}` : "";
        written = `nativeClass={${SCOPED_CLASS_HELPER}(${valExpr}, ${copy ?? "undefined"}, ${lowered ? "true" : "false"}, ${JSON.stringify(scoped.scopeId)}, ${hasStatics ? "__es_ss" : "undefined"}, ${hasDyn ? "__es_sd" : "undefined"}${elArg})}`;
        prefixLen = `nativeClass={${SCOPED_CLASS_HELPER}(`.length;
      } else {
        helpers.add(classHelper);
        written = `nativeClass={${classHelper}(${parts.length === 1 ? parts[0] : `[${parts.join(", ")}]`}${styleArgument})}`;
        prefixLen = `nativeClass={${classHelper}(`.length;
      }
      const dropped = classes.reduce((count, attribute) => count + content.slice(attribute.start, attribute.end).split("\n").length - 1, 0) - (written.split("\n").length - 1);
      const value = dropped > 0 ? written + "\n".repeat(dropped) : written;
      const copies = copiedSpans(content, written, prefixLen, [
        ...own ? classSpans(own) : [],
        ...directives.map((directive) => directive.expression),
        ...style !== void 0 && copy !== void 0 ? [style.value.expression] : []
      ]);
      const at = own ?? (spreads ? void 0 : classes[0]);
      if (at === void 0 && value !== "") edits.push({ start: node.attributes[0].start, end: node.attributes[0].start, text: `${value} ` });
      for (const attribute of classes) edits.push({ start: attribute.start, end: attribute.end, text: attribute === at ? value : "", ...attribute === at && copies.length ? { copies } : {} });
    }
    for (const attribute of node.attributes) {
      if (classes.includes(attribute) || lowered?.handled.has(attribute)) continue;
      if (attribute.type === "BindDirective" && attribute.name === "this") {
        const text = bindThisText(content, attribute, spreads);
        if (text !== void 0) {
          if (spreads) helpers.add(VALUE_HELPER2);
          helpers.add("__expoSvelteBind");
          const lost = content.slice(attribute.start, attribute.end).split("\n").length - text.split("\n").length;
          edits.push({ start: attribute.start, end: attribute.end, text: lost > 0 ? text + "\n".repeat(lost) : text });
          continue;
        }
      }
      if (spreads && attribute.type === "SpreadAttribute") {
        if (toggles === void 0) wrap(attribute.expression, spreadHelper);
        else {
          helpers.add(spreadHelper);
          edits.push({ start: attribute.expression.start, end: attribute.expression.start, text: `${spreadHelper}(` }, { start: attribute.expression.end, end: attribute.expression.end, text: `, ${toggles})` });
        }
      }
      if (spreads && attribute.type === "Attribute" && !attribute.name.startsWith("on") && attribute.name !== "style" && attribute.value !== true && !Array.isArray(attribute.value) && attribute.value.type === "ExpressionTag" && couldBeFunction(attribute.value.expression)) {
        if (content[attribute.start] === "{") edits.push({ start: attribute.start, end: attribute.start, text: `${attribute.name}=` });
        wrap(attribute.value.expression, VALUE_HELPER2);
      }
      if (!spreads && attribute.type === "Attribute" && PRESS_HANDLERS.has(attribute.name) && attribute.value !== true && !Array.isArray(attribute.value) && attribute.value.type === "ExpressionTag" && !isFunctionLiteral(attribute.value.expression)) {
        const renamed = `native${attribute.name[0].toUpperCase()}${attribute.name.slice(1)}`;
        if (content[attribute.start] === "{") edits.push({ start: attribute.start, end: attribute.start, text: `${renamed}=` });
        else edits.push({ start: attribute.start, end: attribute.start + attribute.name.length, text: renamed });
      }
      if (attribute.type === "Attribute" && attribute.name === "style" && content.startsWith("style", attribute.start)) {
        const isUiStyle = uiBindings.size > 0 && attribute.value !== true && !Array.isArray(attribute.value) && attribute.value.type === "ExpressionTag" && exprReferencesUiSignal(attribute.value.expression, uiBindings);
        edits.push({ start: attribute.start, end: attribute.start + "style".length, text: isUiStyle ? "nativeUiStyle" : "nativeStyle" });
      }
      if (attribute.type === "Attribute" && attribute.value === true) {
        edits.push({ start: attribute.end, end: attribute.end, text: "={true}" });
      }
      if (attribute.type === "UseDirective" && !actions.has(attribute.name)) {
        warn(`${options.filename ?? "component"}: use:${attribute.name} on <${node.name}> is passed to <${tag}> unchanged; native elements do not run DOM actions`);
      }
    }
    edits.push({ start: node.start + 1, end: node.start + 1 + node.name.length, text: tag + (lowered?.attributes ?? "") + extraElementClassAttr });
    const source = content.slice(node.start, node.end);
    if (source.endsWith("/>")) {
      edits.push({ start: node.end - 2, end: node.end, text: `></${tag}>` });
    } else if (lowered?.isVoid) {
      edits.push({ start: node.end, end: node.end, text: `</${tag}>` });
    } else {
      const close = content.lastIndexOf(`</${node.name}`, node.end - 1);
      if (close < node.start) return;
      edits.push({ start: close + 2, end: close + 2 + node.name.length, text: tag });
    }
  });
  if (!edits.length) return unchanged();
  const moduleParts = [];
  if (scoped) {
    if (needsStaticMap && scopedStaticUsed.size > 0) {
      const entries = [...scopedStaticUsed].sort().map((k) => `${JSON.stringify(k)}: Object.freeze(${JSON.stringify(scoped.staticStyles[k])})`).join(", ");
      moduleParts.push(`const __es_ss = Object.freeze({ ${entries} });`);
    }
    if (needsDynamicNameMap && Object.keys(scopedDynamicNames).length > 0) {
      moduleParts.push(`const __es_sd = Object.freeze(${JSON.stringify(scopedDynamicNames)});`);
    }
    if (scoped.dynamicTable !== void 0) {
      moduleParts.push(
        `import { registerScopedTable as __es_regScope, unregisterScopedTable as __es_unregScope } from "${RENDERER}";`,
        `__es_regScope(${JSON.stringify(scoped.scopeId)}, ${JSON.stringify(scoped.dynamicTable)});`,
        `if (typeof import.meta !== "undefined" && import.meta.hot) import.meta.hot.dispose(() => __es_unregScope(${JSON.stringify(scoped.scopeId)}));`
      );
    }
  }
  const scopedModuleCode = moduleParts.join(" ");
  const script = ast.instance ?? ast.module;
  const names = [...helpers].sort().map((helper) => `${HELPER_EXPORTS[helper]} as ${helper}`);
  const setup = html?.setup ?? [];
  const injected = [...names.length ? [`import { ${names.join(", ")} } from "${RENDERER}";`] : [], ...html?.imports ?? [], ...setup].join(" ");
  let prependAtZero = "";
  if (scopedModuleCode) {
    if (ast.module) edits.push({ start: ast.module.content.end, end: ast.module.content.end, text: ` ${scopedModuleCode}` });
    else prependAtZero += `<script module>${scopedModuleCode}</script>`;
  }
  if (injected && script && (ast.instance || !setup.length)) edits.push({ start: script.content.start, end: script.content.start, text: ` ${injected}` });
  else if (injected) prependAtZero += `<script>${injected}</script>`;
  if (prependAtZero) edits.push({ start: 0, end: 0, text: prependAtZero });
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let output = content;
  for (const edit of edits) output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
  return {
    code: output,
    original: (line, column) => positionIn(content, output, edits, line, column),
    ...scoped?.usesVars ? { usesThemeVars: true } : {}
  };
}
function offsetAt(text, line, column) {
  let offset = 0;
  for (let at = 1; at < line; at++) {
    const next = text.indexOf("\n", offset);
    if (next < 0) return text.length;
    offset = next + 1;
  }
  return offset + column;
}
function lineAndColumn(text, offset) {
  const before = text.slice(0, offset);
  const line = before.split("\n").length;
  return { line, column: offset - (before.lastIndexOf("\n") + 1) };
}
function positionIn(content, lowered, edits, line, column) {
  const target = offsetAt(lowered, line, column);
  let delta = 0;
  for (let at = edits.length - 1; at >= 0; at--) {
    const edit = edits[at];
    const from = edit.start + delta;
    if (target < from) break;
    if (target < from + edit.text.length) {
      const copy = edit.copies?.find((one) => target >= from + one.at && target < from + one.at + one.length);
      return lineAndColumn(content, copy ? copy.source + (target - from - copy.at) : edit.start);
    }
    delta += edit.text.length - (edit.end - edit.start);
  }
  return lineAndColumn(content, Math.max(0, Math.min(content.length, target - delta)));
}
var lower = {
  name: "expo-svelte-lower",
  markup({ content, filename }) {
    const code = lowerPrimitives(content, { filename });
    return code === content ? void 0 : { code };
  }
};
var lower_default = lower;

export {
  LOWERED_TAGS,
  lowerPrimitives,
  lowerWithMap,
  lower,
  lower_default
};
