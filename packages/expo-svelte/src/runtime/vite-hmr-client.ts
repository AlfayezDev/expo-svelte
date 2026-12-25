/**
 * The `HMRClient` that native code calls in development (`init.ts` registers it), for the server of `vite-native`. It gives
 * changed modules to the bundle's runtime (`__vn_apply`), which runs the modules above them again up to the entry. That calls
 * `remountSurfaces()` and keeps the navigation state (`hmrState()`). It also shows compile errors in `ErrorScreen.svelte` and
 * sends `console.*` to the terminal.
 */
import type { DevRuntimeApplyFn, HmrPatchModule, HmrServerMessage, LogLevel } from "@alfayez-dev/vite-native/protocol";
import { TurboModuleRegistry } from "./react-native-lite.ts";

// Lazy: `init.ts` registers `HMRClient` before `polyfills.ts` runs `expo/src/winter`.
// Importing `./hmr.ts` eagerly pulls in `svelte/reactivity` (`class SvelteURL extends URL`)
// while `globalThis.URL` is still React Native's string-only `Libraries/Blob/URL`.
const loadHmr = () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- intentionally lazy to keep `init.ts` free of Svelte/host imports
  require("./hmr.ts") as typeof import("./hmr.ts");

type Update = Pick<Extract<HmrServerMessage, { type: "update" }>, "modules" | "changedIds" | "inverseDeps">;

type DevRuntimeGlobals = {
  __vn_apply?: DevRuntimeApplyFn;
  WebSocket?: new (url: string) => {
    readyState: number;
    onopen: (() => void) | null;
    onmessage: ((event: { data: unknown }) => void) | null;
    onerror: ((event: unknown) => void) | null;
    onclose: (() => void) | null;
    send(data: string): void;
    close(): void;
  };
};

let socket: ReturnType<NonNullable<DevRuntimeGlobals["WebSocket"]>["prototype"]["constructor"]> | null = null;
let enabled = true;
let connected = false;
const pendingUpdates: Update[] = [];
const pendingLogs: Array<[LogLevel, ReadonlyArray<unknown>]> = [];
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let socketUrl: string | null = null;

function formatArg(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack ?? `${value.name}: ${value.message}`;
  try {
    const json = JSON.stringify(value);
    return json !== undefined ? json : String(value);
  } catch {
    return String(value);
  }
}

function sendJson(payload: unknown): void {
  if (!socket || !connected) return;
  try {
    socket.send(JSON.stringify(payload));
  } catch {
    // Never throw out of logging/HMR transport.
  }
}

function flushLogs(): void {
  if (!connected || pendingLogs.length === 0) return;
  const queued = pendingLogs.splice(0, pendingLogs.length);
  for (const [level, data] of queued) {
    sendJson({ type: "log", level, data: data.map(formatArg) });
  }
}

function applyUpdate({ modules, changedIds, inverseDeps }: Update): void {
  const apply = (globalThis as unknown as DevRuntimeGlobals).__vn_apply;
  if (!apply) {
    loadHmr().remountSurfaces();
    return;
  }
  try {
    // The server names each version of a module, so that errors in it point to the right lines.
    const origin = socketUrl?.replace(/^ws/, "http").replace(/\/__vite_native_hmr.*$/, "") ?? "";
    const named = modules.map((module): HmrPatchModule => (module.url ? { ...module, url: origin + module.url } : module));
    const accepted = apply(named, changedIds, inverseDeps);
    if (!accepted) {
      const devSettings = TurboModuleRegistry.get("DevSettings") as { reload?: () => void } | null;
      devSettings?.reload?.();
    }
  } catch (error) {
    loadHmr().showError(error);
  }
}

function connect(): void {
  if (!socketUrl) return;
  const WS = (globalThis as unknown as DevRuntimeGlobals).WebSocket;
  if (!WS) return;
  try {
    const ws = new WS(socketUrl);
    socket = ws;
    ws.onopen = () => {
      connected = true;
      flushLogs();
    };
    ws.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      let msg: HmrServerMessage;
      try {
        msg = JSON.parse(event.data) as HmrServerMessage;
      } catch {
        return;
      }
      if (msg.type === "reload") {
        const devSettings = TurboModuleRegistry.get("DevSettings") as { reload?: () => void } | null;
        devSettings?.reload?.();
        return;
      }
      if (msg.type === "error") {
        const err = new Error(msg.frame ? `${msg.message}\n\n${msg.frame}` : msg.message);
        err.name = "CompileError";
        loadHmr().showError(err);
        return;
      }
      if (msg.type === "update") {
        if (enabled) applyUpdate(msg);
        else pendingUpdates.push(msg);
      }
    };
    ws.onerror = () => {
      connected = false;
    };
    ws.onclose = () => {
      connected = false;
      socket = null;
      if (reconnectTimer === null && socketUrl) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connect();
        }, 1200);
      }
    };
  } catch {
    connected = false;
  }
}

const ViteHMRClient = {
  enable(): void {
    enabled = true;
    for (const update of pendingUpdates.splice(0)) applyUpdate(update);
  },

  disable(): void {
    enabled = false;
  },

  registerBundle(): void {
    // Single Vite entry graph already tracks all modules for this platform.
  },

  log(level: LogLevel, data: ReadonlyArray<unknown>): void {
    if (!connected) {
      pendingLogs.push([level, data]);
      if (pendingLogs.length > 100) pendingLogs.shift();
      return;
    }
    sendJson({ type: "log", level, data: data.map(formatArg) });
  },

  setup(
    platform: string,
    _bundleEntry: string,
    host: string,
    port: number | string,
    isEnabled: boolean,
    scheme = "http",
  ): void {
    enabled = isEnabled;
    const wsScheme = scheme === "https" ? "wss" : "ws";
    const portSuffix = port !== "" && port !== undefined && port !== null ? `:${port}` : "";
    socketUrl = `${wsScheme}://${host}${portSuffix}/__vite_native_hmr?platform=${encodeURIComponent(platform)}`;
    connect();
  },
};

export default ViteHMRClient;
