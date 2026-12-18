/**
 * Boundary 5 — Deterministic Network (`SimNetwork`) & OS Event Sources (`SimOS`).
 *
 * Provides deterministic, fault-injecting implementations of:
 * - `SvelteFetchModule` (backing production `src/fetch/fetch.ts` with chunk splits, backpressure,
 *   3xx redirect chains, abort-vs-head/EOF races, and network drops).
 * - `SvelteWebSocketModule` (backing production `src/websocket/websocket.ts` with delayed handshakes,
 *   redirect refusal, 1009 maxMessageSize enforcement, text/binary frames, and error/close races).
 * - `SimOS` (`Linking`, `AppState`, `BackHandler`, `Keyboard`) for router/push/portal domains.
 */

import type { HeaderList, NativeBlob, NativeRequest, NativeRequestInit, NativeResponseHead, SvelteFetchModule } from "../../../src/fetch/native.ts";
import type {
  NativeEventSubscription,
  NativeSocket,
  NativeSocketEvents,
  NativeWebSocketOptions,
  SvelteWebSocketModule,
} from "../../../src/websocket/native.ts";
import type { PushLinking } from "../../../src/push/client.ts";
import type { NativeBus } from "./bus.ts";
import type { SimRng } from "./rng.ts";

export type SimHttpPlan = {
  readonly status: number;
  readonly statusText?: string;
  readonly headers?: HeaderList;
  /** Response payload chunks delivered asynchronously with bus delays. */
  readonly chunks?: readonly Uint8Array[];
  /** Redirect chain hops (status 301/302/307/308 + Location URL). */
  readonly redirectTo?: string;
  /** Rejects `start()` with `ERR_FETCH_NETWORK`. */
  readonly failHead?: string;
  /** Rejects mid-body on chunk index `failAtChunk` with `ERR_FETCH_NETWORK`. */
  readonly failAtChunk?: number;
};

type CodedError = Error & { code?: string };

function nativeError(code: string, message: string): CodedError {
  const err = new Error(message) as CodedError;
  err.code = code;
  return err;
}

class SimNativeBlob {
  private readonly data: Uint8Array;
  readonly size: number;
  readonly type: string;
  private url: string | null = null;

  constructor(parts: (SimNativeBlob | Uint8Array | string)[], type: string) {
    const encoder = new TextEncoder();
    const buffers: Uint8Array[] = [];
    let total = 0;
    for (const part of parts) {
      let bytes: Uint8Array;
      if (part instanceof SimNativeBlob) bytes = part.data;
      else if (part instanceof Uint8Array) bytes = part;
      else bytes = encoder.encode(String(part));
      buffers.push(bytes);
      total += bytes.byteLength;
    }
    this.data = new Uint8Array(total);
    let off = 0;
    for (const b of buffers) {
      this.data.set(b, off);
      off += b.byteLength;
    }
    this.size = total;
    this.type = type;
  }

  slice(start: number, end: number, type: string): SimNativeBlob {
    return new SimNativeBlob([this.data.slice(start, end)], type);
  }

  async bytes(): Promise<ArrayBuffer> {
    return this.data.slice().buffer;
  }

  async text(): Promise<string> {
    return new TextDecoder("utf-8").decode(this.data);
  }

  async read(offset: number, length: number): Promise<ArrayBuffer> {
    if (offset >= this.data.byteLength) return new ArrayBuffer(0);
    return this.data.slice(offset, Math.min(this.data.byteLength, offset + length)).buffer;
  }

  objectURL(): string {
    this.url ??= `file:///sim-blobs/${this.size}-${this.data[0] ?? 0}`;
    return this.url;
  }

  rawBytes(): Uint8Array {
    return this.data;
  }
}

export class SimNetwork {
  private httpHandler: (url: string, init: NativeRequestInit, body: Uint8Array | null) => SimHttpPlan;
  private readonly wsListeners: { [K in keyof NativeSocketEvents]: Set<(payload: NativeSocketEvents[K]) => void> } = {
    open: new Set(),
    message: new Set(),
    binary: new Set(),
    error: new Set(),
    close: new Set(),
  };

  readonly activeSockets = new Map<
    number,
    {
      id: number;
      url: string;
      options: NativeWebSocketOptions;
      state: "connecting" | "open" | "closing" | "closed";
      sentFrames: Array<{ kind: "text"; data: string } | { kind: "binary"; data: Uint8Array }>;
    }
  >();

  fetchCount = 0;
  fetchCancelled = 0;
  wsConnectCount = 0;

  constructor(
    private readonly bus: NativeBus,
    private readonly rng: SimRng,
    httpHandler?: (url: string, init: NativeRequestInit, body: Uint8Array | null) => SimHttpPlan,
  ) {
    this.httpHandler =
      httpHandler ??
      (() => ({
        status: 200,
        statusText: "OK",
        headers: [["content-type", "text/plain"]],
        chunks: [new TextEncoder().encode("ok")],
      }));
  }

  setHttpHandler(fn: (url: string, init: NativeRequestInit, body: Uint8Array | null) => SimHttpPlan): void {
    this.httpHandler = fn;
  }

  /** Emits a native WebSocket event across the bus (or immediately when `delayMs === 0`). */
  emitWs<K extends keyof NativeSocketEvents>(event: K, payload: NativeSocketEvents[K], delayMs?: number): void {
    const dispatch = () => {
      for (const listener of [...this.wsListeners[event]]) listener(payload);
    };
    if (delayMs === 0) {
      dispatch();
      return;
    }
    this.bus.send("io", "js", `ws:${event}:${payload.id}`, dispatch, {
      causalKey: `ws:${payload.id}`,
      delayMs,
    });
  }

  /** Completes a pending WebSocket handshake (emits `open`). */
  acceptWs(id: number, protocol = "", extensions = "", delayMs?: number): void {
    const sock = this.activeSockets.get(id);
    if (!sock || sock.state !== "connecting") return;
    this.bus.send(
      "io",
      "js",
      `ws:open:${id}`,
      () => {
        if (sock.state !== "connecting") return;
        sock.state = "open";
        for (const l of [...this.wsListeners.open]) l({ id, protocol, extensions });
      },
      { causalKey: `ws:${id}`, delayMs },
    );
  }

  /** Fails or closes a WebSocket from the server/network side. */
  serverCloseWs(id: number, code: number, reason: string, wasClean: boolean, withError?: string, delayMs?: number): void {
    const sock = this.activeSockets.get(id);
    if (!sock || sock.state === "closed") return;
    this.bus.send(
      "io",
      "js",
      `ws:server-close:${id}`,
      () => {
        if (sock.state === "closed") return;
        sock.state = "closed";
        if (withError) {
          for (const l of [...this.wsListeners.error]) l({ id, message: withError });
        }
        for (const l of [...this.wsListeners.close]) l({ id, code, reason, wasClean });
      },
      { causalKey: `ws:${id}`, delayMs },
    );
  }

  /** Delivers an incoming text or binary frame from server to JS, enforcing `maxMessageSize` (1009). */
  serverSendWs(id: number, payload: string | Uint8Array, delayMs?: number): void {
    const sock = this.activeSockets.get(id);
    if (!sock || sock.state !== "open") return;
    this.bus.send(
      "io",
      "js",
      `ws:recv:${id}`,
      () => {
        if (sock.state !== "open") return;
        const maxBytes = sock.options.maxMessageSize ?? 16 * 1024 * 1024;
        const size = typeof payload === "string" ? new TextEncoder().encode(payload).byteLength : payload.byteLength;
        if (size > maxBytes) {
          sock.state = "closed";
          for (const l of [...this.wsListeners.error]) l({ id, message: "Message too big" });
          for (const l of [...this.wsListeners.close]) l({ id, code: 1009, reason: "Message too big", wasClean: false });
          return;
        }
        if (typeof payload === "string") {
          for (const l of [...this.wsListeners.message]) l({ id, data: payload });
        } else {
          for (const l of [...this.wsListeners.binary]) l({ id, data: payload.slice() });
        }
      },
      { causalKey: `ws:${id}`, delayMs },
    );
  }

  /** Builds a `SvelteFetchModule` wired directly to this `SimNetwork` and `NativeBus`. */
  createFetchModule(): SvelteFetchModule {
    const { bus, rng } = this;
    const nextFetchId = (): number => ++this.fetchCount;
    const onCancel = (): void => {
      this.fetchCancelled++;
    };
    const handleHttp = (url: string, init: NativeRequestInit, body: Uint8Array | null): SimHttpPlan =>
      this.httpHandler(url, init, body);

    class SimNativeRequest {
      private cancelled = false;
      private bodyUsed = false;
      private finished = false;
      private chunks: Uint8Array[] = [];
      private chunkIdx = 0;
      private chunkOff = 0;
      private failAtChunk: number | undefined;
      private pendingReject: ((err: Error) => void) | null = null;

      start(url: string, init: NativeRequestInit, body: NativeBlob | Uint8Array | string | null): Promise<NativeResponseHead> {
        const fetchId = nextFetchId();
        let bodyBytes: Uint8Array | null = null;
        if (body instanceof SimNativeBlob) bodyBytes = body.rawBytes();
        else if (body instanceof Uint8Array) bodyBytes = body;
        else if (typeof body === "string") bodyBytes = new TextEncoder().encode(body);

        return new Promise<NativeResponseHead>((resolve, reject) => {
          this.pendingReject = reject;
          const reqKey = `fetch:${fetchId}`;
          bus.send(
            "js",
            "io",
            `start:${reqKey}`,
            () => {
              if (this.cancelled) {
                this.pendingReject = null;
                reject(nativeError("ERR_FETCH_ABORTED", "Request aborted"));
                return;
              }
              let currentUrl = url;
              let hops = 0;
              let plan = handleHttp(currentUrl, init, bodyBytes);
              let redirected = false;
              while (plan.redirectTo) {
                if (init.redirect === "error") {
                  this.pendingReject = null;
                  reject(nativeError("ERR_FETCH_REDIRECT", `Redirect refused to ${plan.redirectTo}`));
                  return;
                }
                if (init.redirect === "manual") {
                  break;
                }
                hops++;
                if (hops > 20) {
                  this.pendingReject = null;
                  reject(nativeError("ERR_FETCH_REDIRECT", "Too many redirects"));
                  return;
                }
                redirected = true;
                currentUrl = plan.redirectTo;
                plan = handleHttp(currentUrl, init, bodyBytes);
              }
              if (plan.failHead) {
                this.pendingReject = null;
                reject(nativeError("ERR_FETCH_NETWORK", plan.failHead));
                return;
              }
              this.chunks = (plan.chunks ?? []).map((c) => c.slice());
              this.failAtChunk = plan.failAtChunk;
              this.pendingReject = null;
              resolve({
                status: plan.status,
                statusText: plan.statusText ?? "",
                headers: plan.headers ?? [],
                url: currentUrl,
                redirected,
              });
            },
            { causalKey: reqKey },
          );
        });
      }

      cancel(): void {
        if (this.finished || this.cancelled) return;
        this.cancelled = true;
        onCancel();
        const rej = this.pendingReject;
        this.pendingReject = null;
        rej?.(nativeError("ERR_FETCH_ABORTED", "Transfer aborted"));
      }

      read(maxBytes: number): Promise<ArrayBuffer | null> {
        if (this.cancelled) return Promise.reject(nativeError("ERR_FETCH_ABORTED", "Transfer aborted"));
        if (this.finished) return Promise.resolve(null);
        return new Promise<ArrayBuffer | null>((resolve, reject) => {
          this.pendingReject = reject;
          bus.send("io", "js", "fetch:read", () => {
            this.pendingReject = null;
            if (this.cancelled) {
              reject(nativeError("ERR_FETCH_ABORTED", "Transfer aborted"));
              return;
            }
            if (this.failAtChunk !== undefined && this.chunkIdx >= this.failAtChunk) {
              this.finished = true;
              reject(nativeError("ERR_FETCH_NETWORK", "Connection reset mid-body"));
              return;
            }
            while (this.chunkIdx < this.chunks.length && this.chunkOff >= this.chunks[this.chunkIdx]!.byteLength) {
              this.chunkIdx++;
              this.chunkOff = 0;
            }
            if (this.chunkIdx >= this.chunks.length) {
              this.finished = true;
              resolve(null);
              return;
            }
            const chunk = this.chunks[this.chunkIdx]!;
            const take = Math.min(maxBytes, chunk.byteLength - this.chunkOff);
            const slice = chunk.slice(this.chunkOff, this.chunkOff + take);
            this.chunkOff += take;
            resolve(slice.buffer);
          });
        });
      }

      private async drainAll(): Promise<Uint8Array> {
        if (this.bodyUsed) throw nativeError("ERR_FETCH_BODY_USED", "Body already consumed");
        this.bodyUsed = true;
        const parts: Uint8Array[] = [];
        let total = 0;
        for (;;) {
          const buf = await this.read(Math.max(1, rng.int(4, 64)));
          if (buf === null) break;
          const view = new Uint8Array(buf);
          parts.push(view);
          total += view.byteLength;
        }
        const merged = new Uint8Array(total);
        let off = 0;
        for (const p of parts) {
          merged.set(p, off);
          off += p.byteLength;
        }
        return merged;
      }

      async arrayBuffer(): Promise<ArrayBuffer> {
        const bytes = await this.drainAll();
        return bytes.buffer as ArrayBuffer;
      }

      async text(): Promise<string> {
        const bytes = await this.drainAll();
        return new TextDecoder("utf-8").decode(bytes);
      }

      async blob(type: string): Promise<NativeBlob> {
        const bytes = await this.drainAll();
        return new SimNativeBlob([bytes], type) as unknown as NativeBlob;
      }
    }

    return {
      NativeBlob: SimNativeBlob as unknown as typeof NativeBlob,
      NativeRequest: SimNativeRequest as unknown as typeof NativeRequest,
      blobFromURI: async () => {
        throw nativeError("ERR_FETCH_NETWORK", "No file at URI in SimNetwork");
      },
      revokeObjectURL: () => undefined,
    };
  }

  /** Builds a `SvelteWebSocketModule` wired directly to this `SimNetwork` and `NativeBus`. */
  createWebSocketModule(): SvelteWebSocketModule {
    const { bus, activeSockets, wsListeners } = this;
    const onWsConnect = (): void => {
      this.wsConnectCount++;
    };

    class SimNativeSocket {
      constructor(private readonly id: number) {}

      connect(url: string, options: NativeWebSocketOptions): void {
        onWsConnect();
        activeSockets.set(this.id, {
          id: this.id,
          url,
          options,
          state: "connecting",
          sentFrames: [],
        });
      }

      sendText(text: string): number {
        const sock = activeSockets.get(this.id);
        if (!sock || sock.state !== "open") return -1;
        sock.sentFrames.push({ kind: "text", data: text });
        return new TextEncoder().encode(text).byteLength;
      }

      sendBinary(data: Uint8Array): number {
        const sock = activeSockets.get(this.id);
        if (!sock || sock.state !== "open") return -1;
        sock.sentFrames.push({ kind: "binary", data: data.slice() });
        return data.byteLength;
      }

      close(code: number, reason: string): void {
        const sock = activeSockets.get(this.id);
        if (!sock || sock.state === "closed") return;
        sock.state = "closing";
        bus.send(
          "js",
          "io",
          `ws:close-handshake:${this.id}`,
          () => {
            if (sock.state === "closed") return;
            sock.state = "closed";
            for (const l of [...wsListeners.close]) l({ id: this.id, code, reason, wasClean: true });
          },
          { causalKey: `ws:${this.id}` },
        );
      }

      abort(): void {
        const sock = activeSockets.get(this.id);
        if (!sock || sock.state === "closed") return;
        sock.state = "closed";
        bus.send(
          "io",
          "js",
          `ws:abort:${this.id}`,
          () => {
            for (const l of [...wsListeners.close]) l({ id: this.id, code: 1006, reason: "Aborted", wasClean: false });
          },
          { causalKey: `ws:${this.id}` },
        );
      }
    }

    return {
      NativeSocket: SimNativeSocket as unknown as typeof NativeSocket,
      addListener<K extends keyof NativeSocketEvents>(
        eventName: K,
        listener: (payload: NativeSocketEvents[K]) => void,
      ): NativeEventSubscription {
        wsListeners[eventName].add(listener);
        return {
          remove() {
            wsListeners[eventName].delete(listener);
          },
        };
      },
    };
  }
}

/** Deterministic OS event surface (`Linking`, `AppState`, `BackHandler`, `Keyboard`). */
export class SimOS {
  private initialUrlValue: string | null = null;
  private readonly urlListeners = new Set<(event: { url: string }) => void>();
  private readonly foregroundListeners = new Set<() => void>();
  private readonly backListeners = new Set<() => boolean | null | undefined>();
  appState: "active" | "background" = "active";
  keyboardVisible = false;
  backListenerAttachments = 0;

  setInitialURL(url: string | null): void {
    this.initialUrlValue = url;
  }

  readonly linking: PushLinking = {
    getInitialURL: async () => this.initialUrlValue,
    addEventListener: (_event, listener) => {
      this.urlListeners.add(listener);
      return {
        remove: () => {
          this.urlListeners.delete(listener);
        },
      };
    },
    emit: (_event, payload) => {
      for (const l of [...this.urlListeners]) l(payload);
    },
  };

  readonly backHandler = {
    addEventListener: (_eventName: "hardwareBackPress", handler: () => boolean | null | undefined) => {
      this.backListeners.add(handler);
      this.backListenerAttachments++;
      return {
        remove: () => {
          this.backListeners.delete(handler);
        },
      };
    },
  };

  onForeground(listener: () => void): () => void {
    this.foregroundListeners.add(listener);
    return () => {
      this.foregroundListeners.delete(listener);
    };
  }

  setAppState(state: "active" | "background"): void {
    const prev = this.appState;
    this.appState = state;
    if (prev === "background" && state === "active") {
      for (const l of [...this.foregroundListeners]) l();
    }
  }

  pressHardwareBack(): boolean {
    for (const l of [...this.backListeners]) {
      if (l() === true) return true;
    }
    return false;
  }

  get activeBackListenerCount(): number {
    return this.backListeners.size;
  }
}
