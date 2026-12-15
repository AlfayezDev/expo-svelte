package expo.modules.svelteengine

/**
 * Decoder of the typed visual/animated buffer shared by AnimatedBridge.cpp (Reanimated per-frame prop updates),
 * SvelteEngine.flushVisualBatch (paint-only JS updates bypassing Fabric shadow-node cloning), and
 * SvelteEngine.setInteractiveState (frame-0 UI-thread `active:`/`focus:` visual deltas).
 *
 * Pure Kotlin on purpose: no Android classes, so `AnimatedWireCheck.kt` and `InteractiveVisualRulesCheck.kt`
 * run on a plain JVM against C++ and JS fixtures.
 *
 * Layout (int words, floats as raw bits): `[viewCount]`, then per view `tag, recordCount, records...`, a record being
 * `id, payload...` with the ids and payloads of PropsEncoder.cpp. Lengths are dp (the Kotlin side applies the density).
 */
object AnimatedWire {
  /** Ints in the buffer; AnimatedBridge.h `kBufferInts` and JS `visual-wire.ts` must match. */
  const val BUFFER_INTS = 4096

  const val REC_BACKGROUND = 1
  const val REC_OPACITY = 2
  const val REC_RADIUS = 3
  const val REC_BORDER_COLOR = 5
  const val REC_TRANSFORM = 6
  const val REC_ELEVATION = 9
  const val REC_TEXT_COLOR = 28

  /** Number of payload int words following [id], or -1 for an unknown record id. */
  fun recordSize(id: Int): Int = when (id) {
    REC_BACKGROUND -> 1
    REC_OPACITY -> 1
    REC_RADIUS -> 4
    REC_BORDER_COLOR -> 1
    REC_TRANSFORM -> 5
    REC_ELEVATION -> 2
    REC_TEXT_COLOR -> 1
    else -> -1
  }

  /** Receives one view's decoded records; primitives only so a frame allocates nothing. */
  interface Target {
    fun opacity(value: Float)

    fun background(color: Int)

    /** dp, one per corner. */
    fun radius(topLeft: Float, topRight: Float, bottomRight: Float, bottomLeft: Float)

    /** Uniform ARGB border colour. */
    fun borderColor(color: Int)

    /** Translation in dp, scales, rotation in degrees about the view centre. */
    fun transform(tx: Float, ty: Float, sx: Float, sy: Float, rotation: Float)

    /** zIndex and elevation (dp); NaN means that one is not part of the write. */
    fun stacking(zIndex: Float, elevation: Float)

    /** ARGB text colour for EngineText fragments or EngineInput. */
    fun textColor(color: Int)
  }

  /**
   * Decodes the [count] records starting at [at] (bounded by [limit]) into [target]; returns the index after the last
   * record, or -1 for an unknown record id or a truncated/out-of-bounds buffer.
   */
  fun decodeRecords(ints: IntArray, at: Int, count: Int, target: Target, limit: Int = ints.size): Int {
    if (at < 0 || count < 0 || limit < 0 || limit > ints.size) return -1
    var i = at
    for (r in 0 until count) {
      if (i >= limit) return -1
      val id = ints[i++]
      val size = recordSize(id)
      if (size < 0 || i + size > limit) return -1
      when (id) {
        REC_BACKGROUND -> target.background(ints[i++])
        REC_OPACITY -> target.opacity(Float.fromBits(ints[i++]))
        REC_RADIUS -> {
          target.radius(Float.fromBits(ints[i]), Float.fromBits(ints[i + 1]), Float.fromBits(ints[i + 2]), Float.fromBits(ints[i + 3]))
          i += 4
        }
        REC_BORDER_COLOR -> target.borderColor(ints[i++])
        REC_TRANSFORM -> {
          target.transform(
            Float.fromBits(ints[i]), Float.fromBits(ints[i + 1]), Float.fromBits(ints[i + 2]),
            Float.fromBits(ints[i + 3]), Float.fromBits(ints[i + 4]),
          )
          i += 5
        }
        REC_ELEVATION -> {
          target.stacking(Float.fromBits(ints[i]), Float.fromBits(ints[i + 1]))
          i += 2
        }
        REC_TEXT_COLOR -> target.textColor(ints[i++])
        else -> return -1
      }
    }
    return i
  }
}
