/**
 * Native UI-thread runtime binder for `uiState`, `scrollY`/`scrollX`, `keyboardHeight`,
 * `interpolate`, `interpolateColor`, and `use:uiDrive`, backed by C++20 `MotionGraphCore`
 * (`motionBatch`) and native IME `KeyboardDrive`.
 */
import {
  createMotionValue,
  getMotionBackend,
  motionBind,
  resolveMotionTag,
  whenMotionTagReady,
  type MotionBindingsMap,
  type MotionValue,
} from "./direct/index.ts";
import { driveKeyboard } from "./keyboard-drive.ts";
import { parseColorArgb } from "./runtime/color-parse.ts";
import { bindScrollDrive, scrollColor, scrollInterpolate, type ScrollDriveBinding } from "./scroll-drive.ts";
import {
  UI_SIGNAL_BRAND,
  extractUiStyle,
  type UiAnimateOptions,
  type UiDriveKey,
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
  type UiExtrapolate,
  type UiInterpolatedColor,
  type UiInterpolatedNumber,
  type UiKeyboardSignal,
  type UiNumericSignalValue,
  type UiNumericSource,
  type UiScrollSignal,
  type UiSignalStyle,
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

/** Attaches extracted UI-thread signal entries onto `targetTag` via `MotionGraphCore`. */
export function attachUiEntries(targetTag: number, entries: readonly UiStyleEntry[]): UiDriveAttachment {
  if (targetTag <= 0 || entries.length === 0) {
    return { native: false, resolvedAll: entries.length === 0, dispose() {} };
  }
  const disposers: Array<() => void> = [];
  const scrollBuckets = new Map<number, ScrollDriveBinding[]>();
  const hasMotion = getMotionBackend() !== null;
  let nativeAttached = false;
  let resolvedAll = true;

  const pushScroll = (source: UiScrollSignal, binding: ScrollDriveBinding) => {
    const scrollTag = resolveMotionTag(source.resolve());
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

  // Share one `MotionValue` per `UiStateSignal` within this attachment.
  const stateValues = new Map<UiStateSignal<number>, MotionValue>();
  const motionForNumericState = (st: UiStateSignal<number>): MotionValue => {
    let mv = stateValues.get(st);
    if (!mv) {
      mv = createMotionValue(st.value);
      const targetMv = mv;
      const unsub = st.subscribe({
        onValue(v) {
          targetMv.set(v);
        },
        onAnimate(_from, to, opts) {
          targetMv.timing(to, { duration: opts.duration, delay: opts.delay, easing: opts.easing });
          return true;
        },
      });
      disposers.push(() => {
        unsub();
        targetMv.dispose();
      });
      stateValues.set(st, mv);
    }
    return mv;
  };

  for (let i = 0; i < entries.length; i++) {
    const { property, signal } = entries[i]!;

    if (signal[UI_SIGNAL_BRAND] === "keyboard") {
      const ok = driveKeyboard(targetTag, "follow", [signal.closedOffset, signal.openedOffset, signal.enabled]);
      if (ok) {
        nativeAttached = true;
        disposers.push(() => { driveKeyboard(targetTag, "release"); });
      }
      continue;
    }

    if (signal[UI_SIGNAL_BRAND] === "scroll") {
      if (property === "backgroundColor" || property === "borderColor") continue;
      const props = property === "scale" ? (["scaleX", "scaleY"] as const) : ([property] as const);
      for (const p of props) {
        pushScroll(signal, scrollInterpolate(targetTag, p, [0, 1], [0, 1], { axis: signal.axis, extrapolate: "identity" }));
      }
      continue;
    }

    if (signal[UI_SIGNAL_BRAND] === "interpolate") {
      if (signal.source[UI_SIGNAL_BRAND] === "scroll") {
        if (property === "backgroundColor" || property === "borderColor") continue;
        const sc = signal.source;
        const props = property === "scale" ? (["scaleX", "scaleY"] as const) : ([property] as const);
        for (const p of props) {
          pushScroll(
            sc,
            scrollInterpolate(targetTag, p, signal.inputRange, signal.outputRange, {
              axis: sc.axis,
              extrapolateLeft: signal.extrapolateLeft,
              extrapolateRight: signal.extrapolateRight,
            }),
          );
        }
        continue;
      }
      if (!hasMotion || property === "backgroundColor" || property === "borderColor") continue;
      const mv = motionForNumericState(signal.source);
      const handle = motionBind(targetTag, {
        [property]: {
          source: mv,
          input: signal.inputRange,
          output: signal.outputRange,
          extrapolateLeft: signal.extrapolateLeft,
          extrapolateRight: signal.extrapolateRight,
        },
      } as MotionBindingsMap);
      if (handle.native) {
        nativeAttached = true;
        disposers.push(() => handle.dispose(false));
      }
      continue;
    }

    if (signal[UI_SIGNAL_BRAND] === "interpolateColor") {
      if (property !== "backgroundColor" && property !== "borderColor") continue;
      if (signal.source[UI_SIGNAL_BRAND] === "scroll") {
        pushScroll(
          signal.source,
          scrollColor(targetTag, property, signal.inputRange, signal.outputRange, { axis: signal.source.axis }),
        );
        continue;
      }
      if (!hasMotion) continue;
      const mv = motionForNumericState(signal.source);
      const handle = motionBind(targetTag, {
        [property]: { source: mv, input: signal.inputRange, colors: signal.outputRange },
      });
      if (handle.native) {
        nativeAttached = true;
        disposers.push(() => handle.dispose(false));
      }
      continue;
    }

    if (signal[UI_SIGNAL_BRAND] === "state" && hasMotion) {
      const st = signal;
      if (property === "backgroundColor" || property === "borderColor") {
        const t = createMotionValue(0);
        let curArgb = parseColorArgb(st.value);
        let bound = motionBind(targetTag, { [property]: { source: t, input: [0, 1], colors: [curArgb, curArgb] } });
        const unsub = st.subscribe({
          onValue(v: string | number) {
            curArgb = parseColorArgb(v);
            bound.dispose(false);
            t.set(0);
            bound = motionBind(targetTag, { [property]: { source: t, input: [0, 1], colors: [curArgb, curArgb] } });
          },
          onAnimate(from: string | number, to: string | number, opts: Required<UiAnimateOptions>) {
            const c0 = parseColorArgb(from);
            const c1 = parseColorArgb(to);
            curArgb = c1;
            bound.dispose(false);
            t.set(0);
            bound = motionBind(targetTag, { [property]: { source: t, input: [0, 1], colors: [c0, c1] } });
            t.timing(1, { duration: opts.duration, delay: opts.delay, easing: opts.easing });
            return true;
          },
        });
        nativeAttached = true;
        disposers.push(() => {
          unsub();
          bound.dispose(false);
          t.dispose();
        });
      } else {
        const mv = motionForNumericState(st as UiStateSignal<number>);
        const handle = motionBind(targetTag, { [property as Exclude<UiDriveKey, "backgroundColor" | "borderColor">]: mv });
        if (handle.native) {
          nativeAttached = true;
          disposers.push(() => handle.dispose(false));
        }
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

/** Attaches declarative UI-thread styles onto a mounted view handle or numeric tag. */
export function attachUiDrive(target: UiTargetRef, spec: UiStyleSpec): UiDriveAttachment {
  const { entries } = extractUiStyle(spec);
  const tag = resolveMotionTag(target);
  if (tag > 0) return attachUiEntries(tag, entries);
  let inner: UiDriveAttachment | null = null;
  let disposed = false;
  const cancelReady = whenMotionTagReady(target, (readyTag) => {
    if (disposed || readyTag <= 0) return;
    inner = attachUiEntries(readyTag, entries);
  });
  return {
    get native() {
      return inner?.native ?? false;
    },
    get resolvedAll() {
      return inner?.resolvedAll ?? false;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelReady();
      inner?.dispose();
      inner = null;
    },
  };
}

type UiDriveNode = {
  setProp?(key: string, value: unknown): void;
  removeProp?(key: string): void;
  tag?: number;
  hostState?: { tag?: number };
  onTagReady?: (fn: (tag: number) => void) => () => void;
};

/** Svelte action (`use:uiDrive={{ opacity: interpolate(y, [0, 100], [1, 0]) }}`) for declarative UI-thread motion. */
export function uiDrive(node: UiDriveNode, spec: UiStyleSpec | undefined): {
  update(next: UiStyleSpec | undefined): void;
  destroy(): void;
} {
  if (typeof node.setProp === "function" && typeof node.removeProp === "function") {
    node.setProp("nativeUiDrive", spec);
    return {
      update(next: UiStyleSpec | undefined) {
        node.setProp!("nativeUiDrive", next);
      },
      destroy() {
        node.removeProp!("nativeUiDrive");
      },
    };
  }
  let attachment: UiDriveAttachment | null = null;
  const attach = (next: UiStyleSpec | undefined) => {
    attachment?.dispose();
    attachment = null;
    if (!next) return;
    if (typeof node.onTagReady === "function" || typeof node.tag === "number") {
      attachment = attachUiDrive(node as UiTargetRef, next);
      return;
    }
    const tag = node.hostState?.tag ?? -1;
    attachment = attachUiDrive(tag, next);
  };
  attach(spec);
  return {
    update(next: UiStyleSpec | undefined) {
      attach(next);
    },
    destroy() {
      attachment?.dispose();
      attachment = null;
    },
  };
}
