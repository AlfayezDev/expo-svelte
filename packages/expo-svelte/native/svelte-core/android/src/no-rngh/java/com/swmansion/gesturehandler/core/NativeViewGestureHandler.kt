package com.swmansion.gesturehandler.core

import android.view.MotionEvent
import android.view.View

/**
 * Compile-only stub used ONLY in slim `fabric: false` Android builds where `:react-native-gesture-handler`
 * is excluded from Gradle autolinking. R8 strips unused references at release time.
 */
class NativeViewGestureHandler {
  interface NativeViewGestureHandlerHook {
    fun shouldCancelRootViewGestureHandlerIfNecessary(): Boolean = false
    fun shouldStopNestedScroll(): Boolean = false
    fun shouldClearChildTouchTargets(): Boolean = false
    fun sendTouchEvent(view: View?, event: MotionEvent): Boolean = false
  }
}
