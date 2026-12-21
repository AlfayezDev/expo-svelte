package expo.modules.svelteengine

import com.facebook.jni.HybridData
import com.facebook.proguard.annotations.DoNotStrip

/** fbjni hybrid holder for the Direct Svelte Engine C++20 core (zero Fabric). */
@DoNotStrip
class SvelteEngineNative(mountingManager: MountingManager) {
  @DoNotStrip
  @Suppress("unused")
  private val mHybridData: HybridData = initHybrid(mountingManager)

  private external fun initHybrid(mountingManager: MountingManager): HybridData

  /** Installs Direct Svelte Engine Core (`globalThis.__svelteDirectEngine`) onto Hermes's JSI runtime (JS thread). */
  external fun installDirect(jsContextPtr: Long)

  /** Attaches Direct Engine UI-thread Reanimated hooks if present via `dlsym`. */
  external fun reanimatedLoaded()

  /** Dispatches a Direct Engine entering/layout worklet synchronously on Reanimated's UI worklet runtime. */
  external fun dispatchDirectLayoutAnim(
    tag: Int,
    isEntering: Boolean,
    curX: Float,
    curY: Float,
    curW: Float,
    curH: Float,
    targetX: Float,
    targetY: Float,
    targetW: Float,
    targetH: Float,
    winW: Float,
    winH: Float,
  )

  /**
   * All active pointers of one gesture; per-pointer arrays are read up to [count]. type: 0 start, 1 move, 2 end,
   * 3 cancel. [changedIndex] is the pressed/lifted pointer for start/end (-1 otherwise). [targets] are the tags fixed
   * at DOWN. Coordinates in points; page = root, local = target view.
   */
  external fun dispatchTouch(
    surfaceId: Int,
    type: Int,
    changedIndex: Int,
    count: Int,
    targets: IntArray,
    identifiers: IntArray,
    pageX: FloatArray,
    pageY: FloatArray,
    localX: FloatArray,
    localY: FloatArray,
    timestampMs: Double,
  )

  /** kind: 0 scroll, 1 beginDrag, 2 endDrag, 3 momentumBegin, 4 momentumEnd. Values in points; velocity in points/ms (end drag only). */
  external fun dispatchScroll(
    tag: Int,
    kind: Int,
    offsetX: Float,
    offsetY: Float,
    contentW: Float,
    contentH: Float,
    containerW: Float,
    containerH: Float,
    velocityX: Float,
    velocityY: Float,
  )

  /** Leaf-locked scroll offset update (points) into DirectEngineCore for `getBoundingClientRect`. */
  external fun updateScrollState(tag: Int, offsetX: Float, offsetY: Float)

  /** An accessibility service's click on a clickable node (see A11y): the node emits `click`. */
  external fun dispatchClick(tag: Int)

  /** Direct surface config update (dimensions, density, fontScale, RTL) routed through `DirectEventRing`. */
  external fun dispatchSurfaceConfig(
    surfaceId: Int,
    widthDp: Float,
    heightDp: Float,
    density: Float,
    fontScale: Float,
    rtl: Boolean,
  )

  /** Direct `EngineSwipeRow` discrete lifecycle/action event (`SwipeRowRules.EVENT_*`). */
  external fun dispatchSwipeEvent(tag: Int, eventCode: Int, side: Int)

  /** Coalesced Direct `EngineList` requested-window & viewport update. */
  external fun dispatchListRange(
    tag: Int,
    reqStart: Int,
    reqEnd: Int,
    firstVisible: Int,
    lastVisible: Int,
    scrollOffsetDp: Float,
    contentExtentDp: Float,
    viewportDp: Float,
    velocityDpPerSec: Float,
    isAtEnd: Boolean,
    totalCount: Int,
  )

  /** Leaf-locked batch update of `EngineList` mounted child viewport offsets (dp) for `getBoundingClientRect`. */
  external fun updateListItemOffsets(count: Int, tags: IntArray, xDp: FloatArray, yDp: FloatArray)

  /** Direct `MotionGraph` discrete completion callback (`DirectEventKind::MotionFinish`). */
  external fun dispatchMotionFinish(motionId: Int, seq: Int, finished: Boolean, value: Float)

  /** Direct `EngineGestureHost` discrete/coalescable gesture callback (`GestureEvent` / `GestureUpdate`). */
  external fun dispatchGestureEvent(
    tag: Int,
    gestureId: Int,
    phase: Int,
    stateFlags: Int,
    tx: Float,
    ty: Float,
    vx: Float,
    vy: Float,
    localX: Float,
    localY: Float,
    scale: Float,
    absY: Float,
  )

  companion object {
    init {
      System.loadLibrary("svelteengine")
    }
  }
}
