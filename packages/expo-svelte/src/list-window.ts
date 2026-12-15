/**
 * Pure, deterministic windowing & multi-type slot recycling helpers for `List.svelte`.
 * Isolated from Svelte runes so adversarial DST suites can verify invariants across
 * thousands of random scroll, prepend, truncate, and heterogeneous `itemType` mutations.
 */

export const MAX_DIRECTIONAL_MULTIPLIER = 1.5;

export type OverscanSplit = {
  readonly before: number;
  readonly after: number;
};

/**
 * Splits a symmetric `overscan` budget into `(before, after)` rows biased in the direction
 * of rapid travel (`dir`: +1 scrolling toward higher indices, -1 toward lower indices, 0 idle).
 * Preserves total overscan count (`before + after <= 2 * overscan`) and returns exact symmetric
 * `[overscan, overscan]` when idle (`dir === 0`) or `overscan <= 1`.
 */
export function computeOverscanSplit(overscan: number, dir: -1 | 0 | 1): OverscanSplit {
  const reach = Math.max(0, Math.floor(overscan));
  if (reach <= 1 || dir === 0) return { before: reach, after: reach };
  const total = reach * 2;
  const lead = Math.min(total - 1, Math.ceil(reach * MAX_DIRECTIONAL_MULTIPLIER));
  const trail = Math.max(1, total - lead);
  return dir > 0 ? { before: trail, after: lead } : { before: lead, after: trail };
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

  for (let idx = first; idx <= last; idx++) {
    if (covered[idx - first]) continue;
    const wantedType = typeOf(idx);
    let picked = takeMatching(freed, wantedType);
    if (picked < 0) picked = takeMatching(idle, wantedType);
    if (picked < 0 && !typeAt && freed.length > 0) picked = freed.shift()!;
    if (picked < 0 && !typeAt && idle.length > 0) picked = idle.shift()!;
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
