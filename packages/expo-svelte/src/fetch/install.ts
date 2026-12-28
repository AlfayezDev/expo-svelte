import { installAbortStatics } from "./abort.ts";
import { optionalNative } from "./module.ts";

/**
 * What `polyfills.ts` calls, on the first read of one of the globals it made lazy: the global's value. That is Expo Svelte's own object when the app's binary has the native module
 * `SvelteFetch` (found by one registry lookup, the first time), and what the runtime had (Expo's `fetch`, React Native's `Blob`, ...) when it has not: an app that updated its JavaScript
 * without rebuilding keeps working. All eight come from the same side, whichever is read first. Loading the implementation, patching `URL.createObjectURL` and adding
 * `AbortSignal.timeout` and `AbortSignal.any` where they are missing, and teaching React Native's XMLHttpRequest to send our Blobs (`xhr.ts`) happen then too, never at boot.
 */
export const FETCH_GLOBALS = ["fetch", "Headers", "Request", "Response", "Blob", "File", "FileReader", "FormData"] as const;
export type FetchGlobal = (typeof FETCH_GLOBALS)[number];

let ours: Record<FetchGlobal, unknown> | null | undefined;

// The values are settled before anything else of the activation runs. Loading React Native's XMLHttpRequest (for `patchXHRSend`) reads `global.Blob` while that module
// initializes, which is a read of one of these globals in the middle of their activation: with nothing settled yet it activated again, required the half-loaded XHR
// module and threw, and the throw went out through whatever had read the first global. quick-crypto's dependencies read `Blob` while they load, so on the device the
// first read of `crypto` failed this way (14 Nov 2026). A read during the activation now gets the library's values.
function activate(): Record<FetchGlobal, unknown> | null {
  if (optionalNative() === null) return null;
  /* eslint-disable @typescript-eslint/no-require-imports -- required on first use */
  if (typeof globalThis.ReadableStream !== "function") {
    globalThis.ReadableStream = (require("./readable-stream.ts") as typeof import("./readable-stream.ts")).ReadableStream as unknown as typeof globalThis.ReadableStream;
  }
  const layer = require("./index.ts") as typeof import("./index.ts");
  ours = { fetch: layer.fetch, Headers: layer.Headers, Request: layer.Request, Response: layer.Response, Blob: layer.Blob, File: layer.File, FileReader: layer.FileReader, FormData: layer.FormData };
  try {
    (require("./url.ts") as typeof import("./url.ts")).patchObjectURLs();
    (require("./xhr.ts") as typeof import("./xhr.ts")).patchXHRSend();
    /* eslint-enable @typescript-eslint/no-require-imports */
    installAbortStatics();
  } catch (err) {
    ours = undefined;
    throw err;
  }
  return ours;
}

function rnFallbackGlobal(name: FetchGlobal): unknown {
  /* eslint-disable @typescript-eslint/no-require-imports -- fallback only when SvelteFetch AND Expo runtime are both absent */
  switch (name) {
    case "fetch": return require("react-native/Libraries/Network/fetch").fetch;
    case "Headers": return require("react-native/Libraries/Network/fetch").Headers;
    case "Request": return require("react-native/Libraries/Network/fetch").Request;
    case "Response": return require("react-native/Libraries/Network/fetch").Response;
    case "Blob": return require("react-native/Libraries/Blob/Blob").default;
    case "File": return require("react-native/Libraries/Blob/File").default;
    case "FileReader": return require("react-native/Libraries/Blob/FileReader").default;
    case "FormData": return require("react-native/Libraries/Network/FormData").default;
  }
  /* eslint-enable @typescript-eslint/no-require-imports */
}

export function resolveGlobal(name: FetchGlobal, previous: PropertyDescriptor | undefined): unknown {
  if (ours === undefined) ours = activate();
  if (ours !== null) return ours[name];
  if (previous) return previous.get ? previous.get.call(globalThis) : previous.value;
  return rnFallbackGlobal(name);
}
