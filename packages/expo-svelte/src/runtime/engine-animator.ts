/**
 * Thin Svelte Web-Animations & single-commit native FLIP facade over C++20 `MotionGraphCore`.
 *
 * Plays paint-only Svelte transitions (`fade`, `fly`, `scale`, `slide`, color/radius keyframes)
 * and `armNativeFlip` / `animate:flip` on Android's `Choreographer` and iOS's 120Hz `CADisplayLink`
 * via zero-JSON `motionBatch` + `DirectEventRing` `MotionFinish`.
 */
import {
  MOTION_EASE_CUBIC_IN_OUT,
  MOTION_EASE_CUBIC_OUT,
  MOTION_EASE_LINEAR,
  MOTION_EASE_QUAD_OUT,
  MOTION_FILL_BACKWARDS,
  MOTION_FILL_BOTH,
  MOTION_FILL_FORWARDS,
  MOTION_FILL_NONE,
  MOTION_MAX_NODES,
  MOTION_TRACK_BG,
  MOTION_TRACK_BORDER_COLOR,
  MOTION_TRACK_OPACITY,
  MOTION_TRACK_RADIUS,
  MOTION_TRACK_TRANSFORM,
  getMotionBackend,
  motionArmFlip,
  motionCancelKeyframeTrack,
  motionStartKeyframeTrack,
  registerMotionTrackFinishHandler,
} from "../direct/index.ts";
import { InstantAnimation, type AnimationOptions, type Keyframe, type NativeAnimation, type NativeNode } from "../renderer.ts";
import { entriesToOps, type TransformOp } from "./dom-style.ts";
import type { HostHandle } from "./host.ts";
import { hasTransform, parseKeyframes, sampleSpec, type Spec } from "./keyframes.ts";

export type EngineAnimEasing = "linear" | "cubicOut" | "cubicInOut" | "quadOut";

const EASING_IDS: Readonly<Record<EngineAnimEasing, number>> = {
  linear: MOTION_EASE_LINEAR,
  cubicOut: MOTION_EASE_CUBIC_OUT,
  cubicInOut: MOTION_EASE_CUBIC_IN_OUT,
  quadOut: MOTION_EASE_QUAD_OUT,
};

const MAX_KEYFRAMES = 128;
const SUPPORTED_TRANSFORM_OPS = new Set(["translateX", "translateY", "scale", "scaleX", "scaleY", "rotate", "rotateZ"]);

export type PackedTracks = {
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
// Track IDs live strictly >= MOTION_MAX_NODES (512) so `DirectEventRing` `MotionFinish` routes them cleanly.
let nextTrackId = MOTION_MAX_NODES * 2;
let finishHandlerWired = false;

function stateFor(node: NativeNode): EngineAnimState {
  let st = nodeStates.get(node);
  if (!st) {
    st = { animations: new Set(), entries: [] };
    nodeStates.set(node, st);
  }
  return st;
}

function ensureTrackFinishHandler(): void {
  if (finishHandlerWired) return;
  finishHandlerWired = true;
  registerMotionTrackFinishHandler((id, finished) => {
    const pb = activeById.get(id);
    if (!pb) return;
    if (finished) pb.finish();
    else pb.cancelFromNative();
  });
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
 * Checks whether `spec` can run natively on `MotionGraphCore` (`KeyframeTrack`) and packs its
 * keyframe tracks into flat numeric arrays. Rejects layout keys, unsupported ops, `%` translates,
 * or custom `transformOrigin`.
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
      trackMask |= MOTION_TRACK_OPACITY;
      opacities = [...s.values];
    } else if (s.key === "borderRadius") {
      trackMask |= MOTION_TRACK_RADIUS;
      radii = [...s.values];
    } else {
      return null;
    }
  }

  for (let i = 0; i < spec.colours.length; i++) {
    const c = spec.colours[i]!;
    const packed = c.values.map(rgbaToArgbInt);
    if (c.key === "backgroundColor") {
      trackMask |= MOTION_TRACK_BG;
      bgs = packed;
    } else if (c.key === "borderColor") {
      trackMask |= MOTION_TRACK_BORDER_COLOR;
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
    trackMask |= MOTION_TRACK_TRANSFORM;
    transforms = packTransformFrames(spec.frames, spec.ops, spec.transform);
  }

  if (trackMask === 0) return null;
  return { trackMask, frames: spec.frames, opacities, transforms, bgs, radii, borderColors };
}

/**
 * Fallback packer for layout-bearing Svelte transitions (such as `transition:slide`): extracts
 * supported paint tracks and approximates a vertical `height` track with top-anchored `scaleY`+`translateY`.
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
      trackMask |= MOTION_TRACK_OPACITY;
      opacities = [...s.values];
    } else if (s.key === "borderRadius") {
      trackMask |= MOTION_TRACK_RADIUS;
      radii = [...s.values];
    } else if (s.key === "height") {
      heightTrack = s.values;
    }
  }

  for (let i = 0; i < spec.colours.length; i++) {
    const c = spec.colours[i]!;
    const packed = c.values.map(rgbaToArgbInt);
    if (c.key === "backgroundColor") {
      trackMask |= MOTION_TRACK_BG;
      bgs = packed;
    } else if (c.key === "borderColor") {
      trackMask |= MOTION_TRACK_BORDER_COLOR;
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
      trackMask |= MOTION_TRACK_TRANSFORM;
      transforms = packTransformFrames(spec.frames, spec.ops, spec.transform);
    }
  } else if (heightTrack !== null) {
    let maxH = 0;
    for (let i = 0; i < heightTrack.length; i++) {
      if (heightTrack[i]! > maxH) maxH = heightTrack[i]!;
    }
    if (maxH > 0) {
      trackMask |= MOTION_TRACK_TRANSFORM;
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

const now = () => performance.now();

class EnginePlayback implements NativeAnimation {
  onfinish: ((event?: unknown) => void) | null = null;
  effect: unknown = {};
  playState: "idle" | "running" | "finished" = "running";
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly startedAt = now();

  constructor(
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
    if (this.nativeBacked && this.tag > 0) motionCancelKeyframeTrack(this.id, this.tag);
  }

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
 * Runs `element.animate(keyframes, options)` natively on C++20 `MotionGraphCore` (`KeyframeTrack`)
 * across both Android (`Choreographer`) and iOS (`CADisplayLink`).
 */
export function tryEngineAnimate(
  node: NativeNode,
  tag: number,
  keyframes: readonly Keyframe[],
  options: AnimationOptions = {},
): NativeAnimation | null {
  if (getMotionBackend() === null) return null;
  const spec = parseKeyframes(keyframes, options, warnOnce);
  if (spec.empty) {
    if (spec.total <= 0) return new InstantAnimation();
    return new EnginePlayback(node, tag, 0, spec, false);
  }
  const packed = packEngineSpec(spec) ?? packEngineSpecPaintSubset(spec);
  if (!packed || tag <= 0) return null;

  const fill = spec.forwards && spec.backwards ? MOTION_FILL_BOTH
    : spec.forwards ? MOTION_FILL_FORWARDS
    : spec.backwards ? MOTION_FILL_BACKWARDS
    : MOTION_FILL_NONE;
  const id = nextTrackId++;
  ensureTrackFinishHandler();
  const ok = motionStartKeyframeTrack(
    id,
    tag,
    spec.delay,
    spec.duration,
    fill,
    MOTION_EASE_LINEAR, // keyframes already carry Svelte's sampled easing curve
    packed.trackMask,
    packed.frames,
    packed,
  );
  if (!ok) return null;
  return new EnginePlayback(node, tag, id, spec, true);
}

/** Active native engine animations on `node`, for `element.getAnimations()`. */
export function engineGetAnimations(node: NativeNode): NativeAnimation[] {
  const st = nodeStates.get(node);
  return st ? [...st.animations] : [];
}

/** Current transform drawn by `MotionGraphCore` tracks on `node` for synchronous `getBoundingClientRect()`. */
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

/**
 * Arms (`durationMs > 0`) or disarms (`durationMs <= 0`) single-commit native FLIP on Android + iOS
 * inside `MotionGraphCore`. Subsequent layout moves/resizes animate purely on the native UI thread.
 */
export function armNativeFlip(
  target: HostHandle | number | null | undefined,
  durationMs = 240,
  easing: EngineAnimEasing = "cubicOut",
): boolean {
  const tag = typeof target === "number" ? target : (target?.tag ?? -1);
  if (tag <= 0) return false;
  return motionArmFlip(tag, durationMs, EASING_IDS[easing] ?? MOTION_EASE_CUBIC_OUT);
}

/** Test-only hook to clear active playback state between isolated suites. */
export function resetEngineAnimatorForTest(): void {
  finishHandlerWired = false;
  registerMotionTrackFinishHandler(null);
  activeById.clear();
  nextTrackId = MOTION_MAX_NODES * 2;
}
