import { createRenderer } from "svelte/renderer";
import { classList, classStyle, registerScopedTable, unregisterScopedTable } from "./classes.ts";
import { computedStyleOf, domRect, inlineProperties, type ComputedStyle, type Rect, type Size } from "./runtime/dom-style.ts";
import type { AnimationOptions, Keyframe } from "./runtime/keyframes.ts";
import { INLINE, hostTagOf } from "./html-tags.ts";

export type { AnimationOptions, Keyframe } from "./runtime/keyframes.ts";

/**
 * The React Native props the host builds from a host node's attributes (`peekProps()`): the host calls this itself, so what it returns is what a node sends to the native view (its `style` is the
 * style of its `class` under its own). For tests and the QA lab, which read a mounted node's resolved props.
 */
export { mergeHostProps } from "./native-props.ts";
export { registerScopedTable, unregisterScopedTable };

type Listener = (...args: unknown[]) => void;
export type Snapshot = {
  props: Readonly<Record<string, unknown>>;
  children: readonly NativeNode[];
  text: string;
};

let nextId = 0;
const noListeners: Map<string, Set<Listener>> = Object.assign(new Map<string, Set<Listener>>(), {
  set(): never {
    throw new TypeError("NativeNode: cannot mutate shared noListeners sentinel; allocate a new Map first");
  },
  delete(): never {
    throw new TypeError("NativeNode: cannot mutate shared noListeners sentinel");
  },
  clear(): never {
    throw new TypeError("NativeNode: cannot mutate shared noListeners sentinel");
  },
});
/** What a node has until its first attribute or child: shared, read-only (the first write copies, see `propsShared`), so a text, a comment or a bare fragment allocates neither. */
const noProps: Readonly<Record<string, unknown>> = Object.freeze({});
const noChildren: readonly NativeNode[] = Object.freeze([]);

/**
 * A function that has to cross Svelte's attribute spread. `set_attributes` (an element with `{...spread}` sends every one of its
 * attributes through it) skips a function value unless the key starts with `on`, so a spread's `ref`, and any other function the host
 * reads as a plain attribute, never reached `setAttribute`. The lowering (`lower.ts`) wraps the spreads, and the attributes next to
 * them, in `hostSpread` and `hostValue`, which hand Svelte this object instead; `setAttribute` unwraps it.
 */
class FunctionBox {
  constructor(readonly fn: (...args: never[]) => unknown) {}
}
const boxes = new WeakMap<object, FunctionBox>();
function boxOf(fn: (...args: never[]) => unknown): FunctionBox {
  let box = boxes.get(fn);
  if (!box) {
    box = new FunctionBox(fn);
    boxes.set(fn, box);
  }
  return box;
}
/** Keys Svelte handles itself: any `on...` key is an event listener, `$$...` are internals, `children` is a snippet the host never reads as an attribute. */
const handledBySvelte = (key: string): boolean => key.startsWith("on") || key.startsWith("$$") || key === "children";

/** An attribute value on an element that also has a spread: a function is boxed, anything else passes. The same function always gives the same box, so an unchanged ref is not set again. */
export function hostValue<T>(value: T): T {
  return (typeof value === "function" ? boxOf(value as never) : value) as T;
}

/**
 * `class` on a lowered tag: `lower.ts` writes `nativeClass={hostClass(...)}` for `class` and `class:name` on `<View>`, `<Text>`, ..., because
 * Svelte would join a `class` attribute into a string the host drops. The style is worked out here, in the element's template effect, so
 * what the class resolver reads (the color scheme, the window) is tracked there, as for a component (`createNativeProps`); the host puts it under
 * the element's own style (`mergeHostProps`). `style` is that style, which `lower.ts` passes when the tag has one: the font size it sets is what a font-relative
 * line height is made from.
 */
export function hostClass(value: unknown, style?: unknown): unknown {
  return classStyle(value, style);
}

/**
 * What `{...props}` sends to Svelte: a copy in which every function Svelte would drop is boxed, a `class` is its style (`hostClass`),
 * with the toggles of the element's `class:name` directives, and a `style` is `nativeStyle`, as `lower.ts` writes it for an attribute.
 */
export function hostSpread<T extends object>(props: T, toggles?: Record<string, unknown>): T {
  return spread(props, toggles, false);
}

function spread<T extends object>(props: T, toggles: Record<string, unknown> | undefined, defer: boolean): T {
  const copy = { ...props } as Record<string, unknown>;
  if ("class" in copy) {
    const fromClass = classStyle(toggles === undefined ? copy.class : [copy.class, toggles], copy.style, defer);
    delete copy.class;
    if (fromClass !== undefined) copy.nativeClass = fromClass;
  }
  if ("style" in copy) {
    copy.nativeStyle = copy.style;
    delete copy.style;
  }
  for (const key in copy) {
    const value = copy[key];
    if (typeof value === "function" && !handledBySvelte(key)) copy[key] = boxOf(value as never);
  }
  return copy as T;
}

/**
 * The spread of an HTML element the lowering turned into a host tag (`lower-html.ts`): `hostSpread`, and a web handler name in the props is the native one (`onclick` is
 * `onPress`), so `<div {...rest}>` presses when its parent gave `rest` an `onclick`, as a browser's does. The style of a `class` in it keeps its font-relative values
 * for the host, as `hostHtmlClass` does.
 */
export function hostWebSpread<T extends object>(props: T, toggles?: Record<string, unknown>): T {
  const copy = spread(props, toggles, true) as Record<string, unknown>;
  if ("onclick" in copy) {
    copy.onPress ??= copy.onclick;
    delete copy.onclick;
  }
  return copy as T;
}

/**
 * The same for an element whose press does something by itself (a `<button>` submits its form, an `<a>` follows its `href`): that is `onPress`, and the spread's `onclick` must not replace
 * it, so it is `onHtmlClick`, which `hostClick` runs (before what the press does, as a browser runs a handler before the default action).
 */
export function hostWebClickSpread<T extends object>(props: T, toggles?: Record<string, unknown>): T {
  const copy = spread(props, toggles, true) as Record<string, unknown>;
  if ("onclick" in copy) {
    copy.onHtmlClick ??= copy.onclick;
    delete copy.onclick;
  }
  return copy as T;
}

/** `hostClass` for a lowered HTML element: the font-relative values of a class (a `leading-6`'s line height) stay in the style for the host, which knows the font size the element inherits (`fabric/text-inherit.ts`). */
export function hostHtmlClass(value: unknown, style?: unknown): unknown {
  return classStyle(value, style, true);
}

/**
 * Resolves dynamic `class` expressions on components with a scoped `<style>` block:
 * const-hoisted static styles resolve via O(1) dictionary lookup (`staticMap`) while dynamic/conditional
 * scoped rules resolve through `registerScopedTable(scopeId, ...)` alongside global Tailwind classes.
 */
export function hostScopedClass(
  value: unknown,
  style: unknown,
  defer: boolean,
  scopeId: string,
  staticMap?: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  dynamicNames?: Readonly<Record<string, 1>>,
  elementClass?: string,
): unknown {
  const flat = classList(value);
  const tokens = flat ? flat.split(/\s+/) : [];
  const globalOrDyn: string[] = [];
  const staticHits: Readonly<Record<string, unknown>>[] = [];
  let elStatic: Readonly<Record<string, unknown>> | undefined;
  if (elementClass !== undefined) {
    if (staticMap !== undefined && Object.hasOwn(staticMap, elementClass)) elStatic = staticMap[elementClass];
    else if (dynamicNames !== undefined && Object.hasOwn(dynamicNames, elementClass)) globalOrDyn.push(`__sc:${scopeId}:${elementClass}`);
  }
  for (const tok of tokens) {
    if (tok === "") continue;
    if (staticMap !== undefined && Object.hasOwn(staticMap, tok)) staticHits.push(staticMap[tok]);
    else if (dynamicNames !== undefined && Object.hasOwn(dynamicNames, tok)) globalOrDyn.push(`__sc:${scopeId}:${tok}`);
    else globalOrDyn.push(tok);
  }
  const resolved = globalOrDyn.length > 0 ? classStyle(globalOrDyn.join(" "), style, defer) : undefined;
  if (elStatic === undefined && staticHits.length === 0) return resolved;
  const parts: unknown[] = [];
  if (elStatic !== undefined) parts.push(elStatic);
  if (resolved !== undefined) parts.push(resolved);
  for (let i = 0; i < staticHits.length; i++) parts.push(staticHits[i]);
  return parts.length === 1 ? parts[0] : parts;
}

/** Resolver hook for string image URIs on lowered HTML `<img>` elements (`setImageSourceResolver`). */
export type ImageSourceResolver = (src: string) => unknown;

let imageSourceResolver: ImageSourceResolver | null = null;
const resolvedSourceCache = new Map<string, unknown>();
const resolvedSourceObjects = new WeakSet<object>();
const MAX_SOURCE_CACHE = 512;

/**
 * Registers a global resolver invoked for string `src` values on lowered HTML `<img>` elements (and string URIs
 * passed to `<native-image>` / `<ExpoImage>`). Return a full URL string or a `{ uri, headers?, cacheKey? }` object.
 * Pass `null` to restore the default `{ uri: src }` behavior. Results are memoized by input string so re-renders
 * keep object identity and avoid image reload churn.
 */
export function setImageSourceResolver(resolver: ImageSourceResolver | null): void {
  imageSourceResolver = resolver;
  resolvedSourceCache.clear();
}

/** Resolves a string URI through the registered resolver (memoized), or returns `undefined` when no resolver is registered. */
export function resolveImageSource(uri: string): unknown {
  if (imageSourceResolver === null) return undefined;
  const cached = resolvedSourceCache.get(uri);
  if (cached !== undefined) return cached;
  const raw = imageSourceResolver(uri);
  const resolved = typeof raw === "string" ? { uri: raw } : raw;
  if (resolved !== null && typeof resolved === "object") resolvedSourceObjects.add(resolved);
  if (resolvedSourceCache.size >= MAX_SOURCE_CACHE) resolvedSourceCache.clear();
  resolvedSourceCache.set(uri, resolved);
  return resolved;
}

/** Resolves a string or `{ uri }` source object through `setImageSourceResolver` if active, skipping already-resolved objects. */
export function resolveSourceObject(source: unknown): unknown {
  if (imageSourceResolver === null) return source;
  if (typeof source === "string") return resolveImageSource(source) ?? { uri: source };
  if (source !== null && typeof source === "object" && !resolvedSourceObjects.has(source)) {
    const rec = source as Record<string, unknown>;
    if (typeof rec.uri === "string") {
      const next = resolveImageSource(rec.uri);
      if (next !== undefined) {
        if (next !== null && typeof next === "object") {
          const keys = Object.keys(rec);
          if (keys.length === 1) return next;
          const merged = Object.assign({}, rec, next);
          resolvedSourceObjects.add(merged);
          return merged;
        }
        return next;
      }
    }
  }
  return source;
}

/** The `src` of an HTML `<img>` as the `source` of a native image: a string is its `uri` (or the registered resolver's output); a source object and an asset module already are one. */
export function hostSource(value: unknown): unknown {
  if (typeof value !== "string") return value;
  return resolveImageSource(value) ?? { uri: value };
}

/**
 * The host tag of the tag a `<svelte:element this={tag}>` is given when the app runs, by the table the lowering reads (`html-tags.ts`): `h2` is a text, `div` a view. A host tag
 * (`native-view`) is as it is; no tag (`undefined`, `false`) is no element; a tag that has no host tag (an `input` is a component, a `table` has no equivalent) is an error that names it.
 */
export function hostTag(tag: unknown): unknown {
  if (typeof tag !== "string" || tag === "") return tag;
  if (tag.startsWith("native-")) return tag;
  const host = hostTagOf(tag);
  if (host === undefined) throw new Error(`<svelte:element this="${tag}"> has no native equivalent: only the elements that are a host tag here (div, p, span, h1, button, a, img, ...) can be chosen when the app runs; write ${tag} as an element of its own`);
  return host;
}

/** What `nativeHtml` is for the tag of a `<svelte:element>` that is worked out when the app runs: `"inline"` for a text element that flows in a line (`span`, `b`, ...), as the lowering marks the ones it reads. */
export function hostInline(tag: unknown): true | "inline" {
  return typeof tag === "string" && INLINE.has(tag) && hostTagOf(tag) === "native-text" ? "inline" : true;
}

/**
 * What `oninput` and `onchange` of an `<input>` get, in the shape a browser's event has for the fields web code reads: `currentTarget.value` (`.checked` for a checkbox) and
 * `target`, with the `name`, `id` and `type` the element has. The text, or the state of the switch, is what the native control reported.
 */
export function hostInputEvent(type: "input" | "change", value: unknown, element: { name?: string; id?: string; type?: string } = {}) {
  const target = { ...element, ...(typeof value === "boolean" ? { checked: value } : { value }) };
  return { type, target, currentTarget: target, preventDefault() {}, stopPropagation() {} };
}

/**
 * A press, as a click: the handler gets the event with a `preventDefault` that works, then the handlers a spread's `onclick` gave (`hostWebClickSpread`), and what the press does by itself (a
 * link's navigation, a button's form submission) happens after them unless one called `preventDefault`. The event is the press event itself otherwise (`currentTarget` is the element).
 */
export function hostClick(event: unknown, handler: ((event: unknown) => void) | undefined | null, after?: (event: unknown) => void): void {
  const press = Object.create((event ?? null) as object | null) as { defaultPrevented: boolean; preventDefault(): void };
  press.defaultPrevented = false;
  press.preventDefault = () => { press.defaultPrevented = true; };
  handler?.(press);
  const origin = (event as { currentTarget?: unknown } | null | undefined)?.currentTarget;
  const spread = origin instanceof NativeNode ? origin.listeners.get("HtmlClick") : undefined;
  if (spread) for (const listener of [...spread]) listener(press);
  if (!press.defaultPrevented) after?.(press);
}

/** The `href` of the element a press came from (an `<a>`'s, which stays an attribute of it, so one from a spread is there too): a string, or nothing. */
export function hostHref(event: unknown): string | undefined {
  const origin = (event as { currentTarget?: unknown } | null | undefined)?.currentTarget;
  const href = origin instanceof NativeNode ? origin.getProp("href") : undefined;
  return typeof href === "string" && href !== "" ? href : undefined;
}

/** The inputs whose last key press was prevented: Enter in them is not a submission. */
const keyPrevented = new WeakSet<object>();

/** The nearest lowered `<form>` above `node` (it has `nativeForm`, which the element tree knows however the components are put together). */
function formAbove(node: NativeNode): NativeNode | undefined {
  for (let at: NativeNode | null = node; at; at = at.parent) if (at.getProp("nativeForm") === true) return at;
  return undefined;
}

/** A lowered `<button>` (`nativeButton`) whose `type` makes it a submit button: none, or `"submit"`. Its own `type`, so one from a spread counts. */
function isSubmitButton(node: NativeNode): boolean {
  if (node.getProp("nativeButton") !== true) return false;
  const type = node.getProp("type");
  return typeof type !== "string" || type === "" || type.toLowerCase() === "submit";
}

/** The elements below `form` in tree order (a form inside it is no part of it, as HTML has no nested forms). */
function* inForm(form: NativeNode): Generator<NativeNode> {
  for (let child = form.firstChild; child; child = child.nextSibling) {
    if (child.getProp("nativeForm") === true) continue;
    yield child;
    yield* inForm(child);
  }
}

/** What the press of a lowered button runs: its `onPress` listener, or the handler a spread gave as a prop. */
function pressOf(node: NativeNode): ((event: unknown) => void) | undefined {
  for (const type of ["Press", "press"]) if (node.listeners.has(type)) return node.dispatcher(type);
  const prop = node.getProp("onPress");
  return typeof prop === "function" ? (prop as (event: unknown) => void) : undefined;
}

function submitForm(form: NativeNode, submitter: NativeNode | null): void {
  const submit = { type: "submit", target: form, currentTarget: form, submitter, defaultPrevented: false, preventDefault() { submit.defaultPrevented = true; }, stopPropagation() {} };
  form.dispatcher("submit")(submit);
}

/**
 * What a `<button>` does after its press when it is a submit button (no `type`, or `type="submit"`: the element's own `type`, so one from a spread counts): the nearest `<form>` above
 * it hears `submit`, with `target` and `currentTarget` the form and `submitter` the button. With no form above, nothing happens.
 *
 * Enter in a single-line input (`force`, unless its key press was prevented) is HTML's implicit submission: the form's default button, its first submit button in tree order, is
 * pressed, so its `onclick` runs and it is the `submitter`; a disabled one means no submission. A form with no submit button is submitted (`submitter` null) when the input is its
 * only single-line field.
 */
export function hostSubmit(event: unknown, force = false): void {
  const origin = (event as { currentTarget?: unknown } | null | undefined)?.currentTarget;
  if (!(origin instanceof NativeNode)) return;
  if (!force) {
    const type = origin.getProp("type");
    if (typeof type === "string" && type !== "" && type.toLowerCase() !== "submit") return;
    const form = formAbove(origin);
    if (form) submitForm(form, origin);
    return;
  }
  if (keyPrevented.delete(origin)) return;
  const form = formAbove(origin);
  if (!form) return;
  let fields = 0;
  for (const node of inForm(form)) {
    if (isSubmitButton(node)) {
      if (!node.getProp("disabled")) pressOf(node)?.({ nativeEvent: {}, currentTarget: node, target: node });
      return;
    }
    if (node.name === "native-input" && node.getProp("nativeHtml") === true && (node.getProp("nativeProps") as { multiline?: unknown } | undefined)?.multiline !== true) fields++;
  }
  if (fields <= 1) submitForm(form, null);
}

/**
 * What `onkeydown` and `onkeyup` of an `<input>` get: the key (`"Enter"`, `"a"`, `"Backspace"`) of the native key press, in the shape of a browser's event. `preventDefault` on the
 * key press of Enter stops the submission it would make.
 */
export function hostKeyEvent(type: "keydown" | "keyup", event: unknown) {
  const native = (event as { nativeEvent?: { key?: string }; currentTarget?: unknown } | null | undefined) ?? {};
  const origin = native.currentTarget;
  if (type === "keydown" && origin !== null && typeof origin === "object") keyPrevented.delete(origin);
  return {
    type, key: native.nativeEvent?.key, nativeEvent: native.nativeEvent, target: origin, currentTarget: origin,
    preventDefault() { if (origin !== null && typeof origin === "object") keyPrevented.add(origin); },
    stopPropagation() {},
  };
}

/**
 * The `ref` of a `bind:this={target}` of the lowering: the variable gets the host handle, and `null` only if it still holds this one when the element goes away. `keys` are the computed
 * keys of the target (`els[i]` has `[i]`), read where the attribute is, so the `ref` is made again when one changes (the host then gives the old one `null` and the new one the
 * handle, as Svelte's own `bind:this` follows its target) and `set` and `get` act on the target the keys named when it was made, not on the one they name now.
 */
export function hostBind(set: (keys: unknown[], value: unknown) => void, get: (keys: unknown[]) => unknown, keys: unknown[] = []): (handle: unknown) => void {
  let mine: unknown;
  return (handle) => {
    if (handle === null || handle === undefined) {
      if (mine !== undefined && get(keys) === mine) set(keys, null);
      mine = undefined;
      return;
    }
    mine = handle;
    set(keys, handle);
  };
}

export { hostStyleProps } from "./html-style.ts";


/** Why a node must be committed again. */
export type Invalidation = "props" | "children" | "text";
let invalidationSink: ((node: NativeNode, reason: Invalidation) => void) | null = null;
/** The Direct Engine host (`src/direct/`) hears every change through this sink. */
export function setInvalidationSink(sink: ((node: NativeNode, reason: Invalidation) => void) | null): void { invalidationSink = sink; }
let transitionSink: (() => void) | null = null;
/** The host hears of a node that is given a transition (Svelte reads `element.inert` when it binds one), and holds its next commit for the animation Svelte starts a microtask later. */
export function setTransitionSink(sink: (() => void) | null): void { transitionSink = sink; }

/**
 * The members of a Web Animations `Animation` that Svelte's transitions and `animate:` use: they set `onfinish` and `effect`, read `playState` and `currentTime`, and call `cancel()`.
 * What plays one is the host (`fabric/transitions.ts`).
 */
export interface NativeAnimation {
  /** Called once, on the JS thread, when the animation has run its length. Never after `cancel()`. */
  onfinish: ((event?: unknown) => void) | null;
  /** Svelte sets it to null after `cancel()` (to let Chromium free the effect); nothing reads it. */
  effect: unknown;
  readonly playState: "idle" | "running" | "finished";
  /** Milliseconds since the animation started, including its delay; the length once it has finished; null once cancelled. */
  readonly currentTime: number | null;
  /** Stops it, takes its effect off the node (the node goes back to its own style) and never calls `onfinish`. */
  cancel(): void;
}

/** What the host plays a node's animations with, and measures a node by. Installed by `startSurface`. */
export interface AnimationDriver {
  animate(node: NativeNode, keyframes: readonly Keyframe[], options: AnimationOptions): NativeAnimation;
  getAnimations(node: NativeNode): NativeAnimation[];
  /** The node's box in the window as `getBoundingClientRect` reports it: from the tree the host has committed (what is pending is committed first), with the node's own transform, which an animation may be drawing. Null when the node has no view yet. */
  layout(node: NativeNode): Rect | null;
  /** The node's own size, before any transform (`clientWidth`, `clientHeight`, a computed `width`). Null when the node has no view yet. */
  size(node: NativeNode): Size | null;
}
let animationDriver: AnimationDriver | null = null;
export function setAnimationDriver(driver: AnimationDriver | null): void { animationDriver = driver; }

/** What plays when there is no host (a tree built without a surface): nothing moves, and the animation finishes at once, so a transition's outro still ends and its node still goes. */
export class InstantAnimation implements NativeAnimation {
  onfinish: ((event?: unknown) => void) | null = null;
  effect: unknown = {};
  playState: "idle" | "running" | "finished" = "running";
  currentTime: number | null = 0;
  constructor() {
    queueMicrotask(() => {
      if (this.playState !== "running") return;
      this.playState = "finished";
      this.onfinish?.();
    });
  }
  cancel(): void { this.playState = "idle"; this.currentTime = null; }
}

/** What a node keeps for the DOM-like surface Svelte's transitions use. */
export type DomState = {
  /** What was written to `node.style` (`overflow`, `position`, `width`, `height`, `transform`), as CSS text. */
  inline: Record<string, string> | null;
  shim: InlineStyle | null;
};

/**
 * `node.style`, as far as Svelte writes it: `overflow` (a transition that clips), and `position`, `width`, `height`, `transform` (`animate:` takes a leaving item out of the flow and
 * keeps it where it was). A write is kept on the node and applied over its own style by the host (`applyInlineStyle`); an empty string removes it, as on the DOM.
 */
// biome-ignore lint/suspicious/noUnsafeDeclarationMerging: the interface below types the accessors the prototype gets
export class InlineStyle { // eslint-disable-line @typescript-eslint/no-unsafe-declaration-merging
  constructor(private readonly node: NativeNode) {}
  getPropertyValue(name: string): string { return this.node.dom?.inline?.[name] ?? ""; }
  setProperty(name: string, value: string | number | null): void { this.node.setInline(name, value === null ? "" : String(value)); }
  removeProperty(name: string): string { const old = this.getPropertyValue(name); this.node.setInline(name, ""); return old; }
}
// The five properties are accessors on the prototype (below): the class declares their types by merging with an interface, not with fields, which a `declare` field would be (Babel, which
// compiles the library's sources when they sit under `node_modules`, rejects `declare` fields unless it is told to allow them, and a real field would shadow the accessor).
export interface InlineStyle { // eslint-disable-line @typescript-eslint/no-unsafe-declaration-merging
  overflow: string;
  position: string;
  width: string;
  height: string;
  transform: string;
}
for (const name of inlineProperties) {
  Object.defineProperty(InlineStyle.prototype, name, {
    get(this: InlineStyle) { return this.getPropertyValue(name); },
    set(this: InlineStyle, value: unknown) { this.setProperty(name, value === undefined || value === null ? "" : String(value)); },
    enumerable: true,
  });
}
let refSink: ((node: NativeNode) => void) | null = null;
/**
 * The host hears of a `ref` (the attribute, or the one in `nativeProps` a component hands its view) when the element is in a tree that is on a surface: the moment it is set if it is, and
 * the moment it gets there if not (Svelte sets the attributes of an element while it builds the subtree it is in, and links the subtree into the screen after). The handle is given then, so
 * `onMount` and effects find it, and not a microtask later, when the host builds the view (`fabric/host.ts`, `earlyRef`). An element that is in no screen yet (what a `fork()` builds
 * off screen, `router.prepare`) hears nothing until it is: a screen that is dropped never calls its refs.
 */
export function setRefSink(sink: ((node: NativeNode) => void) | null): void { refSink = sink; }

let unlinkSink: ((node: NativeNode, prevParent: NativeNode | null) => void) | null = null;
/**
 * The host hears every node taken out of its parent. Svelte removes the top node of a destroyed block this way and moves a node by unlinking and linking it
 * again, so a node that is unlinked is only a candidate for being gone: the host looks again when its flush has run.
 */
export function setUnlinkSink(sink: ((node: NativeNode, prevParent: NativeNode | null) => void) | null): void { unlinkSink = sink; }

let hostStateReader: ((node: NativeNode) => unknown) | null = null;
/** Lazy inspection reader for `NativeNode.hostState` so production commits allocate zero inspection snapshots. */
export function setHostStateReader(reader: ((node: NativeNode) => unknown) | null): void { hostStateReader = reader; }

/**
 * One node of the Svelte host tree. Children form a doubly linked list, so the renderer's
 * sibling queries, inserts and keyed moves are O(1). The host reads an immutable snapshot
 * that is rebuilt lazily after a change.
 */
export class NativeNode {
  readonly id = ++nextId;
  parent: NativeNode | null = null;
  firstChild: NativeNode | null = null;
  lastChild: NativeNode | null = null;
  previousSibling: NativeNode | null = null;
  nextSibling: NativeNode | null = null;
  /** Created with the first listener (`addEventListener`): most nodes, every text and every static view, never get one. */
  listeners: Map<string, Set<Listener>> = noListeners;
  private dispatchers: Map<string, Listener> | null = null;
  private props: Record<string, unknown> = noProps as Record<string, unknown>;
  /** The current `props` object went out in a snapshot or was handed in whole: the next change copies it first. */
  private propsShared = true;
  private text: string;
  /** Explicit override (virtual spans / legacy tests); falls back to lazy `hostStateReader` only when inspected. */
  private _hostState: unknown = null;
  get hostState(): unknown {
    return this._hostState !== null ? this._hostState : hostStateReader !== null ? hostStateReader(this) : null;
  }
  set hostState(value: unknown) {
    this._hostState = value;
  }
  /** The host's own root of a surface: the one node it hears about before it has built anything under it. */
  surfaceRoot = false;
  /** Created by the first animation or write to `style`: most nodes never have one. */
  dom: DomState | null = null;
  /** How many nodes of this subtree (this one too) have a `ref` that the host has not heard of, because the subtree is in no screen yet (`giveRefs`). */
  waiting = 0;
  /** This node's `ref` is one of those. */
  refWaits = false;
  private children: readonly NativeNode[] = noChildren;
  private childrenStale = false;
  private snapshot: Snapshot | null = null;

  constructor(readonly kind: "element" | "fragment" | "text" | "comment", readonly name = "", text = "") {
    this.text = text;
  }

  /** The current state as one object; a new object appears only after a change. */
  getSnapshot(): Snapshot {
    if (this.snapshot) return this.snapshot;
    if (this.childrenStale) {
      const children: NativeNode[] = [];
      for (let child = this.firstChild; child; child = child.nextSibling) children.push(child);
      this.children = children;
      this.childrenStale = false;
    }
    this.snapshot = { props: this.props, children: this.children, text: this.text };
    this.propsShared = true;
    return this.snapshot;
  }

  /** The attributes as they are now, for a reader that copies what it needs and keeps no reference (no snapshot is built). */
  peekProps(): Readonly<Record<string, unknown>> { return this.props; }
  get textValue(): string { return this.text; }
  hasProp(key: string): boolean { return Object.hasOwn(this.props, key); }
  getProp(key: string): unknown { return this.props[key]; }

  /** Sets one attribute. A snapshot already handed out keeps the object it saw, so a shared object is copied before the write; consecutive writes to a fresh element change one object. */
  setProp(key: string, value: unknown): void {
    if (Object.is(this.props[key], value)) return;
    if (this.propsShared) { this.props = { ...this.props }; this.propsShared = false; }
    this.props[key] = value;
    this.invalidate("props");
    if (refSink !== null && (key === "ref" || (key === "nativeProps" && hasRef(value)))) {
      if (onScreen(this)) refSink(this);
      else if (!this.refWaits) {
        // Counted in the subtrees above it, which a link and an unlink carry on (`link`, `unlink`).
        this.refWaits = true;
        carryWaiting(this, 1);
      }
    }
  }

  removeProp(key: string): void {
    if (!Object.hasOwn(this.props, key)) return;
    if (this.propsShared) { this.props = { ...this.props }; this.propsShared = false; }
    delete this.props[key];
    this.invalidate("props");
  }

  /** A stable function per event type, so host props keep their identity between flushes. */
  dispatcher(type: string): Listener {
    this.dispatchers ??= new Map<string, Listener>();
    const dispatchers = this.dispatchers;
    let dispatcher = dispatchers.get(type);
    if (!dispatcher) {
      dispatcher = (...args) => {
        const handlers = this.listeners.get(type);
        if (handlers) for (const handler of [...handlers]) handler(...args);
      };
      dispatchers.set(type, dispatcher);
    }
    return dispatcher;
  }

  setProps(props: Readonly<Record<string, unknown>>): void {
    this.props = props as Record<string, unknown>;
    this.propsShared = true;
    this.invalidate("props");
  }

  setText(text: string): void {
    this.text = text;
    this.invalidate("text");
  }

  childrenChanged(): void {
    this.childrenStale = true;
    this.invalidate("children");
  }

  // --- The DOM-like surface Svelte's `transition:`, `in:`, `out:` and `animate:` use (`svelte/internal/client/dom/elements/transitions.js`) ---

  /** The node's DOM state, made at the first use. */
  domState(): DomState {
    this.dom ??= { inline: null, shim: null };
    return this.dom;
  }

  /** `element.style`: the inline style Svelte's transitions write (`InlineStyle`). */
  get style(): InlineStyle {
    const dom = this.domState();
    dom.shim ??= new InlineStyle(this);
    return dom.shim;
  }

  /** One inline style property; an empty value removes it. The host sees the change. */
  setInline(name: string, value: string): void {
    const dom = this.domState();
    if ((dom.inline?.[name] ?? "") === value) return;
    if (value === "") {
      if (dom.inline) { delete dom.inline[name]; if (Object.keys(dom.inline).length === 0) dom.inline = null; }
    } else {
      dom.inline ??= {};
      dom.inline[name] = value;
    }
    this.invalidate("props");
  }

  /** `element.inert`: Svelte makes an element inert for the length of its outro, so it takes no clicks while it leaves. On a native node that is `pointerEvents: "none"`, over the node's own. */
  get inert(): boolean {
    transitionSink?.();
    return this.dom?.inline?.pointerEvents === "none";
  }
  set inert(value: boolean) { this.setInline("pointerEvents", value ? "none" : ""); }

  /** `element.animate(keyframes, options)`: plays on the UI thread through Reanimated (`fabric/transitions.ts`); see `NativeAnimation`. */
  animate(keyframes: readonly Keyframe[], options: AnimationOptions = {}): NativeAnimation {
    return animationDriver ? animationDriver.animate(this, keyframes, options) : new InstantAnimation();
  }

  /** `element.getAnimations()`: the animations that have not been cancelled. */
  getAnimations(): NativeAnimation[] { return animationDriver ? animationDriver.getAnimations(this) : []; }

  /** The node's box as `getBoundingClientRect` gives it: layout from the tree the host has committed (pending changes are committed first), with what a running animation moves. Zeros for a node with no view. */
  getBoundingClientRect(): DOMRectReadOnly { return domRect(animationDriver?.layout(this) ?? { x: 0, y: 0, width: 0, height: 0 }); }
  get clientWidth(): number { return animationDriver?.size(this)?.width ?? 0; }
  get clientHeight(): number { return animationDriver?.size(this)?.height ?? 0; }
  /** `transition:draw` asks an SVG path for its length; a native element has none, so the transition has nothing to draw (its other properties still play). */
  getTotalLength(): number { return 0; }
  /** Svelte's `flip` asks for the zoom: a native view has none, and answering here keeps it from walking up the parents. */
  get currentCSSZoom(): number { return 1; }

  /** What `getComputedStyle(node)` returns for this node. */
  computedStyle(): ComputedStyle { return computedStyleOf(this.props, this.dom?.inline ?? null, () => animationDriver?.size(this) ?? null); }

  /** Calls the listeners of `event.type`, as `dispatchEvent` does (`introstart`, `introend`, `outrostart`, `outroend` reach `onintrostart={...}` this way). */
  dispatchEvent(event: { type: string }): boolean {
    const handlers = this.listeners.get(event.type);
    if (handlers) for (const handler of [...handlers]) handler(event);
    return true;
  }

  /** Drops the cached snapshot and reports the change to the host. */
  invalidate(reason: Invalidation = "props"): void {
    this.snapshot = null;
    invalidationSink?.(this, reason);
  }
}

/** Whether a `nativeProps` object hands the view a callback `ref` (what the host's `earlyRef` calls): one that does not (most do not: a row of host tags sets only a style) has nothing for the host to hear of. */
function hasRef(value: unknown): boolean {
  return value !== null && typeof value === "object" && typeof (value as { ref?: unknown }).ref === "function";
}

/** What waits for a screen in a subtree is counted in the node and in every node above it. */
function carryWaiting(from: NativeNode | null, by: number): void {
  for (let at = from; at; at = at.parent) at.waiting += by;
}

/** Whether the node is in a tree that hangs from the root of a surface. */
function onScreen(node: NativeNode): boolean {
  let top = node;
  while (top.parent) top = top.parent;
  return top.surfaceRoot;
}

function isPortalAnchor(node: NativeNode): boolean {
  return node.kind === "element" && node.name === "portal-anchor";
}

function isPortalLayerNode(node: NativeNode): boolean {
  return node.kind === "element" && node.hasProp("data-portal-layer");
}

/** The refs of a subtree that has just reached a screen are given to the host, parents first. */
function giveRefs(node: NativeNode): void {
  if (node.waiting === 0 || isPortalAnchor(node)) return;
  node.waiting = 0;
  if (node.refWaits) {
    node.refWaits = false;
    refSink?.(node);
  }
  for (let child = node.firstChild; child; child = child.nextSibling) giveRefs(child);
}

function unlink(node: NativeNode): void {
  const parent = node.parent;
  if (!parent) return;
  // What waits in the subtree is no longer waited for above it.
  if (node.waiting > 0) carryWaiting(parent, -node.waiting);
  const { previousSibling, nextSibling } = node;
  if (previousSibling) previousSibling.nextSibling = nextSibling;
  else parent.firstChild = nextSibling;
  if (nextSibling) nextSibling.previousSibling = previousSibling;
  else parent.lastChild = previousSibling;
  node.parent = node.previousSibling = node.nextSibling = null;
  parent.childrenChanged();
  unlinkSink?.(node, parent);
}

function link(parent: NativeNode, node: NativeNode, anchor: NativeNode | null): void {
  if (anchor && anchor.parent !== parent) throw new Error("Native insertion anchor is not a child of its parent");
  node.parent = parent;
  if (anchor) {
    const previous = anchor.previousSibling;
    node.previousSibling = previous;
    node.nextSibling = anchor;
    anchor.previousSibling = node;
    if (previous) previous.nextSibling = node;
    else parent.firstChild = node;
  } else {
    const last = parent.lastChild;
    node.previousSibling = last;
    node.nextSibling = null;
    if (last) last.nextSibling = node;
    else parent.firstChild = node;
    parent.lastChild = node;
  }
  parent.childrenChanged();
  if (node.waiting > 0) {
    // A subtree with refs that reach a screen gives them to the host; one that does not carries the count to the subtrees above.
    if (onScreen(parent)) giveRefs(node);
    else carryWaiting(parent, node.waiting);
  }
}

function insert(parent: NativeNode, node: NativeNode, anchor: NativeNode | null): void {
  if (node === anchor) return;
  const shouldBypassPortalLayer = parent.kind !== "fragment" || parent.surfaceRoot;
  if (node.kind === "fragment") {
    for (let child = node.firstChild, next: NativeNode | null; child; child = next) {
      next = child.nextSibling;
      unlink(child);
      if (shouldBypassPortalLayer && isPortalLayerNode(child)) continue;
      link(parent, child, anchor);
    }
    return;
  }
  unlink(node);
  if (shouldBypassPortalLayer && isPortalLayerNode(node)) return;
  link(parent, node, anchor);
}

/** Attaches a caller-owned portal `<native-view>` layer node directly into `<PortalHost>`'s overlay container. */
export function attachPortalLayer(overlay: NativeNode, layerNode: NativeNode, anchor: NativeNode | null): void {
  if (layerNode === anchor) return;
  unlink(layerNode);
  link(overlay, layerNode, anchor);
}

/** Detaches a caller-owned portal `<native-view>` layer node from `<PortalHost>`'s overlay container. */
export function detachPortalLayer(layerNode: NativeNode): void {
  unlink(layerNode);
}

const renderer = createRenderer<{
  fragment: NativeNode; element: NativeNode; text: NativeNode; comment: NativeNode;
}>({
  createFragment: () => new NativeNode("fragment"),
  createElement: (name) => new NativeNode("element", name),
  createText: (text) => new NativeNode("text", "", text),
  createComment: (text) => new NativeNode("comment", "", text),
  getNodeType: (node) => node.kind,
  getText: (node) => node.textValue,
  getAttribute: (node, name) => {
    const value = node.getProp(name);
    return value == null ? null : String(value);
  },
  setAttribute: (node, key, value: unknown) => node.setProp(key, value instanceof FunctionBox ? value.fn : value),
  removeAttribute: (node, key) => node.removeProp(key),
  hasAttribute: (node, key) => node.hasProp(key),
  setText: (node, text) => node.setText(text),
  getFirstChild: (node) => node.firstChild,
  getLastChild: (node) => node.lastChild,
  getNextSibling: (node) => node.nextSibling,
  insert,
  remove: unlink,
  getParent: (node) => node.parent,
  addEventListener: (node, type, handler: Listener, options) => {
    // A target that is no node of the tree (the `MediaQueryList` that Svelte's `MediaQuery` listens to) keeps its listeners itself.
    if (!(node instanceof NativeNode)) return (node as EventTarget).addEventListener(type, handler, options);
    const handlers = node.listeners.get(type);
    if (handlers) handlers.add(handler);
    else {
      if (node.listeners === noListeners) node.listeners = new Map();
      node.listeners.set(type, new Set([handler]));
      node.invalidate();
    }
  },
  removeEventListener: (node, type, handler: Listener, options) => {
    if (!(node instanceof NativeNode)) return (node as EventTarget).removeEventListener(type, handler, options);
    const handlers = node.listeners.get(type);
    if (!handlers?.delete(handler) || handlers.size) return;
    node.listeners.delete(type);
    node.invalidate();
  },
});

/**
 * Svelte's transitions and `animate:flip` ask the global `getComputedStyle` for an element's opacity, transform, size and spacing. A device has none, so this installs one that answers for
 * a node (`NativeNode.computedStyle`); where a DOM has one (a test environment) it is left alone. A value that is not a node gets the same answer a DOM would give an empty style.
 */
const scope = globalThis as { getComputedStyle?: unknown };
if (typeof scope.getComputedStyle !== "function") {
  scope.getComputedStyle = (element: { computedStyle?: () => ComputedStyle } | null) => element?.computedStyle?.() ?? computedStyleOf({}, null, () => null);
}

export default renderer;
