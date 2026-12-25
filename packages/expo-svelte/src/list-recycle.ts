/**
 * Pure, deterministic multi-type slot recycling helpers for `<List recycle={true}>`.
 * Preserves 100% visible window coverage, zero duplicates, strict `itemType` affinity for
 * low-cardinality lists, and bounded pool caps for high-cardinality itemTypes.
 */

export type RecycleSlot = {
  index: number;
  type: string | number;
};

const DEFAULT_TYPE = "__default__";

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

/**
 * Updates `prevSlots` for requested window `[first, last]` inside `count` items.
 *
 * Invariants preserved:
 * 1. Every index in `[first, last]` appears in exactly ONE slot (complete coverage, zero duplicates).
 * 2. Slots whose current index stays inside `[first, last]` AND matches `itemType` stay pinned (zero churn).
 * 3. Newly freed slots are preferentially recycled into newly visible indices of the SAME `itemType`.
 * 4. Excess freed slots stay warm on adjacent real indices of the same `itemType` inside `[0, count - 1]`.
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
