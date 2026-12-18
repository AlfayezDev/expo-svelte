package com.swmansion.gesturehandler.react

import android.view.MotionEvent
import android.view.ViewGroup
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactContext

/**
 * Compile-only stubs used ONLY in slim `fabric: false` Android builds where `:react-native-gesture-handler`
 * is excluded from Gradle autolinking.
 */
class RNGestureHandlerModule : NativeModule {
  override fun getName(): String = "RNGestureHandlerModule"
  override fun initialize() {}
  override fun canOverrideExistingModule(): Boolean = false
  override fun invalidate() {}

  companion object {
    val registries: Map<Int, Any> = emptyMap()
    fun getModule(moduleId: Int): RNGestureHandlerModule? = null
  }
}

class RNGestureHandlerRootHelper(
  @Suppress("UNUSED_PARAMETER") context: ReactContext,
  @Suppress("UNUSED_PARAMETER") wrappedView: ViewGroup,
  @Suppress("UNUSED_PARAMETER") moduleId: Int,
) {
  fun dispatchTouchEvent(ev: MotionEvent): Boolean = false
  fun requestDisallowInterceptTouchEvent() {}
  fun onNativeDispatchStart() {}
  fun onNativeDispatchEnd(ev: MotionEvent) {}
  fun tearDown() {}
}
