/**
 * Direct Engine UI-thread CSS animations, CSS transitions, inline SharedValues, and layout animations.
 *
 * Runs on Reanimated's UI worklet runtime via `scheduleOnUI` + `requestAnimationFrame` ->
 * `globalThis.__svelteDirectUIUpdate(tag, patch, false)`.
 */
import { startMapper, stopMapper, type SharedValue } from "#vendor/react-native-reanimated";
import { scheduleOnUI } from "#vendor/react-native-worklets";
import { parseColorRgba as parseCssColorRgba } from "../runtime/color-parse.ts";

type Bezier = [number, number, number, number];
type Rgba = [number, number, number, number];
type TransformTuple = [number, number, number, number, number]; // tx, ty, sx, sy, rotDeg

type SerializedPropValue =
  | { readonly kind: "num"; readonly v: number }
  | { readonly kind: "color"; readonly v: Rgba }
  | { readonly kind: "transform"; readonly v: TransformTuple };

type SerializedKeyframeStop = {
  readonly offset: number;
  readonly props: Record<string, SerializedPropValue>;
};

type SerializedKeyframesAnim = {
  readonly stops: SerializedKeyframeStop[];
  readonly durationMs: number;
  readonly delayMs: number;
  readonly bezier: Bezier;
  readonly iterations: number; // -1 = infinite
  readonly direction: number; // 0 normal, 1 reverse, 2 alternate, 3 alternate-reverse
  readonly fillMode: number; // 0 none, 1 forwards, 2 backwards, 3 both
  readonly paused: boolean;
};

type SerializedTransitionKick = {
  readonly prop: string;
  readonly from: SerializedPropValue;
  readonly to: SerializedPropValue;
  readonly durationMs: number;
  readonly delayMs: number;
  readonly bezier: Bezier;
};

const COLOR_KEYS = new Set(["backgroundColor", "borderColor", "color"]);
const NUM_KEYS = new Set([
  "opacity", "borderRadius", "borderTopLeftRadius", "borderTopRightRadius",
  "borderBottomRightRadius", "borderBottomLeftRadius", "borderWidth", "zIndex", "elevation",
  "fontSize", "width", "height", "minWidth", "minHeight", "maxWidth", "maxHeight",
  "top", "left", "right", "bottom", "margin", "marginTop", "marginBottom", "marginLeft", "marginRight",
  "padding", "paddingTop", "paddingBottom", "paddingLeft", "paddingRight", "gap",
]);

function parseDurationMs(raw: unknown, fallback = 0): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const s = raw.trim().toLowerCase();
    if (s.endsWith("ms")) {
      const n = Number(s.slice(0, -2));
      return Number.isFinite(n) ? n : fallback;
    }
    if (s.endsWith("s")) {
      const n = Number(s.slice(0, -1));
      return Number.isFinite(n) ? n * 1000 : fallback;
    }
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function parseBezier(raw: unknown): Bezier {
  if (raw && typeof raw === "object") {
    const obj = raw as { x1?: unknown; y1?: unknown; x2?: unknown; y2?: unknown; normalize?: () => { x1?: number; y1?: number; x2?: number; y2?: number } };
    const norm = typeof obj.normalize === "function" ? obj.normalize() : obj;
    if (typeof norm.x1 === "number" && typeof norm.y1 === "number" && typeof norm.x2 === "number" && typeof norm.y2 === "number") {
      return [norm.x1, norm.y1, norm.x2, norm.y2];
    }
  }
  if (typeof raw === "string") {
    const s = raw.trim().toLowerCase();
    if (s === "linear") return [0, 0, 1, 1];
    if (s === "ease") return [0.25, 0.1, 0.25, 1];
    if (s === "ease-in") return [0.42, 0, 1, 1];
    if (s === "ease-out") return [0, 0, 0.58, 1];
    if (s === "ease-in-out") return [0.42, 0, 0.58, 1];
    const m = /^cubic-bezier\(\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*([^)]+)\)$/.exec(s);
    if (m) {
      const vals = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
      if (vals.every(Number.isFinite)) return vals as Bezier;
    }
  }
  return [0.25, 0.1, 0.25, 1]; // CSS default: ease
}

function parseDirection(raw: unknown): number {
  if (raw === "reverse") return 1;
  if (raw === "alternate") return 2;
  if (raw === "alternate-reverse") return 3;
  return 0;
}

function parseFillMode(raw: unknown): number {
  if (raw === "forwards") return 1;
  if (raw === "backwards") return 2;
  if (raw === "both") return 3;
  return 0;
}

function parseIterations(raw: unknown): number {
  if (raw === "infinite" || raw === Infinity) return -1;
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) return raw;
  return 1;
}

function parseAngleDeg(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return (raw * 180) / Math.PI;
  if (typeof raw === "string") {
    const s = raw.trim().toLowerCase();
    if (s.endsWith("deg")) return Number(s.slice(0, -3)) || 0;
    if (s.endsWith("rad")) return ((Number(s.slice(0, -3)) || 0) * 180) / Math.PI;
    if (s.endsWith("turn")) return (Number(s.slice(0, -4)) || 0) * 360;
  }
  return 0;
}

function parseTransformTuple(raw: unknown): TransformTuple {
  let tx = 0; let ty = 0; let sx = 1; let sy = 1; let rot = 0;
  if (typeof raw === "string") {
    const re = /(\w+)\(([^)]+)\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw)) !== null) {
      const fn = m[1];
      const arg = m[2]!.trim();
      const num = parseFloat(arg);
      if (!Number.isFinite(num)) continue;
      if (fn === "translateX") tx += num;
      else if (fn === "translateY") ty += num;
      else if (fn === "scale") { sx *= num; sy *= num; }
      else if (fn === "scaleX") sx *= num;
      else if (fn === "scaleY") sy *= num;
      else if (fn === "rotate" || fn === "rotateZ") rot += parseAngleDeg(arg);
    }
    return [tx, ty, sx, sy, rot];
  }
  if (!Array.isArray(raw)) return [0, 0, 1, 1, 0];
  for (let i = 0; i < raw.length; i++) {
    const op = raw[i];
    if (!op || typeof op !== "object") continue;
    const o = op as Record<string, unknown>;
    if (typeof o.translateX === "number") tx += o.translateX;
    else if (typeof o.translateY === "number") ty += o.translateY;
    else if (typeof o.scale === "number") { sx *= o.scale; sy *= o.scale; }
    else if (typeof o.scaleX === "number") sx *= o.scaleX;
    else if (typeof o.scaleY === "number") sy *= o.scaleY;
    else if (o.rotate !== undefined) rot += parseAngleDeg(o.rotate);
    else if (o.rotateZ !== undefined) rot += parseAngleDeg(o.rotateZ);
  }
  return [tx, ty, sx, sy, rot];
}

function parseColorRgba(raw: unknown): Rgba | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const u = raw >>> 0;
    return [(u >>> 16) & 0xff, (u >>> 8) & 0xff, u & 0xff, ((u >>> 24) & 0xff) / 255];
  }
  if (typeof raw === "string") {
    const rgba = parseCssColorRgba(raw.trim().toLowerCase());
    if (rgba !== undefined) {
      const u = rgba >>> 0;
      return [(u >>> 24) & 0xff, (u >>> 16) & 0xff, (u >>> 8) & 0xff, (u & 0xff) / 255];
    }
  }
  return null;
}

function serializePropValue(key: string, raw: unknown): SerializedPropValue | null {
  if (key === "transform") return { kind: "transform", v: parseTransformTuple(raw) };
  if (COLOR_KEYS.has(key)) {
    const c = parseColorRgba(raw);
    return c ? { kind: "color", v: c } : null;
  }
  if (NUM_KEYS.has(key) && typeof raw === "number" && Number.isFinite(raw)) {
    return { kind: "num", v: raw };
  }
  return null;
}

function defaultPropValue(key: string): SerializedPropValue | null {
  if (key === "transform") return { kind: "transform", v: [0, 0, 1, 1, 0] };
  if (key === "opacity") return { kind: "num", v: 1 };
  if (COLOR_KEYS.has(key)) return { kind: "color", v: [0, 0, 0, 0] };
  if (NUM_KEYS.has(key)) return { kind: "num", v: 0 };
  return null;
}

function serializedEqual(a: SerializedPropValue, b: SerializedPropValue): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "num" && b.kind === "num") return a.v === b.v;
  if (a.kind === "color" && b.kind === "color") {
    return a.v[0] === b.v[0] && a.v[1] === b.v[1] && a.v[2] === b.v[2] && a.v[3] === b.v[3];
  }
  if (a.kind === "transform" && b.kind === "transform") {
    return a.v[0] === b.v[0] && a.v[1] === b.v[1] && a.v[2] === b.v[2] && a.v[3] === b.v[3] && a.v[4] === b.v[4];
  }
  return false;
}

function serializeKeyframeObject(kf: Record<string, unknown>): SerializedKeyframeStop[] {
  const stops: SerializedKeyframeStop[] = [];
  for (const rawStop of Object.keys(kf)) {
    const body = kf[rawStop];
    if (!body || typeof body !== "object") continue;
    const s = rawStop.trim().toLowerCase();
    const offset =
      s === "from" ? 0
      : s === "to" ? 1
      : s.endsWith("%") ? Number(s.slice(0, -1)) / 100
      : Number(s) / 100;
    if (!Number.isFinite(offset) || offset < 0 || offset > 1) continue;
    const props: Record<string, SerializedPropValue> = {};
    const rec = body as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      const sv = serializePropValue(key, rec[key]);
      if (sv) props[key] = sv;
    }
    stops.push({ offset, props });
  }
  stops.sort((a, b) => a.offset - b.offset);
  return stops;
}

function pickAt<T>(val: unknown, index: number): T | undefined {
  if (Array.isArray(val)) return val.length === 0 ? undefined : (val[index % val.length] as T);
  return val as T | undefined;
}

function parseKeyframeAnims(css: Record<string, unknown>): SerializedKeyframesAnim[] {
  const rawName = css.animationName;
  if (!rawName || rawName === "none") return [];
  const names = Array.isArray(rawName) ? rawName : [rawName];
  const out: SerializedKeyframesAnim[] = [];
  for (let i = 0; i < names.length; i++) {
    const item = names[i];
    if (!item || typeof item !== "object") continue;
    const stops = serializeKeyframeObject(item as Record<string, unknown>);
    if (stops.length === 0) continue;
    const durationMs = parseDurationMs(pickAt(css.animationDuration, i), 0);
    const delayMs = parseDurationMs(pickAt(css.animationDelay, i), 0);
    const bezier = parseBezier(pickAt(css.animationTimingFunction, i));
    const iterations = parseIterations(pickAt(css.animationIterationCount, i));
    const direction = parseDirection(pickAt(css.animationDirection, i));
    const fillMode = parseFillMode(pickAt(css.animationFillMode, i));
    const paused = pickAt(css.animationPlayState, i) === "paused";
    out.push({ stops, durationMs, delayMs, bezier, iterations, direction, fillMode, paused });
  }
  return out;
}

function parseTransitionSpecs(css: Record<string, unknown>): Array<{ prop: string; durationMs: number; delayMs: number; bezier: Bezier }> {
  const rawProp = css.transitionProperty;
  let props: string[] = [];
  if (Array.isArray(rawProp)) {
    props = rawProp.filter((p): p is string => typeof p === "string" && p !== "none");
  } else if (typeof rawProp === "string" && rawProp !== "none") {
    props = rawProp.split(",").map((s) => s.trim()).filter((s) => s.length > 0 && s !== "none");
  }
  if (props.length === 0 && typeof css.transition === "string") {
    const parts = css.transition.split(",").map((s) => s.trim()).filter(Boolean);
    const out: Array<{ prop: string; durationMs: number; delayMs: number; bezier: Bezier }> = [];
    for (const part of parts) {
      const tokens = part.split(/\s+/);
      const prop = tokens[0] ?? "all";
      if (prop === "none") continue;
      let dur = 0; let delay = 0; let seenDur = false; let bezier: Bezier = [0.25, 0.1, 0.25, 1];
      for (let k = 1; k < tokens.length; k++) {
        const tok = tokens[k]!;
        if (/^-?\d*\.?\d+m?s$/i.test(tok)) {
          if (!seenDur) { dur = parseDurationMs(tok, 0); seenDur = true; }
          else delay = parseDurationMs(tok, 0);
        } else {
          bezier = parseBezier(tok);
        }
      }
      if (dur > 0) out.push({ prop, durationMs: dur, delayMs: delay, bezier });
    }
    return out;
  }
  const out: Array<{ prop: string; durationMs: number; delayMs: number; bezier: Bezier }> = [];
  for (let i = 0; i < props.length; i++) {
    const durationMs = parseDurationMs(pickAt(css.transitionDuration, i), 0);
    if (durationMs <= 0) continue;
    const delayMs = parseDurationMs(pickAt(css.transitionDelay, i), 0);
    const bezier = parseBezier(pickAt(css.transitionTimingFunction, i));
    out.push({ prop: props[i]!, durationMs, delayMs, bezier });
  }
  return out;
}

// UI-thread worklet runtime

type UiTransitionState = {
  from: SerializedPropValue;
  to: SerializedPropValue;
  cur: SerializedPropValue;
  start: number;
  dur: number;
  delay: number;
  bezier: Bezier;
};

type UiCssNodeState = {
  kf: SerializedKeyframesAnim[];
  kfStart: number;
  tr: Record<string, UiTransitionState>;
};

type UiReanimatedAnim = {
  current?: unknown;
  finished?: boolean;
  timestamp?: number;
  callback?: (finished: boolean) => void;
  onStart?: (anim: UiReanimatedAnim, value: unknown, now: number, prev: unknown) => void;
  onFrame?: (anim: UiReanimatedAnim, now: number) => boolean;
  callStart?: ((ts: number) => void) | null;
};

type UiLayoutAnimSpec = {
  initialValues?: Record<string, unknown>;
  animations?: Record<string, unknown>;
  callback?: (finished: boolean) => void;
};

type UiLayoutAnimFn = (values: Record<string, number>) => UiLayoutAnimSpec | null | undefined;

type UiLayoutActiveState = {
  anims: Record<string, unknown>;
  targetX: number;
  targetY: number;
  targetW: number;
  targetH: number;
  callback?: (finished: boolean) => void;
  cancelled: boolean;
};

type UiPendingLayoutTrigger = {
  isEntering: boolean;
  curX: number;
  curY: number;
  curW: number;
  curH: number;
  targetX: number;
  targetY: number;
  targetW: number;
  targetH: number;
  winW: number;
  winH: number;
};

type UiAnimState = {
  cssNodes: Record<string | number, UiCssNodeState>;
  layoutRegs: Record<string | number, { entering?: UiLayoutAnimFn; layout?: UiLayoutAnimFn }>;
  layoutActive: Record<string | number, UiLayoutActiveState>;
  pendingLayoutTriggers: Record<string | number, UiPendingLayoutTrigger>;
  rafRunning: boolean;
};

type DirectUiAnimGlobals = {
  _getAnimationTimestamp?: () => number;
  __svelteDirectUIUpdate?: (tag: number, patch: Record<string, unknown>, isAnimatedProps: boolean) => void;
  __svelteDirectUIClear?: (tag: number) => void;
  __svelteDirectOnLayoutAnim?: typeof triggerLayoutAnimOnUi;
  __svelteDirectUiAnimState?: UiAnimState;
};

function isReanimatedAnim(v: unknown): v is UiReanimatedAnim {
  "worklet";
  return Boolean(v && typeof v === "object" && typeof (v as UiReanimatedAnim).onFrame === "function");
}

function evalCubicBezier(x1: number, y1: number, x2: number, y2: number, x: number): number {
  "worklet";
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x1 === y1 && x2 === y2) return x;
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  let t = x;
  for (let i = 0; i < 6; i++) {
    const xt = ((ax * t + bx) * t + cx) * t - x;
    if (Math.abs(xt) < 1e-5) break;
    const dx = (3 * ax * t + 2 * bx) * t + cx;
    if (Math.abs(dx) < 1e-6) break;
    t -= xt / dx;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  return ((ay * t + by) * t + cy) * t;
}

function lerpSerialized(a: SerializedPropValue, b: SerializedPropValue, p: number): SerializedPropValue {
  "worklet";
  if (a.kind === "num" && b.kind === "num") {
    return { kind: "num", v: a.v + (b.v - a.v) * p };
  }
  if (a.kind === "color" && b.kind === "color") {
    const av = a.v; const bv = b.v;
    return {
      kind: "color",
      v: [
        av[0] + (bv[0] - av[0]) * p,
        av[1] + (bv[1] - av[1]) * p,
        av[2] + (bv[2] - av[2]) * p,
        av[3] + (bv[3] - av[3]) * p,
      ],
    };
  }
  if (a.kind === "transform" && b.kind === "transform") {
    const av = a.v; const bv = b.v;
    return {
      kind: "transform",
      v: [
        av[0] + (bv[0] - av[0]) * p,
        av[1] + (bv[1] - av[1]) * p,
        av[2] + (bv[2] - av[2]) * p,
        av[3] + (bv[3] - av[3]) * p,
        av[4] + (bv[4] - av[4]) * p,
      ],
    };
  }
  return p < 0.5 ? a : b;
}

function emitSerializedToPatch(key: string, sv: SerializedPropValue, patch: Record<string, unknown>): void {
  "worklet";
  if (sv.kind === "num") {
    patch[key] = sv.v;
    return;
  }
  if (sv.kind === "color") {
    const c = sv.v;
    const r = Math.max(0, Math.min(255, Math.round(c[0])));
    const g = Math.max(0, Math.min(255, Math.round(c[1])));
    const b = Math.max(0, Math.min(255, Math.round(c[2])));
    const a = Math.max(0, Math.min(255, Math.round(c[3] * 255)));
    patch[key] = ((a << 24) | (r << 16) | (g << 8) | b) | 0;
    return;
  }
  const tr = sv.v;
  const arr: Record<string, number | string>[] = [];
  if (tr[0] !== 0) arr.push({ translateX: tr[0] });
  if (tr[1] !== 0) arr.push({ translateY: tr[1] });
  if (tr[2] !== 1) arr.push({ scaleX: tr[2] });
  if (tr[3] !== 1) arr.push({ scaleY: tr[3] });
  if (tr[4] !== 0) arr.push({ rotate: `${tr[4]}deg` });
  patch[key] = arr;
}

function getUiAnimState(): UiAnimState {
  "worklet";
  const g = globalThis as unknown as DirectUiAnimGlobals;
  if (!g.__svelteDirectUiAnimState) {
    g.__svelteDirectUiAnimState = {
      cssNodes: {},
      layoutRegs: {},
      layoutActive: {},
      pendingLayoutTriggers: {},
      rafRunning: false,
    };
  }
  return g.__svelteDirectUiAnimState;
}

function evalKeyframeAnim(
  anim: SerializedKeyframesAnim,
  elapsedMs: number,
  outProps: Record<string, SerializedPropValue>,
): { active: boolean; alive: boolean } {
  "worklet";
  const dur = anim.durationMs;
  const delay = anim.delayMs;
  const iters = anim.iterations; // -1 = infinite
  const fill = anim.fillMode; // 0 none, 1 forwards, 2 backwards, 3 both
  const dir = anim.direction; // 0 normal, 1 reverse, 2 alternate, 3 alternate-reverse

  const applyProgress = (rawP: number) => {
    const stops = anim.stops;
    const eased = evalCubicBezier(anim.bezier[0], anim.bezier[1], anim.bezier[2], anim.bezier[3], rawP);
    const propKeys: Record<string, boolean> = {};
    for (let i = 0; i < stops.length; i++) {
      const ks = Object.keys(stops[i]!.props);
      for (let j = 0; j < ks.length; j++) propKeys[ks[j]!] = true;
    }
    const allKeys = Object.keys(propKeys);
    for (let k = 0; k < allKeys.length; k++) {
      const prop = allKeys[k]!;
      let prevStop: SerializedKeyframeStop | null = null;
      let nextStop: SerializedKeyframeStop | null = null;
      for (let i = 0; i < stops.length; i++) {
        const st = stops[i]!;
        if (st.props[prop] !== undefined) {
          if (st.offset <= eased) prevStop = st;
          if (st.offset >= eased && nextStop === null) nextStop = st;
        }
      }
      if (prevStop && nextStop && prevStop !== nextStop) {
        const span = nextStop.offset - prevStop.offset;
        const localP = span > 0 ? (eased - prevStop.offset) / span : 1;
        outProps[prop] = lerpSerialized(prevStop.props[prop]!, nextStop.props[prop]!, localP);
      } else if (prevStop) {
        outProps[prop] = prevStop.props[prop]!;
      } else if (nextStop) {
        outProps[prop] = nextStop.props[prop]!;
      }
    }
  };

  const t = elapsedMs - delay;
  if (t < 0) {
    if (fill === 2 || fill === 3) {
      const firstP = dir === 1 || dir === 3 ? 1 : 0;
      applyProgress(firstP);
      return { active: true, alive: true };
    }
    return { active: false, alive: true };
  }
  if (dur <= 0 || iters === 0) {
    if (fill === 1 || fill === 3) {
      applyProgress(dir === 1 ? 0 : 1);
      return { active: true, alive: false };
    }
    return { active: false, alive: false };
  }
  const totalIter = t / dur;
  if (iters > 0 && totalIter >= iters) {
    if (fill === 1 || fill === 3) {
      const lastIterIdx = Math.max(0, Math.ceil(iters) - 1);
      let frac = iters - Math.floor(iters);
      if (frac === 0) frac = 1;
      const rev = dir === 1 || (dir === 2 && (lastIterIdx & 1) === 1) || (dir === 3 && (lastIterIdx & 1) === 0);
      applyProgress(rev ? 1 - frac : frac);
      return { active: true, alive: false };
    }
    return { active: false, alive: false };
  }
  const iterIdx = Math.floor(totalIter);
  const frac = totalIter - iterIdx;
  const rev = dir === 1 || (dir === 2 && (iterIdx & 1) === 1) || (dir === 3 && (iterIdx & 1) === 0);
  applyProgress(rev ? 1 - frac : frac);
  return { active: true, alive: !anim.paused };
}

function startUiRafLoop(): void {
  "worklet";
  const st = getUiAnimState();
  if (st.rafRunning) return;
  st.rafRunning = true;

  const tick = (nowTs: number) => {
    const g = globalThis as unknown as DirectUiAnimGlobals;
    const now = typeof g._getAnimationTimestamp === "function" ? g._getAnimationTimestamp() : nowTs;
    const uiUpdate = g.__svelteDirectUIUpdate;
    let keepGoing = false;

    // Tick CSS keyframe animations and transitions
    const cssTags = Object.keys(st.cssNodes);
    for (let i = 0; i < cssTags.length; i++) {
      const tagKey = cssTags[i]!;
      const tag = Number(tagKey);
      const node = st.cssNodes[tagKey];
      if (!node) continue;
      const resolved: Record<string, SerializedPropValue> = {};
      let nodeNeedsNext = false;

      if (node.kf && node.kf.length > 0) {
        const elapsed = now - node.kfStart;
        for (let k = 0; k < node.kf.length; k++) {
          const r = evalKeyframeAnim(node.kf[k]!, elapsed, resolved);
          if (r.alive) nodeNeedsNext = true;
        }
      }

      if (node.tr) {
        const trKeys = Object.keys(node.tr);
        for (let k = 0; k < trKeys.length; k++) {
          const prop = trKeys[k]!;
          const tr = node.tr[prop]!;
          const dt = now - tr.start - tr.delay;
          if (dt <= 0) {
            tr.cur = tr.from;
            resolved[prop] = tr.from;
            nodeNeedsNext = true;
          } else if (dt >= tr.dur) {
            tr.cur = tr.to;
            resolved[prop] = tr.to;
            delete node.tr[prop];
          } else {
            const p = evalCubicBezier(tr.bezier[0], tr.bezier[1], tr.bezier[2], tr.bezier[3], dt / tr.dur);
            const cur = lerpSerialized(tr.from, tr.to, p);
            tr.cur = cur;
            resolved[prop] = cur;
            nodeNeedsNext = true;
          }
        }
      }

      const outKeys = Object.keys(resolved);
      if (outKeys.length > 0 && uiUpdate) {
        const patch: Record<string, unknown> = {};
        for (let k = 0; k < outKeys.length; k++) {
          const prop = outKeys[k]!;
          emitSerializedToPatch(prop, resolved[prop]!, patch);
        }
        uiUpdate(tag, patch, false);
      }

      if (nodeNeedsNext) keepGoing = true;
    }

    // Tick Direct layout animations (`entering` / `layout`)
    const layoutTags = Object.keys(st.layoutActive);
    for (let i = 0; i < layoutTags.length; i++) {
      const tagKey = layoutTags[i]!;
      const tag = Number(tagKey);
      const la = st.layoutActive[tagKey];
      if (!la || la.cancelled) {
        delete st.layoutActive[tagKey];
        continue;
      }
      const anims = la.anims;
      const animKeys = Object.keys(anims);
      const patch: Record<string, unknown> = {};
      let tx = 0;
      let ty = 0;
      let hasPos = false;
      let allDone = true;

      for (let k = 0; k < animKeys.length; k++) {
        const key = animKeys[k]!;
        const a = anims[key];
        let val: unknown = a;
        if (isReanimatedAnim(a)) {
          if (!a.finished) {
            if (a.callStart) {
              a.callStart(now);
              a.callStart = null;
            }
            const done = a.onFrame!(a, now);
            a.timestamp = now;
            if (done) {
              a.finished = true;
              if (typeof a.callback === "function") a.callback(true);
            } else {
              allDone = false;
            }
          }
          val = a.current;
        }
        if (key === "originX" || key === "globalOriginX") {
          tx = Number(val) - la.targetX;
          hasPos = true;
        } else if (key === "originY" || key === "globalOriginY") {
          ty = Number(val) - la.targetY;
          hasPos = true;
        } else if (key === "width") {
          if (Math.abs(Number(val) - la.targetW) > 0.25 || !allDone) patch.width = Number(val);
        } else if (key === "height") {
          if (Math.abs(Number(val) - la.targetH) > 0.25 || !allDone) patch.height = Number(val);
        } else {
          patch[key] = val;
        }
      }

      if (hasPos) {
        patch.transform = allDone ? [] : [{ translateX: tx }, { translateY: ty }];
      }
      if (uiUpdate && Object.keys(patch).length > 0) {
        uiUpdate(tag, patch, false);
      }

      if (allDone) {
        const cb = la.callback;
        delete st.layoutActive[tagKey];
        if (typeof cb === "function") cb(true);
      } else {
        keepGoing = true;
      }
    }

    if (keepGoing) {
      requestAnimationFrame(tick);
    } else {
      st.rafRunning = false;
    }
  };

  requestAnimationFrame(tick);
}

function triggerLayoutAnimOnUi(
  tag: number,
  isEntering: boolean,
  curX: number, curY: number, curW: number, curH: number,
  targetX: number, targetY: number, targetW: number, targetH: number,
  winW: number, winH: number,
): void {
  "worklet";
  const st = getUiAnimState();
  const reg = st.layoutRegs[tag];
  const fn = reg ? (isEntering ? reg.entering : reg.layout) : null;
  if (typeof fn !== "function") {
    // Store early trigger in case `MountingManager.applyLayout` beat `scheduleOnUI` registration by <1 frame.
    st.pendingLayoutTriggers[tag] = { isEntering, curX, curY, curW, curH, targetX, targetY, targetW, targetH, winW, winH };
    return;
  }
  const prev = st.layoutActive[tag];
  if (prev && typeof prev.callback === "function") {
    prev.cancelled = true;
    prev.callback(false);
  }
  const values = {
    currentOriginX: curX,
    currentOriginY: curY,
    currentWidth: curW,
    currentHeight: curH,
    currentGlobalOriginX: curX,
    currentGlobalOriginY: curY,
    targetOriginX: targetX,
    targetOriginY: targetY,
    targetWidth: targetW,
    targetHeight: targetH,
    targetGlobalOriginX: targetX,
    targetGlobalOriginY: targetY,
    windowWidth: winW,
    windowHeight: winH,
  };
  const spec = fn(values);
  if (!spec || typeof spec !== "object") return;
  const g = globalThis as unknown as DirectUiAnimGlobals;
  const now = typeof g._getAnimationTimestamp === "function" ? g._getAnimationTimestamp() : 0;
  const initVals = spec.initialValues ?? {};
  const anims = spec.animations ?? {};

  // Apply initialValues on this frame so the view does not flash at the target position.
  const initPatch: Record<string, unknown> = {};
  let initTx = 0; let initTy = 0; let hasInitPos = false;
  const initKeys = Object.keys(initVals);
  for (let i = 0; i < initKeys.length; i++) {
    const k = initKeys[i]!;
    const v = initVals[k];
    if (k === "originX" || k === "globalOriginX") { initTx = Number(v) - targetX; hasInitPos = true; }
    else if (k === "originY" || k === "globalOriginY") { initTy = Number(v) - targetY; hasInitPos = true; }
    else initPatch[k] = v;
  }
  if (hasInitPos) initPatch.transform = [{ translateX: initTx }, { translateY: initTy }];
  if (g.__svelteDirectUIUpdate && Object.keys(initPatch).length > 0) {
    g.__svelteDirectUIUpdate(tag, initPatch, false);
  }

  const animKeys = Object.keys(anims);
  for (let i = 0; i < animKeys.length; i++) {
    const k = animKeys[i]!;
    const a = anims[k];
    if (isReanimatedAnim(a) && typeof a.onStart === "function") {
      const startVal = initVals[k] !== undefined ? initVals[k] : a.current;
      a.callStart = (ts: number) => {
        a.onStart!(a, startVal, ts, null);
      };
      a.callStart(now);
      a.callStart = null;
    }
  }

  st.layoutActive[tag] = {
    anims,
    targetX,
    targetY,
    targetW,
    targetH,
    callback: spec.callback,
    cancelled: false,
  };
  startUiRafLoop();
}

function ensureLayoutHookOnUi(): void {
  "worklet";
  const g = globalThis as unknown as DirectUiAnimGlobals;
  if (!g.__svelteDirectOnLayoutAnim) {
    g.__svelteDirectOnLayoutAnim = triggerLayoutAnimOnUi;
  }
}

// JS-thread state and bridge API

interface JsCssTracker {
  kfKey: string;
  prevValues: Record<string, SerializedPropValue>;
}

const cssTrackers = new Map<number, JsCssTracker>();
const layoutFlagsByTag = new Map<number, number>();
let layoutHookInstalled = false;

/** Synchronizes CSS animations (`animationName`...) and CSS transitions (`transition*`) for a Direct Engine tag. */
export function updateDirectCss(tag: number, css: Record<string, unknown> | null): void {
  if (!css) {
    if (cssTrackers.delete(tag)) {
      scheduleOnUI(() => {
        "worklet";
        const st = getUiAnimState();
        delete st.cssNodes[tag];
      });
    }
    return;
  }

  let tracker = cssTrackers.get(tag);
  const first = !tracker;
  if (!tracker) {
    tracker = { kfKey: "", prevValues: {} };
    cssTrackers.set(tag, tracker);
  }

  // Keyframe animations
  const kfAnims = parseKeyframeAnims(css);
  const kfKey = kfAnims.length > 0 ? JSON.stringify(kfAnims) : "";
  const kfChanged = kfKey !== tracker.kfKey;
  tracker.kfKey = kfKey;

  // CSS transitions
  const trSpecs = parseTransitionSpecs(css);
  const kicks: SerializedTransitionKick[] = [];
  if (trSpecs.length > 0) {
    const watchedProps = new Set<string>();
    const specByProp = new Map<string, { durationMs: number; delayMs: number; bezier: Bezier }>();
    let allSpec: { durationMs: number; delayMs: number; bezier: Bezier } | null = null;
    for (const s of trSpecs) {
      if (s.prop === "all") allSpec = s;
      else {
        watchedProps.add(s.prop);
        specByProp.set(s.prop, s);
      }
    }
    if (allSpec) {
      for (const k of Object.keys(css)) {
        if (k === "transform" || COLOR_KEYS.has(k) || NUM_KEYS.has(k)) watchedProps.add(k);
      }
      for (const k of Object.keys(tracker.prevValues)) watchedProps.add(k);
    }
    for (const prop of watchedProps) {
      const nextVal = css[prop] !== undefined ? serializePropValue(prop, css[prop]) : defaultPropValue(prop);
      if (!nextVal) continue;
      const prevVal = tracker.prevValues[prop];
      tracker.prevValues[prop] = nextVal;
      if (!first && prevVal && !serializedEqual(prevVal, nextVal)) {
        const spec = specByProp.get(prop) ?? allSpec;
        if (spec) {
          kicks.push({
            prop,
            from: prevVal,
            to: nextVal,
            durationMs: spec.durationMs,
            delayMs: spec.delayMs,
            bezier: spec.bezier,
          });
        }
      }
    }
  } else {
    tracker.prevValues = {};
  }

  if (!kfChanged && kicks.length === 0) return;

  scheduleOnUI(() => {
    "worklet";
    const st = getUiAnimState();
    const g = globalThis as unknown as DirectUiAnimGlobals;
    const now = typeof g._getAnimationTimestamp === "function" ? g._getAnimationTimestamp() : 0;
    let node = st.cssNodes[tag];
    if (!node) {
      node = { kf: [], kfStart: now, tr: {} };
      st.cssNodes[tag] = node;
    }
    if (kfChanged) {
      node.kf = kfAnims;
      node.kfStart = now;
      // Apply frame 0 immediately so `fillMode: "backwards"` holds its initial state during delay.
      if (kfAnims.length > 0 && g.__svelteDirectUIUpdate) {
        const resolved: Record<string, SerializedPropValue> = {};
        for (let k = 0; k < kfAnims.length; k++) evalKeyframeAnim(kfAnims[k]!, 0, resolved);
        const ks = Object.keys(resolved);
        if (ks.length > 0) {
          const patch: Record<string, unknown> = {};
          for (let k = 0; k < ks.length; k++) emitSerializedToPatch(ks[k]!, resolved[ks[k]!]!, patch);
          g.__svelteDirectUIUpdate(tag, patch, false);
        }
      }
    }
    for (let i = 0; i < kicks.length; i++) {
      const kick = kicks[i]!;
      const active = node.tr[kick.prop];
      // Mid-flight interruption starts from the current interpolated value rather than jumping to the old static value.
      const startVal = active && active.cur ? active.cur : kick.from;
      node.tr[kick.prop] = {
        from: startVal,
        to: kick.to,
        cur: startVal,
        start: now,
        dur: kick.durationMs,
        delay: kick.delayMs,
        bezier: kick.bezier,
      };
    }
    if ((node.kf && node.kf.length > 0) || Object.keys(node.tr).length > 0) {
      startUiRafLoop();
    } else {
      delete st.cssNodes[tag];
    }
  });
}

/** Registers or clears a Direct Engine `entering` or `layout` worklet on Reanimated's UI runtime and notifies native. */
export function registerDirectLayoutAnim(
  tag: number,
  kind: "entering" | "layout",
  workletFn: unknown,
  setNativeFlags?: (tag: number, flags: number) => void,
): void {
  const bit = kind === "entering" ? 1 : 2;
  const prev = layoutFlagsByTag.get(tag) ?? 0;
  const next = workletFn ? (prev | bit) : (prev & ~bit);
  if (next === 0) layoutFlagsByTag.delete(tag);
  else layoutFlagsByTag.set(tag, next);
  if (next !== prev) setNativeFlags?.(tag, next);

  const installHook = !layoutHookInstalled;
  layoutHookInstalled = true;
  scheduleOnUI(() => {
    "worklet";
    if (installHook) ensureLayoutHookOnUi();
    const st = getUiAnimState();
    let reg = st.layoutRegs[tag];
    if (!reg) {
      reg = {};
      st.layoutRegs[tag] = reg;
    }
    reg[kind] = typeof workletFn === "function" ? (workletFn as UiLayoutAnimFn) : undefined;
    if (!reg.entering && !reg.layout) delete st.layoutRegs[tag];
    // Replay any early trigger that fired before `scheduleOnUI` finished installing this worklet.
    const pending = st.pendingLayoutTriggers[tag];
    if (pending && ((pending.isEntering && kind === "entering") || (!pending.isEntering && kind === "layout")) && typeof workletFn === "function") {
      delete st.pendingLayoutTriggers[tag];
      triggerLayoutAnimOnUi(
        tag, pending.isEntering,
        pending.curX, pending.curY, pending.curW, pending.curH,
        pending.targetX, pending.targetY, pending.targetW, pending.targetH,
        pending.winW, pending.winH,
      );
    }
  });
}

function isSharedValue(v: unknown): v is SharedValue<unknown> {
  return Boolean(v && typeof v === "object" && "_isReanimatedSharedValue" in v);
}

/** Starts a lightweight UI-thread Reanimated mapper for inline SharedValues inside `style` on a Direct Engine tag. */
export function startDirectInlineProps(tag: number, rawStyle: unknown): () => void {
  const entries: Array<{ key: string; sv: SharedValue<unknown> }> = [];
  const transformEntries: Array<{ key: string; sv: SharedValue<unknown> }> = [];
  const collect = (s: unknown) => {
    if (Array.isArray(s)) { for (const x of s) collect(x); return; }
    if (!s || typeof s !== "object") return;
    const obj = s as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
      const v = obj[key];
      if (key === "transform" && Array.isArray(v)) {
        for (const item of v) {
          if (item && typeof item === "object") {
            const tObj = item as Record<string, unknown>;
            for (const tk of Object.keys(tObj)) {
              const tv = tObj[tk];
              if (isSharedValue(tv)) {
                transformEntries.push({ key: tk, sv: tv });
              }
            }
          }
        }
      } else if (isSharedValue(v)) {
        entries.push({ key, sv: v });
      }
    }
  };
  collect(rawStyle);
  if (entries.length === 0 && transformEntries.length === 0) return () => {};
  const deps = [...entries.map((e) => e.sv), ...transformEntries.map((e) => e.sv)];
  const mapperId = startMapper(() => {
    "worklet";
    const fn = (globalThis as unknown as DirectUiAnimGlobals).__svelteDirectUIUpdate;
    if (!fn) return;
    const patch: Record<string, unknown> = {};
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      patch[e.key] = e.sv.value;
    }
    if (transformEntries.length > 0) {
      const tr: Record<string, unknown>[] = [];
      for (let i = 0; i < transformEntries.length; i++) {
        const te = transformEntries[i]!;
        const o: Record<string, unknown> = {};
        o[te.key] = te.sv.value;
        tr.push(o);
      }
      patch.transform = tr;
    }
    fn(tag, patch, false);
  }, deps);
  return () => stopMapper(mapperId);
}

/** Stops all Direct Engine CSS/layout animations and clears native UI overrides for an unmounted tag. */
export function cleanupDirectNodeAnimations(tag: number, setNativeFlags?: (tag: number, flags: number) => void): void {
  cssTrackers.delete(tag);
  if (layoutFlagsByTag.delete(tag)) setNativeFlags?.(tag, 0);
  scheduleOnUI(() => {
    "worklet";
    const st = getUiAnimState();
    delete st.cssNodes[tag];
    delete st.layoutRegs[tag];
    delete st.pendingLayoutTriggers[tag];
    const active = st.layoutActive[tag];
    if (active) {
      active.cancelled = true;
      delete st.layoutActive[tag];
    }
    const clearFn = (globalThis as unknown as DirectUiAnimGlobals).__svelteDirectUIClear;
    if (typeof clearFn === "function") clearFn(tag);
  });
}
