package expo.modules.svelteengine.core

import kotlin.math.floor
import kotlin.math.roundToInt

/**
 * Pure JVM Kotlin `MountingManagerCore` — mirrors `DirectEngineCore`'s Generational SoA `NodeArena`
 * with explicit 5-state slot lifecycles (`FREE -> ALLOCATED -> LIVE -> EXITING -> FREE`),
 * single-point `auxMask` teardown (`detachAllAux`), batched `reclaimedSlots` acknowledgements,
 * multi-surface isolation, causal `txSeq` fencing for visual fast-path updates, O(1) `dirtyTextBits`,
 * and exact IEEE-754 `stateDigest64()`.
 *
 * ZERO `android.*` imports and ZERO `com.facebook.react.*` imports.
 */
class MountingManagerCore(
  private val backend: ViewBackend,
  private val slotHost: NativeSlotHost? = null,
) {
  enum class Status {
    OK,
    TRUNCATED_OR_INVALID_WIRE,
    TOPOLOGY_VIOLATION,
    STALE_HANDLE,
    CAPACITY_EXCEEDED,
  }

  class ApplyResult(
    val status: Status,
    val reclaimedSlots: IntArray,
    val created: Int = 0,
    val deleted: Int = 0,
    val inserted: Int = 0,
    val removed: Int = 0,
    val updated: Int = 0,
    val laidOut: Int = 0,
  )

  private class SurfaceState(val surfaceId: Int) {
    var firstMountApplied = false
    val rootChildren = ArrayList<Int>(4)
  }

  /** Test-only DST mutant selector (`0` = production behavior). */
  var dstMutant: Int = 0

  private var capacity = DirectHandle.INITIAL_SLOT_CAPACITY
  private var tags = IntArray(capacity)
  private var states = ByteArray(capacity)
  private var kinds = ByteArray(capacity)
  private var auxMask = IntArray(capacity)
  private var surfaceOf = IntArray(capacity) { -1 }
  private var parentSlot = IntArray(capacity) { DirectHandle.NO_SLOT }
  private var children: Array<ArrayList<Int>?> = arrayOfNulls(capacity)

  // Committed layout + paint state mirrored per slot (used by hit-testing, FLIP, visual fence, and DST oracle).
  private var leftPx = IntArray(capacity)
  private var topPx = IntArray(capacity)
  private var rightPx = IntArray(capacity)
  private var bottomPx = IntArray(capacity)
  private var padL = FloatArray(capacity)
  private var padT = FloatArray(capacity)
  private var padR = FloatArray(capacity)
  private var padB = FloatArray(capacity)
  private var gone = BooleanArray(capacity)
  private var bg = IntArray(capacity)
  private var opacity = FloatArray(capacity) { 1f }
  private var tx = FloatArray(capacity)
  private var ty = FloatArray(capacity)
  private var sx = FloatArray(capacity) { 1f }
  private var sy = FloatArray(capacity) { 1f }
  private var rot = FloatArray(capacity)

  // Causal fencing: per-slot latest visual batch `txSeq` + property mask so an older queued structural
  // transaction can never clobber a newer visual update (prevents Red Team 3 Bug #2).
  private var visualSeq = LongArray(capacity)
  private var visualMask = IntArray(capacity)

  // Active UI-thread subsystem records keyed directly by slot (cleared atomically by `detachAllAux`).
  private var animActive = BooleanArray(capacity)
  private var interactiveActive = BooleanArray(capacity)
  private var touchActive = BooleanArray(capacity)
  private var scrollDriveActive = BooleanArray(capacity)
  private var kbDriveActive = BooleanArray(capacity)

  // O(1) dirty text bitset (replaces O(N) `ArrayList.contains`).
  private var dirtyTextBits = LongArray((capacity + 63) / 64)
  private val dirtyTextList = ArrayList<Int>(16)

  private val surfaces = HashMap<Int, SurfaceState>(4)
  private val scratch = CoreDecodedProps()
  private val pendingReclaims = ArrayList<Int>(32)

  private var liveCount = 0
  private var allocatedCount = 0
  private var exitingCount = 0

  fun capacity(): Int = capacity
  fun liveCount(): Int = liveCount
  fun exitingCount(): Int = exitingCount
  fun stateOfSlot(slot: Int): Byte = if (slot in 0 until capacity) states[slot] else DirectHandle.STATE_FREE
  fun tagOfSlot(slot: Int): Int = if (slot in 0 until capacity) tags[slot] else 0
  fun auxMaskOfSlot(slot: Int): Int = if (slot in 0 until capacity) auxMask[slot] else 0
  fun isHitTestable(slot: Int): Boolean = slot in 0 until capacity && states[slot] == DirectHandle.STATE_LIVE && !gone[slot]
  fun isA11yVisible(slot: Int): Boolean = slot in 0 until capacity && states[slot] == DirectHandle.STATE_LIVE && !gone[slot]
  fun frameOf(slot: Int): IntArray = intArrayOf(leftPx[slot], topPx[slot], rightPx[slot], bottomPx[slot])
  fun opacityOf(slot: Int): Float = opacity[slot]
  fun bgOf(slot: Int): Int = bg[slot]
  fun parentOf(slot: Int): Int = if (slot in 0 until capacity) parentSlot[slot] else DirectHandle.NO_SLOT
  fun childrenOf(slot: Int): List<Int> = children[slot]?.toList() ?: emptyList()
  fun rootChildrenOf(surfaceId: Int): List<Int> = surfaces[surfaceId]?.rootChildren?.toList() ?: emptyList()

  private fun ensureCapacity(slot: Int): Boolean {
    if (slot < 0 || slot >= DirectHandle.MAX_SLOTS) return false
    if (slot < capacity) return true
    var nextCap = capacity
    while (nextCap <= slot) nextCap = minOf(nextCap * 2, DirectHandle.MAX_SLOTS)
    tags = tags.copyOf(nextCap)
    states = states.copyOf(nextCap)
    kinds = kinds.copyOf(nextCap)
    auxMask = auxMask.copyOf(nextCap)
    val oldCap = capacity
    surfaceOf = surfaceOf.copyOf(nextCap).also { for (i in oldCap until nextCap) it[i] = -1 }
    parentSlot = parentSlot.copyOf(nextCap).also { for (i in oldCap until nextCap) it[i] = DirectHandle.NO_SLOT }
    children = children.copyOf(nextCap)
    leftPx = leftPx.copyOf(nextCap)
    topPx = topPx.copyOf(nextCap)
    rightPx = rightPx.copyOf(nextCap)
    bottomPx = bottomPx.copyOf(nextCap)
    padL = padL.copyOf(nextCap)
    padT = padT.copyOf(nextCap)
    padR = padR.copyOf(nextCap)
    padB = padB.copyOf(nextCap)
    gone = gone.copyOf(nextCap)
    bg = bg.copyOf(nextCap)
    opacity = opacity.copyOf(nextCap).also { for (i in oldCap until nextCap) it[i] = 1f }
    tx = tx.copyOf(nextCap)
    ty = ty.copyOf(nextCap)
    sx = sx.copyOf(nextCap).also { for (i in oldCap until nextCap) it[i] = 1f }
    sy = sy.copyOf(nextCap).also { for (i in oldCap until nextCap) it[i] = 1f }
    rot = rot.copyOf(nextCap)
    visualSeq = visualSeq.copyOf(nextCap)
    visualMask = visualMask.copyOf(nextCap)
    animActive = animActive.copyOf(nextCap)
    interactiveActive = interactiveActive.copyOf(nextCap)
    touchActive = touchActive.copyOf(nextCap)
    scrollDriveActive = scrollDriveActive.copyOf(nextCap)
    kbDriveActive = kbDriveActive.copyOf(nextCap)
    dirtyTextBits = dirtyTextBits.copyOf((nextCap + 63) / 64)
    capacity = nextCap
    return true
  }

  private fun resolveLiveOrAllocated(tag: Int): Int {
    if (!DirectHandle.isDirectTag(tag)) return DirectHandle.NO_SLOT
    val slot = DirectHandle.slotOf(tag)
    if (slot >= capacity) return DirectHandle.NO_SLOT
    val st = states[slot]
    if (st != DirectHandle.STATE_ALLOCATED && st != DirectHandle.STATE_LIVE) return DirectHandle.NO_SLOT
    if (tags[slot] != tag) return DirectHandle.NO_SLOT
    return slot
  }

  private fun markDirtyText(slot: Int) {
    val word = slot ushr 6
    val bit = 1L shl (slot and 63)
    if ((dirtyTextBits[word] and bit) == 0L) {
      dirtyTextBits[word] = dirtyTextBits[word] or bit
      dirtyTextList.add(slot)
      auxMask[slot] = auxMask[slot] or DirectHandle.AUX_DIRTY_TEXT
    }
  }

  private fun clearDirtyText(slot: Int) {
    val word = slot ushr 6
    val bit = 1L shl (slot and 63)
    dirtyTextBits[word] = dirtyTextBits[word] and bit.inv()
    auxMask[slot] = auxMask[slot] and DirectHandle.AUX_DIRTY_TEXT.inv()
  }

  // ---------------------------------------------------------------------------
  // Auxiliary subsystem lifecycle registration (single-point teardown via auxMask)
  // ---------------------------------------------------------------------------
  fun startAnimation(tag: Int): Boolean {
    val slot = resolveLiveOrAllocated(tag)
    if (slot == DirectHandle.NO_SLOT) return false
    animActive[slot] = true
    auxMask[slot] = auxMask[slot] or DirectHandle.AUX_ANIM
    return true
  }

  fun setInteractivePressed(tag: Int, active: Boolean): Boolean {
    val slot = resolveLiveOrAllocated(tag)
    if (slot == DirectHandle.NO_SLOT) return false
    interactiveActive[slot] = active
    if (active) auxMask[slot] = auxMask[slot] or DirectHandle.AUX_INTERACTIVE
    else auxMask[slot] = auxMask[slot] and DirectHandle.AUX_INTERACTIVE.inv()
    return true
  }

  fun onTouchCancel(tag: Int) {
    if (dstMutant == 9) return
    val slot = resolveLiveOrAllocated(tag)
    if (slot == DirectHandle.NO_SLOT) return
    interactiveActive[slot] = false
    touchActive[slot] = false
    auxMask[slot] = auxMask[slot] and (DirectHandle.AUX_INTERACTIVE or DirectHandle.AUX_TOUCH_ACTIVE).inv()
    backend.onClearTouchTarget(slot)
  }

  fun attachTouchPointer(tag: Int): Boolean {
    val slot = resolveLiveOrAllocated(tag)
    if (slot == DirectHandle.NO_SLOT) return false
    touchActive[slot] = true
    auxMask[slot] = auxMask[slot] or DirectHandle.AUX_TOUCH_ACTIVE
    return true
  }

  fun attachScrollDrive(tag: Int): Boolean {
    val slot = resolveLiveOrAllocated(tag)
    if (slot == DirectHandle.NO_SLOT) return false
    scrollDriveActive[slot] = true
    auxMask[slot] = auxMask[slot] or DirectHandle.AUX_SCROLL_DRIVE
    return true
  }

  /** Single-point teardown: clears EVERY attached auxiliary subsystem recorded in `auxMask[slot]`. */
  private fun detachAllAux(slot: Int) {
    val mask = auxMask[slot]
    if (mask == DirectHandle.AUX_NONE) return
    if ((mask and DirectHandle.AUX_ANIM) != 0 && dstMutant != 1) {
      animActive[slot] = false
    }
    if ((mask and DirectHandle.AUX_SCROLL_DRIVE) != 0) {
      scrollDriveActive[slot] = false
    }
    if ((mask and DirectHandle.AUX_KB_DRIVE) != 0) {
      kbDriveActive[slot] = false
    }
    if ((mask and DirectHandle.AUX_INTERACTIVE) != 0 && dstMutant != 9) {
      interactiveActive[slot] = false
    }
    if ((mask and DirectHandle.AUX_TOUCH_ACTIVE) != 0) {
      touchActive[slot] = false
      backend.onClearTouchTarget(slot)
    }
    if ((mask and DirectHandle.AUX_FOREIGN) != 0) {
      slotHost?.onSlotDropped(slot, tags[slot])
    }
    if ((mask and DirectHandle.AUX_DIRTY_TEXT) != 0) {
      clearDirtyText(slot)
    }
    auxMask[slot] = if (dstMutant == 1 && animActive[slot]) {
      DirectHandle.AUX_ANIM
    } else if (dstMutant == 9 && interactiveActive[slot]) {
      DirectHandle.AUX_INTERACTIVE
    } else {
      DirectHandle.AUX_NONE
    }
  }

  /**
   * Transitions a slot into `EXITING` (e.g. a popped screen playing an exit animation) OR finishes teardown directly
   * to `FREE` and queues `slot` into [pendingReclaims] for C++/JS reclamation.
   */
  private fun deleteSlot(slot: Int, startExitTransition: Boolean) {
    val prev = states[slot]
    if (prev == DirectHandle.STATE_FREE) return
    if (prev == DirectHandle.STATE_ALLOCATED) allocatedCount--
    else if (prev == DirectHandle.STATE_LIVE) liveCount--
    else if (prev == DirectHandle.STATE_EXITING) exitingCount--

    // Unlink any parent pointer if still attached.
    val p = parentSlot[slot]
    if (p != DirectHandle.NO_SLOT) {
      children[p]?.remove(slot)
      parentSlot[slot] = DirectHandle.NO_SLOT
    } else {
      surfaces[surfaceOf[slot]]?.rootChildren?.remove(slot)
    }
    // Detach any remaining children links.
    children[slot]?.let { list ->
      for (k in 0 until list.size) {
        val ch = list[k]
        if (parentSlot[ch] == slot) parentSlot[ch] = DirectHandle.NO_SLOT
      }
      list.clear()
    }

    if (startExitTransition && prev == DirectHandle.STATE_LIVE) {
      // First-class EXITING state: immediately invisible to JS/touches/a11y/anim, pinned until `finishExit(slot)`.
      detachAllAux(slot)
      states[slot] = DirectHandle.STATE_EXITING
      exitingCount++
      backend.onExitingStarted(slot)
      return
    }
    finalizeSlotToFree(slot)
  }

  /** Completes an `EXITING` transition and queues [slot] for reclamation back to C++/JS. */
  fun finishExit(slot: Int): IntArray {
    if (slot !in 0 until capacity || states[slot] != DirectHandle.STATE_EXITING) return IntArray(0)
    exitingCount--
    finalizeSlotToFree(slot)
    return drainPendingReclaims()
  }

  private fun finalizeSlotToFree(slot: Int) {
    detachAllAux(slot)
    val k = kinds[slot].toInt()
    backend.destroyView(slot, k)
    states[slot] = DirectHandle.STATE_FREE
    kinds[slot] = DirectHandle.KIND_SKIP.toByte()
    tags[slot] = 0
    surfaceOf[slot] = -1
    parentSlot[slot] = DirectHandle.NO_SLOT
    leftPx[slot] = 0; topPx[slot] = 0; rightPx[slot] = 0; bottomPx[slot] = 0
    padL[slot] = 0f; padT[slot] = 0f; padR[slot] = 0f; padB[slot] = 0f
    gone[slot] = false
    bg[slot] = 0; opacity[slot] = 1f
    tx[slot] = 0f; ty[slot] = 0f; sx[slot] = 1f; sy[slot] = 1f; rot[slot] = 0f
    visualSeq[slot] = 0L; visualMask[slot] = 0
    pendingReclaims.add(slot)
  }

  private fun drainPendingReclaims(): IntArray {
    if (pendingReclaims.isEmpty()) return IntArray(0)
    val out = IntArray(pendingReclaims.size) { pendingReclaims[it] }
    pendingReclaims.clear()
    return out
  }

  /** Sweeps all remaining `ALLOCATED | LIVE | EXITING` slots of [surfaceId] cleanly to `FREE`. */
  fun stopSurface(surfaceId: Int): IntArray {
    for (slot in 0 until capacity) {
      if (states[slot] != DirectHandle.STATE_FREE && surfaceOf[slot] == surfaceId) {
        deleteSlot(slot, startExitTransition = false)
      }
    }
    surfaces.remove(surfaceId)
    return drainPendingReclaims()
  }

  /**
   * Applies a causal visual-only update batch `[count, tag, nRecs, recId, payload...]` with sequence [txSeq].
   * Updates `visualSeq[slot]`/`visualMask[slot]` so older structural commits cannot clobber newer paint values.
   */
  fun applyVisualBatch(txSeq: Long, ints: IntArray): Boolean {
    if (ints.isEmpty()) return true
    var i = 0
    val viewCount = ints[i++]
    if (viewCount < 0) return false
    for (v in 0 until viewCount) {
      if (i + 2 > ints.size) return false
      val tag = ints[i++]
      val nRecs = ints[i++]
      val slot = resolveLiveOrAllocated(tag)
      var newBg: Int? = null
      var newOpacity: Float? = null
      var newTx: Float? = null; var newTy: Float? = null; var newSx: Float? = null; var newSy: Float? = null; var newRot: Float? = null
      var mask = 0
      for (r in 0 until nRecs) {
        if (i >= ints.size) return false
        when (ints[i++]) {
          1 -> { if (i >= ints.size) return false; newBg = ints[i++]; mask = mask or 1 }
          2 -> { if (i >= ints.size) return false; newOpacity = Float.fromBits(ints[i++]); mask = mask or 2 }
          6 -> {
            if (i + 5 > ints.size) return false
            newTx = Float.fromBits(ints[i++]); newTy = Float.fromBits(ints[i++])
            newSx = Float.fromBits(ints[i++]); newSy = Float.fromBits(ints[i++])
            newRot = Float.fromBits(ints[i++]); mask = mask or 4
          }
          else -> return false
        }
      }
      if (slot != DirectHandle.NO_SLOT && (dstMutant == 2 || txSeq >= visualSeq[slot])) {
        if (newBg != null) bg[slot] = newBg
        if (newOpacity != null) opacity[slot] = newOpacity
        if (newTx != null) {
          tx[slot] = newTx; ty[slot] = newTy!!; sx[slot] = newSx!!; sy[slot] = newSy!!; rot[slot] = newRot!!
        }
        if (dstMutant != 2) {
          visualSeq[slot] = txSeq
          visualMask[slot] = visualMask[slot] or mask
        }
        backend.applyVisual(slot, newBg, newOpacity, newTx, newTy, newSx, newSy, newRot)
      }
    }
    return true
  }

  /**
   * Executes one full binary transaction (`OP_CREATE..OP_END`) emitted by `DirectEngineCore::commit`.
   * Strictly fail-closed on truncated streams, OOB string indices, or topological violations.
   */
  fun applyBatch(
    surfaceId: Int,
    txSeq: Long,
    ops: IntArray,
    strings: Array<String>,
    startExitOnScreenDelete: Boolean = false,
  ): ApplyResult {
    val surf = surfaces.getOrPut(surfaceId) { SurfaceState(surfaceId) }
    if (!surf.firstMountApplied) {
      surf.firstMountApplied = true
      backend.onFirstMountApplied(surfaceId)
    }

    var create = 0; var delete = 0; var insert = 0; var remove = 0; var update = 0; var layout = 0
    var i = 0
    val n = ops.size
    val p = scratch

    try {
      loop@ while (i < n) {
        when (ops[i++]) {
          DirectHandle.OP_CREATE -> {
            if (i + 3 > n) return ApplyResult(Status.TRUNCATED_OR_INVALID_WIRE, drainPendingReclaims())
            val tag = ops[i++]; val kind = ops[i++]; val nProps = ops[i++]
            if (!DirectHandle.isDirectTag(tag) || kind <= 0 || kind > DirectHandle.MAX_KIND) {
              return ApplyResult(Status.STALE_HANDLE, drainPendingReclaims())
            }
            val slot = DirectHandle.slotOf(tag)
            if (!ensureCapacity(slot)) return ApplyResult(Status.CAPACITY_EXCEEDED, drainPendingReclaims())
            if (states[slot] != DirectHandle.STATE_FREE) {
              return ApplyResult(Status.TOPOLOGY_VIOLATION, drainPendingReclaims())
            }
            val next = CoreWireDecoder.decode(ops, i, nProps, strings, p, skipStringBoundsCheck = dstMutant == 6)
            if (next < 0) return ApplyResult(Status.TRUNCATED_OR_INVALID_WIRE, drainPendingReclaims())
            i = next

            tags[slot] = tag
            states[slot] = DirectHandle.STATE_ALLOCATED
            kinds[slot] = kind.toByte()
            auxMask[slot] = if (kind == DirectHandle.KIND_FOREIGN) DirectHandle.AUX_FOREIGN else DirectHandle.AUX_NONE
            surfaceOf[slot] = surfaceId
            parentSlot[slot] = DirectHandle.NO_SLOT
            allocatedCount++

            applyDecodedPaint(slot, txSeq, p)
            backend.createView(slot, tag, kind, p)
            backend.applyProps(slot, kind, p, isCreate = true)
            if (kind == DirectHandle.KIND_TEXT && p.textSeen) markDirtyText(slot)
            if (kind == DirectHandle.KIND_FOREIGN) slotHost?.onSlotCreated(slot, tag)
            create++
          }

          DirectHandle.OP_DELETE -> {
            if (i >= n) return ApplyResult(Status.TRUNCATED_OR_INVALID_WIRE, drainPendingReclaims())
            val tag = ops[i++]
            val slot = resolveLiveOrAllocated(tag)
            if (slot != DirectHandle.NO_SLOT) {
              val isScreen = kinds[slot].toInt() == DirectHandle.KIND_SCREEN
              deleteSlot(slot, startExitTransition = startExitOnScreenDelete && isScreen)
            }
            delete++
          }

          DirectHandle.OP_INSERT -> {
            if (i + 3 > n) return ApplyResult(Status.TRUNCATED_OR_INVALID_WIRE, drainPendingReclaims())
            val parentTag = ops[i++]; val childTag = ops[i++]; val index = ops[i++]
            val childSlot = resolveLiveOrAllocated(childTag)
            if (childSlot == DirectHandle.NO_SLOT || index < 0) {
              return ApplyResult(Status.TOPOLOGY_VIOLATION, drainPendingReclaims())
            }
            // If child was still attached elsewhere, detach first unless Mutant #3 tests double-parent failure.
            val prevParent = parentSlot[childSlot]
            if (prevParent != DirectHandle.NO_SLOT && dstMutant != 3) {
              children[prevParent]?.remove(childSlot)
              parentSlot[childSlot] = DirectHandle.NO_SLOT
            }
            if (states[childSlot] == DirectHandle.STATE_ALLOCATED) {
              allocatedCount--
              liveCount++
              states[childSlot] = DirectHandle.STATE_LIVE
            }
            if (parentTag == surfaceId) {
              val clamped = minOf(index, surf.rootChildren.size)
              surf.rootChildren.add(clamped, childSlot)
              parentSlot[childSlot] = DirectHandle.NO_SLOT
              backend.insertRootChild(surfaceId, childSlot, clamped)
            } else {
              val pSlot = resolveLiveOrAllocated(parentTag)
              if (pSlot == DirectHandle.NO_SLOT) {
                return ApplyResult(Status.TOPOLOGY_VIOLATION, drainPendingReclaims())
              }
              val list = children[pSlot] ?: ArrayList<Int>(4).also { children[pSlot] = it }
              val clamped = minOf(index, list.size)
              list.add(clamped, childSlot)
              parentSlot[childSlot] = pSlot
              backend.insertChild(pSlot, childSlot, clamped)
            }
            insert++
          }

          DirectHandle.OP_REMOVE -> {
            if (i + 3 > n) return ApplyResult(Status.TRUNCATED_OR_INVALID_WIRE, drainPendingReclaims())
            val parentTag = ops[i++]; val childTag = ops[i++]; val index = ops[i++]
            val childSlot = resolveLiveOrAllocated(childTag)
            if (childSlot == DirectHandle.NO_SLOT) {
              // If DELETE preceded REMOVE (Mutant #3), fail loud as a topology violation!
              return ApplyResult(Status.TOPOLOGY_VIOLATION, drainPendingReclaims())
            }
            if (parentTag == surfaceId) {
              val idx = if (index in surf.rootChildren.indices && surf.rootChildren[index] == childSlot) index else surf.rootChildren.indexOf(childSlot)
              if (idx >= 0) {
                surf.rootChildren.removeAt(idx)
                backend.removeRootChild(surfaceId, childSlot, idx)
              }
            } else {
              val pSlot = resolveLiveOrAllocated(parentTag)
              if (pSlot == DirectHandle.NO_SLOT) {
                return ApplyResult(Status.TOPOLOGY_VIOLATION, drainPendingReclaims())
              }
              val list = children[pSlot]
              if (list != null) {
                val idx = if (index in list.indices && list[index] == childSlot) index else list.indexOf(childSlot)
                if (idx >= 0) {
                  list.removeAt(idx)
                  parentSlot[childSlot] = DirectHandle.NO_SLOT
                  backend.removeChild(pSlot, childSlot, idx)
                }
              }
            }
            remove++
          }

          DirectHandle.OP_UPDATE_PROPS -> {
            if (i + 3 > n) return ApplyResult(Status.TRUNCATED_OR_INVALID_WIRE, drainPendingReclaims())
            val tag = ops[i++]; val kind = ops[i++]; val nProps = ops[i++]
            val next = CoreWireDecoder.decode(ops, i, nProps, strings, p, skipStringBoundsCheck = dstMutant == 6)
            if (next < 0) return ApplyResult(Status.TRUNCATED_OR_INVALID_WIRE, drainPendingReclaims())
            i = next
            val slot = resolveLiveOrAllocated(tag)
            if (slot != DirectHandle.NO_SLOT) {
              applyDecodedPaint(slot, txSeq, p)
              backend.applyProps(slot, kind, p, isCreate = false)
              if (kind == DirectHandle.KIND_TEXT && p.textSeen) markDirtyText(slot)
            }
            update++
          }

          DirectHandle.OP_UPDATE_STATE -> {
            if (i + 3 > n) return ApplyResult(Status.TRUNCATED_OR_INVALID_WIRE, drainPendingReclaims())
            val tag = ops[i++]; val kind = ops[i++]; val nProps = ops[i++]
            val next = CoreWireDecoder.decode(ops, i, nProps, strings, p, skipStringBoundsCheck = dstMutant == 6)
            if (next < 0) return ApplyResult(Status.TRUNCATED_OR_INVALID_WIRE, drainPendingReclaims())
            i = next
            val slot = resolveLiveOrAllocated(tag)
            if (slot != DirectHandle.NO_SLOT) {
              backend.applyState(slot, kind, p)
              if (kind == DirectHandle.KIND_TEXT) markDirtyText(slot)
            }
            update++
          }

          DirectHandle.OP_UPDATE_LAYOUT -> {
            if (i + 10 > n) return ApplyResult(Status.TRUNCATED_OR_INVALID_WIRE, drainPendingReclaims())
            val tag = ops[i]
            val slot = resolveLiveOrAllocated(tag)
            if (slot != DirectHandle.NO_SLOT) {
              val x = Float.fromBits(ops[i + 1])
              val y = Float.fromBits(ops[i + 2])
              val w = Float.fromBits(ops[i + 3])
              val h = Float.fromBits(ops[i + 4])
              // Edge-snapped pixel rounding (matches MountingManager.kt:834-835); Mutant #4 uses naive round(w).
              val l = x.roundToInt()
              val t = y.roundToInt()
              val r = if (dstMutant == 4) l + w.roundToInt() else (x + w).roundToInt()
              val b = if (dstMutant == 4) t + h.roundToInt() else (y + h).roundToInt()
              val pl = Float.fromBits(ops[i + 5])
              val pt = Float.fromBits(ops[i + 6])
              val pr = Float.fromBits(ops[i + 7])
              val pb = Float.fromBits(ops[i + 8])
              val isGone = ops[i + 9] == 1

              val sizeChanged = (r - l) != (rightPx[slot] - leftPx[slot]) || (b - t) != (bottomPx[slot] - topPx[slot])
              val padChanged = pl != padL[slot] || pt != padT[slot] || pr != padR[slot] || pb != padB[slot]
              leftPx[slot] = l; topPx[slot] = t; rightPx[slot] = r; bottomPx[slot] = b
              padL[slot] = pl; padT[slot] = pt; padR[slot] = pr; padB[slot] = pb
              gone[slot] = isGone

              backend.applyLayout(slot, l, t, r, b, pl, pt, pr, pb, isGone)
              if (kinds[slot].toInt() == DirectHandle.KIND_TEXT && (sizeChanged || padChanged)) {
                markDirtyText(slot)
              }
              if (kinds[slot].toInt() == DirectHandle.KIND_FOREIGN) {
                val rw = floor(x + w + 0.5f).toInt() - floor(x + 0.5f).toInt()
                val rh = floor(y + h + 0.5f).toInt() - floor(y + 0.5f).toInt()
                slotHost?.onSlotResized(slot, tag, rw, rh)
              }
            }
            i += 10
            layout++
          }

          DirectHandle.OP_END -> break@loop
          else -> return ApplyResult(Status.TRUNCATED_OR_INVALID_WIRE, drainPendingReclaims())
        }
      }

      // Rebuild all dirty texts in one pass (O(dirty), zero duplicates via bitset).
      for (k in 0 until dirtyTextList.size) {
        val slot = dirtyTextList[k]
        if (states[slot] == DirectHandle.STATE_LIVE || states[slot] == DirectHandle.STATE_ALLOCATED) {
          backend.rebuildText(slot)
        }
        clearDirtyText(slot)
      }
    } finally {
      dirtyTextList.clear()
    }

    return ApplyResult(Status.OK, drainPendingReclaims(), create, delete, insert, remove, update, layout)
  }

  private fun applyDecodedPaint(slot: Int, txSeq: Long, p: CoreDecodedProps) {
    // Respect causal fence: if a newer `applyVisualBatch` already wrote bg/opacity/transform,
    // an older structural commit does NOT clobber those masked fields (unless Mutant #2 is active).
    val olderThanVisual = dstMutant != 2 && txSeq < visualSeq[slot]
    val mask = if (olderThanVisual) visualMask[slot] else 0
    if (p.hasBg && (mask and 1) == 0) bg[slot] = p.bg
    if (p.hasOpacity && (mask and 2) == 0) opacity[slot] = p.opacity
    if (p.hasTransform && (mask and 4) == 0) {
      tx[slot] = p.tx; ty[slot] = p.ty; sx[slot] = p.sx; sy[slot] = p.sy; rot[slot] = p.rot
    }
    if (!olderThanVisual && txSeq >= visualSeq[slot]) {
      visualMask[slot] = 0
    }
  }

  /** Universal TigerStyle arena invariant check (runs after every step in single-seed E2E DST). */
  fun assertInvariants() {
    var cAlloc = 0; var cLive = 0; var cExit = 0
    for (s in 0 until capacity) {
      when (states[s]) {
        DirectHandle.STATE_FREE -> {
          check(tags[s] == 0) { "FREE slot $s still has tag=${tags[s]}" }
          check(auxMask[s] == DirectHandle.AUX_NONE) { "FREE slot $s leaked auxMask=${auxMask[s]}" }
          check(!animActive[s] && !interactiveActive[s] && !touchActive[s] && !scrollDriveActive[s]) {
            "FREE slot $s leaked active aux state (anim=${animActive[s]} interactive=${interactiveActive[s]} touch=${touchActive[s]})"
          }
          check(parentSlot[s] == DirectHandle.NO_SLOT) { "FREE slot $s still has parent=${parentSlot[s]}" }
          check(children[s].isNullOrEmpty()) { "FREE slot $s still has children" }
        }
        DirectHandle.STATE_ALLOCATED -> {
          check(DirectHandle.isDirectTag(tags[s])) { "ALLOCATED slot $s has invalid tag=${tags[s]}" }
          cAlloc++
        }
        DirectHandle.STATE_LIVE -> {
          check(DirectHandle.isDirectTag(tags[s])) { "LIVE slot $s has invalid tag=${tags[s]}" }
          val p = parentSlot[s]
          if (p != DirectHandle.NO_SLOT) {
            check(states[p] == DirectHandle.STATE_LIVE || states[p] == DirectHandle.STATE_ALLOCATED) {
              "LIVE slot $s parent $p is in state ${states[p]}"
            }
          }
          cLive++
        }
        DirectHandle.STATE_EXITING -> {
          check(!isHitTestable(s) && !isA11yVisible(s)) { "EXITING slot $s must not be hit-testable or a11y-visible" }
          check(auxMask[s] == DirectHandle.AUX_NONE) { "EXITING slot $s leaked auxMask=${auxMask[s]}" }
          cExit++
        }
      }
    }
    check(cAlloc == allocatedCount && cLive == liveCount && cExit == exitingCount) {
      "slot count mismatch alloc=$cAlloc/$allocatedCount live=$cLive/$liveCount exit=$cExit/$exitingCount"
    }
  }

  /** Deterministic 64-bit FNV-1a digest over dense arena arrays with exact IEEE-754 float bits. */
  fun stateDigest64(): Long {
    var h = -3750763034362895579L // 0xcbf29ce484222325
    fun mix(v: Long) {
      var x = v
      for (b in 0 until 8) {
        h = (h xor (x and 0xFFL)) * 1099511628211L
        x = x ushr 8
      }
    }
    fun fbits(f: Float): Int = if (f.isNaN()) 0x7FC00000 else if (f == 0f) 0 else f.toRawBits()
    mix((liveCount.toLong() shl 32) or exitingCount.toLong())
    for (s in 0 until capacity) {
      val st = states[s]
      if (st == DirectHandle.STATE_FREE) continue
      mix((s.toLong() shl 32) or (tags[s].toLong() and 0xFFFFFFFFL))
      mix((st.toLong() shl 16) or (kinds[s].toLong() shl 8) or auxMask[s].toLong())
      mix((leftPx[s].toLong() shl 32) or (topPx[s].toLong() and 0xFFFFFFFFL))
      mix((rightPx[s].toLong() shl 32) or (bottomPx[s].toLong() and 0xFFFFFFFFL))
      mix((bg[s].toLong() shl 32) or (fbits(opacity[s]).toLong() and 0xFFFFFFFFL))
      mix((fbits(tx[s]).toLong() shl 32) or (fbits(ty[s]).toLong() and 0xFFFFFFFFL))
      mix((if (gone[s]) 1L else 0L) or ((parentSlot[s].toLong() and 0xFFFFFFFFL) shl 1))
    }
    return h
  }
}
