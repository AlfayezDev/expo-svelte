/**
 * Injectable `HostContext` and Lockstep Generational SoA `SlotAllocator` (`src/direct/host-context.ts`).
 *
 * Zero module-level mutable singletons, zero ambient `Date.now`/`performance.now`/`setTimeout`/`rAF`.
 * Mirrors `NodeArena.h`'s 5-state slot lifecycle (`FREE -> ALLOCATED -> LIVE -> PENDING_RECLAIM -> FREE`),
 * FIFO free-ring, and bit-packed `[0x40020000..0x5FFFFFFE]` tags 1:1.
 *
 * ZERO imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 */

import type { CommandBatchSlice } from "./command-wire.ts";
import type { ForeignSlotAdapter } from "./slot-adapter.ts";
import {
  INITIAL_SLOT_CAPACITY,
  MAX_SLOTS,
  SlotState,
  packDirectTag,
  type CoreStatusValue,
  type KindValue,
} from "./wire-constants.ts";

export interface DirectClock {
  nowMs(): number;
}

export interface DirectScheduler {
  scheduleMicrotask(fn: () => void): void;
  setTimeout(fn: () => void, delayMs: number): number;
  clearTimeout(id: number): void;
}

export interface DirectRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DirectCommitResult {
  readonly status: CoreStatusValue;
  readonly reclaimedSlots?: readonly number[];
  readonly foreignFrames?: readonly {
    readonly slotTag: number;
    readonly widthPx: number;
    readonly heightPx: number;
    readonly widthDp: number;
    readonly heightDp: number;
  }[];
}

export interface DirectAtomPoolPayload {
  readonly ops: Int32Array;
  readonly offsets: Uint32Array;
  readonly lengths: Uint32Array;
  readonly metaFlags: Uint32Array;
  readonly strings: readonly string[];
}

/**
 * Transport boundary from TS `DirectHost` to native `DirectEngineCore` (Android JSI in production,
 * ASan+UBSan+LSan C++ worker or in-memory transport in single-seed E2E DST).
 */
export interface DirectEngineTransport {
  loadStyleAtomPool?(pool: DirectAtomPoolPayload): CoreStatusValue;
  submitBatch(batch: CommandBatchSlice): DirectCommitResult;
  getBoundingClientRect(tag: number, includeTransform: boolean): DirectRect | null;
  getLayoutFrame?(tag: number): DirectRect | null;
  holdMounts?(): void;
  releaseMounts?(): void;
  dispatchCommand?(tag: number, name: string, args: readonly unknown[]): void;
  setNativeProps?(tag: number, props: Record<string, unknown>): void;
  onFirstCommit?(surfaceId: number): void;
}

export interface DirectResolvedAsset {
  readonly uri?: string;
  readonly width?: number;
  readonly height?: number;
  readonly scale?: number;
}

export interface DirectHostHooks {
  /**
   * Optional transform invoked on an element's merged props before Direct style/prop encoding.
   * Used by `src/runtime/direct-runtime.ts` for interactive pseudo-state styles and `uiStyle`/`uiDrive`.
   */
  prepareProps?(
    node: unknown,
    tag: number,
    kind: KindValue,
    attrs: Readonly<Record<string, unknown>>,
    isNew: boolean,
  ): Readonly<Record<string, unknown>>;
  /** Last step before an element's flattened style is encoded: what a platform writes differently from the engine. */
  platformStyle?<S extends Readonly<Record<string, unknown>>>(style: S): S;
  /** Called immediately before a scheduled microtask/yield flush executes (`drainPendingEvents`). */
  onBeforeFlush?(): void;
  /** Called right after `DirectHost.flushSurface` commits a batch to native `DirectEngineCore`. */
  onPostFlush?(surfaceId: number, hadRemovals: boolean): void;
  /** Called when a Direct node is torn down from a surface (teardownSubtree / stopSurface). */
  onNodeUnmounted?(node: unknown, tag: number): void;
  /**
   * Optional reactive-tracking boundary (Svelte 5 `untrack`) used around every user `ref` attach/detach
   * callback so `$state` writes inside `ref={(h) => { el = h; }}` never throw `state_unsafe_mutation`
   * during `BLOCK_EFFECT` teardown, error-boundary recovery, or synchronous `flushAll()`.
   */
  untrack?<T>(fn: () => T): T;
}

export interface DirectHostContext {
  readonly clock: DirectClock;
  readonly scheduler: DirectScheduler;
  readonly transport: DirectEngineTransport;
  foreignAdapter: ForeignSlotAdapter | null;
  readonly resolveAssetSource?: (source: unknown) => DirectResolvedAsset | null | undefined;
  readonly onError?: (error: unknown) => void;
  readonly hooks?: DirectHostHooks;
  readonly allocator: SlotAllocator;
}

export interface AllocatedHandle {
  readonly slot: number;
  readonly gen: number;
  readonly tag: number;
}

/**
 * Lockstep Generational SoA `SlotAllocator` mirroring `native/svelte-core/core/NodeArena.h`.
 * Uses a FIFO ring buffer so deleted slots wait for Kotlin `reclaimSlots` confirmation and sit at the
 * tail of the free queue, maximizing reuse distance and preventing stale-handle ABA collisions.
 */
export class SlotAllocator {
  private cap: number;
  private gens: Uint32Array;
  private states: Uint8Array;
  private kinds: Uint8Array;
  private surfaceIds: Int32Array;
  private freeRing: Uint16Array;
  private freeHead = 0;
  private freeTail = 0;
  private freeCount = 0;
  private activeCount = 0;
  private pendingReclaimCount = 0;

  constructor(initialCapacity = INITIAL_SLOT_CAPACITY) {
    this.cap = Math.min(Math.max(16, initialCapacity), MAX_SLOTS);
    this.gens = new Uint32Array(this.cap);
    this.states = new Uint8Array(this.cap);
    this.kinds = new Uint8Array(this.cap);
    this.surfaceIds = new Int32Array(this.cap);
    this.freeRing = new Uint16Array(this.cap);
    for (let i = 0; i < this.cap; i++) {
      this.gens[i] = 1;
      this.states[i] = SlotState.Free;
      this.surfaceIds[i] = -1;
      this.freeRing[i] = i;
    }
    this.freeHead = 0;
    this.freeTail = 0;
    this.freeCount = this.cap;
  }

  get activeSlots(): number {
    return this.activeCount;
  }

  get pendingReclaimSlots(): number {
    return this.pendingReclaimCount;
  }

  private grow(): boolean {
    if (this.cap >= MAX_SLOTS) return false;
    const oldCap = this.cap;
    const nextCap = Math.min(oldCap * 2, MAX_SLOTS);
    const nextGens = new Uint32Array(nextCap);
    const nextStates = new Uint8Array(nextCap);
    const nextKinds = new Uint8Array(nextCap);
    const nextSurfaceIds = new Int32Array(nextCap);
    nextGens.set(this.gens);
    nextStates.set(this.states);
    nextKinds.set(this.kinds);
    nextSurfaceIds.set(this.surfaceIds);

    const nextRing = new Uint16Array(nextCap);
    for (let i = 0; i < this.freeCount; i++) {
      nextRing[i] = this.freeRing[(this.freeHead + i) % oldCap]!;
    }
    let tail = this.freeCount;
    for (let s = oldCap; s < nextCap; s++) {
      nextGens[s] = 1;
      nextStates[s] = SlotState.Free;
      nextSurfaceIds[s] = -1;
      nextRing[tail++] = s;
    }

    this.cap = nextCap;
    this.gens = nextGens;
    this.states = nextStates;
    this.kinds = nextKinds;
    this.surfaceIds = nextSurfaceIds;
    this.freeRing = nextRing;
    this.freeHead = 0;
    this.freeTail = tail % nextCap;
    this.freeCount = tail;
    return true;
  }

  allocate(surfaceId: number, kind: KindValue): AllocatedHandle {
    if (this.freeCount === 0 && !this.grow()) {
      throw new RangeError(`DirectEngine SlotAllocator exhausted (MAX_SLOTS=${MAX_SLOTS})`);
    }
    const slot = this.freeRing[this.freeHead]!;
    this.freeHead = (this.freeHead + 1) % this.cap;
    this.freeCount--;

    const gen = this.gens[slot]!;
    this.states[slot] = SlotState.Allocated;
    this.kinds[slot] = kind;
    this.surfaceIds[slot] = surfaceId | 0;
    this.activeCount++;

    return { slot, gen, tag: packDirectTag(slot, gen) };
  }

  markLive(slot: number): void {
    if (slot < 0 || slot >= this.cap) return;
    if (this.states[slot] === SlotState.Allocated) {
      this.states[slot] = SlotState.Live;
    }
  }

  /** Transitions a slot to `PendingReclaim` (awaiting native Kotlin ack) OR immediately reclaims if never committed. */
  release(slot: number, immediateReclaim: boolean): void {
    if (slot < 0 || slot >= this.cap) return;
    const st = this.states[slot]!;
    if (st !== SlotState.Allocated && st !== SlotState.Live) return;
    this.activeCount--;
    this.states[slot] = SlotState.PendingReclaim;
    this.pendingReclaimCount++;
    if (immediateReclaim) {
      this.reclaimSlot(slot);
    }
  }

  reclaimSlot(slot: number): void {
    if (slot < 0 || slot >= this.cap) return;
    if (this.states[slot] !== SlotState.PendingReclaim) return;
    this.pendingReclaimCount--;
    this.states[slot] = SlotState.Free;
    this.kinds[slot] = 0;
    this.surfaceIds[slot] = -1;
    // Increment monotonic full 32-bit generation (wrapping safely past 0).
    const nextGen = (this.gens[slot]! + 1) >>> 0;
    this.gens[slot] = nextGen === 0 ? 1 : nextGen;
    this.freeRing[this.freeTail] = slot;
    this.freeTail = (this.freeTail + 1) % this.cap;
    this.freeCount++;
  }

  reclaimSlots(slots: readonly number[]): void {
    for (let i = 0; i < slots.length; i++) {
      this.reclaimSlot(slots[i]!);
    }
  }

  assertInvariants(): void {
    if (this.activeCount + this.pendingReclaimCount + this.freeCount !== this.cap) {
      throw new Error(
        `SlotAllocator conservation violated: active=${this.activeCount} pending=${this.pendingReclaimCount} free=${this.freeCount} cap=${this.cap}`,
      );
    }
  }
}

export function createHostContext(deps: {
  clock?: DirectClock;
  scheduler?: DirectScheduler;
  transport: DirectEngineTransport;
  foreignAdapter?: ForeignSlotAdapter | null;
  resolveAssetSource?: (source: unknown) => DirectResolvedAsset | null | undefined;
  onError?: (error: unknown) => void;
  hooks?: DirectHostHooks;
  initialSlotCapacity?: number;
}): DirectHostContext {
  const defaultClock: DirectClock = {
    nowMs: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  };
  const defaultScheduler: DirectScheduler = {
    scheduleMicrotask: (fn) => queueMicrotask(fn),
    // Hermes and browsers return numeric timer IDs; Node/Bun @types return NodeJS.Timeout, so bridge both.
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id) => globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
  };
  return {
    clock: deps.clock ?? defaultClock,
    scheduler: deps.scheduler ?? defaultScheduler,
    transport: deps.transport,
    foreignAdapter: deps.foreignAdapter ?? null,
    resolveAssetSource: deps.resolveAssetSource,
    onError: deps.onError,
    hooks: deps.hooks,
    allocator: new SlotAllocator(deps.initialSlotCapacity ?? INITIAL_SLOT_CAPACITY),
  };
}
