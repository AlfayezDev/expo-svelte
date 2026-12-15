/**
 * `globalThis.crypto` on the device: full Web Crypto (`getRandomValues`, `randomUUID`, `subtle`)
 * backed by `react-native-quick-crypto` (Nitro C++ / OpenSSL, a direct dependency of `expo-svelte`).
 *
 * `polyfills.ts` defines the global lazily so the module does not load until `crypto` is first read,
 * and Android autolinking defers loading `libQuickCrypto.so` until first use (`DeferredNitroPackage`).
 */
import { mark } from "./boot-marks.ts";

export function loadCrypto(): Crypto {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- required on the first read of `crypto`
  const quick = require("react-native-quick-crypto") as Partial<Crypto>;
  if (typeof quick.getRandomValues !== "function" || typeof quick.randomUUID !== "function" || !quick.subtle) {
    throw new Error("`crypto` requires `react-native-quick-crypto`'s native module: rebuild the native app (`npx expo prebuild` / `expo run`).");
  }
  const crypto: Crypto = { getRandomValues: quick.getRandomValues, randomUUID: quick.randomUUID, subtle: quick.subtle };
  Object.defineProperty(crypto, Symbol.toStringTag, { value: "Crypto", configurable: true });
  mark("crypto");
  return crypto;
}
