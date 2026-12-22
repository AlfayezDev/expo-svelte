import { describe, expect, test } from "bun:test";
import {
  CmdOp,
  CoreStatus,
  DirectHost,
  StylePropId,
  createDefaultDirectHostContext,
  type GlobalDirectEngineJsi,
} from "../../../src/direct/index.ts";
import renderer, { NativeNode } from "../../../src/renderer.ts";
import { createDirectRuntime } from "../../../src/runtime/direct-runtime.ts";

/**
 * Phase 4 Mutant M27 Gate:
 * Exercises 10,000 mount/unmount churn cycles against the unified slot-indexed `SlotRecord[]`
 * arena (`DirectHost`) + `RuntimeSlotState[]` arena (`createDirectRuntime`) with refs,
 * press handlers, focus/blur, and implicit text runs.
 */

function createLoopbackJsi(): GlobalDirectEngineJsi {
  const liveTags = new Set<number>();
  const pendingReclaim: number[] = [];
  return {
    loadStyleAtomPool: () => CoreStatus.Ok,
    submitBatch: (cmds) => {
      let i = 0;
      while (i < cmds.length) {
        const op = cmds[i++]!;
        if (op === CmdOp.CreateSurface || op === CmdOp.SetSurfaceConfig) {
          i += 6;
        } else if (op === CmdOp.DestroySurface) {
          i += 1;
          for (const t of liveTags) pendingReclaim.push((t >>> 1) & 0xffff);
          liveTags.clear();
        } else if (op === CmdOp.CreateNode) {
          const tag = cmds[i + 1]!;
          liveTags.add(tag);
          i += 4;
        } else if (op === CmdOp.DeleteNode) {
          const tag = cmds[i]!;
          liveTags.delete(tag);
          pendingReclaim.push((tag >>> 1) & 0xffff);
          i += 2;
        } else if (op === CmdOp.SetChildren) {
          const count = cmds[i + 1]!;
          i += 2 + count;
        } else if (op === CmdOp.ApplyAtom) {
          i += 2;
        } else if (op === CmdOp.SetProp) {
          const propId = cmds[i + 1]!;
          i += 2;
          if (propId === StylePropId.Padding || propId === StylePropId.Margin || propId === StylePropId.Position) {
            i += 3;
          } else if (propId === StylePropId.ViewFlags || propId === StylePropId.BackgroundColor) {
            i += 1;
          } else {
            break;
          }
        } else if (op === CmdOp.SetTextFragments) {
          const count = cmds[i + 11]!;
          i += 12;
          for (let f = 0; f < count; f++) {
            const flags = cmds[i + 10]!;
            i += 14 + ((flags & (1 << 30)) !== 0 ? 7 : 0);
          }
        } else if (op === CmdOp.ReclaimSlots) {
          const count = cmds[i]!;
          i += 1 + count;
        } else if (op === CmdOp.Commit) {
          i += 3;
        } else {
          break;
        }
      }
      const reclaimedSlots = pendingReclaim.splice(0, pendingReclaim.length);
      return { status: CoreStatus.Ok, opCount: cmds.length, reclaimedSlots };
    },
    getBoundingClientRect: () => ({ x: 0, y: 0, width: 100, height: 40 }),
    getLayoutFrame: () => ({ x: 0, y: 0, width: 100, height: 40 }),
    drainEvents: () => [],
  };
}

describe("Unified JS SlotRecord[] arena lifecycle (10,000-cycle churn + Mutant M27)", () => {
  test("10,000 mount/unmount cycles leave 0 leaked SlotRecords, 0 RuntimeSlotStates, and 0 dangling refs", () => {
    const jsi = createLoopbackJsi();
    const rt = createDirectRuntime({ jsi });
    const root = new NativeNode("fragment");
    root.surfaceRoot = true;
    rt.host.startSurface(1, root, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });
    rt.flush();

    let refAttach = 0;
    let refDetach = 0;
    const refCb = (h: unknown) => {
      if (h !== null) refAttach++;
      else refDetach++;
    };

    for (let i = 0; i < 10_000; i++) {
      const card = renderer.createElement("native-view");
      card.setProp("nativeProps", {
        ref: refCb,
        onPress: () => {},
        style: { padding: 8 },
      });
      const text = renderer.createText(`row-${i}`);
      renderer.insert(card, text, null);
      renderer.insert(root, card, null);
      rt.host.onInvalidate(root, "children");
      rt.flush();

      const tag = rt.host.tagOf(card);
      expect(tag).not.toBeNull();
      if (tag !== null && (i & 31) === 0) {
        rt.handleDirectEvent(tag, "focus", {});
        rt.handleDirectEvent(tag, "blur", {});
      }

      renderer.remove(card);
      rt.host.onUnlink(card);
      rt.flush();
    }

    // Tear down surface root too and verify every single slot & runtime entry returned to 0.
    rt.host.stopSurface(1);
    rt.dispose();

    const audit = rt.host.auditSlotArena();
    expect(refAttach).toBe(10_000);
    expect(refDetach).toBe(10_000);
    expect(audit.liveRecords).toBe(0);
    expect(audit.liveImplicit).toBe(0);
    expect(audit.nonNullSlots).toBe(0);
    expect(rt.stats().liveRuntimeSlots).toBe(0);
    expect(rt.stats().activeSlots).toBe(0);
    expect(rt.stats().waiting).toBe(0);
  });

  test("Mutant M27 (skipping slotRecords[s] clear on release) is caught deterministically", () => {
    const jsi = createLoopbackJsi();
    const ctx = createDefaultDirectHostContext(jsi, null);
    const host = new DirectHost(ctx);
    host.setDstMutant(27);

    const root = new NativeNode("fragment");
    root.surfaceRoot = true;
    host.startSurface(1, root, { widthDp: 390, heightDp: 844, density: 2, fontScale: 1, rtl: false });
    host.flushAll();

    const child = renderer.createElement("native-view");
    renderer.insert(root, child, null);
    host.onInvalidate(root, "children");
    host.flushAll();

    renderer.remove(child);
    host.onUnlink(child);
    host.flushAll();
    host.stopSurface(1);

    const audit = host.auditSlotArena();
    // Mutant M27 left detached NodeRecords pinned in `slotRecords[]`!
    expect(audit.nonNullSlots).toBeGreaterThan(0);
  });
});
