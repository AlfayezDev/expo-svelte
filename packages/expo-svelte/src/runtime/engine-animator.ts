/**
 * Native UI-thread animator bridge (`EngineAnimator.kt`).
 *
 * Plays paint-only Svelte transitions (`fade`, `fly`, `scale`, color/radius keyframes) and
 * `animate:flip` on Android's Choreographer without loading Reanimated or cloning Fabric shadow nodes.
 * Imports nothing from `#vendor/react-native-reanimated` or `#vendor/react-native-worklets`.
 */
import { InstantAnimation, type AnimationOptions, type Keyframe, type NativeAnimation, type NativeNode } from "../renderer.ts";
import { entriesToOps, type TransformOp } from "./dom-style.ts";
import { hasTransform, parseKeyframes, sampleSpec, type Spec } from "./keyframes.ts";
import type { HostHandle } from "./host.ts";

export type EngineAnimEasing = "linear" | "cubicOut" | "cubicInOut" | "quadOut";

const EASING_IDS: Readonly<Record<EngineAnimEasing, number>> = {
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

const FILL_NONE = 0;
const FILL_FORWARDS = 1;
const FILL_BACKWARDS = 2;
const FILL_BOTH = 3;

const MAX_KEYFRAMES = 128;
const SUPPORTED_TRANSFORM_OPS = new Set(["translateX", "translateY", "scale", "scaleX", "scaleY", "rotate", "rotateZ"]);

export type EngineAnimatorHost = {
  /**
   * Starts a native UI-thread animation packed into 5 positional arguments (Expo Modules DSL max arity is 8):
   * `timing = [delayMs, durationMs]`, `meta = [fill, easing, trackMask, frames]`,
   * `tracks = [opacities, transforms, bgs, radii, borderColors]`.
   */
  engineAnimate?: (
    id: number,
    tag: number,
    timing: [number, number],
    meta: [number, number, number, number],
    tracks: [number[] | null, number[] | null, number[] | null, number[] | null, number[] | null],
  ) => boolean;
  engineCancelAnim?: (id: number, tag: number) => boolean;
  engineArmFlip?: (tag: number, durationMs: number, easing: number) => boolean;
  addListener?: (event: string, listener: (payload: { id: number; finished: boolean }) => void) => { remove(): void };
};

type PackedTracks = {
  trackMask: number;
  frames: number;
  opacities: number[] | null;
  transforms: number[] | null;
  bgs: number[] | null;
  radii: number[] | null;
  borderColors: number[] | null;
};

type EngineAnimState = {
  animations: Set<EnginePlayback>;
  entries: EnginePlayback[];
};

const nodeStates = new WeakMap<NativeNode, EngineAnimState>();
const activeById = new Map<number, EnginePlayback>();
let nextAnimId = 1;
let listenerHost: EngineAnimatorHost | null = null;
let finishSub: { remove(): void } | null = null;

function stateFor(node: NativeNode): EngineAnimState {
  let st = nodeStates.get(node);
  if (!st) {
    st = { animations: new Set(), entries: [] };
    nodeStates.set(node, st);
  }
  return st;
}

function rgbaToArgbInt(channels: readonly number[]): number {
  const r = Math.max(0, Math.min(255, Math.round(channels[0] ?? 0)));
  const g = Math.max(0, Math.min(255, Math.round(channels[1] ?? 0)));
  const b = Math.max(0, Math.min(255, Math.round(channels[2] ?? 0)));
  const a = Math.max(0, Math.min(255, Math.round((channels[3] ?? 1) * 255)));
  return ((a << 24) | (r << 16) | (g << 8) | b) | 0;
}

function packTransformFrames(
  frames: number,
  ops: readonly { name: string }[],
  transform: readonly (readonly number[])[],
): number[] {
  const transforms = new Array<number>(frames * 5);
  for (let f = 0; f < frames; f++) {
    let tx = 0;
    let ty = 0;
    let sx = 1;
    let sy = 1;
    let rot = 0;
    const frameVals = transform[f]!;
    for (let k = 0; k < ops.length; k++) {
      const op = ops[k]!;
      const v = frameVals[k]!;
      switch (op.name) {
        case "translateX": tx += v; break;
        case "translateY": ty += v; break;
        case "scale": sx *= v; sy *= v; break;
        case "scaleX": sx *= v; break;
        case "scaleY": sy *= v; break;
        case "rotate":
        case "rotateZ": rot += v; break;
      }
    }
    const base = f * 5;
    transforms[base] = tx;
    transforms[base + 1] = ty;
    transforms[base + 2] = sx;
    transforms[base + 3] = sy;
    transforms[base + 4] = rot;
  }
  return transforms;
}

/**
 * Checks whether `spec` can run natively on `EngineAnimator` without Reanimated, and packs its
 * keyframe tracks into flat numeric arrays. Returns `null` for layout animations, unsupported keys,
 * non-uniform transform op lists, percentage translates, or custom `transformOrigin`.
 */
export function packEngineSpec(spec: Spec): PackedTracks | null {
  if (spec.discrete.length > 0 || spec.transforms !== null) return null;
  if (spec.frames <= 0 || spec.frames > MAX_KEYFRAMES) return null;
  if (spec.keys.includes("transformOrigin")) return null;

  let trackMask = 0;
  let opacities: number[] | null = null;
  let radii: number[] | null = null;
  let bgs: number[] | null = null;
  let borderColors: number[] | null = null;
  let transforms: number[] | null = null;

  for (let i = 0; i < spec.scalars.length; i++) {
    const s = spec.scalars[i]!;
    if (s.unit !== "") return null;
    if (s.key === "opacity") {
      trackMask |= TRACK_OPACITY;
      opacities = [...s.values];
    } else if (s.key === "borderRadius") {
      trackMask |= TRACK_RADIUS;
      radii = [...s.values];
    } else {
      return null;
    }
  }

  for (let i = 0; i < spec.colours.length; i++) {
    const c = spec.colours[i]!;
    const packed = c.values.map(rgbaToArgbInt);
    if (c.key === "backgroundColor") {
      trackMask |= TRACK_BG;
      bgs = packed;
    } else if (c.key === "borderColor") {
      trackMask |= TRACK_BORDER_COLOR;
      borderColors = packed;
    } else {
      return null;
    }
  }

  if (spec.ops !== null && spec.transform !== null) {
    for (let i = 0; i < spec.ops.length; i++) {
      const op = spec.ops[i]!;
      if (!SUPPORTED_TRANSFORM_OPS.has(op.name)) return null;
      if (op.unit !== "" && op.unit !== "deg") return null;
    }
    trackMask |= TRACK_TRANSFORM;
    transforms = packTransformFrames(spec.frames, spec.ops, spec.transform);
  }

  if (trackMask === 0) return null;
  return { trackMask, frames: spec.frames, opacities, transforms, bgs, radii, borderColors };
}

/**
 * Fallback packer for layout-bearing Svelte transitions (such as `transition:slide`, which pairs
 * `opacity` with `height`/padding/margin): extracts supported paint tracks and approximates a
 * vertical `height` track with a top-anchored `scaleY` + `translateY` transform on the UI thread.
 */
function packEngineSpecPaintSubset(spec: Spec): PackedTracks | null {
  if (spec.frames <= 0 || spec.frames > MAX_KEYFRAMES) return null;

  let trackMask = 0;
  let opacities: number[] | null = null;
  let radii: number[] | null = null;
  let bgs: number[] | null = null;
  let borderColors: number[] | null = null;
  let transforms: number[] | null = null;
  let heightTrack: readonly number[] | null = null;

  for (let i = 0; i < spec.scalars.length; i++) {
    const s = spec.scalars[i]!;
    if (s.unit !== "") continue;
    if (s.key === "opacity") {
      trackMask |= TRACK_OPACITY;
      opacities = [...s.values];
    } else if (s.key === "borderRadius") {
      trackMask |= TRACK_RADIUS;
      radii = [...s.values];
    } else if (s.key === "height") {
      heightTrack = s.values;
    }
  }

  for (let i = 0; i < spec.colours.length; i++) {
    const c = spec.colours[i]!;
    const packed = c.values.map(rgbaToArgbInt);
    if (c.key === "backgroundColor") {
      trackMask |= TRACK_BG;
      bgs = packed;
    } else if (c.key === "borderColor") {
      trackMask |= TRACK_BORDER_COLOR;
      borderColors = packed;
    }
  }

  if (spec.ops !== null && spec.transform !== null) {
    let supported = true;
    for (let i = 0; i < spec.ops.length; i++) {
      const op = spec.ops[i]!;
      if (!SUPPORTED_TRANSFORM_OPS.has(op.name) || (op.unit !== "" && op.unit !== "deg")) {
        supported = false;
        break;
      }
    }
    if (supported) {
      trackMask |= TRACK_TRANSFORM;
      transforms = packTransformFrames(spec.frames, spec.ops, spec.transform);
    }
  } else if (heightTrack !== null) {
    let maxH = 0;
    for (let i = 0; i < heightTrack.length; i++) {
      if (heightTrack[i]! > maxH) maxH = heightTrack[i]!;
    }
    if (maxH > 0) {
      trackMask |= TRACK_TRANSFORM;
      transforms = new Array<number>(spec.frames * 5);
      for (let f = 0; f < spec.frames; f++) {
        const h = Math.max(0, heightTrack[f] ?? 0);
        const sy = Math.max(0.01, h / maxH);
        const ty = -(maxH - h) / 2;
        const base = f * 5;
        transforms[base] = 0;
        transforms[base + 1] = ty;
        transforms[base + 2] = 1;
        transforms[base + 3] = sy;
        transforms[base + 4] = 0;
      }
    }
  }

  if (trackMask === 0) return null;
  return { trackMask, frames: spec.frames, opacities, transforms, bgs, radii, borderColors };
}

function ensureFinishListener(engine: EngineAnimatorHost): void {
  if (listenerHost === engine && finishSub !== null) return;
  finishSub?.remove();
  finishSub = null;
  listenerHost = engine;
  if (!engine.addListener) return;
  finishSub = engine.addListener("animFinish", (event) => {
    if (!event || typeof event.id !== "number") return;
    const pb = activeById.get(event.id);
    if (!pb) return;
    if (event.finished) pb.finish();
    else pb.cancelFromNative();
  });
}

const now = () => performance.now();

class EnginePlayback implements NativeAnimation {
  onfinish: ((event?: unknown) => void) | null = null;
  effect: unknown = {};
  playState: "idle" | "running" | "finished" = "running";
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly startedAt = now();

  constructor(
    private readonly engine: EngineAnimatorHost | null,
    private readonly node: NativeNode,
    private readonly tag: number,
    readonly id: number,
    readonly spec: Spec,
    readonly nativeBacked: boolean,
  ) {
    const st = stateFor(node);
    st.animations.add(this);
    if (!spec.empty) st.entries.push(this);
    if (nativeBacked) {
      activeById.set(id, this);
      // Safety timer slightly past duration in case surface unmounts before native animFinish arrives.
      if (spec.total > 0) this.timer = setTimeout(() => this.finish(), Math.ceil(spec.total) + 64);
      else queueMicrotask(() => this.finish());
    } else if (spec.total > 0) {
      this.timer = setTimeout(() => this.finish(), spec.total);
    } else {
      queueMicrotask(() => this.finish());
    }
  }

  get currentTime(): number | null {
    if (this.playState === "idle") return null;
    if (this.playState === "finished") return this.spec.total;
    return Math.min(Math.max(0, now() - this.startedAt), this.spec.total);
  }

  progressNow(): number {
    if (this.spec.total <= 0) return 1;
    const t = this.currentTime ?? 0;
    return Math.min(1, Math.max(0, t / this.spec.total));
  }

  finish(): void {
    if (this.playState !== "running") return;
    this.playState = "finished";
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    activeById.delete(this.id);
    if (!this.spec.forwards) this.detach();
    this.onfinish?.();
  }

  cancel(): void {
    if (this.playState === "idle") return;
    this.playState = "idle";
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    activeById.delete(this.id);
    this.detach();
    if (this.nativeBacked && this.tag > 0) this.engine?.engineCancelAnim?.(this.id, this.tag);
  }

  /** Native reported `finished: false` (interrupted/cancelled): disarm safety timer and detach without firing `onfinish`. */
  cancelFromNative(): void {
    if (this.playState === "idle") return;
    this.playState = "idle";
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    activeById.delete(this.id);
    this.detach();
  }

  private detach(): void {
    const st = nodeStates.get(this.node);
    if (!st) return;
    st.animations.delete(this);
    const idx = st.entries.indexOf(this);
    if (idx >= 0) st.entries.splice(idx, 1);
  }
}

const warnedEngine = new Set<string>();
function warnOnce(key: string, message: string): void {
  if (warnedEngine.has(key)) return;
  warnedEngine.add(key);
  if (typeof __DEV__ !== "undefined" && __DEV__) console.warn(`[Svelte transitions] ${message}`);
}

/**
 * Attempts to run `element.animate(keyframes, options)` natively on `EngineAnimator`.
 * Returns a `NativeAnimation` if handled natively (including empty/timer-only transitions),
 * or `null` if the spec requires Reanimated fallback (e.g. layout-animating `slide` or custom 3D).
 */
export function tryEngineAnimate(
  engine: EngineAnimatorHost,
  node: NativeNode,
  tag: number,
  keyframes: readonly Keyframe[],
  options: AnimationOptions = {},
): NativeAnimation | null {
  if (!engine.engineAnimate) return null;
  const spec = parseKeyframes(keyframes, options, warnOnce);
  if (spec.empty) {
    if (spec.total <= 0) return new InstantAnimation();
    return new EnginePlayback(null, node, tag, 0, spec, false);
  }
  const packed = packEngineSpec(spec) ?? packEngineSpecPaintSubset(spec);
  if (!packed || tag <= 0) return null;

  const fill = spec.forwards && spec.backwards ? FILL_BOTH
    : spec.forwards ? FILL_FORWARDS
    : spec.backwards ? FILL_BACKWARDS
    : FILL_NONE;
  const id = nextAnimId++;
  ensureFinishListener(engine);
  const ok = engine.engineAnimate(
    id,
    tag,
    [spec.delay, spec.duration],
    [fill, EASING_IDS.linear, packed.trackMask, packed.frames], // keyframes already carry Svelte's sampled easing curve
    [packed.opacities, packed.transforms, packed.bgs, packed.radii, packed.borderColors],
  );
  if (!ok) return null;
  return new EnginePlayback(engine, node, tag, id, spec, true);
}

/** Active native engine animations on `node`, for `element.getAnimations()`. */
export function engineGetAnimations(node: NativeNode): NativeAnimation[] {
  const st = nodeStates.get(node);
  return st ? [...st.animations] : [];
}

/**
 * Current transform drawn by `EngineAnimator` on `node` (sampled deterministically at `performance.now()`),
 * so `layoutOf(node)` / `getBoundingClientRect()` sees exact mid-flight coordinates without loading Reanimated.
 */
export function engineDrawnTransform(node: NativeNode): { ops: TransformOp[] | null; origin: unknown } | null {
  const st = nodeStates.get(node);
  if (!st || st.entries.length === 0) return null;
  if (!st.entries.some((entry) => hasTransform(entry.spec))) return null;
  const drawn: Record<string, unknown> = {};
  for (let i = 0; i < st.entries.length; i++) {
    const entry = st.entries[i]!;
    sampleSpec(entry.spec, entry.progressNow(), drawn);
  }
  return { ops: Array.isArray(drawn.transform) ? entriesToOps(drawn.transform as Record<string, number | string>[]) : null, origin: drawn.transformOrigin };
}

let defaultEngineHost: EngineAnimatorHost | null = null;
/** Registers the installed `SvelteEngine` native module so `armNativeFlip` avoids redundant lookups. */
export function setEngineAnimatorHost(host: EngineAnimatorHost | null): void {
  defaultEngineHost = host;
}

/**
 * Arms (`durationMs > 0`) or disarms (`durationMs <= 0`) single-commit native FLIP on a host view handle.
 * When armed, any subsequent layout move/resize animates purely on the native UI thread with zero JS reads.
 */
export function armNativeFlip(
  target: HostHandle | number | null | undefined,
  durationMs = 240,
  easing: EngineAnimEasing = "cubicOut",
): boolean {
  const tag = typeof target === "number" ? target : (target?.tag ?? -1);
  if (tag <= 0) return false;
  if (!defaultEngineHost?.engineArmFlip) return false;
  return defaultEngineHost.engineArmFlip(tag, durationMs, EASING_IDS[easing] ?? EASING_IDS.cubicOut);
}

/** Test-only hook to clear cached listener state between isolated suites. */
export function resetEngineAnimatorForTest(): void {
  finishSub?.remove();
  finishSub = null;
  listenerHost = null;
  defaultEngineHost = null;
  activeById.clear();
}
