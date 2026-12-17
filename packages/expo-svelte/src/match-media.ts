import { parseMediaQuery, type MediaSource, type MediaState, type ParsedMediaQuery } from "./media-query.ts";
import { Appearance, Dimensions, Platform } from "./platform.ts";
import { getColorSchemeOverride, onColorSchemeOverride } from "./color-scheme-state.ts";
import { accessibilityInfo, AccessibilitySetting, MediaEventSource, reducedMotionSetting } from "./reduced-motion.ts";

/**
 * `window.matchMedia` on the device (`polyfills.ts` installs a function that loads this file on its first call). A `MediaQueryList` answers `matches` from the system's current state, and tells its
 * listeners when the answer flips. What a query reads is in `media-query.ts`; this file is where the device's state comes from and where the listening happens.
 */

const reducedMotion = reducedMotionSetting;

// iOS's Increase Contrast ("darker system colors") and Android's high contrast text are the two contrast settings React Native exposes; they are `prefers-contrast: more`.
const highContrast = new AccessibilitySetting(
  () => (Platform.OS === "android" ? accessibilityInfo()?.isHighTextContrastEnabled() : accessibilityInfo()?.isDarkerSystemColorsEnabled()) ?? Promise.resolve(false),
  (changed) =>
    (Platform.OS === "android"
      ? accessibilityInfo()?.addEventListener("highTextContrastChanged", changed)
      : accessibilityInfo()?.addEventListener("darkerSystemColorsChanged", changed)) ?? { remove() {} },
);

// iOS's Smart Invert and Android's color inversion, and iOS's Reduce Transparency (Android has no such setting: React Native answers `false`, and the event never comes).
const invertedColors = new AccessibilitySetting(
  () => accessibilityInfo()?.isInvertColorsEnabled() ?? Promise.resolve(false),
  (changed) => accessibilityInfo()?.addEventListener("invertColorsChanged", changed) ?? { remove() {} },
);

const reducedTransparency = new AccessibilitySetting(
  () => accessibilityInfo()?.isReduceTransparencyEnabled() ?? Promise.resolve(false),
  (changed) => accessibilityInfo()?.addEventListener("reduceTransparencyChanged", changed) ?? { remove() {} },
);

const sources: Record<MediaSource, MediaEventSource> = {
  window: new MediaEventSource(() => {
    const subscription = Dimensions.addEventListener("change", () => sources.window.notify());
    return () => subscription.remove();
  }),
  appearance: new MediaEventSource(() => {
    const subscription = Appearance.addChangeListener(() => sources.appearance.notify());
    const unsubOverride = onColorSchemeOverride(() => sources.appearance.notify());
    return () => {
      subscription.remove();
      unsubOverride();
    };
  }),
  motion: reducedMotion.source,
  contrast: highContrast.source,
  inverted: invertedColors.source,
  transparency: reducedTransparency.source,
};

/** The settings a query may read, by source: one is asked about when a list for a query that reads it is made. */
const settings: Partial<Record<MediaSource, AccessibilitySetting>> = { motion: reducedMotion, contrast: highContrast, inverted: invertedColors, transparency: reducedTransparency };

/** The device's state, read when a query asks for a field and not before. The window's `scale` is `PixelRatio.get()`: that reads it from `Dimensions`, as does the screen's size. */
const state: MediaState = {
  get width() {
    return Dimensions.get("window").width;
  },
  get height() {
    return Dimensions.get("window").height;
  },
  get screenWidth() {
    return Dimensions.get("screen").width;
  },
  get screenHeight() {
    return Dimensions.get("screen").height;
  },
  get scale() {
    return Dimensions.get("window").scale;
  },
  get colorScheme() {
    const override = getColorSchemeOverride();
    if (override !== null) return override;
    return Appearance.getColorScheme() === "dark" ? "dark" : "light";
  },
  get reducedMotion() {
    return reducedMotion.read();
  },
  get highContrast() {
    return highContrast.read();
  },
  get invertedColors() {
    return invertedColors.read();
  },
  get reducedTransparency() {
    return reducedTransparency.read();
  },
};

type Listener = ((this: MediaQueryList, event: MediaQueryListEvent) => unknown) | { handleEvent(event: MediaQueryListEvent): unknown };

/** What a `change` listener is given: `matches` and `media` of the list, as the DOM's event has them. */
export class MediaQueryListEvent {
  readonly type: string;
  readonly matches: boolean;
  readonly media: string;
  readonly timeStamp = Date.now();
  readonly bubbles = false;
  readonly cancelable = false;
  readonly composed = false;
  readonly isTrusted = false;
  defaultPrevented = false;
  cancelBubble = false;
  target: MediaQueryList | null = null;
  currentTarget: MediaQueryList | null = null;

  constructor(type: string, init: { matches?: boolean; media?: string } = {}) {
    this.type = type;
    this.matches = init.matches ?? false;
    this.media = init.media ?? "";
  }

  composedPath(): never[] {
    return [];
  }

  preventDefault(): void {}
  stopPropagation(): void {}
  stopImmediatePropagation(): void {}
}

interface Entry {
  readonly listener: Listener;
  readonly once: boolean;
  /** The one that `onchange` holds. */
  readonly property: boolean;
  /** Takes the entry's abort listener off its signal, for an entry that was added with one. */
  release?: () => void;
}

/**
 * The browser's `MediaQueryList`: `matches` is read from the system each time. While the list has a listener (`addEventListener("change", …)`, `addListener`, `onchange`) it listens to the
 * system sources its query reads, and dispatches a `change` event when `matches` differs from what the last event (or the first listener) saw. The last listener to go removes them.
 */
export class MediaQueryList {
  readonly #query: ParsedMediaQuery;
  #entries: Entry[] = [];
  #onchange: ((this: MediaQueryList, event: MediaQueryListEvent) => unknown) | null = null;
  #last = false;
  #listening: (() => void)[] | undefined;
  readonly #recheck = () => {
    const matches = this.matches;
    if (matches === this.#last) return;
    this.#last = matches;
    this.dispatchEvent(new MediaQueryListEvent("change", { matches, media: this.media }));
  };

  constructor(query: ParsedMediaQuery) {
    this.#query = query;
    // Asked for now, so the answer is there by the time something reads it.
    for (const name of query.sources) settings[name]?.refresh();
  }

  get media(): string {
    return this.#query.media;
  }

  get matches(): boolean {
    return this.#query.matches(state);
  }

  get onchange(): ((this: MediaQueryList, event: MediaQueryListEvent) => unknown) | null {
    return this.#onchange;
  }

  set onchange(handler: ((this: MediaQueryList, event: MediaQueryListEvent) => unknown) | null) {
    const callable = typeof handler === "function" ? handler : null;
    this.#onchange = callable;
    const held = this.#entries.findIndex((entry) => entry.property);
    if (callable === null) {
      if (held >= 0) this.#entries.splice(held, 1);
      this.#sleep();
    } else if (held < 0) {
      this.#entries.push({ listener: (event) => this.#onchange?.call(this, event), once: false, property: true });
      this.#wake();
    }
  }

  addEventListener(type: string, listener: Listener | null, options?: boolean | { once?: boolean; signal?: AbortSignal }): void {
    if (type !== "change" || listener === null || listener === undefined || this.#entries.some((entry) => entry.listener === listener)) return;
    const given = typeof options === "object" && options !== null ? options : undefined;
    const signal = given?.signal;
    // A signal that has aborted already adds nothing; one that aborts later takes the listener away (and the system's listeners, if it was the last).
    if (signal?.aborted) return;
    const entry: Entry = { listener, once: given?.once === true, property: false };
    if (signal) {
      const abort = () => this.#remove(entry);
      signal.addEventListener("abort", abort, { once: true });
      entry.release = () => signal.removeEventListener("abort", abort);
    }
    this.#entries.push(entry);
    this.#wake();
  }

  removeEventListener(type: string, listener: Listener | null): void {
    if (type !== "change") return;
    const entry = this.#entries.find((candidate) => candidate.listener === listener && !candidate.property);
    if (entry) this.#remove(entry);
  }

  /** Deprecated, and what older code and libraries still call: `addEventListener("change", listener)`. */
  addListener(listener: Listener | null): void {
    this.addEventListener("change", listener);
  }

  removeListener(listener: Listener | null): void {
    this.removeEventListener("change", listener);
  }

  dispatchEvent(event: MediaQueryListEvent): boolean {
    if (event.type !== "change") return true;
    if (event instanceof MediaQueryListEvent) {
      event.target = this;
      event.currentTarget = this;
    }
    for (const entry of [...this.#entries]) {
      if (!this.#entries.includes(entry)) continue;
      if (entry.once) this.#remove(entry);
      try {
        if (typeof entry.listener === "function") entry.listener.call(this, event);
        else entry.listener.handleEvent(event);
      } catch (error) {
        // One listener's error is not another's: it is thrown where the host reports uncaught errors.
        setTimeout(() => { throw error; }, 0);
      }
    }
    if (event instanceof MediaQueryListEvent) event.currentTarget = null;
    return true;
  }

  get [Symbol.toStringTag](): string {
    return "MediaQueryList";
  }

  #remove(entry: Entry): void {
    const at = this.#entries.indexOf(entry);
    if (at < 0) return;
    this.#entries.splice(at, 1);
    entry.release?.();
    this.#sleep();
  }

  #wake(): void {
    if (this.#listening !== undefined || this.#entries.length === 0) return;
    this.#listening = [...this.#query.sources].map((name) => sources[name].add(this.#recheck));
    // Sources are active before the baseline read, so it does not start a second
    // unobserved accessibility query. Promise answers notify on the next microtask.
    this.#last = this.matches;
  }

  #sleep(): void {
    if (this.#listening === undefined || this.#entries.length > 0) return;
    for (const stop of this.#listening) stop();
    this.#listening = undefined;
  }
}

/** `window.matchMedia(query)`: the list for a media query string. */
export function matchMedia(...args: [query: string] | []): MediaQueryList {
  if (args.length === 0) throw new TypeError("Failed to execute 'matchMedia': 1 argument required, but only 0 present.");
  return new MediaQueryList(parseMediaQuery(String(args[0])));
}
