// Imported first by every file of tests/web-apis/fetch: registers the shared Flow-free React Native shims (`tests/support/rn-network-shims.ts`) and starts the fake native HTTP module.
import { afterAll, beforeAll } from "bun:test";
import { rmSync } from "node:fs";
import { setNativeModule } from "../../../../src/fetch/module.ts";
import { installRnNetworkShims, makeRnBlob, RnBlob, RnFormData, rnReads, RnXhr } from "../../../support/rn-network-shims.ts";
import { startFake } from "./fake-native.ts";

installRnNetworkShims();

export const fake = await startFake();
// The fake's directory of object-URL files lives for the run: the process removes it when it ends.
process.on("exit", () => rmSync(fake.blobDirectory, { recursive: true, force: true }));

/**
 * Makes the fake the library's native module for the file that calls it (at the top level), and takes it away when the file is done. It is set when the file loads, for the Blobs a
 * `describe` builds while the tests are collected, and again before the file's first test.
 */
export function fetchFake(): typeof fake {
  setNativeModule(fake.module);
  beforeAll(() => setNativeModule(fake.module));
  afterAll(() => setNativeModule(undefined));
  return fake;
}

/**
 * Puts back `URL.createObjectURL` and `revokeObjectURL` when the file is done: `patchObjectURLs()` replaces them with the library's, which a test of Blob URLs or of `xhr.send` calls.
 * Call it at the top level, before the patch.
 */
export function restoreObjectURLs(): void {
  const URLClass = URL as unknown as { createObjectURL: (blob: unknown) => string; revokeObjectURL: (url: string) => void };
  const originals = { create: URLClass.createObjectURL, revoke: URLClass.revokeObjectURL };
  afterAll(() => { URLClass.createObjectURL = originals.create; URLClass.revokeObjectURL = originals.revoke; });
}

export { makeRnBlob, RnBlob, RnFormData, rnReads, RnXhr };
