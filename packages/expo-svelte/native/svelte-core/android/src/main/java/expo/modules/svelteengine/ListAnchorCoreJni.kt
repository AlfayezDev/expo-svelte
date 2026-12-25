package expo.modules.svelteengine

import com.facebook.proguard.annotations.DoNotStrip

/**
 * Thin JNI entry points for shared C++20 `core/rules/ListAnchorCore.h` (`SvelteRulesJni.cpp`).
 * Uses pre-allocated flat primitive arrays so scroll/fling frames perform zero JNI object allocations.
 */
@DoNotStrip
object ListAnchorCoreJni {
  const val ROLE_ROW = 0
  const val ROLE_HEADER = 1
  const val ROLE_FOOTER = 2
  const val ROLE_EMPTY = 3

  const val FLAG_HORIZONTAL = 1 shl 0
  const val FLAG_ALIGN_TO_END = 1 shl 1
  const val FLAG_MAINTAIN_VISIBLE = 1 shl 2
  const val FLAG_SHOWS_INDICATOR = 1 shl 3
  const val FLAG_SCROLL_ENABLED = 1 shl 4
  const val FLAG_KEYBOARD_DISMISS = 1 shl 5
  const val FLAG_OVERSCROLL_NEVER = 1 shl 6

  const val EDGE_CLAMP_NONE = 0
  const val EDGE_CLAMP_TOP_MOUNTED = 1
  const val EDGE_CLAMP_BOTTOM_MOUNTED = 2

  const val SUMMARY_INTS = 7
  const val SUMMARY_FLOATS = 3

  /** FNV-1a 64-bit hash matching `ListAnchorCore.h::hashItemKey` bit-for-bit (0 = empty key, zero allocations). */
  fun hashItemKey(key: String?): Long {
    if (key.isNullOrEmpty()) return 0L
    var h = -3750763034362895579L // 0xcbf29ce484222325
    val len = key.length
    var i = 0
    while (i < len) {
      val c = key[i].code
      if (c < 0x80) {
        h = (h xor c.toLong()) * 1099511628211L
      } else if (c < 0x800) {
        h = (h xor (0xC0 or (c ushr 6)).toLong()) * 1099511628211L
        h = (h xor (0x80 or (c and 0x3F)).toLong()) * 1099511628211L
      } else if (c in 0xD800..0xDBFF && i + 1 < len) {
        val lo = key[i + 1].code
        if (lo in 0xDC00..0xDFFF) {
          val cp = 0x10000 + ((c - 0xD800) shl 10) + (lo - 0xDC00)
          h = (h xor (0xF0 or (cp ushr 18)).toLong()) * 1099511628211L
          h = (h xor (0x80 or ((cp ushr 12) and 0x3F)).toLong()) * 1099511628211L
          h = (h xor (0x80 or ((cp ushr 6) and 0x3F)).toLong()) * 1099511628211L
          h = (h xor (0x80 or (cp and 0x3F)).toLong()) * 1099511628211L
          i++
        } else {
          h = (h xor 0xEFL) * 1099511628211L
          h = (h xor 0xBFL) * 1099511628211L
          h = (h xor 0xBDL) * 1099511628211L
        }
      } else {
        h = (h xor (0xE0 or (c ushr 12)).toLong()) * 1099511628211L
        h = (h xor (0x80 or ((c ushr 6) and 0x3F)).toLong()) * 1099511628211L
        h = (h xor (0x80 or (c and 0x3F)).toLong()) * 1099511628211L
      }
      i++
    }
    return if (h == 0L) 1L else h
  }

  @JvmStatic external fun create(): Long
  @JvmStatic external fun destroy(handle: Long)

  @JvmStatic external fun configure(
    handle: Long,
    totalCount: Int,
    estimatedItemPx: Float,
    padStartPx: Float,
    padEndPx: Float,
    overscan: Int,
    alignToEnd: Boolean,
    resetEmpty: Boolean,
    setPinnedToEnd: Boolean,
    pinnedToEnd: Boolean,
    setPendingJump: Boolean,
    pendingJumpIndex: Int,
    pendingJumpAlign: Float,
  )

  @JvmStatic external fun setKeyboardInset(handle: Long, px: Float)
  @JvmStatic external fun setPendingJump(handle: Long, index: Int, align: Float, pinnedToEnd: Boolean)
  @JvmStatic external fun getAnchorIndex(handle: Long): Int

  @JvmStatic external fun layout(
    handle: Long,
    viewportPx: Float,
    scrollDeltaPx: Float,
    velocityPxPerSec: Float,
    density: Float,
    mountedCount: Int,
    mountedInts: IntArray,
    mountedKeyHashes: LongArray,
    mountedSizes: FloatArray,
    outSummaryInts: IntArray,
    outSummaryFloats: FloatArray,
    outPlacedSlots: IntArray,
    outPlacedStarts: FloatArray,
  ): Int

  init {
    System.loadLibrary("svelteengine")
  }
}
