/**
 * Lightweight React Native callable `HMRClient` for the `expo-svelte` Vite 8 dev server (zero `metro-runtime`).
 *
 * Registered under `HMRClient` in `init.ts` when running in Vite dev mode. Connects over WebSocket to Vite's
 * `/__expo_svelte_hmr` endpoint, evaluates incremental module patches via Hermes `globalEvalWithSourceUrl`,
 * invokes `__es_apply(...)` (re-evaluating invalidated modules up to the entry -> `remountSurfaces()` while keeping
 * `hmrState()` navigation intact), shows Svelte compile errors via `ErrorScreen.svelte`, and forwards `console.*`
 * logs to Vite's terminal.
 */
import { TurboModuleRegistry } from "./react-native-lite.ts";

// Lazy: `init.ts` registers `HMRClient` before `polyfills.ts` runs `expo/src/winter`.
// Importing `./hmr.ts` eagerly pulls in `svelte/reactivity` (`class SvelteURL extends URL`)
// while `globalThis.URL` is still React Native's string-only `Libraries/Blob/URL`.
const loadHmr = () =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- intentionally lazy to keep `init.ts` free of Svelte/host imports
  require("./hmr.ts") as typeof import("./hmr.ts");

type LogLevel = "trace" | "info" | "warn" | "error" | "log" | "group" | "groupCollapsed" | "groupEnd" | "debug";

type PatchModule = {
  id: string;
  code: string;
  deps: Record<string, string>;
};

type ServerMessage =
  | { type: "connected" }
  | { type: "update"; modules: PatchModule[]; invalidated: string[]; elapsedMs?: number }
  | { type: "error"; message: string; filename?: string; line?: number; column?: number; frame?: string }
  | { type: "reload" };

type DevRuntimeGlobals = {
  __es_apply?: (modules: PatchModule[], invalidated: string[]) => boolean;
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
const pendingUpdates: Array<{ modules: PatchModule[]; invalidated: string[] }> = [];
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

function applyPatch(modules: PatchModule[], invalidated: string[]): void {
  const apply = (globalThis as unknown as DevRuntimeGlobals).__es_apply;
  if (!apply) {
    loadHmr().remountSurfaces();
    return;
  }
  try {
    const accepted = apply(modules, invalidated);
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
      let msg: ServerMessage;
      try {
        msg = JSON.parse(event.data) as ServerMessage;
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
        if (!enabled) {
          pendingUpdates.push({ modules: msg.modules, invalidated: msg.invalidated });
          return;
        }
        applyPatch(msg.modules, msg.invalidated);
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
    if (pendingUpdates.length > 0) {
      const queued = pendingUpdates.splice(0, pendingUpdates.length);
      for (const patch of queued) applyPatch(patch.modules, patch.invalidated);
    }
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
    socketUrl = `${wsScheme}://${host}${portSuffix}/__expo_svelte_hmr?platform=${encodeURIComponent(platform)}`;
    connect();
  },
};

export default ViteHMRClient;
