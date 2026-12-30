package expo.modules.svelteengine

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The transitions between two screens of a stack on Android (SPEC.md "Navigation"): what each `animation` of a push screen plays, as one table of
 * [Motion]s that `EngineStack.system` runs. Plain Kotlin, so `src/test/engine.sh` checks it on the host.
 *
 * - `default` ([KIND_DEFAULT]): the movement of the framework's activity transition (`core/res/res/anim/activity_open_enter.xml`, `activity_open_exit.xml`,
 *   `activity_close_enter.xml`, `activity_close_exit.xml` of frameworks/base, the same files the SDK ships in `platforms/android-36/data/res/anim/`): both
 *   screens move 96 dp together over 450 ms on `fast_out_extra_slow_in`. The fade is Material's fade-through (`MaterialSharedAxis`, "slides and fades"; the
 *   predictive back guide's "fade through" whose threshold is 35 %, "At the 35% mark, neither screen is showing"): the screen going away fades out over the
 *   first 35 % of the movement and the one coming fades in over the rest, so the two are never seen together; a pop that takes over a push before the screen on
 *   top has faded in brings the screen below back from where the push left it ([resumedFade]).
 * - `android_activity` ([KIND_ACTIVITY]): the framework's activity transition as it is, which React Navigation's native stack plays by default (react-native-
 *   screens `res/v33/anim-v33/rns_default_*.xml`, with 10 % of the width where Android 16 moves 96 dp): the screen on top fades in over 83 ms from 50 ms (out
 *   over 83 ms from 35 ms on a pop) over the screen below, which stays opaque.
 * - `fade`, `slide_from_right`, `slide_from_left`, `slide_from_bottom`, `fade_from_bottom`: react-native-screens' own (`res/base/anim/rns_fade_in.xml`,
 *   `rns_slide_in_from_right.xml`, `rns_fade_from_bottom.xml`... as `legacy/utils/FragmentTransactionKt.kt` pairs them), so a screen option written for
 *   React Navigation looks the same here. A resource with no interpolator takes Android's default, accelerate-decelerate; `config_mediumAnimTime` is 400 ms.
 *
 * While both screens are see-through (a fade-through, a crossfade) the stack draws the coming screen's surface under them, and a screen that moves less than
 * the whole width is drawn on across the strip it uncovers (the framework's `extend`), so nothing behind the stack shows.
 */
internal object TransitionRules {
  /** How far both screens move in the default and the activity transitions. Android 13 and 14 moved 10 % of the width; 96 dp since. */
  const val SHIFT_DP = 96f
  const val DURATION_MS = 450L
  /** The share of the movement by which the screen going away has faded out and after which the one coming fades in. */
  const val FADE_THROUGH = 0.35f

  /** The screen going away in the default transition (the one below on a push, the one on top on a pop) when [p] of the movement is done. */
  fun fadeOut(p: Float): Float = 1f - (p / FADE_THROUGH).coerceIn(0f, 1f)

  /** A solid fill of a screen's surface ([EngineStack.drawSurface]): from [top] to [bottom] (px), across the part drawn, in [color] (ARGB) at [alpha]. */
  class Fill(val top: Float, val bottom: Float, val color: Int, val alpha: Float)

  /** A band of a surface and the one colour its fills make there. */
  class Band(val top: Float, val bottom: Float, val color: Int)

  /**
   * Zero-allocation band compositor matching [bands] bit-for-bit: writes merged horizontal bands into
   * [outTops]/[outBottoms]/[outColors] and returns the band count. [scratchEdges] must hold at least `2 * fillCount` floats,
   * and output arrays at least `max(0, 2 * fillCount - 1)` elements.
   */
  fun bandsInto(
    fillCount: Int,
    fillTops: FloatArray,
    fillBottoms: FloatArray,
    fillColors: IntArray,
    fillAlphas: FloatArray,
    scratchEdges: FloatArray,
    outTops: FloatArray,
    outBottoms: FloatArray,
    outColors: IntArray,
  ): Int {
    if (fillCount <= 0) return 0
    var edgeCount = 0
    for (i in 0 until fillCount) {
      scratchEdges[edgeCount++] = fillTops[i]
      scratchEdges[edgeCount++] = fillBottoms[i]
    }
    // Insertion sort in place (typical fillCount is 1..4).
    for (i in 1 until edgeCount) {
      val v = scratchEdges[i]
      var j = i - 1
      while (j >= 0 && scratchEdges[j] > v) {
        scratchEdges[j + 1] = scratchEdges[j]
        j--
      }
      scratchEdges[j + 1] = v
    }
    // Deduplicate sorted edges in place.
    var uniqueCount = 1
    for (i in 1 until edgeCount) {
      if (scratchEdges[i] != scratchEdges[uniqueCount - 1]) {
        scratchEdges[uniqueCount++] = scratchEdges[i]
      }
    }
    var outCount = 0
    for (i in 0 until uniqueCount - 1) {
      val y0 = scratchEdges[i]
      val y1 = scratchEdges[i + 1]
      var a = 0f; var r = 0f; var g = 0f; var b = 0f
      for (k in 0 until fillCount) {
        if (fillTops[k] > y0 || fillBottoms[k] < y1) continue
        val c = fillColors[k]
        val sa = (c ushr 24) / 255f * fillAlphas[k].coerceIn(0f, 1f)
        if (sa <= 0f) continue
        r = ((c shr 16) and 0xff) / 255f * sa + r * (1f - sa)
        g = ((c shr 8) and 0xff) / 255f * sa + g * (1f - sa)
        b = (c and 0xff) / 255f * sa + b * (1f - sa)
        a = sa + a * (1f - sa)
      }
      if (a <= 0f) continue
      val ba = (a * 255f + 0.5f).toInt().coerceIn(0, 255)
      val br = ((r / a) * 255f + 0.5f).toInt().coerceIn(0, 255)
      val bg = ((g / a) * 255f + 0.5f).toInt().coerceIn(0, 255)
      val bb = ((b / a) * 255f + 0.5f).toInt().coerceIn(0, 255)
      val color = (ba shl 24) or (br shl 16) or (bg shl 8) or bb
      if (outCount > 0 && outColors[outCount - 1] == color && outBottoms[outCount - 1] == y0) {
        outBottoms[outCount - 1] = y1
      } else {
        outTops[outCount] = y0
        outBottoms[outCount] = y1
        outColors[outCount] = color
        outCount++
      }
    }
    return outCount
  }

  /**
   * Snaps a screen translation offset to whole physical pixels so Skia's integer-aligned `TextBlob` atlas cache,
   * pixel-aligned bitmap blits, and non-AA opaque box fills stay on the fast path throughout transitions instead
   * of regenerating subpixel glyph runs and bilinear-filtering every frame (verified: -3.2 to -5.5 ms GPU/frame on A16).
   */
  fun snapPixel(px: Float): Float = if (px.isFinite()) px.roundToInt().toFloat() else 0f

  /** Quantizes a veil opacity `[0, 1]` to its drawn 8-bit alpha `[0, 255]`. */
  fun quantizedVeilAlpha(veil: Float): Int =
    if (!veil.isFinite() || veil <= 0f) 0 else (veil * 255f + 0.5f).toInt().coerceIn(0, 255)

  /** Whether a veil opacity quantizes to at least 1/255 alpha (`fillEdge` draws nothing when 0). */
  fun shouldDrawVeil(veil: Float): Boolean = quantizedVeilAlpha(veil) > 0

  /**
   * Whether a transition tick produced any visible change worth re-recording/redrawing `EngineStack`:
   * skips redundant full-screen `invalidate()` calls on the asymptotic tail where pixel-snapped offsets,
   * scale, alpha, quantized veil bytes, and warmup state are identical to the previous frame.
   */
  fun shouldInvalidateTransitionFrame(
    hasPrev: Boolean,
    sTx: Float,
    prevSTx: Float,
    sTy: Float,
    prevSTy: Float,
    sScale: Float,
    prevSScale: Float,
    sAlpha: Float,
    prevSAlpha: Float,
    sVeilByte: Int,
    prevSVeilByte: Int,
    underTx: Float,
    prevUnderTx: Float,
    underAlpha: Float,
    prevUnderAlpha: Float,
    underVeilByte: Int,
    prevUnderVeilByte: Int,
    fadeWarmActive: Boolean,
    prevFadeWarmActive: Boolean,
  ): Boolean {
    if (!hasPrev) return true
    return sTx != prevSTx ||
      sTy != prevSTy ||
      sScale != prevSScale ||
      sAlpha != prevSAlpha ||
      sVeilByte != prevSVeilByte ||
      underTx != prevUnderTx ||
      underAlpha != prevUnderAlpha ||
      underVeilByte != prevUnderVeilByte ||
      fadeWarmActive != prevFadeWarmActive
  }

  /**
   * Computes the horizontal interval `[out[0], out[1]]` where `under.silhouette` is actually uncovered and visible.
   * When an opaque full-height active screen (`hasOpaqueCovering`) sits at `[activeLeft + activeTx, activeRight + activeTx]`,
   * only the uncovered edge strip needs to be filled instead of painting a redundant full-screen quad behind it;
   * returns `false` when the opaque screen covers `[0, stackWidth]` completely.
   */
  fun silhouetteBounds(
    stackWidth: Float,
    hasOpaqueCovering: Boolean,
    activeLeft: Float,
    activeRight: Float,
    activeTx: Float,
    out: FloatArray,
  ): Boolean {
    if (stackWidth <= 0f) return false
    if (!hasOpaqueCovering) {
      out[0] = 0f
      out[1] = stackWidth
      return true
    }
    val covL = activeLeft + activeTx
    val covR = activeRight + activeTx
    if (covL <= 0f && covR >= stackWidth) return false
    val x0: Float
    val x1: Float
    if (covL > 0f && covR >= stackWidth) {
      x0 = 0f
      x1 = min(stackWidth, covL)
    } else if (covL <= 0f && covR < stackWidth) {
      x0 = max(0f, covR)
      x1 = stackWidth
    } else {
      x0 = 0f
      x1 = stackWidth
    }
    if (x1 <= x0) return false
    out[0] = x0
    out[1] = x1
    return true
  }

  /**
   * A surface as bands of one colour each: its fills, in the order they are painted (the background, the children, the headers), composited over one
   * another band by band. Drawn so at an opacity, the surface is that much of what its fills make together; each fill drawn at that opacity would let the
   * fills below show through the ones above (the white background of a screen through its dark header, while a fade-through veils it, #111).
   */
  fun bands(fills: List<Fill>): List<Band> {
    val edges = fills.flatMap { listOf(it.top, it.bottom) }.distinct().sorted()
    val out = ArrayList<Band>()
    for (i in 0 until edges.size - 1) {
      val y0 = edges[i]
      val y1 = edges[i + 1]
      // Premultiplied, 0 to 1: each fill over what is under it.
      var a = 0f; var r = 0f; var g = 0f; var b = 0f
      for (f in fills) {
        if (f.top > y0 || f.bottom < y1) continue
        val sa = (f.color ushr 24) / 255f * f.alpha.coerceIn(0f, 1f)
        if (sa <= 0f) continue
        r = ((f.color shr 16) and 0xff) / 255f * sa + r * (1f - sa)
        g = ((f.color shr 8) and 0xff) / 255f * sa + g * (1f - sa)
        b = (f.color and 0xff) / 255f * sa + b * (1f - sa)
        a = sa + a * (1f - sa)
      }
      if (a <= 0f) continue
      fun byte(v: Float) = (v * 255f + 0.5f).toInt().coerceIn(0, 255)
      val color = (byte(a) shl 24) or (byte(r / a) shl 16) or (byte(g / a) shl 8) or byte(b / a)
      val last = out.lastOrNull()
      if (last != null && last.color == color && last.bottom == y0) out[out.size - 1] = Band(last.top, y1, color) else out.add(Band(y0, y1, color))
    }
    return out
  }

  /**
   * The fade of the screen below on a pop: [fade], the table's, unless the pop takes over a push that is less than 35 % done, when the screen on top is [topX] px
   * from its place and the push moves it [shift] px. That push has faded the screen below part of the way out and shows nothing on top yet, so the table's pop
   * would put the screen below at 0 for the first 35 % of the pop and show nothing at all (just the background): it comes back to whole from where the push left
   * it, over those 35 % instead.
   */
  fun resumedFade(fade: Fade, topX: Float, shift: Float): Fade {
    if (!fade.onProgress || shift == 0f) return fade
    val left = fadeOut(1f - (topX / shift).coerceIn(0f, 1f))
    return if (left > 0f) Fade(left, 1f, 0f, FADE_THROUGH, onProgress = true) else fade
  }

  /**
   * Where a screen is, on the axis a predictive back gesture moves it along, at [progress] (0 to 1) of a gesture that took it over from a transition: the gesture's own position
   * [preview] there, plus what is left of [taken], how far from its place the screen was drawn when the gesture began (a push still sliding in, cut short). The preview moves the screen
   * the way the finger goes, to the right or down, so an offset behind it (negative) leaves as the gesture goes on, and one ahead of it (positive) stays: the screen goes on from
   * where it is drawn and never moves against the finger, as it did when the offset left whatever it was (a `slide_from_right` screen cut with more than a fifth of the width left
   * moved left for the whole gesture, a sheet barely in moved up). The preview alone put it where the gesture is, whatever the transition had left: a `slide_from_left` screen
   * half in jumped by half its width at the first step, and a sheet by its whole offset (#121).
   */
  fun takenOver(preview: Float, taken: Float, progress: Float): Float = preview + if (taken < 0f) taken * (1f - progress.coerceIn(0f, 1f)) else taken

  /**
   * An offset on an axis the preview does not move the screen along (the vertical one of a screen that slides in from the bottom, the screen below a push moved aside), or the scale a
   * cancelled gesture was springing back from: it goes to nothing as the gesture goes on, whichever way it points, with no step.
   */
  fun takenAway(taken: Float, progress: Float): Float = taken * (1f - progress.coerceIn(0f, 1f))

  /**
   * The screen below [top] a gesture begins on: the one that is moving with it in a transition ([mover]), or else the one the last gesture left displaced ([carried], a cancel still springing back),
   * when it is still one ([valid]: in the stack and not leaving) and not [top] itself. A stale one (the spring was cancelled by a push, a pop or an edge swipe; the stack was detached) is none: the new
   * top would otherwise be taken for the screen below and moved aside.
   */
  fun <S : Any> belowFor(mover: S?, carried: S?, top: S, valid: (S) -> Boolean): S? = mover ?: carried?.takeIf { it !== top && valid(it) }

  /** The gesture's steps and its commit are for the screen it began on, and only while that is the one in front: JavaScript may pop or push during a gesture, and a step would move another screen. */
  fun <S : Any> stillPreviewing(previewed: S?, top: S?): Boolean = previewed != null && previewed === top

  /** What one step of a gesture does, given the screen in front now ([GestureTarget.onStep]). */
  enum class Step { NONE, MOVE, ABANDON }

  /**
   * What the end of a gesture does ([GestureTarget.onFinish]): dismiss its screen (a commit), bring it back (a cancel), put it back at its rest because it is not in front any more, nothing (the gesture was
   * abandoned when the stack changed, and its end, which the system still sends, applies to nothing), or no gesture at all (a plain back key, which dismisses the top).
   */
  enum class Finish { NONE, DISMISS, SPRING, RESTORE, ABANDONED }

  /**
   * The screen a gesture began on (the system's predictive back, the in-app edge swipe: one of these for each), captured at its start, and what the rest of the gesture does with it. A gesture is for that
   * screen only: when the stack changes in front of it (JavaScript's push, a modal, a sheet that cannot be dismissed, a pop) the gesture is over, its screen goes back to its rest, and the screen in front
   * now is not moved, dismissed or restored by what is left of it (#124, #121). The system still sends the end of an abandoned gesture (its commit or its cancel): that is [Finish.ABANDONED], not a back
   * key, which would dismiss what is in front. Plain Kotlin, so that the interleavings are replayed on the host.
   */
  class GestureTarget<S : Any> {
    var screen: S? = null
      private set
    /** A gesture began and has not ended: its end is still to come, whether or not its screen is. */
    var open = false
      private set

    fun begin(top: S?) { screen = top; open = true }

    /** The gesture is over because the stack changed (or the stack left the window): its screen is let go of, its end is still to come. */
    fun abandon() { screen = null }

    /** The end of the gesture has come (a commit, a cancel, a release): nothing is left of it. */
    fun end() { screen = null; open = false }

    /** A step (a progress of the system's gesture, a move of the finger) with [top] in front: the screen moves, the gesture is over, or there was none. */
    fun onStep(top: S?): Step = when {
      screen == null -> Step.NONE
      stillPreviewing(screen, top) -> Step.MOVE
      else -> Step.ABANDON
    }

    /**
     * The end of the gesture, a commit or a cancel, with [top] in front. [expired]: the gesture was abandoned so long ago that this is not its end but a back key after an end that never came
     * (the system pairs every start with a commit or a cancel; a window that lost focus or a process that was rebuilt may not), and a key is not swallowed for it.
     */
    fun onFinish(top: S?, committed: Boolean, expired: Boolean = false): Finish = when {
      screen == null -> if (open && !expired) Finish.ABANDONED else Finish.NONE
      !stillPreviewing(screen, top) -> Finish.RESTORE
      committed -> Finish.DISMISS
      else -> Finish.SPRING
    }

    /** The stack changed in front (the top is [top] now): a gesture on another screen is over at once, not at its next step. */
    fun onStackChange(top: S?): Boolean = screen != null && screen !== top
  }

  // The kinds of `EngineScreen.transitionKind`: 0 none, 1 a modal fading in alone, 2 a modal from the right, 3 a modal or sheet from the bottom (those four
  // move one screen, `EngineStack.animate`), and the push screens' transitions between two screens below (`EngineStack.system`, [motion]).
  const val KIND_DEFAULT = 4
  const val KIND_ACTIVITY = 5
  const val KIND_FADE = 6
  const val KIND_SLIDE_RIGHT = 7
  const val KIND_SLIDE_LEFT = 8
  const val KIND_SLIDE_BOTTOM = 9
  const val KIND_FADE_FROM_BOTTOM = 10

  /** A transition [motion] plays between two screens. */
  fun paired(kind: Int): Boolean = kind in KIND_DEFAULT..KIND_FADE_FROM_BOTTOM

  // Curves, as the framework's interpolators compute them.
  const val LINEAR = 0
  /** `fast_out_extra_slow_in` ([emphasized]). */
  const val EMPHASIZED = 1
  /** `accelerate_decelerate`, Android's default for an animation that names none: `cos((t + 1) π) / 2 + 0.5`. */
  const val ACCELERATE_DECELERATE = 2
  /** `decelerate_quint`, a `DecelerateInterpolator` of factor 2.5: `1 - (1 - t)^5`. */
  const val DECELERATE_QUINT = 3
  /** `accelerate_quint`, an `AccelerateInterpolator` of factor 2.5: `t^5`. */
  const val ACCELERATE_QUINT = 4

  fun curve(id: Int, t: Float): Float {
    val x = t.coerceIn(0f, 1f)
    return when (id) {
      EMPHASIZED -> emphasized(x)
      ACCELERATE_DECELERATE -> (cos((x + 1f) * PI) / 2.0 + 0.5).toFloat()
      DECELERATE_QUINT -> { val u = 1f - x; 1f - u * u * u * u * u }
      ACCELERATE_QUINT -> x * x * x * x * x
      else -> x
    }
  }

  /**
   * One screen's alpha: [from] to [to] over [length] from [start] on [curve]. In ms of the transition, or in shares of the movement's progress when
   * [onProgress] (the default transition's fade-through follows the movement, as Material's fades do).
   */
  class Fade(val from: Float, val to: Float, val start: Float, val length: Float, val curve: Int = LINEAR, val onProgress: Boolean = false) {
    fun at(ms: Float, progress: Float): Float {
      val x = if (onProgress) progress else ms
      return from + (to - from) * TransitionRules.curve(curve, (x - start) / length)
    }
  }

  // How a motion's distance is given.
  const val DP = 0
  const val WIDTH = 1
  const val HEIGHT = 2

  /**
   * One direction (the push or the pop) of a transition between the screen on top and the full screen below it. The screen on top moves between its place
   * and [amount] [unit]s away (towards [direction]: 1 the right or the bottom, -1 the left), on the X axis or, [vertical], the Y axis, over [durationMs] on
   * [curve]; when [moveUnder], the screen below moves with it, a distance behind ([underX]). [top] and [under] are their fades (null: they stay as they are).
   * [extend]: each moving screen is drawn on across the strip it uncovers (it moves less than the width).
   */
  class Motion(
    val durationMs: Long, val curve: Int, val unit: Int, val amount: Float, val direction: Int, val vertical: Boolean,
    val moveUnder: Boolean, val top: Fade?, val under: Fade?, val extend: Boolean,
    /** The fades take turns ([FADE_THROUGH]): while one screen fades, the other is out of sight, so each fades against the surface the stack draws under both. */
    val fadeThrough: Boolean = false,
  )

  private val defaultPush = Motion(DURATION_MS, EMPHASIZED, DP, SHIFT_DP, 1, false, true,
    Fade(0f, 1f, FADE_THROUGH, 1f - FADE_THROUGH, onProgress = true), Fade(1f, 0f, 0f, FADE_THROUGH, onProgress = true), true, fadeThrough = true)
  private val defaultPop = Motion(DURATION_MS, EMPHASIZED, DP, SHIFT_DP, 1, false, true,
    Fade(1f, 0f, 0f, FADE_THROUGH, onProgress = true), Fade(0f, 1f, FADE_THROUGH, 1f - FADE_THROUGH, onProgress = true), true, fadeThrough = true)
  // activity_open_enter: alpha 0 to 1, startOffset 50, duration 83, linear; activity_close_exit: 1 to 0, startOffset 35, duration 83.
  private val activityPush = Motion(DURATION_MS, EMPHASIZED, DP, SHIFT_DP, 1, false, true, Fade(0f, 1f, 50f, 83f), null, true)
  private val activityPop = Motion(DURATION_MS, EMPHASIZED, DP, SHIFT_DP, 1, false, true, Fade(1f, 0f, 35f, 83f), null, true)
  // Fade-through for KIND_FADE (200 ms): outgoing reaches alpha 0 at 35 % before incoming rises, so the two screens never cross-fade over each other.
  private val fadePush = Motion(200L, LINEAR, DP, 0f, 1, false, false,
    Fade(0f, 1f, FADE_THROUGH, 1f - FADE_THROUGH, onProgress = true),
    Fade(1f, 0f, 0f, FADE_THROUGH, onProgress = true), false, fadeThrough = true)
  private val fadePop = Motion(200L, LINEAR, DP, 0f, 1, false, false,
    Fade(1f, 0f, 0f, FADE_THROUGH, onProgress = true),
    Fade(0f, 1f, FADE_THROUGH, 1f - FADE_THROUGH, onProgress = true), false, fadeThrough = true)
  // rns_slide_in_from_right with rns_slide_out_to_left (a pop: rns_slide_in_from_left with rns_slide_out_to_right): 100 % of the width, config_mediumAnimTime.
  private val slideRight = Motion(400L, ACCELERATE_DECELERATE, WIDTH, 1f, 1, false, true, null, null, false)
  private val slideLeft = Motion(400L, ACCELERATE_DECELERATE, WIDTH, 1f, -1, false, true, null, null, false)
  // rns_slide_in_from_bottom / rns_slide_out_to_bottom, the screen below staying (rns_no_animation_medium).
  private val slideBottom = Motion(400L, ACCELERATE_DECELERATE, HEIGHT, 1f, 1, true, false, null, null, false)
  // rns_fade_from_bottom: translate 8 % up over 350 ms and alpha over 210 ms, both decelerate_quint; rns_fade_to_bottom: translate 8 % down over 250 ms
  // on accelerate_quint, alpha 1 to 0 from 100 ms over 150 ms, linear. The screen below stays (rns_no_animation_350, rns_no_animation_250).
  private val fadeFromBottomPush = Motion(350L, DECELERATE_QUINT, HEIGHT, 0.08f, 1, true, false, Fade(0f, 1f, 0f, 210f, DECELERATE_QUINT), null, false)
  private val fadeFromBottomPop = Motion(250L, ACCELERATE_QUINT, HEIGHT, 0.08f, 1, true, false, Fade(1f, 0f, 100f, 150f), null, false)

  /** What a transition of [kind] plays on a push ([push]) or a pop; null for a kind that moves one screen. */
  fun motion(kind: Int, push: Boolean): Motion? = when (kind) {
    KIND_DEFAULT -> if (push) defaultPush else defaultPop
    KIND_ACTIVITY -> if (push) activityPush else activityPop
    KIND_FADE -> if (push) fadePush else fadePop
    KIND_SLIDE_RIGHT -> slideRight
    KIND_SLIDE_LEFT -> slideLeft
    KIND_SLIDE_BOTTOM -> slideBottom
    KIND_FADE_FROM_BOTTOM -> if (push) fadeFromBottomPush else fadeFromBottomPop
    else -> null
  }

  /**
   * The points of `fast_out_extra_slow_in`'s path, `M 0,0 C 0.05,0 0.133333,0.06 0.166666,0.4 C 0.208333,0.82 0.25,1 1,1`, as x, y pairs: the start, then the
   * two control points and the end of each of its two cubic curves.
   */
  val PATH = floatArrayOf(0f, 0f, 0.05f, 0f, 0.133333f, 0.06f, 0.166666f, 0.4f, 0.208333f, 0.82f, 0.25f, 1f, 1f, 1f)

  /** Where the path's two curves meet. */
  val JOIN_X = PATH[6]

  /** `fast_out_extra_slow_in`: the share of the movement done at [t] of the time. */
  fun emphasized(t: Float): Float {
    if (t <= 0f) return 0f
    if (t >= 1f) return 1f
    val q = PATH
    return if (t < JOIN_X) cubic(t, q[0], q[1], q[2], q[3], q[4], q[5], q[6], q[7])
    else cubic(t, q[6], q[7], q[8], q[9], q[10], q[11], q[12], q[13])
  }

  /** The y of a cubic Bézier at [x]; x grows along both curves of the path, so its parameter is found by bisection. */
  private fun cubic(x: Float, x0: Float, y0: Float, x1: Float, y1: Float, x2: Float, y2: Float, x3: Float, y3: Float): Float {
    var lo = 0f
    var hi = 1f
    repeat(24) {
      val mid = (lo + hi) / 2f
      if (bezier(mid, x0, x1, x2, x3) < x) lo = mid else hi = mid
    }
    return bezier((lo + hi) / 2f, y0, y1, y2, y3)
  }

  private fun bezier(s: Float, p0: Float, p1: Float, p2: Float, p3: Float): Float {
    val u = 1f - s
    return u * u * u * p0 + 3f * u * u * s * p1 + 3f * u * s * s * p2 + s * s * s * p3
  }

  /**
   * Where the screen under the top one is while the top one is [topX] px from its place, the two moving [shift] px (negative: the top screen comes from the
   * left): they stay [shift] apart, so the screen under starts where a push leaves it (a full shift the other way) and is back in place once the top screen
   * has moved a full shift; a push cut short by a pop leaves both part of the way, and the pop goes on from there.
   */
  fun underX(topX: Float, shift: Float): Float = (topX - shift).coerceIn(min(0f, -shift), max(0f, -shift))

  /** The start of the strip a screen laid out from [left] to [right] uncovers when moved by [translation] px: right of it when it moved left, left of it when it moved right. */
  fun stripStart(left: Float, right: Float, translation: Float): Float = if (translation < 0f) right + translation else left

  /** The end of that strip; the same as its start when the screen has not moved. */
  fun stripEnd(left: Float, right: Float, translation: Float): Float = if (translation < 0f) right else left + translation
}
