/**
 * Native UI-thread runtime binder for Phase 5 `uiState`, `scrollY`/`scrollX`, `keyboardHeight`,
 * `interpolate`, `interpolateColor`, and the `use:uiDrive` Svelte action.
 *
 * Routes declarative UI-thread styles directly to:
 * - `ScrollDrive` (`SvelteEngine.scrollDrive` on Android, `SvelteScrollDrive` on iOS)
 * - `KeyboardDrive` (`SvelteEngine.keyboardDrive` on Android, `SvelteKeyboardDrive` on iOS)
 * - `VisualBatchWriter` (`SvelteEngine.flushVisualBatch` / `SvelteVisual.flushVisualBatch`)
 * - `EngineAnimator` (`SvelteEngine.engineAnimate`) for `uiState.animateTo()`
 *
 * Intentionally imports ZERO modules from Reanimated or Worklets.
 */
import { requireOptionalNativeModule } from "./fabric/deps-expo.ts";
import { parseColorArgb } from "./fabric/view-configs.ts";
import { VisualBatchWriter } from "./fabric/visual-wire.ts";
import { driveKeyboard } from "./keyboard-drive.ts";
import { bindScrollDrive, scrollColor, scrollInterpolate, type ScrollDriveBinding } from "./scroll-drive.ts";
import {
  UI_SIGNAL_BRAND,
  blendArgb,
  extractUiStyle,
  type UiAnimEasing,
  type UiDriveKey,
  type UiInterpolatedColor,
  type UiInterpolatedNumber,
  type UiKeyboardSignal,
  type UiScrollSignal,
  type UiStateSignal,
  type UiStyleEntry,
  type UiStyleSpec,
  type UiTargetRef,
} from "./ui-state-core.ts";

export {
  UI_SIGNAL_BRAND,
  argbToCssRgba,
  blendArgb,
  evalUiInterpolate,
  evalUiInterpolateColor,
  extractUiStyle,
  hasUiSignal,
  interpolate,
  interpolateColor,
  isUiSignal,
  keyboardHeight,
  scrollX,
  scrollY,
  uiState,
  type ExtractedUiStyle,
  type UiAnimEasing,
  type UiAnimateOptions,
  type UiAnySignal,
  type UiAxis,
  type UiColorSignalValue,
  type UiDriveColorKey,
  type UiDriveKey,
  type UiDriveScalarKey,
  type UiEnhancedStyle,
  type UiExtrapolate,
  type UiInterpolatedColor,
  type UiInterpolatedNumber,
  type UiKeyboardSignal,
  type UiNumericSignalValue,
  type UiNumericSource,
  type UiScrollSignal,
  type UiStateListener,
  type UiStateSignal,
  type UiStyleEntry,
  type UiStyleProp,
  type UiStyleSpec,
  type UiTargetRef,
  type UiTransformOp,
} from "./ui-state-core.ts";

export type UiDriveAttachment = {
  readonly native: boolean;
  readonly resolvedAll: boolean;
  dispose(): void;
};

type NativeVisualModule = {
  flushVisualBatch?: (ints: Int32Array, count: number) => boolean;
  engineAnimate?: (
    id: number,
    tag: number,
    timing: [number, number],
    meta: [number, number, number, number],
    tracks: [number[] | null, number[] | null, number[] | null, number[] | null, number[] | null],
  ) => boolean;
};

const EASING_IDS: Readonly<Record<UiAnimEasing, number>> = {
  linear: 0,
  cubicOut: 1,
  cubicInOut: 2,
  quadOut: 3,
};

const TRACK_OPACITY = 1 << 0;
const TRACK_TRANSFORM = 1 << 1;
const TRACK_BG = 1 << 2;
const TRACK_RADIUS = 1 << 3;
const TRACK_BORDER_COLOR = 1 << 4;
const FILL_FORWARDS = 1;
const ANIMATE_SAMPLE_FRAMES = 16;

const stateBatch = new VisualBatchWriter();
let nextUiAnimId = 900_000;

function resolveVisualModule(): NativeVisualModule | null {
  return (
    requireOptionalNativeModule<NativeVisualModule>("SvelteEngine") ??
    requireOptionalNativeModule<NativeVisualModule>("SvelteVisual")
  );
}

function tagOf(ref: UiTargetRef): number {
  if (typeof ref === "number") return ref > 0 ? ref : -1;
  if (ref && typeof ref.tag === "number") return ref.tag > 0 ? ref.tag : -1;
  return -1;
}

type TransformSnapshot = { tx: number; ty: number; sx: number; sy: number; rot: number };

function applyVisualEntry(
  mod: NativeVisualModule,
  targetTag: number,
  property: UiDriveKey,
  value: number | string,
  txState: TransformSnapshot,
): boolean {
  if (!mod.flushVisualBatch || targetTag <= 0) return false;
  const payload: Record<string, unknown> = {};
  switch (property) {
    case "opacity":
      payload.opacity = typeof value === "number" ? value : Number(value);
      break;
    case "borderRadius":
      payload.borderRadius = typeof value === "number" ? value : Number(value);
      break;
    case "backgroundColor":
      payload.backgroundColor = typeof value === "number" ? value : parseColorArgb(value);
      break;
    case "borderColor":
      payload.borderColor = typeof value === "number" ? value : parseColorArgb(value);
      break;
    case "translateX":
      txState.tx = Number(value);
      payload.transform = [
        { translateX: txState.tx },
        { translateY: txState.ty },
        { scaleX: txState.sx },
        { scaleY: txState.sy },
        { rotate: `${txState.rot}deg` },
      ];
      break;
    case "translateY":
      txState.ty = Number(value);
      payload.transform = [
        { translateX: txState.tx },
        { translateY: txState.ty },
        { scaleX: txState.sx },
        { scaleY: txState.sy },
        { rotate: `${txState.rot}deg` },
      ];
      break;
    case "scale":
      txState.sx = Number(value);
      txState.sy = Number(value);
      payload.transform = [
        { translateX: txState.tx },
        { translateY: txState.ty },
        { scaleX: txState.sx },
        { scaleY: txState.sy },
        { rotate: `${txState.rot}deg` },
      ];
      break;
    case "scaleX":
      txState.sx = Number(value);
      payload.transform = [
        { translateX: txState.tx },
        { translateY: txState.ty },
        { scaleX: txState.sx },
        { scaleY: txState.sy },
        { rotate: `${txState.rot}deg` },
      ];
      break;
    case "scaleY":
      txState.sy = Number(value);
      payload.transform = [
        { translateX: txState.tx },
        { translateY: txState.ty },
        { scaleX: txState.sx },
        { scaleY: txState.sy },
        { rotate: `${txState.rot}deg` },
      ];
      break;
    case "rotate":
      txState.rot = Number(value);
      payload.transform = [
        { translateX: txState.tx },
        { translateY: txState.ty },
        { scaleX: txState.sx },
        { scaleY: txState.sy },
        { rotate: `${txState.rot}deg` },
      ];
      break;
  }
  stateBatch.reset();
  const ok = stateBatch.tryAppend(targetTag, payload, {}, payload, "RCTView", (buf, count) => {
    mod.flushVisualBatch?.(buf, count);
  });
  if (ok) stateBatch.flushTo((buf, count) => { mod.flushVisualBatch?.(buf, count); });
  return ok;
}

function tryAnimateProperty(
  mod: NativeVisualModule,
  targetTag: number,
  property: UiDriveKey,
  sampleValue: (t: number) => number,
  options: { duration: number; delay: number; easing: UiAnimEasing },
  txState: TransformSnapshot,
): boolean {
  if (!mod.engineAnimate || targetTag <= 0) return false;
  const frames = ANIMATE_SAMPLE_FRAMES;
  const id = nextUiAnimId++;
  const easingId = EASING_IDS[options.easing] ?? 1;
  let trackMask: number;
  let opacities: number[] | null = null;
  let transforms: number[] | null = null;
  let bgs: number[] | null = null;
  let radii: number[] | null = null;
  let borderColors: number[] | null = null;

  if (property === "opacity") {
    trackMask = TRACK_OPACITY;
    opacities = new Array(frames);
    for (let i = 0; i < frames; i++) opacities[i] = sampleValue(i / (frames - 1));
  } else if (property === "borderRadius") {
    trackMask = TRACK_RADIUS;
    radii = new Array(frames);
    for (let i = 0; i < frames; i++) radii[i] = sampleValue(i / (frames - 1));
  } else if (property === "backgroundColor") {
    trackMask = TRACK_BG;
    bgs = new Array(frames);
    for (let i = 0; i < frames; i++) bgs[i] = sampleValue(i / (frames - 1)) | 0;
  } else if (property === "borderColor") {
    trackMask = TRACK_BORDER_COLOR;
    borderColors = new Array(frames);
    for (let i = 0; i < frames; i++) borderColors[i] = sampleValue(i / (frames - 1)) | 0;
  } else {
    trackMask = TRACK_TRANSFORM;
    transforms = new Array(frames * 5);
    for (let i = 0; i < frames; i++) {
      const v = sampleValue(i / (frames - 1));
      const tx = property === "translateX" ? v : txState.tx;
      const ty = property === "translateY" ? v : txState.ty;
      const sx = property === "scale" || property === "scaleX" ? v : txState.sx;
      const sy = property === "scale" || property === "scaleY" ? v : txState.sy;
      const rot = property === "rotate" ? v : txState.rot;
      const base = i * 5;
      transforms[base] = tx;
      transforms[base + 1] = ty;
      transforms[base + 2] = sx;
      transforms[base + 3] = sy;
      transforms[base + 4] = rot;
    }
    const end = sampleValue(1);
    if (property === "translateX") txState.tx = end;
    else if (property === "translateY") txState.ty = end;
    else if (property === "scale") { txState.sx = end; txState.sy = end; }
    else if (property === "scaleX") txState.sx = end;
    else if (property === "scaleY") txState.sy = end;
    else if (property === "rotate") txState.rot = end;
  }

  return mod.engineAnimate(
    id,
    targetTag,
    [options.delay, options.duration],
    [FILL_FORWARDS, easingId, trackMask, frames],
    [opacities, transforms, bgs, radii, borderColors],
  );
}

/**
 * Attaches extracted UI-thread signal entries onto a native view tag (`targetTag`).
 * Routes scroll signals to `ScrollDrive`, keyboard signals to `KeyboardDrive`, and `uiState` signals
 * to `VisualBatchWriter` + `EngineAnimator`. Returns a handle that unbinds cleanly on dispose.
 */
export function attachUiEntries(targetTag: number, entries: readonly UiStyleEntry[]): UiDriveAttachment {
  if (targetTag <= 0 || entries.length === 0) {
    return { native: false, resolvedAll: entries.length === 0, dispose() {} };
  }
  const disposers: Array<() => void> = [];
  const scrollBuckets = new Map<number, ScrollDriveBinding[]>();
  const txState: TransformSnapshot = { tx: 0, ty: 0, sx: 1, sy: 1, rot: 0 };
  let nativeAttached = false;
  let resolvedAll = true;

  const pushScroll = (source: UiScrollSignal, binding: ScrollDriveBinding) => {
    const scrollTag = tagOf(source.resolve());
    if (scrollTag <= 0) {
      resolvedAll = false;
      return;
    }
    let list = scrollBuckets.get(scrollTag);
    if (!list) {
      list = [];
      scrollBuckets.set(scrollTag, list);
    }
    list.push(binding);
  };

  for (let i = 0; i < entries.length; i++) {
    const { property, signal } = entries[i]!;
    const kind = signal[UI_SIGNAL_BRAND];

    if (kind === "keyboard") {
      const kb = signal as UiKeyboardSignal;
      const ok = driveKeyboard(targetTag, "follow", [kb.closedOffset, kb.openedOffset, kb.enabled]);
      if (ok) {
        nativeAttached = true;
        disposers.push(() => { driveKeyboard(targetTag, "release"); });
      }
      continue;
    }

    if (kind === "scroll") {
      const sc = signal as UiScrollSignal;
      if (property === "backgroundColor" || property === "borderColor") continue;
      const props = property === "scale" ? (["scaleX", "scaleY"] as const) : ([property] as const);
      for (const p of props) {
        pushScroll(sc, scrollInterpolate(targetTag, p, [0, 1], [0, 1], { axis: sc.axis, extrapolate: "identity" }));
      }
      continue;
    }

    if (kind === "interpolate") {
      const interp = signal as UiInterpolatedNumber;
      if (interp.source[UI_SIGNAL_BRAND] === "scroll") {
        if (property === "backgroundColor" || property === "borderColor") continue;
        const sc = interp.source;
        const props = property === "scale" ? (["scaleX", "scaleY"] as const) : ([property] as const);
        for (const p of props) {
          pushScroll(
            sc,
            scrollInterpolate(targetTag, p, interp.inputRange, interp.outputRange, {
              axis: sc.axis,
              extrapolateLeft: interp.extrapolateLeft,
              extrapolateRight: interp.extrapolateRight,
            }),
          );
        }
        continue;
      }
      const srcState = interp.source;
      const mod = resolveVisualModule();
      if (mod) {
        nativeAttached = true;
        applyVisualEntry(mod, targetTag, property, interp.eval(srcState.value), txState);
        const unsub = srcState.subscribe({
          onValue(v) {
            applyVisualEntry(mod, targetTag, property, interp.eval(v), txState);
          },
          onAnimate(from, to, opts) {
            return tryAnimateProperty(
              mod,
              targetTag,
              property,
              (t) => interp.eval(from + (to - from) * t),
              opts,
              txState,
            );
          },
        });
        disposers.push(unsub);
      }
      continue;
    }

    if (kind === "interpolateColor") {
      const interp = signal as UiInterpolatedColor;
      if (property !== "backgroundColor" && property !== "borderColor") continue;
      if (interp.source[UI_SIGNAL_BRAND] === "scroll") {
        pushScroll(
          interp.source,
          scrollColor(targetTag, property, interp.inputRange, interp.outputRange, { axis: interp.source.axis }),
        );
        continue;
      }
      const srcState = interp.source;
      const mod = resolveVisualModule();
      if (mod) {
        nativeAttached = true;
        applyVisualEntry(mod, targetTag, property, interp.evalArgb(srcState.value), txState);
        const unsub = srcState.subscribe({
          onValue(v) {
            applyVisualEntry(mod, targetTag, property, interp.evalArgb(v), txState);
          },
          onAnimate(from, to, opts) {
            return tryAnimateProperty(
              mod,
              targetTag,
              property,
              (t) => interp.evalArgb(from + (to - from) * t),
              opts,
              txState,
            );
          },
        });
        disposers.push(unsub);
      }
      continue;
    }

    if (kind === "state") {
      const st = signal as UiStateSignal<number | string>;
      const mod = resolveVisualModule();
      if (mod) {
        nativeAttached = true;
        applyVisualEntry(mod, targetTag, property, st.value, txState);
        const unsub = st.subscribe({
          onValue(v) {
            applyVisualEntry(mod, targetTag, property, v, txState);
          },
          onAnimate(from, to, opts) {
            if (typeof from === "number" && typeof to === "number") {
              return tryAnimateProperty(mod, targetTag, property, (t) => from + (to - from) * t, opts, txState);
            }
            if ((property === "backgroundColor" || property === "borderColor") && typeof from === "string" && typeof to === "string") {
              const c0 = parseColorArgb(from);
              const c1 = parseColorArgb(to);
              return tryAnimateProperty(mod, targetTag, property, (t) => blendArgb(c0, c1, t), opts, txState);
            }
            return false;
          },
        });
        disposers.push(unsub);
      }
    }
  }

  for (const [scrollTag, list] of scrollBuckets) {
    const handle = bindScrollDrive(scrollTag, list);
    if (handle.native) nativeAttached = true;
    disposers.push(() => handle.dispose());
  }

  let disposed = false;
  return {
    native: nativeAttached,
    resolvedAll,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (let i = 0; i < disposers.length; i++) disposers[i]!();
    },
  };
}

/** Imperative helper to attach a `UiStyleSpec` to a `HostHandle` or numeric tag. */
export function attachUiDrive(target: UiTargetRef, spec: UiStyleSpec): UiDriveAttachment {
  const targetTag = tagOf(target);
  const { entries } = extractUiStyle(spec);
  return attachUiEntries(targetTag, entries);
}

type HostNode = { setProp(key: string, value: unknown): void; removeProp(key: string): void };

/**
 * `use:uiDrive={{ opacity: interpolate(sy, [0, 120], [1, 0]) }}`: Svelte action attaching
 * UI-thread visual drivers to a lowered primitive (`<View use:uiDrive={...}>`) or host tag.
 */
export function uiDrive(node: object, value: UiStyleSpec | undefined) {
  const host = node as HostNode;
  host.setProp("nativeUiDrive", value);
  return {
    update(next: UiStyleSpec | undefined) {
      host.setProp("nativeUiDrive", next);
    },
    destroy() {
      host.removeProp("nativeUiDrive");
    },
  };
}
