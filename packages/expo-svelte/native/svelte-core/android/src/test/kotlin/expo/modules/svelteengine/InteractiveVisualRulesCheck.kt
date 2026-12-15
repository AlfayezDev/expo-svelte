package expo.modules.svelteengine

import java.io.File
import java.util.Random
import kotlin.system.exitProcess

/**
 * Plain-JVM unit + 2,000-step adversarial DST oracle check of [InteractiveVisualRules] and [InteractiveVisualState],
 * plus source-level wiring pins verifying EngineRoot, EngineInput, Props, NodeState, and MountingManager integration.
 * Usage: InteractiveVisualRulesCheck <src/main/java/expo/modules/svelteengine directory>
 */
private var checks = 0
private var failures = 0

private fun expect(name: String, actual: Any?, expected: Any?) {
  checks++
  if (actual != expected) {
    failures++
    System.err.println("FAIL $name\n   got      $actual\n   expected $expected")
  }
}

private fun encodeDelta(vararg records: IntArray): IntArray {
  var total = 1
  for (r in records) total += r.size
  val out = IntArray(total)
  out[0] = records.size
  var at = 1
  for (r in records) {
    r.copyInto(out, at)
    at += r.size
  }
  return out
}

private fun recBg(argb: Int) = intArrayOf(AnimatedWire.REC_BACKGROUND, argb)
private fun recOpacity(v: Float) = intArrayOf(AnimatedWire.REC_OPACITY, v.toRawBits())
private fun recRadius(tl: Float, tr: Float, br: Float, bl: Float) =
  intArrayOf(AnimatedWire.REC_RADIUS, tl.toRawBits(), tr.toRawBits(), br.toRawBits(), bl.toRawBits())
private fun recBorder(argb: Int) = intArrayOf(AnimatedWire.REC_BORDER_COLOR, argb)
private fun recTransform(tx: Float, ty: Float, sx: Float, sy: Float, rot: Float) =
  intArrayOf(AnimatedWire.REC_TRANSFORM, tx.toRawBits(), ty.toRawBits(), sx.toRawBits(), sy.toRawBits(), rot.toRawBits())
private fun recStacking(z: Float, e: Float) = intArrayOf(AnimatedWire.REC_ELEVATION, z.toRawBits(), e.toRawBits())
private fun recText(argb: Int) = intArrayOf(AnimatedWire.REC_TEXT_COLOR, argb)

private const val ALL_MASK =
  InteractiveVisualRules.MASK_BG or
    InteractiveVisualRules.MASK_OPACITY or
    InteractiveVisualRules.MASK_RADIUS or
    InteractiveVisualRules.MASK_BORDER_COLOR or
    InteractiveVisualRules.MASK_TRANSFORM or
    InteractiveVisualRules.MASK_Z_INDEX or
    InteractiveVisualRules.MASK_ELEVATION or
    InteractiveVisualRules.MASK_TEXT_COLOR

private fun unitChecks() {
  // 1. Retention rect geometry matches 20 dp slop boundaries and rejects empty frames.
  expect("inside center", InteractiveVisualRules.isInsideRetention(50f, 20f, 100f, 40f, 60f), true)
  expect("inside negative retention slop", InteractiveVisualRules.isInsideRetention(-60f, -60f, 100f, 40f, 60f), true)
  expect("inside positive retention slop", InteractiveVisualRules.isInsideRetention(160f, 100f, 100f, 40f, 60f), true)
  expect("outside left", InteractiveVisualRules.isInsideRetention(-60.1f, 10f, 100f, 40f, 60f), false)
  expect("outside bottom", InteractiveVisualRules.isInsideRetention(10f, 100.1f, 100f, 40f, 60f), false)
  expect("zero width rejected", InteractiveVisualRules.isInsideRetention(0f, 0f, 0f, 40f, 60f), false)

  // 2. Wire decoding + malformed rejection leaves output untouched.
  val snap = VisualSnapshot()
  snap.bg = 0x11223344
  expect("null delta rejected", InteractiveVisualRules.decodeDelta(null, snap), false)
  expect("empty delta rejected", InteractiveVisualRules.decodeDelta(IntArray(0), snap), false)
  expect("truncated delta rejected", InteractiveVisualRules.decodeDelta(intArrayOf(1, AnimatedWire.REC_RADIUS, 0, 0), snap), false)
  expect("trailing garbage rejected", InteractiveVisualRules.decodeDelta(intArrayOf(1, AnimatedWire.REC_BG_UNUSED_CHECK_DUMMY()), snap), false)
  expect("target untouched on failed decode", snap.bg, 0x11223344)

  val valid = encodeDelta(
    recBg(0xFFE2E8F0.toInt()),
    recOpacity(0.75f),
    recBorder(0xFF2563EB.toInt()),
    recTransform(0f, 2f, 0.97f, 0.97f, 0f),
    recStacking(Float.NaN, 4f),
    recText(0xFF0F172A.toInt()),
  )
  expect("valid delta decoded", InteractiveVisualRules.decodeDelta(valid, snap), true)
  expect("valid delta bg", snap.bg, 0xFFE2E8F0.toInt())
  expect("valid delta opacity", snap.opacity, 0.75f)
  expect("valid delta border", snap.borderColor, 0xFF2563EB.toInt())
  expect("valid delta sx", snap.sx, 0.97f)
  expect("valid delta zIndex bit absent for NaN", snap.mask and InteractiveVisualRules.MASK_Z_INDEX, 0)
  expect("valid delta elevation bit set", snap.mask and InteractiveVisualRules.MASK_ELEVATION, InteractiveVisualRules.MASK_ELEVATION)
  expect("valid delta textColor", snap.textColor, 0xFF0F172A.toInt())

  // 3. Base commit mid-press: overridden field stays active while non-overridden field updates, and release restores NEW base.
  val st = InteractiveVisualState()
  st.base.bg = 0xFFFFFFFF.toInt()
  st.base.opacity = 1f
  st.base.borderColor = 0xFFD4D4D8.toInt()

  val active = VisualSnapshot()
  InteractiveVisualRules.decodeDelta(encodeDelta(recBg(0xFFE2E8F0.toInt()), recOpacity(0.7f)), active)
  st.configure(active, null, null, disabled = false)

  val out = VisualSnapshot()
  val pressDirty = st.setPressed(true)
  expect("press dirty mask", pressDirty, InteractiveVisualRules.MASK_BG or InteractiveVisualRules.MASK_OPACITY)
  st.resolve(pressDirty, out)
  expect("pressed bg", out.bg, 0xFFE2E8F0.toInt())
  expect("pressed opacity", out.opacity, 0.7f)

  // Mid-press base update (theme change + border update).
  st.base.bg = 0xFFFEF3C7.toInt()
  st.base.borderColor = 0xFF991B1B.toInt()
  expect("bg still overridden during press", st.isOverridden(InteractiveVisualRules.MASK_BG), true)
  expect("borderColor not overridden during press", st.isOverridden(InteractiveVisualRules.MASK_BORDER_COLOR), false)

  // Release must restore NEW base bg (#FEF3C7), NOT old #FFFFFF.
  val releaseDirty = st.setPressed(false)
  st.resolve(releaseDirty, out)
  expect("release restores updated base bg", out.bg, 0xFFFEF3C7.toInt())
  expect("release restores base opacity", out.opacity, 1f)

  // 4. Disabled clears press immediately and blocks future press/focus overrides.
  st.setPressed(true)
  val disableDirty = st.configure(active, null, null, disabled = true)
  st.resolve(disableDirty, out)
  expect("disable clears pressed flag", st.pressed, false)
  expect("disable restores base bg", out.bg, 0xFFFEF3C7.toInt())
  expect("press ignored while disabled", st.setPressed(true), 0)
  expect("selectDelta null while disabled", st.selectDelta(), null)
}

private fun AnimatedWire.REC_BG_UNUSED_CHECK_DUMMY(): Int = 99

/**
 * 2,000-step seeded adversarial simulation comparing incremental [InteractiveVisualState] + simulated View fields
 * against a stateless from-scratch CSS-precedence oracle across random interleavings of press, focus, disable,
 * base commits, visual-batch updates, dark-mode delta swaps, and scroll-cancels.
 */
private fun dstSimulation() {
  val rng = Random(0x5EED_CAFE_1234L)
  val colors = intArrayOf(0xFFFFFFFF.toInt(), 0xFF111827.toInt(), 0xFF2563EB.toInt(), 0xFFE2E8F0.toInt(), 0xFFEF4444.toInt(), 0x00000000)

  fun randomDelta(): VisualSnapshot? {
    if (rng.nextInt(5) == 0) return null
    val recs = ArrayList<IntArray>()
    if (rng.nextBoolean()) recs.add(recBg(colors[rng.nextInt(colors.size)]))
    if (rng.nextBoolean()) recs.add(recOpacity(0.25f + rng.nextInt(4) * 0.25f))
    if (rng.nextBoolean()) {
      val r = rng.nextInt(5) * 4f
      recs.add(recRadius(r, r, r, r))
    }
    if (rng.nextBoolean()) recs.add(recBorder(colors[rng.nextInt(colors.size)]))
    if (rng.nextBoolean()) recs.add(recTransform(0f, rng.nextInt(3).toFloat(), 0.95f, 0.95f, 0f))
    if (rng.nextBoolean()) recs.add(recStacking(if (rng.nextBoolean()) rng.nextInt(4).toFloat() else Float.NaN, if (rng.nextBoolean()) rng.nextInt(6).toFloat() else Float.NaN))
    if (rng.nextBoolean()) recs.add(recText(colors[rng.nextInt(colors.size)]))
    if (recs.isEmpty()) return null
    val wire = encodeDelta(*recs.toTypedArray())
    val out = VisualSnapshot()
    check(InteractiveVisualRules.decodeDelta(wire, out))
    return out
  }

  for (seed in 0 until 20) {
    val st = InteractiveVisualState()
    // Simulated View currently drawn fields (mirrors Android View state mutated incrementally).
    val drawn = VisualSnapshot()
    // Independent stateless model of truth.
    val truthBase = VisualSnapshot()
    var truthActive: VisualSnapshot? = null
    var truthFocus: VisualSnapshot? = null
    var truthFocusActive: VisualSnapshot? = null
    var truthPressed = false
    var truthFocused = false
    var truthDisabled = false

    val scratch = VisualSnapshot()
    fun applyDirty(mask: Int) {
      if (mask == 0) return
      val m = st.resolve(mask, scratch)
      if (m and InteractiveVisualRules.MASK_BG != 0) drawn.bg = scratch.bg
      if (m and InteractiveVisualRules.MASK_OPACITY != 0) drawn.opacity = scratch.opacity
      if (m and InteractiveVisualRules.MASK_RADIUS != 0) scratch.radii.copyInto(drawn.radii)
      if (m and InteractiveVisualRules.MASK_BORDER_COLOR != 0) drawn.borderColor = scratch.borderColor
      if (m and InteractiveVisualRules.MASK_TRANSFORM != 0) {
        drawn.tx = scratch.tx; drawn.ty = scratch.ty; drawn.sx = scratch.sx; drawn.sy = scratch.sy; drawn.rot = scratch.rot
      }
      if (m and InteractiveVisualRules.MASK_Z_INDEX != 0) drawn.zIndex = scratch.zIndex
      if (m and InteractiveVisualRules.MASK_ELEVATION != 0) drawn.elevation = scratch.elevation
      if (m and InteractiveVisualRules.MASK_TEXT_COLOR != 0) drawn.textColor = scratch.textColor
    }

    // Initial base sync.
    st.base.copyFrom(truthBase)
    drawn.copyFrom(truthBase)

    for (step in 0 until 100) {
      when (rng.nextInt(8)) {
        0 -> { // press down/up
          val next = rng.nextBoolean()
          truthPressed = next && !truthDisabled && (truthActive != null || truthFocusActive != null)
          applyDirty(st.setPressed(next))
        }
        1 -> { // focus/blur
          val next = rng.nextBoolean()
          truthFocused = next
          applyDirty(st.setFocused(next))
        }
        2 -> { // scroll cancel
          truthPressed = false
          applyDirty(st.setPressed(false))
        }
        3 -> { // full Fabric base commit (Props.applyCommon writes base, then InteractiveVisual re-applies active mask)
          truthBase.bg = colors[rng.nextInt(colors.size)]
          truthBase.opacity = 0.5f + rng.nextInt(3) * 0.25f
          val r = rng.nextInt(4) * 4f
          truthBase.radii.fill(r)
          truthBase.borderColor = colors[rng.nextInt(colors.size)]
          truthBase.tx = rng.nextInt(5).toFloat(); truthBase.ty = 0f; truthBase.sx = 1f; truthBase.sy = 1f; truthBase.rot = 0f
          truthBase.zIndex = rng.nextInt(3).toFloat(); truthBase.elevation = rng.nextInt(4).toFloat()
          truthBase.textColor = colors[rng.nextInt(colors.size)]

          st.base.copyFrom(truthBase)
          drawn.copyFrom(truthBase)
          val activeMask = st.selectDelta()?.mask ?: 0
          if (activeMask != 0) applyDirty(activeMask)
        }
        4 -> { // partial visual-batch base update (respectInteractive TypedWriter)
          when (rng.nextInt(4)) {
            0 -> {
              val c = colors[rng.nextInt(colors.size)]
              truthBase.bg = c; st.base.bg = c
              if (!st.isOverridden(InteractiveVisualRules.MASK_BG)) drawn.bg = c
            }
            1 -> {
              val o = 0.25f + rng.nextInt(4) * 0.25f
              truthBase.opacity = o; st.base.opacity = o
              if (!st.isOverridden(InteractiveVisualRules.MASK_OPACITY)) drawn.opacity = o
            }
            2 -> {
              val c = colors[rng.nextInt(colors.size)]
              truthBase.borderColor = c; st.base.borderColor = c
              if (!st.isOverridden(InteractiveVisualRules.MASK_BORDER_COLOR)) drawn.borderColor = c
            }
            else -> {
              val c = colors[rng.nextInt(colors.size)]
              truthBase.textColor = c; st.base.textColor = c
              if (!st.isOverridden(InteractiveVisualRules.MASK_TEXT_COLOR)) drawn.textColor = c
            }
          }
        }
        5 -> { // dark mode / class change re-configures state deltas
          truthActive = randomDelta()
          truthFocus = randomDelta()
          truthFocusActive = randomDelta()
          if (truthActive == null && truthFocusActive == null) truthPressed = false
          applyDirty(st.configure(truthActive, truthFocus, truthFocusActive, truthDisabled))
        }
        6 -> { // disable / re-enable toggle
          truthDisabled = rng.nextBoolean()
          if (truthDisabled) truthPressed = false
          applyDirty(st.configure(truthActive, truthFocus, truthFocusActive, truthDisabled))
        }
        7 -> { // clear all native deltas
          truthActive = null; truthFocus = null; truthFocusActive = null
          truthPressed = false
          applyDirty(st.configure(null, null, null, truthDisabled))
        }
      }

      // Compute stateless oracle expected drawn state from scratch.
      val expectedDelta = when {
        truthDisabled -> null
        truthFocused && truthPressed && truthFocusActive != null -> truthFocusActive
        truthFocused && truthFocus != null -> truthFocus
        truthPressed && truthActive != null -> truthActive
        else -> null
      }
      val dm = expectedDelta?.mask ?: 0
      val expBg = if (dm and InteractiveVisualRules.MASK_BG != 0) expectedDelta!!.bg else truthBase.bg
      val expOp = if (dm and InteractiveVisualRules.MASK_OPACITY != 0) expectedDelta!!.opacity else truthBase.opacity
      val expRadii = if (dm and InteractiveVisualRules.MASK_RADIUS != 0) expectedDelta!!.radii else truthBase.radii
      val expBorder = if (dm and InteractiveVisualRules.MASK_BORDER_COLOR != 0) expectedDelta!!.borderColor else truthBase.borderColor
      val expSx = if (dm and InteractiveVisualRules.MASK_TRANSFORM != 0) expectedDelta!!.sx else truthBase.sx
      val expTx = if (dm and InteractiveVisualRules.MASK_TRANSFORM != 0) expectedDelta!!.tx else truthBase.tx
      val expZ = if (dm and InteractiveVisualRules.MASK_Z_INDEX != 0) expectedDelta!!.zIndex else truthBase.zIndex
      val expE = if (dm and InteractiveVisualRules.MASK_ELEVATION != 0) expectedDelta!!.elevation else truthBase.elevation
      val expText = if (dm and InteractiveVisualRules.MASK_TEXT_COLOR != 0) expectedDelta!!.textColor else truthBase.textColor

      val tag = "seed=$seed step=$step"
      expect("$tag bg", drawn.bg, expBg)
      expect("$tag opacity", drawn.opacity, expOp)
      expect("$tag radii", drawn.radii.toList(), expRadii.toList())
      expect("$tag borderColor", drawn.borderColor, expBorder)
      expect("$tag transform.sx", drawn.sx, expSx)
      expect("$tag transform.tx", drawn.tx, expTx)
      expect("$tag zIndex", drawn.zIndex, expZ)
      expect("$tag elevation", drawn.elevation, expE)
      expect("$tag textColor", drawn.textColor, expText)
    }
  }
}

private fun sourcePins(dir: String) {
  fun read(rel: String) = File(dir, rel).readText()
  expect("Props syncs base to InteractiveVisual", read("Props.kt").contains("InteractiveVisual.onBaseCommon(view, st, p)"), true)
  expect("NodeState resets interactive for ViewPool", read("views/EngineView.kt").contains("interactive = null"), true)
  expect("EngineRoot tracks native press on down/move/cancel", read("views/EngineRoot.kt").contains("pressTracker.onDown(") && read("views/EngineRoot.kt").contains("pressTracker.clear()"), true)
  expect("EngineInput updates InteractiveVisual on focus", read("views/EngineInput.kt").contains("InteractiveVisual.setFocused(this, node, hasFocus)"), true)
  expect("MountingManager queues visualBatch via TransactionOrder", read("MountingManager.kt").contains("transactions.submit(Transaction.VisualBatch(ints))"), true)
  expect("MountingManager forgets press on OP_DELETE", read("MountingManager.kt").contains("root.forgetPress(view)"), true)
  expect("SvelteEngineModule exposes flushVisualBatch & setInteractiveState", read("SvelteEngineModule.kt").contains("Function(\"flushVisualBatch\")") && read("SvelteEngineModule.kt").contains("Function(\"setInteractiveState\")"), true)
}

fun main(args: Array<String>) {
  unitChecks()
  dstSimulation()
  sourcePins(args.getOrElse(0) { error("usage: InteractiveVisualRulesCheck <svelteengine-src-dir>") })
  if (failures > 0) {
    System.err.println("InteractiveVisualRulesCheck: $failures of $checks checks failed")
    exitProcess(1)
  }
  println("InteractiveVisualRulesCheck: $checks checks passed")
}
