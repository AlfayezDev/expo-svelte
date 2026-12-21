import { requireOptionalNativeModule } from "./fabric/deps-expo.ts";
import { Platform } from "./fabric/deps-rn.ts";

type AndroidHoldModule = {
  setViewportHold?: (tag: number, minDp: number, maxDp: number, generation: number, timeoutMs: number) => boolean;
  clearViewportHold?: (tag: number) => boolean;
};

type IosHoldModule = {
  setViewportHold?: (tag: number, minPt: number, maxPt: number, generation: number, timeoutMs: number, horizontal: boolean) => boolean;
  clearViewportHold?: (tag: number) => boolean;
};

let androidMod: AndroidHoldModule | null | undefined;
let iosDirectMod: AndroidHoldModule | null | undefined;
let iosMod: IosHoldModule | null | undefined;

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
    androidMod ??= requireOptionalNativeModule<AndroidHoldModule>("SvelteEngine");
    androidMod?.setViewportHold?.(tag, minDp, maxDp, generation, timeoutMs);
  } else if (Platform.OS === "ios") {
    iosDirectMod ??= requireOptionalNativeModule<AndroidHoldModule>("SvelteDirect");
    if (iosDirectMod?.setViewportHold) {
      iosDirectMod.setViewportHold(tag, minDp, maxDp, generation, timeoutMs);
      return;
    }
    iosMod ??= requireOptionalNativeModule<IosHoldModule>("SvelteScrollDrive");
    iosMod?.setViewportHold?.(tag, minDp, maxDp, generation, timeoutMs, horizontal);
  }
}

/** Disarms native viewport-hold on a scroll view (programmatic jumps, unmount, disabled). */
export function clearNativeViewportHold(tag: number): void {
  if (tag <= 0) return;
  if (Platform.OS === "android") {
    androidMod ??= requireOptionalNativeModule<AndroidHoldModule>("SvelteEngine");
    androidMod?.clearViewportHold?.(tag);
  } else if (Platform.OS === "ios") {
    iosDirectMod ??= requireOptionalNativeModule<AndroidHoldModule>("SvelteDirect");
    if (iosDirectMod?.clearViewportHold) {
      iosDirectMod.clearViewportHold(tag);
      return;
    }
    iosMod ??= requireOptionalNativeModule<IosHoldModule>("SvelteScrollDrive");
    iosMod?.clearViewportHold?.(tag);
  }
}
