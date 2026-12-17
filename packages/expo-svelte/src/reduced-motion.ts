import type * as ReactNative from "react-native";
import { createSubscriber } from "svelte/reactivity";

/** A change of a system source, shared by every list that listens: the native listener is added with the first and removed with the last. */
export class MediaEventSource {
  readonly #listeners = new Set<() => void>();
  #stop: (() => void) | undefined;
  readonly #start: () => () => void;

  constructor(start: () => () => void) {
    this.#start = start;
  }

  get active(): boolean {
    return this.#listeners.size > 0;
  }

  add(listener: () => void): () => void {
    this.#listeners.add(listener);
    if (this.#listeners.size === 1) this.#stop = this.#start();
    return () => {
      if (!this.#listeners.delete(listener) || this.#listeners.size > 0) return;
      this.#stop?.();
      this.#stop = undefined;
    };
  }

  notify(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

/** React Native's accessibility info, loaded on first use. */
export function accessibilityInfo(): typeof ReactNative.AccessibilityInfo | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- required on first use so boot pays nothing
    const loaded = require("react-native/Libraries/Components/AccessibilityInfo/AccessibilityInfo") as { default?: typeof ReactNative.AccessibilityInfo } & Partial<typeof ReactNative.AccessibilityInfo>;
    return loaded?.default ?? (typeof loaded?.isReduceMotionEnabled === "function" ? (loaded as typeof ReactNative.AccessibilityInfo) : undefined);
  } catch {
    return undefined;
  }
}

/**
 * An accessibility setting React Native only answers asynchronously (`isReduceMotionEnabled()` is a promise). It is `false` until the system has answered, and then the answer, kept current by the
 * setting's change event while a list listens. Queries, native events and listener lifetimes share an order: only the newest may publish.
 */
export class AccessibilitySetting {
  value = false;
  readonly source: MediaEventSource;
  readonly #ask: () => Promise<boolean>;
  #pending: number | undefined;
  #version = 0;

  constructor(ask: () => Promise<boolean>, listen: (changed: (value: boolean) => void) => { remove(): void }) {
    this.#ask = ask;
    this.source = new MediaEventSource(() => {
      // A read made while nothing listened may still be pending (or never settle).
      // Do not let it suppress the fresh query for this subscription.
      this.#invalidate();
      let active = true;
      const subscription = listen((value) => {
        if (!active) return; // A native event may already have been queued before removal.
        this.#invalidate();
        this.#set(value);
      });
      this.refresh();
      return () => {
        active = false;
        this.#invalidate();
        subscription.remove();
      };
    });
  }

  #invalidate(): void {
    this.#version++;
    this.#pending = undefined;
  }

  #set(value: boolean): void {
    if (value === this.value) return;
    this.value = value;
    this.source.notify();
  }

  refresh(): void {
    if (this.#pending !== undefined) return;
    const version = ++this.#version;
    let answer: Promise<boolean>;
    try {
      answer = this.#ask();
    } catch {
      return;
    }
    this.#pending = version;
    answer.then(
      (value) => {
        if (this.#pending === version) this.#pending = undefined;
        if (version === this.#version) this.#set(value === true);
      },
      () => { if (this.#pending === version) this.#pending = undefined; },
    );
  }

  read(): boolean {
    if (!this.source.active) this.refresh();
    return this.value;
  }
}

/** Shared reduced-motion setting consumed by both `window.matchMedia` and `css/runtime.ts` (one lazy `AccessibilityInfo` listener). */
export const reducedMotionSetting = new AccessibilitySetting(
  () => accessibilityInfo()?.isReduceMotionEnabled() ?? Promise.resolve(false),
  (changed) => accessibilityInfo()?.addEventListener("reduceMotionChanged", changed) ?? { remove() {} },
);

const subscribeReducedMotion = createSubscriber((update) => reducedMotionSetting.source.add(update));

/** Reactive read of the system reduce-motion setting; loads `AccessibilityInfo` only when a template or CSS rule reads it. */
export function readReducedMotion(): boolean {
  subscribeReducedMotion();
  return reducedMotionSetting.read();
}
