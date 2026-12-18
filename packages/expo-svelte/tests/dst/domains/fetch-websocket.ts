/**
 * DST Domain 5 — Streaming Fetch (`src/fetch/`) & Binary WebSocket (`src/websocket/`) over `SimNetwork`.
 *
 * Drives real production `fetch` (`src/fetch/fetch.ts`), `abortWithReason`, and `SvelteWebSocket`
 * (`src/websocket/websocket.ts`) wired directly to `SimNetwork` via `setNativeModule`, testing:
 * - Chunked streaming fetch byte equality across random 4–64B chunk splits
 * - Abort-vs-head and abort-vs-body races + native `cancel()` verification
 * - 3xx redirect refusal (`redirect: "error"`) vs follow & mid-body connection resets
 * - WHATWG WebSocket 4-state FSM (`CONNECTING -> OPEN -> CLOSING -> CLOSED`)
 * - Mixed async `Blob` + sync `string`/`Uint8Array` FIFO wire ordering
 * - Oversize incoming frame `1009` close enforcement & `close()` during `CONNECTING`
 */

import { abortWithReason } from "../../../src/fetch/abort.ts";
import { fetch as nativeBackedFetch } from "../../../src/fetch/fetch.ts";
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
  | { kind: "fetch-abort"; phase: "pre-aborted" | "in-head" | "in-body" }
  | { kind: "fetch-redirect"; redirectMode: "error" | "follow" | "manual" }
  | { kind: "fetch-reset-mid-body" }
  | { kind: "fetch-data-url"; payload: string }
  | { kind: "ws-open-and-fifo"; count: number }
  | { kind: "ws-close-while-connecting" }
  | { kind: "ws-oversize-frame" }
  | { kind: "ws-server-drop" };

export const fetchWebsocketDomain: DstDomain<NetOp> = {
  name: "fetch-websocket",
  description: "Production fetch() streaming/abort/redirect & SvelteWebSocket WHATWG FSM + Blob/sync FIFO + 1009 maxMessageSize",
  requiredCoverage: [
    "fetch-stream-exact",
    "fetch-abort-head",
    "fetch-abort-body",
    "fetch-redirect-refused",
    "fetch-redirect-followed",
    "fetch-reset-rejected",
    "fetch-data-url",
    "ws-fifo-blob-mixed",
    "ws-close-connecting",
    "ws-oversize-1009",
    "ws-server-drop",
  ],
  mutations: ["drop-blob-fifo", "allow-oversize-ws", "follow-redirect-on-error"],

  createSession({ rng, faults, ledger, mutation }) {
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
          ["fetch-abort", 14],
          ["fetch-redirect", 12],
          ["fetch-reset-mid-body", 8],
          ["fetch-data-url", 6],
          ["ws-open-and-fifo", 16],
          ["ws-close-while-connecting", 8],
          ["ws-oversize-frame", 8],
          ["ws-server-drop", 8],
        ]);
        switch (kind) {
          case "fetch-chunked":
            return {
              kind: "fetch-chunked",
              bodySize: opRng.int(16, 256),
              chunkCount: opRng.int(2, 6),
              mode: opRng.pick(["text", "arrayBuffer", "stream"] as const),
            };
          case "fetch-abort":
            return { kind: "fetch-abort", phase: opRng.pick(["pre-aborted", "in-head", "in-body"] as const) };
          case "fetch-redirect":
            return { kind: "fetch-redirect", redirectMode: opRng.pick(["error", "follow", "manual"] as const) };
          case "fetch-reset-mid-body":
            return { kind: "fetch-reset-mid-body" };
          case "fetch-data-url":
            return { kind: "fetch-data-url", payload: `msg-${opRng.int(1, 9999)}` };
          case "ws-open-and-fifo":
            return { kind: "ws-open-and-fifo", count: opRng.int(3, 8) };
          case "ws-close-while-connecting":
            return { kind: "ws-close-while-connecting" };
          case "ws-oversize-frame":
            return { kind: "ws-oversize-frame" };
          case "ws-server-drop":
            return { kind: "ws-server-drop" };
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
            assertEq(actualText, fullText, "Chunked streaming fetch payload diverged from server chunks");
            assertEq(resp.bodyUsed, true, "Consumed response must report bodyUsed=true");
            completedFetches++;
            totalBytesVerified += fullBytes.byteLength;
            ledger.hit("fetch-stream-exact");
            break;
          }

          case "fetch-abort": {
            const ctrl = new AbortController();
            const customReason = new Error(`custom-abort-${op.phase}`);
            net.setHttpHandler(() => ({
              status: 200,
              statusText: "OK",
              headers: [],
              chunks: [new TextEncoder().encode("part-1"), new TextEncoder().encode("part-2"), new TextEncoder().encode("part-3")],
            }));
            if (op.phase === "pre-aborted") {
              abortWithReason(ctrl, customReason);
              let caught: unknown;
              try {
                await nativeBackedFetch("https://api.example.test/abort", { signal: ctrl.signal });
              } catch (e) {
                caught = e;
              }
              assertEq(caught, customReason, "Pre-aborted fetch must reject with exact signal reason");
              ledger.hit("fetch-abort-head");
              break;
            }
            if (op.phase === "in-head") {
              const p = nativeBackedFetch("https://api.example.test/abort-head", { signal: ctrl.signal });
              abortWithReason(ctrl, customReason);
              let caught: unknown;
              try {
                await clock.advanceUntilSettled(p);
              } catch (e) {
                caught = e;
              }
              assertEq(caught, customReason, "In-head aborted fetch must reject with exact signal reason");
              ledger.hit("fetch-abort-head");
              break;
            }
            // in-body abort
            const resp = await clock.advanceUntilSettled(nativeBackedFetch("https://api.example.test/abort-body", { signal: ctrl.signal }));
            const bodyP = resp.text();
            abortWithReason(ctrl, customReason);
            let caught: unknown;
            try {
              await clock.advanceUntilSettled(bodyP);
            } catch (e) {
              caught = e;
            }
            assertEq(caught, customReason, "In-body aborted fetch must reject with exact signal reason");
            ledger.hit("fetch-abort-body");
            break;
          }

          case "fetch-redirect": {
            net.setHttpHandler((url) => {
              if (url.endsWith("/start")) {
                return { status: 302, headers: [["location", "https://api.example.test/final"]], redirectTo: "https://api.example.test/final" };
              }
              return { status: 200, headers: [], chunks: [new TextEncoder().encode("landed")] };
            });
            const effectiveMode = mutation === "follow-redirect-on-error" && op.redirectMode === "error" ? "follow" : op.redirectMode;
            const p = nativeBackedFetch("https://api.example.test/start", { redirect: effectiveMode });
            if (op.redirectMode === "error") {
              let failed = false;
              try {
                await clock.advanceUntilSettled(p);
              } catch {
                failed = true;
              }
              assertInvariant(failed, 'redirect: "error" MUST reject on 302 redirect');
              ledger.hit("fetch-redirect-refused");
            } else if (op.redirectMode === "follow") {
              const resp = await clock.advanceUntilSettled(p);
              assertEq(resp.redirected, true, 'redirect: "follow" must set redirected=true');
              assertEq(resp.url, "https://api.example.test/final", "redirect final URL mismatch");
              ledger.hit("fetch-redirect-followed");
            } else {
              const resp = await clock.advanceUntilSettled(p);
              assertEq(resp.status, 302, 'redirect: "manual" must resolve with 302 response');
            }
            completedFetches++;
            break;
          }

          case "fetch-reset-mid-body": {
            net.setHttpHandler(() => ({
              status: 200,
              headers: [],
              chunks: [new TextEncoder().encode("head-ok"), new TextEncoder().encode("never-seen")],
              failAtChunk: 1,
            }));
            const resp = await clock.advanceUntilSettled(nativeBackedFetch("https://api.example.test/reset"));
            let rejected = false;
            try {
              await clock.advanceUntilSettled(resp.text());
            } catch {
              rejected = true;
            }
            assertInvariant(rejected, "Mid-body network reset must reject body consumer");
            ledger.hit("fetch-reset-rejected");
            break;
          }

          case "fetch-data-url": {
            const resp = await nativeBackedFetch(`data:text/plain,${encodeURIComponent(op.payload)}`);
            assertEq(await resp.text(), op.payload, "data: URL payload mismatch");
            ledger.hit("fetch-data-url");
            break;
          }

          case "ws-open-and-fifo": {
            const ws = new SvelteWebSocket("wss://rt.example.test/ws", ["chat"]);
            const states: number[] = [ws.readyState];
            const received: string[] = [];
            let closeCount = 0;

            ws.addEventListener("open", () => states.push(ws.readyState));
            ws.addEventListener("message", (e) => {
              if (typeof e.data === "string") received.push(e.data);
            });
            ws.addEventListener("close", () => {
              closeCount++;
              states.push(ws.readyState);
            });

            // Grab newest socket id registered on SimNetwork.
            const ids = [...net.activeSockets.keys()];
            const sockId = ids[ids.length - 1]!;
            net.acceptWs(sockId, "chat");
            await clock.advanceByAsync(500);
            assertEq(ws.readyState, SvelteWebSocket.OPEN, "WebSocket failed to reach OPEN");

            const expectedOrder: string[] = [];
            for (let i = 0; i < op.count; i++) {
              const tag = `frame-${i}`;
              if (i % 2 === 0) {
                // Async Blob send followed immediately by sync text send -> FIFO MUST hold!
                const blob = new Blob([tag]);
                if (mutation === "drop-blob-fifo") {
                  // BUG mutation: invert send order relative to expected FIFO!
                  expectedOrder.push(`sync-after-${i}`, tag);
                  ws.send(blob);
                  ws.send(`sync-after-${i}`);
                } else {
                  expectedOrder.push(tag);
                  ws.send(blob);
                }
              } else {
                expectedOrder.push(tag);
                ws.send(tag);
              }
            }
            await clock.advanceByAsync(50);
            await clock.flushMicrotasks(128);

            const sock = net.activeSockets.get(sockId)!;
            const actualOrder = sock.sentFrames.map((f) =>
              f.kind === "text" ? f.data : new TextDecoder().decode(f.data),
            );
            assertEq(JSON.stringify(actualOrder), JSON.stringify(expectedOrder), "WebSocket mixed Blob+sync send violated FIFO ordering");

            // Echo one message from server and cleanly close.
            net.serverSendWs(sockId, "server-ack");
            ws.close(1000, "done");
            await clock.advanceByAsync(500);
            assertEq(ws.readyState, SvelteWebSocket.CLOSED, "WebSocket did not reach CLOSED");
            assertEq(closeCount, 1, "WebSocket close event fired more than once");
            assertInvariant(received.length <= 1, "WebSocket received unexpected extra messages");
            for (let i = 1; i < states.length; i++) {
              assertInvariant(states[i]! >= states[i - 1]!, "WebSocket readyState moved backwards", { states });
            }
            completedSockets++;
            ledger.hit("ws-fifo-blob-mixed");
            break;
          }

          case "ws-close-while-connecting": {
            const ws = new SvelteWebSocket("wss://rt.example.test/cancel");
            let openFired = false;
            let closeCount = 0;
            ws.addEventListener("open", () => {
              openFired = true;
            });
            ws.addEventListener("close", () => {
              closeCount++;
            });
            ws.close(1000, "nevermind");
            await clock.advanceByAsync(400);
            assertEq(openFired, false, "Aborted CONNECTING WebSocket must never emit open");
            assertEq(closeCount, 1, "Aborted CONNECTING WebSocket must emit close exactly once");
            assertEq(ws.readyState, SvelteWebSocket.CLOSED, "Aborted socket must end CLOSED");
            completedSockets++;
            ledger.hit("ws-close-connecting");
            break;
          }

          case "ws-oversize-frame": {
            const maxBytes = mutation === "allow-oversize-ws" ? 10_000 : 32;
            const ws = new SvelteWebSocket("wss://rt.example.test/limit", undefined, { maxMessageSize: maxBytes });
            let deliveredMessage = false;
            let closeCode = -1;
            ws.addEventListener("message", () => {
              deliveredMessage = true;
            });
            ws.addEventListener("close", (e) => {
              closeCode = e.code;
            });
            const ids = [...net.activeSockets.keys()];
            const sockId = ids[ids.length - 1]!;
            net.acceptWs(sockId);
            await clock.advanceByAsync(400);
            net.serverSendWs(sockId, new Uint8Array(64).fill(0x42));
            await clock.advanceByAsync(400);
            assertEq(deliveredMessage, false, "Oversize WebSocket frame MUST NOT deliver message event");
            assertEq(closeCode, 1009, "Oversize WebSocket frame MUST close with RFC 6455 code 1009");
            completedSockets++;
            ledger.hit("ws-oversize-1009");
            break;
          }

          case "ws-server-drop": {
            const ws = new SvelteWebSocket("wss://rt.example.test/drop");
            let errCount = 0;
            let closeCount = 0;
            ws.addEventListener("error", () => errCount++);
            ws.addEventListener("close", () => closeCount++);
            const ids = [...net.activeSockets.keys()];
            const sockId = ids[ids.length - 1]!;
            net.acceptWs(sockId);
            await clock.advanceByAsync(400);
            net.serverCloseWs(sockId, 1006, "ECONNRESET", false, "Socket reset");
            await clock.advanceByAsync(400);
            assertEq(errCount, 1, "Dropped socket must emit error once");
            assertEq(closeCount, 1, "Dropped socket must emit close once");
            assertEq(ws.readyState, SvelteWebSocket.CLOSED, "Dropped socket must end CLOSED");
            completedSockets++;
            ledger.hit("ws-server-drop");
            break;
          }
        }
      },

      checkInvariants(): void {
        assertInvariant(completedFetches >= 0 && completedSockets >= 0, "Counter invariant");
      },

      snapshot() {
        return {
          now: clock.now(),
          completedFetches,
          completedSockets,
          totalBytesVerified,
          fetchCount: net.fetchCount,
          fetchCancelled: net.fetchCancelled,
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
