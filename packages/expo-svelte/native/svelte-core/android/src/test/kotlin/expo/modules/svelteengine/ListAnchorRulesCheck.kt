package expo.modules.svelteengine

import java.io.File
import kotlin.math.max
import kotlin.math.min

private var checks = 0

private fun checkEq(actual: Any?, expected: Any?, label: String) {
  checks++
  if (actual != expected) error("$label: expected=$expected actual=$actual")
}

private fun checkTrue(cond: Boolean, label: String) {
  checks++
  if (!cond) error("$label: assertion failed")
}

private class ListRng(private var state: Long) {
  fun nextLong(): Long {
    var x = state
    x = x xor (x shl 13)
    x = x xor (x ushr 7)
    x = x xor (x shl 17)
    state = x
    return x
  }
  fun nextInt(bound: Int): Int = ((nextLong() ushr 1) % bound).toInt()
}

fun main(args: Array<String>) {
  val vp = 1800 // 600dp @ 3x

  // Prepend N=50 items above viewport: exact anchorKey lookup keeps 0px shift.
  run {
    val st = ListAnchorRules.AnchorState().apply {
      totalCount = 100
      estimatedItemPx = 180
    }
    val before = (0 until 20).map { i -> ListAnchorRules.MountedItem(i, ListAnchorRules.ROLE_ROW, i, "m-$i", 160 + (i % 4) * 30) }
    val r0 = ListAnchorRules.layout(st, vp, before, scrollDeltaPx = 600)
    val anchorKeyBefore = st.anchorKey!!
    val anchorTopBefore = st.anchorOffsetPx
    val placedBefore = r0.placed.associateBy { before[it.slotIndex].itemKey }

    // Prepend 50 older messages: logical indices shift by +50 while itemKeys stay identical.
    st.totalCount = 150
    val after = (0 until 20).map { i -> ListAnchorRules.MountedItem(i, ListAnchorRules.ROLE_ROW, i + 50, "m-$i", 160 + (i % 4) * 30) }
    val r1 = ListAnchorRules.layout(st, vp, after, scrollDeltaPx = 0)
    checkEq(st.anchorKey, anchorKeyBefore, "prepend preserves anchorKey")
    checkEq(st.anchorOffsetPx, anchorTopBefore, "prepend preserves anchorOffsetPx with 0px shift")
    for (p in r1.placed) {
      val key = after[p.slotIndex].itemKey
      val prev = placedBefore[key]!!
      checkEq(p.startPx, prev.startPx, "row $key top unchanged after prepend")
      checkEq(p.endPx, prev.endPx, "row $key bottom unchanged after prepend")
    }
  }

  // alignToEnd short list sits flush at padStartPx (top), not floating at the bottom.
  run {
    val st = ListAnchorRules.AnchorState().apply {
      totalCount = 3
      estimatedItemPx = 150
      padStartPx = 120
      padEndPx = 90
      alignToEnd = true
      pinnedToEnd = true
    }
    val rows = (0 until 3).map { i -> ListAnchorRules.MountedItem(i, ListAnchorRules.ROLE_ROW, i, "short-$i", 150) }
    val r = ListAnchorRules.layout(st, vp, rows)
    checkEq(r.placed[0].startPx, 120, "short alignToEnd chat starts at padStartPx")
    checkEq(r.placed[2].endPx, 570, "short alignToEnd rows packed edge-to-edge")
    checkTrue(st.pinnedToEnd, "short chat stays pinnedToEnd so growing past viewport auto-pins to bottom")
  }

  // alignToEnd long chat pins last message flush to viewport - padEnd - keyboardInset.
  run {
    val st = ListAnchorRules.AnchorState().apply {
      totalCount = 500
      estimatedItemPx = 160
      padStartPx = 100
      padEndPx = 80
      keyboardInsetPx = 600
      alignToEnd = true
      pinnedToEnd = true
    }
    val rows = (480 until 500).mapIndexed { s, idx -> ListAnchorRules.MountedItem(s, ListAnchorRules.ROLE_ROW, idx, "c-$idx", 160) }
    val r = ListAnchorRules.layout(st, vp, rows)
    checkEq(r.placed.last().endPx, vp - 80 - 600, "pinned chat last row flush above padEnd + keyboard")
    checkTrue(r.isAtEnd, "pinned chat isAtEnd")

    // New message #501 arrives while pinned -> totalCount=501 before JS mounts #501 keeps pinnedToEnd=true and requests 500.
    st.totalCount = 501
    val rMid = ListAnchorRules.layout(st, vp, rows)
    checkTrue(st.pinnedToEnd, "appending message keeps pinnedToEnd while waiting 1 frame for new row")
    checkEq(rMid.reqEnd, 500, "appending message requests new tail index immediately")
  }

  // Hard mounted-edge clamp prevents blank frames on a 10,000px fling delta.
  run {
    val st = ListAnchorRules.AnchorState().apply {
      totalCount = 2000
      estimatedItemPx = 200
    }
    val rows = (0 until 20).map { i -> ListAnchorRules.MountedItem(i, ListAnchorRules.ROLE_ROW, i, "r-$i", 200) }
    val r = ListAnchorRules.layout(st, vp, rows, scrollDeltaPx = 10_000, velocityPxPerSec = 9000f)
    checkEq(r.edgeClamp, ListAnchorRules.EDGE_CLAMP_BOTTOM_MOUNTED, "extreme fling hits mounted bottom clamp")
    checkTrue(r.placed.first().startPx <= 0 && r.placed.last().endPx >= vp, "no blank pixels on 10,000px fling")
    checkTrue(r.reqEnd > 19, "requests deeper window ahead of fast fling")
  }

  // Regression: late header measurement growing padStartPx (12 -> 480) while at top pushes row 0 to 480 (scrollOffset=0),
  // whereas changing padStartPx while scrolled down preserves the visible anchor.
  run {
    val st = ListAnchorRules.AnchorState().apply {
      totalCount = 100
      estimatedItemPx = 200
      updatePadStartPx(12)
    }
    val rows = (0 until 20).map { i -> ListAnchorRules.MountedItem(i, ListAnchorRules.ROLE_ROW, i, "inbox-$i", 200) }
    val r0 = ListAnchorRules.layout(st, vp, rows)
    checkEq(r0.placed[0].startPx, 12, "initial mount aligns row 0 to padStartPx=12")
    checkEq(r0.scrollOffsetPx, 0, "initial mount scrollOffset is 0")

    // Frame 2: header measures 160dp -> padStartPx grows to 480px.
    st.updatePadStartPx(480)
    val r1 = ListAnchorRules.layout(st, vp, rows)
    checkEq(r1.placed[0].startPx, 480, "padStart growth at top shifts row 0 down below header")
    checkEq(r1.scrollOffsetPx, 0, "padStart growth at top keeps scrollOffset=0")

    // Scroll down 600px, then shrink padStartPx -> visible anchor stays fixed.
    val r2 = ListAnchorRules.layout(st, vp, rows, scrollDeltaPx = 600)
    val anchorKeyScrolled = st.anchorKey
    val anchorTopScrolled = st.anchorOffsetPx
    checkTrue(r2.scrollOffsetPx > 0, "scrolled down has scrollOffset > 0")
    st.updatePadStartPx(300)
    ListAnchorRules.layout(st, vp, rows)
    checkEq(st.anchorKey, anchorKeyScrolled, "padStart change while scrolled keeps anchorKey")
    checkEq(st.anchorOffsetPx, anchorTopScrolled, "padStart change while scrolled keeps anchorOffsetPx")

    // Regression: replacing scrolled-down list with filtered results (100 -> 6 rows) while keyboard is open
    // resets anchorTop to padStartPx so filtered cards do not render under the floating header.
    st.updatePadStartPx(480)
    st.keyboardInsetPx = 750
    st.totalCount = 6
    val filtered = (0 until 6).map { i -> ListAnchorRules.MountedItem(i, ListAnchorRules.ROLE_ROW, i, "search-$i", 260) }
    val rFiltered = ListAnchorRules.layout(st, vp, filtered)
    checkEq(rFiltered.placed[0].startPx, 480, "filtered search results start at padStartPx even with keyboard open")
    checkEq(rFiltered.scrollOffsetPx, 0, "filtered search results reset scrollOffset to 0")
  }

  // 5,000-step adversarial DST: random flings, prepends, appends, dynamic row height resizes, jumps, keyboard insets.
  // Verifies no blank frames, no row overlaps/gaps, monotonic indices, and bounded request windows.
  val rng = ListRng(0x1157A4C0L)
  val items = ArrayList<Pair<String, Int>>(600)
  var nextUid = 0
  for (i in 0 until 200) items.add("item-${nextUid++}" to (120 + rng.nextInt(180)))

  val st = ListAnchorRules.AnchorState().apply {
    totalCount = items.size
    estimatedItemPx = 180
    padStartPx = 60
    padEndPx = 60
    alignToEnd = true
    pinnedToEnd = true
    overscan = 6
  }
  var mountedStart = max(0, items.size - 24)
  var mountedEnd = items.size - 1

  for (step in 0 until 5000) {
    // Adversarial mutations:
    when (rng.nextInt(25)) {
      0 -> {
        // Prepend 1..15 older items at index 0
        val add = 1 + rng.nextInt(15)
        for (k in 0 until add) items.add(0, "pre-${nextUid++}" to (110 + rng.nextInt(160)))
        st.totalCount = items.size
        mountedStart += add
        mountedEnd += add
      }
      1 -> {
        // Append 1..3 new items at end
        val add = 1 + rng.nextInt(3)
        for (k in 0 until add) items.add("app-${nextUid++}" to (110 + rng.nextInt(160)))
        st.totalCount = items.size
        if (st.pinnedToEnd) mountedEnd = items.size - 1
      }
      2 -> {
        // Dynamic height resize on a mounted row (e.g. image decode / quote expand)
        if (mountedEnd >= mountedStart && mountedStart < items.size) {
          val idx = mountedStart + rng.nextInt(max(1, mountedEnd - mountedStart + 1))
          if (idx < items.size) items[idx] = items[idx].first to (90 + rng.nextInt(360))
        }
      }
      3 -> {
        // Keyboard open/close animation frame
        st.keyboardInsetPx = if (rng.nextInt(2) == 0) 0 else rng.nextInt(700)
      }
      4 -> {
        // Programmatic jump
        st.pendingJumpIndex = rng.nextInt(items.size)
        st.pendingJumpAlign = if (rng.nextInt(2) == 0) 0f else 1f
        mountedStart = max(0, st.pendingJumpIndex - 12)
        mountedEnd = min(items.size - 1, st.pendingJumpIndex + 12)
      }
    }

    mountedStart = mountedStart.coerceIn(0, items.size - 1)
    mountedEnd = mountedEnd.coerceIn(mountedStart, items.size - 1)
    // Keep mounted window spanning at least one viewport (as List.svelte guarantees via overscan >= 4).
    while (mountedEnd - mountedStart < 18 && (mountedStart > 0 || mountedEnd < items.size - 1)) {
      if (mountedEnd < items.size - 1) mountedEnd++
      if (mountedStart > 0) mountedStart--
    }

    val mounted = ArrayList<ListAnchorRules.MountedItem>(mountedEnd - mountedStart + 1)
    for (idx in mountedStart..mountedEnd) {
      val (k, h) = items[idx]
      mounted.add(ListAnchorRules.MountedItem(idx - mountedStart, ListAnchorRules.ROLE_ROW, idx, k, h))
    }

    val delta = if (rng.nextInt(3) == 0) (rng.nextInt(3000) - 1500) else 0
    val vel = delta * 4f
    val res = ListAnchorRules.layout(st, vp, mounted, scrollDeltaPx = delta, velocityPxPerSec = vel, density = 3f)

    // Every mounted row is tightly contiguous edge-to-edge (no gaps or overlaps).
    for (i in 1 until res.placed.size) {
      checkEq(res.placed[i].startPx, res.placed[i - 1].endPx, "step $step contiguous rows $i")
    }
    // No blank frames: mounted span >= vp covers [0, vp] (except true start/end padding).
    val firstTop = res.placed.first().startPx
    val lastBot = res.placed.last().endPx
    val coversTop = mountedStart == 0
    val coversBottom = mountedEnd == items.size - 1
    if (lastBot - firstTop >= vp) {
      val maxAllowedTop = if (coversTop) st.padStartPx else 0
      val minAllowedBot = if (coversBottom) vp - st.padEndPx - st.keyboardInsetPx else vp
      checkTrue(firstTop <= maxAllowedTop, "step $step no top blank gap (firstTop=$firstTop max=$maxAllowedTop)")
      checkTrue(lastBot >= minAllowedBot, "step $step no bottom blank gap (lastBot=$lastBot min=$minAllowedBot)")
    }
    // Requested window stays within [0, totalCount - 1] and within constant overscan budget (<= 2 * base).
    checkTrue(res.reqStart in 0 until items.size && res.reqEnd in res.reqStart until items.size, "step $step valid req window")
    val maxOverscanBudget = max(2, st.overscan) * 2
    val actualOverscan = max(0, res.firstVisibleIndex - res.reqStart) + max(0, res.reqEnd - res.lastVisibleIndex)
    checkTrue(actualOverscan <= maxOverscanBudget, "step $step constant overscan budget ($actualOverscan <= $maxOverscanBudget)")

    // Simulate asynchronous JS commit (deliver requested window on 50% of steps, lag 1+ frames on the rest).
    if (rng.nextInt(2) == 0) {
      mountedStart = res.reqStart
      mountedEnd = res.reqEnd
    }
  }

  // 6. Source wiring pins.
  if (args.isNotEmpty()) {
    val root = File(args[0])
    val listSrc = File(root, "views/EngineList.kt").readText()
    val mmSrc = File(root, "MountingManager.kt").readText()
    val mgSrc = File(root, "MotionGraph.kt").readText()
    val kdSrc = File(root, "KeyboardDrive.kt").readText()
    val cmdSrc = File(root, "Commands.kt").readText()
    val pvSrc = File(root, "PropsViews.kt").readText()
    checkTrue(listSrc.contains("ListAnchorRules.layout"), "EngineList uses ListAnchorRules.layout")
    checkTrue(listSrc.contains("anchor.updatePadStartPx"), "EngineList updates padStartPx through AnchorState.updatePadStartPx")
    checkTrue(listSrc.contains("dispatchListRange"), "EngineList emits zero-JSON listRange")
    checkTrue(listSrc.contains("updateListItemOffsets"), "EngineList syncs live rects for getBoundingClientRect")
    checkTrue(mmSrc.contains("KIND_LIST -> EngineList"), "MountingManager instantiates EngineList")
    checkTrue(mmSrc.contains("dirtyLists"), "MountingManager coalesces list relayouts per batch")
    checkTrue(mgSrc.contains("is EngineList ->") && mgSrc.contains("v.motionScrollListener"), "MotionGraph binds EngineList")
    checkTrue(kdSrc.contains("is EngineList -> view.setKeyboardInsetPx"), "KeyboardDrive lifts EngineList")
    checkTrue(cmdSrc.contains("\"scrollToIndex\" -> (view as? EngineList)?.scrollToIndexPx"), "Commands routes scrollToIndex")
    checkTrue(pvSrc.contains("87 ->") && pvSrc.contains("88 ->"), "PropsViews decodes records 87 and 88")
  }

  println("ListAnchorRulesCheck: $checks checks passed")
}
