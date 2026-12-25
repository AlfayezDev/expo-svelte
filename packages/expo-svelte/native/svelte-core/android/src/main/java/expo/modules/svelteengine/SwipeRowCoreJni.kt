package expo.modules.svelteengine

import com.facebook.proguard.annotations.DoNotStrip

/**
 * Thin JNI entry points for shared C++20 `core/rules/SwipeRowCore.h` (`SvelteRulesJni.cpp`).
 */
@DoNotStrip
object SwipeRowCoreJni {
  const val MODE_TRAY = 0
  const val MODE_PULL = 1

  const val ROLE_CONTENT = 0
  const val ROLE_LEFT_TRAY = 1
  const val ROLE_RIGHT_TRAY = 2
  const val ROLE_PULL_BADGE = 3

  const val INTERCEPT_WAIT = 0
  const val INTERCEPT_CLAIM = 1
  const val INTERCEPT_REJECT = 2

  const val EVENT_DRAG_START = 0
  const val EVENT_OPEN_LEFT = 1
  const val EVENT_OPEN_RIGHT = 2
  const val EVENT_CLOSED = 3
  const val EVENT_ARM_LEFT = 4
  const val EVENT_ARM_RIGHT = 5
  const val EVENT_DISARM = 6
  const val EVENT_ACTION_LEFT = 7
  const val EVENT_ACTION_RIGHT = 8
  const val EVENT_DRAG_END = 9

  const val SPRING_STIFFNESS = 380f
  const val SPRING_DAMPING = 36f
  const val PULL_SPRING_STIFFNESS = 520f
  const val PULL_SPRING_DAMPING = 38f

  fun shouldResetOnKey(prevKey: String?, nextKey: String?): Boolean =
    prevKey != null && nextKey != null && prevKey != nextKey

  @JvmStatic external fun shouldIntercept(
    dx: Float, dy: Float, touchSlop: Float, failVertical: Float, failOpposite: Float,
    enabled: Boolean, mode: Int, leftWidth: Float, rightWidth: Float, latchedSide: Int, pullDir: Int,
  ): Int

  @JvmStatic external fun dragOffset(
    start: Float, dx: Float, mode: Int, leftWidth: Float, rightWidth: Float,
    maxDrag: Float, pullDir: Int, linearEnd: Float, maxPull: Float, density: Float,
  ): Float

  @JvmStatic external fun updateArmState(
    offset: Float, prevArmed: Int, mode: Int, leftWidth: Float, rightWidth: Float,
    arm: Float, hysteresis: Float, pullDir: Int, pullArm: Float, pullDisarm: Float,
  ): Int

  @JvmStatic external fun resolveRelease(
    offset: Float, velPxPerSec: Float, density: Float, mode: Int, leftWidth: Float, rightWidth: Float,
    armedSide: Int, pullDir: Int, cancelled: Boolean, outInts: IntArray,
  ): Float

  @JvmStatic external fun stepSpring(
    pos: Float, vel: Float, target: Float, dtSec: Float, stiffness: Float, damping: Float, outFloats: FloatArray,
  ): Boolean

  @JvmStatic external fun pullBadgeVisual(
    offset: Float, pullDir: Int, pullArm: Float, maxPull: Float, density: Float,
    reduceMotion: Boolean, armedPopScale: Float, outFloats: FloatArray,
  )

  @JvmStatic external fun trayAlpha(absOffset: Float, trayWidth: Float): Float
  @JvmStatic external fun stepPopScale(current: Float, dtSec: Float): Float

  init {
    System.loadLibrary("svelteengine")
  }
}
