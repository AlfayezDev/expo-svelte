import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import { getDomain } from "./domains/registry.ts";
import { readReproCapsule, runSeed } from "./kernel/index.ts";
import { runCppVopr, runKotlinVopr } from "./native-runner.ts";

/**
 * Discovered Real Production Bugs — Pinned across all 3 Layers (TS, Kotlin JVM, C++20 ASan+UBSan).
 *
 * ZERO theatre: every `test.failing(...)` below replays a REAL failing reproducer directly against
 * unmodified production code (`src/`, `native/svelte-core/android/`, `native/svelte-core/ios/`).
 *
 * Graduation workflow (when fixing a bug):
 * 1. Fix the root cause in `src/` or `native/`.
 * 2. Run `bun test tests/dst/discovered-bugs.test.ts` — Bun will report an unexpected PASS on that bug!
 * 3. Change `test.failing(...)` -> `test(...)` (and remove the bug from the domain's `knownBugs` / `!hunt` skip)
 *    so the reproducer becomes a permanent regression guard forever.
 *
 * Full root-cause catalog & source file:line citations live in `tests/dst/FINDINGS.md`.
 */

const REPRO_DIR = resolve(import.meta.dirname, "repros");

const hasTool = (name: string): boolean => spawnSync("which", [name], { stdio: "ignore" }).status === 0;
const HAS_KOTLIN = hasTool("kotlinc") && hasTool("java");
const HAS_CPP = hasTool("g++");

/** Bugs already fixed in production and graduated from `test.failing` to permanent passing `test` specs. */
const GRADUATED = new Set<string>([
  // Wave 1 — 14 Critical (Memory Safety, Crashes, OTA & Data Loss)
  "BUG-TS-11",
  "BUG-TS-16",
  "BUG-TS-23",
  "BUG-TS-24",
  "BUG-TS-25",
  "BUG-KT-01",
  "BUG-KT-05",
  "BUG-KT-07",
  "BUG-KT-13",
  "BUG-KT-14",
  "BUG-KT-15",
  "BUG-CPP-02",
  "BUG-CPP-04",
  "BUG-CPP-09",
  // Wave 2A — 17 High TypeScript bugs
  "BUG-TS-01",
  "BUG-TS-02",
  "BUG-TS-03",
  "BUG-TS-04",
  "BUG-TS-05",
  "BUG-TS-06",
  "BUG-TS-07",
  "BUG-TS-08",
  "BUG-TS-08b",
  "BUG-TS-09",
  "BUG-TS-10",
  "BUG-TS-13",
  "BUG-TS-14",
  "BUG-TS-15",
  "BUG-TS-17",
  "BUG-TS-20",
  "BUG-TS-22",
  // Wave 2B — 12 High Kotlin & C++20 bugs
  "BUG-KT-02",
  "BUG-KT-03",
  "BUG-KT-06",
  "BUG-KT-08",
  "BUG-KT-09",
  "BUG-KT-10",
  "BUG-KT-11",
  "BUG-CPP-01",
  "BUG-CPP-03",
  "BUG-CPP-05",
  "BUG-CPP-06",
  "BUG-CPP-07",
]);

const spec = (id: string) => (GRADUATED.has(id) ? test : test.failing);

const TS_BUGS: ReadonlyArray<readonly [id: string, title: string]> = [
  ["BUG-TS-01", "src/fabric/host.ts: F_VISUAL_AHEAD revert + layout commit leaves native opacity/bg stuck"],
  ["BUG-TS-02", "src/fabric/responder.ts: multi-touch dropped topTouchEnd permanently wedges responder"],
  ["BUG-TS-03", "src/fabric/pressability.ts: receive() overwrites synchronous reset() inside onPressIn"],
  ["BUG-TS-04", "src/fabric/engine-animator.ts: ignores native finished=false cancel and fires safety-timer onfinish"],
  ["BUG-TS-05", "src/fabric/navigation.ts: decodeRecords throws unhandled URIError on malformed percent sequence"],
  ["BUG-TS-05b", "src/fabric/navigation.ts: decodeRecords produces sheetInitialDetent=-1 on empty dt="],
  ["BUG-TS-06", "src/router.svelte.ts: prepareLink + discardLink leaves autoPrepared set and drops next navigate()"],
  ["BUG-TS-07", "src/router.svelte.ts: reclaiming parked keepAlive screens corrupts native Stack screen z-order"],
  ["BUG-TS-08", "src/router.svelte.ts: pop + re-push before exited() leaves route both live and parked"],
  ["BUG-TS-08b", "src/router.svelte.ts: fork() mutates non-reactive parkOrder so discard() leaks keepAlive screens past cap"],
  ["BUG-TS-09", "src/portal.svelte.ts: toggling onRequestClose re-registers BackHandler ahead of visually topmost portal"],
  ["BUG-TS-10", "src/components/List.svelte: firedFor permanently disables onEndReached after same-length array refresh"],
  ["BUG-TS-11", "src/vsync-batch.ts: re-entrant dispose() inside overflow flush-now crashes with null keyedIndex"],
  ["BUG-TS-12", "src/list-window.ts: assignRecycleSlots grows mounted slot pool unboundedly across distinct itemTypes"],
  ["BUG-TS-13", "src/push/client.ts: slow native.unregister() racing subscribe() wipes new provider token"],
  ["BUG-TS-14", "src/push/client.ts: concurrent subscribe({ save }) coalesces onto first save and skips second save"],
  ["BUG-TS-15", "src/push/client.ts: notification tap arriving between openLaunchURL() and Router listener is dropped"],
  ["BUG-TS-16b", "src/push/client.ts: slower earlier opened() hook resolves last and clobbers newer tap navigation"],
  ["BUG-TS-16", "src/websocket/websocket.ts: rejected Blob.arrayBuffer() poisons _pendingSendChain and leaks bufferedAmount"],
  ["BUG-TS-17", "src/websocket/websocket.ts: queued Uint8Array behind Blob aliases caller's mutated buffer"],
  ["BUG-TS-18", "src/fetch/file-reader.ts: re-entrant read inside onload fires spurious loadend while read #2 is LOADING"],
  ["BUG-TS-20", "src/updates/client.ts: evaluate() ignores persisted store.metadata.manifestFilters when header omitted"],
  ["BUG-TS-21", "src/updates/client.ts: checkForUpdateAsync() with noUpdateAvailable clobbers pending=true back to false"],
  ["BUG-TS-22", "src/updates/client.ts: uppercase iOS native.updateId misses lowercased store.updates metadata lookup"],
  ["BUG-TS-23", "src/indexed-db.ts: tx.abort() inside put.onsuccess fails to roll back earlier put() writes"],
  ["BUG-TS-24", "src/indexed-db.ts: throwing inside onupgradeneeded still persists bumped version, skipping migration on retry"],
  ["BUG-TS-25", "src/indexed-db.ts: store.openCursor() misses key written earlier in the same readwrite transaction"],
  ["BUG-TS-26", "src/geolocation.ts: watchPosition({ timeout: 0, maximumAge }) fires spurious TIMEOUT after delivering cached fix"],
  ["BUG-TS-27", "src/geolocation.ts: clearWatch() during pending startWatch calls native.stopWatch() twice"],
];

const KOTLIN_BUGS: ReadonlyArray<readonly [id: string, suite: string, title: string]> = [
  ["BUG-KT-01", "tx", "TransactionOrder.kt: apply() throwing strands remaining queued transactions with empty looper"],
  ["BUG-KT-02", "anim", "AnimRules.kt: fixed IntArray(8) drops sink.finished() for animations #9+ completing on one tag"],
  ["BUG-KT-03", "anim", "AnimRules.kt: replacing animation ID with narrower trackMask leaks dropped tracks without restoreTracks()"],
  ["BUG-KT-04", "viewport", "ViewportHoldRules.kt: nowMs == 0L collides with holdStartedAtMs == 0L sentinel"],
  ["BUG-KT-05", "updates", "UpdateStore.kt: JSONObject.NULL on embeddedCreatedAt throws JSONException and wipes stored updates"],
  ["BUG-KT-06", "updates", "UpdateStore.kt: matchesFilters lowercases metadata keys but not filter keys"],
  ["BUG-KT-07", "updates", "UpdateStore.kt: commit() overwrites a fatal-blacklisted update ID back to status=ready"],
  ["BUG-KT-08", "ws", "WebSocketClient.kt: synchronous onOpen runs before ws=created assignment (sendText returns -1)"],
  ["BUG-KT-09", "ws", "WebSocketClient.kt: oversize 1009 close fails to set closed=true, delivering trailing frames"],
  ["BUG-KT-10", "push", "PushWaits.kt: duplicate ShowGate.hold(id) overwrites map and causes double notification"],
  ["BUG-KT-11", "push", "PushTaps.kt: TapLedger.firstTime mutates in-memory ids before store.save(), dropping retries on I/O error"],
  ["BUG-KT-12", "push", "PushWaits.kt: BackgroundWaits.done(id) returns true twice before await(id)"],
  ["BUG-KT-13", "body", "BodyBuffer.kt: readAllBytes silently truncates stream to expectedLength instead of throwing overrun error"],
  ["BUG-KT-14", "wire", "A11yWire.kt & StyleWire.kt: unchecked array bounds crash on truncated/negative wire payloads"],
  ["BUG-KT-15", "updates", "UpdateStore.kt: select() treats uninitialized buildTime=0L as binary upgrade and wipes rollBackToEmbedded"],
];

const CPP_BUGS: ReadonlyArray<readonly [id: string, suite: string, title: string]> = [
  ["BUG-CPP-01", "foreign", "ForeignSplit.h: reparenting foreign root under foreign parent misclassifies as Owner::Root"],
  ["BUG-CPP-02", "foreign", "ForeignSplit.h: 2-node parent cycle triggers unbounded recursion stack overflow in Ownership::resolve()"],
  ["BUG-CPP-03", "animated", "AnimatedBridge.h: rejecting typed View 0 after non-typed View 1 reorders View 1 ahead of View 0"],
  ["BUG-CPP-04", "animated", "AnimatedBridge.h: duplicate rejected ordinal triggers ASan heap-buffer-overflow on restInts"],
  ["BUG-CPP-05", "nav-diff", "PropsEncoderNavRecords.h vs ExpoSvelteID.cpp: duplicate nav-ID key precedence divergence (Android vs iOS)"],
  ["BUG-CPP-06", "nav-diff", "PropsEncoderNavRecords.h vs ExpoSvelteID.cpp: uppercase hex color accepted on Android, rejected on iOS"],
  ["BUG-CPP-07", "nav-diff", "PropsEncoderNavRecords.h vs ExpoSvelteID.cpp: empty dt= detent list divergence (Android vs iOS)"],
  ["BUG-CPP-08", "nav-diff", "PropsEncoderNavRecords.h & ExpoSvelteID.cpp: negative di=-3 sheetInitialDetent accepted unclamped"],
  ["BUG-CPP-09", "screens", "SvelteScreensCore.h: detentHeight() returns NaN on NaN fraction (std::clamp precondition UB)"],
];

describe("Layer 1 (TypeScript) — 29 pinned real production bug repro capsules", () => {
  for (const [id, title] of TS_BUGS) {
    spec(id)(`${id}: ${title}`, async () => {
      const capsule = readReproCapsule(resolve(REPRO_DIR, `${id}.json`));
      const domain = getDomain(capsule.domain);
      const result = await runSeed(domain, {
        seed: capsule.seed,
        faults: capsule.faults,
        ticks: capsule.ops.length,
        hunt: true,
        ops: capsule.ops,
      });
      expect(result.ok, result.error).toBe(true);
    });
  }
});

describe.if(HAS_KOTLIN)("Layer 2 (Kotlin JVM) — 15 pinned real native Android bug probes", () => {
  for (const [id, suite, title] of KOTLIN_BUGS) {
    spec(id)(`${id}: ${title}`, () => {
      const res = runKotlinVopr({ seed: "0x1", steps: 200, suite, hunt: false, probe: id });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe("pass");
    });
  }
});

describe.if(HAS_CPP)("Layer 3 (C++20 ASan+UBSan) — 9 pinned real native Android/iOS bug probes", () => {
  for (const [id, suite, title] of CPP_BUGS) {
    spec(id)(`${id}: ${title}`, () => {
      const res = runCppVopr({ seed: "0x1", steps: 200, suite, hunt: false, probe: id });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe("pass");
    });
  }
});
