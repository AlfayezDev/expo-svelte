/**
 * Pure, deterministic windowing & multi-type slot recycling helpers for `List.svelte`.
 * Isolated from Svelte runes so adversarial DST suites can verify invariants across
 * thousands of random scroll, prepend, truncate, and heterogeneous `itemType` mutations.
 */

export const MAX_DIRECTIONAL_MULTIPLIER = 1.5;
/** High-velocity fling threshold (dp/ms) that biases overscan even further ahead of travel. */
export const FAST_FLING_VELOCITY_DP_MS = 1.8;
export const FAST_FLING_MULTIPLIER = 1.85;

export type OverscanSplit = {
  readonly before: number;
  readonly after: number;
};

/**
 * Splits a symmetric `overscan` budget into `(before, after)` rows biased in the direction
 * of rapid travel (`dir`: +1 scrolling toward higher indices, -1 toward lower indices, 0 idle).
 * Preserves total overscan count (`before + after <= 2 * overscan`) and returns exact symmetric
 * `[overscan, overscan]` when idle (`dir === 0`) or `overscan <= 1`.
 * When `velocityDpMs >= FAST_FLING_VELOCITY_DP_MS`, shifts even more of the overscan budget
 * ahead of travel so native viewport-hold rarely has to trigger during fast flings.
 */
export function computeOverscanSplit(overscan: number, dir: -1 | 0 | 1, velocityDpMs = 0): OverscanSplit {
  const reach = Math.max(0, Math.floor(overscan));
  if (reach <= 1 || dir === 0) return { before: reach, after: reach };
  const total = reach * 2;
  const multiplier = velocityDpMs >= FAST_FLING_VELOCITY_DP_MS ? FAST_FLING_MULTIPLIER : MAX_DIRECTIONAL_MULTIPLIER;
  const lead = Math.min(total - 1, Math.ceil(reach * multiplier));
  const trail = Math.max(1, total - lead);
  return dir > 0 ? { before: trail, after: lead } : { before: lead, after: trail };
}

export type ViewportHoldBounds =
  | { readonly active: false }
  | {
    readonly active: true;
    /** Minimum allowed scroll offset in dp, or `-1` when unbounded at the start edge (`first === 0`). */
    readonly minOffsetDp: number;
    /** Maximum allowed scroll offset in dp, or `-1` when unbounded at the end edge (`last >= count - 1`). */
    readonly maxOffsetDp: number;
  };

export type ViewportHoldInput = {
  readonly enabled: boolean;
  readonly waiting: boolean;
  readonly count: number;
  readonly viewport: number;
  readonly reach: number;
  readonly headerSize: number;
  readonly first: number;
  readonly last: number;
  readonly firstOffset: number;
  readonly lastEndOffset: number;
};

/**
 * Computes the safe native `ScrollView` viewport-hold range `[minOffsetDp, maxOffsetDp]` for the
 * currently committed row window `[first, last]`.
 *
 * Returns `{ active: false }` whenever holding could self-deadlock or isn't needed:
 * - disabled, waiting for `initialScrollIndex`, empty list, unmeasured viewport, or `reach === 0` (initial 4-rAF warmup).
 * - both ends of the list are already mounted (`first === 0 && last >= count - 1`).
 */
export function computeViewportHoldBounds(input: ViewportHoldInput): ViewportHoldBounds {
  if (!input.enabled || input.waiting || input.count <= 0 || input.viewport <= 0 || input.reach <= 0 || input.last < input.first) {
    return { active: false };
  }
  const atStart = input.first <= 0;
  const atEnd = input.last >= input.count - 1;
  if (atStart && atEnd) return { active: false };
  const minOffsetDp = atStart ? -1 : Math.max(0, input.headerSize + input.firstOffset);
  const maxOffsetDp = atEnd ? -1 : Math.max(0, input.headerSize + input.lastEndOffset - input.viewport);
  if (minOffsetDp >= 0 && maxOffsetDp >= 0 && minOffsetDp > maxOffsetDp) {
    return { active: false };
  }
  return { active: true, minOffsetDp, maxOffsetDp };
}

/** Minimum jump distance (in multiples of viewport) before animated jumps pre-hop near destination. */
const LONG_JUMP_VIEWPORT_THRESHOLD = 2;
/** Distance before target (in multiples of viewport) where a long animated jump begins its smooth glide. */
export const LONG_JUMP_APPROACH_VIEWPORTS = 0.6;

/**
 * Computes an approach offset for a long animated programmatic jump (`scrollToEnd` / `scrollToIndex` /
 * `scrollToOffset`) so the list can pre-mount destination rows and snap atomically to a populated
 * position near the target before gliding in, preventing multi-frame blank sweeps across unmounted rows.
 *
 * Returns `null` when the jump is short (`<= 2 * viewport`) or inputs are non-finite / unmeasured.
 */
export function computeAnimatedJumpApproach(
  currentOffset: number,
  targetOffset: number,
  viewport: number,
): number | null {
  if (viewport <= 0 || !Number.isFinite(viewport) || !Number.isFinite(currentOffset) || !Number.isFinite(targetOffset)) {
    return null;
  }
  const distance = Math.abs(targetOffset - currentOffset);
  if (distance <= viewport * LONG_JUMP_VIEWPORT_THRESHOLD) return null;
  const approachDist = viewport * LONG_JUMP_APPROACH_VIEWPORTS;
  return targetOffset > currentOffset
    ? Math.max(0, targetOffset - approachDist)
    : Math.max(0, targetOffset + approachDist);
}

/** Fail-safe timeout (ms) for dropping stale pre-prepend scroll events before native confirms the grown contentSize. */
const PREPEND_SHIFT_GUARD_TIMEOUT_MS = 250;

export type PendingShiftGuard = {
  /** Cumulative unacknowledged prepend shift along the scroll axis (dp). */
  readonly deltaDp: number;
  /** Minimum native `contentSize` along the scroll axis (dp) proving the prepend mount has landed. */
  readonly expectedContentExtentDp: number;
  /** Monotonic expiry timestamp (ms) so scroll events can never be dropped indefinitely. */
  readonly expiresAtMs: number;
};

/**
 * Arms or accumulates a stale-scroll guard after a positive prepend shift of `deltaDp` whose new
 * total content extent is `postShiftContentExtentDp`.
 */
export function armPrependShiftGuard(
  prev: PendingShiftGuard | null,
  deltaDp: number,
  postShiftContentExtentDp: number,
  nowMs: number,
  timeoutMs = PREPEND_SHIFT_GUARD_TIMEOUT_MS,
): PendingShiftGuard | null {
  if (!(deltaDp > 0) || !Number.isFinite(deltaDp) || !Number.isFinite(postShiftContentExtentDp)) {
    return prev;
  }
  const threshold = Math.max(0, postShiftContentExtentDp - deltaDp * 0.5);
  return {
    deltaDp: (prev?.deltaDp ?? 0) + deltaDp,
    expectedContentExtentDp: prev ? Math.max(prev.expectedContentExtentDp, threshold) : threshold,
    expiresAtMs: nowMs + timeoutMs,
  };
}

export type PrependScrollDecision = {
  readonly accept: boolean;
  readonly clearGuard: boolean;
};

/**
 * Decides whether an incoming native `onScroll` event belongs to the post-prepend coordinate frame.
 * Drops in-flight pre-prepend events (`eventContentExtentDp < expectedContentExtentDp`) so stale
 * offsets cannot yank `List.svelte`'s mounted window back to the top and blank the visible viewport.
 * Fails open on timeout or when `eventContentExtentDp <= 0` (e.g. synthetic events without `contentSize`).
 */
export function reconcilePrependScrollEvent(
  guard: PendingShiftGuard | null,
  eventContentExtentDp: number,
  nowMs: number,
): PrependScrollDecision {
  if (!guard) return { accept: true, clearGuard: false };
  if (nowMs >= guard.expiresAtMs) return { accept: true, clearGuard: true };
  if (!(eventContentExtentDp > 0) || !Number.isFinite(eventContentExtentDp)) {
    return { accept: true, clearGuard: true };
  }
  if (eventContentExtentDp < guard.expectedContentExtentDp) {
    return { accept: false, clearGuard: false };
  }
  return { accept: true, clearGuard: true };
}

/**
 * Shifts active recycle-slot indices in lockstep when `prependCount` rows are inserted at index 0,
 * keeping already-mounted on-screen rows pinned in their exact native view slots (0 teardown churn).
 */
export function shiftRecycleSlotsForPrepend(
  prevSlots: readonly RecycleSlot[],
  prependCount: number,
  newCount: number,
): RecycleSlot[] {
  if (prependCount <= 0 || prevSlots.length === 0) return prevSlots.slice();
  return prevSlots.map((slot) => {
    if (slot.index < 0) return { index: -1, type: slot.type };
    const shifted = slot.index + prependCount;
    return { index: shifted < newCount ? shifted : -1, type: slot.type };
  });
}

export type RecycleSlot = {
  index: number;
  type: string | number;
};

const DEFAULT_TYPE = "__default__";

/**
 * Updates `prevSlots` in place (returning a new array) for visible window `[first, last]` inside `count` items.
 *
 * Invariants preserved:
 * 1. Every index in `[first, last]` appears in exactly ONE slot (complete coverage, zero duplicates).
 * 2. Slots whose current index stays inside `[first, last]` AND matches `itemType` stay pinned (zero churn).
 * 3. Newly freed slots are preferentially recycled into newly visible indices of the SAME `itemType`,
 *    avoiding cross-type subtree teardown/remount in heterogeneous lists (e.g. chat text vs media rows).
 * 4. Excess freed slots stay warm on adjacent real indices of the same `itemType` inside `[0, count - 1]`
 *    so half-row boundary oscillations never cause unmount/remount churn.
 */
export function assignRecycleSlots(
  prevSlots: readonly RecycleSlot[],
  first: number,
  last: number,
  count: number,
  minPool: number,
  typeAt?: (index: number) => string | number,
): RecycleSlot[] {
  const next: RecycleSlot[] = prevSlots.map((s) => ({ index: s.index, type: s.type }));
  if (count <= 0 || last < first) {
    for (let s = 0; s < next.length; s++) next[s]!.index = -1;
    return next;
  }
  const typeOf = (idx: number): string | number => (typeAt ? typeAt(idx) : DEFAULT_TYPE);
  const winLen = last - first + 1;
  const covered = new Uint8Array(winLen);
  const freed: number[] = [];
  const idle: number[] = [];

  for (let s = 0; s < next.length; s++) {
    const slot = next[s]!;
    const idx = slot.index;
    if (idx >= first && idx <= last) {
      const rel = idx - first;
      const wantedType = typeOf(idx);
      if (!covered[rel] && slot.type === wantedType) {
        covered[rel] = 1;
      } else {
        freed.push(s);
        slot.index = -1;
      }
    } else if (idx >= 0) {
      freed.push(s);
      slot.index = -1;
    } else {
      idle.push(s);
    }
  }

  const takeMatching = (pool: number[], wantedType: string | number): number => {
    for (let i = 0; i < pool.length; i++) {
      const s = pool[i]!;
      if (next[s]!.type === wantedType) {
        pool.splice(i, 1);
        return s;
      }
    }
    return -1;
  };

  const highCardinalityCap = Math.max(minPool, winLen * 2);
  const seenTypes = new Set<string | number>();
  for (let s = 0; s < next.length; s++) seenTypes.add(next[s]!.type);

  for (let idx = first; idx <= last; idx++) {
    if (covered[idx - first]) continue;
    const wantedType = typeOf(idx);
    seenTypes.add(wantedType);
    let picked = takeMatching(freed, wantedType);
    if (picked < 0) picked = takeMatching(idle, wantedType);
    // Keep strict per-slot type affinity for typical low-cardinality lists (<= 4 itemTypes),
    // but bound memory when scrolling across high-cardinality itemTypes by reclaiming off-window slots.
    const reclaimCrossType = !typeAt || (seenTypes.size > 4 && next.length >= highCardinalityCap);
    if (picked < 0 && reclaimCrossType && idle.length > 0) picked = idle.shift()!;
    if (picked < 0 && reclaimCrossType && freed.length > 0) picked = freed.shift()!;
    if (picked >= 0) {
      next[picked]!.index = idx;
      next[picked]!.type = wantedType;
    } else {
      next.push({ index: idx, type: wantedType });
    }
  }

  // Keep already-mounted freed slots warm on adjacent real indices matching their type so
  // small window-size oscillations across row boundaries never unmount/remount rows.
  let tail = last + 1;
  let head = first - 1;
  while (freed.length > 0) {
    let placed = false;
    while (tail < count) {
      const candidate = tail++;
      const t = typeOf(candidate);
      const match = takeMatching(freed, t);
      if (match >= 0) {
        next[match]!.index = candidate;
        placed = true;
        break;
      }
      if (!typeAt) {
        const s = freed.shift()!;
        next[s]!.index = candidate;
        placed = true;
        break;
      }
    }
    if (placed) continue;
    while (head >= 0) {
      const candidate = head--;
      const t = typeOf(candidate);
      const match = takeMatching(freed, t);
      if (match >= 0) {
        next[match]!.index = candidate;
        placed = true;
        break;
      }
      if (!typeAt) {
        const s = freed.shift()!;
        next[s]!.index = candidate;
        placed = true;
        break;
      }
    }
    if (!placed) break;
  }

  while (next.length < minPool) next.push({ index: -1, type: DEFAULT_TYPE });
  return next;
}
