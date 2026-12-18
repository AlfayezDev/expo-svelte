package expo.modules.svelteengine.core

/**
 * Pure JVM Kotlin interfaces decoupling `MountingManagerCore` from Android `View`s and Fabric.
 * Zero `android.*` and zero `com.facebook.react.*` imports.
 */

/** Compact decoded common/paint/meta properties from one wire record block (`Props.decode` pure mirror). */
class CoreDecodedProps {
  var bg: Int = 0
  var hasBg: Boolean = false
  var opacity: Float = 1f
  var hasOpacity: Boolean = false
  val radii = FloatArray(4)
  var hasRadii: Boolean = false
  val borderWidths = FloatArray(4)
  var borderColor: Int = 0
  var hasBorderColor: Boolean = false
  var tx: Float = 0f
  var ty: Float = 0f
  var sx: Float = 1f
  var sy: Float = 1f
  var rot: Float = 0f
  var hasTransform: Boolean = false
  var clipsToBounds: Boolean = false
  var pointerEvents: Int = 0
  var zIndex: Float = 0f
  var elevation: Float = 0f
  var testId: String? = null
  var accessibilityLabel: String? = null
  var textSeen: Boolean = false
  var textContent: String? = null
  var screenActivityState: Int = 2
  var screenPresentation: Int = 0
  var screenSeen: Boolean = false
  var horizontal: Int = 0

  fun reset() {
    bg = 0; hasBg = false
    opacity = 1f; hasOpacity = false
    radii.fill(0f); hasRadii = false
    borderWidths.fill(0f)
    borderColor = 0; hasBorderColor = false
    tx = 0f; ty = 0f; sx = 1f; sy = 1f; rot = 0f; hasTransform = false
    clipsToBounds = false
    pointerEvents = 0
    zIndex = 0f; elevation = 0f
    testId = null
    accessibilityLabel = null
    textSeen = false
    textContent = null
    screenActivityState = 2
    screenPresentation = 0
    screenSeen = false
    horizontal = 0
  }
}

/** Fail-closed binary prop-record decoder matching `DirectEngineCore.cpp` and `PropsEncoder.cpp` (`1..143`). */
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
  ): Int {
    out.reset()
    if (nProps < 0 || startOffset < 0) return -1
    var i = startOffset
    val end = ops.size
    val strLen = strings.size

    fun need(n: Int): Boolean = i + n <= end
    fun readStr(idx: Int): String? {
      if (idx == -1) return null
      if (!skipStringBoundsCheck && (idx < 0 || idx >= strLen)) return null
      return strings[idx]
    }
    fun validStr(idx: Int): Boolean = idx == -1 || skipStringBoundsCheck || (idx in 0 until strLen)

    val textBuilder = StringBuilder()
    var anyTextFrag = false

    for (r in 0 until nProps) {
      if (!need(1)) return -1
      when (val id = ops[i++]) {
        1 -> { if (!need(1)) return -1; out.bg = ops[i++]; out.hasBg = true }
        2 -> { if (!need(1)) return -1; out.opacity = Float.fromBits(ops[i++]); out.hasOpacity = true }
        3 -> {
          if (!need(4)) return -1
          for (k in 0..3) out.radii[k] = Float.fromBits(ops[i++])
          out.hasRadii = true
        }
        4 -> {
          if (!need(4)) return -1
          for (k in 0..3) out.borderWidths[k] = Float.fromBits(ops[i++])
        }
        5 -> { if (!need(1)) return -1; out.borderColor = ops[i++]; out.hasBorderColor = true }
        6 -> {
          if (!need(5)) return -1
          out.tx = Float.fromBits(ops[i++]); out.ty = Float.fromBits(ops[i++])
          out.sx = Float.fromBits(ops[i++]); out.sy = Float.fromBits(ops[i++])
          out.rot = Float.fromBits(ops[i++]); out.hasTransform = true
        }
        7 -> { if (!need(1)) return -1; out.clipsToBounds = ops[i++] != 0 }
        8 -> { if (!need(1)) return -1; out.pointerEvents = ops[i++] }
        9 -> { if (!need(2)) return -1; out.zIndex = Float.fromBits(ops[i++]); out.elevation = Float.fromBits(ops[i++]) }
        10 -> {
          if (!need(1)) return -1
          val idx = ops[i++]; if (!validStr(idx)) return -1
          out.testId = readStr(idx)
        }
        11 -> {
          if (!need(1)) return -1
          val idx = ops[i++]; if (!validStr(idx)) return -1
          out.accessibilityLabel = readStr(idx)
        }
        12, 15, 16, 22, 25, 26, 31, 32, 33, 37, 38, 39, 60, 61, 70, 71, 81, 121, 126 -> {
          if (!need(1)) return -1; i += 1
        }
        13, 18 -> {
          if (!need(1)) return -1
          val idx = ops[i++]; if (!validStr(idx)) return -1
        }
        14, 46, 142 -> { if (!need(4)) return -1; i += 4 }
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
          readStr(tIdx)?.let { textBuilder.append(it); anyTextFrag = true }
          out.textSeen = true
          i += 8
        }
        23 -> { if (!need(7)) return -1; out.textSeen = true; i += 7 }
        24 -> { if (!need(9)) return -1; i += 9 }
        27, 34, 45, 51, 52, 62, 63, 64, 65, 72, 73, 82 -> { if (!need(2)) return -1; i += 2 }
        30 -> { if (!need(1)) return -1; out.horizontal = ops[i++] }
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
        43, 125 -> { if (!need(5)) return -1; i += 5 }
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
        110 -> {
          if (!need(5)) return -1
          out.screenActivityState = ops[i]
          out.screenPresentation = ops[i + 1]
          out.screenSeen = true
          i += 5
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
        else -> return -1
      }
    }
    if (anyTextFrag) out.textContent = textBuilder.toString()
    return i
  }
}

/** Platform view rendering adapter (implemented by AndroidViewBackend in production and SimViewBackend in JVM DST). */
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
}

/** Optional Foreign/Fabric slot host implemented by `@expo-svelte/fabric` (`ForeignViews.kt`) or `SimForeignSlotHost`. */
interface NativeSlotHost {
  fun onSlotCreated(slot: Int, tag: Int)
  fun onSlotResized(slot: Int, tag: Int, widthPx: Int, heightPx: Int)
  fun onSlotDropped(slot: Int, tag: Int)
}
