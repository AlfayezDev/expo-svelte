/**
 * Boundary 6 — VOPR Verification Kernel (`vopr.ts`).
 *
 * Provides the universal TigerBeetle/FoundationDB DST runtime primitives:
 * - `stateDigest(value)`: canonical 64-bit FNV-1a digest over arbitrary structured state
 *   (sorted keys, NaN/signed-zero normalized) proving bit-exact replay determinism.
 * - `CoverageLedger`: tracks `sometimes(cell)` assertions across a swarm so silent dead code
 *   or unexercised fault branches fail loudly.
 * - `DstDomain`: standard contract every `expo-svelte` subsystem domain implements.
 * - `runSeed()`, `runSwarm()`, `verifyDeterminism()`: deterministic execution & 2× replay check.
 * - `shrinkTrace()`: automatic delta-debugging minimizer reducing failing op traces to minimal repros.
 * - Repro Capsules: freeze-on-assert JSON capsules saved to `tests/dst/.repros/` with `<50 ms`
 *   replay (`--repro`) and pinned test codegen (`--emit-test`).
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { FaultProfileName } from "./bus.ts";
import { formatSeed, fnv1a64String, normalizeSeed, SimRng } from "./rng.ts";

const MASK64 = 0xffff_ffff_ffff_ffffn;
const FNV_OFFSET_64 = 0xcbf2_9ce4_8422_2325n;
const FNV_PRIME_64 = 0x0000_0100_0000_01b3n;
const F64_SCRATCH_BUF = new ArrayBuffer(8);
const F64_SCRATCH_VIEW = new DataView(F64_SCRATCH_BUF);

function float64CanonicalBitsHex(n: number): string {
  if (Number.isNaN(n)) return "7ff8000000000000";
  const normalized = Object.is(n, -0) ? 0 : n;
  F64_SCRATCH_VIEW.setFloat64(0, normalized, false);
  return F64_SCRATCH_VIEW.getBigUint64(0, false).toString(16).padStart(16, "0");
}

/** Fail-loud TigerStyle invariant assertion with structured context. */
export function assertInvariant(condition: unknown, message: string, context?: Record<string, unknown>): asserts condition {
  if (!condition) {
    const detail = context ? ` ${JSON.stringify(context)}` : "";
    throw new Error(`DST INVARIANT VIOLATION: ${message}${detail}`);
  }
}

export function assertEq<T>(actual: T, expected: T, message: string, context?: Record<string, unknown>): void {
  if (!Object.is(actual, expected)) {
    throw new Error(
      `DST INVARIANT VIOLATION: ${message} (actual=${JSON.stringify(actual)}, expected=${JSON.stringify(expected)})${context ? ` ${JSON.stringify(context)}` : ""}`,
    );
  }
}

/** Deterministic canonical serialization + FNV-1a 64-bit digest over any JSON-like state tree. */
export function stateDigest(value: unknown): string {
  const hash = hashValue(value, FNV_OFFSET_64);
  return `0x${hash.toString(16).padStart(16, "0")}`;
}

function mixTag(h: bigint, tag: string): bigint {
  return fnv1a64String(tag, h);
}

function hashValue(value: unknown, acc: bigint): bigint {
  let h = acc;
  if (value === null) return mixTag(h, "null;");
  if (value === undefined) return mixTag(h, "undef;");
  const t = typeof value;
  if (t === "boolean") return mixTag(h, value ? "bool:1;" : "bool:0;");
  if (t === "number") {
    const n = value as number;
    // Hash exact IEEE-754 binary64 bits (canonicalizing NaN and -0) so f32/f64 rounding drift is never masked.
    return mixTag(h, `f64:${float64CanonicalBitsHex(n)};`);
  }
  if (t === "bigint") return mixTag(h, `big:${(value as bigint).toString(16)};`);
  if (t === "string") return mixTag(h, `str:${(value as string).length}:${value as string};`);
  if (value instanceof Uint8Array) {
    h = mixTag(h, `u8:${value.byteLength}:`);
    for (let i = 0; i < value.byteLength; i++) {
      h = ((h ^ BigInt(value[i]!)) * FNV_PRIME_64) & MASK64;
    }
    return mixTag(h, ";");
  }
  if (Array.isArray(value)) {
    h = mixTag(h, `arr:${value.length}[`);
    for (let i = 0; i < value.length; i++) h = hashValue(value[i], h);
    return mixTag(h, "]");
  }
  if (value instanceof Map) {
    const entries = [...value.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    h = mixTag(h, `map:${entries.length}{`);
    for (const [k, v] of entries) {
      h = hashValue(k, h);
      h = hashValue(v, h);
    }
    return mixTag(h, "}");
  }
  if (value instanceof Set) {
    const sorted = [...value.values()].sort((a, b) => String(a).localeCompare(String(b)));
    h = mixTag(h, `set:${sorted.length}{`);
    for (const v of sorted) h = hashValue(v, h);
    return mixTag(h, "}");
  }
  if (t === "object") {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).sort();
    h = mixTag(h, `obj:${keys.length}{`);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]!;
      h = mixTag(h, `k:${k}=`);
      h = hashValue(rec[k], h);
    }
    return mixTag(h, "}");
  }
  return mixTag(h, `other:${String(value)};`);
}

/**
 * TigerBeetle-style `sometimes!` coverage ledger.
 * Every domain declares the critical state/fault cells it MUST reach across a swarm;
 * if any required cell has 0 hits, the swarm fails so dead adversaries never hide silently.
 */
export class CoverageLedger {
  private readonly counts = new Map<string, number>();

  constructor(readonly requiredCells: readonly string[] = []) {
    for (const cell of requiredCells) this.counts.set(cell, 0);
  }

  hit(cell: string): void {
    this.counts.set(cell, (this.counts.get(cell) ?? 0) + 1);
  }

  count(cell: string): number {
    return this.counts.get(cell) ?? 0;
  }

  merge(other: CoverageLedger): void {
    for (const [cell, n] of other.counts) {
      this.counts.set(cell, (this.counts.get(cell) ?? 0) + n);
    }
  }

  missing(): string[] {
    const out: string[] = [];
    for (const cell of this.requiredCells) {
      if ((this.counts.get(cell) ?? 0) === 0) out.push(cell);
    }
    return out;
  }

  summary(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const k of [...this.counts.keys()].sort()) out[k] = this.counts.get(k)!;
    return out;
  }
}

export type DstOp = {
  readonly kind: string;
  readonly [key: string]: unknown;
};

export type DstRunOptions = {
  readonly seed: bigint | number | string;
  readonly ticks: number;
  readonly faults?: FaultProfileName;
  /**
   * When `true` (default), enables ALL adversarial ops & strict invariants to hunt real bugs.
   * When `false`, skips only explicitly catalogued unfixed `knownBugs` triggers so CI regression
   * swarms catch newly introduced regressions while `discovered-bugs.test.ts` pins known bugs via `test.failing`.
   */
  readonly hunt?: boolean;
  /** Optional explicit op trace (used by `--repro` and `shrinkTrace` minimizer). */
  readonly ops?: readonly DstOp[];
};

export type DstSession<TOp extends DstOp = DstOp> = {
  /** Generates the next deterministic operation for tick `tick`. */
  nextOp(tick: number): TOp;
  /** Applies `op` to the real production system under test + reference oracle. */
  apply(op: TOp, tick: number): void | Promise<void>;
  /** Verifies all invariants against the synchronous reference oracle after `apply`. */
  checkInvariants(tick: number): void | Promise<void>;
  /** Returns canonical deterministic state for `stateDigest()` verification. */
  snapshot(): unknown;
  /** Optional teardown (restores global clock/native modules cleanly). */
  dispose?(): void | Promise<void>;
};

export type DstDomain<TOp extends DstOp = DstOp> = {
  readonly name: string;
  readonly description: string;
  readonly requiredCoverage: readonly string[];
  /** Catalogued unfixed production bug IDs currently pinned in `discovered-bugs.test.ts`. */
  readonly knownBugs?: readonly string[];
  createSession(params: {
    readonly rng: SimRng;
    readonly faults: FaultProfileName;
    readonly ledger: CoverageLedger;
    readonly hunt: boolean;
  }): DstSession<TOp> | Promise<DstSession<TOp>>;
};

export type SeedRunResult<TOp extends DstOp = DstOp> = {
  readonly domain: string;
  readonly seed: string;
  readonly faults: FaultProfileName;
  readonly ticks: number;
  readonly ok: boolean;
  readonly finalDigest: string;
  readonly traceDigest: string;
  readonly ops: readonly TOp[];
  readonly coverage: Record<string, number>;
  readonly error?: string;
  readonly failedTick?: number;
};

export type ReproCapsule<TOp extends DstOp = DstOp> = {
  readonly schema: 1;
  readonly bugId?: string;
  readonly domain: string;
  readonly seed: string;
  readonly faults: FaultProfileName;
  readonly hunt?: boolean;
  readonly failedTick: number;
  readonly error: string;
  readonly ops: readonly TOp[];
};

/** Executes a single deterministic simulation run (or replays an explicit `ops` trace). */
export async function runSeed<TOp extends DstOp>(
  domain: DstDomain<TOp>,
  options: DstRunOptions,
): Promise<SeedRunResult<TOp>> {
  const seed = normalizeSeed(options.seed);
  const faults: FaultProfileName = options.faults ?? "normal";
  const hunt = options.hunt ?? true;
  const rng = new SimRng(seed);
  const ledger = new CoverageLedger(domain.requiredCoverage);
  const session = await domain.createSession({ rng, faults, ledger, hunt });
  const recordedOps: TOp[] = [];
  const totalTicks = options.ops ? options.ops.length : options.ticks;

  try {
    await session.checkInvariants(0);
    for (let tick = 1; tick <= totalTicks; tick++) {
      const op = options.ops ? options.ops[tick - 1]! : session.nextOp(tick);
      recordedOps.push(op);
      await session.apply(op, tick);
      await session.checkInvariants(tick);
    }
    const finalDigest = stateDigest(session.snapshot());
    const traceDigest = stateDigest(recordedOps);
    return {
      domain: domain.name,
      seed: formatSeed(seed),
      faults,
      ticks: totalTicks,
      ok: true,
      finalDigest,
      traceDigest,
      ops: recordedOps,
      coverage: ledger.summary(),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      domain: domain.name,
      seed: formatSeed(seed),
      faults,
      ticks: recordedOps.length,
      ok: false,
      finalDigest: "0x0000000000000000",
      traceDigest: stateDigest(recordedOps),
      ops: recordedOps,
      coverage: ledger.summary(),
      error: message,
      failedTick: recordedOps.length,
    };
  } finally {
    await session.dispose?.();
  }
}

export type SwarmResult = {
  readonly domain: string;
  readonly seedsRun: number;
  readonly ticksPerSeed: number;
  readonly faults: FaultProfileName;
  readonly ok: boolean;
  readonly missingCoverage: readonly string[];
  readonly coverage: Record<string, number>;
  readonly failure?: SeedRunResult;
};

/** Runs `seeds` consecutive deterministic seeds and verifies required `CoverageLedger` cells. */
export async function runSwarm<TOp extends DstOp>(
  domain: DstDomain<TOp>,
  options: {
    readonly seeds: number;
    readonly ticks: number;
    readonly baseSeed?: bigint | number | string;
    readonly faults?: FaultProfileName;
    readonly requireCoverage?: boolean;
    readonly hunt?: boolean;
  },
): Promise<SwarmResult> {
  const base = normalizeSeed(options.baseSeed ?? 1n);
  const faults: FaultProfileName = options.faults ?? "normal";
  const hunt = options.hunt ?? true;
  const aggregate = new CoverageLedger(domain.requiredCoverage);

  for (let i = 0; i < options.seeds; i++) {
    const seed = (base + BigInt(i)) & MASK64;
    const res = await runSeed(domain, {
      seed,
      ticks: options.ticks,
      faults,
      hunt,
    });
    for (const [k, v] of Object.entries(res.coverage)) {
      for (let c = 0; c < v; c++) aggregate.hit(k);
    }
    if (!res.ok) {
      return {
        domain: domain.name,
        seedsRun: i + 1,
        ticksPerSeed: options.ticks,
        faults,
        ok: false,
        missingCoverage: aggregate.missing(),
        coverage: aggregate.summary(),
        failure: res,
      };
    }
  }

  const missing = aggregate.missing();
  const ok = options.requireCoverage === false ? true : missing.length === 0;
  return {
    domain: domain.name,
    seedsRun: options.seeds,
    ticksPerSeed: options.ticks,
    faults,
    ok,
    missingCoverage: missing,
    coverage: aggregate.summary(),
  };
}

/** Proves bit-exact simulation determinism by replaying the exact seed twice and comparing digests. */
export async function verifyDeterminism<TOp extends DstOp>(
  domain: DstDomain<TOp>,
  options: DstRunOptions,
): Promise<{ readonly ok: boolean; readonly digestA: string; readonly digestB: string; readonly traceA: string; readonly traceB: string }> {
  const a = await runSeed(domain, options);
  const b = await runSeed(domain, options);
  const ok = a.ok && b.ok && a.finalDigest === b.finalDigest && a.traceDigest === b.traceDigest;
  return { ok, digestA: a.finalDigest, digestB: b.finalDigest, traceA: a.traceDigest, traceB: b.traceDigest };
}

/**
 * Delta-debugging trace minimizer (ddmin): shrinks a failing op sequence to a minimal failing
 * subsequence while preserving the original seed and fault profile.
 */
export async function shrinkTrace<TOp extends DstOp>(
  domain: DstDomain<TOp>,
  failure: {
    readonly seed: bigint | number | string;
    readonly faults: FaultProfileName;
    readonly hunt?: boolean;
    readonly ops: readonly TOp[];
  },
  maxRounds = 64,
): Promise<{ readonly originalLen: number; readonly minimizedOps: readonly TOp[]; readonly error: string }> {
  let current = failure.ops.slice();
  let lastError = "";

  const fails = async (candidate: readonly TOp[]): Promise<boolean> => {
    const res = await runSeed(domain, {
      seed: failure.seed,
      ticks: candidate.length,
      faults: failure.faults,
      hunt: failure.hunt ?? true,
      ops: candidate,
    });
    if (!res.ok) {
      lastError = res.error ?? "failed";
      return true;
    }
    return false;
  };

  if (!(await fails(current))) {
    return { originalLen: failure.ops.length, minimizedOps: current, error: "Trace did not reproduce failure" };
  }

  // Binary-prefix trim first (usually cuts 70%+ of tail immediately).
  let lo = 1;
  let hi = current.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (await fails(current.slice(0, mid))) hi = mid;
    else lo = mid + 1;
  }
  current = current.slice(0, lo);

  // Classic ddmin chunk removal.
  let granularity = 2;
  let rounds = 0;
  while (current.length > 1 && rounds < maxRounds) {
    rounds++;
    const chunkSize = Math.max(1, Math.ceil(current.length / granularity));
    let reduced = false;
    for (let start = 0; start < current.length; start += chunkSize) {
      const candidate = [...current.slice(0, start), ...current.slice(start + chunkSize)];
      if (candidate.length === 0) continue;
      if (await fails(candidate)) {
        current = candidate;
        granularity = Math.max(2, granularity - 1);
        reduced = true;
        break;
      }
    }
    if (!reduced) {
      if (granularity >= current.length) break;
      granularity = Math.min(current.length, granularity * 2);
    }
  }

  return { originalLen: failure.ops.length, minimizedOps: current, error: lastError };
}

/** Saves a self-contained JSON repro capsule for instant offline replay (`--repro`). */
export function writeReproCapsule<TOp extends DstOp>(
  dir: string,
  capsule: ReproCapsule<TOp>,
  fileName?: string,
): string {
  const safeSeed = capsule.seed.replace(/[^a-zA-Z0-9_-]/g, "");
  const name = fileName ?? `repro-${capsule.domain}-${safeSeed}.json`;
  const filePath = join(dir, name);
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(capsule, null, 2)}\n`, "utf8");
  return filePath;
}

export function readReproCapsule(filePath: string): ReproCapsule {
  return JSON.parse(readFileSync(filePath, "utf8")) as ReproCapsule;
}

/** Emits a standalone `bun:test` regression snippet pinning a minimized repro capsule. */
export function emitRegressionTest(capsule: ReproCapsule): string {
  return [
    `import { expect, test } from "bun:test";`,
    `import { getDomain } from "./domains/registry.ts";`,
    `import { runSeed } from "./kernel/vopr.ts";`,
    ``,
    `test("regression: ${capsule.domain} seed ${capsule.seed} (${capsule.ops.length} ops)", async () => {`,
    `  const domain = getDomain(${JSON.stringify(capsule.domain)});`,
    `  const result = await runSeed(domain, {`,
    `    seed: ${JSON.stringify(capsule.seed)},`,
    `    faults: ${JSON.stringify(capsule.faults)},`,
    `    ticks: ${capsule.ops.length},`,
    `    ops: ${JSON.stringify(capsule.ops, null, 4)},`,
    `  });`,
    `  expect(result.ok, result.error).toBe(true);`,
    `});`,
    ``,
  ].join("\n");
}
