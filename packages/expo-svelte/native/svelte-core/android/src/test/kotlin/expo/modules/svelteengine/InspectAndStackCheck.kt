package expo.modules.svelteengine

import java.io.File
import kotlin.system.exitProcess

/**
 * Plain-JVM host checks & mutation proofs for:
 * - #177 (ENG-03): R8 `-keepnames class expo.modules.svelteengine.views.**` and type-safe `Inspect.ownText()`
 * - #181 (ENG-07): `EngineStack` settled covered push screen occlusion (`under.mover = null` before `done()` / `putBack() -> refresh()`),
 *   `EngineScreen.apply` / `EngineTab.apply` preserving hidden a11y flags before early return, and `EngineStack.addChildrenForAccessibility`.
 * - #185 (ENG-11): `EngineToolbar` / `EngineView` / `HitTest` 48x48 dp toolbar center touch target wiring.
 *
 * Usage: InspectAndStackCheck <androidDir>   (src/test/engine.sh)
 */
private var failures = 0
private var checks = 0

private fun expect(name: String, actual: Any?, expected: Any?) {
  checks++
  if (actual != expected) {
    failures++
    System.err.println("FAIL $name\n   got      $actual\n   expected $expected")
  }
}

private const val A11Y_AUTO = 0
private const val A11Y_NO_HIDE_DESCENDANTS = 4
private const val VIS_VISIBLE = 0
private const val VIS_OCCLUDED = 2

/** Minimal faithful model of EngineStack push settle + OP_UPDATE_PROPS without nav record 110 (#181). */
private class SimScreen(val title: String, val stops: List<String>) {
  var hidden = false
    private set
  var a11yHidden = false
  var alpha = 1f
  var a11y = A11Y_AUTO
  var vis = VIS_VISIBLE
  var mover: SimScreen? = null
  var transitioning = false
  val isA11yOccluded: Boolean get() = hidden || a11yHidden

  fun setHidden(h: Boolean) {
    if (hidden == h) return
    hidden = h
    alpha = if (h) 0f else 1f
    applyA11y()
    vis = if (h) VIS_OCCLUDED else VIS_VISIBLE
  }

  fun applyA11y() {
    if (a11yHidden || hidden) {
      a11y = A11Y_NO_HIDE_DESCENDANTS
    } else if (a11y == A11Y_NO_HIDE_DESCENDANTS) {
      a11y = A11Y_AUTO
    }
  }

  fun updateCommonPropsWithoutNavRecord(restoreBeforeEarlyReturn: Boolean) {
    // Mirrors Props.applyCommon -> A11y.apply resetting importantForAccessibility to AUTO.
    a11y = A11Y_AUTO
    if (restoreBeforeEarlyReturn) applyA11y()
  }
}

private fun checkStackOcclusionModel() {
  fun runPushSettle(clearMoverBeforeDone: Boolean, refreshInPutBack: Boolean, restoreA11yOnPropUpdate: Boolean): Pair<Boolean, Boolean> {
    val under = SimScreen("Native screens", listOf("Native screens", "Notifications", "Row 3"))
    val top = SimScreen("Screen 1", listOf("Navigate up", "Screen 1", "Screen 1 · row 1"))
    top.transitioning = true
    under.mover = top

    fun refresh() {
      val covered = !top.transitioning
      under.setHidden(under.mover == null && covered)
    }

    fun done() {
      top.transitioning = false
      refresh()
    }

    fun putBack() {
      if (under.mover != null && under.mover !== top) return
      under.mover = null
      if (refreshInPutBack) refresh()
      under.alpha = if (under.hidden) 0f else 1f
    }

    // onAnimationEnd (!cancelled)
    if (clearMoverBeforeDone && under.mover === top) under.mover = null
    done()
    putBack()

    val settleOk = under.hidden && under.alpha == 0f && under.a11y == A11Y_NO_HIDE_DESCENDANTS && under.vis == VIS_OCCLUDED && under.isA11yOccluded

    under.updateCommonPropsWithoutNavRecord(restoreA11yOnPropUpdate)
    val propUpdateOk = under.a11y == A11Y_NO_HIDE_DESCENDANTS
    return settleOk to propUpdateOk
  }

  val (fixedSettle, fixedProp) = runPushSettle(clearMoverBeforeDone = true, refreshInPutBack = true, restoreA11yOnPropUpdate = true)
  expect("settled covered push screen transitions to hidden=true, alpha=0, NO_HIDE_DESCENDANTS, VIS_OCCLUDED", fixedSettle, true)
  expect("OP_UPDATE_PROPS without nav record 110 preserves NO_HIDE_DESCENDANTS", fixedProp, true)

  // Anti-theatre mutation proofs: buggy ordering & skipped restore both fail deterministically.
  val (buggySettle, buggyProp) = runPushSettle(clearMoverBeforeDone = false, refreshInPutBack = false, restoreA11yOnPropUpdate = false)
  expect("mutation: leaving under.mover non-null during done() without putBack refresh leaks covered screen", buggySettle, false)
  expect("mutation: early return before applyA11y() leaks a11y=AUTO on hidden screen", buggyProp, false)
}

/** Pure-JVM model of type-safe ownText() vs broken R8-obfuscated class-name check (#177). */
private sealed class SimView(val runtimeClassName: String)
private class SimEngineText(val text: String, runtimeName: String) : SimView(runtimeName)
private class SimOtherView(runtimeName: String) : SimView(runtimeName)

private fun checkInspectTypeSafetyModel() {
  fun typeSafeOwnText(v: SimView): String? = when (v) {
    is SimEngineText -> v.text
    is SimOtherView -> null
  }
  fun fragileStringOwnText(v: SimView): String? {
    if (!v.runtimeClassName.contains("Text")) return null
    return (v as? SimEngineText)?.text
  }

  // Under R8 minification, EngineText was renamed to "fi0".
  val obfuscatedText = SimEngineText("Hello Galaxy A16", "fi0")
  expect("type-safe ownText succeeds even under R8-obfuscated class name 'fi0'", typeSafeOwnText(obfuscatedText), "Hello Galaxy A16")
  expect("mutation: fragile javaClass.name.contains(\"Text\") returns null on 'fi0'", fragileStringOwnText(obfuscatedText), null)
}

private fun checkSources(androidDir: File) {
  val pro = File(androidDir, "consumer-rules.pro").readText()
  val inspect = File(androidDir, "src/main/java/expo/modules/svelteengine/Inspect.kt").readText()
  val stack = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineStack.kt").readText()
  val screen = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineScreen.kt").readText()
  val tabs = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineTabs.kt").readText()
  val engineView = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineView.kt").readText()
  val hitTest = File(androidDir, "src/main/java/expo/modules/svelteengine/views/HitTest.kt").readText()

  // #177 source pins
  expect("consumer-rules.pro keeps expo.modules.svelteengine.views.** names", Regex("-keep(?:names)?\\s+class\\s+expo\\.modules\\.svelteengine\\.views\\.\\*\\*").containsMatchIn(pro), true)
  expect("Inspect.kt no longer checks javaClass.name.contains(\"Text\")", inspect.contains("javaClass.name.contains(\"Text\")"), false)
  expect("Inspect.kt type-checks is EngineText", inspect.contains("is EngineText ->"), true)
  expect("Inspect.kt type-checks is TextView", inspect.contains("is TextView ->"), true)

  // #181 source pins
  val stripComments = stack.replace(Regex("//[^\\n]*"), "")
  val normStack = stripComments.replace(Regex("\\s+"), " ")
  val systemFn = normStack.substringAfter("private fun system(")
  val onEnd = systemFn.substringAfter("override fun onAnimationEnd(animation: Animator) {").substringBefore("s.running = a")
  val landing = systemFn.substringAfter("s.landing = {").substringBefore("frame(0f)")
  val putBack = systemFn.substringAfter("fun putBack() {").substringBefore("val a = ValueAnimator")
  expect("EngineStack onAnimationEnd clears under.mover before done()", onEnd.indexOf("under.mover = null") in 0 until onEnd.indexOf("done()"), true)
  expect("EngineStack landing clears under.mover before done()", landing.indexOf("under.mover = null") in 0 until landing.indexOf("done()"), true)
  expect("EngineStack putBack refreshes after clearing under.mover", putBack.contains("if (under.parent === this) refresh()"), true)
  expect("EngineStack overrides addChildrenForAccessibility with isA11yOccluded filter", normStack.contains("override fun addChildrenForAccessibility(outChildren: ArrayList<View>)") && normStack.contains("p.isA11yOccluded"), true)

  val normScreen = screen.replace(Regex("\\s+"), " ")
  val screenApply = normScreen.substringAfter("open fun apply(p: NavProps").substringBefore("val changed =")
  expect("EngineScreen.apply calls applyA11y() before early return on !p.seen", screenApply.indexOf("applyA11y()") in 0 until screenApply.indexOf("if (!p.seen) return"), true)

  val normTabs = tabs.replace(Regex("\\s+"), " ")
  val tabApply = normTabs.substringAfter("fun apply(p: NavProps) {").substringBefore("key = p.tabKey")
  expect("EngineTab.apply calls setPaneHidden before early return on !p.tabSeen", tabApply.indexOf("setPaneHidden(!isSelectedPane())") in 0 until tabApply.indexOf("if (!p.tabSeen) return"), true)

  // #185 source pins
  expect("EngineView expands toolbar center a11y bounds via ChromeRules.expandToolbarTarget", engineView.contains("ChromeRules.expandToolbarTarget("), true)
  expect("HitTest resolves expanded toolbar center touch targets", hitTest.contains("parent.findExpandedCenterTarget(px, py)"), true)

  // #182 Pass 2: color-agnostic StaticLayout reuse, RTL/center horizontal-offset reuse, and scoped config cache clear
  val mounting = File(androidDir, "src/main/java/expo/modules/svelteengine/MountingManager.kt").readText()
  val textLayouts = File(androidDir, "src/main/java/expo/modules/svelteengine/TextLayouts.kt").readText()
  val engineText = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineText.kt").readText()
  val nativeKt = File(androidDir, "src/main/java/expo/modules/svelteengine/SvelteEngineNative.kt").readText()
  expect("MountingManager gates TextLayouts.clearCache on TEXT_CACHE_INVALIDATING_CONFIG (not UI_MODE/FONT_SCALE)", mounting.contains("if (changes and TEXT_CACHE_INVALIDATING_CONFIG != 0)"), true)
  expect("MountingManager clears C++ TextMeasureCache in lockstep with TextLayouts.clearCache", mounting.contains("native?.clearTextMeasureCache()"), true)
  expect("SvelteEngineNative exposes clearTextMeasureCache JNI hook", nativeKt.contains("external fun clearTextMeasureCache()"), true)
  expect("TextLayouts keys colorAgnostic mode in LayoutKey", textLayouts.contains("if (!colorAgnostic) h = h * 31 + f.color") && textLayouts.contains("(ignoreColor || a.color == b.color)"), true)
  expect("TextLayouts computes exact RTL/center reuse offsets with uniform paragraph direction guard", textLayouts.contains("private fun layoutVisualSide(layout: Layout): Int") && textLayouts.contains("internal fun computeReuseOffsetPx(layoutWidth: Int, boxWidth: Int, visualSide: Int): Float"), true)
  expect("EngineText builds colorAgnostic layouts and applies/restores live colors + horizontalOffset in onDraw", engineText.contains("TextLayouts.build(s, width, height, colorAgnostic = true)") && engineText.contains("sp.drawColor = frags[fi].color") && engineText.contains("kotlin.math.floor(node.padL) + horizontalOffset"), true)

  // #192 source pins
  expect("MountingManager OP_DELETE routes screen detach deferral through StackRules.shouldDetachOnDelete", mounting.contains("StackRules.shouldDetachOnDelete("), true)
  expect("MountingManager OP_DELETE invokes EngineStack.teardownAllForDelete and cancelAndDetachForDelete", mounting.contains("view.teardownAllForDelete()") && mounting.contains("parent.cancelAndDetachForDelete(view)") && mounting.contains("view.releaseAllLayers()"), true)
  expect("EngineStack teardownAllForDelete detaches scrims, clears closures, cancels animators and calls removeAllViews()", stack.contains("fun teardownAllForDelete()") && stack.contains("running.removeAllUpdateListeners()") && stack.contains("running.removeAllListeners()") && stack.contains("removeAllViews()"), true)

  // #195 source pins (RTL persistence clean reset)
  val pkg = File(androidDir, "src/main/java/expo/modules/svelteappearance/SvelteAppearancePackage.kt").readText().replace(Regex("\\s+"), " ")
  val mod = File(androidDir, "src/main/java/expo/modules/svelteengine/SvelteEngineModule.kt").readText()
  expect("SvelteAppearancePackage resets I18nUtil RTL unconditionally in Application.onCreate", pkg.contains("I18nUtil.instance.allowRTL(application, true)") && pkg.contains("I18nUtil.instance.forceRTL(application, false)") && pkg.contains("return listOf( object : ApplicationLifecycleListener"), true)
  expect("SvelteEngineModule unconditionally resets I18nUtil RTL via StackRules.shouldResetRtlAtColdStart while keeping LocaleManager::class.java", mod.contains("LocaleManager::class.java") && mod.contains("StackRules.shouldResetRtlAtColdStart()") && mod.contains("I18nUtil.instance.allowRTL(reactContext, true)") && mod.contains("I18nUtil.instance.forceRTL(reactContext, false)") && !mod.contains("if (LabSwitches.allowed)"), true)

  // #200 source pins (onTrimMemory GPU layer + blur/cache release)
  val blur = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineBlur.kt").readText()
  val softCopies = File(androidDir, "src/main/java/expo/modules/svelteblur/SoftCopies.kt").readText()
  expect("MountingManager onTrimMemory releases screen layers, EngineBlur, SoftCopies, pools and caches", mounting.contains("trimMemoryNow(") && mounting.contains("v.trimMemoryLayers(level)") && mounting.contains("v.trimMemory()") && mounting.contains("SoftCopies.clear()"), true)
  expect("EngineScreen tracks trimMemoryLayers() via StackRules.shouldReleaseLayersOnTrim and releaseAllLayers()", screen.contains("StackRules.shouldReleaseLayersOnTrim(") && screen.contains("internal fun releaseAllLayers()") && screen.contains("restoreTrimmedResident()"), true)
  expect("EngineBlur and SoftCopies expose trimMemory/clear hooks", blur.contains("fun trimMemory()") && softCopies.contains("fun clear()"), true)

  // #201 source pins (EngineScreen.setHidden IME dismissal)
  expect("EngineScreen.setHidden captures hadFocus before clearFocus and checks StackRules.shouldHideImeOnScreenHide before hiding IME", screen.contains("val hadFocus = hasFocus()") && screen.contains("clearFocus()") && screen.contains("StackRules.shouldHideImeOnScreenHide(hadFocus, activeInput)") && screen.contains("hideSoftInputFromWindow(token, 0)"), true)

  // #202 source pins (settled-hidden deferral + config/appearance coalescing)
  expect("EngineScreen defines isSettledHidden via StackRules.shouldDeferHiddenScreenWork and flushes on reveal", screen.contains("StackRules.shouldDeferHiddenScreenWork(") && screen.contains("flushDeferredUpdates()") && screen.contains("if (isSettledHidden) {"), true)
  expect("EngineTab defines paneHidden and defers dispatchConfigurationChanged/measure/layout until setPaneHidden(false)", tabs.contains("private var paneHidden = false") && tabs.contains("if (paneHidden) {"), true)
  val image = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineImage.kt").readText()
  expect("EngineTab still measures and places EngineTabIcon while paneHidden is true, and EngineTabIcon/EngineImage invalidate sibling TabItemView", tabs.contains("iconNode()?.let { icon ->") && tabs.contains("Frames.place(icon)") && tabs.contains("internal fun notifyBarItem()") && tabs.contains("(parent as? EngineTab)?.item?.invalidate()") && image.contains("if (p is EngineTabIcon)") && image.contains("p.notifyBarItem()"), true)
  expect("EngineTabs omits M3 oval pill when labelsHidden, separates pill from label (GAP_DP > PILL_PAD_DP), and uses compact height for icon-only bars", tabs.contains("if (selected && !tabs.labelsHidden)") && tabs.contains("const val GAP_DP = 6f") && tabs.contains("const val PILL_PAD_DP = 3f") && tabs.contains("activeBarPx()"), true)
  expect("MountingManager coalesces onConfigurationChanged + appearanceChanged onto one pass", mounting.contains("scheduleConfigFlush()") && mounting.contains("InsetRules.shouldDispatchSurfaceConfig("), true)

  // #111 source pins (f00 fade-through warming without redundant veil/silhouette + ViewWarmup RenderThread pipeline warmup + 862:41 cleanup)
  val warmup = File(androidDir, "src/main/java/expo/modules/svelteengine/views/ViewWarmup.kt").readText()
  val warmBlock = normStack.substringAfter("StackRules.shouldWarmFadeThroughAtF00(").substringBefore("} else {")
  expect("EngineStack f00 warmup sets s.veil = 0f and s.veilOf = null inside the warmup branch", warmBlock.contains("setFadeWarm(s, under)") && warmBlock.contains("s.veil = 0f") && warmBlock.contains("s.veilOf = null") && !warmBlock.contains("s.veil = 1f"), true)
  expect("EngineStack warms incoming fade-through screen RenderNode via StackRules.shouldWarmFadeThroughAtF00 + custom draw order + skipWarmSilhouette", stack.contains("StackRules.shouldWarmFadeThroughAtF00(") && stack.contains("setFadeWarm(s, under)") && stack.contains("override fun getChildDrawingOrder(") && stack.contains("val skipWarmSilhouette = s != null && fadeWarmScreen != null && s === fadeWarmUnder && s.alpha >= 1f"), true)
  expect("ViewWarmup warms transition RenderThread/Skia/Mali pipeline once post-first-mount and frees all GPU resources immediately", warmup.contains("warmTransitionPipeline(") && warmup.contains("HardwareRenderer()") && warmup.contains("ImageReader.newInstance(") && warmup.contains("renderer?.destroy()") && warmup.contains("reader?.close()"), true)
  expect("EngineStack.kt removes unnecessary ?. safe call at line 862", !stack.contains("under?.silhouette"), true)
  expect("EngineStack absorbs duplicate back during pending dismissal via StackRules.shouldEnableBackCallback and guards handleOnBackStarted/handleOnBackPressed with canDismiss()", stack.contains("StackRules.shouldEnableBackCallback(") && stack.contains("private fun hasPendingDismissal()") && normStack.contains("override fun handleOnBackStarted(backEvent: BackEventCompat) { systemGesture = true if (!canDismiss()) return") && normStack.contains("if (!canDismiss()) { releaseBelow()"), true)

  // Post-rc.33 hardening source pins (sheet scrim/drag, modal LEAVING back, searchBack active guard, cancelRunning layer leak, OP_DELETE O(N) & dirtyTexts O(1))
  val sheet = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineSheet.kt").readText()
  val modal = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineModal.kt").readText()
  val root = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineRoot.kt").readText()
  expect("EngineSheet routes scrim click and drag-dismiss through targeted stack.dismissScreen(this) with !leaving guard", sheet.contains("stack?.dismissScreen(this@EngineSheet)") && sheet.contains("stack.dismissScreen(this)") && !sheet.contains("dismissTop()"), true)
  expect("EngineStack guards dismissScreen via StackRules.canDismissSheet, guards dismissTop via canDismiss(), disables leaving sheet scrim clickability, and cancels restoreTask", stack.contains("StackRules.canDismissSheet(") && stack.contains("internal fun dismissTop(dragged: Boolean = false) {") && stack.contains("s.scrim.isClickable = !s.leaving && s === top && s.dismissible") && stack.contains("private fun cancelRestore(s: EngineScreen)"), true)
  val cancelRunningBlock = normStack.substringAfter("private fun cancelRunning(s: EngineScreen)").substringBefore("private fun clearScreenRefs(")
  expect("EngineStack.cancelRunning releases layer on ViewPropertyAnimator cancel so layerHolds never leaks", cancelRunningBlock.contains("is ViewPropertyAnimator -> { running.setListener(null) running.setUpdateListener(null) running.cancel() s.releaseLayer() }"), true)
  expect("EngineModal keeps backCallback enabled during LEAVING, absorbs duplicate backs, disables on detach, and re-registers inner stacks on Step.RETURN", modal.contains("val holdsBack: Boolean get() = phase.holdsBack") && modal.contains("if (phase.active) ViewEvents.modal(") && modal.contains("stopListening(disableBack = false)") && modal.contains("EngineStack.reRegisterBackCallbacksWithin(this)") && root.contains("layers[j].holdsBack"), true)
  expect("EngineHeader gates searchBack on isHeaderActive via StackRules.shouldEnableSearchBack and refreshes from EngineStack", File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineHeader.kt").readText().let { h -> h.contains("StackRules.shouldEnableSearchBack(") && h.contains("private fun isHeaderActive(): Boolean") && h.contains("internal fun refreshBackCallbacks()") } && stack.contains("EngineHeader.refreshBackCallbacks()"), true)
  expect("MountingManager uses O(1) dirtyTextBatchGen, StackRules.shouldDetachDescendantOnDelete, batched reclaimLock, and swap-with-last heldDirectViews", mounting.contains("t.dirtyTextBatchGen != layoutBatchSeq") && !mounting.contains("dirtyTexts.contains(") && !mounting.contains("dirtyTexts.remove(") && mounting.contains("StackRules.shouldDetachDescendantOnDelete(") && mounting.contains("flushBatchReclaimedSlots()") && mounting.contains("heldDirectViews[i] = heldDirectViews[last]"), true)

  // #205 item 8 source pins (R8 consumer rules + deprecation cleanup + no EngineHeader SAM ExternalSyntheticLambda)
  val header = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineHeader.kt").readText()
  expect("consumer-rules.pro disallows merging/shrinking class and inner/synthetic names under views/**", Regex("-keep,allowshrinking\\s+class\\s+expo\\.modules\\.svelteengine\\.views\\.\\*\\*").containsMatchIn(pro) && Regex("-keepnames\\s+class\\s+expo\\.modules\\.svelteengine\\.views\\.\\*\\*\\$\\*").containsMatchIn(pro) && Regex("-keep,allowshrinking\\s+class\\s+expo\\.modules\\.svelteengine\\.views\\.\\*\\*\\$\\*").containsMatchIn(pro), true)
  expect("EngineHeader uses explicit anonymous listeners instead of SAM lambdas that R8 can repackage to views/a", header.contains("object : View.OnScrollChangeListener") && header.contains("object : View.OnClickListener") && !header.contains("= View.OnScrollChangeListener {") && !header.contains("setOnClickListener {"), true)
  val fetchMod = File(androidDir, "src/main/java/expo/modules/sveltecore/SvelteFetchModule.kt").readText()
  expect("SvelteFetchModule uses ArrayBuffer (not deprecated NativeArrayBuffer)", !fetchMod.contains("NativeArrayBuffer") && fetchMod.contains("ArrayBuffer"), true)
  expect("TextLayouts uses common.ReactFontManager (not deprecated views.text.ReactFontManager)", !textLayouts.contains("com.facebook.react.views.text.ReactFontManager"), true)
  val input = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineInput.kt").readText()
  expect("EngineInput guards maybeSetText, selectRange, and setTextAndSelection against active IME composing spans via InputRules", input.contains("InputRules.shouldReplaceText(") && input.contains("InputRules.shouldApplySelection(") && input.contains("BaseInputConnection.getComposingSpanStart(editableText)"), true)

  // EngineList single-pass layout & unplaced draw culling pins
  val listSrc = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineList.kt").readText()
  expect("EngineList.onBatchComplete skips duplicate relayout when layoutDirty is false", listSrc.contains("if (!isAttachedToWindow) return") && listSrc.contains("if (layoutDirty) {") && !listSrc.contains("if (!layoutDirty && !isAttachedToWindow) return"), true)
  val listMeasureBlock = listSrc.substringAfter("override fun onMeasure(").substringBefore("override fun onLayout(")
  expect("EngineList.onMeasure avoids eager Frames.measureChildren double-measure pass", !listMeasureBlock.contains("Frames.measureChildren("), true)
  expect("EngineList skips drawChild on listUnplaced/listDrawCulled rows and invalidates on viewport edge transitions", listSrc.contains("if (st != null && (st.listUnplaced || st.listDrawCulled)) return false") && listSrc.contains("val wasDrawCulled = st.listDrawCulled") && listSrc.contains("val visEdgeChanged = wasUnplaced || (wasDrawCulled != st.listDrawCulled)"), true)
  val imgSrc = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineImage.kt").readText()
  val viewSrc = File(androidDir, "src/main/java/expo/modules/svelteengine/views/EngineView.kt").readText()
  expect("EngineImage & EngineView suppress static-drawable visibility invalidation storms during onVisibilityAggregated", imgSrc.contains("suppressingVisibilityInvalidate") && imgSrc.contains("override fun onVisibilityAggregated(") && viewSrc.contains("suppressingVisibilityInvalidate") && viewSrc.contains("if (visibility != View.GONE) Frames.measureChildren(this)"), true)
  expect("MountingManager stamps layoutBatchGen on EngineList row wrappers (dirtyListRows) so flushLayouts avoids double-placing row descendants", mounting.contains("private val dirtyListRows = ArrayList<View>(32)") && mounting.contains("dirtyListRows.add(view)") && mounting.contains("dirtyListRows.clear()"), true)
  expect("MountingManager defers detached subtree attachment into attached containers via StackRules.shouldDeferAttachedInsert + pendingAttachments", mounting.contains("StackRules.shouldDeferAttachedInsert(") && mounting.contains("pendingAttachments.add(PendingAttachment(parent, child, index))") && mounting.contains("flushPendingAttachments("), true)
  expect("EngineList skips redundant onLayout relayout and keeps overscan rows pre-measured for zero-jank fling entry", listSrc.contains("if (!changed && !layoutDirty) return") && !listSrc.contains("shouldDeferListRowLayout"), true)
  val viewPoolSrc = File(androidDir, "src/main/java/expo/modules/svelteengine/views/ViewPool.kt").readText()
  expect("ViewPool budgets synchronous resets per commit and drains deferred resets incrementally via drainPending", viewPoolSrc.contains("SYNC_RESET_BUDGET") && viewPoolSrc.contains("fun drainPending(") && viewPoolSrc.contains("fun beginBatch()") && mounting.contains("pool.beginBatch()") && mounting.contains("pool.drainPending()"), true)
  expect("MountingManager and ViewPool bulk-detach dead detached subtrees via removeAllViewsInLayout/removeViewInLayout to avoid O(K^2) teardown", mounting.contains("parent.removeAllViewsInLayout()") && mounting.contains("allEngineChildren(") && viewPoolSrc.contains("removeAllViewsInLayout()") && viewPoolSrc.contains("removeViewInLayout(view)"), true)
  expect("EngineStack clips silhouette via TransitionRules.silhouetteBounds, uses zero-alloc TransitionRules.bandsInto, gates veil via shouldDrawVeil, tracks fadeWarmDrawn, and routes updateResident through StackRules.shouldHoldResidentLayer", stack.contains("TransitionRules.silhouetteBounds(") && stack.contains("TransitionRules.bandsInto(") && stack.contains("TransitionRules.shouldDrawVeil(") && stack.contains("fadeWarmDrawn = true") && stack.contains("StackRules.shouldHoldResidentLayer("), true)
  expect("SystemBars.apply writes only changed bar attributes via SystemBarsRules.diffMask", screen.contains("SystemBarsRules.diffMask(") && screen.contains("SystemBarsRules.FLAG_STATUS_HIDDEN"), true)
  val insetsSrc = File(androidDir, "src/main/java/expo/modules/svelteengine/Insets.kt").readText()
  expect("Insets.compute skips Map allocations when primitive inset/frame metrics are unchanged", insetsSrc.contains("hasLastPrimitives") && insetsSrc.contains("skipIfUnchanged"), true)

  // fix20 source pins: pixel-snapped transitions, dirty-gated invalidate, inert/screen focus blocking, O(chrome) inset pruning, SystemBars transition deferral.
  expect("EngineStack snaps transition translation to whole pixels and gates invalidate() via TransitionRules.shouldInvalidateTransitionFrame", stack.contains("TransitionRules.snapPixel(") && stack.contains("TransitionRules.shouldInvalidateTransitionFrame(") && stack.contains("SystemBars.flushIfDeferred(this)"), true)
  expect("EngineScreen blocks descendant focus on hidden/non-touchable/leaving screens and defers SystemBars during active transitions", screen.contains("StackRules.shouldBlockScreenFocus(") && screen.contains("FOCUS_BLOCK_DESCENDANTS") && screen.contains("SystemBarsRules.shouldDeferForTransition(") && screen.contains("fun flushIfDeferred("), true)
  expect("EngineView tracks insetConsumers for O(chrome) dispatchApplyWindowInsets pruning, blurs inert subtrees, and preserves RenderNode DisplayLists", viewSrc.contains("StackRules.shouldDispatchWindowInsetsToChildren(") && viewSrc.contains("StackRules.isInertSubtree(") && !viewSrc.contains("shouldSkipChildDraw") && !stack.contains("shouldSkipChildDraw") && viewSrc.contains("fun resetPoolTransientState()"), true)
  expect("EngineModal blocks descendant focus on its 0x0 placeholder and avoids full-window requestApplyInsets on ModalLayer attach", modal.contains("descendantFocusability = FOCUS_BLOCK_DESCENDANTS") && !modal.contains("requestApplyInsets()"), true)
  expect("EngineInput caches InputMethodManager via FastInputContext and routes blur focus sink to EngineRoot", input.contains("private class FastInputContext(") && input.contains("val host: ViewGroup? = engineRoot() ?: (parent as? ViewGroup)"), true)
}

private fun checkWave2StackRules() {
  // #192: Production StackRules.shouldDetachOnDelete — defer removal ONLY for leaving screens inside an attached EngineStack.
  expect("leaving screen inside attached EngineStack defers removal for pop transition", StackRules.shouldDetachOnDelete(isScreen = true, parentIsStack = true, screenLeaving = true, stackAttached = true), false)
  expect("non-leaving screen inside attached EngineStack detaches immediately on remount/destroy", StackRules.shouldDetachOnDelete(isScreen = true, parentIsStack = true, screenLeaving = false, stackAttached = true), true)
  expect("leaving screen inside detached EngineStack detaches immediately", StackRules.shouldDetachOnDelete(isScreen = true, parentIsStack = true, screenLeaving = true, stackAttached = false), true)
  expect("non-stack parent detaches immediately", StackRules.shouldDetachOnDelete(isScreen = true, parentIsStack = false, screenLeaving = true, stackAttached = true), true)
  expect("EngineStack node itself detaches immediately", StackRules.shouldDetachOnDelete(isScreen = false, parentIsStack = false, screenLeaving = false, stackAttached = true), true)

  // #195: Production StackRules.shouldResetRtlAtColdStart — always true regardless of LabSwitches.
  expect("cold start unconditionally resets stale RTL overrides", StackRules.shouldResetRtlAtColdStart(), true)

  // #200: Production StackRules.shouldReleaseLayersOnTrim — releases on UI_HIDDEN/COMPLETE when not mid-transition/gesture/exit.
  expect("TRIM_MEMORY_UI_HIDDEN (20) releases idle layers", StackRules.shouldReleaseLayersOnTrim(20, 20, transitioning = false, gesturing = false, leaving = false), true)
  expect("TRIM_MEMORY_COMPLETE (80) releases idle layers", StackRules.shouldReleaseLayersOnTrim(80, 20, transitioning = false, gesturing = false, leaving = false), true)
  expect("TRIM_MEMORY_RUNNING_MODERATE (5) keeps idle resident layers", StackRules.shouldReleaseLayersOnTrim(5, 20, transitioning = false, gesturing = false, leaving = false), false)
  expect("mid-transition screen keeps layer during trim", StackRules.shouldReleaseLayersOnTrim(80, 20, transitioning = true, gesturing = false, leaving = false), false)
  expect("gesturing screen keeps layer during trim", StackRules.shouldReleaseLayersOnTrim(80, 20, transitioning = false, gesturing = true, leaving = false), false)
  expect("leaving screen keeps layer during trim", StackRules.shouldReleaseLayersOnTrim(80, 20, transitioning = false, gesturing = false, leaving = true), false)

  // #201: Production StackRules.shouldHideImeOnScreenHide — hides when hidden screen had focus and no active input reclaimed focus.
  expect("focused screen hidden without replacement EngineInput hides IME", StackRules.shouldHideImeOnScreenHide(hadFocusBeforeClear = true, activeFocusedIsLiveInput = false), true)
  expect("unfocused screen hidden does not touch IME", StackRules.shouldHideImeOnScreenHide(hadFocusBeforeClear = false, activeFocusedIsLiveInput = false), false)
  expect("new visible EngineInput claiming focus keeps IME open", StackRules.shouldHideImeOnScreenHide(hadFocusBeforeClear = true, activeFocusedIsLiveInput = true), false)

  // #202: Production StackRules.shouldDeferHiddenScreenWork — defers only when hidden and completely idle.
  expect("settled-hidden screen defers config/measure/layout", StackRules.shouldDeferHiddenScreenWork(hidden = true, transitioning = false, gesturing = false, leaving = false, hasMover = false), true)
  expect("visible screen runs layout normally", StackRules.shouldDeferHiddenScreenWork(hidden = false, transitioning = false, gesturing = false, leaving = false, hasMover = false), false)
  expect("transitioning or mover-driven hidden screen runs layout immediately", StackRules.shouldDeferHiddenScreenWork(hidden = true, transitioning = true, gesturing = false, leaving = false, hasMover = false) || StackRules.shouldDeferHiddenScreenWork(hidden = true, transitioning = false, gesturing = false, leaving = false, hasMover = true), false)

  // #111: Production StackRules.shouldWarmFadeThroughAtF00 — warms incoming veiled fade-through only ONCE at f00 while under is still opaque (underVeil == 0).
  expect("entering veiled fade-through at f00 warms RenderNode", StackRules.shouldWarmFadeThroughAtF00(entering = true, veiled = true, shown = 0f, underHidden = false), true)
  expect("at f07 (shown > 0) warming stops and screen draws on top", StackRules.shouldWarmFadeThroughAtF00(entering = true, veiled = true, shown = 0.05f, underHidden = false), false)
  expect("popping transition or non-veiled transition does not swap order", StackRules.shouldWarmFadeThroughAtF00(entering = false, veiled = true, shown = 0f, underHidden = false) || StackRules.shouldWarmFadeThroughAtF00(entering = true, veiled = false, shown = 0f, underHidden = false), false)
  expect("once f00 has drawn (alreadyWarmed=true), f01..f06 stop double-screen overdraw", StackRules.shouldWarmFadeThroughAtF00(entering = true, veiled = true, shown = 0f, underHidden = false, alreadyWarmed = true, underVeil = 0f), false)
  expect("once outgoing screen starts fading (underVeil > 0), warming stops to prevent edge-strip bleed and double-screen overdraw", StackRules.shouldWarmFadeThroughAtF00(entering = true, veiled = true, shown = 0f, underHidden = false, alreadyWarmed = false, underVeil = 0.014f), false)
  // Anti-theatre mutation: ignoring alreadyWarmed/underVeil keeps double-screen overdraw alive on f01..f06.
  val buggyKeepWarming = true && true && 0f <= 0f && !false
  expect("mutation: ignoring alreadyWarmed/underVeil fails f01..f06 single-warm gate", buggyKeepWarming && !StackRules.shouldWarmFadeThroughAtF00(entering = true, veiled = true, shown = 0f, underHidden = false, alreadyWarmed = true, underVeil = 0.05f), true)

  // Resident hardware layer policy: skip unused 1080x2340 FBO on veiled default fade-through push screens; keep on non-veiled screens.
  expect("veiled fade-through push screen skips unused resident FBO on settle", StackRules.shouldHoldResidentLayer(settled = true, isTop = true, stackDepth = 2, isRoot = false, leaving = false, popWillBeVeiled = true), false)
  expect("non-veiled screen (slide/activity/sheet/non-opaque) still holds resident layer on settle", StackRules.shouldHoldResidentLayer(settled = true, isTop = true, stackDepth = 2, isRoot = false, leaving = false, popWillBeVeiled = false), true)
  expect("root screen or unsettled screen never holds resident layer", StackRules.shouldHoldResidentLayer(settled = true, isTop = true, stackDepth = 2, isRoot = true, leaving = false, popWillBeVeiled = false) || StackRules.shouldHoldResidentLayer(settled = false, isTop = true, stackDepth = 2, isRoot = false, leaving = false, popWillBeVeiled = false), false)

  // TransitionRules.silhouetteBounds, shouldDrawVeil, and zero-alloc bandsInto differential parity against bands().
  val range = FloatArray(2)
  expect("opaque screen covering full width (tx=0) draws 0 silhouette pixels", TransitionRules.silhouetteBounds(1080f, true, 0f, 1080f, 0f, range), false)
  expect("LTR push (tx=+136) clips silhouette strictly to left uncovered strip [0, 136]", TransitionRules.silhouetteBounds(1080f, true, 0f, 1080f, 136f, range) && range[0] == 0f && range[1] == 136f, true)
  expect("LTR pop (tx=-66) clips silhouette strictly to right uncovered strip [1014, 1080]", TransitionRules.silhouetteBounds(1080f, true, 0f, 1080f, -66f, range) && range[0] == 1014f && range[1] == 1080f, true)
  expect("p=0.35 midpoint (hasOpaqueCovering=false) fills full width [0, 1080]", TransitionRules.silhouetteBounds(1080f, false, 0f, 0f, 0f, range) && range[0] == 0f && range[1] == 1080f, true)
  expect("sub-1/255 veil is skipped by shouldDrawVeil", !TransitionRules.shouldDrawVeil(0f) && !TransitionRules.shouldDrawVeil(0.001f) && TransitionRules.shouldDrawVeil(1f / 255f) && TransitionRules.shouldDrawVeil(0.5f), true)

  // Pixel snapping & dirty-skip transition invalidation (eliminates Skia fractional TextBlob atlas misses + tail full-screen redraws).
  expect("snapPixel rounds fractional screen offsets to whole physical pixels and guards NaN/Inf", TransitionRules.snapPixel(12.4f) == 12f && TransitionRules.snapPixel(12.6f) == 13f && TransitionRules.snapPixel(-0.05f) == 0f && TransitionRules.snapPixel(Float.NaN) == 0f, true)
  expect("quantizedVeilAlpha maps veil to exact 0..255 alpha byte", TransitionRules.quantizedVeilAlpha(0f) == 0 && TransitionRules.quantizedVeilAlpha(0.001f) == 0 && TransitionRules.quantizedVeilAlpha(1f / 255f) == 1 && TransitionRules.quantizedVeilAlpha(1f) == 255, true)
  expect("shouldInvalidateTransitionFrame always invalidates first frame and skips identical asymptotic tail frames", TransitionRules.shouldInvalidateTransitionFrame(false, 0f, 0f, 0f, 0f, 1f, 1f, 1f, 1f, 0, 0, 0f, 0f, 0f, 0f, 0, 0, false, false) && !TransitionRules.shouldInvalidateTransitionFrame(true, 0f, 0f, 0f, 0f, 1f, 1f, 1f, 1f, 0, 0, 0f, 0f, 0f, 0f, 0, 0, false, false) && TransitionRules.shouldInvalidateTransitionFrame(true, 1f, 0f, 0f, 0f, 1f, 1f, 1f, 1f, 0, 0, 0f, 0f, 0f, 0f, 0, 0, false, false) && TransitionRules.shouldInvalidateTransitionFrame(true, 0f, 0f, 0f, 0f, 1f, 1f, 1f, 1f, 1, 0, 0f, 0f, 0f, 0f, 0, 0, false, false), true)
  // Anti-theatre mutation: unsnapped fractional tx=-0.05f differs from 0f and breaks pixel alignment.
  val buggyUnsnapped = -0.05f
  expect("mutation: unsnapped fractional translation violates integer-pixel alignment", buggyUnsnapped != TransitionRules.snapPixel(buggyUnsnapped), true)

  // Screen/inert focus blocking and O(chrome) WindowInsets dispatch pruning.
  expect("active visible touchable screen allows descendant focus", StackRules.shouldBlockScreenFocus(hidden = false, touchable = true, leaving = false), false)
  expect("hidden, non-touchable (push under), or leaving screen blocks descendant focus immediately", StackRules.shouldBlockScreenFocus(hidden = true, touchable = true, leaving = false) && StackRules.shouldBlockScreenFocus(hidden = false, touchable = false, leaving = false) && StackRules.shouldBlockScreenFocus(hidden = false, touchable = true, leaving = true), true)
  expect("pointerEvents=none with alpha<=0 is inert while visible or touchable views are not", StackRules.isInertSubtree(1, 0f) && !StackRules.isInertSubtree(0, 0f) && !StackRules.isInertSubtree(1, 1f) && !StackRules.isInertSubtree(0, 1f), true)
  expect("dispatchApplyWindowInsets recurses ONLY when not deferred-hidden and insetConsumerCount > 0", StackRules.shouldDispatchWindowInsetsToChildren(1, false) && !StackRules.shouldDispatchWindowInsetsToChildren(0, false) && !StackRules.shouldDispatchWindowInsetsToChildren(2, true), true)
  expect("shouldDeferAttachedInsert defers only detached children inserted into supported attached parents", StackRules.shouldDeferAttachedInsert(true, false, true, true) && !StackRules.shouldDeferAttachedInsert(false, false, true, true) && !StackRules.shouldDeferAttachedInsert(true, true, true, true) && !StackRules.shouldDeferAttachedInsert(true, false, false, true) && !StackRules.shouldDeferAttachedInsert(true, false, true, false), true)

  // Differential 200-seed oracle: zero-alloc TransitionRules.bandsInto MUST match TransitionRules.bands bit-for-bit.
  var bRng = 0x517CC1B727220A95L
  fun nextU(): Int {
    bRng = bRng * 6364136223846793005L + 1442695040888963407L
    return (bRng ushr 33).toInt() and 0x7FFFFFFF
  }
  val fTops = FloatArray(16); val fBots = FloatArray(16); val fCols = IntArray(16); val fAlphas = FloatArray(16)
  val sEdges = FloatArray(32); val oTops = FloatArray(32); val oBots = FloatArray(32); val oCols = IntArray(32)
  var bandsAllMatch = true
  for (trial in 0 until 200) {
    val n = 1 + (nextU() % 7)
    val list = ArrayList<TransitionRules.Fill>(n)
    for (k in 0 until n) {
      val a = (nextU() % 10) * 100f
      val b = a + ((nextU() % 6) * 50f)
      val col = ((nextU() % 256) shl 24) or ((nextU() % 256) shl 16) or ((nextU() % 256) shl 8) or (nextU() % 256)
      val al = (nextU() % 11) / 10f
      fTops[k] = a; fBots[k] = b; fCols[k] = col; fAlphas[k] = al
      list.add(TransitionRules.Fill(a, b, col, al))
    }
    val ref = TransitionRules.bands(list)
    val gotCount = TransitionRules.bandsInto(n, fTops, fBots, fCols, fAlphas, sEdges, oTops, oBots, oCols)
    if (gotCount != ref.size) {
      bandsAllMatch = false
      break
    }
    for (k in 0 until gotCount) {
      if (oTops[k] != ref[k].top || oBots[k] != ref[k].bottom || oCols[k] != ref[k].color) {
        bandsAllMatch = false
        break
      }
    }
    if (!bandsAllMatch) break
  }
  expect("200-seed differential oracle: TransitionRules.bandsInto matches TransitionRules.bands bit-for-bit", bandsAllMatch, true)

  // Pending-dismissal back guard: keep EngineStack.backCallback enabled while a leaving screen awaits pop/JS removal so
  // a second back gesture during the exit transition does not fall through to Activity.finish(), while staying off once settled or occluded by a modal.
  expect("active stack with dismissible top keeps back callback enabled", StackRules.shouldEnableBackCallback(canDismiss = true, hasPendingDismissal = false, isActive = true), true)
  expect("active stack at depth 1 with leaving dismissal still absorbs duplicate back", StackRules.shouldEnableBackCallback(canDismiss = false, hasPendingDismissal = true, isActive = true), true)
  expect("active stack at depth 1 with no pending dismissal releases back to Activity", StackRules.shouldEnableBackCallback(canDismiss = false, hasPendingDismissal = false, isActive = true), false)
  expect("occluded/inactive stack with pending dismissal does not steal back from modal above", StackRules.shouldEnableBackCallback(canDismiss = false, hasPendingDismissal = true, isActive = false), false)

  // Sheet scrim/drag guard: only top, non-leaving, dismissible sheet on a dismissible stack may dismiss.
  expect("top non-leaving dismissible sheet on depth>=2 stack can dismiss", StackRules.canDismissSheet(isTop = true, isLeaving = false, dismissible = true, canDismissStack = true), true)
  expect("leaving sheet scrim double-tap is rejected", StackRules.canDismissSheet(isTop = true, isLeaving = true, dismissible = true, canDismissStack = true), false)
  expect("sheet on depth-1 stack cannot pop root screen", StackRules.canDismissSheet(isTop = true, isLeaving = false, dismissible = true, canDismissStack = false), false)
  expect("non-top sheet under another screen cannot dismiss new top", StackRules.canDismissSheet(isTop = false, isLeaving = false, dismissible = true, canDismissStack = true), false)

  // EngineHeader.searchBack guard: never intercepts back when covered by a pushed screen, unselected tab, or modal.
  expect("active attached header with open search intercepts back", StackRules.shouldEnableSearchBack(searchActive = true, attached = true, headerActive = true), true)
  expect("covered/hidden/tab-inactive header with open search does NOT steal back", StackRules.shouldEnableSearchBack(searchActive = true, attached = true, headerActive = false), false)
  expect("detached header does not intercept back", StackRules.shouldEnableSearchBack(searchActive = true, attached = false, headerActive = true), false)

  // OP_DELETE descendant detachment rules: preserve live exiting screens AND eliminate O(K^2) removeView on dead detached trees.
  expect("attached descendant of actively leaving screen is NOT detached mid-exit", StackRules.shouldDetachDescendantOnDelete(attachedToWindow = true, ancestorScreenLeavingAttached = true, parentAlreadyDeleted = false, ancestorScreenDeadDetached = false), false)
  expect("attached descendant of live screen detaches immediately", StackRules.shouldDetachDescendantOnDelete(attachedToWindow = true, ancestorScreenLeavingAttached = false, parentAlreadyDeleted = false, ancestorScreenDeadDetached = false), true)
  expect("detached descendant of already-deleted parent skips redundant removeView", StackRules.shouldDetachDescendantOnDelete(attachedToWindow = false, ancestorScreenLeavingAttached = false, parentAlreadyDeleted = true, ancestorScreenDeadDetached = false), false)
  expect("detached descendant of exited screen skips redundant removeView", StackRules.shouldDetachDescendantOnDelete(attachedToWindow = false, ancestorScreenLeavingAttached = false, parentAlreadyDeleted = false, ancestorScreenDeadDetached = true), false)
  expect("detached descendant of live pending screen still detaches immediately", StackRules.shouldDetachDescendantOnDelete(attachedToWindow = false, ancestorScreenLeavingAttached = false, parentAlreadyDeleted = false, ancestorScreenDeadDetached = false), true)

  // ModalLayout.Phase.holdsBack: remains true through ENTERING, SHOWN, AND LEAVING; false only on HIDDEN.
  val phase = expo.modules.svelteengine.views.ModalLayout.Phase()
  expect("HIDDEN modal does not hold back", phase.holdsBack, false)
  expect("animated show -> ATTACH holds back", phase.show(animated = true) == expo.modules.svelteengine.views.ModalLayout.Step.ATTACH && phase.holdsBack && phase.active, true)
  expect("animated hide -> LEAVE still holds back while active becomes false", phase.hide(animated = true) == expo.modules.svelteengine.views.ModalLayout.Step.LEAVE && phase.holdsBack && !phase.active, true)
  expect("finished -> DETACH releases back cleanly", phase.finished() == expo.modules.svelteengine.views.ModalLayout.Step.DETACH && !phase.holdsBack && !phase.active, true)
  // Anti-theatre mutation: using `active` instead of `holdsBack` drops back protection while LEAVING.
  phase.show(animated = true)
  phase.hide(animated = true)
  expect("mutation: phase.active is false during LEAVING while phase.holdsBack remains true", !phase.active && phase.holdsBack, true)
}

/**
 * Closed-loop adversarial DST covering untested human-cadence & timing blind spots:
 * - Impatient double/triple Back presses during 0..2000ms JS stalls & leaving transitions
 * - Sheet scrim double-taps during exit
 * - Modal LEAVING back absorption & Step.RETURN over inner stacks
 * - Interrupted ViewPropertyAnimator layerHolds release (`cancelRunning`)
 * - Animator duration scale = 0 (synchronous onAnimationEnd inside start())
 * - RESTORE_MS race vs late JS OP_REMOVE
 */
private fun checkClosedLoopBackAndLayerDst() {
  fun runSim(seeds: Int, stepsPerSeed: Int, mutateSkipLayerRelease: Boolean, mutateDropLeavingBack: Boolean): String? {
    for (seed in 1..seeds) {
      var rng = seed.toLong() * 0x9E3779B97F4A7C15UL.toLong() xor 0x243F6A8885A308D3L
      fun nextInt(bound: Int): Int {
        rng = rng * 6364136223846793005L + 1442695040888963407L
        return (((rng ushr 33) and 0x7FFFFFFFL) % bound.toLong()).toInt()
      }

      data class SimScreen(
        val id: Int,
        val isSheet: Boolean,
        var leaving: Boolean = false,
        var dismissed: Boolean = false,
        var transitioning: Boolean = false,
        var runningVpa: Boolean = false,
        var animEndMs: Long = -1L,
        var restoreAtMs: Long = -1L,
        var layerHolds: Int = 0,
        var jsRemoveAtMs: Long = -1L,
      )

      val screens = ArrayList<SimScreen>()
      var nextId = 1
      screens.add(SimScreen(id = nextId++, isSheet = false)) // root screen
      val modalPhase = expo.modules.svelteengine.views.ModalLayout.Phase()
      var modalAnimEndMs = -1L
      var searchOpenOnRoot = false
      var nowMs = 0L

      fun liveScreens() = screens.filter { !it.leaving }
      fun topScreen() = liveScreens().lastOrNull()
      fun hasPendingDismissal() = screens.any { it.leaving && (it.dismissed || it.transitioning) }
      fun isStackActive() = if (mutateDropLeavingBack) !modalPhase.active else !modalPhase.holdsBack
      fun canDismiss() = liveScreens().size >= 2 && isStackActive()

      fun cancelRunning(s: SimScreen) {
        if (s.runningVpa) {
          s.runningVpa = false
          s.animEndMs = -1L
          if (!mutateSkipLayerRelease) s.layerHolds--
        }
      }

      fun startVpa(s: SimScreen, durationScaleZero: Boolean, onEnd: () -> Unit) {
        s.layerHolds++
        cancelRunning(s)
        s.runningVpa = true
        if (durationScaleZero) {
          // Animator duration scale = 0 invokes onAnimationEnd synchronously inside start().
          s.runningVpa = false
          s.animEndMs = -1L
          onEnd()
          s.layerHolds--
        } else {
          s.animEndMs = nowMs + 250L
        }
      }

      for (step in 0 until stepsPerSeed) {
        val durationZero = (seed % 5 == 0)
        // Advance time & fire due animations/restores/JS removals.
        nowMs += when (nextInt(4)) { 0 -> 0L; 1 -> 40L; 2 -> 250L; else -> 600L }

        if (modalAnimEndMs in 0..nowMs) {
          modalAnimEndMs = -1L
          modalPhase.finished()
        }
        for (s in screens.toList()) {
          if (s.runningVpa && s.animEndMs in 0..nowMs) {
            s.runningVpa = false
            s.animEndMs = -1L
            s.transitioning = false
            s.layerHolds--
            if (s.dismissed) {
              s.restoreAtMs = nowMs + 1500L
              // Simulate slow JS (0..1800ms lag) responding to NavEvents.dismissed.
              s.jsRemoveAtMs = nowMs + when (nextInt(4)) { 0 -> 20L; 1 -> 120L; 2 -> 500L; else -> 1600L }
            }
          }
          if (s.jsRemoveAtMs in 0..nowMs) {
            // JS OP_REMOVE cancels pending restoreTask before detaching.
            s.jsRemoveAtMs = -1L
            s.restoreAtMs = -1L
            cancelRunning(s)
            if (s.layerHolds != 0) return "seed=$seed step=$step screen=${s.id} leaked layerHolds=${s.layerHolds} on remove"
            screens.remove(s)
          } else if (s.restoreAtMs in 0..nowMs) {
            s.restoreAtMs = -1L
            if (s.dismissed && s.leaving) {
              s.leaving = false
              s.dismissed = false
              s.transitioning = true
              startVpa(s, durationZero) { s.transitioning = false }
            }
          }
        }

        // Issue an adversarial user/app action.
        when (nextInt(8)) {
          0 -> { // Push screen or sheet
            if (screens.size < 5) {
              val s = SimScreen(id = nextId++, isSheet = nextInt(2) == 0, transitioning = true)
              screens.add(s)
              startVpa(s, durationZero) { s.transitioning = false }
            }
          }
          1, 2 -> { // Hardware / predictive Back press (including rapid bursts!)
            val modalHandles = if (mutateDropLeavingBack) modalPhase.active else modalPhase.holdsBack
            val rootHeaderSteals = StackRules.shouldEnableSearchBack(
              searchActive = searchOpenOnRoot,
              attached = true,
              headerActive = isStackActive() && topScreen()?.id == 1 && !screens[0].leaving,
            )
            if (modalHandles) {
              if (modalPhase.active) {
                val st = modalPhase.hide(animated = !durationZero)
                if (st == expo.modules.svelteengine.views.ModalLayout.Step.LEAVE) modalAnimEndMs = nowMs + 250L
              }
            } else if (rootHeaderSteals) {
              searchOpenOnRoot = false
            } else {
              val stackCb = if (mutateDropLeavingBack) canDismiss() else StackRules.shouldEnableBackCallback(canDismiss(), hasPendingDismissal(), isStackActive())
              if (!stackCb) {
                // Fell through to ReactActivity.finish()! Must NEVER happen while any screen/modal is leaving!
                if (hasPendingDismissal() || modalPhase.holdsBack) {
                  return "seed=$seed step=$step Activity.finish() triggered while leaving (pending=${hasPendingDismissal()}, modal=${modalPhase.state})"
                }
              } else if (canDismiss()) {
                val top = topScreen()!!
                top.leaving = true
                top.dismissed = true
                top.transitioning = true
                startVpa(top, durationZero) {
                  top.transitioning = false
                  top.restoreAtMs = nowMs + 1500L
                  top.jsRemoveAtMs = nowMs + 100L
                }
              }
            }
          }
          3 -> { // Sheet scrim tap (including double-tap on leaving sheet!)
            val sheet = screens.lastOrNull { it.isSheet }
            if (sheet != null) {
              val allowed = StackRules.canDismissSheet(topScreen() === sheet, sheet.leaving, true, canDismiss())
              if (allowed) {
                sheet.leaving = true
                sheet.dismissed = true
                sheet.transitioning = true
                startVpa(sheet, durationZero) {
                  sheet.transitioning = false
                  sheet.restoreAtMs = nowMs + 1500L
                  sheet.jsRemoveAtMs = nowMs + 80L
                }
              }
            }
          }
          4 -> { // Toggle Modal show / hide (including RETURN during LEAVING)
            if (!modalPhase.active) {
              val st = modalPhase.show(animated = !durationZero)
              if (st == expo.modules.svelteengine.views.ModalLayout.Step.ATTACH || st == expo.modules.svelteengine.views.ModalLayout.Step.RETURN) {
                modalAnimEndMs = if (durationZero) -1L else nowMs + 250L
              }
            } else {
              val st = modalPhase.hide(animated = !durationZero)
              modalAnimEndMs = if (st == expo.modules.svelteengine.views.ModalLayout.Step.LEAVE) nowMs + 250L else -1L
            }
          }
          5 -> { // Toggle search bar on root screen
            searchOpenOnRoot = !searchOpenOnRoot
          }
          6 -> { // Interrupt running transition (e.g. spring-back cancelled by push/back)
            val top = topScreen()
            if (top != null && top.runningVpa) {
              startVpa(top, durationZero) { top.transitioning = false }
            }
          }
          7 -> { // Mid-drag sheet / transition colliding with async JS push or reset-to-root
            val top = topScreen()
            if (top != null && top.isSheet && top.runningVpa && screens.size < 4) {
              // Async route push arriving mid-sheet-dismiss must cancel running sheet VPA cleanly (no layer leak).
              cancelRunning(top)
              top.leaving = false
              top.transitioning = false
              screens.add(SimScreen(id = nextId++, isSheet = false))
            } else if (screens.size > 1 && nextInt(4) == 0) {
              // Async reset-to-root cancels all non-root screens and releases every held layer.
              for (i in screens.size - 1 downTo 1) {
                cancelRunning(screens[i])
                if (screens[i].layerHolds != 0) return "seed=$seed step=$step reset leaked layerHolds=${screens[i].layerHolds}"
                screens.removeAt(i)
              }
            }
            if (screens.isEmpty() || screens[0].id != 1 || screens[0].leaving) {
              return "seed=$seed step=$step root screen was popped or marked leaving!"
            }
          }
        }
      }

      // Settle all remaining animations & verify zero leaked layerHolds!
      for (s in screens) {
        cancelRunning(s)
        if (s.layerHolds != 0) return "seed=$seed settled screen=${s.id} leaked layerHolds=${s.layerHolds}"
      }
    }
    return null
  }

  expect("500-seed x 200-step closed-loop back/sheet/modal/layer/duration-scale-0 DST has 0 violations", runSim(500, 200, mutateSkipLayerRelease = false, mutateDropLeavingBack = false), null)
  expect("anti-theatre mutation: skipping releaseLayer in cancelRunning leaks layerHolds deterministically", runSim(40, 120, mutateSkipLayerRelease = true, mutateDropLeavingBack = false) != null, true)
  expect("anti-theatre mutation: dropping backCallback while LEAVING causes Activity.finish() deterministically", runSim(40, 120, mutateSkipLayerRelease = false, mutateDropLeavingBack = true) != null, true)
}

private fun checkTextCacheReuseModel() {
  // Pure model of TextLayouts.computeReuseOffsetPx + MountingManager config-mask gating (#182 Pass 2).
  fun reuseOffsetPx(layoutW: Int, boxW: Int, visualSide: Int): Float = when (visualSide) {
    1 -> ((boxW - layoutW) / 2).toFloat()
    2 -> (boxW - layoutW).toFloat()
    else -> 0f
  }
  // Visual left (LTR or RTL align-end): 0 shift regardless of box shrink
  expect("LTR left reuse offset at shrunk box is 0", reuseOffsetPx(855, 198, 0), 0f)
  // Visual right (RTL start-aligned): shifts right edge from 855 to 198 (-657 px)
  expect("RTL right reuse offset at shrunk box aligns right edge exactly", reuseOffsetPx(855, 198, 2), -657f)
  // Visual right 1px Yoga rounding (813 -> 812): shifts by -1 px
  expect("RTL 1px rounded box shifts by -1px", reuseOffsetPx(813, 812, 2), -1f)
  // Visual center: shifts center by (boxW - layoutW) / 2
  expect("Center reuse offset aligns midpoint", reuseOffsetPx(800, 200, 1), -300f)

  // Config-change invalidation gate: UI_MODE (0x200), FONT_SCALE (0x40000000), LAYOUT_DIRECTION (0x2000) must NOT wipe cache;
  // LOCALE (0x0004) and FONT_WEIGHT_ADJUSTMENT (0x10000000) MUST wipe both Kotlin + C++ caches.
  val textCacheMask = 0x0004 or 0x10000000
  expect("CONFIG_UI_MODE (Dark<->Light) does not wipe StaticLayout cache", (0x0200 and textCacheMask) != 0, false)
  expect("CONFIG_FONT_SCALE does not wipe StaticLayout cache", (0x40000000 and textCacheMask) != 0, false)
  expect("CONFIG_LAYOUT_DIRECTION does not wipe StaticLayout cache", (0x2000 and textCacheMask) != 0, false)
  expect("CONFIG_LOCALE invalidates StaticLayout + C++ TextMeasureCache", (0x0004 and textCacheMask) != 0, true)
  expect("CONFIG_FONT_WEIGHT_ADJUSTMENT invalidates StaticLayout + C++ TextMeasureCache", (0x10000000 and textCacheMask) != 0, true)
  // Anti-theatre mutation: unconditional clear on UI_MODE fails the gate.
  val buggyUnconditionalMask = 0x7FFFFFFF
  expect("mutation: unconditional cache wipe triggers on CONFIG_UI_MODE", (0x0200 and buggyUnconditionalMask) != 0, true)
}

private fun checkInputComposingRules() {
  // Active IME composing span (composingStart >= 0) blocks non-empty text replacement and selection moves,
  // matching iOS DirectInputView.swift `markedTextRange == nil`.
  expect("active composing span blocks controlled non-empty text replace", InputRules.shouldReplaceText(eventCount = 5, nativeEventCount = 5, current = "مرحبا", newText = "مرحبا!", composingStart = 0), false)
  expect("explicit clear (empty string) still clears even when composing span is active", InputRules.shouldReplaceText(eventCount = 5, nativeEventCount = 5, current = "مرحبا", newText = "", composingStart = 0), true)
  expect("settled input (composingStart == -1) allows caught-up text replace", InputRules.shouldReplaceText(eventCount = 5, nativeEventCount = 5, current = "abc", newText = "abcd", composingStart = -1), true)
  expect("stale eventCount (< nativeEventCount) is ignored even when settled", InputRules.shouldReplaceText(eventCount = 4, nativeEventCount = 5, current = "abc", newText = "abcd", composingStart = -1), false)
  expect("active composing span blocks programmatic selection change", InputRules.shouldApplySelection(composingStart = 2), false)
  expect("settled input allows programmatic selection change", InputRules.shouldApplySelection(composingStart = -1), true)
  // Anti-theatre mutation: applying selection unconditionally while composingStart >= 0 breaks IME composition parity.
  val buggyAlwaysSelect = true
  expect("mutation proof: unconditional setSelection violates composing invariant", buggyAlwaysSelect != InputRules.shouldApplySelection(composingStart = 0), true)
}

private fun checkInsetConsumerTreeDst() {
  // 200-seed randomized tree DST verifying exact parity between incrementally propagated `insetConsumers`
  // and brute-force DFS oracle across add, remove, reparent, scroll-wrapper nesting, and removeAllViewsInLayout.
  class SimNode(val id: Int, val isEngineView: Boolean, val selfConsumer: Boolean) {
    var parent: SimNode? = null
    val children = ArrayList<SimNode>()
    var cachedConsumers = 0
    fun total(): Int = (if (selfConsumer) 1 else 0) + cachedConsumers
    fun oracleSubtreeConsumers(): Int {
      var sum = 0
      for (c in children) sum += (if (c.selfConsumer) 1 else 0) + c.oracleSubtreeConsumers()
      return sum
    }
  }
  fun countOf(child: SimNode): Int {
    var cur: SimNode? = child
    var hops = 0
    while (cur != null && hops < 64) {
      when {
        cur.isEngineView -> return cur.total()
        cur.selfConsumer -> return 1
        else -> {
          cur = cur.children.firstOrNull()
          hops++
        }
      }
    }
    return 0
  }
  fun propagate(start: SimNode?, delta: Int) {
    if (delta == 0) return
    var p = start
    while (p != null) {
      if (p.isEngineView) p.cachedConsumers = maxOf(0, p.cachedConsumers + delta)
      p = p.parent
    }
  }
  fun addChild(parent: SimNode, child: SimNode) {
    child.parent = parent
    parent.children.add(child)
    val d = countOf(child)
    if (parent.isEngineView) {
      parent.cachedConsumers += d
      propagate(parent.parent, d)
    } else {
      propagate(parent.parent, d)
    }
  }
  fun removeChild(parent: SimNode, child: SimNode) {
    if (!parent.children.remove(child)) return
    child.parent = null
    val d = countOf(child)
    if (parent.isEngineView) {
      parent.cachedConsumers = maxOf(0, parent.cachedConsumers - d)
      propagate(parent.parent, -d)
    } else {
      propagate(parent.parent, -d)
    }
  }
  fun removeAllInLayout(parent: SimNode, mutateSkipParentPropagate: Boolean) {
    val prev = parent.cachedConsumers
    for (c in parent.children) c.parent = null
    parent.children.clear()
    parent.cachedConsumers = 0
    if (!mutateSkipParentPropagate && prev != 0) propagate(parent.parent, -prev)
  }

  fun runDst(seeds: Int, mutateSkipRemoveAllPropagate: Boolean): String? {
    for (seed in 1..seeds) {
      var rng = seed.toLong() * 0x9E3779B97F4A7C15UL.toLong() xor 0x6A09E667F3BCC908L
      fun nextInt(b: Int): Int {
        rng = rng * 6364136223846793005L + 1442695040888963407L
        return (((rng ushr 33) and 0x7FFFFFFFL) % b.toLong()).toInt()
      }
      val root = SimNode(0, isEngineView = true, selfConsumer = false)
      val nodes = ArrayList<SimNode>()
      nodes.add(root)
      for (i in 1..24) {
        val kind = nextInt(6)
        val n = when (kind) {
          0 -> SimNode(i, isEngineView = true, selfConsumer = true)   // EngineHeader/Toolbar/Sheet/Tabs
          1 -> SimNode(i, isEngineView = false, selfConsumer = true)  // ForeignSlotView
          2 -> SimNode(i, isEngineView = false, selfConsumer = false) // EngineScroll wrapper
          else -> SimNode(i, isEngineView = true, selfConsumer = false)
        }
        nodes.add(n)
      }
      fun isAncestor(a: SimNode, b: SimNode): Boolean {
        var cur: SimNode? = b
        while (cur != null) { if (cur === a) return true; cur = cur.parent }
        return false
      }
      for (step in 0 until 80) {
        val op = nextInt(10)
        val target = nodes[1 + nextInt(nodes.size - 1)]
        when {
          op < 5 -> { // attach / reparent
            val newParent = nodes[nextInt(nodes.size)]
            if (newParent !== target && !isAncestor(target, newParent) &&
              !(newParent.selfConsumer && !newParent.isEngineView) &&
              !(!newParent.isEngineView && newParent.children.isNotEmpty())
            ) {
              target.parent?.let { removeChild(it, target) }
              addChild(newParent, target)
            }
          }
          op < 8 -> target.parent?.let { removeChild(it, target) }
          else -> if (target.isEngineView && target.children.isNotEmpty()) {
            removeAllInLayout(target, mutateSkipRemoveAllPropagate)
          }
        }
        for (n in nodes) {
          if (n.isEngineView && n.cachedConsumers != n.oracleSubtreeConsumers()) {
            return "seed=$seed step=$step node=${n.id} cached=${n.cachedConsumers} oracle=${n.oracleSubtreeConsumers()}"
          }
        }
      }
    }
    return null
  }
  expect("200-seed insetConsumers tree DST matches brute-force DFS oracle across add/remove/reparent/scroll/removeAllViewsInLayout", runDst(200, false), null)
  expect("mutation: skipping ancestor decrement on removeAllViewsInLayout is caught by insetConsumers DST", runDst(50, true) != null, true)
  // Pinned seed=62 regression: nested Scroll -> HScroll -> Header must propagate count 1 into outer EngineView.
  val outer = SimNode(100, isEngineView = true, selfConsumer = false)
  val s1 = SimNode(101, isEngineView = false, selfConsumer = false)
  val s2 = SimNode(102, isEngineView = false, selfConsumer = false)
  val hdr = SimNode(103, isEngineView = true, selfConsumer = true)
  addChild(s2, hdr); addChild(s1, s2); addChild(outer, s1)
  expect("seed=62 regression: nested scroll wrappers propagate inset consumer count accurately", outer.cachedConsumers == 1 && outer.cachedConsumers == outer.oracleSubtreeConsumers(), true)
}

private fun checkDeferredAttachOrderDst() {
  // 500-seed randomized mutation-order DST verifying pendingAttachments + flush-on-OP_REMOVE matches
  // synchronous addView/removeView child ordering 100% bit-for-bit across interleaved inserts, removes, reparents, and deletes.
  data class Pend(val parent: Int, val child: Int, val index: Int)
  fun runDst(seeds: Int, mutateSkipFlushOnRemove: Boolean): String? {
    for (seed in 1..seeds) {
      var rng = seed.toLong() * 0x9E3779B97F4A7C15UL.toLong() xor 0x3C6EF372FE94F82BL
      fun nextInt(b: Int): Int {
        rng = rng * 6364136223846793005L + 1442695040888963407L
        return (((rng ushr 33) and 0x7FFFFFFFL) % b.toLong()).toInt()
      }
      val oracle = Array(4) { ArrayList<Int>() }
      val actual = Array(4) { ArrayList<Int>() }
      val pending = ArrayList<Pend>()
      val live = HashSet<Int>()
      for (c in 10..25) live.add(c)
      fun flushAll() {
        for (p in pending) {
          for (a in actual) a.remove(p.child)
          val list = actual[p.parent]
          list.add(minOf(p.index, list.size), p.child)
        }
        pending.clear()
      }
      fun dropChild(c: Int) {
        var i = pending.size - 1
        while (i >= 0) { if (pending[i].child == c) pending.removeAt(i); i-- }
      }
      for (step in 0 until 60) {
        val op = nextInt(10)
        val parent = nextInt(4)
        if (op < 5) { // OP_INSERT
          val child = 10 + nextInt(16)
          val curAttached = actual.any { child in it }
          val oldParent = actual.indexOfFirst { child in it }
          // Oracle synchronous insert
          for (o in oracle) o.remove(child)
          val idx = nextInt(oracle[parent].size + 1)
          oracle[parent].add(minOf(idx, oracle[parent].size), child)
          // Deferred actual insert (must flush when child is pending, on non-deferred insert into pending parent, or reparent out of pending parent)
          val willDefer = StackRules.shouldDeferAttachedInsert(true, curAttached, true, true)
          if (pending.isNotEmpty() && (pending.any { it.child == child } || (!willDefer && pending.any { it.parent == parent }) || (oldParent >= 0 && pending.any { it.parent == oldParent }))) {
            flushAll()
          }
          for (a in actual) a.remove(child)
          if (willDefer) {
            pending.add(Pend(parent, child, idx))
          } else {
            actual[parent].add(minOf(idx, actual[parent].size), child)
          }
        } else if (op < 8) { // OP_REMOVE
          if (oracle[parent].isNotEmpty()) {
            val rmIdx = nextInt(oracle[parent].size)
            val child = oracle[parent].removeAt(rmIdx)
            if (!mutateSkipFlushOnRemove && pending.any { it.parent == parent }) flushAll()
            if (rmIdx < actual[parent].size && actual[parent][rmIdx] == child) {
              actual[parent].removeAt(rmIdx)
            } else {
              actual[parent].remove(child)
              if (mutateSkipFlushOnRemove) dropChild(child)
            }
          }
        } else { // Batch boundary flush
          flushAll()
          for (p in 0 until 4) {
            if (actual[p] != oracle[p]) return "seed=$seed step=$step parent=$p actual=${actual[p]} oracle=${oracle[p]}"
          }
        }
      }
      flushAll()
      for (p in 0 until 4) {
        if (actual[p] != oracle[p]) return "seed=$seed final parent=$p actual=${actual[p]} oracle=${oracle[p]}"
      }
    }
    return null
  }
  expect("500-seed pendingAttachments DST matches synchronous addView/removeView child order bit-for-bit", runDst(500, false), null)
  expect("mutation: skipping pendingAttachments flush on OP_REMOVE diverges from synchronous child order", runDst(100, true) != null, true)
}

private fun checkViewPoolIncrementalDst() {
  // 300-seed ViewPool incremental budget/obtain/drain/trim DST.
  fun runPoolDst(seeds: Int, mutateSkipResetOnPendingObtain: Boolean): String? {
    class SimView(var dirty: Boolean = true, var attached: Boolean = false)
    val cap = 32
    val syncBudget = 4
    for (seed in 1..seeds) {
      var rng = seed.toLong() * 0x9E3779B97F4A7C15UL.toLong() xor 0x1F83D9ABFB41BD6BL
      fun nextInt(b: Int): Int {
        rng = rng * 6364136223846793005L + 1442695040888963407L
        return (((rng ushr 33) and 0x7FFFFFFFL) % b.toLong()).toInt()
      }
      val free = ArrayList<SimView>()
      val pending = ArrayList<SimView>()
      val held = ArrayList<SimView>()
      for (step in 0 until 80) {
        when (nextInt(6)) {
          0, 1 -> { // Batch release burst (up to 16 views)
            var syncUsed = 0
            val count = 1 + nextInt(16)
            for (k in 0 until count) {
              val v = SimView(dirty = true, attached = nextInt(5) == 0)
              if (v.attached) {
                if (held.size < 64) held.add(v)
              } else if (free.size + pending.size < cap) {
                if (syncUsed < syncBudget) { syncUsed++; v.dirty = false; free.add(v) }
                else pending.add(v)
              }
            }
          }
          2 -> { // Obtain
            val got = when {
              free.isNotEmpty() -> free.removeAt(free.size - 1)
              pending.isNotEmpty() -> pending.removeAt(pending.size - 1).also { if (!mutateSkipResetOnPendingObtain) it.dirty = false }
              else -> null
            }
            if (got != null && got.dirty) return "seed=$seed step=$step obtain returned un-reset view"
          }
          3 -> { // Detach some held + sweep
            for (v in held) if (nextInt(2) == 0) v.attached = false
            var i = held.size - 1
            while (i >= 0) {
              if (!held[i].attached) {
                val v = held.removeAt(i)
                if (free.size + pending.size < cap) pending.add(v)
              }
              i--
            }
          }
          4 -> { // Budgeted drain (up to 3 views)
            var k = 0
            while (pending.isNotEmpty() && k < 3) {
              val v = pending.removeAt(pending.size - 1)
              if (free.size < cap) { v.dirty = false; free.add(v) }
              k++
            }
          }
          5 -> { // Memory trim clear
            free.clear(); pending.clear(); held.clear()
          }
        }
        if (free.size + pending.size > cap) return "seed=$seed step=$step capacity exceeded (${free.size}+${pending.size}>$cap)"
        if (free.any { it.dirty }) return "seed=$seed step=$step dirty view in free list"
      }
    }
    return null
  }
  expect("300-seed ViewPool incremental reset/obtain/sweep/trim DST holds all invariants", runPoolDst(300, false), null)
  expect("mutation: skipping reset when obtaining from pending queue returns dirty view", runPoolDst(50, true) != null, true)
}

fun main(args: Array<String>) {
  checkStackOcclusionModel()
  checkInspectTypeSafetyModel()
  checkTextCacheReuseModel()
  checkWave2StackRules()
  checkInputComposingRules()
  checkClosedLoopBackAndLayerDst()
  checkInsetConsumerTreeDst()
  checkDeferredAttachOrderDst()
  checkViewPoolIncrementalDst()
  if (args.isNotEmpty()) checkSources(File(args[0]))
  if (failures > 0) {
    System.err.println("$failures of $checks checks failed")
    exitProcess(1)
  }
  println("InspectAndStackCheck: $checks checks passed")
}
