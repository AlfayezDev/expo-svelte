/**
 * WHATWG `WebSocket` backed by `SvelteWebSocket` (`native/svelte-core`).
 *
 * Transfers binary frames directly as `Uint8Array` / `ArrayBuffer` without Base64 encoding or redundant JS copies,
 * supports React Native's 3rd-argument `{ headers, maxMessageSize }` options bag, preserves FIFO ordering across
 * mixed `Blob` + synchronous `send()` calls, and cleans up native tasks on close or GC.
 */
import { native } from "./module.ts";
import type {
  HeaderList,
  NativeEventSubscription,
  NativeSocket,
  NativeSocketBinaryEvent,
  NativeSocketCloseEvent,
  NativeSocketErrorEvent,
  NativeSocketMessageEvent,
  NativeSocketOpenEvent,
  SvelteWebSocketModule,
} from "./native.ts";

export type WebSocketBinaryType = "arraybuffer" | "blob";

export type WebSocketOptions = {
  headers?: Record<string, string> | HeaderList;
  /** Maximum incoming message size in bytes (default 16 MiB). */
  maxMessageSize?: number;
};

export type WebSocketEvent = {
  readonly type: string;
  readonly target: SvelteWebSocket;
  readonly currentTarget: SvelteWebSocket;
};

export type WebSocketMessageEvent = WebSocketEvent & {
  readonly data: string | ArrayBuffer | Blob;
  readonly origin: string;
};

export type WebSocketErrorEvent = WebSocketEvent & {
  readonly message: string;
};

export type WebSocketCloseEvent = WebSocketEvent & {
  readonly code: number;
  readonly reason: string;
  readonly wasClean: boolean;
};

export type AnyWebSocketEvent = WebSocketEvent | WebSocketMessageEvent | WebSocketErrorEvent | WebSocketCloseEvent;

// `never` parameter keeps narrowed listeners (e.g. `(e: WebSocketMessageEvent) => void`) assignable under `strictFunctionTypes`.
type EventListenerFn = ((event: never) => void) | { handleEvent(event: never): void };
type ListenerEntry = { readonly listener: EventListenerFn; readonly once: boolean };

const DEFAULT_MAX_MESSAGE_SIZE = 16 * 1024 * 1024;
/** RFC 6455 / RFC 7230 token characters allowed in a WebSocket subprotocol name. */
const PROTOCOL_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function domError(name: string, message: string): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function parseWebSocketUrl(raw: string | URL): { url: string; origin: string } {
  let parsed: URL;
  try {
    parsed = raw instanceof URL ? new URL(raw.href) : new URL(String(raw));
  } catch {
    throw domError("SyntaxError", `Failed to construct 'WebSocket': The URL '${String(raw)}' is invalid.`);
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw domError("SyntaxError", `Failed to construct 'WebSocket': The URL's scheme must be either 'ws' or 'wss'. '${parsed.protocol}' is not allowed.`);
  }
  if (parsed.hash !== "") {
    throw domError("SyntaxError", `Failed to construct 'WebSocket': The URL contains a fragment identifier ('${parsed.hash}').`);
  }
  const httpScheme = parsed.protocol === "wss:" ? "https:" : "http:";
  const origin = `${httpScheme}//${parsed.host}`;
  return { url: parsed.href, origin };
}

function normalizeProtocols(protocols?: string | readonly string[]): string[] {
  if (protocols === undefined) return [];
  const list = typeof protocols === "string" ? [protocols] : [...protocols];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const proto = String(raw);
    if (proto === "" || !PROTOCOL_TOKEN_RE.test(proto)) {
      throw domError("SyntaxError", `Failed to construct 'WebSocket': The subprotocol '${proto}' is invalid.`);
    }
    const lower = proto.toLowerCase();
    if (seen.has(lower)) {
      throw domError("SyntaxError", `Failed to construct 'WebSocket': The subprotocol '${proto}' is duplicated.`);
    }
    seen.add(lower);
    out.push(proto);
  }
  return out;
}

function normalizeHeaders(headers?: Record<string, string> | HeaderList): HeaderList | undefined {
  if (headers === undefined) return undefined;
  const out: HeaderList = [];
  if (Array.isArray(headers)) {
    for (const pair of headers) {
      if (Array.isArray(pair) && pair.length >= 2) out.push([String(pair[0]), String(pair[1])]);
    }
  } else {
    for (const [k, v] of Object.entries(headers)) {
      if (v !== undefined && v !== null) out.push([k, String(v)]);
    }
  }
  return out.length > 0 ? out : undefined;
}

function isBlobLike(value: unknown): value is Blob {
  return (
    value !== null
    && typeof value === "object"
    && typeof (value as Blob).arrayBuffer === "function"
    && typeof (value as Blob).size === "number"
    && !(value instanceof ArrayBuffer)
    && !ArrayBuffer.isView(value)
  );
}

/** Converts an incoming native binary payload into an exact `ArrayBuffer` (zero-copy when whole buffer matches). */
function toExactArrayBuffer(payload: Uint8Array | ArrayBuffer): ArrayBuffer {
  if (payload instanceof ArrayBuffer) return payload;
  if (payload.byteOffset === 0 && payload.byteLength === payload.buffer.byteLength && payload.buffer instanceof ArrayBuffer) {
    return payload.buffer;
  }
  const copy = new Uint8Array(payload.byteLength);
  copy.set(payload);
  return copy.buffer;
}

let nextSocketId = 1;
const activeSockets = new Map<number, SvelteWebSocket>();
let boundModule: SvelteWebSocketModule | null = null;
let subscriptions: NativeEventSubscription[] = [];

function ensureSubscriptions(mod: SvelteWebSocketModule): void {
  if (boundModule === mod && subscriptions.length > 0) return;
  releaseSubscriptions();
  boundModule = mod;
  subscriptions = [
    mod.addListener("open", (e: NativeSocketOpenEvent) => activeSockets.get(e.id)?.__onOpen(e)),
    mod.addListener("message", (e: NativeSocketMessageEvent) => activeSockets.get(e.id)?.__onMessage(e)),
    mod.addListener("binary", (e: NativeSocketBinaryEvent) => activeSockets.get(e.id)?.__onBinary(e)),
    mod.addListener("error", (e: NativeSocketErrorEvent) => activeSockets.get(e.id)?.__onError(e)),
    mod.addListener("close", (e: NativeSocketCloseEvent) => activeSockets.get(e.id)?.__onClose(e)),
  ];
}

function releaseSubscriptions(): void {
  for (const sub of subscriptions) sub.remove();
  subscriptions = [];
  boundModule = null;
}

/** Resets dispatcher state (for unit tests that swap the mock native module). */
export function resetWebSocketRegistry(): void {
  activeSockets.clear();
  releaseSubscriptions();
}

export class SvelteWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  readonly url: string;
  private readonly _origin: string;
  private readonly _id: number;
  private readonly _native: NativeSocket;

  private _readyState: 0 | 1 | 2 | 3 = 0;
  private _bufferedAmount = 0;
  private _protocol = "";
  private _extensions = "";
  private _binaryType: WebSocketBinaryType = "blob";
  private _pendingSendChain: Promise<void> | null = null;

  private readonly _listeners = new Map<string, ListenerEntry[]>();

  onopen: ((event: WebSocketEvent) => void) | null = null;
  onmessage: ((event: WebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;

  constructor(url: string | URL, protocols?: string | readonly string[] | WebSocketOptions | null, options?: WebSocketOptions) {
    const parsed = parseWebSocketUrl(url);
    this.url = parsed.url;
    this._origin = parsed.origin;

    // Support both `new WebSocket(url, protocols, { headers })` and RN convenience `new WebSocket(url, null, { headers })`.
    let normalizedProtocols: string[] = [];
    let resolvedOptions = options;
    if (protocols !== undefined && protocols !== null) {
      if (typeof protocols === "string" || Array.isArray(protocols)) {
        normalizedProtocols = normalizeProtocols(protocols);
      } else if (typeof protocols === "object" && options === undefined) {
        resolvedOptions = protocols as WebSocketOptions;
      } else {
        normalizedProtocols = normalizeProtocols(String(protocols));
      }
    }

    const headers = normalizeHeaders(resolvedOptions?.headers);
    const maxMessageSize =
      typeof resolvedOptions?.maxMessageSize === "number" && resolvedOptions.maxMessageSize > 0
        ? Math.floor(resolvedOptions.maxMessageSize)
        : DEFAULT_MAX_MESSAGE_SIZE;

    const mod = native();
    ensureSubscriptions(mod);
    this._id = nextSocketId++;
    this._native = new mod.NativeSocket(this._id);
    activeSockets.set(this._id, this);
    this._native.connect(this.url, {
      ...(headers ? { headers } : {}),
      ...(normalizedProtocols.length > 0 ? { protocols: normalizedProtocols } : {}),
      maxMessageSize,
    });
  }

  get readyState(): 0 | 1 | 2 | 3 {
    return this._readyState;
  }

  get bufferedAmount(): number {
    return this._bufferedAmount;
  }

  get protocol(): string {
    return this._protocol;
  }

  get extensions(): string {
    return this._extensions;
  }

  get binaryType(): WebSocketBinaryType {
    return this._binaryType;
  }

  set binaryType(value: WebSocketBinaryType) {
    // Per WHATWG WebSocket spec, setting an unrecognized binaryType is ignored without throwing.
    if (value === "arraybuffer" || value === "blob") this._binaryType = value;
  }

  addEventListener(type: string, listener: EventListenerFn | null, options?: boolean | { once?: boolean }): void {
    if (!listener) return;
    let list = this._listeners.get(type);
    if (!list) {
      list = [];
      this._listeners.set(type, list);
    }
    if (list.some((entry) => entry.listener === listener)) return;
    const once = Boolean(typeof options === "object" && options !== null && options.once);
    list.push({ listener, once });
  }

  removeEventListener(type: string, listener: EventListenerFn | null): void {
    if (!listener) return;
    const list = this._listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((entry) => entry.listener === listener);
    if (idx !== -1) list.splice(idx, 1);
  }

  dispatchEvent(event: AnyWebSocketEvent): boolean {
    const type = event.type;
    const propHandler =
      type === "open"
        ? this.onopen
        : type === "message"
          ? this.onmessage
          : type === "error"
            ? this.onerror
            : type === "close"
              ? this.onclose
              : null;
    if (typeof propHandler === "function") (propHandler as (e: AnyWebSocketEvent) => void).call(this, event);
    const list = this._listeners.get(type);
    if (list && list.length > 0) {
      const snapshot = list.slice();
      for (const entry of snapshot) {
        if (entry.once) this.removeEventListener(type, entry.listener);
        if (typeof entry.listener === "function") (entry.listener as (e: AnyWebSocketEvent) => void).call(this, event);
        else entry.listener.handleEvent(event as never);
      }
    }
    return true;
  }

  send(data: string | ArrayBuffer | ArrayBufferView | Blob): void {
    if (this._readyState === SvelteWebSocket.CONNECTING) {
      throw domError("InvalidStateError", "Failed to execute 'send' on 'WebSocket': Still in CONNECTING state.");
    }
    if (this._readyState >= SvelteWebSocket.CLOSING) return;

    if (isBlobLike(data)) {
      const size = data.size;
      this._bufferedAmount += size;
      const prev = this._pendingSendChain;
      const next = (prev ?? Promise.resolve()).then(async () => {
        try {
          const buf = await data.arrayBuffer();
          if (this._readyState === SvelteWebSocket.OPEN) {
            this._native.sendBinary(new Uint8Array(buf));
          }
        } catch {
          // A failed Blob read must not poison `_pendingSendChain`, wedge subsequent sends,
          // leak `_bufferedAmount`, or surface an unhandled rejection.
          this.dispatchEvent({ type: "error", target: this, currentTarget: this });
        } finally {
          this._bufferedAmount = Math.max(0, this._bufferedAmount - size);
        }
      });
      const settled = next.finally(() => {
        if (this._pendingSendChain === settled) this._pendingSendChain = null;
      });
      this._pendingSendChain = settled;
      return;
    }

    const sendSync = () => {
      if (this._readyState !== SvelteWebSocket.OPEN) return;
      if (typeof data === "string") {
        this._native.sendText(data);
      } else if (data instanceof Uint8Array) {
        // Zero-copy: native `TypedArray` / `Data` honors `byteOffset` and `byteLength` directly.
        this._native.sendBinary(data);
      } else if (ArrayBuffer.isView(data)) {
        this._native.sendBinary(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      } else if (data instanceof ArrayBuffer) {
        this._native.sendBinary(new Uint8Array(data));
      } else {
        this._native.sendText(String(data));
      }
    };

    if (this._pendingSendChain !== null) {
      // Preserve strict FIFO ordering behind an in-flight async `Blob.arrayBuffer()` read.
      // Per WHATWG WebSocket, snapshot binary buffers at `send()` time so later caller mutations cannot corrupt queued frames.
      const snapshot: string | Uint8Array =
        typeof data === "string"
          ? data
          : data instanceof Uint8Array
            ? data.slice()
            : ArrayBuffer.isView(data)
              ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
              : data instanceof ArrayBuffer
                ? new Uint8Array(data).slice()
                : String(data);
      const byteSize = typeof snapshot === "string" ? utf8ByteLength(snapshot) : snapshot.byteLength;
      this._bufferedAmount += byteSize;
      const next = this._pendingSendChain.then(() => {
        try {
          if (this._readyState !== SvelteWebSocket.OPEN) return;
          if (typeof snapshot === "string") this._native.sendText(snapshot);
          else this._native.sendBinary(snapshot);
        } finally {
          this._bufferedAmount = Math.max(0, this._bufferedAmount - byteSize);
        }
      });
      const settled = next.finally(() => {
        if (this._pendingSendChain === settled) this._pendingSendChain = null;
      });
      this._pendingSendChain = settled;
      return;
    }

    sendSync();
  }

  close(code?: number, reason?: string): void {
    let closeCode = 1000;
    if (code !== undefined) {
      const numeric = Math.trunc(Number(code));
      if (numeric !== 1000 && !(numeric >= 3000 && numeric <= 4999)) {
        throw domError("InvalidAccessError", `Failed to execute 'close' on 'WebSocket': The close code must be either 1000, or between 3000 and 4999. ${numeric} is neither.`);
      }
      closeCode = numeric;
    }
    const closeReason = reason === undefined ? "" : String(reason);
    if (utf8ByteLength(closeReason) > 123) {
      throw domError("SyntaxError", "Failed to execute 'close' on 'WebSocket': The close reason must not be greater than 123 UTF-8 bytes.");
    }
    if (this._readyState === SvelteWebSocket.CLOSING || this._readyState === SvelteWebSocket.CLOSED) return;
    const wasConnecting = this._readyState === SvelteWebSocket.CONNECTING;
    this._readyState = SvelteWebSocket.CLOSING;
    if (wasConnecting) this._native.abort();
    else this._native.close(closeCode, closeReason);
  }

  /** @internal */
  __onOpen(event: NativeSocketOpenEvent): void {
    if (this._readyState !== SvelteWebSocket.CONNECTING) return;
    this._readyState = SvelteWebSocket.OPEN;
    this._protocol = event.protocol ?? "";
    this._extensions = event.extensions ?? "";
    this.dispatchEvent({ type: "open", target: this, currentTarget: this });
  }

  /** @internal */
  __onMessage(event: NativeSocketMessageEvent): void {
    if (this._readyState !== SvelteWebSocket.OPEN && this._readyState !== SvelteWebSocket.CLOSING) return;
    this.dispatchEvent({
      type: "message",
      target: this,
      currentTarget: this,
      data: event.data,
      origin: this._origin,
    });
  }

  /** @internal */
  __onBinary(event: NativeSocketBinaryEvent): void {
    if (this._readyState !== SvelteWebSocket.OPEN && this._readyState !== SvelteWebSocket.CLOSING) return;
    const data: ArrayBuffer | Blob =
      this._binaryType === "arraybuffer"
        ? toExactArrayBuffer(event.data)
        : new Blob([toExactArrayBuffer(event.data)]);
    this.dispatchEvent({
      type: "message",
      target: this,
      currentTarget: this,
      data,
      origin: this._origin,
    });
  }

  /** @internal */
  __onError(event: NativeSocketErrorEvent): void {
    if (this._readyState === SvelteWebSocket.CLOSED) return;
    this.dispatchEvent({
      type: "error",
      target: this,
      currentTarget: this,
      message: event.message ?? "WebSocket error",
    });
  }

  /** @internal */
  __onClose(event: NativeSocketCloseEvent): void {
    if (this._readyState === SvelteWebSocket.CLOSED) return;
    this._readyState = SvelteWebSocket.CLOSED;
    this._bufferedAmount = 0;
    activeSockets.delete(this._id);
    if (activeSockets.size === 0) releaseSubscriptions();
    this.dispatchEvent({
      type: "close",
      target: this,
      currentTarget: this,
      code: typeof event.code === "number" ? event.code : 1006,
      reason: event.reason ?? "",
      wasClean: Boolean(event.wasClean),
    });
  }
}
