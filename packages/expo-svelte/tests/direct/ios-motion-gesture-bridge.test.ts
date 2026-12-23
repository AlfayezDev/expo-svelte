import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  attachLongPressGesture,
  attachPanGesture,
  attachPinchGesture,
  attachTapGesture,
  createMotionValue,
  dispatchMotionFinishEvent,
  dispatchNativeGestureEvent,
  flushGestures,
  flushMotion,
  getDirectEngineJsi,
  getGestureBackend,
  getMotionBackend,
  GESTURE_PHASE_ACTIVE,
  GESTURE_PHASE_END,
  measureNodeRect,
  MOTION_CMD_BIND_KEYBOARD,
  MOTION_CMD_BIND_PROP,
  MOTION_CMD_BIND_SCROLL,
  MOTION_CMD_CANCEL,
  MOTION_CMD_CREATE_VALUE,
  MOTION_CMD_DECAY,
  MOTION_CMD_DERIVE,
  MOTION_CMD_RELEASE_NODE,
  MOTION_CMD_SEQUENCE_STEP,
  MOTION_CMD_SET_VALUE,
  MOTION_CMD_SPRING,
  MOTION_CMD_TIMING,
  MOTION_CMD_UNBIND_KEYBOARD,
  MOTION_CMD_UNBIND_PROP,
  MOTION_CMD_UNBIND_PROP_RESTORE,
  MOTION_CMD_UNBIND_TAG,
  MOTION_PROP_CODES,
  motionBind,
  motionBindKeyboard,
  motionBindScroll,
  registerGestureBackend,
  registerMotionBackend,
  resetGestureJsStateForTest,
  resetMotionJsStateForTest,
} from "../../src/direct/index.ts";

const pkgRoot = resolve(import.meta.dirname, "../..");

describe("iOS Motion & Gesture air-gapped bridge parity", () => {
  afterEach(() => {
    registerMotionBackend(null);
    registerGestureBackend(null);
    resetMotionJsStateForTest();
    resetGestureJsStateForTest();
  });

  test("registered motion & gesture backends operate without globalThis.__svelteDirectEngine (iOS Fabric path)", () => {
    expect(getDirectEngineJsi()).toBeNull();
    expect(getMotionBackend()).toBeNull();
    expect(getGestureBackend()).toBeNull();

    const motionBatches: Array<{ ints: number[]; floats: number[] }> = [];
    const gestureBatches: Array<{ ints: number[]; floats: number[] }> = [];

    registerMotionBackend({
      motionBatch(ints, floats) {
        motionBatches.push({ ints: Array.from(ints), floats: Array.from(floats) });
        return true;
      },
    });
    registerGestureBackend({
      gestureBatch(ints, floats) {
        gestureBatches.push({ ints: Array.from(ints), floats: Array.from(floats) });
        return true;
      },
    });

    expect(getDirectEngineJsi()).toBeNull();
    expect(getMotionBackend()).not.toBeNull();
    expect(getGestureBackend()).not.toBeNull();

    const mv = createMotionValue(0);
    expect(mv.id).toBeGreaterThan(0);

    let finishedVal = -1;
    mv.spring(100, {
      stiffness: 420,
      damping: 32,
      onFinish(finished, value) {
        if (finished) finishedVal = value;
      },
    });

    const mockRef = {
      tag: 77,
      getBoundingClientRect: () => ({ x: 10, y: 20, width: 120, height: 44 }),
    };
    const bind = motionBind(mockRef, { translateX: mv, opacity: [mv, [0, 100], [0, 1]] });
    const unbindScroll = motionBindScroll(mockRef, mv, { axis: "y", clampMax: 96 });
    const unbindKb = motionBindKeyboard({ height: mv });

    expect(measureNodeRect(mockRef, false)).toEqual({ x: 10, y: 20, width: 120, height: 44 });

    let panActive = false;
    let tapEnded = false;
    const pan = attachPanGesture(mockRef, {
      activeOffsetX: [-12, 12],
      failOffsetY: [-10, 10],
      onlyWhenScrollTop: true,
      driveX: { value: mv, mode: "rubber", min: 0, max: 64 },
      onActive: () => { panActive = true; },
    });
    const tap = attachTapGesture(mockRef, { numberOfTaps: 2, onEnd: () => { tapEnded = true; } });
    const lp = attachLongPressGesture(mockRef, { minDurationMs: 360 });
    const pinch = attachPinchGesture(mockRef, { scaleValue: mv, minScale: 1, maxScale: 4 });

    expect(flushMotion()).toBe(true);
    expect(flushGestures()).toBe(true);
    expect(motionBatches.length).toBeGreaterThan(0);
    expect(gestureBatches.length).toBeGreaterThan(0);

    expect(dispatchMotionFinishEvent(mv.id, 1, true, 100)).toBe(true);
    expect(finishedVal).toBe(100);

    expect(dispatchNativeGestureEvent({ gestureId: pan.gestureId, phase: GESTURE_PHASE_ACTIVE, target: 77 })).toBe(true);
    expect(panActive).toBe(true);
    expect(dispatchNativeGestureEvent({ gestureId: tap.gestureId, phase: GESTURE_PHASE_END, target: 77 })).toBe(true);
    expect(tapEnded).toBe(true);

    pan.dispose();
    tap.dispose();
    lp.dispose();
    pinch.dispose();
    unbindScroll();
    unbindKb();
    bind.dispose(true);
    mv.dispose();
    expect(flushMotion()).toBe(true);
    expect(flushGestures()).toBe(true);
  });

  test("Unified C++20 MotionGraphCore.h & GestureArenaCore.h opcodes and prop codes match TypeScript motion.ts & gestures.ts 1:1", () => {
    const motionCore = readFileSync(resolve(pkgRoot, "native/svelte-core/core/rules/MotionGraphCore.h"), "utf8");
    const gestureCore = readFileSync(resolve(pkgRoot, "native/svelte-core/core/rules/GestureArenaCore.h"), "utf8");
    const directModSwift = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/direct/SvelteDirectModule.swift"), "utf8");

    const expectedMotionCmds: Record<string, number> = {
      kCmdCreateValue: MOTION_CMD_CREATE_VALUE,
      kCmdSetValue: MOTION_CMD_SET_VALUE,
      kCmdTiming: MOTION_CMD_TIMING,
      kCmdSpring: MOTION_CMD_SPRING,
      kCmdCancel: MOTION_CMD_CANCEL,
      kCmdReleaseNode: MOTION_CMD_RELEASE_NODE,
      kCmdDerive: MOTION_CMD_DERIVE,
      kCmdBindProp: MOTION_CMD_BIND_PROP,
      kCmdUnbindProp: MOTION_CMD_UNBIND_PROP,
      kCmdUnbindTag: MOTION_CMD_UNBIND_TAG,
      kCmdBindScroll: MOTION_CMD_BIND_SCROLL,
      kCmdBindKeyboard: MOTION_CMD_BIND_KEYBOARD,
      kCmdSequenceStep: MOTION_CMD_SEQUENCE_STEP,
      kCmdDecay: MOTION_CMD_DECAY,
      kCmdUnbindKeyboard: MOTION_CMD_UNBIND_KEYBOARD,
      kCmdUnbindPropRestore: MOTION_CMD_UNBIND_PROP_RESTORE,
    };
    for (const [cppName, code] of Object.entries(expectedMotionCmds)) {
      expect(motionCore).toContain(`constexpr int32_t ${cppName} = ${code};`);
    }

    const expectedProps: Record<string, number> = {
      kPropOpacity: MOTION_PROP_CODES.opacity,
      kPropTx: MOTION_PROP_CODES.translateX,
      kPropTy: MOTION_PROP_CODES.translateY,
      kPropSx: MOTION_PROP_CODES.scaleX,
      kPropSy: MOTION_PROP_CODES.scaleY,
      kPropScale: MOTION_PROP_CODES.scale,
      kPropRot: MOTION_PROP_CODES.rotate,
      kPropBgColor: MOTION_PROP_CODES.backgroundColor,
      kPropBorderColor: MOTION_PROP_CODES.borderColor,
      kPropBorderRadius: MOTION_PROP_CODES.borderRadius,
      kPropZIndex: MOTION_PROP_CODES.zIndex,
      kPropWidth: MOTION_PROP_CODES.width,
      kPropHeight: MOTION_PROP_CODES.height,
      kPropTop: MOTION_PROP_CODES.top,
      kPropOriginX: MOTION_PROP_CODES.originX,
      kPropOriginY: MOTION_PROP_CODES.originY,
      kPropLeft: MOTION_PROP_CODES.left,
      kPropPointerEvents: MOTION_PROP_CODES.pointerEvents,
      kPropTextColor: MOTION_PROP_CODES.textColor,
    };
    for (const [cppName, code] of Object.entries(expectedProps)) {
      expect(motionCore).toContain(`constexpr int32_t ${cppName} = ${code};`);
    }

    expect(gestureCore).toContain("constexpr int32_t kCmdUpsertPan = 1;");
    expect(gestureCore).toContain("constexpr int32_t kCmdUpsertTap = 2;");
    expect(gestureCore).toContain("constexpr int32_t kCmdUpsertLongPress = 3;");
    expect(gestureCore).toContain("constexpr int32_t kCmdUpsertPinch = 4;");
    expect(gestureCore).toContain("constexpr int32_t kCmdSetEnabled = 5;");
    expect(gestureCore).toContain("constexpr int32_t kCmdDetach = 6;");

    expect(directModSwift).toContain('Name("SvelteDirect")');
    expect(directModSwift).toContain('AsyncFunction("prefetchImage")');
    expect(directModSwift).toContain('AsyncFunction("clearImageMemoryCache")');
    expect(directModSwift).toContain('AsyncFunction("clearImageDiskCache")');
    expect(directModSwift).toContain('RCTContentDidAppearNotification');
  });

  test("iOS Direct Engine live-device regression invariants (pointerEvents parity, full MotionGraph props, cornerRadius clamp, ListRange totalCount, SwipeRow claim, custom font lookup, screen reset unmount)", () => {
    const motionHost = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/direct/DirectMotionAndGestureHost.swift"), "utf8");
    const styleApplier = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/direct/DirectStyleApplier.swift"), "utf8");
    const directView = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/direct/views/DirectView.swift"), "utf8");
    const scrollList = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/direct/views/DirectScrollAndList.swift"), "utf8");
    const navViews = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/direct/views/DirectNavigationViews.swift"), "utf8");
    const measurer = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/direct/IosHostMeasurer.mm"), "utf8");

    // 1. DirectMotionHost handles all 19 propCodes and never inverts pointerEvents (0=auto, 1=none, 2=box-none, 3=box-only).
    for (let code = 1; code <= 19; code++) {
      expect(motionHost).toContain(`case ${code}:`);
    }
    expect(motionHost).not.toContain("w.floatValue >= 0.5 ? .auto : .none");
    expect(motionHost).toContain("DirectPointerEvents(rawValue:");
    expect(directView).toContain("directState.effectivePointerEvents");

    // 2. CoreAnimation continuous cornerRadius is clamped to min(w,h)*0.5 so radius.pill (999) never collapses pills/tabs.
    expect(styleApplier).toContain("public static func clampedCornerRadius(");
    expect(directView).toContain("DirectStyleApplier.clampedCornerRadius(");

    // 3. DirectListView re-emits listRange whenever totalCount, isAtEnd, or edgeClamp changes (prevents streaming deadlock).
    expect(scrollList).toContain("anchor.totalCount != lastTotalCount");
    expect(scrollList).toContain("isAtEndNow != lastAtEnd");
    expect(scrollList).toContain("summary.edgeClamp != 0");
    expect(scrollList).toContain("public override func scrollTo(x:");
    expect(scrollList).toContain("public override func scrollToEnd(animated:");

    // 4. DirectSwipeRowView only claims gesture on explicit kInterceptClaim (1), never stealing vertical scrolls on Wait (0).
    expect(scrollList).toContain("return decision == 1");
    expect(scrollList).not.toContain("return decision != 2");

    // 5. IosHostMeasurer resolves expo-font PostScript names via fontWithName: before family descriptor lookup.
    expect(measurer).toContain("[UIFont fontWithName:famStr size:clampedSize]");
    expect(measurer).toContain("[UIFont fontNamesForFamilyName:famStr].count > 0");

    // 6. DirectScreenView never reassigns `c.view = UIView()` during unmount (prevents orphaned top screen on stack reset).
    const navCodeOnly = navViews
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("//"))
      .join("\n");
    expect(navCodeOnly).not.toContain("c.view = UIView()");
    expect(navCodeOnly).toContain("c.screenView = nil");

    // 7. DirectTextView respects committed content insets (padL/T/R/B) in draw(_:), reframing, and hitTestFragmentTag.
    const textView = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/direct/views/DirectTextView.swift"), "utf8");
    expect(textView).toContain("private func contentInsets()");
    expect(textView).toContain("ctx.translateBy(x: insets.left, y: pathBox.height + yOffset)");
    expect(textView).toContain("let localX = point.x - insets.left");

    // 8. DirectView resolves per-side border colors (Record 141) and renders only active edges instead of 4-sided black boxes.
    expect(styleApplier).toContain("public static func resolveSideColors(");
    expect(directView).toContain("private func syncPerSideBorders(");
    expect(directView).toContain("DirectStyleApplier.resolveSideColors(");

    // 9. DirectSwipeRowView initializes child tray/pullBadge visuals on didAddSubview, layout, role change, and config update.
    const mountingMgr = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/direct/DirectMountingManager.swift"), "utf8");
    expect(scrollList).toContain("public override func didAddSubview(_ subview: UIView)");
    expect(scrollList).toContain("public func refreshSwipeChildVisuals()");
    expect(mountingMgr).toContain("swipe.refreshSwipeChildVisuals()");

    // 10. DirectRootView cancels Pressable touches on scroll/swipe movement and active GestureHost pans in BOTH move and end.
    expect(motionHost).toContain("public var hasActivePan: Bool");
    expect(directView).toContain("private func shouldCancelTouch(_ entry: ActiveTouchEntry, touch: UITouch) -> Bool");
    expect(directView).toContain("if shouldCancelTouch(entry, touch: t)");

    // 11. Dynamic Type fontScale changes mark kText stateDirty & prepare text even for fixed-size/hidden nodes.
    const coreCpp = readFileSync(resolve(pkgRoot, "native/svelte-core/core/DirectEngineCore.cpp"), "utf8");
    const corePropsCpp = readFileSync(resolve(pkgRoot, "native/svelte-core/core/CoreProps.cpp"), "utf8");
    expect(coreCpp).toContain("if (fontScaleChanged)");
    expect(corePropsCpp).toContain("void DirectEngineCore::ensurePreparedTextForSlot(uint16_t slot)");

    // 12. DirectListView reconciles layout before emitting onScroll and re-emits listRange when contentExtent grows.
    expect(scrollList).toContain("let extentChanged = abs(summary.contentExtent - lastContentExtent) >= 0.5");
    expect(scrollList).toContain("emitScrollEvent(kind: 0, velocity: .zero)");

    // 13. IosHostMeasurer resolves first-strong BiDi paragraph writing direction when baseWritingDirection is auto (-1).
    expect(measurer).toContain("NSWritingDirection resolveParagraphWritingDirection(");
    expect(measurer).toContain("pStyle.baseWritingDirection = resolveParagraphWritingDirection(spec, effectiveRtl);");

    // 14. DirectTextView recomputes flush x-origin via CTLineGetPenOffsetForFlush for truncated lines (fixes RTL right-edge clip).
    expect(textView).toContain("CTLineGetPenOffsetForFlush(finalLine, flushFactor, truncWidth)");

    // 15. Android MountingManager emits CONTENT_APPEARED on first Direct mount so expo-splash-screen auto-hides cleanly.
    const androidMount = readFileSync(
      resolve(pkgRoot, "native/svelte-core/android/src/main/java/expo/modules/svelteengine/MountingManager.kt"),
      "utf8",
    );
    expect(androidMount).toContain("ReactMarker.logMarker(ReactMarkerConstants.CONTENT_APPEARED)");

    // 16. MotionFinish JSI payload forwards UI-thread wall-clock finishedAtMs to JS onFinish callbacks.
    const jsiPayloads = readFileSync(resolve(pkgRoot, "native/svelte-core/core/DirectJsiPayloads.h"), "utf8");
    expect(jsiPayloads).toContain('obj.setProperty(rt, "finishedAtMs", ev.timestampMs);');
    const seen: Array<{ finished: boolean; value: number; finishedAtMs?: number }> = [];
    registerMotionBackend({
      motionBatch: () => true,
      getBoundingClientRect: () => null,
    });
    const mv = createMotionValue(0);
    mv.timing(1, {
      duration: 400,
      onFinish(finished, value, finishedAtMs) {
        seen.push({ finished, value, finishedAtMs });
      },
    });
    flushMotion();
    expect(dispatchMotionFinishEvent(mv.id, 1, true, 1, 1734876543210)).toBe(true);
    expect(seen).toEqual([{ finished: true, value: 1, finishedAtMs: 1734876543210 }]);
    mv.dispose();

    // 17. iOS Batch 3 sibling invariants: LongPress + Pinch + FLAG_ENABLED + velPtPerMs + ARIA Record 26 +
    //     DirectInputView textColor + non-DirectView hitTest + multi-touch observer + onViewCreated replay +
    //     DirectImageView headers/cacheKey/cachePolicy reload + SwipeRow transform release at offset 0.
    const inputView = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/direct/views/DirectInputView.swift"), "utf8");
    const imageView = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/direct/views/DirectImageView.swift"), "utf8");
    const controlsBlur = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/direct/views/DirectControlsAndBlur.swift"), "utf8");
    expect(motionHost).toContain("private struct ActiveLongPress");
    expect(motionHost).toContain("private struct ActivePinch");
    expect(motionHost).toContain("let isEnabled = (spec.flags & (1 << 0)) != 0");
    expect(motionHost).toContain("public func onViewCreated(tag: Int32)");
    expect(motionHost).toContain("iv.setMotionTextColor(w.colorArgb)");
    expect(motionHost).toContain("let effDx = spec.driveTxMode == 1 ? (dx - pan.startDxPt) : dx");
    expect(mountingMgr).toContain("motionHost.onViewCreated(tag: tag)");
    expect(mountingMgr).toContain("else if view.directState.hasListItem");
    expect(scrollList).toContain("vPtPerS.x / 1000.0, y: vPtPerS.y / 1000.0");
    expect(scrollList).toContain("public override func willRemoveSubview(_ subview: UIView)");
    expect(scrollList).toContain("else if st.swipeOverridesTransform");
    expect(styleApplier).toContain("private static let ariaRoles: [String]");
    expect(styleApplier).toContain("public static func hitTestNonContainer(");
    expect(inputView).toContain("public func setMotionTextColor(_ argb: Int32?)");
    expect(inputView).toContain("DirectStyleApplier.hitTestNonContainer(");
    expect(textView).toContain("DirectStyleApplier.hitTestNonContainer(");
    expect(controlsBlur).toContain("DirectStyleApplier.hitTestNonContainer(");
    expect(imageView).toContain("v.headers == currentHeaders");
    expect(imageView).toContain("DirectStyleApplier.hitTestNonContainer(");
    expect(directView).toContain("!root.hasActiveObservedTouches");

    // 18. Live Dynamic Type (iOS) & Runtime RTL SurfaceConfig (Android):
    //     - iOS SvelteDirectModule flushes surfaceConfig on UIContentSizeCategory.didChangeNotification
    //       and DirectRootView reads UIApplication.shared.preferredContentSizeCategory (never stale traitCollection).
    //     - Android MountingManager & EngineRoot read I18nUtil.instance.isRTL(...) so LiveDirection RTL flips
    //       are never clobbered back to LTR on configuration/size changes.
    const iosDirectMod = readFileSync(resolve(pkgRoot, "native/svelte-core/ios/direct/SvelteDirectModule.swift"), "utf8");
    const androidDirection = readFileSync(
      resolve(pkgRoot, "native/svelte-core/android/src/main/java/expo/modules/svelteengine/views/Direction.kt"),
      "utf8",
    );
    const androidRoot = readFileSync(
      resolve(pkgRoot, "native/svelte-core/android/src/main/java/expo/modules/svelteengine/views/EngineRoot.kt"),
      "utf8",
    );
    expect(iosDirectMod).toContain("DirectMountingManager.shared.rootView.emitSurfaceConfigIfNeeded(force: true)");
    expect(directView).toContain("UIApplication.shared.preferredContentSizeCategory");
    expect(androidDirection).toContain("fun isRtlApp(context: Context): Boolean = I18nUtil.instance.isRTL(context)");
    expect(androidDirection).toContain("fun View.isRtlLayout(): Boolean = isRtlApp(context)");
    expect(androidMount).toContain("isRtlApp(appContext)");
    expect(androidRoot).toContain("isRtlLayout()");

    // 19. Physical iPhone SE 3 real-device fixes:
    //     - DirectModalView defers presentation cleanly, retries when presenter is dismissing, and re-presents if re-opened mid-dismiss.
    //     - DirectStackView keeps shownPushIds until didShow (emitting NavDisappear on push & pop) and guards redundant setViewControllers on pop.
    //     - DirectHeaderView caches chromeDirty, syncs bar visibility/prefersLargeTitles on registerHeader, and refreshes slot layout once non-zero.
    //     - DirectTabsView hosts tab panes inside placeholderController.view and includes badge text in tabBarItem.accessibilityLabel.
    //     - DirectInputView forwards VoiceOver accessibility to activeControl (SvelteEngineTextField/SvelteEngineTextView); DirectTextView uses @objc(SvelteEngineLabel).
    //     - DirectView aggregates child text labels for clickable buttons without explicit accessibilityLabel; SvelteToolbarDirectView supports centerSlot & SvelteToolbarButton.
    expect(controlsBlur).toContain("private func scheduleSyncPresentation(");
    expect(controlsBlur).toContain("if self.wantsVisible && !self.pendingDelete");
    expect(controlsBlur).toContain("if let blocking = presenter.presentedViewController, blocking.isBeingDismissed");
    expect(navViews).toContain("private var activeTopTag: Int32 = 0");
    expect(navViews).toContain("if stagedVcs != navController.viewControllers");
    expect(navViews).toContain("private var chromeDirty = true");
    expect(navViews).toContain("nav.navigationBar.prefersLargeTitles = true");
    expect(navViews).toContain("let hostView = tab.placeholderController.view!");
    expect(navViews).toContain("public func setCenterSlot(_ slot: DirectHeaderSlotView?)");
    expect(navViews).toContain("@objc(SvelteToolbarButton)");
    expect(mountingMgr).toContain("toolbar.setCenterSlot(slot)");
    expect(textView).toContain("@objc(SvelteEngineLabel)");
    expect(inputView).toContain("public func syncControlAccessibility(");
    expect(styleApplier).toContain("inputView.syncControlAccessibility(");
    expect(directView).toContain("private static func aggregateTextLabels(in root: UIView) -> String?");
  });
});
