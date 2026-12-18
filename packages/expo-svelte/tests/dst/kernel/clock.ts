/**
 * Boundary 1 — Virtual Time & Deterministic Scheduler (`SimClock` + `SimScheduler`).
 *
 * Replaces wall-clock time (`Date.now`, `performance.now`), timers (`setTimeout`/`setInterval`),
 * vsync frames (`requestAnimationFrame` at 60/90/120 Hz + jitter/dropped frames), idle callbacks
 * (`requestIdleCallback`), and `Math.random` inside a scoped simulation block so production
 * `expo-svelte` code runs deterministically with zero real sleeps and zero production runtime cost.
 */

import type { SimRng } from "./rng.ts";

export type TaskKind = "timer" | "interval" | "raf" | "idle" | "bus";

export type ScheduledTask = {
  readonly id: number;
  readonly seq: number;
  readonly kind: TaskKind;
  dueMs: number;
  readonly intervalMs: number;
  readonly label: string;
  readonly fn: (nowMs: number) => void;
  cancelled: boolean;
};

export type SimClockOptions = {
  /** Initial wall-clock epoch milliseconds (default fixed 2026-01-01T00:00:00Z). */
  epochMs?: number;
  /** Display refresh cadence in Hz: 60 (~16.67ms), 90 (~11.11ms), or 120 (~8.33ms). */
  refreshHz?: 60 | 90 | 120;
  /** Hard upper bound on tasks fired during a single `advanceBy` / `drain` to fail loud on livelocks. */
  maxTasksPerAdvance?: number;
};

export type GlobalClockGuard = {
  restore(): void;
};

const DEFAULT_EPOCH_MS = 1_767_225_600_000; // 2026-01-01T00:00:00.000Z
const DEFAULT_MAX_TASKS = 50_000;
const MAX_ACTIVE_TASKS = 65_536;

export class SimClock {
  private monotonicMs = 0;
  private wallOffsetMs: number;
  readonly framePeriodMs: number;
  private readonly maxTasksPerAdvance: number;

  private nextId = 1;
  private nextSeq = 1;
  private tasks = new Map<number, ScheduledTask>();
  private firedCount = 0;

  constructor(options: SimClockOptions = {}) {
    this.wallOffsetMs = options.epochMs ?? DEFAULT_EPOCH_MS;
    const hz = options.refreshHz ?? 60;
    this.framePeriodMs = 1000 / hz;
    this.maxTasksPerAdvance = options.maxTasksPerAdvance ?? DEFAULT_MAX_TASKS;
  }

  /** Monotonic uptime in milliseconds (`performance.now()` / `SystemClock.uptimeMillis()`). */
  now(): number {
    return this.monotonicMs;
  }

  /** Wall-clock epoch milliseconds (`Date.now()`). May jump independently via `skewWallClock()`. */
  epochNow(): number {
    return Math.floor(this.wallOffsetMs + this.monotonicMs);
  }

  /** Injects NTP / device clock skew without affecting monotonic uptime. */
  skewWallClock(deltaMs: number): void {
    if (!Number.isFinite(deltaMs)) throw new RangeError(`Invalid clock skew ${deltaMs}`);
    this.wallOffsetMs += deltaMs;
  }

  /** Total scheduled tasks executed since creation. */
  get executedTasks(): number {
    return this.firedCount;
  }

  /** Number of pending non-cancelled tasks across timers, rAF, idle, and bus queues. */
  get pendingCount(): number {
    return this.tasks.size;
  }

  /** Counts pending tasks matching a given kind (useful for leak invariants!). */
  pendingByKind(kind: TaskKind): number {
    let n = 0;
    for (const task of this.tasks.values()) {
      if (!task.cancelled && task.kind === kind) n++;
    }
    return n;
  }

  private schedule(kind: TaskKind, delayMs: number, fn: (nowMs: number) => void, intervalMs = 0, label = kind): number {
    if (this.tasks.size >= MAX_ACTIVE_TASKS) {
      throw new Error(`SimClock task table overflow (${MAX_ACTIVE_TASKS}) — possible timer leak (${label})`);
    }
    const clampedDelay = Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0;
    const id = this.nextId++;
    const task: ScheduledTask = {
      id,
      seq: this.nextSeq++,
      kind,
      dueMs: this.monotonicMs + clampedDelay,
      intervalMs,
      label,
      fn,
      cancelled: false,
    };
    this.tasks.set(id, task);
    return id;
  }

  setTimeout(fn: () => void, delayMs = 0, label = "timer"): number {
    return this.schedule("timer", delayMs, () => fn(), 0, label);
  }

  clearTimeout(id: number | undefined | null): void {
    if (id == null) return;
    const task = this.tasks.get(id);
    if (task) {
      task.cancelled = true;
      this.tasks.delete(id);
    }
  }

  setInterval(fn: () => void, intervalMs = 0, label = "interval"): number {
    const period = Math.max(1, Number.isFinite(intervalMs) ? intervalMs : 1);
    return this.schedule("interval", period, () => fn(), period, label);
  }

  clearInterval(id: number | undefined | null): void {
    this.clearTimeout(id);
  }

  /** Schedules a callback aligned to the next display vsync tick (or at least 1 frame ahead). */
  requestAnimationFrame(fn: (timestampMs: number) => void, jitterMs = 0): number {
    const nextFrameIndex = Math.floor(this.monotonicMs / this.framePeriodMs) + 1;
    const targetMs = nextFrameIndex * this.framePeriodMs + Math.max(0, jitterMs);
    return this.schedule("raf", Math.max(0.001, targetMs - this.monotonicMs), fn, 0, "raf");
  }

  cancelAnimationFrame(id: number | undefined | null): void {
    this.clearTimeout(id);
  }

  requestIdleCallback(fn: () => void, delayMs = 1): number {
    return this.schedule("idle", delayMs, () => fn(), 0, "idle");
  }

  cancelIdleCallback(id: number | undefined | null): void {
    this.clearTimeout(id);
  }

  /** Schedules an internal cross-thread bus delivery event on the same unified priority queue. */
  scheduleBus(delayMs: number, fn: () => void, label = "bus"): number {
    return this.schedule("bus", delayMs, () => fn(), 0, label);
  }

  private pickNextDue(limitMs: number): ScheduledTask | null {
    let best: ScheduledTask | null = null;
    for (const task of this.tasks.values()) {
      if (task.cancelled || task.dueMs > limitMs) continue;
      if (best === null || task.dueMs < best.dueMs || (task.dueMs === best.dueMs && task.seq < best.seq)) {
        best = task;
      }
    }
    return best;
  }

  /** Flushes queued JS microtasks (Promises) without advancing virtual time. */
  async flushMicrotasks(maxTurns = 64): Promise<void> {
    for (let i = 0; i < maxTurns; i++) {
      await Promise.resolve();
    }
  }

  /** Advances virtual time by `deltaMs`, firing every due task in deterministic `(dueMs, seq)` order. */
  advanceBy(deltaMs: number): number {
    if (!Number.isFinite(deltaMs) || deltaMs < 0) throw new RangeError(`SimClock.advanceBy invalid delta ${deltaMs}`);
    const targetMs = this.monotonicMs + deltaMs;
    let ran = 0;
    for (;;) {
      const next = this.pickNextDue(targetMs);
      if (next === null) break;
      if (ran >= this.maxTasksPerAdvance) {
        throw new Error(`SimClock exceeded ${this.maxTasksPerAdvance} tasks in advanceBy(${deltaMs}) — last=${next.label}`);
      }
      this.monotonicMs = next.dueMs;
      if (next.kind === "interval") {
        next.dueMs += next.intervalMs;
      } else {
        this.tasks.delete(next.id);
      }
      ran++;
      this.firedCount++;
      next.fn(this.monotonicMs);
    }
    this.monotonicMs = targetMs;
    return ran;
  }

  /** Async variant of `advanceBy` that drains JS Promise microtasks after every fired task. */
  async advanceByAsync(deltaMs: number): Promise<number> {
    if (!Number.isFinite(deltaMs) || deltaMs < 0) throw new RangeError(`SimClock.advanceByAsync invalid delta ${deltaMs}`);
    const targetMs = this.monotonicMs + deltaMs;
    let ran = 0;
    await this.flushMicrotasks(32);
    for (;;) {
      const next = this.pickNextDue(targetMs);
      if (next === null) break;
      if (ran >= this.maxTasksPerAdvance) {
        throw new Error(`SimClock exceeded ${this.maxTasksPerAdvance} tasks in advanceByAsync(${deltaMs}) — last=${next.label}`);
      }
      this.monotonicMs = next.dueMs;
      if (next.kind === "interval") {
        next.dueMs += next.intervalMs;
      } else {
        this.tasks.delete(next.id);
      }
      ran++;
      this.firedCount++;
      next.fn(this.monotonicMs);
      await this.flushMicrotasks(32);
    }
    this.monotonicMs = targetMs;
    await this.flushMicrotasks(32);
    return ran;
  }

  /**
   * Deterministically advances virtual time in bounded steps until `promise` settles,
   * failing loudly if `maxVirtualMs` elapses without progress (prevents test hangs).
   */
  async advanceUntilSettled<T>(promise: Promise<T>, maxVirtualMs = 15_000, stepMs = 50): Promise<T> {
    let settled = false;
    let rejected = false;
    let value!: T;
    let error: unknown;
    promise.then(
      (v) => {
        settled = true;
        value = v;
      },
      (e) => {
        settled = true;
        rejected = true;
        error = e;
      },
    );
    let advanced = 0;
    await this.flushMicrotasks(64);
    while (!settled && advanced < maxVirtualMs) {
      await this.advanceByAsync(stepMs);
      advanced += stepMs;
    }
    if (!settled) {
      throw new Error(`SimClock.advanceUntilSettled timed out after ${maxVirtualMs}ms virtual time (pendingTasks=${this.pendingCount()})`);
    }
    if (rejected) throw error;
    return value;
  }

  /** Advances exactly one vsync frame (plus optional stall/jitter ms). */
  stepFrame(extraStallMs = 0): number {
    return this.advanceBy(this.framePeriodMs + Math.max(0, extraStallMs));
  }

  /** Advances to the next scheduled task (if any within `maxMs`) and fires it. */
  stepNext(maxMs = 60_000): boolean {
    const next = this.pickNextDue(this.monotonicMs + maxMs);
    if (next === null) return false;
    this.advanceBy(next.dueMs - this.monotonicMs);
    return true;
  }

  /** Cancels all pending tasks (used on simulated process kill / teardown). */
  clearAll(): void {
    for (const task of this.tasks.values()) task.cancelled = true;
    this.tasks.clear();
  }

  /**
   * Installs this virtual clock & optional `SimRng` over global timers/clocks/Math.random for the
   * duration of a simulation run so untouched production code executes deterministically.
   */
  installGlobals(rng?: SimRng): GlobalClockGuard {
    const g = globalThis as Record<string, unknown>;
    const origDateNow = Date.now;
    const origPerfNow = performance.now.bind(performance);
    const origMathRandom = Math.random;
    const origSetTimeout = g.setTimeout;
    const origClearTimeout = g.clearTimeout;
    const origSetInterval = g.setInterval;
    const origClearInterval = g.clearInterval;
    const origRaf = g.requestAnimationFrame;
    const origCancelRaf = g.cancelAnimationFrame;
    const origIdle = g.requestIdleCallback;
    const origCancelIdle = g.cancelIdleCallback;

    Date.now = () => this.epochNow();
    performance.now = () => this.now();
    if (rng) Math.random = () => rng.nextFloat();

    g.setTimeout = (fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) =>
      this.setTimeout(() => fn(...args), delay ?? 0, "global.setTimeout");
    g.clearTimeout = (id: number | undefined | null) => this.clearTimeout(id);
    g.setInterval = (fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) =>
      this.setInterval(() => fn(...args), delay ?? 0, "global.setInterval");
    g.clearInterval = (id: number | undefined | null) => this.clearInterval(id);
    g.requestAnimationFrame = (cb: (ts: number) => void) => this.requestAnimationFrame(cb);
    g.cancelAnimationFrame = (id: number | undefined | null) => this.cancelAnimationFrame(id);
    g.requestIdleCallback = (cb: () => void) => this.requestIdleCallback(cb);
    g.cancelIdleCallback = (id: number | undefined | null) => this.cancelIdleCallback(id);

    let restored = false;
    return {
      restore: () => {
        if (restored) return;
        restored = true;
        this.clearAll();
        Date.now = origDateNow;
        performance.now = origPerfNow;
        Math.random = origMathRandom;
        g.setTimeout = origSetTimeout;
        g.clearTimeout = origClearTimeout;
        g.setInterval = origSetInterval;
        g.clearInterval = origClearInterval;
        if (origRaf === undefined) delete g.requestAnimationFrame;
        else g.requestAnimationFrame = origRaf;
        if (origCancelRaf === undefined) delete g.cancelAnimationFrame;
        else g.cancelAnimationFrame = origCancelRaf;
        if (origIdle === undefined) delete g.requestIdleCallback;
        else g.requestIdleCallback = origIdle;
        if (origCancelIdle === undefined) delete g.cancelIdleCallback;
        else g.cancelIdleCallback = origCancelIdle;
      },
    };
  }
}
