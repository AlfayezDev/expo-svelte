// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- a script of `declare module`s: it cannot be imported, only referenced
/// <reference path="./runtime/react-native-internals.d.ts" />
import { mark } from "./boot-marks.ts";
import "./expo-runtime.ts"; // Expo's WinterCG runtime: the standard `URL` the router needs
import "./intl.ts"; // lazy: `mark("intl")` fires on the first Intl.PluralRules/RelativeTimeFormat/ListFormat/Locale access
import { defineLazyGlobal } from "./lazy-global.ts";
import { installDirectionBridge } from "./direction.ts";
import { installNavigator } from "./navigator.ts";
import { ResizeObserver as NativeResizeObserver } from "./resize-observer.ts";
import { installWindowEvents } from "./window-events.ts";

if (!("toSorted" in Array.prototype)) Object.defineProperty(Array.prototype, "toSorted", {
  value(this: unknown[], compare?: (a: unknown, b: unknown) => number) { return [...this].sort(compare); },
  writable: true,
  configurable: true,
});

// Window focus/blur/visibilitychange events (mapped lazily to AppState) and `window.open(url)`.
installWindowEvents(window as unknown as Record<string, unknown>);
// `window.matchMedia`, which Svelte's `MediaQuery` and `svelte/motion`'s `prefersReducedMotion` call and so does code shared with the web (React Native has none). What is installed is a function
// that loads the implementation (`match-media.ts`: the query parser and the system sources) on its first call, so the boot reads nothing from the system and loads none of it.
if (typeof window.matchMedia !== "function") {
  let implementation: typeof import("./match-media.ts") | undefined;
  Object.assign(window, {
    matchMedia(...args: [query: string]) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- required on the first call
      implementation ??= require("./match-media.ts") as typeof import("./match-media.ts");
      return implementation.matchMedia(...args);
    },
  });
}
// `fetch`, `Headers`, `Request`, `Response`, `Blob`, `File`, `FileReader` and `FormData` are Expo Svelte's own (`fetch/`), not Expo's `expo/fetch` and React Native's, when the app's binary has
// the native module `SvelteFetch`. Why ours replaces `expo/fetch`: one native module owns both the request and the bytes of every Blob. A response read as a Blob stays in native code (Expo's
// `fetch` reads the body into JavaScript and copies it back into React Native's Blob store, and React Native's Blob reads out only as base64 through its FileReader); a Blob is sliced, joined
// and uploaded as segments of native memory (Expo's `fetch` reads a Blob body into JavaScript before it sends it); a binary body goes to native code as bytes, never as base64; and a multipart
// body is one native Blob of strings and the files' own segments, built without copying a file through JavaScript.
// Each global is a getter that settles on the first read, so none of it is loaded, or even looked up in the module registry, while the app boots (`fetch/install.ts` decides on that first
// read; a binary without the module gets what the runtime installed above). A library that tests for `Blob`, `File` or `FormData` when it loads reads one of them then, and loads the layer
// then. This file runs on a device only: the web build never imports it.
for (const name of ["fetch", "Headers", "Request", "Response", "Blob", "File", "FileReader", "FormData"] as const) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  if (previous && !previous.configurable) continue;
  const enumerable = previous?.enumerable ?? false;
  const settle = (value: unknown): unknown => {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable });
    return value;
  };
  Object.defineProperty(globalThis, name, {
    configurable: true,
    enumerable,
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- required on the first read
    get: () => settle((require("./fetch/install.ts") as typeof import("./fetch/install.ts")).resolveGlobal(name, previous)),
    set: settle,
  });
}

// `ReadableStream`: Hermes lacks `ReadableStream`, which `fetch/` (`NativeBodySource.stream`, `pullStream`, `Blob.stream`)
// and user code (`res.body.getReader()`) use. Guard on `typeof ... !== "function"` and configurable descriptor (never
// `lazy-global.ts`'s `in` trap when a runtime defines `ReadableStream: undefined`), and load `./fetch/readable-stream.ts`
// directly without routing through `fetch/install.ts` (`optionalNative()`, `url.ts`, `xhr.ts`) so boot stays lazy
// (`loadedAtBoot === []`) and old binaries without `SvelteFetch` still get `ReadableStream`.
{
  const previous = Object.getOwnPropertyDescriptor(globalThis, "ReadableStream");
  if ((!previous || previous.configurable) && typeof globalThis.ReadableStream !== "function") {
    const enumerable = previous?.enumerable ?? false;
    const settle = (value: unknown): unknown => {
      Object.defineProperty(globalThis, "ReadableStream", { value, writable: true, configurable: true, enumerable });
      return value;
    };
    Object.defineProperty(globalThis, "ReadableStream", {
      configurable: true,
      enumerable,
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- required on the first read
      get: () => settle((require("./fetch/readable-stream.ts") as typeof import("./fetch/readable-stream.ts")).ReadableStream),
      set: settle,
    });
  }
}

// `WebSocket`: Expo Svelte's `SvelteWebSocket` (`websocket/`), resolved on first read when the native `SvelteWebSocket`
// module is linked, else React Native's built-in `WebSocket`.
{
  const previous = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
  if (!previous || previous.configurable) {
    const enumerable = previous?.enumerable ?? false;
    const settle = (value: unknown): unknown => {
      Object.defineProperty(globalThis, "WebSocket", { value, writable: true, configurable: true, enumerable });
      return value;
    };
    Object.defineProperty(globalThis, "WebSocket", {
      configurable: true,
      enumerable,
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- required on the first read
      get: () => settle((require("./websocket/install.ts") as typeof import("./websocket/install.ts")).resolveGlobal(previous)),
      set: settle,
    });
  }
}

// `crypto` (react-native-quick-crypto), `localStorage` (MMKV), `sessionStorage` (memory), and `indexedDB`/`IDBKeyRange`
// are each required and constructed on first read: boot evaluates none of their modules, starts no Nitro module, and
// creates no file (on Android their native libraries load after the start too, `DeferredLibraries.kt`). A platform or a
// library that has defined one of the names already keeps it.
/* eslint-disable @typescript-eslint/no-require-imports -- lazy module load on first global access */
defineLazyGlobal(globalThis, "crypto", () => (require("./web-crypto.ts") as typeof import("./web-crypto.ts")).loadCrypto());
defineLazyGlobal(globalThis, "localStorage", () => (require("./local-storage.ts") as typeof import("./local-storage.ts")).loadLocalStorage());
defineLazyGlobal(globalThis, "sessionStorage", () => {
  const ws = require("./web-storage.ts") as typeof import("./web-storage.ts");
  return ws.createStorage(ws.memoryBackend());
});
defineLazyGlobal(globalThis, "indexedDB", () => (require("./indexed-db.ts") as typeof import("./indexed-db.ts")).loadIndexedDB());
defineLazyGlobal(globalThis, "IDBKeyRange", () => (require("./indexed-db.ts") as typeof import("./indexed-db.ts")).PolyfillIDBKeyRange);
/* eslint-enable @typescript-eslint/no-require-imports */
// Override even if React Native canary defines `ResizeObserver`, because RN's implementation checks
// `target instanceof ReactNativeElement` and throws on Expo Svelte `HostHandle` refs.
{
  const previous = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  if (!previous || previous.configurable) {
    Object.defineProperty(globalThis, "ResizeObserver", {
      value: NativeResizeObserver,
      writable: true,
      configurable: true,
      enumerable: previous?.enumerable ?? false,
    });
  }
}
// `navigator.clipboard` (and `ClipboardItem`), `share`, `canShare`, `vibrate`, `language`, `languages`, `geolocation` and `permissions` (`navigator.ts`): each loads what it is
// made of on first use.
installNavigator(globalThis as { navigator?: object });
installDirectionBridge(globalThis as Record<string, unknown>);
mark("polyfills");
