package expo.modules.sveltedst.direct

import expo.modules.svelteengine.core.CoreDecodedProps
import expo.modules.svelteengine.core.DirectHandle
import expo.modules.svelteengine.core.NativeSlotHost
import expo.modules.svelteengine.core.ViewBackend

/**
 * Deterministic pure-JVM ViewBackend and NativeSlotHost for single-seed E2E DST.
 * Enforces Android ViewGroup invariants (throws on double-parenting an attached child,
 * verifies foreign view lifecycle with zero registry leaks, and tracks active touch targets).
 */
class SimViewBackend : ViewBackend, NativeSlotHost {
  class SimView(var kind: Int = 0) {
    var parentSlot: Int = DirectHandle.NO_SLOT
    var rootSurfaceId: Int = -1
    val children = ArrayList<Int>(4)
    var leaving: Boolean = false
    var isSheet: Boolean = false
    var layerHolds: Int = 0
    var animatorClosures: Int = 0
    var blurIntensity: Float = 0f
    var blurTint: String? = null
  }

  class SimForeignBinding(val slotTag: Int)

  val views = HashMap<Int, SimView>()
  val rootChildren = HashMap<Int, ArrayList<Int>>()
  val foreignBindings = HashMap<Int, SimForeignBinding>()
  val activeTouchTargets = HashSet<Int>()
  val liveScrims = HashSet<Int>()
  var doubleParentViolations = 0
  private var nextFabricTag = 2 // Disjoint Fabric low even tags (2, 4, 6...)

  fun totalLayerHolds(): Int = views.values.sumOf { it.layerHolds }
  fun totalAnimatorClosures(): Int = views.values.sumOf { it.animatorClosures }

  override fun createView(slot: Int, tag: Int, kind: Int, props: CoreDecodedProps) {
    check(!views.containsKey(slot)) { "SimViewBackend: slot $slot already has a live view" }
    views[slot] = SimView(kind)
  }

  override fun applyProps(slot: Int, kind: Int, props: CoreDecodedProps, isCreate: Boolean) {
    val v = views[slot] ?: return
    if (kind == DirectHandle.KIND_BLUR && props.hasBlurConfig) {
      v.blurIntensity = props.blurIntensity
      v.blurTint = props.blurTint
    }
  }

  override fun applyState(slot: Int, kind: Int, props: CoreDecodedProps) {}

  override fun applyVisual(slot: Int, bg: Int?, opacity: Float?, tx: Float?, ty: Float?, sx: Float?, sy: Float?, rot: Float?) {}

  override fun applyLayout(slot: Int, l: Int, t: Int, r: Int, b: Int, padL: Float, padT: Float, padR: Float, padB: Float, gone: Boolean) {}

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

  override fun rebuildText(slot: Int) {}

  override fun onExitingStarted(slot: Int) {}

  override fun destroyView(slot: Int, kind: Int) {
    liveScrims.remove(slot)
    val v = views.remove(slot) ?: return
    if (v.parentSlot != DirectHandle.NO_SLOT) {
      views[v.parentSlot]?.children?.remove(slot)
    }
    if (v.rootSurfaceId != -1) {
      rootChildren[v.rootSurfaceId]?.remove(slot)
    }
  }

  override fun isLeavingScreen(slot: Int): Boolean = views[slot]?.leaving == true

  override fun isAttachedToWindow(slot: Int): Boolean {
    var cur: Int = slot
    var hops = 0
    while (cur != DirectHandle.NO_SLOT && hops++ < 128) {
      val v = views[cur] ?: return false
      if (v.rootSurfaceId != -1) return true
      cur = v.parentSlot
    }
    return false
  }

  override fun onScreenImmediateDelete(slot: Int) {
    val v = views[slot] ?: return
    v.leaving = false
    v.layerHolds = 0
    v.animatorClosures = 0
    liveScrims.remove(slot)
  }

  override fun onStackDestroy(slot: Int) {
    val stack = views[slot] ?: return
    for (ch in stack.children) {
      val cv = views[ch]
      if (cv != null) {
        cv.leaving = false
        cv.layerHolds = 0
        cv.animatorClosures = 0
        cv.parentSlot = DirectHandle.NO_SLOT
      }
      liveScrims.remove(ch)
    }
    stack.children.clear()
  }

  override fun onClearTouchTarget(slot: Int) {
    activeTouchTargets.remove(slot)
  }

  override fun onFirstMountApplied(surfaceId: Int) {}

  // NativeSlotHost (Foreign / Fabric island slot boundary)
  override fun onSlotCreated(slot: Int, tag: Int) {
    check(!foreignBindings.containsKey(slot)) { "Foreign slot $slot leaked before recreate" }
    val fabricTag = nextFabricTag
    nextFabricTag += 2
    check(fabricTag != tag) { "Fabric tag $fabricTag collided with Direct slotTag $tag" }
    foreignBindings[slot] = SimForeignBinding(tag)
  }

  override fun onSlotResized(slot: Int, tag: Int, widthPx: Int, heightPx: Int) {
    val binding = foreignBindings[slot] ?: return
    check(binding.slotTag == tag) { "Foreign slotTag mismatch: ${binding.slotTag} vs $tag" }
  }

  override fun onSlotDropped(slot: Int, tag: Int) {
    val removed = foreignBindings.remove(slot)
    check(removed != null && removed.slotTag == tag) { "Foreign slot drop mismatch for slot=$slot tag=$tag" }
  }
}
