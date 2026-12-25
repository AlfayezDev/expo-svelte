# svelte-core: Direct Engine v3 Native Core Specification

Platform-neutral C++20 rendering, layout, motion, and gesture engine (`packages/expo-svelte/native/svelte-core/core/`) driving native Android (`Views` / Kotlin) and iOS (`UIView` / Swift) hosts directly from Svelte 5 on Hermes — with zero React Native Fabric, Reanimated, Worklets, or RNGH runtime dependencies.

## Architecture and wire protocol

All shared wire opcodes, view kinds, handle bit-packing, and static bounds live in `core/WireConstants.h` (verified cross-platform by `bun run check:wire`):

- **Direct Engine core (`core/`):** Platform-neutral C++20 `DirectEngineCore` (`DirectEngineCore.h/.cpp`, `CoreLayout.cpp`, `CoreProps.cpp`, `NodeArena.h`, `StyleAtomPool.h`, `TextMeasurer.h`) compiles cleanly with zero React Native, Folly, JSI, JNI, or UIKit headers.
- **Generational node handles (`NodeArena`):** 32-bit positive even tags in `0x40020000..0x5FFFFFFE` (`0b010` prefix, 12-bit generation `[1..4095]`, 16-bit slot index `[0..65535]`), strictly disjoint from Android `View.generateViewId()`, gesture internal IDs (`0x70000000..0x7E000000`), and AAPT resource IDs (`0x7F000000+`).
- **Inbound command stream (`CmdOp` 1..15):** `DirectHost` in TypeScript (`src/direct/host.ts`) encodes mutations (`CreateSurface`, `DestroySurface`, `SetSurfaceConfig`, `CreateNode`, `DeleteNode`, `SetChildren`, `ApplyAtom`, `SetProp`, `UnsetProp`, `SetTextFragments`, `SetNavRecord`, `SetModalSize`, `ReclaimSlots`, `Commit`, `SetVisibility`) into a single JSI batch per Svelte flush (`DirectEngineJsi.cpp` on Android, `DirectEngineJsi.mm` on iOS).
- **Outbound mounting stream (`MountOp` 1..10):** `DirectEngineCore` runs Yoga layout and emits one atomic flat word buffer (`Create`, `Delete`, `Insert`, `Remove`, `UpdateProps`, `UpdateLayout`, `UpdateState`, `SetVisibility`, `End`) to the UI thread (`MountingManager.kt` on Android, `DirectMountingManager.swift` on iOS).
- **View kinds (`Kind` 1..24):** `View` (1), `Text` (2), `Scroll` (4), `Input` (5), `Switch` (6), `Progress` (7), `Image` (8), `Modal` (9), `Stack` (10), `Screen` (11), `Header` (12), `HeaderSlot` (13), `Tabs` (14), `Tab` (15), `TabIcon` (16), `Toolbar` (17), `ToolbarItem` (18), `Foreign` (19), `List` (20), `SwipeRow` (21), `Blur` (22), `DirectPlugin` (23), `Canvas` (24).

### Transaction order

Every commit applies creates, reparenting (`Insert` / `Remove`), prop records, text state, computed Yoga frames, and deletes inside one UI-thread mounting transaction. Nodes running exit transitions stay alive in the native host's `Exiting` phase until their UI-thread motion track finishes, while `DirectEngineCore` keeps slot generations monotonic so stale or late writes to retired tags are safely rejected.

## Native views, recycling, and telemetry

### View recycling

Deleted host views are returned to a bounded per-kind pool (`ViewPool.kt` on Android; direct reuse/deallocation on iOS). Before a recycled view is handed to a newly allocated handle, every cached box drawable, transform, opacity, clip state, accessibility delegate, and text layout is reset so no visual or accessibility state leaks across generations.

### Stats for the soak runner

Both platforms expose live engine counters via `SvelteEngine.stats()` / `globalThis.__svelteDirectStats()` (`DirectRuntimeStats` in `src/runtime/direct-runtime.ts`): live nodes, commits/flushes, active gesture registrations, and view pool counts (`alive`, `pooled`, `created`, `deleted`). Soak and churn harnesses assert zero leaked views, emitters, or gesture registrations between baseline and final idle windows.

### Boot on the phone

On big.LITTLE Android phones (such as the Samsung Galaxy A16), `BootBoost` and `MountBoost` pin the startup and initial mount threads to the big cores until the first commit lands, avoiding stalls when system processes or ART GC compete for big cores during cold/warm launches and screen pushes.

## Text and hit testing

Text measurement runs through `TextMeasureCache` (`core/TextMeasurer.h`) keyed by font metrics, width constraint, and paragraph content. Android shapes `StaticLayout` once via `TextLayouts.kt` and passes pre-shaped prepared-layout handles (`kRecPreparedLayout`, Record 22); iOS passes pre-shaped text state and compact 3-field `DirectTextFragment` value structs (`text`, `sizePt`, `color`), skipping unused fragment words when Record 22 is present.

### Touches on nested Text

Pressable inline text spans (`<a>` and pressable nested `<Text>`) are assigned virtual span tags in the disjoint even range `0x60000002..0x7FFFFFFC` (`isVirtualSpanTag`). On Android, `TextHitRules` resolves touch coordinates against the paragraph's `StaticLayout` character offset and dispatches press events directly to the span's virtual tag rather than the parent paragraph. On iOS, hit testing maps the touch point through the paragraph's text layout geometry to the matching virtual span tag.

## Box styles

Box styling uses compact binary prop records (`CoreStyleWire.h`, records `140..144`, plus core records `1..9`).

- **Android (`BoxStyle.kt`, `StyleRules.kt`):** Uses a lightweight unified drawable for common solid/rounded/rect borders and dividers, delegating complex dashed/dotted/per-side rounded borders and CSS `boxShadow` / `elevation` to specialized drawables while matching exact padding-box clipping and `transformOrigin`.
- **iOS (`DirectPropSet.swift`, `DirectBoxStyle`):** Applies corner radii (with `CALayerCornerCurve.continuous` when `continuousCorners` is enabled), border widths/colors, shadows, opacity, and 2D/3D affine transforms directly to `CALayer`.

## Accessibility props

Accessibility metadata is transported in binary records (`CoreA11yWire.h`, records `11..13`, `16..19`, `25..27`) covering `accessibilityLabel`, `accessible`, `accessibilityRole` / `role`, `accessibilityHint`, `accessibilityState` (`disabled`, `selected`, `checked` including `"mixed"`, `busy`, `expanded`), `accessibilityValue` (`min`, `max`, `now`, `text`), `accessibilityActions`, `accessibilityLiveRegion`, `importantForAccessibility`, and `aria-*` aliases.

- **Android (`A11y.kt`, `A11yRules.kt`, `A11yDump.kt`):** Publishes `AccessibilityNodeInfo` parity with standard Android controls, enforces `importantForAccessibility=noHideDescendants` on screens covered by an active modal or sheet (focus trap), and tags toolbar items with `svelte-toolbar:<key>` resource IDs.
- **iOS (`DirectPropSet.swift`):** Maps labels, traits, values, hints, custom actions, and `accessibilityViewIsModal` directly onto `UIView` / `UIAccessibility`.

## Screen API contract

Native navigation uses dedicated view kinds (`kStack` 10, `kScreen` 11, `kHeader` 12, `kHeaderSlot` 13, `kTabs` 14, `kTab` 15, `kTabIcon` 16, `kToolbar` 17, `kToolbarItem` 18) configured via typed binary records (`NavBinaryWire.h`, records `110` and `120..129`) rather than string-encoded `nativeID` props:

- **Screens (`kRecNavScreen` 110):** Encodes `presentation` (`push`, `modal`, `sheet`), `activityState`, sheet detents, grabber, dismissal flags, and safe-area behavior. Emits lifecycle and dismissal events (`topAppear`, `topDisappear`, `topDismissed`, `topExited`, `topSheetDetentChange`).
- **Headers and Search (`kRecNavHeader` 120, `kRecNavHeaderSlots` 121, `kRecNavHeaderSlot` 126, `kRecNavSearch` 127):** Supports standard and large titles, translucent bars, left/center/right custom slots, native back buttons, and integrated search bars with RTL layout mirroring.
- **Tabs (`kRecNavTabs` 123, `kRecNavTab` 124) and System Bars (`kRecNavSystemBars` 125):** Native bottom tab bars with icons, badges, active/inactive tint, and per-screen status/navigation bar styling.

### Toolbar

Toolbars (`kToolbar` 17, `kToolbarItem` 18; records `128`, `129`) render a native bottom bar with leading, trailing, and optional center slots. On Android, `A11y.TOOLBAR_ID` stamps `svelte-toolbar:<key>` on every item and `svelte-toolbar:center` on the center slot so accessibility checks can separate translucent toolbar items from underlying scrollable content. On iOS, toolbar items map onto native bar button items and custom center views.

### Native screens, iOS

On iOS, stacks map to `UINavigationController`, tabs to `UITabBarController`, sheets to `UISheetPresentationController` (supporting custom fractional and content-fit detents), and modals to native presented view controllers. Interactive edge-swipe pop and sheet dismissal run natively in UIKit and synchronize final state back to Svelte's route tree via screen lifecycle events.

## Route tree: layouts as navigators

SvelteKit-style file routing (`src/route-tree.ts`, pure and host-tested) treats `+layout.mobile.svelte` files as navigator boundaries (`Stack`, `Tabs`, or `Modal`) and `+mobile.svelte` files as screen leaves. Navigation calls (`goto`, `push`, `pop`, `replace`, deep links) compute deterministic navigation plans across nested stacks, tabs, and modals without coupling URL state to native view lifetimes.

### Navigation state across recreation and process death

The router serializes its active navigation tree through the native navigation persistence module:

- **Android:** Persists state across configuration changes (rotation, font scale, locale) and OS-driven Activity recreation via Android's saved instance state; user-initiated termination clears transient state cleanly.
- **iOS:** Restores persisted state (`Library/Application Support/svelte-navigation/last.json`) strictly when UIKit signals system termination via `application(_:shouldRestoreSecureApplicationState:)`, discarding state when the user explicitly swipes the app away from the app switcher.

## Gestures (Direct Engine)

Touch arbitration, gestures, and UI-thread animations run inside the C++20 `GestureArenaCore` and `MotionGraphCore` state machines (`core/GestureArenaCore.h`, `core/MotionGraphCore.h`, `core/SwipeRowCore.h`) bridged directly onto the platform UI thread (`SvelteRulesJni.cpp` on Android, `SvelteRulesBridge.mm` on iOS):

- **UI-thread execution:** `createMotionValue`, `motionBind`, `motionBindScroll`, spring/timing tracks, and `createGesture` (`Pan`, `Tap`, `LongPress`, `Pinch`, `Rotation`, `Simultaneous`, `Exclusive`, `Race`) evaluate at display refresh rate on the UI thread even while the JS thread is blocked.
- **Native coexistence:** `GestureArenaCore` arbitrates cleanly with native `ScrollView` / `List`, `SwipeRow`, modal sheets, and iOS/Android interactive edge-swipe back navigation without RNGH or Reanimated worklets.

## Foreign views

Third-party React Native and Expo native views mount through `Kind::kForeign` (19) via the optional `@expo-svelte/foreign` companion package:

- **Direct native wrappers:** Components such as `Image` (`expo-image`), `BlurView`, `LinearGradient`, `VideoView`, `LottieView`, `RiveView`, `PdfView`, `DateTimePicker`, and `@expo-svelte/foreign/svg` (`react-native-svg`) mount native views directly by name without bundling React's reconciler or the third-party JS wrappers.
- **React escape hatch (`@expo-svelte/foreign/react`):** For libraries whose public API requires React components or hooks (such as Skia or WebGPU), `sveltify` and `<ReactView>` mount a scoped React 19 subtree targeting `NativeNode` directly.
- **Built-in blur (`Kind::kBlur` 22):** `SvelteBlurView` uses `RenderEffect` on Android 12+ (with a deterministic tint fallback on API < 31) and `UIVisualEffectView` on iOS, requiring zero external packages.

## Native modules (smoke test)

`apps/qa/app.config.ts` produces three variants: the **product** variant (`dev.alfayez.exposvelte.qaproduct`, zero dev lab), the **QA** variant (`dev.alfayez.exposvelte.qa`, product + dev lab), and the **smoke** variant (`APP_VARIANT=smoke`, `dev.alfayez.exposvelte.qa.smoke`, linking 35 real-world native modules).

Core runtime dependencies (`hermes-intl`, `react-native-mmkv`, `react-native-nitro-modules`, `react-native-quick-crypto`, `react-native-quick-base64`) resolve from `node_modules` in every variant (zero vendored copies). `pnpm native-qa smoke` verifies every pinned module loads and executes on device without crashing or leaking into the product/QA bundles.

## Updates

Over-the-air updates are implemented by the native `SvelteUpdates` module (`expo-updates` protocol v1) wired into the Expo config plugin:

- **Flow:** Channel-enabled builds (`UPDATES_CHANNEL`, sent as `expo-channel-name`) check once after the first commit, download verified assets atomically (fsync + SHA-256 verification before rename), and stage the bundle for the next launch. Development builds and builds without a channel never check.
- **Launch selection & rollback:** `UpdateStore.select` prefers the newest non-failed downloaded update over the embedded bundle. A launch is confirmed only after surviving a healthy post-commit window with zero fatal JS errors; updates that throw during boot, mount, or initial effects are recorded as failed and automatically rolled back to the previous healthy update or the embedded bundle on the next start.

### End to end on a QA channel

`pnpm native-qa updates --device <serial> --channel qa` validates the full OTA lifecycle against the isolated `qa` EAS channel (never `preview` or `production`):

1. Measures baseline warm boots on the plain QA build.
2. Installs the channel build, resets update state via `svelte_qa_reset_updates`, and verifies a clean starting update downloads and boots with its marker.
3. Publishes a new marked update and verifies it downloads on launch 1 and runs on launch 2 (`launchesToApply`).
4. Publishes three fault-injected updates (`boot`, `mount`, `effect`), verifying each rolls back cleanly to the previous healthy bundle and is blocked (`updatePreviouslyFailed`) across subsequent settle launches (`badRetried == 0`).
5. Publishes a clean recovery update so the channel ends healthy and restores the plain QA build on the device.
