import { requireOptionalNativeModule } from "./runtime/deps-expo.ts";
import { Platform } from "./runtime/deps-rn.ts";

type DirectHoldModule = {
  setViewportHold?: (tag: number, minDp: number, maxDp: number, generation: number, timeoutMs: number) => boolean;
  clearViewportHold?: (tag: number) => boolean;
};

let androidMod: DirectHoldModule | null | undefined;
let iosDirectMod: DirectHoldModule | null | undefined;

export const DEFAULT_VIEWPORT_HOLD_TIMEOUT_MS = 48;

/**
 * Updates the native ScrollView viewport-hold committed range (`minDp`/`maxDp`, `-1` for unbounded)
 * in strict causal order behind the mount commit. No-op when the native module is absent.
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
  if (Platform.OS === "android") {
    androidMod ??= requireOptionalNativeModule<DirectHoldModule>("SvelteEngine");
    androidMod?.setViewportHold?.(tag, minDp, maxDp, generation, timeoutMs);
  } else if (Platform.OS === "ios") {
    iosDirectMod ??= requireOptionalNativeModule<DirectHoldModule>("SvelteDirect");
    iosDirectMod?.setViewportHold?.(tag, minDp, maxDp, generation, timeoutMs);
  }
}

/** Disarms native viewport-hold on a scroll view (programmatic jumps, unmount, disabled). */
export function clearNativeViewportHold(tag: number): void {
  if (tag <= 0) return;
  if (Platform.OS === "android") {
    androidMod ??= requireOptionalNativeModule<DirectHoldModule>("SvelteEngine");
    androidMod?.clearViewportHold?.(tag);
  } else if (Platform.OS === "ios") {
    iosDirectMod ??= requireOptionalNativeModule<DirectHoldModule>("SvelteDirect");
    iosDirectMod?.clearViewportHold?.(tag);
  }
}
