/**
 * Boundary 2 — Deterministic 64-bit PRNG (`SimRng`).
 *
 * Uses `SplitMix64` seeding into `xoshiro256**` over `BigInt` (`u64`), giving bit-exact cross-platform
 * sequences from any 64-bit seed and independent named sub-streams via `fork(label)`.
 * Zero `Math.random()` calls; every simulation step and fault injector pulls strictly from `SimRng`.
 */

const MASK64 = 0xffff_ffff_ffff_ffffn;
const FNV_OFFSET_64 = 0xcbf2_9ce4_8422_2325n;
const FNV_PRIME_64 = 0x0000_0100_0000_01b3n;

function rotl64(x: bigint, k: bigint): bigint {
  return (((x << k) & MASK64) | (x >> (64n - k))) & MASK64;
}

/** Deterministic SplitMix64 mixing step on an unsigned 64-bit integer. */
export function splitmix64(state: { value: bigint }): bigint {
  state.value = (state.value + 0x9e37_79b9_7f4a_7c15n) & MASK64;
  let z = state.value;
  z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

/** Parses decimal or `0x`-prefixed hex seed inputs into a canonical unsigned 64-bit `BigInt`. */
export function normalizeSeed(seed: bigint | number | string): bigint {
  if (typeof seed === "bigint") return seed & MASK64;
  if (typeof seed === "number") {
    if (!Number.isFinite(seed)) throw new RangeError(`SimRng seed must be finite, got ${seed}`);
    return BigInt(Math.trunc(seed)) & MASK64;
  }
  const trimmed = seed.trim().replace(/_/g, "");
  if (trimmed === "") throw new RangeError("SimRng seed string cannot be empty");
  return BigInt(trimmed) & MASK64;
}

/** Formats an unsigned 64-bit seed as canonical `0x` lowercase hex. */
export function formatSeed(seed: bigint): string {
  return `0x${(seed & MASK64).toString(16)}`;
}

/** FNV-1a 64-bit hash over UTF-8 code units for deterministic label mixing and state digests. */
export function fnv1a64String(input: string, initial = FNV_OFFSET_64): bigint {
  let h = initial & MASK64;
  for (let i = 0; i < input.length; i++) {
    h = ((h ^ BigInt(input.charCodeAt(i))) * FNV_PRIME_64) & MASK64;
  }
  return h;
}

export class SimRng {
  readonly seed: bigint;
  private s0: bigint;
  private s1: bigint;
  private s2: bigint;
  private s3: bigint;
  private drawsCount = 0;

  constructor(seed: bigint | number | string) {
    this.seed = normalizeSeed(seed);
    const mixer = { value: this.seed };
    this.s0 = splitmix64(mixer);
    this.s1 = splitmix64(mixer);
    this.s2 = splitmix64(mixer);
    this.s3 = splitmix64(mixer);
    // Avoid the all-zero absorbing state of xoshiro256**.
    if ((this.s0 | this.s1 | this.s2 | this.s3) === 0n) {
      this.s0 = 0x9e37_79b9_7f4a_7c15n;
    }
  }

  /** Number of 64-bit draws pulled from this stream so far. */
  get draws(): number {
    return this.drawsCount;
  }

  /** Next unsigned 64-bit integer in `[0, 2^64 - 1]`. */
  nextU64(): bigint {
    this.drawsCount++;
    const result = (rotl64((this.s1 * 5n) & MASK64, 7n) * 9n) & MASK64;
    const t = (this.s1 << 17n) & MASK64;
    this.s2 ^= this.s0;
    this.s3 ^= this.s1;
    this.s1 ^= this.s2;
    this.s0 ^= this.s3;
    this.s2 ^= t;
    this.s3 = rotl64(this.s3, 45n);
    return result;
  }

  /** Next unsigned 32-bit integer in `[0, 2^32 - 1]`. */
  nextU32(): number {
    return Number((this.nextU64() >> 32n) & 0xffff_ffffn);
  }

  /** Uniform float in `[0, 1)` using the top 53 bits of precision. */
  nextFloat(): number {
    return Number(this.nextU64() >> 11n) / 9007199254740992; // 2^53
  }

  /** Uniform integer in inclusive range `[min, max]`. */
  int(min: number, max: number): number {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
      throw new RangeError(`SimRng.int invalid bounds [${min}, ${max}]`);
    }
    if (min === max) return min;
    const span = BigInt(max - min + 1);
    return min + Number(this.nextU64() % span);
  }

  /** Uniform float in `[min, max)`. */
  range(min: number, max: number): number {
    if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) {
      throw new RangeError(`SimRng.range invalid bounds [${min}, ${max}]`);
    }
    return min + this.nextFloat() * (max - min);
  }

  /** Fair coin flip, or biased Bernoulli draw with probability `p` in `[0, 1]`. */
  bool(p = 0.5): boolean {
    if (p <= 0) return false;
    if (p >= 1) return true;
    return this.nextFloat() < p;
  }

  /** Alias for `bool(probability)` when expressing fault injection rates. */
  chance(probability: number): boolean {
    return this.bool(probability);
  }

  /** Picks one element uniformly from a non-empty array. */
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new RangeError("SimRng.pick requires a non-empty array");
    return items[this.int(0, items.length - 1)]!;
  }

  /** Weighted choice from `(value, weight)` pairs (`weight >= 0`, sum > 0). */
  weighted<T>(entries: readonly (readonly [T, number])[]): T {
    let total = 0;
    for (let i = 0; i < entries.length; i++) {
      const w = entries[i]![1];
      if (!Number.isFinite(w) || w < 0) throw new RangeError(`SimRng.weighted invalid weight ${w}`);
      total += w;
    }
    if (total <= 0) throw new RangeError("SimRng.weighted requires positive total weight");
    let target = this.nextFloat() * total;
    for (let i = 0; i < entries.length; i++) {
      const [value, w] = entries[i]!;
      target -= w;
      if (target < 0) return value;
    }
    return entries[entries.length - 1]![0];
  }

  /** Deterministic Fisher-Yates shuffle returning a new array. */
  shuffled<T>(items: readonly T[]): T[] {
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      const tmp = out[i]!;
      out[i] = out[j]!;
      out[j] = tmp;
    }
    return out;
  }

  /** Generates `length` deterministic bytes. */
  bytes(length: number): Uint8Array {
    if (!Number.isInteger(length) || length < 0) throw new RangeError(`Invalid byte length ${length}`);
    const out = new Uint8Array(length);
    let i = 0;
    while (i < length) {
      let word = this.nextU64();
      for (let b = 0; b < 8 && i < length; b++) {
        out[i++] = Number(word & 0xffn);
        word >>= 8n;
      }
    }
    return out;
  }

  /** Derives an independent deterministic child stream without mutating parent draw ordering. */
  fork(label: string): SimRng {
    const mixed = fnv1a64String(label, this.seed ^ 0x517c_c1b7_2722_0a95n);
    return new SimRng(mixed);
  }
}
