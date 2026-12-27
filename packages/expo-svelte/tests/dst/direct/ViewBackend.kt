package expo.modules.svelteengine.core

/**
 * Pure JVM Kotlin interfaces decoupling `MountingManagerCore` from Android `View`s and Fabric.
 * Zero `android.*` and zero `com.facebook.react.*` imports.
 */

/** Paint and text-dirty fields decoded from one wire record block. */
class CoreDecodedProps {
  var bg: Int = 0
  var hasBg: Boolean = false
  var opacity: Float = 1f
  var hasOpacity: Boolean = false
  var tx: Float = 0f
  var ty: Float = 0f
  var sx: Float = 1f
  var sy: Float = 1f
  var rot: Float = 0f
  var hasTransform: Boolean = false
  var textSeen: Boolean = false
  var blurIntensity: Float = 0f
  var blurTint: String? = null
  var hasBlurConfig: Boolean = false

  fun reset() {
    bg = 0; hasBg = false
    opacity = 1f; hasOpacity = false
    tx = 0f; ty = 0f; sx = 1f; sy = 1f; rot = 0f; hasTransform = false
    textSeen = false
    blurIntensity = 0f; blurTint = null; hasBlurConfig = false
  }
}

/** Fail-closed binary prop-record decoder matching `DirectEngineCore.cpp` and `PropsEncoder.cpp` (`1..144`). */
object CoreWireDecoder {
  /**
   * Decodes [nProps] records starting at [startOffset] into [out].
   * Returns the next offset in [ops], or `-1` on any truncated buffer, OOB string index, or unknown record ID.
   */
  fun decode(
    ops: IntArray,
    startOffset: Int,
    nProps: Int,
    strings: Array<String>,
    out: CoreDecodedProps,
    skipStringBoundsCheck: Boolean = false,
    skipBlurConfig: Boolean = false,
  ): Int {
    out.reset()
    if (nProps < 0 || startOffset < 0) return -1
    var i = startOffset
    val end = ops.size
    val strLen = strings.size

    fun need(n: Int): Boolean = i + n <= end
    fun validStr(idx: Int): Boolean = idx == -1 || skipStringBoundsCheck || (idx in 0 until strLen)

    for (r in 0 until nProps) {
      if (!need(1)) return -1
      when (ops[i++]) {
        1 -> { if (!need(1)) return -1; out.bg = ops[i++]; out.hasBg = true }
        2 -> { if (!need(1)) return -1; out.opacity = Float.fromBits(ops[i++]); out.hasOpacity = true }
        3, 4, 14, 46, 142 -> { if (!need(4)) return -1; i += 4 }
        5, 7, 8, 12, 15, 16, 22, 25, 26, 30, 31, 32, 33, 37, 38, 39, 60, 61, 70, 71, 81, 90, 121, 126 -> {
          if (!need(1)) return -1; i += 1
        }
        6 -> {
          if (!need(5)) return -1
          out.tx = Float.fromBits(ops[i++]); out.ty = Float.fromBits(ops[i++])
          out.sx = Float.fromBits(ops[i++]); out.sy = Float.fromBits(ops[i++])
          out.rot = Float.fromBits(ops[i++]); out.hasTransform = true
        }
        9, 27, 34, 45, 51, 52, 62, 63, 64, 65, 72, 73, 82 -> { if (!need(2)) return -1; i += 2 }
        10, 11, 13, 18 -> {
          if (!need(1)) return -1
          if (!validStr(ops[i++])) return -1
        }
        17 -> {
          if (!need(1)) return -1
          val mask = ops[i++]
          var fields = 0
          if (mask and 1 != 0) fields++
          if (mask and 2 != 0) fields++
          if (mask and 4 != 0) fields++
          val hasText = mask and 8 != 0
          if (!need(fields + if (hasText) 1 else 0)) return -1
          i += fields
          if (hasText) {
            val idx = ops[i++]; if (!validStr(idx)) return -1
          }
        }
        19 -> {
          if (!need(1)) return -1
          val count = ops[i++]
          if (count < 0 || !need(count * 2)) return -1
          for (a in 0 until count) {
            val nIdx = ops[i++]; val lIdx = ops[i++]
            if (!validStr(nIdx) || !validStr(lIdx)) return -1
          }
        }
        20 -> { if (!need(3)) return -1; out.textSeen = true; i += 3 }
        21 -> {
          if (!need(8)) return -1
          val tIdx = ops[i]; val fIdx = ops[i + 5]
          if (!validStr(tIdx) || !validStr(fIdx)) return -1
          out.textSeen = true
          i += 8
        }
        23 -> { if (!need(7)) return -1; out.textSeen = true; i += 7 }
        24 -> { if (!need(9)) return -1; i += 9 }
        35, 100, 128, 141 -> { if (!need(6)) return -1; i += 6 }
        36 -> {
          if (!need(1)) return -1
          val count = ops[i++]; if (count < 0 || !need(count)) return -1
          i += count
        }
        40 -> {
          if (!need(11)) return -1
          if (!validStr(ops[i + 5])) return -1
          i += 11
        }
        41, 48 -> {
          if (!need(2)) return -1
          if (!validStr(ops[i])) return -1
          i += 2
        }
        42, 50 -> {
          if (!need(3)) return -1
          if (!validStr(ops[i])) return -1
          i += 3
        }
        43, 110, 125 -> { if (!need(5)) return -1; i += 5 }
        44, 47, 49 -> { if (!need(3)) return -1; i += 3 }
        80 -> {
          if (!need(4)) return -1
          if (!validStr(ops[i])) return -1
          i += 4
        }
        83 -> {
          if (!need(1)) return -1
          val count = ops[i++]; if (count < 0 || !need(count * 2)) return -1
          for (h in 0 until count) {
            if (!validStr(ops[i++]) || !validStr(ops[i++])) return -1
          }
        }
        84 -> {
          if (!need(5)) return -1
          if (!validStr(ops[i]) || !validStr(ops[i + 1])) return -1
          i += 5
        }
        87 -> { if (!need(7)) return -1; i += 7 }
        88 -> {
          if (!need(3)) return -1
          if (!validStr(ops[i + 2])) return -1
          i += 3
        }
        89 -> {
          if (!need(13)) return -1
          if (!validStr(ops[i + 12])) return -1
          i += 13
        }
        91 -> {
          if (skipBlurConfig) return -1
          if (!need(2)) return -1
          out.blurIntensity = Float.fromBits(ops[i++])
          val tIdx = ops[i++]
          if (!validStr(tIdx)) return -1
          out.blurTint = if (tIdx >= 0) strings[tIdx] else null
          out.hasBlurConfig = true
        }
        92 -> {
          if (!need(2)) return -1
          if (!validStr(ops[i++])) return -1
          val ic = ops[i++]
          if (ic < 0 || !need(ic + 1)) return -1
          i += ic
          val fc = ops[i++]
          if (fc < 0 || !need(fc + 1)) return -1
          i += fc
          val sc = ops[i++]
          if (sc < 0 || !need(sc)) return -1
          for (k in 0 until sc) {
            if (!validStr(ops[i++])) return -1
          }
        }
        93 -> {
          if (!need(1)) return -1
          val ic = ops[i++]
          if (ic < 0 || !need(ic + 1)) return -1
          i += ic
          val fc = ops[i++]
          if (fc < 0 || !need(fc)) return -1
          i += fc
        }
        120 -> {
          if (!need(8)) return -1
          if (!validStr(ops[i + 1]) || !validStr(ops[i + 2]) || !validStr(ops[i + 3])) return -1
          i += 8
        }
        122 -> {
          if (!need(1)) return -1
          val dCount = ops[i++]
          if (dCount < 0 || dCount > 4 || !need(dCount + 4)) return -1
          i += dCount + 4
        }
        123 -> { if (!need(9)) return -1; i += 9 }
        124 -> {
          if (!need(8)) return -1
          if (!validStr(ops[i]) || !validStr(ops[i + 1]) || !validStr(ops[i + 2]) || !validStr(ops[i + 3]) || !validStr(ops[i + 6])) return -1
          i += 8
        }
        127 -> {
          if (!need(3)) return -1
          if (!validStr(ops[i]) || !validStr(ops[i + 1])) return -1
          i += 3
        }
        129 -> {
          if (!need(8)) return -1
          if (!validStr(ops[i]) || !validStr(ops[i + 1]) || !validStr(ops[i + 2]) || !validStr(ops[i + 5])) return -1
          i += 8
        }
        140 -> {
          if (!need(1)) return -1
          val count = ops[i++]; if (count < 0 || !need(count * 6)) return -1
          i += count * 6
        }
        143 -> {
          if (!need(1)) return -1
          val count = ops[i++]; if (count < 0 || !need(count * 5)) return -1
          i += count * 5
        }
        144 -> {
          if (!need(1)) return -1
          val count = ops[i++]
          if (count < 2 || count > 16 || !need(4 + count * 2)) return -1
          i += 4 + count * 2
        }
        else -> return -1
      }
    }
    return i
  }
}

/** View rendering adapter implemented by [SimViewBackend] in pure-JVM DST. */
interface ViewBackend {
  fun createView(slot: Int, tag: Int, kind: Int, props: CoreDecodedProps)
  fun applyProps(slot: Int, kind: Int, props: CoreDecodedProps, isCreate: Boolean)
  fun applyState(slot: Int, kind: Int, props: CoreDecodedProps)
  fun applyVisual(slot: Int, bg: Int?, opacity: Float?, tx: Float?, ty: Float?, sx: Float?, sy: Float?, rot: Float?)
  fun applyLayout(slot: Int, l: Int, t: Int, r: Int, b: Int, padL: Float, padT: Float, padR: Float, padB: Float, gone: Boolean)
  fun insertChild(parentSlot: Int, childSlot: Int, index: Int)
  fun removeChild(parentSlot: Int, childSlot: Int, index: Int)
  fun insertRootChild(surfaceId: Int, childSlot: Int, index: Int)
  fun removeRootChild(surfaceId: Int, childSlot: Int, index: Int)
  fun rebuildText(slot: Int)
  fun onExitingStarted(slot: Int)
  fun destroyView(slot: Int, kind: Int)
  fun onClearTouchTarget(slot: Int)
  fun onFirstMountApplied(surfaceId: Int)
  fun isLeavingScreen(slot: Int): Boolean = false
  fun isAttachedToWindow(slot: Int): Boolean = true
  fun onScreenImmediateDelete(slot: Int) {}
  fun onStackDestroy(slot: Int) {}
}

/** Optional foreign-slot lifecycle observer used by [SimViewBackend] in pure-JVM DST. */
interface NativeSlotHost {
  fun onSlotCreated(slot: Int, tag: Int)
  fun onSlotResized(slot: Int, tag: Int, widthPx: Int, heightPx: Int)
  fun onSlotDropped(slot: Int, tag: Int)
}
