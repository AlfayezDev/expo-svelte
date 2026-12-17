/**
 * Contract between Expo Svelte's WHATWG `WebSocket` (JavaScript, `src/websocket/`) and the native module behind it
 * (`native/svelte-core`, Expo module `SvelteWebSocket`: Swift on `URLSessionWebSocketTask`, Kotlin on `OkHttp` `WebSocket`).
 *
 * Binary frames cross JSI directly as `Uint8Array` / `ArrayBuffer` (`Data` on iOS, `ByteArray` / `TypedArray` on Android)
 * with zero Base64 encoding/decoding. HTTP upgrade redirects are refused cleanly so `Authorization` / `Cookie` headers
 * can never be forwarded to a different origin.
 */
import type { SharedObject } from "expo-modules-core";

export type HeaderList = [name: string, value: string][];

export type NativeWebSocketOptions = {
  /** Custom HTTP upgrade request headers (`Authorization`, etc.). */
  headers?: HeaderList;
  /** Requested `Sec-WebSocket-Protocol` subprotocols in preference order. */
  protocols?: string[];
  /** Maximum incoming message size in bytes (default `16 * 1024 * 1024`, i.e. 16 MiB). */
  maxMessageSize?: number;
};

export type NativeSocketOpenEvent = {
  id: number;
  protocol: string;
  extensions: string;
};

export type NativeSocketMessageEvent = {
  id: number;
  data: string;
};

export type NativeSocketBinaryEvent = {
  id: number;
  data: Uint8Array | ArrayBuffer;
};

export type NativeSocketErrorEvent = {
  id: number;
  message: string;
};

export type NativeSocketCloseEvent = {
  id: number;
  code: number;
  reason: string;
  wasClean: boolean;
};

export type NativeSocketEvents = {
  open: NativeSocketOpenEvent;
  message: NativeSocketMessageEvent;
  binary: NativeSocketBinaryEvent;
  error: NativeSocketErrorEvent;
  close: NativeSocketCloseEvent;
};

export declare class NativeSocket extends SharedObject {
  constructor(id: number);
  /** Starts the asynchronous WebSocket handshake; emits `"open"` or `"error"` + `"close"` on the module. */
  connect(url: string, options: NativeWebSocketOptions): void;
  /** Queues a UTF-8 text frame; returns UTF-8 byte count queued (or `-1` if no longer open). */
  sendText(text: string): number;
  /** Queues a raw binary frame directly from a `Uint8Array` (respecting `byteOffset` & `byteLength`, zero Base64); returns byte count queued (or `-1`). */
  sendBinary(data: Uint8Array): number;
  /** Initiates a clean RFC 6455 closing handshake with status `code` and UTF-8 `reason`. */
  close(code: number, reason: string): void;
  /** Immediately cancels an in-flight handshake or open connection without waiting for a peer close frame. */
  abort(): void;
}

export type NativeEventSubscription = { remove(): void };

export type SvelteWebSocketModule = {
  NativeSocket: typeof NativeSocket;
  addListener<K extends keyof NativeSocketEvents>(
    eventName: K,
    listener: (payload: NativeSocketEvents[K]) => void,
  ): NativeEventSubscription;
};
