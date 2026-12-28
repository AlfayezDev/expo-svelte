package expo.modules.svelteengine

/**
 * What a header and a sheet decide from measurements that may not be there yet: `src/test/run.sh` runs it on a plain JVM.
 *
 * The first layout of a screen runs detached (`MountingManager.flushScreens` places the screen's whole subtree before the stack attaches it), where the
 * window reports no insets and the stack around a sheet may have no size yet. What was worked out then is wrong until a later layout works it out again,
 * and a later layout that finds the view's own frame unchanged does not run `onLayout`'s `changed` branch: a header and a sheet kept what they drew detached
 * (a screen pushed onto a stack, and the first screen of the app's stack when a launch link is opened before the `<Router>` mounts).
 */
object ChromeRules {
  /**
   * The status bar inset a header takes from the window: [reported] (null while the window has none), except inside a sheet ([inSheet]). A sheet is moved
   * by its translation, not by its layout position, and its box is taller than the stack (so it starts above the stack's top): the position says nothing
   * about what the status bar covers (about 100 px too much for a sheet that rests at its lower detent), so the header keeps the padding its screen gave it.
   */
  fun headerInset(inSheet: Boolean, reported: Int?): Int? = if (inSheet) null else reported

  /** Whether a header that laid out with the inset [used] (negative: the window had reported none) is out of date now that the window says [now] (null: still none). */
  fun insetStale(used: Int, now: Int?): Boolean = now != null && now != used

  /**
   * Whether a layout puts a sheet at its [rest] again. Not while something else holds its translation ([busy]: the user's drag and the settle after it, a transition
   * of the stack, the animation that cancels a back gesture, a gesture of the stack): the translation is theirs and is not the rest. Otherwise when its own
   * frame [changed], or when it is not at the rest the layout works out now: [at] is where the sheet is (its translation), however it got there, so a rest that
   * the sheet was put at by a settle is not mistaken for a stale one, and one that moved (the stack got its size, the window reported the status bar) is applied.
   */
  fun sheetMoves(at: Float, rest: Float, changed: Boolean, busy: Boolean): Boolean = !busy && (changed || at != rest)

  /**
   * Where a sheet's settle is at [fraction] (0 to 1, after its curve) of its way from [from] to the place of the detent it goes to, [to], which is read at each frame and not once when the
   * settle starts: a layout during the settle (a split-screen window resized, a status bar that came) moves every detent, and the settle that had written its first target at its end left
   * the sheet there, short of or past the detent it reported, until a later layout moved it (#118).
   */
  fun settleAt(from: Float, to: Float, fraction: Float): Float = from + (to - from) * fraction

  /**
   * Expands an interactive control's rect `[l, t, r, b]` inside a toolbar center slot to at least `minPx x minPx`
   * (48x48 dp on Android), clamped strictly inside the toolbar row `[barL, barT, barR, barB]` so visual geometry is
   * untouched and the target never leaks into content above the toolbar. When horizontally short (`r - l < minPx`),
   * expands away from adjacent interactive siblings first so side-by-side segmented buttons do not overlap.
   */
  fun expandToolbarTarget(
    l: Int,
    t: Int,
    r: Int,
    b: Int,
    barL: Int,
    barT: Int,
    barR: Int,
    barB: Int,
    minPx: Int,
    hasLeftSibling: Boolean,
    hasRightSibling: Boolean,
    out: IntArray,
  ) {
    require(out.size >= 4) { "out must have length >= 4" }
    var nl = l
    var nt = t
    var nr = r
    var nb = b

    val h = nb - nt
    if (minPx > 0 && h in 1 until minPx) {
      val deficit = minPx - h
      val topAdd = deficit / 2
      val botAdd = deficit - topAdd
      nt -= topAdd
      nb += botAdd
      if (nt < barT) {
        val shift = barT - nt
        nt = barT
        nb = kotlin.math.min(barB, nb + shift)
      }
      if (nb > barB) {
        val shift = nb - barB
        nb = barB
        nt = kotlin.math.max(barT, nt - shift)
      }
    }

    val w = nr - nl
    if (minPx > 0 && w in 1 until minPx) {
      val deficit = minPx - w
      if (!hasLeftSibling && hasRightSibling) {
        // Leftmost segment: grow outward to the left first so it does not overlap its right neighbor.
        val leftGrow = kotlin.math.min(deficit, kotlin.math.max(0, nl - barL))
        nl -= leftGrow
        val rem = deficit - leftGrow
        if (rem > 0) nr = kotlin.math.min(barR, nr + rem)
      } else if (hasLeftSibling && !hasRightSibling) {
        // Rightmost segment: grow outward to the right first so it does not overlap its left neighbor.
        val rightGrow = kotlin.math.min(deficit, kotlin.math.max(0, barR - nr))
        nr += rightGrow
        val rem = deficit - rightGrow
        if (rem > 0) nl = kotlin.math.max(barL, nl - rem)
      } else {
        val leftAdd = deficit / 2
        val rightAdd = deficit - leftAdd
        nl -= leftAdd
        nr += rightAdd
        if (nl < barL) {
          val shift = barL - nl
          nl = barL
          nr = kotlin.math.min(barR, nr + shift)
        }
        if (nr > barR) {
          val shift = nr - barR
          nr = barR
          nl = kotlin.math.max(barL, nl - shift)
        }
      }
    }

    out[0] = nl
    out[1] = nt
    out[2] = nr
    out[3] = nb
  }

  /**
   * Physical safe horizontal span `[safeLeft, safeRight]` inside a header of width [width]. Physical [leftInset] and
   * [rightInset] (system bars / display cutout) are never RTL-swapped because camera cutouts and landscape nav bars
   * stay on their physical side of the display regardless of text direction (#204).
   */
  fun headerSafeSpan(width: Int, leftInset: Int, rightInset: Int, out: IntArray) {
    val maxW = kotlin.math.max(0, width)
    val l = kotlin.math.max(0, leftInset).coerceAtMost(maxW)
    val r = kotlin.math.max(l, maxW - kotlin.math.max(0, rightInset))
    out[0] = l
    out[1] = r
  }

  fun headerBackX(safeLeft: Int, safeRight: Int, iconPx: Int, rtl: Boolean): Int =
    if (rtl) safeRight - iconPx else safeLeft

  fun headerSearchX(safeLeft: Int, safeRight: Int, iconPx: Int, rtl: Boolean): Int =
    if (rtl) safeLeft else safeRight - iconPx

  fun headerSlotX(
    slot: Int,
    safeLeft: Int,
    safeRight: Int,
    slotW: Int,
    reserved: Int,
    leftW: Int,
    searchW: Int,
    rtl: Boolean,
  ): Int = when (slot) {
    0 -> if (rtl) safeRight - slotW else safeLeft
    2 -> if (rtl) safeLeft + searchW else safeRight - slotW - searchW
    else -> if (rtl) safeRight - reserved - leftW - slotW else safeLeft + reserved + leftW
  }

  fun headerTitleSpan(safeLeft: Int, safeRight: Int, start: Int, end: Int, rtl: Boolean, out: IntArray) {
    val x0 = if (rtl) safeLeft + end else safeLeft + start
    val x1 = if (rtl) safeRight - start else safeRight - end
    out[0] = x0
    out[1] = kotlin.math.max(0, x1 - x0)
  }

  fun headerLargeSpan(safeLeft: Int, safeRight: Int, pad: Int, out: IntArray) {
    out[0] = safeLeft + pad
    out[1] = kotlin.math.max(0, (safeRight - safeLeft) - 2 * pad)
  }

  /**
   * Primary ink colour for header title and subtitle text: matches iOS `UINavigationBar` where `tint` colours
   * interactive controls (back arrow / bar buttons) while titles keep readable surface ink. When an opaque custom
   * [background] is set, selects light or dark ink from perceived luminance so branded bars stay legible in both modes.
   */
  fun headerTitleColor(dark: Boolean, hasBackground: Boolean, background: Int): Int {
    val onLight = 0xFF1C1B1F.toInt()
    val onDark = 0xFFE6E1E5.toInt()
    if (hasBackground) {
      val alpha = (background ushr 24) and 0xFF
      if (alpha >= 128) {
        val r = (background ushr 16) and 0xFF
        val g = (background ushr 8) and 0xFF
        val b = background and 0xFF
        val luma = (299 * r + 587 * g + 114 * b) / 1000
        return if (luma < 128) onDark else onLight
      }
    }
    return if (dark) onDark else onLight
  }
}
