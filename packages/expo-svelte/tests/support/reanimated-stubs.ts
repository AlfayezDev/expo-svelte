/** esbuild stubs for react-native-reanimated and react-native-worklets; every fake records its calls on `globalThis.__anim`. */
export type AnimLog = {
  descriptors: { id: number; adds: { tag: number; shadowNodeWrapper: object }[]; removes: number[] }[];
  mappers: { id: number; worklet: (forceUpdate?: boolean) => void; inputs: unknown[]; stopped: boolean }[];
  updates: { descriptors: unknown; values: Record<string, unknown>; animatedProps: boolean }[];
  css: { shadowNodeWrapper: object; viewTag: number; reactViewName: string; updates: Record<string, unknown>[]; cleaned: boolean }[];
  removable: object[];
  /**
   * Reanimated's props registry: the last props written for each view tag (`updateProps`; an `undefined` is dropped, as the JSI conversion drops it). The test's fake `completeRoot` puts them over
   * the props of every commit (the commit hook) and empties the entry of a tag whose marked-removable shadow node is in no tree after the mount (`handleNodeRemovals`).
   */
  registry?: Map<number, Record<string, unknown>>;
  /** The shadow nodes `markNodeAsRemovable` was handed since the last mount. */
  marked?: object[];
  /** A test sets it to make the Reanimated stub throw when it is loaded, as an app without Reanimated does. */
  failLoad?: boolean;
  layoutConfigs?: { viewTag: number; type: number; config: unknown }[];
  inline?: unknown[];
  /** Every `makeMutable` value, in creation order; a test sets `onWrite` to make a write fail, as Reanimated's serialiser can. */
  mutables?: { value: unknown; writes: unknown[] }[];
  onWrite?: (mutable: { value: unknown }, next: unknown) => void;
  /** Every `new WorkletEventHandler`: the registrations a detector made, in order. */
  eventHandlers?: FakeEventHandler[];
  /** The `(tag, state)` calls of the fake `_setGestureStateSync` the gesture tests install on the global object (RNGH 3's UI-runtime function). */
  gestureStates?: [tag: number, state: number][];
  /** The keyboard subscriptions (`subscribeForKeyboardEvents`): the handler the library gave, to call as the engine's frames do, and whether it was unsubscribed. */
  keyboard?: { id: number; handler: (kind: number, px: number) => void; options: unknown; off: boolean }[];
  /** A test sets it to make `makeMutable` throw, as Reanimated does when it cannot make a shared value. */
  failMutable?: boolean;
  /** Every `withTiming` that a shared value was given (the animation a transition plays), in order; `callback` is the one the transition handed over, which a test calls to finish it. */
  timings?: { mutable: { value: unknown }; to: number; config: { duration?: number; easing?: unknown }; callback?: (finished: boolean) => void; cancelled: boolean }[];
};
export type FakeEventHandler = { worklet: (event: object) => void; eventNames: string[]; tags: Set<number>; log: (readonly [string, ...unknown[]])[] };

const head = "const A = (globalThis.__anim ??= { descriptors: [], mappers: [], updates: [], css: [], removable: [] });";
const cssKey = "(k) => k.startsWith('animation') || k.startsWith('transition')";

export const reanimatedStubs: Record<string, string> = {
  "react-native-reanimated": `${head}
    if (A.failLoad) throw new Error("react-native-reanimated is not installed");
    export const makeMutable = (initial) => {
      if (A.failMutable) throw new Error("no shared value for you");
      const m = { _value: initial, writes: [], _isReanimatedSharedValue: true,
        get value() { return this._value; },
        // An animation is not the value: it is recorded and the test moves the value itself (m._value = 0.4), then calls the callback to finish it.
        set value(next) {
          if (next && next.__timing) { const timing = { mutable: m, to: next.to, config: next.config, callback: next.callback, cancelled: false }; (A.timings ??= []).push(timing); m.timing = timing; return; }
          A.onWrite?.(m, next); m.writes.push(next); m._value = next;
        } };
      (A.mutables ??= []).push(m);
      return m;
    };
    export const Easing = { linear: function linear(t) { return t; } };
    export const withTiming = (to, config, callback) => ({ __timing: true, to, config, callback });
    export const cancelAnimation = (m) => { if (m.timing) { m.timing.cancelled = true; m.timing = null; } };
    export const setGestureState = (tag, state) => { (A.gestureStates ??= []).push([tag, state]); };
    export const isSharedValue = (v) => v?._isReanimatedSharedValue === true;
    export const startMapper = (worklet, inputs) => { const id = A.mappers.length + 1; A.mappers.push({ id, worklet, inputs, stopped: false }); return id; };
    export const stopMapper = (id) => { A.mappers.find((m) => m.id === id).stopped = true; };`,
  "react-native-reanimated/src/core": `${head}
    export const subscribeForKeyboardEvents = (handler, options) => { const id = -((A.keyboard ??= []).length + 1); A.keyboard.push({ id, handler, options, off: false }); return id; };
    export const unsubscribeFromKeyboardEvents = (id) => { A.keyboard.find((k) => k.id === id).off = true; };`,
  "react-native-reanimated/src/commonTypes": "export const LayoutAnimationType = { ENTERING: 1, EXITING: 2, LAYOUT: 3 };",
  // The colours of animated props are Reanimated's own function in the tests that look at them (`foreign/svg/colors.test.ts`).
  "react-native-reanimated/src/common/style/processors/colors": "export const processColorsInProps = () => {};",
  "react-native-reanimated/src/animationBuilder": "export const maybeBuild = (c) => (typeof c?.build === 'function' ? c.build() : c);",
  "react-native-reanimated/src/UpdateLayoutAnimations": `${head} export const updateLayoutAnimations = (viewTag, type, config) => { (A.layoutConfigs ??= []).push({ viewTag, type, config }); };`,
  "react-native-worklets": "export const makeShareable = (value) => value; export const runOnJS = (fn) => fn; export const scheduleOnRN = (fn, ...args) => fn(...args); export const scheduleOnUI = (fn, ...args) => fn(...args); export const getUIRuntimeHolder = () => ({ uiRuntimeHolder: true });",
  "react-native-reanimated/src/WorkletEventHandler": `${head}
    export class WorkletEventHandler {
      constructor(worklet, eventNames) { this.worklet = worklet; this.eventNames = eventNames; this.tags = new Set(); this.log = [['new', eventNames]]; (A.eventHandlers ??= []).push(this); }
      registerForEvents(tag) { this.tags.add(tag); this.log.push(['register', tag]); }
      updateEventHandler(worklet, eventNames) { this.worklet = worklet; this.eventNames = eventNames; this.log.push(['update', eventNames]); }
      unregisterFromEvents(tag) { this.tags.delete(tag); this.log.push(['unregister', tag]); }
    }`,
  "react-native-reanimated/src/animation/util": "export const initialUpdaterRun = (updater) => updater();",
  "react-native-reanimated/src/updateProps": `${head}
    export const updateProps = (descriptors, values, isAnimatedProps) => {
      A.updates.push({ descriptors, values: { ...values }, animatedProps: isAnimatedProps === true });
      // The registry keeps what the view was last given, by tag, and the JSI conversion skips undefined.
      const set = A.descriptors.find((entry) => entry.id === descriptors.id);
      for (const { tag } of set?.adds ?? []) {
        if (set.removes.includes(tag)) continue;
        const kept = (A.registry ??= new Map()).get(tag) ?? {};
        for (const key in values) if (values[key] !== undefined) kept[key] = values[key];
        A.registry.set(tag, kept);
      }
    };`,
  "react-native-reanimated/src/ViewDescriptorsSet": `${head}
    export const makeViewDescriptorsSet = () => {
      const entry = { id: A.descriptors.length + 1, adds: [], removes: [] };
      A.descriptors.push(entry);
      return { shareableViewDescriptors: { value: [], id: entry.id }, add: (d) => { entry.adds.push(d); }, remove: (tag) => { entry.removes.push(tag); }, has: () => true };
    };`,
  "react-native-reanimated/src/hook/utils": `
    export const isAnimated = () => false;
    export const shallowEqual = (a, b) => { const ak = Object.keys(a), bk = Object.keys(b); return ak.length === bk.length && ak.every((k) => a[k] === b[k]); };
    export const validateAnimatedStyles = (s) => { if (typeof s !== 'object' || Array.isArray(s)) throw new Error('has to return an object'); };`,
  "react-native-reanimated/src/css/platform": `${head}
    export class CSSManager {
      constructor(info) { this.entry = { ...info, updates: [], cleaned: false }; A.css.push(this.entry); }
      update(style) { this.entry.updates.push(style); }
      unmountCleanup() { this.entry.cleaned = true; }
    }`,
  "react-native-reanimated/src/css/native/proxy": `${head} export const markNodeAsRemovable = (wrapper) => { A.removable.push(wrapper); (A.marked ??= []).push(wrapper); };`,
  "react-native-reanimated/src/css/utils": `
    const isCss = ${cssKey};
    export const filterCSSAndStyleProperties = (style) => { const rest = {}; for (const k in style) if (!isCss(k) && style[k] !== undefined) rest[k] = style[k]; return [null, null, null, rest]; };`,
  "react-native-reanimated/src/createAnimatedComponent/InlinePropManager": `
    const sv = (v) => v?._isReanimatedSharedValue === true;
    export const hasInlineStyles = (style) => !!style && Object.values(style).some(sv);
    export const getInlineStyle = (style, first) => { const out = {}; for (const k in style) { if (sv(style[k])) { if (first) out[k] = style[k].value; } else out[k] = style[k]; } return out; };
    export class InlinePropManager {
      attachInlineProps(component, info) {
        const log = (globalThis.__anim.inline ??= []);
        const shared = {}; for (const s of [].concat(component.props.style ?? [])) for (const k in s) if (sv(s[k])) shared[k] = s[k];
        log.push({ info, keys: Object.keys(shared) });
        this._inlinePropsViewDescriptors ??= { add: (d) => log.push({ add: d }) };
      }
      detachInlineProps() { (globalThis.__anim.inline ??= []).push("detached"); }
    }`,
};

