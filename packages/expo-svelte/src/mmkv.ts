/**
 * `expo-svelte/mmkv`: react-native-mmkv's `createMMKV` and its types, for storage of the app's own (typed values, encryption, several instances),
 * `localStorageMMKV()` (the instance `localStorage` keeps its data in), and synchronous first-frame snapshot hydration helpers
 * (`hydrateSync`, `saveSnapshot`, `clearSnapshot`) for zero-spinner cold start.
 */
import type { MMKV } from "react-native-mmkv";
import { localStorageMMKV } from "./local-storage.ts";

export { createMMKV } from "react-native-mmkv";
export type { Configuration, MMKV, Mode } from "react-native-mmkv";
export { localStorageMMKV };

const SNAPSHOT_PREFIX = "__svelte_snap__:";

export type HydrateOptions<T> = {
  /** Custom MMKV instance; defaults to `localStorageMMKV()` to avoid opening extra MMKV files on cold boot. */
  store?: MMKV;
  /** Optional schema validator; if it returns false, `hydrateSync` fails closed to `fallback`. */
  validate?: (value: unknown) => value is T;
};

/**
 * Synchronously reads a cached JSON snapshot from MMKV on frame 0 so initial screens render real cached
 * content immediately without a loading spinner. Fail-closed: returns `fallback` on miss, corrupt JSON,
 * validator failure, or missing native MMKV.
 */
export function hydrateSync<T>(key: string, fallback: T, options?: HydrateOptions<T>): T {
  try {
    const store = options?.store ?? localStorageMMKV();
    const raw = store.getString(`${SNAPSHOT_PREFIX}${key}`);
    if (raw === undefined || raw === "") return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (options?.validate && !options.validate(parsed)) return fallback;
    return parsed as T;
  } catch {
    return fallback;
  }
}

/** Persists a JSON snapshot synchronously to MMKV for instant `hydrateSync` on the next cold start. */
export function saveSnapshot<T>(key: string, value: T, store?: MMKV): boolean {
  try {
    const target = store ?? localStorageMMKV();
    target.set(`${SNAPSHOT_PREFIX}${key}`, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** Removes a persisted snapshot from MMKV. */
export function clearSnapshot(key: string, store?: MMKV): void {
  try {
    const target = store ?? localStorageMMKV();
    target.remove(`${SNAPSHOT_PREFIX}${key}`);
  } catch {
    // Missing native MMKV or storage error during cleanup.
  }
}
