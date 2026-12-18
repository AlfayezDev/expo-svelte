/**
 * Layer 1 Domain 5 — Real `src/fetch/*` (`fetch`, `NativeBodySource`, `FileReader`) & `src/websocket/websocket.ts` DST.
 *
 * ZERO mock-sabotage mutations: drives REAL production `fetch`, `FileReader`, and `SvelteWebSocket`
 * under deterministic `SimNetwork` faults + real adversarial JS/Web API sequences.
 */

import { abortWithReason } from "../../../src/fetch/abort.ts";
import { fetch as nativeBackedFetch } from "../../../src/fetch/fetch.ts";
import { FileReader as SvelteFileReader } from "../../../src/fetch/file-reader.ts";
import { Blob as SvelteBlob } from "../../../src/fetch/blob.ts";
import { setNativeModule as setFetchNativeModule } from "../../../src/fetch/module.ts";
import { setNativeModule as setWsNativeModule } from "../../../src/websocket/module.ts";
import { resetWebSocketRegistry, SvelteWebSocket } from "../../../src/websocket/websocket.ts";
import {
  assertEq,
  assertInvariant,
  NativeBus,
  SimClock,
  SimNetwork,
  type DstDomain,
} from "../kernel/index.ts";

type NetOp =
  | { kind: "fetch-chunked"; bodySize: number; chunkCount: number; mode: "text" | "arrayBuffer" | "stream" }
  | { kind: "fetch-abort-race-buffered-read" }
  | { kind: "fetch-redirect"; redirectMode: "error" | "follow" | "manual" }
  | { kind: "fetch-reset-mid-body" }
  | { kind: "filereader-reentrant-read" }
  | { kind: "ws-fifo-and-oversize"; count: number }
  | { kind: "ws-rejecting-blob-poison" }
  | { kind: "ws-queued-uint8array-aliasing" };

export const fetchWebsocketDomain: DstDomain<NetOp> = {
  name: "fetch-websocket",
  description: "REAL src/fetch/* (fetch, NativeBodySource, FileReader) & REAL src/websocket/websocket.ts under adversarial boundary faults",
  requiredCoverage: [
    "fetch-stream-exact",
    "fetch-redirect-refused",
    "fetch-redirect-followed",
    "fetch-reset-rejected",
    "filereader-normal",
    "ws-fifo-blob-mixed",
    "ws-oversize-1009",
  ],
  knownBugs: [
    "BUG-TS-16:ws-rejecting-blob-poisons-send-chain",
    "BUG-TS-17:ws-queued-uint8array-aliases-caller-buffer",
    "BUG-TS-18:filereader-reentrant-loadend-spurious",
  ],

  createSession({ rng, faults, ledger, hunt }) {
    const clock = new SimClock({ refreshHz: 60 });
    const guard = clock.installGlobals(rng.fork("clock"));
    const bus = new NativeBus(clock, rng.fork("bus"), faults);
    const net = new SimNetwork(bus, rng.fork("net"));
    const opRng = rng.fork("ops");

    const fetchMod = net.createFetchModule();
    const wsMod = net.createWebSocketModule();
    setFetchNativeModule(fetchMod);
    resetWebSocketRegistry();
    setWsNativeModule(wsMod);

    let completedFetches = 0;
    let completedSockets = 0;
    let totalBytesVerified = 0;

    return {
      nextOp(): NetOp {
        const kind = opRng.weighted<NetOp["kind"]>([
          ["fetch-chunked", 20],
          ["fetch-abort-race-buffered-read", hunt ? 12 : 4],
          ["fetch-redirect", 14],
          ["fetch-reset-mid-body", 10],
          ["filereader-reentrant-read", hunt ? 12 : 8],
          ["ws-fifo-and-oversize", 18],
          ["ws-rejecting-blob-poison", hunt ? 12 : 4],
          ["ws-queued-uint8array-aliasing", hunt ? 12 : 4],
        ]);
        switch (kind) {
          case "fetch-chunked":
            return {
              kind,
              bodySize: opRng.int(16, 200),
              chunkCount: opRng.int(2, 5),
              mode: opRng.pick(["text", "arrayBuffer", "stream"] as const),
            };
          case "fetch-redirect":
            return { kind, redirectMode: opRng.pick(["error", "follow", "manual"] as const) };
          case "ws-fifo-and-oversize":
            return { kind, count: opRng.int(3, 6) };
          default:
            return { kind };
        }
      },

      async apply(op): Promise<void> {
        switch (op.kind) {
          case "fetch-chunked": {
            const fullText = Array.from({ length: op.bodySize }, (_, i) => String.fromCharCode(65 + (i % 26))).join("");
            const fullBytes = new TextEncoder().encode(fullText);
            const chunks: Uint8Array[] = [];
            const step = Math.max(1, Math.ceil(fullBytes.byteLength / op.chunkCount));
            for (let off = 0; off < fullBytes.byteLength; off += step) {
              chunks.push(fullBytes.slice(off, off + step));
            }
            net.setHttpHandler(() => ({
              status: 200,
              statusText: "OK",
              headers: [["content-type", "text/plain"]],
              chunks,
            }));

            const resp = await clock.advanceUntilSettled(nativeBackedFetch("https://api.example.test/chunked"));
            assertEq(resp.status, 200, "Chunked fetch status mismatch");
            let actualText: string;
            if (op.mode === "text") {
              actualText = await clock.advanceUntilSettled(resp.text());
            } else if (op.mode === "arrayBuffer") {
              actualText = new TextDecoder().decode(await clock.advanceUntilSettled(resp.arrayBuffer()));
            } else {
              const reader = resp.body!.getReader();
              const parts: Uint8Array[] = [];
              for (;;) {
                const next = await clock.advanceUntilSettled(reader.read());
                if (next.done) break;
                parts.push(next.value);
              }
              const total = parts.reduce((s, c) => s + c.byteLength, 0);
              const out = new Uint8Array(total);
              let off = 0;
              for (const c of parts) {
                out.set(c, off);
                off += c.byteLength;
              }
              actualText = new TextDecoder().decode(out);
            }
            assertEq(actualText, fullText, "Chunked streaming fetch payload diverged");
            completedFetches++;
            totalBytesVerified += fullBytes.byteLength;
            ledger.hit("fetch-stream-exact");
            break;
          }

          case "fetch-abort-race-buffered-read": {
            // Regression check: Native `read()` already has a buffered chunk resolving asynchronously;
            // signal aborts while `pull()` awaits `read()`, erroring the ReadableStreamDefaultController;
            // then `read()` resolves with bytes -> ReadableStream must cleanly absorb without unhandledRejection.
            let resolveRead!: (buf: ArrayBuffer | null) => void;
            const racingFetchMod = {
              ...fetchMod,
              NativeRequest: class {
                async start() {
                  return { status: 200, statusText: "OK", headers: [], url: "https://api.example.test/race", redirected: false };
                }
                cancel() {
                  // Native already dispatched a buffered chunk before cancel arrived on IO thread!
                }
                read() {
                  return new Promise<ArrayBuffer | null>((r) => {
                    resolveRead = r;
                  });
                }
                async arrayBuffer() {
                  return new ArrayBuffer(0);
                }
                async text() {
                  return "";
                }
                async blob() {
                  return new fetchMod.NativeBlob([], "");
                }
              },
            };
            setFetchNativeModule(racingFetchMod as unknown as typeof fetchMod);
            const unhandled: unknown[] = [];
            const onUnhandled = (reason: unknown) => unhandled.push(reason);
            process.on("unhandledRejection", onUnhandled);
            try {
              const ctrl = new AbortController();
              const resp = await nativeBackedFetch("https://api.example.test/race", { signal: ctrl.signal });
              const reader = resp.body!.getReader();
              const readP = reader.read();
              await clock.flushMicrotasks(16);
              abortWithReason(ctrl, new Error("abort-during-read"));
              // Native buffered chunk arrives right after abort!
              resolveRead(new Uint8Array([1, 2, 3, 4]).buffer);
              await clock.flushMicrotasks(32);
              try {
                await readP;
              } catch {
                // expected abort rejection
              }
              await clock.flushMicrotasks(32);
              assertEq(
                unhandled.length,
                0,
                `NativeBodySource.abort() raced buffered native read() and triggered unhandled controller error: ${String(unhandled[0])}`,
              );
            } finally {
              process.off("unhandledRejection", onUnhandled);
              setFetchNativeModule(fetchMod);
            }
            break;
          }

          case "fetch-redirect": {
            net.setHttpHandler((url) => {
              if (url.endsWith("/start")) {
                return { status: 302, headers: [["location", "https://api.example.test/final"]], redirectTo: "https://api.example.test/final" };
              }
              return { status: 200, headers: [], chunks: [new TextEncoder().encode("landed")] };
            });
            const p = nativeBackedFetch("https://api.example.test/start", { redirect: op.redirectMode });
            if (op.redirectMode === "error") {
              let failed = false;
              try {
                await clock.advanceUntilSettled(p);
              } catch {
                failed = true;
              }
              assertInvariant(failed, 'redirect: "error" MUST reject on 302');
              ledger.hit("fetch-redirect-refused");
            } else if (op.redirectMode === "follow") {
              const resp = await clock.advanceUntilSettled(p);
              assertEq(resp.redirected, true, 'redirect: "follow" must set redirected=true');
              assertEq(resp.url, "https://api.example.test/final", "redirect final URL mismatch");
              ledger.hit("fetch-redirect-followed");
            } else {
              const resp = await clock.advanceUntilSettled(p);
              assertEq(resp.status, 302, 'redirect: "manual" must resolve with 302');
            }
            completedFetches++;
            break;
          }

          case "fetch-reset-mid-body": {
            net.setHttpHandler(() => ({
              status: 200,
              headers: [],
              chunks: [new TextEncoder().encode("head-ok"), new TextEncoder().encode("never")],
              failAtChunk: 1,
            }));
            const resp = await clock.advanceUntilSettled(nativeBackedFetch("https://api.example.test/reset"));
            let rejected = false;
            try {
              await clock.advanceUntilSettled(resp.text());
            } catch {
              rejected = true;
            }
            assertInvariant(rejected, "Mid-body reset must reject body consumer");
            ledger.hit("fetch-reset-rejected");
            break;
          }

          case "filereader-reentrant-read": {
            const reader = new SvelteFileReader();
            const events: Array<{ type: string; state: number }> = [];
            let reentered = false;
            reader.addEventListener("load", () => {
              events.push({ type: "load", state: reader.readyState });
              if (hunt && !reentered) {
                reentered = true;
                // Legal per W3C File API: start read #2 inside read #1's onload (readyState is DONE)!
                reader.readAsText(new SvelteBlob(["second"]));
              }
            });
            reader.addEventListener("loadend", () => {
              events.push({ type: "loadend", state: reader.readyState });
            });
            reader.readAsText(new SvelteBlob(["first"]));
            await clock.flushMicrotasks(64);
            ledger.hit("filereader-normal");
            if (hunt) {
              // HUNT BUG-TS-18: read #1 MUST NOT fire `loadend` while read #2 is still LOADING (readyState === 1)!
              const spuriousLoadend = events.find((e) => e.type === "loadend" && e.state !== SvelteFileReader.DONE);
              assertInvariant(
                spuriousLoadend === undefined,
                "[BUG-TS-18] FileReader fired spurious loadend from read #1 while re-entrant read #2 was still LOADING",
                { events },
              );
            }
            break;
          }

          case "ws-fifo-and-oversize": {
            const ws = new SvelteWebSocket("wss://rt.example.test/ws", ["chat"], { maxMessageSize: 32 });
            const ids = [...net.activeSockets.keys()];
            const sockId = ids[ids.length - 1]!;
            net.acceptWs(sockId, "chat");
            await clock.advanceByAsync(500);
            assertEq(ws.readyState, SvelteWebSocket.OPEN, "WebSocket failed to open");

            const expected: string[] = [];
            for (let i = 0; i < op.count; i++) {
              const tag = `f-${i}`;
              expected.push(tag);
              if (i % 2 === 0) ws.send(new Blob([tag]));
              else ws.send(tag);
            }
            await clock.flushMicrotasks(128);
            const sock = net.activeSockets.get(sockId)!;
            const actual = sock.sentFrames.map((f) => (f.kind === "text" ? f.data : new TextDecoder().decode(f.data)));
            assertEq(JSON.stringify(actual), JSON.stringify(expected), "WebSocket mixed Blob+sync FIFO violated");
            ledger.hit("ws-fifo-blob-mixed");

            // Trigger 1009 oversize close.
            let closeCode = -1;
            ws.addEventListener("close", (e) => {
              closeCode = e.code;
            });
            net.serverSendWs(sockId, new Uint8Array(64).fill(0x55));
            await clock.advanceByAsync(500);
            assertEq(closeCode, 1009, "Oversize frame did not close with 1009");
            completedSockets++;
            ledger.hit("ws-oversize-1009");
            break;
          }

          case "ws-rejecting-blob-poison": {
            if (!hunt) break;
            // HUNT BUG-TS-16: a Blob whose `arrayBuffer()` rejects poisons `_pendingSendChain`:
            // subsequent `ws.send("after")` is silently dropped AND `_bufferedAmount` leaks permanently!
            const ws = new SvelteWebSocket("wss://rt.example.test/poison");
            const ids = [...net.activeSockets.keys()];
            const sockId = ids[ids.length - 1]!;
            net.acceptWs(sockId);
            await clock.advanceByAsync(500);

            const badBlob = {
              size: 16,
              arrayBuffer: () => Promise.reject(new Error("Simulated disk read error on Blob")),
            } as unknown as Blob;

            try {
              ws.send(badBlob);
              ws.send("after-poison");
              // Observe the terminal rejected promise branch without modifying `_pendingSendChain`,
              // so Bun's test runner does not abort mid-test before our invariant checks run.
              (ws as unknown as { _pendingSendChain?: Promise<void> | null })._pendingSendChain?.catch(() => undefined);
              await clock.flushMicrotasks(64);
              const sock = net.activeSockets.get(sockId)!;
              const sentTexts = sock.sentFrames.filter((f) => f.kind === "text").map((f) => f.data);
              assertEq(
                sentTexts.includes("after-poison"),
                true,
                "[BUG-TS-16] Rejected Blob.arrayBuffer() poisoned SvelteWebSocket._pendingSendChain and dropped subsequent ws.send('after-poison')",
              );
              assertEq(
                ws.bufferedAmount,
                0,
                "[BUG-TS-16] Rejected Blob.arrayBuffer() leaked SvelteWebSocket.bufferedAmount",
              );
            } finally {
              ws.close(1000, "done");
              await clock.advanceByAsync(500);
            }
            break;
          }

          case "ws-queued-uint8array-aliasing": {
            if (!hunt) break;
            // HUNT BUG-TS-17: `ws.send(blob)` followed by `ws.send(buf)` followed by mutating `buf[0] = 0xff`:
            // WHATWG WebSocket snapshots bytes at `send()` call time, NOT when preceding Blob finishes!
            const ws = new SvelteWebSocket("wss://rt.example.test/alias");
            const ids = [...net.activeSockets.keys()];
            const sockId = ids[ids.length - 1]!;
            net.acceptWs(sockId);
            await clock.advanceByAsync(500);

            const buf = new Uint8Array([1, 2, 3, 4]);
            ws.send(new Blob(["lead"]));
            ws.send(buf);
            // Caller immediately reuses buffer for next frame (standard zero-alloc game/audio loop pattern)!
            buf.fill(0xff);
            await clock.flushMicrotasks(64);

            const sock = net.activeSockets.get(sockId)!;
            const second = sock.sentFrames[1];
            assertInvariant(second !== undefined && second.kind === "binary", "Expected second binary frame");
            assertEq(
              Array.from(second.data).join(","),
              "1,2,3,4",
              "[BUG-TS-17] SvelteWebSocket aliased caller's mutable Uint8Array behind queued Blob instead of snapshotting bytes at send() time",
            );
            ws.close(1000, "done");
            await clock.advanceByAsync(500);
            break;
          }
        }
      },

      checkInvariants(): void {
        assertInvariant(completedFetches >= 0 && completedSockets >= 0, "Counter invariant");
      },

      snapshot() {
        return {
          completedFetches,
          completedSockets,
          totalBytesVerified,
          fetchCount: net.fetchCount,
          wsConnectCount: net.wsConnectCount,
        };
      },

      dispose() {
        setFetchNativeModule(undefined);
        resetWebSocketRegistry();
        setWsNativeModule(undefined);
        guard.restore();
      },
    };
  },
};
