# Expo Svelte 3-Layer DST — Confirmed Real Production Findings (`53` / `53` Resolved)

Every bug listed below was **reproduced deterministically against unmodified production code** (`packages/expo-svelte/src/` and `packages/expo-svelte/native/`) with **zero production mocks or artificial mutations**, and **all 53 bugs have now been fixed and graduated to permanent passing regression tests**:

- **Wave 1 — 14 Critical (`c5db0183`):** C++20 ASan/UBSan (`BUG-CPP-02`, `BUG-CPP-04`, `BUG-CPP-09`), Kotlin OTA/tx/wire/body (`BUG-KT-01`, `BUG-KT-05`, `BUG-KT-07`, `BUG-KT-13`, `BUG-KT-14`, `BUG-KT-15`), TS Vsync/WebSocket/IndexedDB (`BUG-TS-11`, `BUG-TS-16`, `BUG-TS-23`, `BUG-TS-24`, `BUG-TS-25`).
- **Wave 2A — 17 High TypeScript (`07411958`):** Fabric/Responder/Pressability/Animator/Nav (`BUG-TS-01..05`), Router/Portal (`BUG-TS-06..09`, `BUG-TS-08b`), List (`BUG-TS-10`), Push (`BUG-TS-13..15`), WebSocket (`BUG-TS-17`), Updates (`BUG-TS-20`, `BUG-TS-22`).
- **Wave 2B — 12 High Native Kotlin & C++20 (`9a54f435`):** AnimRules (`BUG-KT-02`, `BUG-KT-03`), UpdateStore (`BUG-KT-06`), WebSocketClient (`BUG-KT-08`, `BUG-KT-09`), Push (`BUG-KT-10`, `BUG-KT-11`), ForeignSplit/AnimatedBridge/Android↔iOS Nav Parity (`BUG-CPP-01`, `BUG-CPP-03`, `BUG-CPP-05`, `BUG-CPP-06`, `BUG-CPP-07`).
- **Wave 3 — 10 Medium (`5190c78b`):** Nav (`BUG-TS-05b`, `BUG-CPP-08`), List (`BUG-TS-12`), Push (`BUG-TS-16b`, `BUG-KT-12`), FileReader (`BUG-TS-18`), Updates (`BUG-TS-21`), Geolocation (`BUG-TS-26`, `BUG-TS-27`), ViewportHold (`BUG-KT-04`).

- **Layer 1 (TypeScript):** `29` graduated JSON repro capsules in [`tests/dst/repros/`](repros/)
- **Layer 2 (Native Android Kotlin JVM):** `15` graduated probes compiled directly against `23` production `.kt` files via `kotlinc` + JVM VOPR
- **Layer 3 (Native Android & iOS C++20 ASan+UBSan):** `9` graduated probes compiled directly against production C++ headers/sources under `-fsanitize=address,undefined`
- **All 53 bugs** now run as permanent passing `test(...)` regression guards in [`tests/dst/discovered-bugs.test.ts`](discovered-bugs.test.ts), and [`tests/dst/domains.test.ts`](domains.test.ts) runs all 3 layers in full `hunt: true` adversarial mode (`250,000` multi-seed adversarial steps verified green).

> **2 bugs were discovered organically by randomized chaos swarms** (not targeted ahead of time):
> - `BUG-TS-08b` (`src/router.svelte.ts`): `fork()` mutates non-reactive `parkOrder`, so `handle.discard()` leaks keepAlive screens past `maxParked`.
> - `BUG-KT-15` (`UpdateStore.kt`): `select()` treats uninitialized `index.buildTime == 0L` as a binary upgrade and wipes `rollBackToEmbedded`, re-launching the rolled-back OTA update.

---

## Severity Summary

| Layer | Critical (Memory Safety / Crash / Data Loss) | High (Stuck UI / Drop / Wrong Behavior / Divergence) | Medium (Edge-Case / Leak / Protocol Mismatch) | Total | Status |
| --- | :---: | :---: | :---: | :---: | :---: |
| Layer 1 — TypeScript (`src/`) | 5 | 17 | 7 | **29** | **29/29 Fixed** |
| Layer 2 — Kotlin JVM (`native/.../android/.../java/`) | 6 | 7 | 2 | **15** | **15/15 Fixed** |
| Layer 3 — C++20 ASan+UBSan (`native/.../{android,ios}/`) | 3 | 5 | 1 | **9** | **9/9 Fixed** |
| **Total** | **14** | **29** | **10** | **53** | **53/53 Fixed** |

---

## Layer 1 — TypeScript (`packages/expo-svelte/src/`) — 29 Confirmed Bugs

Replay any TypeScript bug in `<50 ms`:
```sh
pnpm --dir packages/expo-svelte dst --repro tests/dst/repros/<BUG-ID>.json
```

| ID | Severity | Source Location | Root Cause & User-Visible Failure | Capsule |
| --- | --- | --- | --- | --- |
| `BUG-TS-01` | **High** | `src/fabric/host.ts:2129-2175` | `F_VISUAL_AHEAD` fast-path updates native `opacity`/`backgroundColor` directly, but when Svelte later reverts to the original visual values alongside a layout change, Fabric diff sees unchanged shadow props and skips pushing the revert — leaving native `opacity` and `bg` permanently stuck. | [`BUG-TS-01.json`](repros/BUG-TS-01.json) |
| `BUG-TS-02` | **High** | `src/fabric/responder.ts:127-167` | Multi-touch with a dropped `topTouchEnd` leaves active touch state non-empty, permanently wedging the responder so subsequent single-finger taps are ignored. | [`BUG-TS-02.json`](repros/BUG-TS-02.json) |
| `BUG-TS-03` | **High** | `src/fabric/pressability.ts:155-158` | `receive()` computes `next`, invokes `sideEffects()`, and unconditionally assigns `this.state = next` afterward — overwriting a synchronous `reset()` called inside `onPressIn` with stale `RESPONDER_ACTIVE_PRESS_IN`. | [`BUG-TS-03.json`](repros/BUG-TS-03.json) |
| `BUG-TS-04` | **High** | `src/fabric/engine-animator.ts:184-189` | Native `{ id, finished: false }` cancellation is ignored instead of clearing the `total + 64ms` safety timer, so cancelled animations still fire `onfinish()`. | [`BUG-TS-04.json`](repros/BUG-TS-04.json) |
| `BUG-TS-05` | **High** | `src/fabric/navigation.ts:291` | `decodeRecords()` calls unguarded `decodeURIComponent()` on wire values, throwing an unhandled `URIError` on malformed `%` sequences (e.g. `svelte:header;t=100%ZZ`). | [`BUG-TS-05.json`](repros/BUG-TS-05.json) |
| `BUG-TS-05b` | **Medium** | `src/fabric/navigation.ts:554-556` | On empty `dt=` (`svelte:screen;p=sheet;dt=;di=0`), `fractions` is empty and `Math.min(wireInt(pairs.di, 0), fractions.length - 1)` emits `sheetInitialDetent = -1`. | [`BUG-TS-05b.json`](repros/BUG-TS-05b.json) |
| `BUG-TS-06` | **High** | `src/router.svelte.ts:588-597, 653-683` | `prepareLink(href)` followed by `discardLink(href)` leaves `autoPrepared` pointing at the settled handle, causing the next `router.navigate(href)` to silently drop navigation. | [`BUG-TS-06.json`](repros/BUG-TS-06.json) |
| `BUG-TS-07` | **High** | `src/router.svelte.ts:235-260` | Reclaiming parked `keepAlive` screens out of original push order updates `entries` order while preserving old `screens` array order, corrupting native Stack screen z-order (`[ /, /a, /b, /c ]` vs `[ /, /a, /c, /b ]`). | [`BUG-TS-07.json`](repros/BUG-TS-07.json) |
| `BUG-TS-08` | **High** | `src/router.svelte.ts:235, 296-304` | Popping `/b` and re-pushing `/b` before native `exited(key)` arrives allows the late `exited(key)` callback to park the old screen while the new `/b` is live — leaving `/b` simultaneously live and parked. | [`BUG-TS-08.json`](repros/BUG-TS-08.json) |
| `BUG-TS-08b` | **High** | `src/router.svelte.ts:210-221, 694` | ***(Organic swarm find)*** `prepare()` runs inside Svelte `fork()`, which mutates non-reactive `parkOrder` when reclaiming a parked screen; `handle.discard()` rolls back reactive `screens` without restoring `parkOrder`, leaking mounted keepAlive screens unboundedly past `maxParked` (`5 > 4`). | [`BUG-TS-08b.json`](repros/BUG-TS-08b.json) |
| `BUG-TS-09` | **High** | `src/portal.svelte.ts:41-85` | Toggling `onRequestClose` on a lower portal re-registers its `BackHandler` callback with a newer monotonic ID at the same priority, so Android hardware Back closes the visually occluded portal (`p1`) instead of the topmost portal (`p2`). | [`BUG-TS-09.json`](repros/BUG-TS-09.json) |
| `BUG-TS-10` | **High** | `src/components/List.svelte:114, 369-377` | `firedFor` tracks only `items.length`, permanently disabling `onEndReached` after pull-to-refresh replaces `items` with a brand-new array of the same length. | [`BUG-TS-10.json`](repros/BUG-TS-10.json) |
| `BUG-TS-11` | **Critical** | `src/vsync-batch.ts:112-136` | Calling `dispose()` re-entrantly from inside `apply()` during `overflow: "flush-now"` nulls `keyedIndex` before the outer `push()` writes to it, crashing with `TypeError: null is not an object (evaluating 'keyedIndex.set')`. | [`BUG-TS-11.json`](repros/BUG-TS-11.json) |
| `BUG-TS-12` | **Medium** | `src/list-window.ts:149-162` | `assignRecycleSlots` never reclaims idle slots of unused `itemType`s; scrolling across `30` distinct item types in a 10-row window leaks `30` permanently mounted slots (`O(unique types)` unbounded memory growth). | [`BUG-TS-12.json`](repros/BUG-TS-12.json) |
| `BUG-TS-13` | **High** | `src/push/client.ts:233-262` | A slow `native.unregister()` from `unsubscribe()` racing a subsequent `subscribe()` resolves last and wipes the newly registered provider token while `PushClient` still reports `state.token` as active. | [`BUG-TS-13.json`](repros/BUG-TS-13.json) |
| `BUG-TS-14` | **High** | `src/push/client.ts:249, 308-330` | Concurrent `subscribe({ save: save2 })` (e.g., account switch for the same device token) joins `#saving.get(key)` from `save1` and silently skips calling `save2`. | [`BUG-TS-14.json`](repros/BUG-TS-14.json) |
| `BUG-TS-15` | **High** | `src/push/client.ts:413-426, 472-483` | A notification tap arriving in the startup window between `openLaunchURL()` (`getInitialURL`) and `<Router>` calling `addEventListener("url")` is emitted to zero listeners and silently dropped. | [`BUG-TS-15.json`](repros/BUG-TS-15.json) |
| `BUG-TS-16b` | **Medium** | `src/push/client.ts:420-426` | No tap sequence/epoch guard on async `opened()` hooks: a slower earlier tap's `opened()` resolves after a newer tap and navigates backward to the stale destination. | [`BUG-TS-16b.json`](repros/BUG-TS-16b.json) |
| `BUG-TS-16` | **Critical** | `src/websocket/websocket.ts:334-392` | A `Blob` whose `arrayBuffer()` rejects poisons `_pendingSendChain`, silently dropping every subsequent `ws.send()`, leaking `bufferedAmount`, and emitting an unhandled rejection. | [`BUG-TS-16.json`](repros/BUG-TS-16.json) |
| `BUG-TS-17` | **High** | `src/websocket/websocket.ts:355-392` | `ws.send(uint8Array)` queued behind an in-flight `Blob` retains a live reference instead of snapshotting bytes at `send()` time; mutating/reusing the caller's `Uint8Array` corrupts the transmitted frame (`255,255,255,255` instead of `1,2,3,4`). | [`BUG-TS-17.json`](repros/BUG-TS-17.json) |
| `BUG-TS-18` | **Medium** | `src/fetch/file-reader.ts:158-174` | Starting a re-entrant `readAsText()` inside read #1's `onload` (legal per W3C File API since `readyState === DONE`) still fires read #1's `loadend` while read #2 is `LOADING` (`readyState === 1`). | [`BUG-TS-18.json`](repros/BUG-TS-18.json) |
| `BUG-TS-20` | **High** | `src/updates/client.ts:81, 90` | `evaluate()` uses `response.headers.manifestFilters` directly instead of falling back to persisted `store.metadata.manifestFilters`, accepting updates from wrong branches when a subsequent manifest response omits the header. | [`BUG-TS-20.json`](repros/BUG-TS-20.json) |
| `BUG-TS-21` | **Medium** | `src/updates/client.ts:106` | After `fetchUpdateAsync()` commits update U1 (`pending = true`), a later `checkForUpdateAsync()` returning `noUpdateAvailable` unconditionally executes `setPending(evaluation.kind !== "none")`, clobbering `client.pending` back to `false` while U1 is still staged. | [`BUG-TS-21.json`](repros/BUG-TS-21.json) |
| `BUG-TS-22` | **High** | `src/updates/client.ts:83` | `store.updates` keys are lowercased (`protocol.ts:181`), while iOS `UUID().uuidString` returns uppercase `native.updateId`. `store.updates[active.updateId]` misses, dropping `launched.metadata` to `{}` so filter-triggered branch rollbacks on iOS are silently rejected. | [`BUG-TS-22.json`](repros/BUG-TS-22.json) |
| `BUG-TS-23` | **Critical** | `src/indexed-db.ts` | `tx.abort()` called inside `putReq.onsuccess` aborts the transaction without rolling back earlier `put()` writes committed directly to `storeBackend`, leaving dirty data persisted. | [`BUG-TS-23.json`](repros/BUG-TS-23.json) |
| `BUG-TS-24` | **Critical** | `src/indexed-db.ts:896-914` | Throwing inside `onupgradeneeded` rejects `open()` yet still persists the bumped schema version (`version = 2`), permanently skipping schema migrations on every subsequent retry. | [`BUG-TS-24.json`](repros/BUG-TS-24.json) |
| `BUG-TS-25` | **Critical** | `src/indexed-db.ts` | `store.put(v, k)` followed immediately by `store.openCursor()` in the same `readwrite` transaction snapshots keys before the queued `put` executes, causing the cursor to miss newly written records. | [`BUG-TS-25.json`](repros/BUG-TS-25.json) |
| `BUG-TS-26` | **Medium** | `src/geolocation.ts` | `watchPosition({ timeout: 0, maximumAge: 60000 })` delivers the fresh cached fix and still arms a `0 ms` timer that immediately fires a spurious `TIMEOUT` (`code = 3`) error callback. | [`BUG-TS-26.json`](repros/BUG-TS-26.json) |
| `BUG-TS-27` | **Medium** | `src/geolocation.ts` | Calling `clearWatch(id)` while async `native.startWatch(id)` is still in flight invokes `native.stopWatch(id)` twice (once synchronously in `clearWatch` and again when `startWatch` resolves). | [`BUG-TS-27.json`](repros/BUG-TS-27.json) |

---

## Layer 2 — Native Android Kotlin JVM (`native/svelte-core/android/`) — 15 Confirmed Bugs

Replay any Kotlin bug directly against the compiled production `.kt` classes:
```sh
pnpm --dir packages/expo-svelte dst --kotlin --probe <BUG-ID> --regression
```

| ID | Severity | Source Location | Root Cause & Failure Mode |
| --- | --- | --- | --- |
| `BUG-KT-01` | **Critical** | `native/.../svelteengine/TransactionOrder.kt:78-93` | If `apply()` throws on transaction `N`, subsequent queued transactions remain trapped in `pending` with no scheduled looper callback, wedging all future Fabric mounts. |
| `BUG-KT-02` | **High** | `native/.../svelteengine/AnimRules.kt:476-477` | `doneIds = IntArray(8)` silently drops `sink.finished()` callbacks for animations `#9+` completing on the same view tag in a single vsync tick, hanging JS promises/cleanup. |
| `BUG-KT-03` | **High** | `native/.../svelteengine/AnimRules.kt:306-308` | Replacing an active animation ID with a narrower `trackMask` omits `restoreTracks()` for dropped tracks, leaving stale overridden transform/opacity channels stuck on the view. |
| `BUG-KT-04` | **Medium** | `native/.../svelteengine/ViewportHoldRules.kt:147` | `holdStartedAtMs == 0L` is used as the "not started" sentinel, colliding with valid `nowMs == 0L` timestamps and delaying the 48 ms JS-stall fail-safe release. |
| `BUG-KT-05` | **Critical** | `native/.../svelteupdates/UpdateStore.kt:109` | Reading `index.json` containing `"embeddedCreatedAt": null` (`JSONObject.NULL`) throws `JSONException` inside `read()`, triggering corrupt-index archival and wiping all stored OTA updates. |
| `BUG-KT-06` | **High** | `native/.../svelteupdates/UpdateStore.kt:274-282` | `matchesFilters()` lowercases update metadata keys (`it.lowercase()`) but compares raw un-lowercased filter keys (`"Branch"`), bypassing manifest filters and launching wrong-branch updates. |
| `BUG-KT-07` | **Critical** | `native/.../svelteupdates/UpdateStore.kt:284-292` | `commit()` unconditionally writes `index.updates[update.id] = update` without checking `failedIds`, resurrecting a fatal-blacklisted crash-loop update back to `status = "ready"`. |
| `BUG-KT-08` | **High** | `native/.../sveltecore/WebSocketClient.kt:170-184` | `client.newWebSocket(...)` can invoke `onOpen` synchronously before `ws = created` completes (reproduced via real OkHttp + `InlineExecutorService`), causing re-entrant `sendText()` inside `onOpen` to return `-1`. |
| `BUG-KT-09` | **High** | `native/.../sveltecore/WebSocketClient.kt:125-147` | Receiving an oversize frame sends close `1009` without setting `closed = true`, allowing trailing server frames on the same socket to be delivered to JS before `onClosed` (reproduced via real OkHttp loopback RFC 6455 server). |
| `BUG-KT-10` | **High** | `native/.../sveltepush/PushWaits.kt:66-82` | Duplicate `ShowGate.hold(id)` overwrites the map entry without cancelling hold #1's timer, so hold #1 times out to native fallback while hold #2 resolves as JS-shown — displaying duplicate notifications. |
| `BUG-KT-11` | **High** | `native/.../sveltepush/PushTaps.kt:27-35` | `TapLedger.firstTime(id)` mutates in-memory `ids` before `store.save()`, so a transient disk write failure throws AND permanently drops the tap on retry. |
| `BUG-KT-12` | **Medium** | `native/.../sveltepush/PushWaits.kt:36-40` | Calling `BackgroundWaits.done(id)` twice before `await(id)` returns `true` both times instead of enforcing exact-once completion. |
| `BUG-KT-13` | **Critical** | `native/.../sveltecore/BodyBuffer.kt:190-191` | `readAllBytes(stream, expectedLength)` stops reading at `expectedLength` (`64`) and silently truncates a `128`-byte response instead of throwing a Content-Length overrun error. |
| `BUG-KT-14` | **Critical** | `native/.../svelteengine/A11yWire.kt:70-78`, `StyleWire.kt:56-59` | Unchecked array lengths and negative count fields in native wire decoders crash the UI thread with unhandled `ArrayIndexOutOfBoundsException` / `IllegalArgumentException`. |
| `BUG-KT-15` | **Critical** | `native/.../svelteupdates/UpdateStore.kt:192-196, 302-306` | ***(Organic swarm find, seed `0x7f4a7c15cafe0002`)*** On a fresh store or after corrupt-index recovery before `select()` persists `buildTime`, `commit()` + `rollBackToEmbedded()` leaves `index.buildTime == 0L`. On next launch `select()` sees `0L != buildTime`, mistakes it for a binary upgrade, sets `index.embeddedCreatedAt = null`, and launches the rolled-back update. |

---

## Layer 3 — Native Android & iOS C++20 ASan+UBSan (`native/svelte-core/`) — 9 Confirmed Bugs

Replay any C++20 bug directly under `-fsanitize=address,undefined` (`<25 ms`):
```sh
pnpm --dir packages/expo-svelte dst --cpp --probe <BUG-ID> --regression
```

| ID | Severity | Source Location | Root Cause & Failure Mode |
| --- | --- | --- | --- |
| `BUG-CPP-01` | **High** | `native/.../android/src/main/cpp/ForeignSplit.h:74` | Reparenting a foreign root tag under another foreign parent misclassifies the moved node as `Owner::Root` instead of `Owner::Descendant`. |
| `BUG-CPP-02` | **Critical** | `native/.../android/src/main/cpp/ForeignSplit.h:72-85` | `Ownership::resolve()` recurses up parent pointers with no cycle/depth guard; a 2-node parent cycle (`100 <-> 200`) triggers deterministic stack overflow (`SIGSEGV`, caught in forked subprocess). |
| `BUG-CPP-03` | **High** | `native/.../android/src/main/cpp/AnimatedBridge.h:446-471` | Rejecting typed View 0 after non-typed View 1 for the same tag reorders View 1 ahead of View 0 in the split output stream, violating transaction ordering. |
| `BUG-CPP-04` | **Critical** | `native/.../android/src/main/cpp/AnimatedBridge.h:446-450` | Duplicate rejected ordinal `{0, 0}` double-counts payload slots and triggers a deterministic **AddressSanitizer `heap-buffer-overflow`** on caller's `restInts` buffer (caught in forked ASan subprocess). |
| `BUG-CPP-05` | **High** | `PropsEncoderNavRecords.h:57` vs `ios/screens/Core/ExpoSvelteID.cpp:123` | ***(Android↔iOS differential)*** Duplicate key in nav `nativeID` (`svelte:header;t=first;t=second`): Android keeps `'first'`, iOS keeps `'second'`. |
| `BUG-CPP-06` | **High** | `PropsEncoderNavRecords.h:161` vs `ios/screens/Core/ExpoSvelteID.cpp:79` | ***(Android↔iOS differential)*** Uppercase hex ARGB colors (`bg=FF00AAFF`) are accepted on Android and silently rejected on iOS. |
| `BUG-CPP-07` | **High** | `PropsEncoderNavRecords.h:232` vs `ios/screens/Core/ExpoSvelteID.cpp:178-195` | ***(Android↔iOS differential)*** Empty detent list (`svelte:screen;p=sheet;dt=`) decodes to `2` default detents + `initialDetent = 0` on Android vs `0` detents + `initialDetent = -1` on iOS. |
| `BUG-CPP-08` | **Medium** | `PropsEncoderNavRecords.h:260` & `ios/screens/Core/ExpoSvelteID.cpp:195` | Negative `di=-3` (`sheetInitialDetent`) is accepted unclamped on both Android and iOS instead of clamping to `[0, count - 1]`. |
| `BUG-CPP-09` | **Critical** | `native/.../ios/screens/Core/SvelteScreensCore.h:56-57` | `detentHeight(-1, 800, 750, NaN)` passes `NaN` into `std::clamp`, violating `std::clamp` preconditions (UB) and returning `NaN` layout height. |

---

## Adding Future DST Findings

When future chaos swarms (`pnpm --dir packages/expo-svelte dst --all-layers --hunt`) discover a new bug:

1. Minimize the failing seed (`--minimize`) and save the capsule under `tests/dst/repros/`.
2. Pin it in [`tests/dst/discovered-bugs.test.ts`](discovered-bugs.test.ts) (`test.failing(...)` if deferring the fix, or directly `test(...)` once fixed).
3. Fix the root cause in `packages/expo-svelte/src/` or `packages/expo-svelte/native/` and verify all 3 layers pass in full `hunt: true` mode.
