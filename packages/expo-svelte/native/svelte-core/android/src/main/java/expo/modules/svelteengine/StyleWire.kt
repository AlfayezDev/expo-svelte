package expo.modules.svelteengine

/**
 * The box style records of a view, decoded (SPEC.md, "Box styles"; written by `StyleWire.h`). Plain Kotlin, no Android types, so the host check
 * (`src/test/run.sh`, `StyleRulesCheck`) runs the production decoder on the bytes the C++ encoder test wrote.
 *
 * Record 140 box shadow (a layer count, then [SHADOW_INTS] ints per layer: offsetX, offsetY, blurRadius, spreadDistance as float bits, the ARGB colour as it came (0 is transparent), inset), 141 border
 * sides (the style, a mask of the sides that have a colour, the colours of left, top, right, bottom), 142 transform origin (a unit and a value per axis; unit 0 not set, 1 px,
 * 2 percent). A record that is absent means the prop is not set.
 */
class StyleRecords {
  /** A record of this group was decoded since the last [reset] (the owner clears only then). */
  var touched = false
  /** Record 140 as it came: [SHADOW_INTS] ints per layer, null when the view has no shadow. */
  var shadows: IntArray? = null
  /** Record 143 as it came: [FILTER_INTS] ints per op, null when the view has no CSS filter. */
  var filters: IntArray? = null
  /** Record 144 payload: [x0, y0, x1, y1] float bits followed by (colorArgb, posBits) per stop, null when absent. */
  var linearGradient: IntArray? = null
  /** Record 141 came: the sides do not all have one colour, or the border is not solid. */
  var hasSides = false
  /** 0 solid, 1 dashed, 2 dotted. */
  var borderStyle = 0
  /** Bit i: side i (left, top, right, bottom) has a colour. */
  var sideMask = 0
  val sideColors = IntArray(4)
  var originXUnit = 0
  var originX = 0f
  var originYUnit = 0
  var originY = 0f

  fun reset() {
    touched = false
    shadows = null
    filters = null
    linearGradient = null
    hasSides = false; borderStyle = 0; sideMask = 0
    sideColors.fill(0)
    originXUnit = 0; originX = 0f; originYUnit = 0; originY = 0f
  }

  /** Nothing set: the view has none of these styles. */
  val isEmpty: Boolean
    get() = shadows == null && filters == null && linearGradient == null && !hasSides && originXUnit == 0 && originYUnit == 0

  fun copyFrom(other: StyleRecords) {
    shadows = other.shadows
    filters = other.filters
    linearGradient = other.linearGradient
    hasSides = other.hasSides; borderStyle = other.borderStyle; sideMask = other.sideMask
    other.sideColors.copyInto(sideColors)
    originXUnit = other.originXUnit; originX = other.originX; originYUnit = other.originYUnit; originY = other.originY
  }

  /** Decodes record [id] whose payload starts at [at]; returns the index after it. */
  fun decode(id: Int, ops: IntArray, at: Int): Int {
    if (at < 0 || at > ops.size) return ops.size
    var i = at
    touched = true
    when (id) {
      BOX_SHADOW -> {
        if (i >= ops.size) return ops.size
        val n = ops[i++]
        if (n < 0 || n.toLong() * SHADOW_INTS.toLong() > (ops.size - i).toLong()) return ops.size
        val span = n * SHADOW_INTS
        shadows = ops.copyOfRange(i, i + span)
        i += span
      }
      BORDER_SIDES -> {
        if (i + 6 > ops.size) return ops.size
        hasSides = true
        borderStyle = ops[i]; sideMask = ops[i + 1]
        for (k in 0..3) sideColors[k] = ops[i + 2 + k]
        i += 6
      }
      TRANSFORM_ORIGIN -> {
        if (i + 4 > ops.size) return ops.size
        originXUnit = ops[i]; originX = Float.fromBits(ops[i + 1])
        originYUnit = ops[i + 2]; originY = Float.fromBits(ops[i + 3])
        i += 4
      }
      FILTER -> {
        if (i >= ops.size) return ops.size
        val n = ops[i++]
        if (n < 0 || n.toLong() * FILTER_INTS.toLong() > (ops.size - i).toLong()) return ops.size
        val span = n * FILTER_INTS
        filters = ops.copyOfRange(i, i + span)
        i += span
      }
      LINEAR_GRADIENT -> {
        if (i >= ops.size) return ops.size
        val n = ops[i++]
        if (n < 2 || n > MAX_GRADIENT_STOPS) return ops.size
        val span = GRADIENT_HEADER_INTS + n * GRADIENT_STOP_INTS
        if (span.toLong() > (ops.size - i).toLong()) return ops.size
        linearGradient = ops.copyOfRange(i, i + span)
        i += span
      }
      else -> throw IllegalStateException("SvelteEngine: unknown style record $id")
    }
    return i
  }

  companion object {
    const val BOX_SHADOW = 140
    const val BORDER_SIDES = 141
    const val TRANSFORM_ORIGIN = 142
    const val FILTER = 143
    const val LINEAR_GRADIENT = 144
    const val SHADOW_INTS = 6
    const val FILTER_INTS = 5
    const val GRADIENT_HEADER_INTS = 4
    const val GRADIENT_STOP_INTS = 2
    const val MAX_GRADIENT_STOPS = 16
    const val FILTER_BLUR = 0
    const val FILTER_BRIGHTNESS = 1
    const val FILTER_CONTRAST = 2
    const val FILTER_GRAYSCALE = 3
    const val FILTER_HUE_ROTATE = 4
    const val FILTER_INVERT = 5
    const val FILTER_OPACITY = 6
    const val FILTER_SATURATE = 7
    const val FILTER_SEPIA = 8
    const val FILTER_DROP_SHADOW = 9
  }
}
