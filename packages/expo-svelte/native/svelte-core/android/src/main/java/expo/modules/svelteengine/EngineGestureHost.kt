package expo.modules.svelteengine

import android.os.Handler
import android.os.Looper
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import expo.modules.svelteengine.views.EngineHScroll
import expo.modules.svelteengine.views.EngineList
import expo.modules.svelteengine.views.EngineNode
import expo.modules.svelteengine.views.EngineRoot
import expo.modules.svelteengine.views.EngineScroll
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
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
  private val candRotationValueId = IntArray(16)
  private val candPinchMinScale = FloatArray(16)
  private val candPinchMaxScale = FloatArray(16)
  private val candViews = arrayOfNulls<View>(16)
  private val candFailed = BooleanArray(16)
  private val candBegan = BooleanArray(16)
  private val candFinalized = BooleanArray(16)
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
  private var lastInvD = 1f
  private var tracker: VelocityTracker? = null

  // Two-finger Pinch state (2-step slop matching ScaleGestureDetector + PinchGestureHandler)
  private var pinchCandIndex = -1
  private var pinchHasInitial = false
  private var pinchInitialSpan = 0f
  private var pinchBegan = false
  private var pinchBeganSpan = 0f
  private var pinchActive = false
  private var pinchStartSpan = 0f
  private var pinchStartScale = 1f
  private var pinchLastScale = 1f
  private var pinchFocalX = 0f
  private var pinchFocalY = 0f

  // Two-finger Rotation state (simultaneous with Pinch, 5 deg activation threshold)
  private var rotCandIndex = -1
  private var rotHasBaseline = false
  private var rotPrevAngleDeg = 0f
  private var rotAccumDeg = 0f
  private var rotActive = false
  private var rotActiveOffsetDeg = 0f
  private var rotStartDeg = 0f
  private var rotLastDeg = 0f
  private var rotFocalX = 0f
  private var rotFocalY = 0f
  private var twoFingerCancelledSingle = false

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
  val isActive: Boolean get() = activeCandIndex >= 0 || pinchActive || rotActive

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
        candFinalized[i] = true
        candViews[i] = null
        if (i == pendingLongPressCand) cancelLongPress()
        if (i == activeCandIndex || i == pinchCandIndex || i == rotCandIndex) activeDeleted = true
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

  /** Cancels any pending non-simultaneous native gesture when an outer/child view (`EngineStack`/`EngineSwipeRow`/`EngineScroll`/`EngineList`) claims touch lock. */
  fun onDisallowIntercept() {
    if (activeCandIndex >= 0 || pinchActive || rotActive) return // Active gesture owns or runs simultaneously.
    var anySimulWaiting = false
    for (i in 0 until candCount) {
      if (candFailed[i]) continue
      if (isSimultaneousWithNative(i)) {
        anySimulWaiting = true
      } else {
        if (i == pendingLongPressCand) cancelLongPress()
        if (candBegan[i]) failCandidate(i, lastInvD) else candFailed[i] = true
      }
    }
    if (!anySimulWaiting) cancelLongPress()
  }

  /**
   * Called by [EngineRoot.dispatchTouchEvent] for every touch event when [hasGestures] is true.
   * Returns `true` when an exclusive active native gesture owns the touch stream (cancelling Pressables & children).
   */
  fun onTouchEvent(root: EngineRoot, target: View?, ev: MotionEvent, density: Float): Boolean {
    val h = handle
    if (h == 0L || specCount == 0) return false
    val invD = if (density > 0f) 1f / density else 1f
    lastInvD = invD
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
        for (i in 0 until candCount) {
          if (candFailed[i]) continue
          val t = candTypes[i]
          if (t == GestureArenaCoreJni.TYPE_PAN || t == GestureArenaCoreJni.TYPE_TAP || t == GestureArenaCoreJni.TYPE_LONG_PRESS) {
            computeLocalDp(candViews[i], downRawX, downRawY, invD)
            ensureBegan(i, scratchLocalX, scratchLocalY, 1f, downRawY * invD)
          }
        }
        scheduleLongPressIfPresent(root)
        return false
      }
      MotionEvent.ACTION_POINTER_DOWN -> {
        tracker?.addMovement(ev)
        if (ev.pointerCount == 2 && activeCandIndex < 0) {
          val span = pointerSpan(ev)
          for (i in 0 until candCount) {
            if (candFailed[i] || !isCandEnabled(i)) continue
            if (pinchCandIndex < 0 && candTypes[i] == GestureArenaCoreJni.TYPE_PINCH) {
              pinchCandIndex = i
              pinchHasInitial = span > 1f
              pinchInitialSpan = span
              pinchBegan = false
              pinchActive = false
            } else if (rotCandIndex < 0 && candTypes[i] == GestureArenaCoreJni.TYPE_ROTATION) {
              rotCandIndex = i
              rotHasBaseline = false
              rotAccumDeg = 0f
              rotActive = false
              rotActiveOffsetDeg = 0f
            }
          }
          if (pinchCandIndex >= 0 || rotCandIndex >= 0) {
            cancelLongPress()
            // Fail single-pointer waiting candidates once two fingers are on a Pinch/Rotation target.
            for (i in 0 until candCount) {
              if (i != pinchCandIndex && i != rotCandIndex && i != activeCandIndex && !candFailed[i]) {
                if (candBegan[i]) failCandidate(i, invD) else candFailed[i] = true
              }
            }
          } else {
            // Fail single-pointer pans when a second finger lands.
            for (i in 0 until candCount) {
              if (i != activeCandIndex && candTypes[i] == GestureArenaCoreJni.TYPE_PAN && candMaxPointers[i] == 1) {
                if (candBegan[i]) failCandidate(i, invD) else candFailed[i] = true
              }
            }
          }
        }
        return isExclusiveActive()
      }
      MotionEvent.ACTION_MOVE -> {
        if (candCount == 0) return false
        tracker?.addMovement(ev)
        if (ev.pointerCount >= 2 && (pinchCandIndex >= 0 || rotCandIndex >= 0)) {
          val touchSlopPx = ViewConfiguration.get(root.context).scaledTouchSlop.toFloat()
          val span = pointerSpan(ev)
          val angleDeg = pointerAngleDeg(ev)
          val focalRawX = ev.rawX - ev.getX(0) + (ev.getX(0) + ev.getX(1)) * 0.5f
          val focalRawY = ev.rawY - ev.getY(0) + (ev.getY(0) + ev.getY(1)) * 0.5f
          lastRawX = focalRawX
          lastRawY = focalRawY

          // 1. Pinch 2-step slop track (`> 2 * touchSlopPx` begins; `>= touchSlopPx` activates and locks startSpan).
          val pIdx = pinchCandIndex
          if (pIdx >= 0 && !candFailed[pIdx]) {
            computeLocalDp(candViews[pIdx], focalRawX, focalRawY, invD)
            pinchFocalX = scratchLocalX
            pinchFocalY = scratchLocalY
            if (!pinchHasInitial && span > 1f) {
              pinchInitialSpan = span
              pinchHasInitial = true
            } else if (pinchHasInitial && span > 1f) {
              if (!pinchBegan) {
                if (touchSlopPx <= 0f) {
                  pinchBegan = true
                  pinchBeganSpan = span
                  activatePinch(root, pIdx, span, focalRawY * invD)
                } else if (abs(span - pinchInitialSpan) > 2f * touchSlopPx) {
                  pinchBegan = true
                  pinchBeganSpan = span
                  val scId = candPinchScaleId[pIdx]
                  val sc0 = if (scId > 0) motion.readValue(scId).let { if (it > 0.01f) it else 1f } else 1f
                  ensureBegan(pIdx, pinchFocalX, pinchFocalY, sc0, focalRawY * invD)
                }
              } else if (!pinchActive) {
                if (abs(span - pinchBeganSpan) >= touchSlopPx) {
                  activatePinch(root, pIdx, span, focalRawY * invD)
                }
              } else {
                val nextScale = GestureArenaCoreJni.clampPinchScale(
                  pinchStartScale, span / max(1f, pinchStartSpan), candPinchMinScale[pIdx], candPinchMaxScale[pIdx],
                )
                pinchLastScale = nextScale
                if (candPinchScaleId[pIdx] > 0) motion.setFromGesture(candPinchScaleId[pIdx], nextScale)
                if (candPinchFocalXId[pIdx] > 0) motion.setFromGesture(candPinchFocalXId[pIdx], pinchFocalX)
                if (candPinchFocalYId[pIdx] > 0) motion.setFromGesture(candPinchFocalYId[pIdx], pinchFocalY)
                if (shouldEmitUpdates(pIdx)) {
                  emit(pIdx, GestureArenaCoreJni.PHASE_UPDATE, 0, 0f, 0f, 0f, 0f, pinchFocalX, pinchFocalY, nextScale, focalRawY * invD)
                }
              }
            }
          }

          // 2. Rotation track (simultaneous with Pinch: 1st MOVE sets baseline; >= 5 deg activates at 0 delta).
          val rIdx = rotCandIndex
          if (rIdx >= 0 && !candFailed[rIdx]) {
            computeLocalDp(candViews[rIdx], focalRawX, focalRawY, invD)
            rotFocalX = scratchLocalX
            rotFocalY = scratchLocalY
            if (!rotHasBaseline) {
              rotHasBaseline = true
              rotPrevAngleDeg = angleDeg
              rotAccumDeg = 0f
              rotStartDeg = if (candRotationValueId[rIdx] > 0) motion.readValue(candRotationValueId[rIdx]) else 0f
              rotLastDeg = rotStartDeg
              ensureBegan(rIdx, rotFocalX, rotFocalY, 1f, focalRawY * invD)
            } else {
              rotAccumDeg += wrapAngleDeltaDeg(angleDeg - rotPrevAngleDeg)
              rotPrevAngleDeg = angleDeg
              if (!rotActive) {
                if (abs(rotAccumDeg) >= GestureArenaCoreJni.ROTATION_ACTIVATION_DEG) {
                  rotActive = true
                  rotActiveOffsetDeg = rotAccumDeg
                  rotLastDeg = rotStartDeg
                  cancelSingleForTwoFinger(root, invD)
                  ensureBegan(rIdx, rotFocalX, rotFocalY, 1f, focalRawY * invD)
                  emit(rIdx, GestureArenaCoreJni.PHASE_ACTIVE, 0, rotStartDeg, 0f, 0f, 0f, rotFocalX, rotFocalY, 1f, focalRawY * invD)
                }
              } else {
                val deltaDeg = rotAccumDeg - rotActiveOffsetDeg
                val nextDeg = rotStartDeg + deltaDeg
                rotLastDeg = nextDeg
                if (candRotationValueId[rIdx] > 0) motion.setFromGesture(candRotationValueId[rIdx], nextDeg)
                if (candPinchFocalXId[rIdx] > 0) motion.setFromGesture(candPinchFocalXId[rIdx], rotFocalX)
                if (candPinchFocalYId[rIdx] > 0) motion.setFromGesture(candPinchFocalYId[rIdx], rotFocalY)
                if (shouldEmitUpdates(rIdx)) {
                  emit(rIdx, GestureArenaCoreJni.PHASE_UPDATE, 0, nextDeg, deltaDeg, 0f, 0f, rotFocalX, rotFocalY, 1f, focalRawY * invD)
                }
              }
            }
          }

          return pinchActive || rotActive
        }

        val pIdx = if (activePointerId != MotionEvent.INVALID_POINTER_ID) ev.findPointerIndex(activePointerId) else 0
        if (pIdx < 0) return isExclusiveActive()
        val curRawX = ev.rawX + (ev.getX(pIdx) - ev.getX(0))
        val curRawY = ev.rawY + (ev.getY(pIdx) - ev.getY(0))
        lastRawX = curRawX
        lastRawY = curRawY
        val dxDp = (curRawX - downRawX) * invD
        val dyDp = (curRawY - downRawY) * invD
        val driftDp = hypot(dxDp.toDouble(), dyDp.toDouble()).toFloat()

        // Cancel pending long-press if finger drifted outside slop, emitting onCancel/finalize(false).
        if (pendingLongPressCand >= 0) {
          val lpIdx = pendingLongPressCand
          if (driftDp > candMaxDistDp[lpIdx]) {
            cancelLongPress()
            failCandidate(lpIdx, invD)
          }
        }
        // Fail any waiting Tap whose finger drifted beyond its maxDistanceDp slop.
        for (i in 0 until candCount) {
          if (!candFailed[i] && candTypes[i] == GestureArenaCoreJni.TYPE_TAP && driftDp > candMaxDistDp[i]) {
            failCandidate(i, invD)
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
            return !isSimultaneousWithNative(i)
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
            GestureArenaCoreJni.PAN_FAIL -> failCandidate(i, invD)
            GestureArenaCoreJni.PAN_ACTIVATE -> {
              cancelLongPress()
              activeCandIndex = i
              candStartTxVal[i] = catchValue(candDriveTxId[i])
              candStartTyVal[i] = catchValue(candDriveTyId[i])
              candStartDxDp[i] = dxDp
              candStartDyDp[i] = dyDp
              candArmed[i] = 0
              val simulNative = isSimultaneousWithNative(i)
              if (!simulNative) {
                root.cancelActiveTouch()
                candViews[i]?.parent?.requestDisallowInterceptTouchEvent(true)
              }
              for (j in 0 until candCount) {
                if (j != i && !candFailed[j] && candBegan[j]) failCandidate(j, invD)
              }
              computeLocalDp(candViews[i], curRawX, curRawY, invD)
              ensureBegan(i, scratchLocalX, scratchLocalY, 1f, curRawY * invD)
              emit(i, GestureArenaCoreJni.PHASE_ACTIVE, 0, dxDp, dyDp, 0f, 0f, scratchLocalX, scratchLocalY, 1f, curRawY * invD)
              applyPanDrive(h, i, dxDp, dyDp, candViews[i])
              return !simulNative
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
        if ((pinchCandIndex >= 0 || rotCandIndex >= 0) && ev.pointerCount <= 2) {
          val anyTwoActive = finishTwoFinger(cancelled = false, invD = invD)
          if (anyTwoActive) {
            finalizeRemainingBegan(invD)
            resetSession()
            return true
          }
          return isExclusiveActive()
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
        return isExclusiveActive()
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        cancelLongPress()
        val cancelled = action == MotionEvent.ACTION_CANCEL
        var moved = false
        if (!cancelled && ev.pointerCount > 0) {
          val pIdx = if (activePointerId != MotionEvent.INVALID_POINTER_ID) ev.findPointerIndex(activePointerId) else 0
          if (pIdx >= 0) {
            val rawX = ev.rawX + (ev.getX(pIdx) - ev.getX(0))
            val rawY = ev.rawY + (ev.getY(pIdx) - ev.getY(0))
            moved = rawX != lastRawX || rawY != lastRawY
            lastRawX = rawX
            lastRawY = rawY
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
        val wasOwned = isExclusiveActive()

        if (pinchCandIndex >= 0 || rotCandIndex >= 0) {
          finishTwoFinger(cancelled = cancelled, invD = invD)
        }

        if (activeCandIndex >= 0) {
          val i = activeCandIndex
          val v = candViews[i]
          // The lift can be past the last move, and JavaScript computes the driven value from the end's translation.
          if (moved && candTypes[i] == GestureArenaCoreJni.TYPE_PAN) applyPanDrive(h, i, dxDp, dyDp, v)
          val armed = candArmed[i]
          val phase = if (cancelled) GestureArenaCoreJni.PHASE_CANCEL else GestureArenaCoreJni.PHASE_END
          candFinalized[i] = true
          computeLocalDp(v, lastRawX, lastRawY, invD)
          emit(i, phase, armed, dxDp, dyDp, vxDpS, vyDpS, scratchLocalX, scratchLocalY, 1f, lastRawY * invD)
        } else if (!cancelled) {
          val elapsed = ev.eventTime - downTimeMs
          for (i in 0 until candCount) {
            if (candFailed[i] || candFinalized[i] || candTypes[i] != GestureArenaCoreJni.TYPE_TAP || !isCandEnabled(i)) continue
            if (!GestureArenaCoreJni.isValidTap(dxDp, dyDp, elapsed, candMaxDistDp[i], candDurationMs[i])) {
              failCandidate(i, invD)
              continue
            }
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
                candFinalized[i] = true
                emit(i, GestureArenaCoreJni.PHASE_END, 2, dxDp, dyDp, 0f, 0f, scratchLocalX, scratchLocalY, 1f, lastRawY * invD)
                break
              } else {
                lastTapGestureId = gid
                lastTapUpMs = ev.eventTime
                lastTapX = downRawX
                lastTapY = downRawY
                // First valid tap of a double-tap: wait for second tap without cancelling.
                candFinalized[i] = true
              }
            } else {
              candFinalized[i] = true
              emit(i, GestureArenaCoreJni.PHASE_END, 1, dxDp, dyDp, 0f, 0f, scratchLocalX, scratchLocalY, 1f, lastRawY * invD)
              break
            }
          }
        }

        // Emit onCancel/finalize(false) for any began gesture that never activated (e.g. quick lift on LongPress or drifted Tap).
        finalizeRemainingBegan(invD)
        resetSession()
        return wasOwned
      }
    }
    return isExclusiveActive()
  }

  private fun isCandEnabled(i: Int): Boolean = (candFlags[i] and GestureArenaCoreJni.FLAG_ENABLED) != 0
  private fun shouldEmitUpdates(i: Int): Boolean = (candFlags[i] and GestureArenaCoreJni.FLAG_EMIT_UPDATES) != 0
  private fun isSimultaneousWithNative(i: Int): Boolean = (candFlags[i] and GestureArenaCoreJni.FLAG_SIMULTANEOUS_WITH_NATIVE) != 0
  private fun isExclusiveActive(): Boolean =
    (activeCandIndex >= 0 && !isSimultaneousWithNative(activeCandIndex)) || pinchActive || rotActive

  private fun ensureBegan(i: Int, localXDp: Float, localYDp: Float, scale: Float, absYDp: Float) {
    if (!candBegan[i] && !candFinalized[i]) {
      candBegan[i] = true
      emit(i, GestureArenaCoreJni.PHASE_BEGIN, 0, 0f, 0f, 0f, 0f, localXDp, localYDp, scale, absYDp)
    }
  }

  private fun failCandidate(i: Int, invD: Float) {
    candFailed[i] = true
    if (candFinalized[i]) return
    candFinalized[i] = true
    computeLocalDp(candViews[i], lastRawX, lastRawY, invD)
    if (!candBegan[i]) {
      candBegan[i] = true
      emit(i, GestureArenaCoreJni.PHASE_BEGIN, 0, 0f, 0f, 0f, 0f, scratchLocalX, scratchLocalY, 1f, lastRawY * invD)
    }
    emit(i, GestureArenaCoreJni.PHASE_CANCEL, 0, 0f, 0f, 0f, 0f, scratchLocalX, scratchLocalY, 1f, lastRawY * invD)
  }

  private fun finalizeRemainingBegan(invD: Float) {
    for (i in 0 until candCount) {
      if (!candFinalized[i] && candBegan[i]) {
        failCandidate(i, invD)
      }
    }
  }

  private fun cancelSingleForTwoFinger(root: EngineRoot, invD: Float) {
    if (twoFingerCancelledSingle) return
    twoFingerCancelledSingle = true
    cancelLongPress()
    root.cancelActiveTouch()
    for (i in 0 until candCount) {
      if (i != pinchCandIndex && i != rotCandIndex && !candFinalized[i] && candBegan[i]) {
        failCandidate(i, invD)
      }
    }
  }

  private fun activatePinch(root: EngineRoot, pIdx: Int, span: Float, absYDp: Float) {
    pinchActive = true
    pinchStartSpan = max(1f, span)
    val scId = candPinchScaleId[pIdx]
    pinchStartScale = if (scId > 0) motion.readValue(scId).let { if (it > 0.01f) it else 1f } else 1f
    pinchLastScale = pinchStartScale
    cancelSingleForTwoFinger(root, lastInvD)
    ensureBegan(pIdx, pinchFocalX, pinchFocalY, pinchStartScale, absYDp)
    emit(pIdx, GestureArenaCoreJni.PHASE_ACTIVE, 0, 0f, 0f, 0f, 0f, pinchFocalX, pinchFocalY, pinchStartScale, absYDp)
  }

  private fun finishTwoFinger(cancelled: Boolean, invD: Float): Boolean {
    val wasActive = pinchActive || rotActive
    val phase = if (cancelled) GestureArenaCoreJni.PHASE_CANCEL else GestureArenaCoreJni.PHASE_END
    val pIdx = pinchCandIndex
    if (pIdx >= 0 && !candFinalized[pIdx]) {
      if (pinchActive) {
        candFinalized[pIdx] = true
        emit(pIdx, phase, 0, 0f, 0f, 0f, 0f, pinchFocalX, pinchFocalY, pinchLastScale, lastRawY * invD)
      } else if (candBegan[pIdx]) {
        failCandidate(pIdx, invD)
      }
    }
    val rIdx = rotCandIndex
    if (rIdx >= 0 && !candFinalized[rIdx]) {
      if (rotActive) {
        candFinalized[rIdx] = true
        emit(rIdx, phase, 0, rotLastDeg, rotAccumDeg - rotActiveOffsetDeg, 0f, 0f, rotFocalX, rotFocalY, 1f, lastRawY * invD)
      } else if (candBegan[rIdx]) {
        failCandidate(rIdx, invD)
      }
    }
    pinchCandIndex = -1
    pinchHasInitial = false
    pinchBegan = false
    pinchActive = false
    pinchStartSpan = 0f
    rotCandIndex = -1
    rotHasBaseline = false
    rotActive = false
    rotAccumDeg = 0f
    rotActiveOffsetDeg = 0f
    return wasActive
  }

  /** The value a drag takes over. What animates it stops here, so its finish reaches JavaScript before ACTIVE does. */
  private fun catchValue(id: Int): Float {
    if (id <= 0) return 0f
    val value = motion.readValue(id)
    motion.setFromGesture(id, value)
    return value
  }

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
            candRotationValueId[k] = metaInts[15]
            candMaxDistDp[k] = metaFloats[0]
            candPinchMinScale[k] = metaFloats[3]
            candPinchMaxScale[k] = metaFloats[4]
            candViews[k] = v
            candFailed[k] = false
            candBegan[k] = false
            candFinalized[k] = false
            candArmed[k] = 0
          } else {
            candFailed[k] = true
            candBegan[k] = false
            candFinalized[k] = true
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
    if (idx < 0 || idx >= candCount || candFailed[idx] || activeCandIndex >= 0 || pinchActive || rotActive) return
    val v = candViews[idx]
    activeCandIndex = idx
    root?.cancelActiveTouch()
    root?.cancelChildrenTouch(lastRawX, lastRawY)
    v?.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
    val d = v?.resources?.displayMetrics?.density?.let { if (it > 0f) it else 1f } ?: 1f
    val invD = 1f / d
    for (i in 0 until candCount) {
      if (i != idx && !candFailed[i] && candBegan[i]) failCandidate(i, invD)
    }
    computeLocalDp(v, lastRawX, lastRawY, invD)
    ensureBegan(idx, scratchLocalX, scratchLocalY, 1f, lastRawY * invD)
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

  private fun pointerAngleDeg(ev: MotionEvent): Float {
    val dx = (ev.getX(1) - ev.getX(0)).toDouble()
    val dy = (ev.getY(1) - ev.getY(0)).toDouble()
    return (atan2(dy, dx) * (180.0 / PI)).toFloat()
  }

  private fun wrapAngleDeltaDeg(deltaDeg: Float): Float {
    if (!deltaDeg.isFinite()) return 0f
    var d = deltaDeg % 360f
    if (d > 180f) d -= 360f
    if (d <= -180f) d += 360f
    return if (d == 0f) 0f else d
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
      candBegan[i] = false
      candFinalized[i] = false
    }
    candCount = 0
    activeCandIndex = -1
    activePointerId = MotionEvent.INVALID_POINTER_ID
    pinchCandIndex = -1
    pinchHasInitial = false
    pinchInitialSpan = 0f
    pinchBegan = false
    pinchBeganSpan = 0f
    pinchActive = false
    pinchStartSpan = 0f
    rotCandIndex = -1
    rotHasBaseline = false
    rotPrevAngleDeg = 0f
    rotAccumDeg = 0f
    rotActive = false
    rotActiveOffsetDeg = 0f
    twoFingerCancelledSingle = false
  }

  private fun recycleTracker() {
    tracker?.recycle()
    tracker = null
  }
}
