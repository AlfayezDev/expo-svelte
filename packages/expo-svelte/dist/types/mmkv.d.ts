/**
 * `expo-svelte/mmkv`: react-native-mmkv's `createMMKV` and its types, for storage of the app's own (typed values, encryption, several instances),
 * `localStorageMMKV()` (the instance `localStorage` keeps its data in), and synchronous first-frame snapshot hydration helpers
 * (`hydrateSync`, `saveSnapshot`, `clearSnapshot`) for zero-spinner cold start.
 */
import type { MMKV } from "react-native-mmkv";
import { localStorageMMKV } from "./local-storage.js";
export { createMMKV } from "react-native-mmkv";
export type { Configuration, MMKV, Mode } from "react-native-mmkv";
export { localStorageMMKV };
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
export declare function hydrateSync<T>(key: string, fallback: T, options?: HydrateOptions<T>): T;
/** Persists a JSON snapshot synchronously to MMKV for instant `hydrateSync` on the next cold start. */
export declare function saveSnapshot<T>(key: string, value: T, store?: MMKV): boolean;
/** Removes a persisted snapshot from MMKV. */
export declare function clearSnapshot(key: string, store?: MMKV): void;
