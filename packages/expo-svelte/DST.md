# Deterministic Simulation Testing (DST / VOPR) for `expo-svelte`

`expo-svelte` bridges four asynchronous execution threads (**JS/Hermes**, **Fabric Shadow**, **Android/iOS UI**, and **Worker/IO**) alongside crash-sensitive persistence (`UpdateStore`, `StartupChrome`, `NavigationStore`) and native OS callbacks. Rather than waiting for rare device races or flaky emulator timing, `tests/dst/` models all **6 nondeterministic boundaries** under one deterministic 64-bit seed and verifies production code against independent synchronous reference oracles.

Everything lives under `packages/expo-svelte/tests/dst/` (excluded from published npm tarballs; **zero production runtime overhead**).

---

## The 6 DST Boundaries (`tests/dst/kernel/`)

| # | Boundary | Module | What It Controls |
| --- | --- | --- | --- |
| 1 | **Time & Scheduling** | [`clock.ts`](tests/dst/kernel/clock.ts) | `SimClock` — monotonic `performance.now()`, skewable `Date.now()`, deterministic `(dueMs, seq)` timers/intervals, 60/90/120 Hz vsync `requestAnimationFrame`, `requestIdleCallback`, and scoped `installGlobals()` / `restore()`. Zero wall-clock sleeps. |
| 2 | **Randomness** | [`rng.ts`](tests/dst/kernel/rng.ts) | `SimRng` — 64-bit `SplitMix64` → `xoshiro256**` over `BigInt` (`u64`) with independent named sub-streams (`rng.fork("bus")`). |
| 3 | **Cross-Thread Native Bus** | [`bus.ts`](tests/dst/kernel/bus.ts) | `NativeBus` — models `js`, `shadow`, `ui`, and `io` lanes with strict FIFO **causal lanes** (`causalKey: "transaction-order"`) vs. **adversarial unordered/droppable lanes** (`topExited`, `animFinish`, stale hold generations), `calm`/`normal`/`chaos` latency & stall profiles, and lifecycle faults (`background`, `foreground`, `trim-memory`, `activity-recreate`, `process-kill`). |
| 4 | **Storage & Persistence** | [`storage.ts`](tests/dst/kernel/storage.ts) | `SimStorage` (`Storage`/MMKV with quota & I/O faults) and `SimFS` (crash-consistent POSIX store separating `durable` fsynced bytes from dirty writes, `atomicWriteText(..., crashBeforeRename)`, `crash()`, `corrupt()`, and `ENOSPC`). |
| 5 | **Network & OS Events** | [`network.ts`](tests/dst/kernel/network.ts) | `SimNetwork` (real `SvelteFetchModule` & `SvelteWebSocketModule` contracts with chunk splits, abort-vs-head/body races, 3xx redirect rules, mid-body drops, 1009 oversize close) and `SimOS` (`Linking`, `AppState`, `BackHandler`, `Keyboard`). |
| 6 | **Verification Kernel (`VOPR`)** | [`vopr.ts`](tests/dst/kernel/vopr.ts) | Canonical FNV-1a 64-bit `stateDigest()`, 2× `verifyDeterminism()`, TigerBeetle `CoverageLedger` (`sometimes!` checks), `runSeed()`, `runSwarm()`, `shrinkTrace()` delta-debugging minimizer, JSON repro capsules (`tests/dst/.repros/`), and `--emit-test` regression codegen. |

---

## The 7 Simulated Domains (`tests/dst/domains/`)

| Domain | Production Code Driven | Key Invariants & Adversaries |
| --- | --- | --- |
| `fabric-visual` | `visual-wire.ts`, `view-configs.ts`, `pressability.ts` | Zero `CREATE` ordering violations across `TransactionOrder`, `F_VISUAL_AHEAD` layout resync, native `active:`/`focus:` offload vs. layout fallback, mid-press disable, `deletedTags` late writes, `ViewPool` sweep, `trim-memory`. |
| `router-nav` | `route-tree.ts`, `navigation-restore.ts`, `back-handler.svelte.ts`, `EXIT_TIMEOUT_MS` | Non-empty stacks, dropped `topExited` reaped by 2500 ms fallback, `KeepAlive` LRU `<= 8`, invalidated `prepare()` epoch guard, `<Portal>` LIFO Back interception, single native `BackHandler` subscription, crash-loop reset on Activity recreation. |
| `list-viewport-hold` | `list-window.ts`, `vsync-batch.ts` + `ViewportHoldRules.kt` mirror | 100% `assignRecycleSlots` coverage + `itemType` affinity, monotonic generation drop, zero backwards yank on variable-height shrink, 48 ms JS-stall fail-safe release, MVCP prepend anchor, programmatic `scrollTo` & `ViewPool` disarm, keyed `VsyncBatch` delivery. |
| `push-lifecycle` | `push/client.ts` (`PushClient`, `FOREGROUND_TIMEOUT_MS`) | Exact single-winner `ShowGate` (900 ms JS vs. 1000 ms native fallback), exact-once `backgroundDone(id)` even on hook throw, token rotation vs. `unsubscribe()` storage consistency, launch-tap delivery across router restarts. |
| `fetch-websocket` | `fetch/fetch.ts`, `fetch/abort.ts`, `websocket/websocket.ts` | Exact streaming byte reconstruction across random chunk splits, abort-vs-head/body `cancel()`, `redirect: "error"` refusal, WHATWG WebSocket FSM monotonicity, mixed `Blob` + sync FIFO wire order, RFC 6455 `1009` oversize close. |
| `updates-crashloop` | `updates/client.ts`, `updates/protocol.ts`, `updates/native.ts` | Atomic `index.json` durability across `crashBeforeRename`, corrupt index recovery, SHA-256 mismatch rejection, single OS kill forgiveness vs. 2× unconfirmed or fatal blacklist, `rollBackToEmbedded`, single-flight fetch coalescing. |
| `motion-gestures` | `fabric/engine-animator.ts`, `fabric/keyframes.ts`, `ui-state-core.ts`, `renderer.ts` | Exact-once animation settlement across dropped native `animFinish` + safety timer + mid-flight `cancel()`, FLIP arming, early-registered `ScrollDrive` replay on mount, `uiState` interpolation parity, single-owner gesture registry. |

---

## Running DST

```sh
# Fast CI gate (all 6 boundary unit tests + all 7 domains: chaos swarms, 2x determinism, 21 mutation proofs)
bun --cwd packages/expo-svelte test tests/dst/

# Heavy VOPR swarm across all 7 domains
pnpm --dir packages/expo-svelte dst --domain all --swarm 100 --ticks 150 --faults chaos

# Single seed + automatic delta-debugging minimizer + pinned regression test codegen
pnpm --dir packages/expo-svelte dst --domain router-nav --seed 0x1a2b --ticks 200 --minimize --emit-test

# Replay a saved freeze-on-assert repro capsule (<50 ms)
pnpm --dir packages/expo-svelte dst --repro tests/dst/.repros/repro-router-nav-0x1a2b.json --minimize

# Also run native Android Kotlin/C++ (ASan/UBSan) and iOS Swift host DST checks
pnpm --dir packages/expo-svelte dst --native
```

---

## Rules for Adding New State Machines or Fixes

1. **No raw wall-clock or OS randomness inside state machines:** Route new timing, scheduling, storage, network, or native callbacks through one of the 6 boundaries (or keep the decision logic in a pure `*-rules.ts` / `*-window.ts` module).
2. **Every bug fix needs a pinned regression + mutation proof:** Reproduce the race in the relevant domain first (`--seed` / `--minimize`), lock the minimized reproducer into tests, and ensure breaking the invariant fails deterministically offline.
3. **Zero theatre:** Every `DstDomain` must declare non-empty `requiredCoverage` cells and at least 3 `mutations` verified to fail in `tests/dst/domains.test.ts`.
