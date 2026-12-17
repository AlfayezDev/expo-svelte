/**
 * Comprehensive unit + mock-native integration tests for #167 (native zero-copy binary WebSocket).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { resetWebSocketInstall, resolveGlobal } from "../../src/websocket/install.ts";
import { setNativeModule } from "../../src/websocket/module.ts";
import type {
  NativeSocket,
  NativeSocketEvents,
  NativeWebSocketOptions,
  SvelteWebSocketModule,
} from "../../src/websocket/native.ts";
import { resetWebSocketRegistry, SvelteWebSocket } from "../../src/websocket/websocket.ts";

type SentFrame = { kind: "text"; text: string } | { kind: "binary"; bytes: Uint8Array; rawRef: Uint8Array };

type MockSocketRecord = {
  id: number;
  url?: string;
  options?: NativeWebSocketOptions;
  sent: SentFrame[];
  closed?: { code: number; reason: string };
  aborted: boolean;
};

function createMockNative() {
  const listeners = new Map<keyof NativeSocketEvents, Set<(payload: never) => void>>();
  const sockets = new Map<number, MockSocketRecord>();

  class MockNativeSocket {
    readonly record: MockSocketRecord;
    constructor(id: number) {
      this.record = { id, sent: [], aborted: false };
      sockets.set(id, this.record);
    }
    connect(url: string, options: NativeWebSocketOptions): void {
      this.record.url = url;
      this.record.options = options;
    }
    sendText(text: string): number {
      this.record.sent.push({ kind: "text", text });
      return new TextEncoder().encode(text).byteLength;
    }
    sendBinary(data: Uint8Array): number {
      // Simulate JSI TypedArray reading exact `[byteOffset, byteOffset + byteLength)` slice with zero Base64.
      const exactSlice = new Uint8Array(data.byteLength);
      exactSlice.set(data);
      this.record.sent.push({ kind: "binary", bytes: exactSlice, rawRef: data });
      return data.byteLength;
    }
    close(code: number, reason: string): void {
      this.record.closed = { code, reason };
    }
    abort(): void {
      this.record.aborted = true;
    }
  }

  const mod: SvelteWebSocketModule = {
    NativeSocket: MockNativeSocket as unknown as typeof NativeSocket,
    addListener(eventName, listener) {
      let set = listeners.get(eventName);
      if (!set) {
        set = new Set();
        listeners.set(eventName, set);
      }
      set.add(listener as (payload: never) => void);
      return {
        remove() {
          set?.delete(listener as (payload: never) => void);
        },
      };
    },
  };

  function emit<K extends keyof NativeSocketEvents>(eventName: K, payload: NativeSocketEvents[K]): void {
    const set = listeners.get(eventName);
    if (!set) return;
    for (const fn of [...set]) (fn as (p: NativeSocketEvents[K]) => void)(payload);
  }

  function totalListeners(): number {
    let total = 0;
    for (const set of listeners.values()) total += set.size;
    return total;
  }

  return { mod, sockets, emit, totalListeners };
}

afterEach(() => {
  resetWebSocketRegistry();
  resetWebSocketInstall();
  setNativeModule(undefined);
});

describe("#167: native zero-copy binary WebSocket", () => {
  test("lazy global install falls back to runtime default WebSocket when SvelteWebSocket is unlinked, and activates when linked", () => {
    class FallbackWebSocket {}
    const prevDesc: PropertyDescriptor = { value: FallbackWebSocket, writable: true, configurable: true, enumerable: false };

    setNativeModule(null);
    expect(resolveGlobal(prevDesc)).toBe(FallbackWebSocket);

    resetWebSocketInstall();
    const mock = createMockNative();
    setNativeModule(mock.mod);
    expect(resolveGlobal(prevDesc)).toBe(SvelteWebSocket);
  });

  test("URL, subprotocol, close code, and close reason validation match WHATWG WebSocket spec", () => {
    const mock = createMockNative();
    setNativeModule(mock.mod);

    expect(() => new SvelteWebSocket("http://example.com/ws")).toThrow(/scheme/);
    expect(() => new SvelteWebSocket("wss://example.com/ws#frag")).toThrow(/fragment/);
    expect(() => new SvelteWebSocket("not a url")).toThrow(/invalid/i);
    expect(() => new SvelteWebSocket("wss://example.com/ws", ["v1", "v1"])).toThrow(/duplicated/);
    expect(() => new SvelteWebSocket("wss://example.com/ws", ["bad protocol"])).toThrow(/invalid/);

    const ws = new SvelteWebSocket("wss://example.com/realtime", ["v1.bsatn", "v2.json"], {
      headers: { Authorization: "Bearer secret", "X-Client": "expo-svelte" },
      maxMessageSize: 32 * 1024 * 1024,
    });
    expect(ws.readyState).toBe(SvelteWebSocket.CONNECTING);
    expect(() => ws.send("too early")).toThrow(/CONNECTING/);
    expect(() => ws.close(1001)).toThrow(/close code/);
    expect(() => ws.close(2999)).toThrow(/close code/);
    // 124 UTF-8 bytes ("é" is 2 bytes × 62 = 124 bytes > 123 limit).
    expect(() => ws.close(1000, "é".repeat(62))).toThrow(/123 UTF-8 bytes/);

    const rec = [...mock.sockets.values()][0]!;
    expect(rec.url).toBe("wss://example.com/realtime");
    expect(rec.options?.protocols).toEqual(["v1.bsatn", "v2.json"]);
    expect(rec.options?.headers).toEqual([
      ["Authorization", "Bearer secret"],
      ["X-Client", "expo-svelte"],
    ]);
    expect(rec.options?.maxMessageSize).toBe(32 * 1024 * 1024);

    // Closing while CONNECTING aborts immediately and cleans up on close event.
    ws.close(1000, "cancel");
    expect(ws.readyState).toBe(SvelteWebSocket.CLOSING);
    expect(rec.aborted).toBe(true);
    mock.emit("close", { id: rec.id, code: 1006, reason: "", wasClean: false });
    expect(ws.readyState).toBe(SvelteWebSocket.CLOSED);
    expect(mock.totalListeners()).toBe(0);
  });

  test("binary ArrayBuffer roundtrip and sliced Uint8Array / DataView views send exact bytes with zero JS copy or Base64", () => {
    const mock = createMockNative();
    setNativeModule(mock.mod);

    const ws = new SvelteWebSocket("wss://realtime.example.com/bsatn", "v1.bsatn.spacetimedb");
    ws.binaryType = "arraybuffer";
    // Invalid binaryType assignment is silently ignored per spec.
    ws.binaryType = "invalid" as unknown as "arraybuffer";
    expect(ws.binaryType).toBe("arraybuffer");

    const rec = [...mock.sockets.values()][0]!;
    let opened = false;
    ws.onopen = () => { opened = true; };
    mock.emit("open", { id: rec.id, protocol: "v1.bsatn.spacetimedb", extensions: "permessage-deflate" });
    expect(opened).toBe(true);
    expect(ws.readyState).toBe(SvelteWebSocket.OPEN);
    expect(ws.protocol).toBe("v1.bsatn.spacetimedb");
    expect(ws.extensions).toBe("permessage-deflate");

    // 1. Sliced Uint8Array with non-zero byteOffset (no copy: same Uint8Array instance passed directly to native!).
    const backing = new Uint8Array([0, 1, 2, 0xde, 0xad, 0xbe, 0xef, 99, 100]);
    const sliced = backing.subarray(3, 7);
    expect(sliced.byteOffset).toBe(3);
    expect(sliced.byteLength).toBe(4);
    ws.send(sliced);

    // 2. Sliced DataView over backing buffer.
    const view = new DataView(backing.buffer, 1, 2);
    ws.send(view);

    // 3. Large 2 MiB binary payload integrity check.
    const large = new Uint8Array(2 * 1024 * 1024);
    for (let i = 0; i < large.length; i++) large[i] = (i * 31) & 0xff;
    ws.send(large);

    expect(rec.sent.length).toBe(3);
    expect(rec.sent[0]!.kind).toBe("binary");
    if (rec.sent[0]!.kind === "binary") {
      expect(rec.sent[0]!.rawRef).toBe(sliced);
      expect(Array.from(rec.sent[0]!.bytes)).toEqual([0xde, 0xad, 0xbe, 0xef]);
    }
    if (rec.sent[1]!.kind === "binary") {
      expect(Array.from(rec.sent[1]!.bytes)).toEqual([1, 2]);
    }
    if (rec.sent[2]!.kind === "binary") {
      expect(rec.sent[2]!.bytes.byteLength).toBe(large.byteLength);
      expect(rec.sent[2]!.bytes[0]).toBe(large[0]);
      expect(rec.sent[2]!.bytes[large.length - 1]).toBe(large[large.length - 1]);
    }

    // Incoming binary frame delivered directly as ArrayBuffer (zero-copy when whole buffer matches!).
    const incoming = new Uint8Array([10, 20, 30, 40]);
    const received: unknown[] = [];
    ws.addEventListener("message", (e: { data: unknown }) => received.push(e.data));
    mock.emit("binary", { id: rec.id, data: incoming });
    expect(received.length).toBe(1);
    expect(received[0]).toBe(incoming.buffer);
    expect(Array.from(new Uint8Array(received[0] as ArrayBuffer))).toEqual([10, 20, 30, 40]);

    // Incoming sliced Uint8Array (non-zero byteOffset) delivers exact ArrayBuffer of slice length.
    const subIncoming = backing.subarray(3, 7);
    mock.emit("binary", { id: rec.id, data: subIncoming });
    expect(received.length).toBe(2);
    expect(Array.from(new Uint8Array(received[1] as ArrayBuffer))).toEqual([0xde, 0xad, 0xbe, 0xef]);

    // Clean close.
    let closeEvt: { code: number; reason: string; wasClean: boolean } | undefined;
    ws.onclose = (e) => { closeEvt = { code: e.code, reason: e.reason, wasClean: e.wasClean }; };
    ws.close(1000, "done");
    expect(rec.closed).toEqual({ code: 1000, reason: "done" });
    mock.emit("close", { id: rec.id, code: 1000, reason: "done", wasClean: true });
    expect(closeEvt).toEqual({ code: 1000, reason: "done", wasClean: true });
    expect(mock.totalListeners()).toBe(0);
  });

  test("Blob send preserves strict FIFO ordering with following sends, and binaryType='blob' delivers Blob messages", async () => {
    const mock = createMockNative();
    setNativeModule(mock.mod);

    const ws = new SvelteWebSocket("wss://example.com/blob");
    expect(ws.binaryType).toBe("blob");
    const rec = [...mock.sockets.values()][0]!;
    mock.emit("open", { id: rec.id, protocol: "", extensions: "" });

    const blob = new Blob([new Uint8Array([7, 8, 9])]);
    ws.send(blob);
    ws.send("after-blob");
    ws.send(new Uint8Array([42]));
    expect(ws.bufferedAmount).toBeGreaterThan(0);

    await new Promise((r) => setTimeout(r, 15));
    expect(ws.bufferedAmount).toBe(0);
    expect(rec.sent.length).toBe(3);
    expect(rec.sent[0]!.kind === "binary" && Array.from(rec.sent[0]!.bytes)).toEqual([7, 8, 9]);
    expect(rec.sent[1]).toEqual({ kind: "text", text: "after-blob" });
    expect(rec.sent[2]!.kind === "binary" && Array.from(rec.sent[2]!.bytes)).toEqual([42]);

    // Once the async Blob queue drains, subsequent sends return to the synchronous path immediately.
    ws.send("sync-after-drain");
    expect(rec.sent.length).toBe(4);
    expect(rec.sent[3]).toEqual({ kind: "text", text: "sync-after-drain" });

    // Incoming binary delivered as Blob when binaryType === "blob".
    let gotBlob: Blob | undefined;
    ws.onmessage = (e) => { gotBlob = e.data as Blob; };
    mock.emit("binary", { id: rec.id, data: new Uint8Array([1, 2, 3]) });
    expect(gotBlob).toBeInstanceOf(Blob);
    expect(Array.from(new Uint8Array(await gotBlob!.arrayBuffer()))).toEqual([1, 2, 3]);

    mock.emit("close", { id: rec.id, code: 1000, reason: "", wasClean: true });
  });

  test("rapid open/close lifecycle and once listeners leave zero leaked listeners or sockets", () => {
    const mock = createMockNative();
    setNativeModule(mock.mod);

    for (let i = 0; i < 20; i++) {
      const ws = new SvelteWebSocket("wss://example.com/churn");
      const rec = [...mock.sockets.values()].at(-1)!;
      let calls = 0;
      ws.addEventListener("message", () => { calls++; }, { once: true });
      mock.emit("open", { id: rec.id, protocol: "", extensions: "" });
      mock.emit("message", { id: rec.id, data: "a" });
      mock.emit("message", { id: rec.id, data: "b" });
      expect(calls).toBe(1);
      ws.close(3001, "bye");
      mock.emit("close", { id: rec.id, code: 3001, reason: "bye", wasClean: true });
    }
    expect(mock.totalListeners()).toBe(0);
  });
});
