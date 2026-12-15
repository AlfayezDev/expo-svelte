import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  bitsToFloat,
  decomposeTransform2D,
  encodeInteractiveDelta,
  encodeVisualRecords,
  MAX_VIEW_INTS,
  NOOP_VISUAL_DELTA,
  REC_BACKGROUND,
  REC_BORDER_COLOR,
  REC_ELEVATION,
  REC_OPACITY,
  REC_RADIUS,
  REC_TEXT_COLOR,
  REC_TRANSFORM,
  VISUAL_BUFFER_INTS,
  VisualBatchWriter,
} from "../../src/fabric/visual-wire.ts";
import { diffPayloadFlat, viewConfigFor } from "../../src/fabric/view-configs.ts";
import { touchSender } from "../gestures/support/touches.ts";
import { appearanceStub, bundle, evaluate, src } from "../support/bundle.ts";
import { type GlobalSnapshot, snapshotGlobals } from "../support/globals.ts";
import { createHost, type FakeNode } from "../support/host.ts";
import { random } from "../support/random.ts";
import { reanimatedStubs } from "../support/reanimated-stubs.ts";

/**
 * Phase 1 UI-Thread Visual Fast Path & Frame-0 Native `active:`/`focus:` DST Suite:
 *
 * 1. Exact `visual-wire.ts` encoding, 2D affine decomposition, strict fail-closed rejection of layout/3D/shear/per-side props,
 *    and >4096-int multi-chunk flushing.
 * 2. Mounted Fabric host + simulated Android `SvelteEngine` (`AnimatedWire` + `InteractiveVisualState` + `TransactionOrder`)
 *    verifying:
 *    - 0 Fabric clones & 0 `completeRoot` on 40-row paint-only updates,
 *    - `F_VISUAL_AHEAD` shadow-tree sync invariant (visual update -> child-only clone -> layout update never clobbers visual props),
 *    - Frame-0 native `active:`/`focus:` offload with 0 Fabric clones on press/focus while firing user callbacks,
 *    - Strict ordering (`completeRoot` always precedes `setInteractiveState` for newly created tags),
 *    - HTML text-inheritance fallback (`active:text-white` on `<button>` stays on Fabric),
 *    - Decorative `<div>` guard (non-pressable `active:` never registers),
 *    - Mid-press ownership flips (`active:opacity-70` <-> `active:p-8`) and disable-mid-press,
 *    - 2,000-step (20 seeds x 100 steps) adversarial bisimulation DST matching a stateless from-scratch visual oracle.
 */

type VisualState = {
  bg: number;
  opacity: number;
  radii: [number, number, number, number];
  borderColor: number;
  tx: number;
  ty: number;
  sx: number;
  sy: number;
  rot: number;
  zIndex: number;
  elevation: number;
  textColor: number;
  height: number | undefined;
  padding: number | undefined;
};

type DeltaFields = Partial<Omit<VisualState, "height" | "padding">>;
type TestNode = {
  parent: TestNode | null;
  firstChild: TestNode | null;
  setProp(key: string, value: unknown): void;
};

function defaultVisual(): VisualState {
  return {
    bg: 0,
    opacity: 1,
    radii: [0, 0, 0, 0],
    borderColor: 0,
    tx: 0,
    ty: 0,
    sx: 1,
    sy: 1,
    rot: 0,
    zIndex: 0,
    elevation: 0,
    textColor: 0xff000000 | 0,
    height: undefined,
    padding: undefined,
  };
}

function decodeDeltaWire(ints: Int32Array | null): DeltaFields | null {
  if (ints === null || ints.length === 0) return null;
  const count = ints[0]!;
  let i = 1;
  const out: DeltaFields = {};
  for (let r = 0; r < count; r++) {
    const id = ints[i++]!;
    switch (id) {
      case REC_BACKGROUND: out.bg = ints[i++]!; break;
      case REC_OPACITY: out.opacity = bitsToFloat(ints[i++]!); break;
      case REC_RADIUS: out.radii = [bitsToFloat(ints[i]!), bitsToFloat(ints[i + 1]!), bitsToFloat(ints[i + 2]!), bitsToFloat(ints[i + 3]!)]; i += 4; break;
      case REC_BORDER_COLOR: out.borderColor = ints[i++]!; break;
      case REC_TRANSFORM:
        out.tx = bitsToFloat(ints[i]!); out.ty = bitsToFloat(ints[i + 1]!);
        out.sx = bitsToFloat(ints[i + 2]!); out.sy = bitsToFloat(ints[i + 3]!);
        out.rot = bitsToFloat(ints[i + 4]!);
        i += 5;
        break;
      case REC_ELEVATION: {
        const z = bitsToFloat(ints[i]!);
        const e = bitsToFloat(ints[i + 1]!);
        if (!Number.isNaN(z)) out.zIndex = z;
        if (!Number.isNaN(e)) out.elevation = e;
        i += 2;
        break;
      }
      case REC_TEXT_COLOR: out.textColor = ints[i++]!; break;
      default: throw new Error(`Unknown AnimatedWire record id ${id}`);
    }
  }
  expect(i).toBe(ints.length);
  return out;
}

/** Exact TypeScript mirror of Android `MountingManager` + `InteractiveVisualState` + `TransactionOrder` for end-to-end DST verification. */
class EngineModel {
  views = new Map<number, {
    base: VisualState;
    drawn: VisualState;
    active: DeltaFields | null;
    focus: DeltaFields | null;
    focusActive: DeltaFields | null;
    pressed: boolean;
    focused: boolean;
    disabled: boolean;
  }>();
  visualBatches = 0;
  visualViews = 0;
  interactiveCalls: Array<{ tag: number; hadMountedView: boolean; active: boolean; focus: boolean; focusActive: boolean; disabled: boolean }> = [];
  orderingViolations: string[] = [];

  private applyFabricProps(tag: number, props: Record<string, unknown>, isCreate: boolean): void {
    let entry = this.views.get(tag);
    if (!entry || isCreate) {
      const base = defaultVisual();
      entry = {
        base,
        drawn: { ...base, radii: [...base.radii] },
        active: null,
        focus: null,
        focusActive: null,
        pressed: false,
        focused: false,
        disabled: false,
      };
      this.views.set(tag, entry);
    }
    const b = entry.base;
    b.bg = typeof props.backgroundColor === "number" ? (props.backgroundColor | 0) : 0;
    b.opacity = typeof props.opacity === "number" ? props.opacity : 1;
    const br = typeof props.borderRadius === "number" ? props.borderRadius : 0;
    b.radii = [
      typeof props.borderTopLeftRadius === "number" ? props.borderTopLeftRadius : br,
      typeof props.borderTopRightRadius === "number" ? props.borderTopRightRadius : br,
      typeof props.borderBottomRightRadius === "number" ? props.borderBottomRightRadius : br,
      typeof props.borderBottomLeftRadius === "number" ? props.borderBottomLeftRadius : br,
    ];
    b.borderColor = typeof props.borderColor === "number" ? (props.borderColor | 0) : 0;
    const tOut = new Float32Array(5);
    if (decomposeTransform2D(props.transform, tOut)) {
      b.tx = tOut[0]!; b.ty = tOut[1]!; b.sx = tOut[2]!; b.sy = tOut[3]!; b.rot = tOut[4]!;
    } else {
      b.tx = 0; b.ty = 0; b.sx = 1; b.sy = 1; b.rot = 0;
    }
    b.zIndex = typeof props.zIndex === "number" ? props.zIndex : 0;
    b.elevation = typeof props.elevation === "number" ? props.elevation : 0;
    b.textColor = typeof props.color === "number" ? (props.color | 0) : (0xff000000 | 0);
    b.height = typeof props.height === "number" ? props.height : undefined;
    b.padding = typeof props.padding === "number" ? props.padding : undefined;
    this.recomputeDrawn(entry);
  }

  /** Mirrors Fabric `completeRoot`: updates created/cloned-with-props nodes while leaving untouched nodes (like `F_VISUAL_AHEAD` nodes reused without props clone) alone. */
  onFabricCommit(prevNodes: Map<number, FakeNode>, nextNodes: FakeNode[]): void {
    const seen = new Set<number>();
    for (const node of nextNodes) {
      seen.add(node.tag);
      const prev = prevNodes.get(node.tag);
      if (!prev) {
        this.applyFabricProps(node.tag, node.props, true);
      } else if (prev.props !== node.props) {
        // Only `cloneNodeWithNewProps` / `cloneNodeWithNewChildrenAndProps` allocate a new `props` object in `createHost` (`cloneNodeWithNewChildren` shares `prev.props` by reference!).
        this.applyFabricProps(node.tag, node.props, false);
      }
    }
    for (const tag of [...this.views.keys()]) {
      if (!seen.has(tag)) this.views.delete(tag);
    }
  }

  flushVisualBatch(buf: Int32Array, count: number): boolean {
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(VISUAL_BUFFER_INTS);
    const views = buf[0]!;
    let at = 1;
    let applied = 0;
    for (let v = 0; v < views; v++) {
      const tag = buf[at]!;
      const records = buf[at + 1]!;
      at += 2;
      const entry = this.views.get(tag);
      if (!entry) this.orderingViolations.push(`flushVisualBatch before OP_CREATE for tag=${tag}`);
      for (let r = 0; r < records; r++) {
        const id = buf[at++]!;
        switch (id) {
          case REC_BACKGROUND: {
            const bg = buf[at++]!;
            if (entry) entry.base.bg = bg;
            break;
          }
          case REC_OPACITY: {
            const op = bitsToFloat(buf[at++]!);
            if (entry) entry.base.opacity = op;
            break;
          }
          case REC_RADIUS: {
            const r0 = bitsToFloat(buf[at]!);
            const r1 = bitsToFloat(buf[at + 1]!);
            const r2 = bitsToFloat(buf[at + 2]!);
            const r3 = bitsToFloat(buf[at + 3]!);
            at += 4;
            if (entry) entry.base.radii = [r0, r1, r2, r3];
            break;
          }
          case REC_BORDER_COLOR: {
            const c = buf[at++]!;
            if (entry) entry.base.borderColor = c;
            break;
          }
          case REC_TRANSFORM: {
            const tx = bitsToFloat(buf[at]!);
            const ty = bitsToFloat(buf[at + 1]!);
            const sx = bitsToFloat(buf[at + 2]!);
            const sy = bitsToFloat(buf[at + 3]!);
            const rot = bitsToFloat(buf[at + 4]!);
            at += 5;
            if (entry) { entry.base.tx = tx; entry.base.ty = ty; entry.base.sx = sx; entry.base.sy = sy; entry.base.rot = rot; }
            break;
          }
          case REC_ELEVATION: {
            const z = bitsToFloat(buf[at]!);
            const e = bitsToFloat(buf[at + 1]!);
            at += 2;
            if (entry) {
              if (!Number.isNaN(z)) entry.base.zIndex = z;
              if (!Number.isNaN(e)) entry.base.elevation = e;
            }
            break;
          }
          case REC_TEXT_COLOR: {
            const c = buf[at++]!;
            if (entry) entry.base.textColor = c;
            break;
          }
          default: throw new Error(`Unknown record id ${id}`);
        }
      }
      if (entry) {
        applied++;
        this.recomputeDrawn(entry);
      }
    }
    expect(at).toBe(count);
    this.visualBatches++;
    this.visualViews += applied;
    return true;
  }

  setInteractiveState(tag: number, active: Int32Array | null, focus: Int32Array | null, focusActive: Int32Array | null, disabled: boolean): boolean {
    const entry = this.views.get(tag);
    this.interactiveCalls.push({
      tag,
      hadMountedView: entry !== undefined,
      active: active !== null,
      focus: focus !== null,
      focusActive: focusActive !== null,
      disabled,
    });
    if (!entry) {
      this.orderingViolations.push(`setInteractiveState before OP_CREATE for tag=${tag}`);
      return true;
    }
    entry.active = decodeDeltaWire(active);
    entry.focus = decodeDeltaWire(focus);
    entry.focusActive = decodeDeltaWire(focusActive);
    entry.disabled = disabled;
    if (disabled || (entry.active === null && entry.focusActive === null)) entry.pressed = false;
    this.recomputeDrawn(entry);
    return true;
  }

  /** Simulates Android UI-thread `NativePressTracker` on `ACTION_DOWN` / `ACTION_UP` / `ACTION_CANCEL` (runs synchronously on frame 0!). */
  uiPress(tag: number, pressed: boolean): void {
    const entry = this.views.get(tag);
    if (!entry || entry.disabled || (entry.active === null && entry.focusActive === null)) return;
    entry.pressed = pressed;
    this.recomputeDrawn(entry);
  }

  /** Simulates Android UI-thread `EditText.isFocused` + `setOnFocusChangeListener` (tracks focus even before native delta attaches, matching `InteractiveVisual.kt:64`). */
  uiFocus(tag: number, focused: boolean): void {
    const entry = this.views.get(tag);
    if (!entry) return;
    entry.focused = focused;
    this.recomputeDrawn(entry);
  }

  private recomputeDrawn(entry: NonNullable<ReturnType<EngineModel["views"]["get"]>>): void {
    const delta = entry.disabled
      ? null
      : entry.focused && entry.pressed && entry.focusActive !== null
        ? entry.focusActive
        : entry.focused && entry.focus !== null
          ? entry.focus
          : entry.pressed && entry.active !== null
            ? entry.active
            : null;
    const b = entry.base;
    entry.drawn = {
      bg: delta?.bg ?? b.bg,
      opacity: delta?.opacity ?? b.opacity,
      radii: delta?.radii ? [...delta.radii] : [...b.radii],
      borderColor: delta?.borderColor ?? b.borderColor,
      tx: delta?.tx ?? b.tx,
      ty: delta?.ty ?? b.ty,
      sx: delta?.sx ?? b.sx,
      sy: delta?.sy ?? b.sy,
      rot: delta?.rot ?? b.rot,
      zIndex: delta?.zIndex ?? b.zIndex,
      elevation: delta?.elevation ?? b.elevation,
      textColor: delta?.textColor ?? b.textColor,
      height: b.height,
      padding: b.padding,
    };
  }
}

describe("visual-wire.ts encoder & 2D affine decomposition", () => {
  const viewCfg = viewConfigFor("RCTView", "android");
  const inputCfg = viewConfigFor("AndroidTextInput", "android");

  test("encodes all 7 visual record types and rejects layout/3D/shear/per-side props fail-closed", () => {
    // Ensure `view-configs.ts` array transform fast-path runs deterministically regardless of earlier tests toggling `__DEV__`.
    const snap = snapshotGlobals();
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    try {
      const prev = { style: { backgroundColor: "#ffffff", opacity: 1, borderRadius: 4, borderColor: "#000000", color: "#000000" } };
      const next = {
        style: {
          backgroundColor: "#2563eb",
          opacity: 0.75,
          borderTopLeftRadius: 8,
          borderTopRightRadius: 12,
          borderBottomRightRadius: 16,
          borderBottomLeftRadius: 20,
          borderColor: "#ef4444",
          transform: [{ translateX: 10 }, { translateY: -4 }, { scale: 0.95 }, { rotate: "15deg" }],
          zIndex: 3,
          elevation: 6,
          color: "#111827",
        },
      };
      const diff = diffPayloadFlat(prev, next, inputCfg)!;
      expect(diff.payload).not.toBeNull();
      const buf = new Int32Array(MAX_VIEW_INTS);
      const enc = encodeVisualRecords(diff.payload!, diff.before, diff.after, "AndroidTextInput", buf, 1);
      expect(enc).not.toBeNull();
      expect(enc!.records).toBe(7);
      buf[0] = enc!.records;
      const decoded = decodeDeltaWire(buf.slice(0, enc!.nextAt))!;
      expect(decoded.bg).toBe(0xff2563eb | 0);
      expect(decoded.opacity).toBeCloseTo(0.75, 5);
      expect(decoded.radii).toEqual([8, 12, 16, 20]);
      expect(decoded.borderColor).toBe(0xffef4444 | 0);
      expect(decoded.tx).toBeCloseTo(10, 4);
      expect(decoded.ty).toBeCloseTo(-4, 4);
      expect(decoded.sx).toBeCloseTo(0.95, 4);
      expect(decoded.sy).toBeCloseTo(0.95, 4);
      expect(decoded.rot).toBeCloseTo(15, 3);
      expect(decoded.zIndex).toBe(3);
      expect(decoded.elevation).toBe(6);
      expect(decoded.textColor).toBe(0xff111827 | 0);

      // Layout prop -> rejected.
      const layoutDiff = diffPayloadFlat({ style: { opacity: 1, padding: 8 } }, { style: { opacity: 0.5, padding: 12 } }, viewCfg)!;
      expect(encodeVisualRecords(layoutDiff.payload!, layoutDiff.before, layoutDiff.after, "RCTView", buf, 0)).toBeNull();

      // Per-side border colour present -> rejected.
      const sideDiff = diffPayloadFlat({ style: { borderTopColor: "#111111", borderColor: "#222222" } }, { style: { borderTopColor: "#111111", borderColor: "#333333" } }, viewCfg)!;
      expect(encodeVisualRecords(sideDiff.payload!, sideDiff.before, sideDiff.after, "RCTView", buf, 0)).toBeNull();

      // `color` on RCTView (not AndroidTextInput) -> rejected.
      expect(encodeVisualRecords({ color: 0xff112233 | 0 }, {}, { color: 0xff112233 | 0 }, "RCTView", buf, 0)).toBeNull();

      // Unsupported transforms: 3D, skew, reflection, percentage translate -> all rejected.
      const tOut = new Float32Array(5);
      expect(decomposeTransform2D([{ perspective: 500 }, { rotateY: "30deg" }], tOut)).toBe(false);
      expect(decomposeTransform2D([{ skewX: "10deg" }], tOut)).toBe(false);
      expect(decomposeTransform2D([{ scaleX: -1 }], tOut)).toBe(false);
      expect(decomposeTransform2D([{ translateX: "50%" }], tOut)).toBe(false);
      // Exact noop delta sentinel for identical props.
      expect(encodeInteractiveDelta(null, {}, {}, "RCTView")).toBe(NOOP_VISUAL_DELTA);
    } finally {
      snap.restore();
    }
  });

  test("VisualBatchWriter auto-chunks batches exceeding 4096 ints without losing views", () => {
    const writer = new VisualBatchWriter();
    const chunks: Array<{ views: number; count: number }> = [];
    const sink = (buf: Int32Array, count: number) => {
      expect(count).toBeLessThanOrEqual(VISUAL_BUFFER_INTS);
      chunks.push({ views: buf[0]!, count });
    };
    // 300 views x (tag + count + bg(2) + op(2) + radius(5) + transform(6)) = 300 x 17 = 5100 ints -> 2 chunks.
    const payload = { backgroundColor: 0xff112233 | 0, opacity: 0.5, borderRadius: 8, transform: [{ scale: 0.95 }] };
    const after = { ...payload };
    for (let i = 1; i <= 300; i++) {
      expect(writer.tryAppend(i * 2, payload, {}, after, "RCTView", sink)).toBe(true);
    }
    writer.flushTo(sink);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks.reduce((sum, c) => sum + c.views, 0)).toBe(300);
  });
});

describe("mounted Fabric + SvelteEngine Phase 1 invariants & 2,000-step DST", () => {
  let globalsSnapshot: GlobalSnapshot;
  beforeAll(() => { globalsSnapshot = snapshotGlobals(); });
  afterAll(() => globalsSnapshot.restore());

  async function mountWithEngine() {
    const engine = new EngineModel();
    const host = createHost();
    let prevNodes = new Map<number, FakeNode>();
    const origComplete = host.fake.completeRoot;
    host.fake.completeRoot = (root, set) => {
      origComplete(root, set);
      const flat = host.nodes(root);
      engine.onFabricCommit(prevNodes, flat);
      prevNodes = new Map(flat.map((n) => [n.tag, n]));
    };

    const fakeEngineModule = {
      install: () => true,
      registerForeign: () => true,
      flushVisualBatch: (buf: Int32Array, count: number) => engine.flushVisualBatch(buf, count),
      setInteractiveState: (tag: number, a: Int32Array | null, f: Int32Array | null, fa: Int32Array | null, disabled: boolean) =>
        engine.setInteractiveState(tag, a, f, fa, disabled),
    };

    const installed = host.install({
      __DEV__: false,
      __testSvelteEngine: fakeEngineModule,
    });

    const stubs: Record<string, string> = {
      ...reanimatedStubs,
      "react-native/Libraries/ReactNative/ReactFabricPublicInstance/ReactNativeAttributePayload":
        "export const create = (props) => ({ ...props }); export const diff = (prev, next) => ({ ...next });",
      "react-native/Libraries/Renderer/shims/ReactNativeViewConfigRegistry":
        "export const register = (name) => name; export const get = (name) => ({ uiViewClassName: name, validAttributes: {}, bubblingEventTypes: {}, directEventTypes: {} });",
      "react-native/Libraries/Utilities/Platform": `export default { OS: "android", Version: 35 };`,
      "react-native/Libraries/Utilities/BackHandler": "export default { addEventListener: () => ({ remove() {} }) };",
      "react-native/Libraries/Linking/Linking": "export default { addEventListener: () => ({ remove() {} }), getInitialURL: () => Promise.resolve(null), openURL: () => Promise.resolve() };",
      "react-native/Libraries/Image/resolveAssetSource": "export default (source) => source ?? null;",
      "react-native/Libraries/Components/Keyboard/Keyboard": "export default { isVisible: () => false, dismiss() {} };",
      "react-native/Libraries/Components/TextInput/TextInputState": "export default { focusInput() {}, blurInput() {}, currentlyFocusedInput: () => null };",
      "react-native/Libraries/NativeComponent/ViewConfig": "export const createViewConfig = (partial) => partial;",
      "react-native/Libraries/Components/View/ViewNativeComponent": "export {};",
      "react-native/Libraries/Text/TextNativeComponent": "export {};",
      "react-native/Libraries/Components/ScrollView/ScrollViewNativeComponent": "export {};",
      "react-native/Libraries/Utilities/Appearance": appearanceStub,
      "react-native/Libraries/ReactNative/I18nManager": "export default { isRTL: false, getConstants: () => ({ isRTL: false }) };",
      "react-native/Libraries/Utilities/PixelRatio": "export default { get: () => 3, roundToNearestPixel: (v) => Math.round(v * 3) / 3 };",
      "react-native/Libraries/Utilities/Dimensions": "export default { get: () => ({ width: 412, height: 915 }), addEventListener: () => ({ remove() {} }) };",
      "expo-modules-core": `export const EventEmitter = class {}; export const requireOptionalNativeModule = (name) => name === "SvelteEngine" ? globalThis.__testSvelteEngine : null;`,
      "react-native": "export const AppRegistry = { registerRunnable() {} };",
      "expo-svelte": "export const Text = null; export const View = null;",
    };

    const entry = `
      import { startSurface, stopSurface, flush } from ${JSON.stringify(src("fabric/host.ts"))};
      import { attachStateStyles } from ${JSON.stringify(src("classes.ts"))};
      import renderer, { NativeNode } from ${JSON.stringify(src("renderer.ts"))};
      export { startSurface, stopSurface, flush, attachStateStyles, NativeNode, renderer };
    `;

    const built = await bundle({ entry, stubs, viewConfigs: "real" });
    const mod = await evaluate<{
      startSurface: (rootTag: number, app: unknown, props?: Record<string, unknown>) => unknown;
      stopSurface: (rootTag: number) => void;
      flush: () => void;
      attachStateStyles: (style: object, map: Record<string, Record<string, unknown>>) => void;
      NativeNode: new (kind: "element" | "text", name: string) => TestNode;
      renderer: { insert: (parent: TestNode | null, child: TestNode, anchor: TestNode | null) => void; remove: (child: TestNode) => void };
    }>(built.code);

    const countFabric = () => {
      let clones = 0;
      let completes = 0;
      for (const c of host.calls) {
        if (c.startsWith("clone")) clones++;
        else if (c === "completeRoot") completes++;
      }
      host.calls.length = 0;
      return { clones, completes };
    };

    return { engine, host, mod, installed, countFabric };
  }

  test("zero-clone paint fast path + F_VISUAL_AHEAD shadow-tree sync across child clones and layout commits", async () => {
    const { engine, host, mod, installed, countFabric } = await mountWithEngine();
    try {
      const rows: TestNode[] = [];
      let container!: TestNode;
      mod.startSurface(1, (anchor: TestNode) => {
        container = new mod.NativeNode("element", "native-view");
        mod.renderer.insert(anchor.parent, container, anchor);
        for (let i = 0; i < 40; i++) {
          const row = new mod.NativeNode("element", "native-view");
          row.setProp("style", { backgroundColor: "#ffffff", opacity: 1, borderRadius: 8, borderWidth: 1, borderColor: "#d4d4d8", height: 48 });
          mod.renderer.insert(container, row, null);
          rows.push(row);
        }
      }, {});
      mod.flush();
      countFabric();

      // 1. Paint-only update across all 40 rows -> 0 Fabric clones, 0 completeRoot!
      for (let i = 0; i < 40; i++) {
        rows[i].setProp("style", { backgroundColor: "#dbeafe", opacity: 0.85, borderRadius: 12, borderWidth: 1, borderColor: "#2563eb", height: 48 });
      }
      mod.flush();
      const paintCalls = countFabric();
      expect(paintCalls.clones).toBe(0);
      expect(paintCalls.completes).toBe(0);
      expect(engine.visualBatches).toBe(1);
      expect(engine.visualViews).toBe(40);
      expect(engine.orderingViolations).toEqual([]);

      const row0Tag = host.nodes(1).find((n) => n.target === rows[0])!.tag;
      expect(engine.views.get(row0Tag)!.drawn.bg).toBe(0xffdbeafe | 0);
      expect(engine.views.get(row0Tag)!.drawn.opacity).toBeCloseTo(0.85, 5);
      expect(engine.views.get(row0Tag)!.drawn.radii).toEqual([12, 12, 12, 12]);
      expect(engine.views.get(row0Tag)!.drawn.borderColor).toBe(0xff2563eb | 0);

      // 2. Child-only mutation on row[0] (`F_CHILDREN_DIRTY` with `propsDirty=false`): Fabric clones children without props; MUST NOT clobber `#dbeafe` or forget `F_VISUAL_AHEAD`!
      const badge = new mod.NativeNode("element", "native-view");
      badge.setProp("style", { width: 8, height: 8 });
      mod.renderer.insert(rows[0], badge, null);
      mod.flush();
      expect(engine.views.get(row0Tag)!.drawn.bg).toBe(0xffdbeafe | 0);
      countFabric();

      // 3. Layout change on row[0] (`height: 64`) keeping `bg: "#dbeafe"`: Fabric `cloneNodeWithNewProps` MUST include `backgroundColor: #dbeafe` so Fabric doesn't revert to `#ffffff`!
      rows[0].setProp("style", { backgroundColor: "#dbeafe", opacity: 0.85, borderRadius: 12, borderWidth: 1, borderColor: "#2563eb", height: 64 });
      mod.flush();
      const layoutCalls = countFabric();
      expect(layoutCalls.completes).toBe(1);
      expect(engine.views.get(row0Tag)!.drawn.bg).toBe(0xffdbeafe | 0);
      expect(engine.views.get(row0Tag)!.drawn.height).toBe(64);
      expect(engine.views.get(row0Tag)!.drawn.borderColor).toBe(0xff2563eb | 0);
      expect(engine.orderingViolations).toEqual([]);
    } finally {
      mod.stopSurface(1);
      installed.restore();
    }
  });

  test("frame-0 native active/focus offload, ordering after mount, HTML inheritance & decorative div guards, and mid-press ownership flip", async () => {
    const { engine, host, mod, installed, countFabric } = await mountWithEngine();
    try {
      let btn!: TestNode;
      let inp!: TestNode;
      let decorativeDiv!: TestNode;
      let htmlTextBtn!: TestNode;
      let pressCount = 0;
      let focusCount = 0;

      const btnBase = { backgroundColor: "#ffffff", opacity: 1, borderRadius: 12, padding: 12 };
      mod.attachStateStyles(btnBase, {
        active: { backgroundColor: "#e2e8f0", opacity: 0.75, borderRadius: 12, padding: 12, transform: [{ scale: 0.96 }] },
        disabled: { backgroundColor: "#f1f5f9", opacity: 0.4, borderRadius: 12, padding: 12 },
      });

      const inpBase = { backgroundColor: "#ffffff", borderWidth: 1, borderColor: "#d4d4d8", color: "#111827" };
      mod.attachStateStyles(inpBase, {
        focus: { backgroundColor: "#ffffff", borderWidth: 1, borderColor: "#2563eb", color: "#0f172a" },
      });

      const decoBase = { backgroundColor: "#ffffff", opacity: 1 };
      mod.attachStateStyles(decoBase, {
        active: { backgroundColor: "#000000", opacity: 0.5 },
      });

      // HTML `<button>` whose `active:` changes inherited text colour (`color` on RCTView -> inherited by child text run): MUST stay on Fabric!
      const htmlBtnBase = { backgroundColor: "#ffffff", color: "#000000" };
      mod.attachStateStyles(htmlBtnBase, {
        active: { backgroundColor: "#111827", color: "#ffffff" },
      });

      mod.startSurface(1, (anchor: TestNode) => {
        const root = new mod.NativeNode("element", "native-view");
        mod.renderer.insert(anchor.parent, root, anchor);

        btn = new mod.NativeNode("element", "native-pressable");
        btn.setProp("style", btnBase);
        btn.setProp("minPressDuration", 0);
        btn.setProp("onPress", () => { pressCount++; });
        mod.renderer.insert(root, btn, null);

        inp = new mod.NativeNode("element", "native-input");
        inp.setProp("style", inpBase);
        inp.setProp("onFocus", () => { focusCount++; });
        mod.renderer.insert(root, inp, null);

        decorativeDiv = new mod.NativeNode("element", "native-view");
        decorativeDiv.setProp("style", decoBase);
        mod.renderer.insert(root, decorativeDiv, null);

        htmlTextBtn = new mod.NativeNode("element", "native-pressable");
        htmlTextBtn.setProp("nativeHtml", true);
        htmlTextBtn.setProp("style", htmlBtnBase);
        mod.renderer.insert(root, htmlTextBtn, null);
      }, {});
      mod.flush();
      countFabric();

      // Strict ordering: every `setInteractiveState` ran AFTER `completeRoot` (`OP_CREATE`).
      expect(engine.orderingViolations).toEqual([]);
      const btnTag = host.nodes(1).find((n) => n.target === btn)!.tag;
      const inpTag = host.nodes(1).find((n) => n.target === inp)!.tag;
      const decoTag = host.nodes(1).find((n) => n.target === decorativeDiv)!.tag;
      const htmlTag = host.nodes(1).find((n) => n.target === htmlTextBtn)!.tag;

      expect(engine.views.get(btnTag)!.active).not.toBeNull();
      expect(engine.views.get(inpTag)!.focus).not.toBeNull();
      // Decorative div & HTML text-inheriting button MUST NOT offload!
      expect(engine.views.get(decoTag)!.active).toBeNull();
      expect(engine.views.get(htmlTag)!.active).toBeNull();

      // Frame-0 native press & focus: 0 Fabric clones, 0 completeRoot, yet UI-thread drawn state updates AND JS callbacks fire!
      const sendTouch = touchSender(host.emit);
      engine.uiPress(btnTag, true);
      expect(engine.views.get(btnTag)!.drawn.bg).toBe(0xffe2e8f0 | 0);
      expect(engine.views.get(btnTag)!.drawn.opacity).toBeCloseTo(0.75, 5);
      expect(engine.views.get(btnTag)!.drawn.sx).toBeCloseTo(0.96, 4);

      sendTouch(btn, "topTouchStart", 10, 10);
      mod.flush();
      engine.uiPress(btnTag, false);
      sendTouch(btn, "topTouchEnd", 10, 10);
      mod.flush();
      expect(pressCount).toBe(1);
      expect(engine.views.get(btnTag)!.drawn.bg).toBe(0xffffffff | 0);

      engine.uiFocus(inpTag, true);
      expect(engine.views.get(inpTag)!.drawn.borderColor).toBe(0xff2563eb | 0);
      host.emit(inp, "topFocus", {});
      mod.flush();
      expect(focusCount).toBe(1);
      engine.uiFocus(inpTag, false);
      host.emit(inp, "topBlur", {});
      mod.flush();
      expect(engine.views.get(inpTag)!.drawn.borderColor).toBe(0xffd4d4d8 | 0);

      const stateCalls = countFabric();
      expect(stateCalls.clones).toBe(0);
      expect(stateCalls.completes).toBe(0);

      // Mid-press ownership flip: press down, then switch btn's `active:` to layout-changing `padding: 24`.
      engine.uiPress(btnTag, true);
      sendTouch(btn, "topTouchStart", 10, 10);
      const layoutBtnBase = { backgroundColor: "#ffffff", opacity: 1, borderRadius: 12, padding: 12 };
      mod.attachStateStyles(layoutBtnBase, {
        active: { backgroundColor: "#fef08a", opacity: 1, borderRadius: 12, padding: 24 },
      });
      btn.setProp("style", layoutBtnBase);
      mod.flush();
      // Native active was cleared and Fabric immediately committed the layout-changing `padding: 24` active style!
      expect(engine.views.get(btnTag)!.active).toBeNull();
      expect(engine.views.get(btnTag)!.drawn.padding).toBe(24);
      expect(engine.views.get(btnTag)!.drawn.bg).toBe(0xfffef08a | 0);

      // Release restores idle padding 12 via Fabric.
      sendTouch(btn, "topTouchEnd", 10, 10);
      mod.flush();
      expect(engine.views.get(btnTag)!.drawn.padding).toBe(12);
      expect(engine.views.get(btnTag)!.drawn.bg).toBe(0xffffffff | 0);

      // Re-attach pure-visual active, press down, then disable mid-press -> clears press & applies disabled style.
      btn.setProp("style", btnBase);
      mod.flush();
      expect(engine.views.get(btnTag)!.active).not.toBeNull();
      engine.uiPress(btnTag, true);
      sendTouch(btn, "topTouchStart", 10, 10);
      btn.setProp("disabled", true);
      mod.flush();
      expect(engine.views.get(btnTag)!.disabled).toBe(true);
      expect(engine.views.get(btnTag)!.drawn.bg).toBe(0xfff1f5f9 | 0);
      expect(engine.views.get(btnTag)!.drawn.opacity).toBeCloseTo(0.4, 5);
    } finally {
      mod.stopSurface(1);
      installed.restore();
    }
  });

  test("2,000-step seeded adversarial DST (20 seeds x 100 steps) matches stateless visual oracle at every step", async () => {
    const { engine, host, mod, installed } = await mountWithEngine();
    try {
      const palette = ["#ffffff", "#f8fafc", "#dbeafe", "#111827", "#2563eb", "#ef4444", "#fef3c7"];
      const argbOf: Record<string, number> = {
        "#ffffff": 0xffffffff | 0,
        "#f8fafc": 0xfff8fafc | 0,
        "#dbeafe": 0xffdbeafe | 0,
        "#111827": 0xff111827 | 0,
        "#2563eb": 0xff2563eb | 0,
        "#ef4444": 0xffef4444 | 0,
        "#fef3c7": 0xfffef3c7 | 0,
      };
      const sendTouch = touchSender(host.emit);

      for (let seed = 1; seed <= 20; seed++) {
        const rng = random(seed * 7919);
        const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)]!;

        let btn!: TestNode;
        let inp!: TestNode;
        const btnState = {
          bg: "#ffffff",
          opacity: 1,
          padding: 12,
          activeBg: "#dbeafe",
          activeOpacity: 0.75,
          activePadding: 12, // when !== padding -> layout-changing!
          disabledBg: "#f8fafc",
          disabled: false,
          pressed: false,
        };
        const inpState = {
          bg: "#ffffff",
          borderColor: "#111827",
          focusBorderColor: "#2563eb",
          focusPadding: 8,
          padding: 8,
          focused: false,
          disabled: false,
        };

        const buildBtnStyle = () => {
          const base = { backgroundColor: btnState.bg, opacity: btnState.opacity, padding: btnState.padding, borderRadius: 8 };
          mod.attachStateStyles(base, {
            active: { backgroundColor: btnState.activeBg, opacity: btnState.activeOpacity, padding: btnState.activePadding, borderRadius: 8 },
            disabled: { backgroundColor: btnState.disabledBg, opacity: 0.5, padding: btnState.padding, borderRadius: 8 },
          });
          return base;
        };
        const buildInpStyle = () => {
          const base = { backgroundColor: inpState.bg, borderWidth: 1, borderColor: inpState.borderColor, padding: inpState.padding };
          mod.attachStateStyles(base, {
            focus: { backgroundColor: inpState.bg, borderWidth: 1, borderColor: inpState.focusBorderColor, padding: inpState.focusPadding },
          });
          return base;
        };

        mod.startSurface(seed, (anchor: TestNode) => {
          const box = new mod.NativeNode("element", "native-view");
          mod.renderer.insert(anchor.parent, box, anchor);
          btn = new mod.NativeNode("element", "native-pressable");
          btn.setProp("style", buildBtnStyle());
          btn.setProp("minPressDuration", 0);
          btn.setProp("onPress", () => {});
          mod.renderer.insert(box, btn, null);

          inp = new mod.NativeNode("element", "native-input");
          inp.setProp("style", buildInpStyle());
          mod.renderer.insert(box, inp, null);
        }, {});
        mod.flush();

        const btnTag = host.nodes(seed).find((n) => n.target === btn)!.tag;
        const inpTag = host.nodes(seed).find((n) => n.target === inp)!.tag;

        for (let step = 0; step < 100; step++) {
          const action = Math.floor(rng() * 9);
          switch (action) {
            case 0: // Paint-only base update on button
              btnState.bg = pick(palette);
              btnState.opacity = pick([0.6, 0.85, 1]);
              btn.setProp("style", buildBtnStyle());
              break;
            case 1: // Layout update on button (padding)
              btnState.padding = pick([8, 12, 16]);
              if (rng() < 0.7) btnState.activePadding = btnState.padding; // mostly visual-only active
              btn.setProp("style", buildBtnStyle());
              break;
            case 2: // Switch active between visual-only and layout-changing
              btnState.activeBg = pick(palette);
              btnState.activeOpacity = pick([0.5, 0.75, 1]);
              btnState.activePadding = rng() < 0.5 ? btnState.padding : btnState.padding + 6;
              btn.setProp("style", buildBtnStyle());
              break;
            case 3: // Press down / up
              if (!btnState.pressed) {
                if (!btnState.disabled) {
                  btnState.pressed = true;
                  engine.uiPress(btnTag, true);
                  sendTouch(btn, "topTouchStart", 10, 10);
                }
              } else {
                btnState.pressed = false;
                engine.uiPress(btnTag, false);
                sendTouch(btn, "topTouchEnd", 10, 10);
              }
              break;
            case 4: // Scroll cancel touch
              if (btnState.pressed) {
                btnState.pressed = false;
                engine.uiPress(btnTag, false);
                sendTouch(btn, "topTouchCancel", 10, 10);
              }
              break;
            case 5: // Disable / enable button
              btnState.disabled = !btnState.disabled;
              if (btnState.disabled) btnState.pressed = false;
              btn.setProp("disabled", btnState.disabled);
              break;
            case 6: // Paint-only / layout update on input
              inpState.bg = pick(palette);
              inpState.borderColor = pick(palette);
              inpState.focusBorderColor = pick(palette);
              inpState.focusPadding = rng() < 0.75 ? inpState.padding : inpState.padding + 4;
              inp.setProp("style", buildInpStyle());
              break;
            case 7: // Focus / blur input
              inpState.focused = !inpState.focused;
              engine.uiFocus(inpTag, inpState.focused);
              host.emit(inp, inpState.focused ? "topFocus" : "topBlur", {});
              break;
            case 8: { // Add/remove child inside button (`F_CHILDREN_DIRTY` while possibly `F_VISUAL_AHEAD`)
              if (btn.firstChild) mod.renderer.remove(btn.firstChild);
              else {
                const dot = new mod.NativeNode("element", "native-view");
                dot.setProp("style", { width: 4, height: 4 });
                mod.renderer.insert(btn, dot, null);
              }
              break;
            }
          }
          mod.flush();

          // Stateless oracle check for button & input!
          const expBtnBg = btnState.disabled ? argbOf[btnState.disabledBg]! : btnState.pressed ? argbOf[btnState.activeBg]! : argbOf[btnState.bg]!;
          const expBtnOp = btnState.disabled ? 0.5 : btnState.pressed ? btnState.activeOpacity : btnState.opacity;
          const expBtnPad = btnState.disabled ? btnState.padding : btnState.pressed ? btnState.activePadding : btnState.padding;

          const actualBtn = engine.views.get(btnTag)!.drawn;
          expect(actualBtn.bg, `seed=${seed} step=${step} btn.bg`).toBe(expBtnBg);
          expect(actualBtn.opacity, `seed=${seed} step=${step} btn.opacity`).toBeCloseTo(expBtnOp, 5);
          expect(actualBtn.padding, `seed=${seed} step=${step} btn.padding`).toBe(expBtnPad);

          const expInpBorder = inpState.focused ? argbOf[inpState.focusBorderColor]! : argbOf[inpState.borderColor]!;
          const expInpPad = inpState.focused ? inpState.focusPadding : inpState.padding;
          const actualInp = engine.views.get(inpTag)!.drawn;
          expect(actualInp.bg, `seed=${seed} step=${step} inp.bg`).toBe(argbOf[inpState.bg]!);
          expect(actualInp.borderColor, `seed=${seed} step=${step} inp.borderColor`).toBe(expInpBorder);
          expect(actualInp.padding, `seed=${seed} step=${step} inp.padding`).toBe(expInpPad);
        }

        mod.stopSurface(seed);
      }
      expect(engine.orderingViolations).toEqual([]);
    } finally {
      installed.restore();
    }
  });
});
