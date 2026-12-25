package expo.modules.svelteengine

import android.os.Handler
import android.os.Looper
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewGroup
import expo.modules.svelteengine.views.EngineHScroll
import expo.modules.svelteengine.views.EngineList
import expo.modules.svelteengine.views.EngineNode
import expo.modules.svelteengine.views.EngineRoot
import expo.modules.svelteengine.views.EngineScroll
import kotlin.math.hypot
import kotlin.math.max

/**
 * Native UI-thread gesture arena (`EngineGestureHost`) integrated into [EngineRoot], backed by
 * shared C++20 `core/rules/GestureArenaCore.h` via [GestureArenaCoreJni].
 *
 * Drives Pan, Tap/DoubleTap, LongPress, and Pinch with direct UI-thread [MotionGraph] writes,
 * synchronous descendant scroll-top checks (`onlyWhenScrollTop`), unified `MAX_GESTURES = 512`,
 * and zero per-touch allocations.
 */
class EngineGestureHost(
  private val motion: MotionGraph,
) {
  var native: SvelteEngineNative? = null

  private var handle: Long = GestureArenaCoreJni.create()
  private var specCount = 0

  // Active gesture candidates for the current touch sequence (fixed bounded flat arrays, 0 allocs)
  private val candGestureIds = IntArray(16)
  private val candTags = IntArray(16)
  private val candTypes = IntArray(16)
  private val candFlags = IntArray(16)
  private val candMaxPointers = IntArray(16)
  private val candDriveTxId = IntArray(16)
  private val candDriveTyId = IntArray(16)
  private val candNumberOfTaps = IntArray(16)
  private val candDurationMs = IntArray(16)
  private val candMaxDistDp = FloatArray(16)
  private val candPinchScaleId = IntArray(16)
  private val candPinchFocalXId = IntArray(16)
  private val candPinchFocalYId = IntArray(16)
  private val candPinchMinScale = FloatArray(16)
  private val candPinchMaxScale = FloatArray(16)
  private val candViews = arrayOfNulls<View>(16)
  private val candFailed = BooleanArray(16)
  private val candStartTxVal = FloatArray(16)
  private val candStartTyVal = FloatArray(16)
  private val candStartDxDp = FloatArray(16)
  private val candStartDyDp = FloatArray(16)
  private val candArmed = IntArray(16)
  private var candCount = 0

  // Pre-allocated zero-alloc JNI out-buffers
  private val metaInts = IntArray(GestureArenaCoreJni.META_INTS)
  private val metaFloats = FloatArray(GestureArenaCoreJni.META_FLOATS)
  private val panDriveInts = IntArray(GestureArenaCoreJni.PAN_DRIVE_INTS)
  private val panDriveFloats = FloatArray(GestureArenaCoreJni.PAN_DRIVE_FLOATS)

  private var activeCandIndex = -1
  private var activePointerId = MotionEvent.INVALID_POINTER_ID
  private var downRawX = 0f
  private var downRawY = 0f
  private var downTimeMs = 0L
  private var lastRawX = 0f
  private var lastRawY = 0f
  private var tracker: VelocityTracker? = null

  // Pinch state
  private var pinchActive = false
  private var pinchStartSpan = 0f
  private var pinchStartScale = 1f
  private var pinchLastScale = 1f
  private var pinchFocalX = 0f
  private var pinchFocalY = 0f

  // Double-tap memory
  private var lastTapGestureId = 0
  private var lastTapUpMs = 0L
  private var lastTapX = 0f
  private var lastTapY = 0f

  // Long-press timer
  private val main = Handler(Looper.getMainLooper())
  private var pendingLongPressCand = -1
  private var pendingLongPressRoot: EngineRoot? = null
  private val longPressRunnable = Runnable { fireLongPress() }

  // Reusable zero-alloc scratch for screen-to-local coordinates
  private val scratchLoc = IntArray(2)
  private var scratchLocalX = 0f
  private var scratchLocalY = 0f

  val hasGestures: Boolean get() = specCount > 0 && handle != 0L
  val isActive: Boolean get() = activeCandIndex >= 0

  /** Applies packed typed batch from `__svelteDirectEngine.gestureBatch(ints, floats)` on UI thread. */
  fun applyBatch(ints: IntArray, floats: FloatArray) {
    val h = handle
    if (h == 0L || ints.isEmpty()) return
    specCount = GestureArenaCoreJni.applyBatch(h, ints, floats)
  }

  fun viewDeleted(tag: Int) {
    val h = handle
    if (h != 0L && specCount > 0) {
      specCount = GestureArenaCoreJni.detachTag(h, tag)
    }
    var activeDeleted = false
    for (i in 0 until candCount) {
      val v = candViews[i]
      if ((v as? EngineNode)?.node?.tag == tag) {
        candFailed[i] = true
        candViews[i] = null
        if (i == pendingLongPressCand) cancelLongPress()
        if (i == activeCandIndex) activeDeleted = true
      }
    }
    if (activeDeleted) {
      resetSession()
    }
    lastTapGestureId = 0
  }

  fun clear() {
    cancelLongPress()
    recycleTracker()
    val h = handle
    if (h != 0L) GestureArenaCoreJni.clear(h)
    specCount = 0
    resetSession()
  }

  /** Tears down the native C++20 `GestureArenaCore` store on `MountingManager.destroy()`. */
  fun destroy() {
    clear()
    val h = handle
    if (h != 0L) {
      handle = 0L
      GestureArenaCoreJni.destroy(h)
    }
  }

  /** Cancels any pending/active native gesture when an outer view (`EngineStack`/`EngineSwipeRow`/`EngineList`) claims touch lock. */
  fun onDisallowIntercept() {
    if (activeCandIndex >= 0) return // We requested the touch lock.
    cancelLongPress()
    for (i in 0 until candCount) candFailed[i] = true
  }

  /**
   * Called by [EngineRoot.dispatchTouchEvent] for every touch event when [hasGestures] is true.
   * Returns `true` when an active native gesture owns the touch stream (cancelling Pressables & children).
   */
  fun onTouchEvent(root: EngineRoot, target: View?, ev: MotionEvent, density: Float): Boolean {
    val h = handle
    if (h == 0L || specCount == 0) return false
    val invD = if (density > 0f) 1f / density else 1f
    val action = ev.actionMasked

    when (action) {
      MotionEvent.ACTION_DOWN -> {
        resetSession()
        if (target == null) return false
        activePointerId = ev.getPointerId(0)
        downRawX = ev.rawX
        downRawY = ev.rawY
        lastRawX = ev.rawX
        lastRawY = ev.rawY
        downTimeMs = ev.eventTime
        tracker = VelocityTracker.obtain().also { it.addMovement(ev) }
        collectCandidates(h, root, target, ev, invD)
        scheduleLongPressIfPresent(root)
        return false
      }
      MotionEvent.ACTION_POINTER_DOWN -> {
        tracker?.addMovement(ev)
        if (ev.pointerCount == 2) {
          for (i in 0 until candCount) {
            if (candFailed[i] || !isCandEnabled(i) || candTypes[i] != GestureArenaCoreJni.TYPE_PINCH) continue
            cancelLongPress()
            val span = pointerSpan(ev)
            if (span > 1f) {
              activeCandIndex = i
              pinchActive = true
              pinchStartSpan = span
              val scId = candPinchScaleId[i]
              pinchStartScale = if (scId > 0) motion.readValue(scId).let { if (it > 0.01f) it else 1f } else 1f
              pinchLastScale = pinchStartScale
              val focalRawX = ev.rawX - ev.getX(0) + (ev.getX(0) + ev.getX(1)) * 0.5f
              val focalRawY = ev.rawY - ev.getY(0) + (ev.getY(0) + ev.getY(1)) * 0.5f
              computeLocalDp(candViews[i], focalRawX, focalRawY, invD)
              pinchFocalX = scratchLocalX
              pinchFocalY = scratchLocalY
              lastRawX = focalRawX
              lastRawY = focalRawY
              root.cancelActiveTouch()
              emit(i, GestureArenaCoreJni.PHASE_ACTIVE, 0, 0f, 0f, 0f, 0f, pinchFocalX, pinchFocalY, pinchStartScale, focalRawY * invD)
              return true
            }
          }
          // Fail single-pointer pans when a second finger lands.
          for (i in 0 until candCount) {
            if (i != activeCandIndex && candTypes[i] == GestureArenaCoreJni.TYPE_PAN && candMaxPointers[i] == 1) {
              candFailed[i] = true
            }
          }
        }
        return activeCandIndex >= 0
      }
      MotionEvent.ACTION_MOVE -> {
        if (candCount == 0) return false
        tracker?.addMovement(ev)
        if (pinchActive && activeCandIndex >= 0) {
          val i = activeCandIndex
          if (ev.pointerCount >= 2) {
            val span = pointerSpan(ev)
            val nextScale = GestureArenaCoreJni.clampPinchScale(
              pinchStartScale, span / max(1f, pinchStartSpan), candPinchMinScale[i], candPinchMaxScale[i],
            )
            pinchLastScale = nextScale
            val focalRawX = ev.rawX - ev.getX(0) + (ev.getX(0) + ev.getX(1)) * 0.5f
            val focalRawY = ev.rawY - ev.getY(0) + (ev.getY(0) + ev.getY(1)) * 0.5f
            computeLocalDp(candViews[i], focalRawX, focalRawY, invD)
            pinchFocalX = scratchLocalX
            pinchFocalY = scratchLocalY
            lastRawX = focalRawX
            lastRawY = focalRawY
            if (candPinchScaleId[i] > 0) motion.setFromGesture(candPinchScaleId[i], nextScale)
            if (candPinchFocalXId[i] > 0) motion.setFromGesture(candPinchFocalXId[i], pinchFocalX)
            if (candPinchFocalYId[i] > 0) motion.setFromGesture(candPinchFocalYId[i], pinchFocalY)
            if (shouldEmitUpdates(i)) {
              emit(i, GestureArenaCoreJni.PHASE_UPDATE, 0, 0f, 0f, 0f, 0f, pinchFocalX, pinchFocalY, nextScale, focalRawY * invD)
            }
          }
          return true
        }

        val pIdx = if (activePointerId != MotionEvent.INVALID_POINTER_ID) ev.findPointerIndex(activePointerId) else 0
        if (pIdx < 0) return activeCandIndex >= 0
        val curRawX = ev.rawX + (ev.getX(pIdx) - ev.getX(0))
        val curRawY = ev.rawY + (ev.getY(pIdx) - ev.getY(0))
        lastRawX = curRawX
        lastRawY = curRawY
        val dxDp = (curRawX - downRawX) * invD
        val dyDp = (curRawY - downRawY) * invD

        // Cancel pending long-press if finger drifted outside slop.
        if (pendingLongPressCand >= 0) {
          val lpIdx = pendingLongPressCand
          if (hypot(dxDp.toDouble(), dyDp.toDouble()).toFloat() > candMaxDistDp[lpIdx]) {
            candFailed[lpIdx] = true
            cancelLongPress()
          }
        }

        if (activeCandIndex >= 0) {
          val i = activeCandIndex
          val type = candTypes[i]
          if (type == GestureArenaCoreJni.TYPE_PAN) {
            applyPanDrive(h, i, dxDp, dyDp, candViews[i])
            if (shouldEmitUpdates(i)) {
              computeLocalDp(candViews[i], curRawX, curRawY, invD)
              emit(i, GestureArenaCoreJni.PHASE_UPDATE, candArmed[i], dxDp, dyDp, 0f, 0f, scratchLocalX, scratchLocalY, 1f, curRawY * invD)
            }
          } else if (type == GestureArenaCoreJni.TYPE_LONG_PRESS && shouldEmitUpdates(i)) {
            computeLocalDp(candViews[i], curRawX, curRawY, invD)
            emit(i, GestureArenaCoreJni.PHASE_UPDATE, 0, dxDp, dyDp, 0f, 0f, scratchLocalX, scratchLocalY, 1f, curRawY * invD)
          }
          return true
        }

        // Arbitrate waiting Pan candidates innermost-first.
        for (i in 0 until candCount) {
          if (candFailed[i] || candTypes[i] != GestureArenaCoreJni.TYPE_PAN) continue
          when (GestureArenaCoreJni.evaluatePanMove(h, candGestureIds[i], dxDp, dyDp)) {
            GestureArenaCoreJni.PAN_FAIL -> candFailed[i] = true
            GestureArenaCoreJni.PAN_ACTIVATE -> {
              cancelLongPress()
              activeCandIndex = i
              candStartTxVal[i] = if (candDriveTxId[i] > 0) motion.readValue(candDriveTxId[i]) else 0f
              candStartTyVal[i] = if (candDriveTyId[i] > 0) motion.readValue(candDriveTyId[i]) else 0f
              candStartDxDp[i] = dxDp
              candStartDyDp[i] = dyDp
              candArmed[i] = 0
              root.cancelActiveTouch()
              candViews[i]?.parent?.requestDisallowInterceptTouchEvent(true)
              computeLocalDp(candViews[i], curRawX, curRawY, invD)
              emit(i, GestureArenaCoreJni.PHASE_ACTIVE, 0, dxDp, dyDp, 0f, 0f, scratchLocalX, scratchLocalY, 1f, curRawY * invD)
              applyPanDrive(h, i, dxDp, dyDp, candViews[i])
              return true
            }
          }
        }
        return false
      }
      MotionEvent.ACTION_POINTER_UP -> {
        if (candCount == 0) return false
        tracker?.addMovement(ev)
        val liftedIndex = ev.actionIndex
        val liftedId = ev.getPointerId(liftedIndex)
        if (pinchActive && activeCandIndex >= 0 && ev.pointerCount <= 2) {
          emit(activeCandIndex, GestureArenaCoreJni.PHASE_END, 0, 0f, 0f, 0f, 0f, pinchFocalX, pinchFocalY, pinchLastScale, lastRawY * invD)
          resetSession()
          return true
        }
        if (liftedId == activePointerId && ev.pointerCount >= 2) {
          val newIdx = if (liftedIndex == 0) 1 else 0
          activePointerId = ev.getPointerId(newIdx)
          val newRawX = ev.rawX + (ev.getX(newIdx) - ev.getX(0))
          val newRawY = ev.rawY + (ev.getY(newIdx) - ev.getY(0))
          // Preserve accumulated delta across pointer handoff.
          downRawX += newRawX - lastRawX
          downRawY += newRawY - lastRawY
          lastRawX = newRawX
          lastRawY = newRawY
        }
        return activeCandIndex >= 0
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        cancelLongPress()
        val cancelled = action == MotionEvent.ACTION_CANCEL
        if (!cancelled && ev.pointerCount > 0) {
          val pIdx = if (activePointerId != MotionEvent.INVALID_POINTER_ID) ev.findPointerIndex(activePointerId) else 0
          if (pIdx >= 0) {
            lastRawX = ev.rawX + (ev.getX(pIdx) - ev.getX(0))
            lastRawY = ev.rawY + (ev.getY(pIdx) - ev.getY(0))
          }
        }
        var vxDpS = 0f
        var vyDpS = 0f
        tracker?.let { t ->
          t.computeCurrentVelocity(1000)
          if (activePointerId != MotionEvent.INVALID_POINTER_ID) {
            vxDpS = t.getXVelocity(activePointerId) * invD
            vyDpS = t.getYVelocity(activePointerId) * invD
          }
        }
        val dxDp = (lastRawX - downRawX) * invD
        val dyDp = (lastRawY - downRawY) * invD
        val wasActive = activeCandIndex >= 0

        if (activeCandIndex >= 0) {
          val i = activeCandIndex
          val v = candViews[i]
          val armed = candArmed[i]
          val phase = if (cancelled) GestureArenaCoreJni.PHASE_CANCEL else GestureArenaCoreJni.PHASE_END
          if (pinchActive) {
            emit(i, phase, 0, 0f, 0f, 0f, 0f, pinchFocalX, pinchFocalY, pinchLastScale, lastRawY * invD)
          } else {
            computeLocalDp(v, lastRawX, lastRawY, invD)
            emit(i, phase, armed, dxDp, dyDp, vxDpS, vyDpS, scratchLocalX, scratchLocalY, 1f, lastRawY * invD)
          }
        } else if (!cancelled) {
          val elapsed = ev.eventTime - downTimeMs
          for (i in 0 until candCount) {
            if (candFailed[i] || candTypes[i] != GestureArenaCoreJni.TYPE_TAP || !isCandEnabled(i)) continue
            if (!GestureArenaCoreJni.isValidTap(dxDp, dyDp, elapsed, candMaxDistDp[i], candDurationMs[i])) continue
            computeLocalDp(candViews[i], lastRawX, lastRawY, invD)
            if (candNumberOfTaps[i] >= 2) {
              val gid = candGestureIds[i]
              val okDouble = lastTapGestureId == gid && GestureArenaCoreJni.isValidDoubleTap(
                lastTapUpMs,
                downTimeMs,
                (downRawX - lastTapX) * invD,
                (downRawY - lastTapY) * invD,
              )
              if (okDouble) {
                lastTapGestureId = 0
                lastTapUpMs = 0L
                emit(i, GestureArenaCoreJni.PHASE_END, 2, dxDp, dyDp, 0f, 0f, scratchLocalX, scratchLocalY, 1f, lastRawY * invD)
                break
              } else {
                lastTapGestureId = gid
                lastTapUpMs = ev.eventTime
                lastTapX = downRawX
                lastTapY = downRawY
              }
            } else {
              emit(i, GestureArenaCoreJni.PHASE_END, 1, dxDp, dyDp, 0f, 0f, scratchLocalX, scratchLocalY, 1f, lastRawY * invD)
              break
            }
          }
        }

        resetSession()
        return wasActive
      }
    }
    return activeCandIndex >= 0
  }

  private fun isCandEnabled(i: Int): Boolean = (candFlags[i] and GestureArenaCoreJni.FLAG_ENABLED) != 0
  private fun shouldEmitUpdates(i: Int): Boolean = (candFlags[i] and GestureArenaCoreJni.FLAG_EMIT_UPDATES) != 0

  private fun applyPanDrive(h: Long, candIdx: Int, dxDp: Float, dyDp: Float, view: View?) {
    val bits = GestureArenaCoreJni.applyPanDrive(
      handle = h,
      gestureId = candGestureIds[candIdx],
      startTxVal = candStartTxVal[candIdx],
      startTyVal = candStartTyVal[candIdx],
      dxDp = dxDp,
      dyDp = dyDp,
      startDxDp = candStartDxDp[candIdx],
      startDyDp = candStartDyDp[candIdx],
      prevArmed = candArmed[candIdx],
      outInts = panDriveInts,
      outFloats = panDriveFloats,
    )
    if ((bits and GestureArenaCoreJni.PAN_BIT_TX) != 0) {
      motion.setFromGesture(panDriveInts[0], panDriveFloats[0])
    }
    if ((bits and GestureArenaCoreJni.PAN_BIT_TY) != 0) {
      motion.setFromGesture(panDriveInts[1], panDriveFloats[1])
    }
    if ((bits and GestureArenaCoreJni.PAN_BIT_ARM_CHANGED) != 0) {
      val nextArmed = panDriveInts[2]
      candArmed[candIdx] = nextArmed
      val armMotionId = panDriveInts[3]
      if (armMotionId > 0) motion.setFromGesture(armMotionId, nextArmed.toFloat())
      view?.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
    }
  }

  private fun collectCandidates(h: Long, root: EngineRoot, target: View, ev: MotionEvent, invD: Float) {
    candCount = 0
    var v: View? = target
    while (v != null && v !== root && candCount < candGestureIds.size) {
      val tag = (v as? EngineNode)?.node?.tag ?: 0
      if (tag > 0) {
        computeLocalDp(v, ev.rawX, ev.rawY, invD)
        val scrollTop = if (GestureArenaCoreJni.needsScrollTopCheck(h, tag)) isDescendantScrollAtTop(v) else true
        val startIdx = candCount
        val nextIdx = GestureArenaCoreJni.collectCandidatesForTag(
          handle = h,
          tag = tag,
          pointerCount = ev.pointerCount,
          localXDp = scratchLocalX,
          viewWidthDp = v.width * invD,
          scrollAtTop = scrollTop,
          outSpecIds = candGestureIds,
          outStart = startIdx,
          outCap = candGestureIds.size,
        )
        for (k in startIdx until nextIdx) {
          if (GestureArenaCoreJni.getSpecMeta(h, candGestureIds[k], metaInts, metaFloats)) {
            candTags[k] = metaInts[1]
            candTypes[k] = metaInts[2]
            candFlags[k] = metaInts[3]
            candMaxPointers[k] = metaInts[4]
            candDriveTxId[k] = metaInts[5]
            candDriveTyId[k] = metaInts[7]
            candNumberOfTaps[k] = metaInts[10]
            candDurationMs[k] = metaInts[11]
            candPinchScaleId[k] = metaInts[12]
            candPinchFocalXId[k] = metaInts[13]
            candPinchFocalYId[k] = metaInts[14]
            candMaxDistDp[k] = metaFloats[0]
            candPinchMinScale[k] = metaFloats[3]
            candPinchMaxScale[k] = metaFloats[4]
            candViews[k] = v
            candFailed[k] = false
            candArmed[k] = 0
          } else {
            candFailed[k] = true
          }
        }
        candCount = nextIdx
      }
      v = v.parent as? View
    }
  }

  private fun isDescendantScrollAtTop(view: View): Boolean {
    when (view) {
      is EngineList -> return view.currentScrollYPx <= 4
      is EngineScroll -> return view.scrollY <= 4
      is EngineHScroll -> return view.bridge.distanceFromStart() <= 4
    }
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) {
        val c = view.getChildAt(i)
        if (c.visibility == View.VISIBLE && !isDescendantScrollAtTop(c)) return false
      }
    }
    return true
  }

  private fun scheduleLongPressIfPresent(root: EngineRoot) {
    cancelLongPress()
    for (i in 0 until candCount) {
      if (!candFailed[i] && candTypes[i] == GestureArenaCoreJni.TYPE_LONG_PRESS && isCandEnabled(i)) {
        pendingLongPressCand = i
        pendingLongPressRoot = root
        main.postDelayed(longPressRunnable, candDurationMs[i].toLong())
        return
      }
    }
  }

  private fun fireLongPress() {
    val idx = pendingLongPressCand
    val root = pendingLongPressRoot
    pendingLongPressCand = -1
    pendingLongPressRoot = null
    if (idx < 0 || idx >= candCount || candFailed[idx] || activeCandIndex >= 0) return
    val v = candViews[idx]
    activeCandIndex = idx
    root?.cancelActiveTouch()
    root?.cancelChildrenTouch(lastRawX, lastRawY)
    v?.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
    val d = v?.resources?.displayMetrics?.density?.let { if (it > 0f) it else 1f } ?: 1f
    val invD = 1f / d
    computeLocalDp(v, lastRawX, lastRawY, invD)
    emit(idx, GestureArenaCoreJni.PHASE_ACTIVE, 0, 0f, 0f, 0f, 0f, scratchLocalX, scratchLocalY, 1f, lastRawY * invD)
  }

  private fun cancelLongPress() {
    if (pendingLongPressCand >= 0) {
      main.removeCallbacks(longPressRunnable)
      pendingLongPressCand = -1
      pendingLongPressRoot = null
    }
  }

  private fun computeLocalDp(view: View?, rawX: Float, rawY: Float, invD: Float) {
    if (view == null) {
      scratchLocalX = rawX * invD
      scratchLocalY = rawY * invD
      return
    }
    view.getLocationOnScreen(scratchLoc)
    scratchLocalX = (rawX - scratchLoc[0]) * invD
    scratchLocalY = (rawY - scratchLoc[1]) * invD
  }

  private fun pointerSpan(ev: MotionEvent): Float {
    val dx = ev.getX(0) - ev.getX(1)
    val dy = ev.getY(0) - ev.getY(1)
    return hypot(dx.toDouble(), dy.toDouble()).toFloat()
  }

  private fun emit(
    candIdx: Int,
    phase: Int,
    stateFlags: Int,
    txDp: Float,
    tyDp: Float,
    vxDpS: Float,
    vyDpS: Float,
    localXDp: Float,
    localYDp: Float,
    scale: Float,
    absYDp: Float,
  ) {
    native?.dispatchGestureEvent(
      candTags[candIdx], candGestureIds[candIdx], phase, stateFlags,
      txDp, tyDp, vxDpS, vyDpS, localXDp, localYDp, scale, absYDp,
    )
  }

  private fun resetSession() {
    cancelLongPress()
    recycleTracker()
    for (i in 0 until candCount) {
      candViews[i] = null
    }
    candCount = 0
    activeCandIndex = -1
    activePointerId = MotionEvent.INVALID_POINTER_ID
    pinchActive = false
    pinchStartSpan = 0f
  }

  private fun recycleTracker() {
    tracker?.recycle()
    tracker = null
  }
}
