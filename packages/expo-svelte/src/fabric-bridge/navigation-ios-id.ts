/**
 * iOS transitional `nativeID="svelte:..."` encoder consuming canonical `NavSpec` IR (`src/nav-spec.ts`).
 * Keeps Android Direct Engine binary nav wire and iOS `ExpoSvelteID.cpp` 100% locked in parity until Stage B.
 */
export { encodeNavSpecToNativeId, normalizeNavSpec, type NavSpec } from "../nav-spec.ts";
