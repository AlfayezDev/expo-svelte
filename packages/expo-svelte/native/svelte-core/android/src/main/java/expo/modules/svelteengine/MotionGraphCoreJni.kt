package expo.modules.svelteengine

import com.facebook.proguard.annotations.DoNotStrip

/**
 * Thin JNI entry points for shared C++20 `core/rules/MotionGraphCore.h` (`SvelteRulesJni.cpp`).
 * Uses pre-allocated flat `IntArray`/`FloatArray` out-buffers so UI-thread Choreographer, scroll,
 * keyboard, and gesture frames perform zero JNI object allocations.
 */
@DoNotStrip
object MotionGraphCoreJni {
  const val PROP_OPACITY = 1
  const val PROP_TX = 2
  const val PROP_TY = 3
  const val PROP_SX = 4
  const val PROP_SY = 5
  const val PROP_SCALE = 6
  const val PROP_ROT = 7
  const val PROP_BG_COLOR = 8
  const val PROP_BORDER_COLOR = 9
  const val PROP_BORDER_RADIUS = 10
  const val PROP_Z_INDEX = 11
  const val PROP_WIDTH = 12
  const val PROP_HEIGHT = 13
  const val PROP_TOP = 14
  const val PROP_ORIGIN_X = 15
  const val PROP_ORIGIN_Y = 16
  const val PROP_LEFT = 17
  const val PROP_POINTER_EVENTS = 18
  const val PROP_TEXT_COLOR = 19
  const val PROP_CANVAS_SCRUB_X = 20
  const val PROP_CANVAS_PROGRESS = 21

  @JvmStatic external fun create(): Long
  @JvmStatic external fun destroy(handle: Long)

  @JvmStatic external fun applyBatch(
    handle: Long,
    ints: IntArray,
    floats: FloatArray,
    kbHeightDp: Float,
    kbProgress: Float,
    outMeta: IntArray,
    outScrollInts: IntArray,
    outScrollFloats: FloatArray,
    outRemovedScrollVals: IntArray,
    outUnboundTags: IntArray,
  ): Int

  @JvmStatic external fun step(handle: Long, dtSec: Float): Int
  @JvmStatic external fun evaluateGraph(handle: Long)
  @JvmStatic external fun setValue(handle: Long, id: Int, value: Float): Boolean
  @JvmStatic external fun readValue(handle: Long, id: Int): Float
  @JvmStatic external fun onKeyboardFrame(handle: Long, heightDp: Float, progress: Float): Boolean

  @JvmStatic external fun onLayoutChanged(
    handle: Long,
    tag: Int,
    oldL: Float,
    oldT: Float,
    oldW: Float,
    oldH: Float,
    newL: Float,
    newT: Float,
    newW: Float,
    newH: Float,
    curTxPx: Float,
    curTyPx: Float,
    curSx: Float,
    curSy: Float,
    density: Float,
  ): Boolean

  @JvmStatic external fun viewDeleted(handle: Long, tag: Int)
  @JvmStatic external fun clear(handle: Long)
  @JvmStatic external fun hasActiveWork(handle: Long): Boolean
  @JvmStatic external fun setTagVisibility(handle: Long, tag: Int, visibility: Int): Boolean
  @JvmStatic external fun hasFlipArms(handle: Long): Boolean
  @JvmStatic external fun hasTargetBindings(handle: Long, tag: Int): Boolean
  @JvmStatic external fun drainRestoredTags(handle: Long, outTags: IntArray): Int
  @JvmStatic external fun drainDirtyWrites(handle: Long, outInts: IntArray, outFloats: FloatArray): Int
  @JvmStatic external fun collectTagWrites(handle: Long, tag: Int, outInts: IntArray, outFloats: FloatArray): Int
  @JvmStatic external fun drainDirtyTextWrites(handle: Long, outTags: IntArray, outLens: IntArray, outBytes: ByteArray): Int
  @JvmStatic external fun collectTagTextWrites(handle: Long, tag: Int, outLens: IntArray, outBytes: ByteArray): Int
  @JvmStatic external fun drainFinishes(handle: Long, outInts: IntArray, outFloats: FloatArray): Int

  init {
    System.loadLibrary("svelteengine")
  }
}
