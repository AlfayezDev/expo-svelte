package expo.modules.svelteengine

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Pure deterministic anchor-based virtualized list layout & physics rules for
 * [expo.modules.svelteengine.views.EngineList].
 *
 * Native `(anchorKey, anchorOffsetPx)` layout manager:
 *   1. Lays out mounted rows edge-to-edge around the anchor using their exact Yoga heights.
 *   2. Preserves `anchorKey` and `anchorOffsetPx` across prepends above the viewport (0px jump).
 *   3. `alignToEnd` chat mode stacks bottom-up from `viewportPx - padEndPx - keyboardInsetPx`, clamping to top
 *      when total content is shorter than the viewport.
 *   4. Mounted-edge clamping prevents blank frames on fast flings while preserving `OverScroller`
 *      velocity until JS commits the next requested window.
 *
 * Zero Android imports so `ListAnchorRulesCheck.kt` runs a 5,000-step adversarial DST on the host JVM.
 */
object ListAnchorRules {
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

  const val PIN_END_TOLERANCE_DP = 40f

  data class MountedItem(
    val slotIndex: Int,
    val role: Int,
    val itemIndex: Int,
    val itemKey: String,
    val sizePx: Int,
  )

  data class PlacedItem(
    val slotIndex: Int,
    val startPx: Int,
    val endPx: Int,
  )

  class AnchorState {
    var totalCount = 0
    var estimatedItemPx = 96
    var padStartPx = 0
    var padEndPx = 0
    var keyboardInsetPx = 0
    var overscan = 6
    var alignToEnd = false

    /** Primary layout anchor (index & stable key & pixel offset from viewport leading edge). */
    var anchorIndex = 0
    var anchorKey: String? = null
    var anchorOffsetPx = 0
    /** True when `alignToEnd` is pinned flush to the bottom edge (last item at viewport bottom). */
    var pinnedToEnd = false

    /** Pending programmatic jump target (`-1` when none); cleared once target row is mounted & laid out. */
    var pendingJumpIndex = -1
    /** Alignment fraction `0f` = leading edge, `0.5f` = center, `1f` = trailing edge. */
    var pendingJumpAlign = 0f

    /** Measured height cache by stable item key (persists across scroll windows for accurate scrollbar & offset). */
    val measuredByKey = HashMap<String, Int>(64)
    /** Sparse height cache by logical index (kept synced on visible rows). */
    var measuredByIndex = IntArray(0)

    /** True once at least one non-empty layout pass has anchored the list. */
    var initialized = false
    /** Last canonical scroll offset (px), used to keep scrollOffset=0 pinned when padStartPx grows on mount. */
    var lastScrollOffsetPx = 0

    /**
     * Updates leading padding (`padStartPx`). When the list hasn't initialized yet or sits flush at top
     * (`scrollOffsetPx == 0` and not pinned to end), shifts `anchorOffsetPx` by the delta so late header
     * measurement (e.g. `EdgeHeader.onLayout`) pushes row 0 down below the header instead of appearing scrolled.
     */
    fun updatePadStartPx(nextPadStartPx: Int) {
      val clamped = max(0, nextPadStartPx)
      val prev = padStartPx
      padStartPx = clamped
      if (!initialized || (lastScrollOffsetPx == 0 && !pinnedToEnd)) {
        anchorOffsetPx += (clamped - prev)
      }
    }

    fun resetForEmpty() {
      anchorIndex = 0
      anchorKey = null
      anchorOffsetPx = padStartPx
      initialized = false
      lastScrollOffsetPx = 0
      pendingJumpIndex = -1
      pinnedToEnd = alignToEnd
    }

    fun recordHeight(index: Int, key: String, sizePx: Int) {
      if (sizePx <= 0) return
      if (key.isNotEmpty()) measuredByKey[key] = sizePx
      if (index >= 0) {
        if (index >= measuredByIndex.size) {
          val nextLen = max(index + 1, max(32, measuredByIndex.size * 2))
          measuredByIndex = measuredByIndex.copyOf(nextLen)
        }
        measuredByIndex[index] = sizePx
      }
    }

    fun estimatedPrefixPx(index: Int): Int {
      if (index <= 0) return 0
      val est = max(1, estimatedItemPx)
      var sum = 0
      val limit = min(index, totalCount)
      val arr = measuredByIndex
      for (i in 0 until limit) {
        val h = if (i < arr.size && arr[i] > 0) arr[i] else est
        sum += h
      }
      return sum
    }

    fun estimatedTotalRowsPx(): Int = estimatedPrefixPx(totalCount)
  }

  data class LayoutResult(
    val placed: List<PlacedItem>,
    val scrollOffsetPx: Int,
    val contentExtentPx: Int,
    val firstVisibleIndex: Int,
    val lastVisibleIndex: Int,
    val reqStart: Int,
    val reqEnd: Int,
    val isAtEnd: Boolean,
    val edgeClamp: Int,
    val consumedDeltaPx: Int,
  )

  /**
   * Computes exact child coordinates and updates [state]'s anchor deterministically for a single
   * layout pass or scroll step [scrollDeltaPx] (`> 0` scrolls content upward / toward higher indices).
   */
  fun layout(
    state: AnchorState,
    viewportPx: Int,
    mounted: List<MountedItem>,
    scrollDeltaPx: Int = 0,
    velocityPxPerSec: Float = 0f,
    density: Float = 1f,
  ): LayoutResult {
    val vp = max(0, viewportPx)
    val effectivePadEnd = state.padEndPx + state.keyboardInsetPx

    // Separate special slots (header, footer, empty) and sort mounted rows by logical itemIndex.
    var header: MountedItem? = null
    var footer: MountedItem? = null
    var emptyItem: MountedItem? = null
    var hadAnyKnownKey = false
    val rows = ArrayList<MountedItem>(mounted.size)
    for (m in mounted) {
      when (m.role) {
        ROLE_HEADER -> header = m
        ROLE_FOOTER -> footer = m
        ROLE_EMPTY -> emptyItem = m
        else -> if (m.itemIndex in 0 until state.totalCount) {
          if (m.itemKey.isNotEmpty() && state.measuredByKey.containsKey(m.itemKey)) {
            hadAnyKnownKey = true
          }
          state.recordHeight(m.itemIndex, m.itemKey, m.sizePx)
          rows.add(m)
        }
      }
    }
    rows.sortBy { it.itemIndex }

    val headerH = header?.sizePx ?: 0
    val footerH = footer?.sizePx ?: 0

    // Empty list: place header + empty + footer sequentially from padStartPx.
    if (state.totalCount <= 0 || rows.isEmpty()) {
      val placed = ArrayList<PlacedItem>(3)
      var y = state.padStartPx
      if (header != null) { placed.add(PlacedItem(header.slotIndex, y, y + headerH)); y += headerH }
      if (emptyItem != null) {
        val eh = max(emptyItem.sizePx, max(0, vp - y - effectivePadEnd - footerH))
        placed.add(PlacedItem(emptyItem.slotIndex, y, y + eh))
        y += eh
      }
      if (footer != null) { placed.add(PlacedItem(footer.slotIndex, y, y + footerH)); y += footerH }
      val contentTotal = y + effectivePadEnd
      val req = computeRequestedWindow(
        if (state.pendingJumpIndex >= 0) state.pendingJumpIndex else if (state.alignToEnd && state.totalCount > 0) state.totalCount - 1 else 0,
        if (state.pendingJumpIndex >= 0) state.pendingJumpIndex else if (state.alignToEnd && state.totalCount > 0) state.totalCount - 1 else 0,
        state.totalCount,
        state.overscan,
        velocityPxPerSec,
      )
      return LayoutResult(
        placed = placed,
        scrollOffsetPx = 0,
        contentExtentPx = max(contentTotal, vp),
        firstVisibleIndex = -1,
        lastVisibleIndex = -1,
        reqStart = req.first,
        reqEnd = req.second,
        isAtEnd = true,
        edgeClamp = EDGE_CLAMP_NONE,
        consumedDeltaPx = 0,
      )
    }

    // Break pinnedToEnd when user actively scrolls upward (scrollDeltaPx < 0).
    if (scrollDeltaPx < 0 && state.pinnedToEnd) {
      state.pinnedToEnd = false
    }

    val firstRow = rows[0]
    val lastRow = rows[rows.size - 1]
    val coversTop = firstRow.itemIndex == 0
    val coversBottom = lastRow.itemIndex == state.totalCount - 1

    var anchorPosInRows = -1
    var anchorTop = 0

    if (state.pendingJumpIndex >= 0) {
      val targetIdx = state.pendingJumpIndex.coerceIn(0, state.totalCount - 1)
      val exactPos = rows.indexOfFirst { it.itemIndex == targetIdx }
      if (exactPos >= 0) {
        anchorPosInRows = exactPos
        val rowH = rows[exactPos].sizePx
        val align = state.pendingJumpAlign.coerceIn(0f, 1f)
        val avail = max(0, vp - state.padStartPx - effectivePadEnd)
        anchorTop = state.padStartPx + ((avail - rowH) * align).roundToInt() - scrollDeltaPx
        state.pendingJumpIndex = -1
        state.pinnedToEnd = state.alignToEnd && targetIdx == state.totalCount - 1 && align >= 0.9f
      }
    }

    if (anchorPosInRows < 0 && state.pinnedToEnd && state.alignToEnd && coversBottom) {
      anchorPosInRows = rows.size - 1
      anchorTop = vp - effectivePadEnd - footerH - lastRow.sizePx - scrollDeltaPx
    }

    if (anchorPosInRows < 0) {
      // Exact key lookup first so prepending items above the viewport causes 0px shift.
      val wantedKey = state.anchorKey
      if (!wantedKey.isNullOrEmpty()) {
        anchorPosInRows = rows.indexOfFirst { it.itemKey == wantedKey }
      }
      if (anchorPosInRows >= 0) {
        anchorTop = state.anchorOffsetPx - scrollDeltaPx
      } else {
        // Nearest mounted index fallback (e.g. anchor item was deleted, filtered, or window jumped).
        val datasetReplaced = !state.alignToEnd && coversTop && !wantedKey.isNullOrEmpty() && !hadAnyKnownKey
        var bestIdx = 0
        var bestDist = Int.MAX_VALUE
        if (!datasetReplaced) {
          for (i in rows.indices) {
            val d = abs(rows[i].itemIndex - state.anchorIndex)
            if (d < bestDist) { bestDist = d; bestIdx = i }
          }
        }
        anchorPosInRows = bestIdx
        val oldOffset = if (
          datasetReplaced ||
          (!state.initialized && state.anchorKey.isNullOrEmpty() && state.anchorOffsetPx == 0) ||
          (!state.alignToEnd && coversTop && bestIdx == 0 && (state.anchorIndex >= state.totalCount || bestDist > 2))
        ) {
          state.padStartPx
        } else {
          state.anchorOffsetPx
        }
        anchorTop = if (state.alignToEnd && coversBottom && state.anchorIndex >= state.totalCount - 1) {
          vp - effectivePadEnd - footerH - rows[bestIdx].sizePx - scrollDeltaPx
        } else {
          oldOffset - scrollDeltaPx
        }
      }
    }

    val rowTops = IntArray(rows.size)
    val rowBottoms = IntArray(rows.size)
    rowTops[anchorPosInRows] = anchorTop
    rowBottoms[anchorPosInRows] = anchorTop + rows[anchorPosInRows].sizePx
    for (i in anchorPosInRows - 1 downTo 0) {
      rowBottoms[i] = rowTops[i + 1]
      rowTops[i] = rowBottoms[i] - rows[i].sizePx
    }
    for (i in anchorPosInRows + 1 until rows.size) {
      rowTops[i] = rowBottoms[i - 1]
      rowBottoms[i] = rowTops[i] + rows[i].sizePx
    }

    // Content top/bottom including header/footer when touching index 0 / totalCount-1.
    var contentTop = rowTops[0] - if (coversTop) headerH else 0
    var contentBottom = rowBottoms[rows.size - 1] + if (coversBottom) footerH else 0
    var shift = 0
    var edgeClamp = EDGE_CLAMP_NONE

    val mountedSpan = contentBottom - contentTop
    val innerVp = max(0, vp - state.padStartPx - effectivePadEnd)

    if (coversTop && coversBottom && mountedSpan <= innerVp) {
      // Short list (fits inside viewport): align to leading padding `padStartPx`
      // so short threads sit right below the header rather than floating at the bottom.
      shift = state.padStartPx - contentTop
    } else {
      // Clamp bottom edge first when scrolling downward (or pinned to end), then top edge.
      val minBottom = if (coversBottom) vp - effectivePadEnd else vp
      if (contentBottom < minBottom) {
        val delta = minBottom - contentBottom
        shift += delta
        contentTop += delta
        contentBottom += delta
        if (!coversBottom) edgeClamp = EDGE_CLAMP_BOTTOM_MOUNTED
      }
      val maxTop = if (coversTop) state.padStartPx else 0
      if (contentTop > maxTop) {
        val delta = maxTop - contentTop
        shift += delta
        contentTop += delta
        contentBottom += delta
        if (!coversTop) edgeClamp = EDGE_CLAMP_TOP_MOUNTED
      }
    }

    if (shift != 0) {
      for (i in rows.indices) {
        rowTops[i] += shift
        rowBottoms[i] += shift
      }
    }

    val placed = ArrayList<PlacedItem>(rows.size + 2)
    if (header != null && coversTop) {
      val hTop = rowTops[0] - headerH
      placed.add(PlacedItem(header.slotIndex, hTop, rowTops[0]))
    }
    for (i in rows.indices) {
      placed.add(PlacedItem(rows[i].slotIndex, rowTops[i], rowBottoms[i]))
    }
    if (footer != null && coversBottom) {
      val fTop = rowBottoms[rows.size - 1]
      placed.add(PlacedItem(footer.slotIndex, fTop, fTop + footerH))
    }

    var firstVis = -1
    var lastVis = -1
    for (i in rows.indices) {
      if (rowBottoms[i] > 0 && rowTops[i] < vp) {
        if (firstVis < 0) firstVis = i
        lastVis = i
      }
    }
    val refPos = if (firstVis >= 0) firstVis else 0
    val refLastPos = if (lastVis >= 0) lastVis else rows.size - 1
    state.anchorIndex = rows[refPos].itemIndex
    state.anchorKey = rows[refPos].itemKey
    state.anchorOffsetPx = rowTops[refPos]

    val endTolerancePx = (PIN_END_TOLERANCE_DP * max(1f, density)).roundToInt()
    val distFromEnd = if (coversBottom) max(0, (rowBottoms[rows.size - 1] + footerH) - (vp - effectivePadEnd)) else Int.MAX_VALUE
    val isAtEnd = coversBottom && distFromEnd <= endTolerancePx
    if (state.alignToEnd && coversBottom && scrollDeltaPx >= 0 && distFromEnd <= 4) {
      state.pinnedToEnd = true
    } else if (coversBottom && !isAtEnd) {
      state.pinnedToEnd = false
    }

    val prefixAboveFirst = state.estimatedPrefixPx(firstRow.itemIndex)
    val virtualContentTop = rowTops[0] - prefixAboveFirst - headerH - state.padStartPx
    val scrollOffsetPx = max(0, -virtualContentTop)
    state.initialized = true
    state.lastScrollOffsetPx = scrollOffsetPx
    val totalRowsPx = state.estimatedTotalRowsPx()
    val contentExtentPx = max(vp, state.padStartPx + headerH + totalRowsPx + footerH + effectivePadEnd)

    val firstVisIdx = rows[refPos].itemIndex
    val lastVisIdx = rows[refLastPos].itemIndex
    val req = if (state.pendingJumpIndex >= 0) {
      computeRequestedWindow(state.pendingJumpIndex, state.pendingJumpIndex, state.totalCount, state.overscan, 0f)
    } else if (state.pinnedToEnd && state.alignToEnd && !coversBottom) {
      computeRequestedWindow(max(0, state.totalCount - 1 - state.overscan), state.totalCount - 1, state.totalCount, state.overscan, 0f)
    } else {
      computeRequestedWindow(firstVisIdx, lastVisIdx, state.totalCount, state.overscan, velocityPxPerSec)
    }

    val consumed = if (scrollDeltaPx == 0) 0 else scrollDeltaPx - (-shift)
    return LayoutResult(
      placed = placed,
      scrollOffsetPx = scrollOffsetPx,
      contentExtentPx = contentExtentPx,
      firstVisibleIndex = firstVisIdx,
      lastVisibleIndex = lastVisIdx,
      reqStart = req.first,
      reqEnd = req.second,
      isAtEnd = isAtEnd,
      edgeClamp = edgeClamp,
      consumedDeltaPx = consumed,
    )
  }

  /**
   * Computes directional `[reqStart, reqEnd]` inclusive item window with constant-budget
   * (`above + below == 2 * base`) velocity-biased overscan so fast flings prefetch ahead of travel
   * WITHOUT expanding/collapsing the recycled slot pool size on velocity transitions.
   */
  fun computeRequestedWindow(
    firstVisIndex: Int,
    lastVisIndex: Int,
    totalCount: Int,
    overscan: Int,
    velocityPxPerSec: Float,
  ): Pair<Int, Int> {
    if (totalCount <= 0) return 0 to -1
    val base = max(2, overscan)
    val total = base * 2
    val speed = abs(velocityPxPerSec)
    val lead = when {
      speed > 1800f -> min(total - 2, (base * 1.75f).roundToInt())
      speed > 250f -> min(total - 2, (base * 1.4f).roundToInt())
      else -> base
    }
    val trail = max(2, total - lead)
    val above = when {
      velocityPxPerSec < -250f -> lead
      velocityPxPerSec > 250f -> trail
      else -> base
    }
    val below = when {
      velocityPxPerSec > 250f -> lead
      velocityPxPerSec < -250f -> trail
      else -> base
    }
    val start = max(0, firstVisIndex - above)
    val end = min(totalCount - 1, lastVisIndex + below)
    return start to end
  }
}
