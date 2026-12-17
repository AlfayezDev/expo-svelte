import { Platform } from "./fabric/deps-rn.ts";

type AndroidHoldModule = {
  setViewportHold?: (tag: number, minDp: number, maxDp: number, generation: number, timeoutMs: number) => boolean;
  clearViewportHold?: (tag: number) => boolean;
};

type IosHoldModule = {
  setViewportHold?: (tag: number, minPt: number, maxPt: number, generation: number, timeoutMs: number, horizontal: boolean) => boolean;
  clearViewportHold?: (tag: number) => boolean;
};

let resolved = false;
let androidMod: AndroidHoldModule | null = null;
let iosMod: IosHoldModule | null = null;

function resolveNative(): void {
  if (resolved) return;
  resolved = true;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy optional native module lookup
    const core = require("expo-modules-core") as { requireOptionalNativeModule?: <T>(name: string) => T | null };
    if (Platform.OS === "android") {
      androidMod = core.requireOptionalNativeModule?.<AndroidHoldModule>("SvelteEngine") ?? null;
    } else if (Platform.OS === "ios") {
      iosMod = core.requireOptionalNativeModule?.<IosHoldModule>("SvelteScrollDrive") ?? null;
    }
  } catch {
    androidMod = null;
    iosMod = null;
  }
}

export const DEFAULT_VIEWPORT_HOLD_TIMEOUT_MS = 48;

/**
 * Updates the native ScrollView viewport-hold committed range (`minDp`/`maxDp`, `-1` for unbounded)
 * in strict causal order behind the Fabric mount commit (#169). No-op when native module is absent.
 */
export function setNativeViewportHold(
  tag: number,
  minDp: number,
  maxDp: number,
  generation: number,
  horizontal: boolean,
  timeoutMs = DEFAULT_VIEWPORT_HOLD_TIMEOUT_MS,
): void {
  if (tag <= 0) return;
  resolveNative();
  if (Platform.OS === "android") {
    androidMod?.setViewportHold?.(tag, minDp, maxDp, generation, timeoutMs);
  } else if (Platform.OS === "ios") {
    iosMod?.setViewportHold?.(tag, minDp, maxDp, generation, timeoutMs, horizontal);
  }
}

/** Disarms native viewport-hold on a scroll view (programmatic jumps, unmount, disabled). */
export function clearNativeViewportHold(tag: number): void {
  if (tag <= 0) return;
  resolveNative();
  if (Platform.OS === "android") {
    androidMod?.clearViewportHold?.(tag);
  } else if (Platform.OS === "ios") {
    iosMod?.clearViewportHold?.(tag);
  }
}
