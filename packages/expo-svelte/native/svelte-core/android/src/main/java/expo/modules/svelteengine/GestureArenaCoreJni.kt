package expo.modules.svelteengine

import com.facebook.proguard.annotations.DoNotStrip

/**
 * Thin JNI entry points for shared C++20 `core/rules/GestureArenaCore.h` (`SvelteRulesJni.cpp`).
 * Unifies Android & iOS at `MAX_GESTURES = 512` with zero per-touch allocations.
 */
@DoNotStrip
object GestureArenaCoreJni {
  const val TYPE_PAN = 1
  const val TYPE_TAP = 2
  const val TYPE_LONG_PRESS = 3
  const val TYPE_PINCH = 4
  const val TYPE_ROTATION = 5

  const val PHASE_ACTIVE = 1
  const val PHASE_UPDATE = 2
  const val PHASE_END = 3
  const val PHASE_CANCEL = 4
  const val PHASE_BEGIN = 5

  const val FLAG_ENABLED = 1 shl 0
  const val FLAG_ONLY_WHEN_SCROLL_TOP = 1 shl 1
  const val FLAG_EMIT_UPDATES = 1 shl 2
  const val FLAG_EDGE_LEFT = 1 shl 3
  const val FLAG_EDGE_RIGHT = 1 shl 4
  const val FLAG_SIMULTANEOUS_WITH_NATIVE = 1 shl 5

  const val PAN_ACTIVATE = 1
  const val PAN_FAIL = 2

  const val ROTATION_ACTIVATION_DEG = 5f

  const val META_INTS = 16
  const val META_FLOATS = 5
  const val PAN_DRIVE_INTS = 4
  const val PAN_DRIVE_FLOATS = 2
  const val PAN_BIT_TX = 1 shl 0
  const val PAN_BIT_TY = 1 shl 1
  const val PAN_BIT_ARM_CHANGED = 1 shl 2

  @JvmStatic external fun create(): Long
  @JvmStatic external fun destroy(handle: Long)
  @JvmStatic external fun applyBatch(handle: Long, ints: IntArray, floats: FloatArray): Int
  @JvmStatic external fun detachTag(handle: Long, tag: Int): Int
  @JvmStatic external fun clear(handle: Long)

  @JvmStatic external fun collectCandidatesForTag(
    handle: Long, tag: Int, pointerCount: Int, localXDp: Float, viewWidthDp: Float,
    scrollAtTop: Boolean, outSpecIds: IntArray, outStart: Int, outCap: Int,
  ): Int

  @JvmStatic external fun needsScrollTopCheck(handle: Long, tag: Int): Boolean
  @JvmStatic external fun getSpecMeta(handle: Long, gestureId: Int, outInts: IntArray, outFloats: FloatArray): Boolean
  @JvmStatic external fun evaluatePanMove(handle: Long, gestureId: Int, dxDp: Float, dyDp: Float): Int

  @JvmStatic external fun applyPanDrive(
    handle: Long, gestureId: Int,
    startTxVal: Float, startTyVal: Float, dxDp: Float, dyDp: Float,
    startDxDp: Float, startDyDp: Float, prevArmed: Int,
    outInts: IntArray, outFloats: FloatArray,
  ): Int

  @JvmStatic external fun isValidTap(dxDp: Float, dyDp: Float, elapsedMs: Long, maxDistDp: Float, maxDurMs: Int): Boolean
  @JvmStatic external fun isValidDoubleTap(firstUpMs: Long, secondDownMs: Long, dxDp: Float, dyDp: Float): Boolean
  @JvmStatic external fun clampPinchScale(startScale: Float, spanRatio: Float, minScale: Float, maxScale: Float): Float

  init {
    System.loadLibrary("svelteengine")
  }
}
