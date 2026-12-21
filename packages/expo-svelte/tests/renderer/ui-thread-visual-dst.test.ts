import { describe, expect, test } from "bun:test";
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
} from "../../src/runtime/visual-wire.ts";
import { parseColorArgb } from "../../src/runtime/color-parse.ts";

/**
 * UI-thread visual wire encoder (`src/runtime/visual-wire.ts`) & 2D affine decomposition tests.
 * Used by `ui-state.ts` (`uiState`, `use:uiDrive`) to flush packed Int32 visual deltas cleanly.
 */

type DeltaFields = Partial<{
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
}>;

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

describe("visual-wire.ts encoder & 2D affine decomposition", () => {
  test("encodes all 7 visual record types and rejects layout/3D/shear/per-side props fail-closed", () => {
    const before = {
      backgroundColor: parseColorArgb("#ffffff") | 0,
      opacity: 1,
      borderRadius: 4,
      borderColor: parseColorArgb("#000000") | 0,
      color: parseColorArgb("#000000") | 0,
    };
    const after = {
      backgroundColor: parseColorArgb("#2563eb") | 0,
      opacity: 0.75,
      borderTopLeftRadius: 8,
      borderTopRightRadius: 12,
      borderBottomRightRadius: 16,
      borderBottomLeftRadius: 20,
      borderColor: parseColorArgb("#ef4444") | 0,
      transform: [{ translateX: 10 }, { translateY: -4 }, { scale: 0.95 }, { rotate: "15deg" }],
      zIndex: 3,
      elevation: 6,
      color: parseColorArgb("#111827") | 0,
    };
    const buf = new Int32Array(MAX_VIEW_INTS);
    const enc = encodeVisualRecords(after, before, after, "AndroidTextInput", buf, 1);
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
    expect(encodeVisualRecords({ opacity: 0.5, padding: 12 }, { opacity: 1, padding: 8 }, { opacity: 0.5, padding: 12 }, "RCTView", buf, 0)).toBeNull();

    // Per-side border colour present -> rejected.
    expect(encodeVisualRecords({ borderColor: 0xff333333 | 0 }, { borderTopColor: 0xff111111 | 0, borderColor: 0xff222222 | 0 }, { borderTopColor: 0xff111111 | 0, borderColor: 0xff333333 | 0 }, "RCTView", buf, 0)).toBeNull();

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
  });

  test("VisualBatchWriter auto-chunks batches exceeding 4096 ints without losing views", () => {
    const writer = new VisualBatchWriter();
    const chunks: Array<{ views: number; count: number }> = [];
    const sink = (buf: Int32Array, count: number) => {
      expect(count).toBeLessThanOrEqual(VISUAL_BUFFER_INTS);
      chunks.push({ views: buf[0]!, count });
    };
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
