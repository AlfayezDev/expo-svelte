import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertInvariant,
  CoverageLedger,
  emitRegressionTest,
  NativeBus,
  readReproCapsule,
  runSeed,
  shrinkTrace,
  SimClock,
  SimFS,
  SimRng,
  SimStorage,
  stateDigest,
  verifyDeterminism,
  writeReproCapsule,
  type DstDomain,
} from "./kernel/index.ts";

describe("DST Kernel — all 6 deterministic boundaries", () => {
  test("Boundary 2 (SimRng): bit-exact 64-bit replay and independent named forks", () => {
    const a = new SimRng("0xdead_beef_cafe_1234");
    const b = new SimRng("0xdead_beef_cafe_1234");
    for (let i = 0; i < 64; i++) {
      expect(a.nextU64()).toBe(b.nextU64());
    }
    const fa1 = a.fork("bus");
    const fb1 = b.fork("bus");
    const fa2 = a.fork("ops");
    expect(fa1.nextU64()).toBe(fb1.nextU64());
    expect(fa1.nextU64()).not.toBe(fa2.nextU64());
  });

  test("Boundary 1 (SimClock): deterministic priority-queue timers, intervals, rAF and scoped globals", () => {
    const clock = new SimClock({ refreshHz: 60 });
    const guard = clock.installGlobals(new SimRng(42));
    try {
      const order: string[] = [];
      setTimeout(() => order.push("t50"), 50);
      setTimeout(() => order.push("t10-a"), 10);
      setTimeout(() => order.push("t10-b"), 10);
      const cancelled = setTimeout(() => order.push("never"), 20);
      clearTimeout(cancelled);
      requestAnimationFrame(() => order.push("raf1"));

      clock.advanceBy(60);
      expect(order).toEqual(["t10-a", "t10-b", "raf1", "t50"]);
      expect(performance.now()).toBe(60);
      expect(clock.pendingCount).toBe(0);

      // Clock skew moves epochNow without regressing monotonic uptime.
      const epochBefore = Date.now();
      clock.skewWallClock(-10_000);
      expect(Date.now()).toBe(epochBefore - 10_000);
      expect(performance.now()).toBe(60);
    } finally {
      guard.restore();
    }
  });

  test("Boundary 3 (NativeBus): causal lanes strictly preserve FIFO under chaos while non-causal lanes inject drops/reordering", () => {
    const clock = new SimClock();
    const bus = new NativeBus(clock, new SimRng(77), "chaos");
    const causalDelivered: number[] = [];
    let droppableDelivered = 0;

    for (let i = 0; i < 40; i++) {
      bus.send("js", "ui", `op-${i}`, () => causalDelivered.push(i), { causalKey: "transaction-order" });
      bus.send("ui", "js", `ev-${i}`, () => { droppableDelivered++; }, { droppable: true });
    }
    clock.advanceBy(10_000);

    expect(causalDelivered).toEqual(Array.from({ length: 40 }, (_, i) => i));
    expect(bus.stats.dropped).toBeGreaterThan(0);
    expect(droppableDelivered + bus.stats.dropped).toBe(40);
  });

  test("Boundary 4 (SimStorage & SimFS): crash drops un-fsynced writes while atomicWriteText survives power loss cleanly", () => {
    const storage = new SimStorage(2);
    storage.setItem("a", "1");
    storage.setItem("b", "2");
    expect(() => storage.setItem("c", "3")).toThrow(/QuotaExceededError/);

    const fs = new SimFS();
    fs.writeText("/index.json", '{"v":1}', { fsync: true });
    fs.writeText("/dirty.txt", "lost-on-crash", { fsync: false });
    // Power loss before rename keeps old durable `/index.json` intact!
    expect(fs.atomicWriteText("/index.json", '{"v":2}', true)).toBe(false);
    expect(fs.readText("/index.json")).toBe('{"v":1}');
    expect(fs.exists("/dirty.txt")).toBe(false);

    // Completed atomic write survives crash.
    expect(fs.atomicWriteText("/index.json", '{"v":2}', false)).toBe(true);
    fs.crash();
    expect(fs.readText("/index.json")).toBe('{"v":2}');
  });

  test("Boundary 6 (VOPR): canonical stateDigest, CoverageLedger, ddmin shrinkTrace, and repro capsule round-trip", async () => {
    // Key order independence in stateDigest.
    expect(stateDigest({ b: 2, a: [1, -0, Number.NaN] })).toBe(stateDigest({ a: [1, 0, Number.NaN], b: 2 }));

    const ledger = new CoverageLedger(["alpha", "beta"]);
    ledger.hit("alpha");
    expect(ledger.missing()).toEqual(["beta"]);
    ledger.hit("beta");
    expect(ledger.missing()).toEqual([]);

    // Toy domain that fails only when two specific ops ("arm" then "boom") occur in order.
    type ToyOp = { kind: "noop" | "arm" | "boom" };
    const toyDomain: DstDomain<ToyOp> = {
      name: "toy-shrink",
      description: "Verifies ddmin minimizer shrinks 40-op trace down to 2 ops",
      requiredCoverage: [],
      mutations: ["fail-on-arm-boom"],
      createSession({ rng, mutation }) {
        let armed = false;
        let failed = false;
        return {
          nextOp: () => ({ kind: rng.pick(["noop", "noop", "arm", "boom"] as const) }),
          apply(op) {
            if (op.kind === "arm") armed = true;
            if (op.kind === "boom" && armed && mutation === "fail-on-arm-boom") failed = true;
          },
          checkInvariants() {
            assertInvariant(!failed, "arm->boom triggered");
          },
          snapshot: () => ({ armed }),
        };
      },
    };

    const det = await verifyDeterminism(toyDomain, { seed: 9, ticks: 30 });
    expect(det.ok).toBe(true);

    const longTrace: ToyOp[] = [
      ...Array.from({ length: 12 }, () => ({ kind: "noop" as const })),
      { kind: "arm" },
      ...Array.from({ length: 15 }, () => ({ kind: "noop" as const })),
      { kind: "boom" },
      ...Array.from({ length: 10 }, () => ({ kind: "noop" as const })),
    ];
    const shrunk = await shrinkTrace(toyDomain, { seed: 9, faults: "normal", mutation: "fail-on-arm-boom", ops: longTrace });
    expect(shrunk.minimizedOps).toEqual([{ kind: "arm" }, { kind: "boom" }]);

    // Repro capsule write + read + replay + regression test codegen.
    const tmpDir = mkdtempSync(join(tmpdir(), "expo-svelte-dst-repro-"));
    const capsulePath = writeReproCapsule(tmpDir, {
      schema: 1,
      domain: toyDomain.name,
      seed: "0x9",
      faults: "normal",
      mutation: "fail-on-arm-boom",
      failedTick: 2,
      error: shrunk.error,
      ops: shrunk.minimizedOps,
    });
    const loaded = readReproCapsule(capsulePath);
    const replay = await runSeed(toyDomain, {
      seed: loaded.seed,
      faults: loaded.faults,
      mutation: loaded.mutation,
      ticks: loaded.ops.length,
      ops: loaded.ops,
    });
    expect(replay.ok).toBe(false);
    expect(emitRegressionTest(loaded)).toContain('getDomain("toy-shrink")');
  });
});
