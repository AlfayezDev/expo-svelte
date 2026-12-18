/**
 * Boundary 3 — Cross-Thread Native Bus (`NativeBus`).
 *
 * Models asynchronous communication across Expo Svelte's 4 execution threads:
 * - `js`: Hermes JavaScript thread (Svelte runes, router, host diffing, fetch/WS clients)
 * - `shadow`: Fabric ShadowTree / C++ `MountingDelegate` commit thread
 * - `ui`: Android Main Looper / iOS Main Queue (Choreographer, views, touch, viewport-hold)
 * - `io`: Background worker threads (OkHttp, URLSession, FCM worker, image decode, disk fsync)
 *
 * Distinguishes **causal FIFO lanes** (e.g. `TransactionOrder` where reordering is prohibited)
 * from **unordered / adversarial lanes** (e.g. `topExited`, `animFinish`, `onScroll`, `didMountItems`)
 * that can arrive delayed, reordered, or dropped under real OS scheduling pressure.
 */

import type { SimClock } from "./clock.ts";
import type { SimRng } from "./rng.ts";

export type ThreadLane = "js" | "shadow" | "ui" | "io";

export type FaultProfileName = "calm" | "normal" | "chaos";

export type BusFaultProfile = {
  readonly name: FaultProfileName;
  /** Minimum cross-thread delivery latency (ms). */
  readonly minDelayMs: number;
  /** Maximum normal delivery latency (ms). */
  readonly maxDelayMs: number;
  /** Probability of injecting a heavy bus/thread stall spike. */
  readonly stallRate: number;
  /** Range of injected stall duration `[minMs, maxMs]`. */
  readonly stallRangeMs: readonly [number, number];
  /** Probability of dropping a message on droppable (non-causal) channels. */
  readonly dropRate: number;
  /** Probability of reordering a message on unordered channels by adding extra jitter. */
  readonly reorderRate: number;
};

export const FAULT_PROFILES: Readonly<Record<FaultProfileName, BusFaultProfile>> = {
  calm: {
    name: "calm",
    minDelayMs: 0,
    maxDelayMs: 4,
    stallRate: 0.02,
    stallRangeMs: [16, 40],
    dropRate: 0,
    reorderRate: 0.05,
  },
  normal: {
    name: "normal",
    minDelayMs: 1,
    maxDelayMs: 18,
    stallRate: 0.08,
    stallRangeMs: [24, 120],
    dropRate: 0.03,
    reorderRate: 0.2,
  },
  chaos: {
    name: "chaos",
    minDelayMs: 0,
    maxDelayMs: 45,
    stallRate: 0.18,
    stallRangeMs: [40, 320],
    dropRate: 0.08,
    reorderRate: 0.45,
  },
};

export type SendOptions = {
  /** Causal lane name: messages sharing a `causalKey` NEVER overtake each other (models `TransactionOrder`). */
  readonly causalKey?: string;
  /** Whether the adversary may drop this message (e.g. lost `topExited` or `animFinish` under native pressure). */
  readonly droppable?: boolean;
  /** Explicit deterministic delay override (ms); bypasses random latency draw when set. */
  readonly delayMs?: number;
};

export type BusStats = {
  sent: number;
  delivered: number;
  dropped: number;
  stalled: number;
  reordered: number;
  inFlight: number;
};

export type LifecycleFault = "background" | "foreground" | "trim-memory" | "activity-recreate" | "process-kill";

export class NativeBus {
  readonly profile: BusFaultProfile;
  private readonly causalTailMs = new Map<string, number>();
  private readonly statsState: BusStats = {
    sent: 0,
    delivered: 0,
    dropped: 0,
    stalled: 0,
    reordered: 0,
    inFlight: 0,
  };
  private readonly lifecycleListeners = new Set<(fault: LifecycleFault) => void>();

  constructor(
    private readonly clock: SimClock,
    private readonly rng: SimRng,
    profile: FaultProfileName | BusFaultProfile = "normal",
  ) {
    this.profile = typeof profile === "string" ? FAULT_PROFILES[profile] : profile;
  }

  get stats(): Readonly<BusStats> {
    return this.statsState;
  }

  /** Subscribes to native OS lifecycle faults (Activity recreation, `onTrimMemory`, process kill). */
  onLifecycle(listener: (fault: LifecycleFault) => void): () => void {
    this.lifecycleListeners.add(listener);
    return () => {
      this.lifecycleListeners.delete(listener);
    };
  }

  /** Emits a native lifecycle fault synchronously across all registered native/JS participants. */
  injectLifecycle(fault: LifecycleFault): void {
    if (fault === "process-kill") {
      this.causalTailMs.clear();
      this.statsState.inFlight = 0;
    }
    for (const listener of [...this.lifecycleListeners]) listener(fault);
  }

  /**
   * Sends a message from `from` thread to `to` thread.
   * Returns `{ status: "queued", deliverAtMs }` or `{ status: "dropped" }` (never silent!).
   */
  send(
    from: ThreadLane,
    to: ThreadLane,
    tag: string,
    deliver: () => void,
    options: SendOptions = {},
  ): { readonly status: "queued"; readonly deliverAtMs: number } | { readonly status: "dropped" } {
    this.statsState.sent++;

    if (options.droppable && !options.causalKey && this.rng.chance(this.profile.dropRate)) {
      this.statsState.dropped++;
      return { status: "dropped" };
    }

    let delayMs: number;
    if (options.delayMs !== undefined) {
      delayMs = Math.max(0, options.delayMs);
    } else {
      delayMs = this.rng.int(this.profile.minDelayMs, this.profile.maxDelayMs);
      if (this.rng.chance(this.profile.stallRate)) {
        delayMs += this.rng.int(this.profile.stallRangeMs[0], this.profile.stallRangeMs[1]);
        this.statsState.stalled++;
      }
      if (!options.causalKey && this.rng.chance(this.profile.reorderRate)) {
        delayMs += this.rng.int(2, Math.max(4, this.profile.maxDelayMs));
        this.statsState.reordered++;
      }
    }

    let deliverAtMs = this.clock.now() + delayMs;
    if (options.causalKey) {
      const tail = this.causalTailMs.get(options.causalKey) ?? 0;
      if (deliverAtMs < tail) deliverAtMs = tail;
      this.causalTailMs.set(options.causalKey, deliverAtMs);
      delayMs = Math.max(0, deliverAtMs - this.clock.now());
    }

    this.statsState.inFlight++;
    this.clock.scheduleBus(
      delayMs,
      () => {
        if (this.statsState.inFlight > 0) this.statsState.inFlight--;
        this.statsState.delivered++;
        deliver();
      },
      `${from}->${to}:${tag}`,
    );

    return { status: "queued", deliverAtMs };
  }
}
