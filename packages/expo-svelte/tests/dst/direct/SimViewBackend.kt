package expo.modules.sveltedst.direct

import expo.modules.svelteengine.core.CoreDecodedProps
import expo.modules.svelteengine.core.DirectHandle
import expo.modules.svelteengine.core.NativeSlotHost
import expo.modules.svelteengine.core.ViewBackend

/**
 * Deterministic pure-JVM ViewBackend + ForeignSlotHost for single-seed E2E DST.
 * Enforces real Android ViewGroup invariants (e.g. throws on double-parenting an already-attached child,
 * verifies foreign view lifecycle with zero registry leaks, and tracks active touch pointers).
 */
class SimViewBackend : ViewBackend, NativeSlotHost {
  class SimView(
    val slot: Int,
    val tag: Int,
    val kind: Int,
  ) {
    var parentSlot: Int = DirectHandle.NO_SLOT
    var rootSurfaceId: Int = -1
    val children = ArrayList<Int>(4)
    var l = 0; var t = 0; var r = 0; var b = 0
    var padL = 0f; var padT = 0f; var padR = 0f; var padB = 0f
    var gone = false
    var bg = 0
    var opacity = 1f
    var textRebuilds = 0
    var exiting = false
  }

  class SimForeignBinding(
    val slot: Int,
    val slotTag: Int,
    val foreignFabricTag: Int,
  ) {
    var adopted = false
    var widthPx = 0
    var heightPx = 0
  }

  val views = HashMap<Int, SimView>()
  val rootChildren = HashMap<Int, ArrayList<Int>>()
  val foreignBindings = HashMap<Int, SimForeignBinding>()
  val activeTouchTargets = HashSet<Int>()
  val firstMounts = HashSet<Int>()
  var doubleParentViolations = 0
  var destroyedCount = 0
  private var nextFabricTag = 2 // Disjoint Fabric low even tags (2, 4, 6...)

  fun reset() {
    views.clear()
    rootChildren.clear()
    foreignBindings.clear()
    activeTouchTargets.clear()
    firstMounts.clear()
    doubleParentViolations = 0
    destroyedCount = 0
    nextFabricTag = 2
  }

  override fun createView(slot: Int, tag: Int, kind: Int, props: CoreDecodedProps) {
    check(!views.containsKey(slot)) { "SimViewBackend: slot $slot already has a live view" }
    views[slot] = SimView(slot, tag, kind)
  }

  override fun applyProps(slot: Int, kind: Int, props: CoreDecodedProps, isCreate: Boolean) {
    val v = views[slot] ?: return
    if (props.hasBg) v.bg = props.bg
    if (props.hasOpacity) v.opacity = props.opacity
  }

  override fun applyState(slot: Int, kind: Int, props: CoreDecodedProps) {
    // Tracked via rebuildText
  }

  override fun applyVisual(slot: Int, bg: Int?, opacity: Float?, tx: Float?, ty: Float?, sx: Float?, sy: Float?, rot: Float?) {
    val v = views[slot] ?: return
    if (bg != null) v.bg = bg
    if (opacity != null) v.opacity = opacity
  }

  override fun applyLayout(slot: Int, l: Int, t: Int, r: Int, b: Int, padL: Float, padT: Float, padR: Float, padB: Float, gone: Boolean) {
    val v = views[slot] ?: return
    v.l = l; v.t = t; v.r = r; v.b = b
    v.padL = padL; v.padT = padT; v.padR = padR; v.padB = padB
    v.gone = gone
  }

  override fun insertChild(parentSlot: Int, childSlot: Int, index: Int) {
    val p = views[parentSlot] ?: error("insertChild: missing parent slot $parentSlot")
    val c = views[childSlot] ?: error("insertChild: missing child slot $childSlot")
    if (c.parentSlot != DirectHandle.NO_SLOT || c.rootSurfaceId != -1) {
      // Mirrors Android `ViewGroup.addView` IllegalStateException("The specified child already has a parent").
      doubleParentViolations++
      error("IllegalStateException: child slot $childSlot already attached to parent=${c.parentSlot} root=${c.rootSurfaceId}")
    }
    val idx = minOf(index, p.children.size)
    p.children.add(idx, childSlot)
    c.parentSlot = parentSlot
  }

  override fun removeChild(parentSlot: Int, childSlot: Int, index: Int) {
    val p = views[parentSlot] ?: return
    val c = views[childSlot] ?: return
    val idx = if (index in p.children.indices && p.children[index] == childSlot) index else p.children.indexOf(childSlot)
    if (idx >= 0) p.children.removeAt(idx)
    if (c.parentSlot == parentSlot) c.parentSlot = DirectHandle.NO_SLOT
  }

  override fun insertRootChild(surfaceId: Int, childSlot: Int, index: Int) {
    val c = views[childSlot] ?: error("insertRootChild: missing child slot $childSlot")
    if (c.parentSlot != DirectHandle.NO_SLOT || c.rootSurfaceId != -1) {
      doubleParentViolations++
      error("IllegalStateException: root child slot $childSlot already attached")
    }
    val list = rootChildren.getOrPut(surfaceId) { ArrayList(4) }
    list.add(minOf(index, list.size), childSlot)
    c.rootSurfaceId = surfaceId
  }

  override fun removeRootChild(surfaceId: Int, childSlot: Int, index: Int) {
    val list = rootChildren[surfaceId] ?: return
    val c = views[childSlot] ?: return
    val idx = if (index in list.indices && list[index] == childSlot) index else list.indexOf(childSlot)
    if (idx >= 0) list.removeAt(idx)
    if (c.rootSurfaceId == surfaceId) c.rootSurfaceId = -1
  }

  override fun rebuildText(slot: Int) {
    views[slot]?.let { it.textRebuilds++ }
  }

  override fun onExitingStarted(slot: Int) {
    views[slot]?.let { it.exiting = true }
  }

  override fun destroyView(slot: Int, kind: Int) {
    val v = views.remove(slot) ?: return
    if (v.parentSlot != DirectHandle.NO_SLOT) {
      views[v.parentSlot]?.children?.remove(slot)
    }
    if (v.rootSurfaceId != -1) {
      rootChildren[v.rootSurfaceId]?.remove(slot)
    }
    destroyedCount++
  }

  override fun onClearTouchTarget(slot: Int) {
    activeTouchTargets.remove(slot)
  }

  override fun onFirstMountApplied(surfaceId: Int) {
    firstMounts.add(surfaceId)
  }

  // NativeSlotHost (Foreign / Fabric island slot boundary)
  override fun onSlotCreated(slot: Int, tag: Int) {
    check(!foreignBindings.containsKey(slot)) { "Foreign slot $slot leaked before recreate" }
    val fabricTag = nextFabricTag
    nextFabricTag += 2
    check(fabricTag != tag) { "Fabric tag $fabricTag collided with Direct slotTag $tag!" }
    foreignBindings[slot] = SimForeignBinding(slot, tag, fabricTag)
  }

  override fun onSlotResized(slot: Int, tag: Int, widthPx: Int, heightPx: Int) {
    val binding = foreignBindings[slot] ?: return
    check(binding.slotTag == tag) { "Foreign slotTag mismatch: ${binding.slotTag} vs $tag" }
    binding.widthPx = widthPx
    binding.heightPx = heightPx
    binding.adopted = true
  }

  override fun onSlotDropped(slot: Int, tag: Int) {
    val removed = foreignBindings.remove(slot)
    check(removed != null && removed.slotTag == tag) { "Foreign slot drop mismatch for slot=$slot tag=$tag" }
  }
}
