# Deterministic Simulation Testing (DST / VOPR) for `expo-svelte`

`expo-svelte` runs a Direct Svelte Engine across TypeScript (`src/direct/`), C++20 (`native/svelte-core/core/`), Android Kotlin (`native/svelte-core/android/`), and iOS Swift (`native/svelte-core/ios/direct/`). Rather than chasing flaky emulator timing or maintaining mock mirrors, `tests/dst/` drives **real production code** under deterministic 64-bit seeds, independent reference oracles, and sanitizers.

Everything lives under `packages/expo-svelte/tests/dst/` (excluded from published npm tarballs; zero production runtime overhead).

---

## Direct Engine VOPR Suites (`tests/dst/direct/`)

The Direct Engine core and rules engines are verified offline under full sanitizers before booting live devices:

- **C++20 core & rules VOPR (`bash packages/expo-svelte/tests/dst/direct/run-core-cpp.sh`):** Compiles real production C++20 headers and sources (`DirectEngineCore`, `NodeArena`, `DirectEventRing`, `SlabPool`, `TextMeasurer`, `MotionGraphCore`, `GestureArenaCore`, `ListAnchorCore`, `SwipeRowCore`, Yoga) under **ASan + UBSan + LSan** and **TSan**, running:
  - [`tests/dst/direct/direct_core_vopr.cpp`](tests/dst/direct/direct_core_vopr.cpp): all 25 view kinds, differential Yoga parity, `RelayoutBoundary`, `display: none` lazy culling and modal exemption, prepared-text handle lifetimes, `DirectEventRing` multi-touch barrier ordering, TSan concurrency, 100k-op chaos swarm, and anti-theatre mutant gates.
  - [`tests/dst/direct/rules_core_vopr.cpp`](tests/dst/direct/rules_core_vopr.cpp): `MotionGraphCore` (2,048/4,096 demand pools, `TextFormatBinding` Arabic/UTF-8 truncation, multi-hop diamond occlusion auto-pause, `ScrollThreshold` convergence, keyframe tracks, FLIP, spring clamping), `GestureArenaCore`, `ListAnchorCore`, `SwipeRowCore`, and JNI wire packing.
- **Full-stack TypeScript -> C++20 -> Kotlin E2E (`bun --cwd packages/expo-svelte test tests/dst/direct/direct-host-e2e.test.ts`):** Verifies the air-gap import boundary (zero React/Fabric imports in `src/direct/**`), zero-Fabric spy gate, `DirectStyleAtomPool` + `CMD_UNSET_PROP`, `CanvasCommandBuilder`, `MotionGraph` queue retention, `recoverSurfaceAfterFlushFailure`, and single-seed full-stack chaos with 0 leaks.
- **Android Kotlin host suites (`bash packages/expo-svelte/native/svelte-core/android/src/test/engine.sh`):** Runs all 15 JVM Kotlin host suites directly against production `MountingManager`, `EngineText`, `EngineList`, `EngineSwipeRow`, `MotionGraph`, and `EngineGestureHost` code.

---

## Legacy 3-Layer Runtime Suites (`tests/dst/domains/`, `tests/dst/native/`)

> **53 real production bugs** found by these suites have been fixed and graduated into permanent passing regression tests in [`tests/dst/discovered-bugs.test.ts`](tests/dst/discovered-bugs.test.ts) (full catalog in [`tests/dst/FINDINGS.md`](tests/dst/FINDINGS.md)), and [`tests/dst/domains.test.ts`](tests/dst/domains.test.ts) runs all 3 layers in `hunt: true` adversarial mode.

### Layer 1: TypeScript Production Drivers (`tests/dst/domains/`)
Evaluates **real `src/` code** (zero hand-written mirrors; Svelte components compiled via cached esbuild + fresh `evaluate()` per seed) controlled by the 6 deterministic boundaries in [`tests/dst/kernel/`](tests/dst/kernel/):

| Domain | Real Production Code Driven | Key Oracles & Adversaries |
| --- | --- | --- |
| `fabric-host` | `src/fabric/host.ts`, `src/renderer.ts`, `responder.ts`, `pressability.ts`, `engine-animator.ts`, `navigation.ts` | ShadowTree + `SvelteEngine` (`F_VISUAL_AHEAD`, `flushVisualBatch`), multi-touch dropped `topTouchEnd`, re-entrant `Pressability.reset()`, native `finished: false` cancel vs safety timer, nav wire fuzzing. |
| `router-portal` | `src/router.svelte.ts`, `src/portal.svelte.ts`, `src/back-handler.svelte.ts` | `createStore` stack + `keepAlive` cap & z-order, `prepareLink`/`discardLink`, Svelte `fork()` + `discard()` vs `parkOrder`, pop+repush before `exited()`, hardware Back vs visual portal z-order. |
| `list-vsync` | `src/components/List.svelte`, `src/list-window.ts`, `src/vsync-batch.ts` | `onEndReached` across same-length refreshes, heterogeneous `assignRecycleSlots` coverage & slot pool bounds, `computeViewportHoldBounds`, keyed `VsyncBatch` coalescing & re-entrant `dispose()`. |
| `push-client` | `src/push/client.ts` (`PushClient`) | `unsubscribe()` vs `subscribe()` provider race, concurrent account-switch `subscribe({ save })`, startup launch-tap vs `<Router>` listener window, out-of-order `opened()` hooks, `backgroundDone` on throw. |
| `fetch-websocket` | `src/fetch/*`, `src/websocket/websocket.ts` (`SvelteWebSocket`) | Chunked streaming byte reconstruction, redirect policies, mid-body drops, abort-vs-buffered-read, `FileReader` re-entrant reads, mixed `Blob`+sync FIFO, rejecting `Blob` chain poison, queued `Uint8Array` aliasing, RFC 6455 `1009` close. |
| `updates-client` | `src/updates/client.ts`, `protocol.ts`, `native.ts` | Persisted `manifestFilters`, `pending` monotonicity across `noUpdateAvailable`, iOS uppercase `UUID().uuidString` store lookup, SHA-256 verification, rollback directives, single-flight coalescing. |
| `storage-geo` | `src/indexed-db.ts`, `src/web-storage.ts`, `src/geolocation.ts` | `WebStorage` parity, IndexedDB `tx.abort()` rollback, `onupgradeneeded` throw rollback, same-tx `put()` + `openCursor()` visibility, `watchPosition({ timeout: 0, maximumAge })`, `clearWatch()` during pending `startWatch()`. |

### Layer 2: Native Android Kotlin JVM VOPR (`tests/dst/native/kotlin/`)
Compiles **23 real production `.kt` files** directly with `kotlinc` (cached JAR in `tests/dst/.cache/kotlin-vopr.jar`) and drives 8 deterministic VOPR suites (`tx`, `anim`, `viewport`, `wire`, `updates`, `ws`, `body`, `push`), including real **OkHttp** over an in-process RFC 6455 loopback server with an `InlineExecutorService` dispatcher.

### Layer 3: Native Android & iOS C++20 ASan+UBSan VOPR (`tests/dst/native/cpp/`)
Directly `#include`s Android `ForeignSplit.h`, `AnimatedBridge.h`, `PropsEncoderNavRecords.h` and iOS `SvelteScreensCore.h`, `ExpoSvelteID.h` + `ExpoSvelteID.cpp`, compiled with `g++ -std=c++20 -O1 -Wall -Wextra -fsanitize=address,undefined` (cached binary in `tests/dst/.cache/native-vopr-cpp`). Drives 4 suites (`foreign`, `animated`, `nav-diff` Android↔iOS differential fuzzer, `screens`) with forked-subprocess crash/ASan capture.

---

## The 6 Deterministic Boundaries (`tests/dst/kernel/`)

| # | Boundary | Module | What It Controls |
| --- | --- | --- | --- |
| 1 | **Time & Scheduling** | [`clock.ts`](tests/dst/kernel/clock.ts) | `SimClock` — monotonic `performance.now()`, skewable `Date.now()`, deterministic `(dueMs, seq)` timers/intervals, 60/90/120 Hz `requestAnimationFrame`, `requestIdleCallback`, scoped `installGlobals()`. |
| 2 | **Randomness** | [`rng.ts`](tests/dst/kernel/rng.ts) | `SimRng` — 64-bit `SplitMix64` → `xoshiro256**` over `BigInt` (`u64`) with independent named sub-streams (`rng.fork("bus")`). |
| 3 | **Cross-Thread Native Bus** | [`bus.ts`](tests/dst/kernel/bus.ts) | `NativeBus` — `js`, `shadow`, `ui`, `io` lanes with strict FIFO causal lanes vs adversarial unordered/droppable lanes and `calm`/`normal`/`chaos` fault profiles. |
| 4 | **Storage & Persistence** | [`storage.ts`](tests/dst/kernel/storage.ts) | `SimStorage` (MMKV/Storage with quota & I/O faults) and `SimFS` (crash-consistent POSIX store with `atomicWriteText(..., crashBeforeRename)`, `crash()`, `corrupt()`). |
| 5 | **Network & OS Events** | [`network.ts`](tests/dst/kernel/network.ts) | `SimNetwork` (`SvelteFetchModule` & `SvelteWebSocketModule` with chunk splits, redirects, resets, 1009 close) and `SimOS` (`Linking`, `AppState`, `BackHandler`, `Keyboard`). |
| 6 | **Verification Kernel** | [`vopr.ts`](tests/dst/kernel/vopr.ts) | Canonical FNV-1a 64-bit `stateDigest()`, 2× `verifyDeterminism()`, `CoverageLedger` (`sometimes!` checks), `runSeed()`, `runSwarm()`, `shrinkTrace()` ddmin minimizer, JSON repro capsules, `--emit-test`. |

---

## Running DST

```sh
# Full CI gate: 6 kernel boundary tests + all 3 layers regression & 2x determinism + 53 pinned real bug specs
bun --cwd packages/expo-svelte test tests/dst/

# Full 3-layer CI regression sweep (TS 7 domains + Kotlin 8 suites + C++20 ASan/UBSan 4 suites)
pnpm --dir packages/expo-svelte dst --all-layers --regression --swarm 10 --ticks 50

# Live bug hunting across all 3 layers (enables all adversarial invariants)
pnpm --dir packages/expo-svelte dst --all-layers --hunt

# Replay any pinned Layer 1 TypeScript repro capsule (<50 ms)
pnpm --dir packages/expo-svelte dst --repro tests/dst/repros/BUG-TS-08b.json

# Minimize a failing seed and emit a standalone bun:test regression snippet
pnpm --dir packages/expo-svelte dst --domain router-portal --seed 0x106 --ticks 50 --minimize --emit-test

# Target a single Layer 2 (Kotlin) or Layer 3 (C++20 ASan/UBSan) probe
pnpm --dir packages/expo-svelte dst --kotlin --probe BUG-KT-15 --regression
pnpm --dir packages/expo-svelte dst --cpp --probe BUG-CPP-04 --regression
```

---

## Zero-Theatre Rules

1. **Drive real production code only:** Never write hand-rolled mirrors of `src/` or `native/` logic inside `tests/dst/`, and never inject mock-sabotaging `if (mutation)` branches.
2. **Every bug fix graduates a real failing reproducer:** Reproduce the bug against unmodified production code first, pin it in `tests/dst/repros/` + `tests/dst/discovered-bugs.test.ts` (`test.failing`), then flip `test.failing` → `test` once fixed.
3. **100% coverage ledger & 2× bit-exact determinism:** Every domain must declare non-empty `requiredCoverage` cells and match `stateDigest` + `traceDigest` identically across repeated 64-bit seed runs across TS, Kotlin, and C++.
