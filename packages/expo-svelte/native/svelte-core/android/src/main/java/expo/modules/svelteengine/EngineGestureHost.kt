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
 * Native UI-thread gesture arena (`EngineGestureHost`) integrated into [EngineRoot].
 *
 * Drives Pan, Tap/DoubleTap, LongPress, and Pinch with direct UI-thread [MotionGraph] writes,
 * synchronous descendant scroll-top checks (`onlyWhenScrollTop`), and [DirectEventRing] events.
 */
class EngineGestureHost(
  private val motion: MotionGraph,
) {
  var native: SvelteEngineNative? = null

  private val specs = Array(GestureArenaRules.MAX_GESTURES) { GestureArenaRules.GestureSpec() }
  private var specCount = 0

  // Active gesture candidates for the current touch sequence (fixed bounded arrays, 0 allocs)
  private val candSpecs = arrayOfNulls<GestureArenaRules.GestureSpec>(16)
  private val candViews = arrayOfNulls<View>(16)
  private val candFailed = BooleanArray(16)
  private val candStartTxVal = FloatArray(16)
  private val candStartTyVal = FloatArray(16)
  private val candStartDxDp = FloatArray(16)
  private val candStartDyDp = FloatArray(16)
  private val candArmed = IntArray(16)
  private var candCount = 0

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

  val hasGestures: Boolean get() = specCount > 0
  val isActive: Boolean get() = activeCandIndex >= 0

  /** Applies packed typed batch from `__svelteDirectEngine.gestureBatch(ints, floats)` on UI thread. */
  fun applyBatch(ints: IntArray, floats: FloatArray) {
    var ii = 0
    var fi = 0
    val iLen = ints.size
    val fLen = floats.size

    while (ii < iLen) {
      val cmd = ints[ii++]
      when (cmd) {
        GestureArenaRules.GCMD_UPSERT_PAN -> {
          if (ii + 9 > iLen || fi + 20 > fLen) break
          val gid = ints[ii++]; val tag = ints[ii++]; val flags = ints[ii++]; val maxPtr = ints[ii++]
          val dTxId = ints[ii++]; val dTxMode = ints[ii++]; val dTyId = ints[ii++]; val dTyMode = ints[ii++]; val armId = ints[ii++]
          val s = obtainSpec(gid)
          if (s == null) {
            fi += 20
            continue
          }
          s.reset()
          s.active = true; s.gestureId = gid; s.tag = tag; s.type = GestureArenaRules.TYPE_PAN
          s.flags = flags; s.maxPointers = maxPtr
          s.driveTxId = dTxId; s.driveTxMode = dTxMode; s.driveTyId = dTyId; s.driveTyMode = dTyMode; s.armMotionId = armId
          s.minDistDp = floats[fi++]
          s.activeXMinDp = floats[fi++]; s.activeXMaxDp = floats[fi++]
          s.activeYMinDp = floats[fi++]; s.activeYMaxDp = floats[fi++]
          s.failXMinDp = floats[fi++]; s.failXMaxDp = floats[fi++]
          s.failYMinDp = floats[fi++]; s.failYMaxDp = floats[fi++]
          s.edgeZoneDp = floats[fi++]
          s.txScale = floats[fi++]; s.txMin = floats[fi++]; s.txMax = floats[fi++]
          s.tyScale = floats[fi++]; s.tyMin = floats[fi++]; s.tyMax = floats[fi++]
          s.rubberLinearEndDp = floats[fi++]; s.rubberFactor = floats[fi++]
          s.armThreshold = floats[fi++]; s.disarmThreshold = floats[fi++]
        }
        GestureArenaRules.GCMD_UPSERT_TAP -> {
          if (ii + 5 > iLen || fi + 1 > fLen) break
          val gid = ints[ii++]; val tag = ints[ii++]; val flags = ints[ii++]; val taps = ints[ii++]; val maxDur = ints[ii++]
          val maxDist = floats[fi++]
          val s = obtainSpec(gid) ?: continue
          s.reset()
          s.active = true; s.gestureId = gid; s.tag = tag; s.type = GestureArenaRules.TYPE_TAP
          s.flags = flags; s.numberOfTaps = max(1, taps); s.durationMs = max(50, maxDur); s.maxDistDp = maxDist
        }
        GestureArenaRules.GCMD_UPSERT_LONG_PRESS -> {
          if (ii + 4 > iLen || fi + 1 > fLen) break
          val gid = ints[ii++]; val tag = ints[ii++]; val flags = ints[ii++]; val minDur = ints[ii++]
          val maxDist = floats[fi++]
          val s = obtainSpec(gid) ?: continue
          s.reset()
          s.active = true; s.gestureId = gid; s.tag = tag; s.type = GestureArenaRules.TYPE_LONG_PRESS
          s.flags = flags; s.durationMs = max(100, minDur); s.maxDistDp = maxDist
        }
        GestureArenaRules.GCMD_UPSERT_PINCH -> {
          if (ii + 6 > iLen || fi + 2 > fLen) break
          val gid = ints[ii++]; val tag = ints[ii++]; val flags = ints[ii++]
          val scId = ints[ii++]; val fxId = ints[ii++]; val fyId = ints[ii++]
          val minS = floats[fi++]; val maxS = floats[fi++]
          val s = obtainSpec(gid) ?: continue
          s.reset()
          s.active = true; s.gestureId = gid; s.tag = tag; s.type = GestureArenaRules.TYPE_PINCH
          s.flags = flags; s.pinchScaleId = scId; s.pinchFocalXId = fxId; s.pinchFocalYId = fyId
          s.pinchMinScale = minS; s.pinchMaxScale = maxS
        }
        GestureArenaRules.GCMD_SET_ENABLED -> {
          if (ii + 2 > iLen) break
          val gid = ints[ii++]; val en = ints[ii++] != 0
          for (k in 0 until specCount) {
            if (specs[k].active && specs[k].gestureId == gid) {
              specs[k].flags = if (en) specs[k].flags or GestureArenaRules.FLAG_ENABLED else specs[k].flags and GestureArenaRules.FLAG_ENABLED.inv()
            }
          }
        }
        GestureArenaRules.GCMD_DETACH -> {
          if (ii + 1 > iLen) break
          detachGesture(ints[ii++])
        }
        else -> break
      }
    }
  }

  fun viewDeleted(tag: Int) {
    var changed = false
    for (i in 0 until specCount) {
      if (specs[i].active && specs[i].tag == tag) {
        specs[i].reset()
        changed = true
      }
    }
    if (changed) compactSpecs()
  }

  fun clear() {
    cancelLongPress()
    recycleTracker()
    for (i in 0 until specCount) specs[i].reset()
    specCount = 0
    resetSession()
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
    if (specCount == 0) return false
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
        collectCandidates(root, target, ev, invD)
        scheduleLongPressIfPresent(root)
        return false
      }
      MotionEvent.ACTION_POINTER_DOWN -> {
        tracker?.addMovement(ev)
        if (ev.pointerCount == 2) {
          for (i in 0 until candCount) {
            val s = candSpecs[i] ?: continue
            if (candFailed[i] || !s.enabled || s.type != GestureArenaRules.TYPE_PINCH) continue
            cancelLongPress()
            val span = pointerSpan(ev)
            if (span > 1f) {
              activeCandIndex = i
              pinchActive = true
              pinchStartSpan = span
              pinchStartScale = if (s.pinchScaleId > 0) motion.readValue(s.pinchScaleId).let { if (it > 0.01f) it else 1f } else 1f
              pinchLastScale = pinchStartScale
              val focalRawX = ev.rawX - ev.getX(0) + (ev.getX(0) + ev.getX(1)) * 0.5f
              val focalRawY = ev.rawY - ev.getY(0) + (ev.getY(0) + ev.getY(1)) * 0.5f
              computeLocalDp(candViews[i], focalRawX, focalRawY, invD)
              pinchFocalX = scratchLocalX
              pinchFocalY = scratchLocalY
              lastRawX = focalRawX
              lastRawY = focalRawY
              root.cancelActiveTouch()
              emit(s, GestureArenaRules.PHASE_ACTIVE, 0, 0f, 0f, 0f, 0f, pinchFocalX, pinchFocalY, pinchStartScale, focalRawY * invD)
              return true
            }
          }
          // Fail single-pointer pans when a second finger lands.
          for (i in 0 until candCount) {
            val s = candSpecs[i] ?: continue
            if (i != activeCandIndex && s.type == GestureArenaRules.TYPE_PAN && s.maxPointers == 1) {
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
          val s = candSpecs[activeCandIndex] ?: return false
          if (ev.pointerCount >= 2) {
            val span = pointerSpan(ev)
            val nextScale = GestureArenaRules.clampPinchScale(pinchStartScale, span / max(1f, pinchStartSpan), s.pinchMinScale, s.pinchMaxScale)
            pinchLastScale = nextScale
            val focalRawX = ev.rawX - ev.getX(0) + (ev.getX(0) + ev.getX(1)) * 0.5f
            val focalRawY = ev.rawY - ev.getY(0) + (ev.getY(0) + ev.getY(1)) * 0.5f
            computeLocalDp(candViews[activeCandIndex], focalRawX, focalRawY, invD)
            pinchFocalX = scratchLocalX
            pinchFocalY = scratchLocalY
            lastRawX = focalRawX
            lastRawY = focalRawY
            if (s.pinchScaleId > 0) motion.setFromGesture(s.pinchScaleId, nextScale)
            if (s.pinchFocalXId > 0) motion.setFromGesture(s.pinchFocalXId, pinchFocalX)
            if (s.pinchFocalYId > 0) motion.setFromGesture(s.pinchFocalYId, pinchFocalY)
            if (s.emitUpdates) {
              emit(s, GestureArenaRules.PHASE_UPDATE, 0, 0f, 0f, 0f, 0f, pinchFocalX, pinchFocalY, nextScale, focalRawY * invD)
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
          val lp = candSpecs[pendingLongPressCand]
          if (lp != null && hypot(dxDp.toDouble(), dyDp.toDouble()).toFloat() > lp.maxDistDp) {
            candFailed[pendingLongPressCand] = true
            cancelLongPress()
          }
        }

        if (activeCandIndex >= 0) {
          val s = candSpecs[activeCandIndex] ?: return false
          if (s.type == GestureArenaRules.TYPE_PAN) {
            applyPanDrive(activeCandIndex, s, dxDp, dyDp, candViews[activeCandIndex])
            if (s.emitUpdates) {
              computeLocalDp(candViews[activeCandIndex], curRawX, curRawY, invD)
              emit(s, GestureArenaRules.PHASE_UPDATE, candArmed[activeCandIndex], dxDp, dyDp, 0f, 0f, scratchLocalX, scratchLocalY, 1f, curRawY * invD)
            }
          } else if (s.type == GestureArenaRules.TYPE_LONG_PRESS && s.emitUpdates) {
            computeLocalDp(candViews[activeCandIndex], curRawX, curRawY, invD)
            emit(s, GestureArenaRules.PHASE_UPDATE, 0, dxDp, dyDp, 0f, 0f, scratchLocalX, scratchLocalY, 1f, curRawY * invD)
          }
          return true
        }

        // Arbitrate waiting Pan candidates innermost-first.
        for (i in 0 until candCount) {
          if (candFailed[i]) continue
          val s = candSpecs[i] ?: continue
          if (s.type != GestureArenaRules.TYPE_PAN) continue
          when (GestureArenaRules.evaluatePanMove(s, dxDp, dyDp)) {
            GestureArenaRules.PAN_FAIL -> candFailed[i] = true
            GestureArenaRules.PAN_ACTIVATE -> {
              cancelLongPress()
              activeCandIndex = i
              candStartTxVal[i] = if (s.driveTxId > 0) motion.readValue(s.driveTxId) else 0f
              candStartTyVal[i] = if (s.driveTyId > 0) motion.readValue(s.driveTyId) else 0f
              candStartDxDp[i] = dxDp
              candStartDyDp[i] = dyDp
              candArmed[i] = 0
              root.cancelActiveTouch()
              candViews[i]?.parent?.requestDisallowInterceptTouchEvent(true)
              computeLocalDp(candViews[i], curRawX, curRawY, invD)
              emit(s, GestureArenaRules.PHASE_ACTIVE, 0, dxDp, dyDp, 0f, 0f, scratchLocalX, scratchLocalY, 1f, curRawY * invD)
              applyPanDrive(i, s, dxDp, dyDp, candViews[i])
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
          val s = candSpecs[activeCandIndex]
          if (s != null) {
            emit(s, GestureArenaRules.PHASE_END, 0, 0f, 0f, 0f, 0f, pinchFocalX, pinchFocalY, pinchLastScale, lastRawY * invD)
          }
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
          val s = candSpecs[activeCandIndex]
          val v = candViews[activeCandIndex]
          val armed = candArmed[activeCandIndex]
          if (s != null) {
            val phase = if (cancelled) GestureArenaRules.PHASE_CANCEL else GestureArenaRules.PHASE_END
            if (pinchActive) {
              emit(s, phase, 0, 0f, 0f, 0f, 0f, pinchFocalX, pinchFocalY, pinchLastScale, lastRawY * invD)
            } else {
              computeLocalDp(v, lastRawX, lastRawY, invD)
              emit(s, phase, armed, dxDp, dyDp, vxDpS, vyDpS, scratchLocalX, scratchLocalY, 1f, lastRawY * invD)
            }
          }
        } else if (!cancelled) {
          val elapsed = ev.eventTime - downTimeMs
          for (i in 0 until candCount) {
            if (candFailed[i]) continue
            val s = candSpecs[i] ?: continue
            if (s.type != GestureArenaRules.TYPE_TAP || !s.enabled) continue
            if (!GestureArenaRules.isValidTap(dxDp, dyDp, elapsed, s.maxDistDp, s.durationMs)) continue
            computeLocalDp(candViews[i], lastRawX, lastRawY, invD)
            if (s.numberOfTaps >= 2) {
              val okDouble = lastTapGestureId == s.gestureId && GestureArenaRules.isValidDoubleTap(
                lastTapUpMs,
                downTimeMs,
                (downRawX - lastTapX) * invD,
                (downRawY - lastTapY) * invD,
              )
              if (okDouble) {
                lastTapGestureId = 0
                lastTapUpMs = 0L
                emit(s, GestureArenaRules.PHASE_END, 2, dxDp, dyDp, 0f, 0f, scratchLocalX, scratchLocalY, 1f, lastRawY * invD)
                break
              } else {
                lastTapGestureId = s.gestureId
                lastTapUpMs = ev.eventTime
                lastTapX = downRawX
                lastTapY = downRawY
              }
            } else {
              emit(s, GestureArenaRules.PHASE_END, 1, dxDp, dyDp, 0f, 0f, scratchLocalX, scratchLocalY, 1f, lastRawY * invD)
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

  private fun applyPanDrive(candIdx: Int, s: GestureArenaRules.GestureSpec, dxDp: Float, dyDp: Float, view: View?) {
    var armInput = 0f
    if (s.driveTxId > 0) {
      val effDx = if (s.driveTxMode == GestureArenaRules.DRIVE_ADD_START) dxDp - candStartDxDp[candIdx] else dxDp
      val v = GestureArenaRules.mapPanDrive(
        candStartTxVal[candIdx], effDx, s.driveTxMode, s.txScale, s.txMin, s.txMax, s.rubberLinearEndDp, s.rubberFactor,
      )
      motion.setFromGesture(s.driveTxId, v)
      armInput = v
    }
    if (s.driveTyId > 0) {
      val effDy = if (s.driveTyMode == GestureArenaRules.DRIVE_ADD_START) dyDp - candStartDyDp[candIdx] else dyDp
      val v = GestureArenaRules.mapPanDrive(
        candStartTyVal[candIdx], effDy, s.driveTyMode, s.tyScale, s.tyMin, s.tyMax, s.rubberLinearEndDp, s.rubberFactor,
      )
      motion.setFromGesture(s.driveTyId, v)
      armInput = v
    }
    if (s.armThreshold > 0f) {
      val nextArmed = GestureArenaRules.updateArmHysteresis(armInput, candArmed[candIdx], s.armThreshold, s.disarmThreshold)
      if (nextArmed != candArmed[candIdx]) {
        candArmed[candIdx] = nextArmed
        if (s.armMotionId > 0) motion.setFromGesture(s.armMotionId, nextArmed.toFloat())
        view?.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
      }
    }
  }

  private fun collectCandidates(root: EngineRoot, target: View, ev: MotionEvent, invD: Float) {
    candCount = 0
    var v: View? = target
    while (v != null && v !== root) {
      val tag = (v as? EngineNode)?.node?.tag ?: 0
      if (tag > 0) {
        for (i in 0 until specCount) {
          val s = specs[i]
          if (!s.active || !s.enabled || s.tag != tag) continue
          if (candCount >= candSpecs.size) break
          if (s.type == GestureArenaRules.TYPE_PAN) {
            computeLocalDp(v, ev.rawX, ev.rawY, invD)
            val scrollTop = if (s.onlyWhenScrollTop) isDescendantScrollAtTop(v) else true
            if (!GestureArenaRules.canBeginPan(s, ev.pointerCount, scratchLocalX, v.width * invD, scrollTop)) continue
          }
          candSpecs[candCount] = s
          candViews[candCount] = v
          candFailed[candCount] = false
          candArmed[candCount] = 0
          candCount++
        }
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
      val s = candSpecs[i] ?: continue
      if (s.type == GestureArenaRules.TYPE_LONG_PRESS && s.enabled) {
        pendingLongPressCand = i
        pendingLongPressRoot = root
        main.postDelayed(longPressRunnable, s.durationMs.toLong())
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
    val s = candSpecs[idx] ?: return
    val v = candViews[idx]
    activeCandIndex = idx
    root?.cancelActiveTouch()
    root?.cancelChildrenTouch(lastRawX, lastRawY)
    v?.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
    val d = v?.resources?.displayMetrics?.density?.let { if (it > 0f) it else 1f } ?: 1f
    val invD = 1f / d
    computeLocalDp(v, lastRawX, lastRawY, invD)
    emit(s, GestureArenaRules.PHASE_ACTIVE, 0, 0f, 0f, 0f, 0f, scratchLocalX, scratchLocalY, 1f, lastRawY * invD)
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
    s: GestureArenaRules.GestureSpec,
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
      s.tag, s.gestureId, phase, stateFlags,
      txDp, tyDp, vxDpS, vyDpS, localXDp, localYDp, scale, absYDp,
    )
  }

  private fun resetSession() {
    cancelLongPress()
    recycleTracker()
    for (i in 0 until candCount) {
      candSpecs[i] = null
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

  private fun obtainSpec(gestureId: Int): GestureArenaRules.GestureSpec? {
    for (i in 0 until specCount) {
      if (specs[i].active && specs[i].gestureId == gestureId) return specs[i]
    }
    if (specCount >= GestureArenaRules.MAX_GESTURES) return null
    return specs[specCount++]
  }

  private fun detachGesture(gestureId: Int) {
    var changed = false
    for (i in 0 until specCount) {
      if (specs[i].active && specs[i].gestureId == gestureId) {
        specs[i].reset()
        changed = true
      }
    }
    if (changed) compactSpecs()
  }

  private fun compactSpecs() {
    var write = 0
    for (read in 0 until specCount) {
      if (specs[read].active) {
        if (write != read) {
          val tmp = specs[write]
          specs[write] = specs[read]
          specs[read] = tmp
        }
        write++
      }
    }
    specCount = write
  }
}
