#pragma once

// Platform-neutral C++20 session state and DirectEventRecord dispatch helpers
// shared by Android (`android/src/main/cpp/*`) and iOS (`ios/direct/DirectEngineJsi.mm`).
// Must stay free of JSI, JNI, and ObjC headers.
//
// Lock order:
//   - `coreMutex` (Level 1): JS-thread confined; never held across platform callbacks.
//   - `eventRingMutex` (Level 0): guards `eventRing` only; released before `wake()`.

#include "DirectEngineCore.h"
#include "DirectEventRing.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <mutex>
#include <string>

namespace expo::sveltecore::bridge {

inline double steadyNowMs() noexcept {
  return std::chrono::duration<double, std::milli>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

inline double systemNowMs() noexcept {
  return std::chrono::duration<double, std::milli>(
             std::chrono::system_clock::now().time_since_epoch())
      .count();
}

template <typename Measurer>
struct DirectEngineSession {
  Measurer measurer;
  DirectEngineCore core;
  std::mutex coreMutex;       // Level 1: JS thread only
  std::mutex eventRingMutex;  // Level 0: leaf lock; released before wake()
  DirectEventRing eventRing;
  std::atomic<uint64_t> epoch{1u};

  explicit DirectEngineSession(bool emitPixels = true) : measurer(), core(&measurer) {
    core.setEmitPixels(emitPixels);
  }

  uint64_t bumpEpoch() noexcept {
    return epoch.fetch_add(1u, std::memory_order_acq_rel) + 1u;
  }

  uint64_t currentEpoch() const noexcept {
    return epoch.load(std::memory_order_acquire);
  }

  void clearEventRing() noexcept {
    std::lock_guard<std::mutex> lock(eventRingMutex);
    eventRing.clearAll();
  }

  template <typename ClearPreparedFn>
  void resetForReload(ClearPreparedFn &&clearPrepared) {
    clearEventRing();
    std::lock_guard<std::mutex> lock(coreMutex);
    core.resetAll();
    clearPrepared(measurer);
  }

  template <typename WakeFn>
  void pushEvent(const DirectEventRecord &ev, const std::string *strPayload, WakeFn &&wake) {
    EventPushOutcome outcome;
    {
      std::lock_guard<std::mutex> lock(eventRingMutex);
      outcome = eventRing.push(ev, strPayload);
    }
    if (outcome == EventPushOutcome::EmitWake) {
      wake();
    }
  }
};

// Shared DirectEventRecord builders (1:1 parity across Android JNI & iOS ObjC++).

template <typename Session, typename WakeFn>
inline void dispatchSurfaceConfig(
    Session &sess, WakeFn &&wake,
    int32_t surfaceId, float widthDp, float heightDp, float density, float fontScale, bool rtl) {
  DirectEventRecord rec{};
  rec.kind = DirectEventKind::SurfaceConfig;
  rec.tag = surfaceId;
  rec.f[0] = widthDp;
  rec.f[1] = heightDp;
  rec.f[2] = density;
  rec.f[3] = fontScale;
  rec.i0 = rtl ? 1 : 0;
  sess.pushEvent(rec, nullptr, wake);
}

/// `offsetY` is JavaScript's: 0 at rest, also where the content rests `headerInset` below the scroll view's top. `getBoundingClientRect` needs the content's own position.
template <typename Session, typename WakeFn>
inline void dispatchScroll(
    Session &sess, WakeFn &&wake,
    int32_t tag, int32_t kind,
    float offsetX, float offsetY, float contentW, float contentH,
    float containerW, float containerH, float velocityX, float velocityY, float headerInset = 0.f) {
  sess.core.updateScrollOffset(tag, offsetX, offsetY - headerInset);
  static constexpr DirectEventKind kKinds[5] = {
      DirectEventKind::Scroll,
      DirectEventKind::ScrollBeginDrag,
      DirectEventKind::ScrollEndDrag,
      DirectEventKind::MomentumScrollBegin,
      DirectEventKind::MomentumScrollEnd,
  };
  DirectEventRecord rec{};
  rec.kind = (kind >= 0 && kind < 5) ? kKinds[kind] : DirectEventKind::Scroll;
  rec.tag = tag;
  rec.f[0] = offsetX;
  rec.f[1] = offsetY;
  rec.f[2] = contentW;
  rec.f[3] = contentH;
  rec.f[4] = containerW;
  rec.f[5] = containerH;
  rec.f[6] = velocityX;
  rec.f[7] = velocityY;
  rec.timestampMs = steadyNowMs();
  sess.pushEvent(rec, nullptr, wake);
}

template <typename Session, typename WakeFn>
inline void dispatchTouch(
    Session &sess, WakeFn &&wake,
    int32_t tag, int32_t kind, double timestampMs, int32_t changedIndex, uint32_t touchCount,
    const int32_t *targets, const int32_t *identifiers,
    const float *pageX, const float *pageY, const float *localX, const float *localY) {
  static constexpr DirectEventKind kKinds[4] = {
      DirectEventKind::TouchStart,
      DirectEventKind::TouchMove,
      DirectEventKind::TouchEnd,
      DirectEventKind::TouchCancel,
  };
  DirectEventRecord rec{};
  rec.kind = (kind >= 0 && kind < 4) ? kKinds[kind] : DirectEventKind::TouchCancel;
  rec.tag = tag;
  rec.timestampMs = timestampMs;
  const uint8_t clamped = static_cast<uint8_t>(std::min<uint32_t>(touchCount, kMaxDirectTouchPoints));
  rec.touchCount = clamped;
  rec.changedIndex = (changedIndex >= 0 && changedIndex < static_cast<int32_t>(clamped))
      ? static_cast<int8_t>(changedIndex)
      : static_cast<int8_t>(-1);
  for (uint8_t i = 0u; i < clamped; ++i) {
    rec.touches[i].target = targets[i];
    rec.touches[i].identifier = identifiers[i];
    rec.touches[i].pageX = pageX[i];
    rec.touches[i].pageY = pageY[i];
    rec.touches[i].localX = localX[i];
    rec.touches[i].localY = localY[i];
  }
  sess.pushEvent(rec, nullptr, wake);
}

template <typename Session, typename WakeFn>
inline void dispatchClick(Session &sess, WakeFn &&wake, int32_t tag) {
  DirectEventRecord rec{};
  rec.kind = DirectEventKind::Click;
  rec.tag = tag;
  sess.pushEvent(rec, nullptr, wake);
}

template <typename Session, typename WakeFn>
inline void dispatchInput(
    Session &sess, WakeFn &&wake,
    int32_t tag, int32_t kind, int32_t eventCount, int32_t selStart, int32_t selEnd,
    const std::string *text) {
  static constexpr DirectEventKind kKinds[7] = {
      DirectEventKind::InputChange,
      DirectEventKind::InputFocus,
      DirectEventKind::InputBlur,
      DirectEventKind::InputEndEditing,
      DirectEventKind::InputSubmitEditing,
      DirectEventKind::InputKeyPress,
      DirectEventKind::InputSelectionChange,
  };
  if (kind < 0 || kind >= 7) return;
  DirectEventRecord rec{};
  rec.kind = kKinds[kind];
  rec.tag = tag;
  rec.i0 = eventCount;
  rec.i1 = selStart;
  rec.i2 = selEnd;
  sess.pushEvent(rec, text, wake);
}

template <typename Session, typename WakeFn>
inline void dispatchInputContentSize(Session &sess, WakeFn &&wake, int32_t tag, float width, float height) {
  DirectEventRecord rec{};
  rec.kind = DirectEventKind::InputContentSizeChange;
  rec.tag = tag;
  rec.f[0] = width;
  rec.f[1] = height;
  sess.pushEvent(rec, nullptr, wake);
}

template <typename Session, typename WakeFn>
inline void dispatchInputScroll(
    Session &sess, WakeFn &&wake,
    int32_t tag, float offsetX, float offsetY, float viewportW, float viewportH, double timestampMs) {
  DirectEventRecord rec{};
  rec.kind = DirectEventKind::InputScroll;
  rec.tag = tag;
  rec.f[0] = offsetX;
  rec.f[1] = offsetY;
  rec.f[2] = viewportW;
  rec.f[3] = viewportH;
  rec.timestampMs = timestampMs;
  sess.pushEvent(rec, nullptr, wake);
}

template <typename Session, typename WakeFn>
inline void dispatchSwitchChange(Session &sess, WakeFn &&wake, int32_t tag, bool value) {
  DirectEventRecord rec{};
  rec.kind = DirectEventKind::SwitchChange;
  rec.tag = tag;
  rec.i0 = value ? 1 : 0;
  sess.pushEvent(rec, nullptr, wake);
}

template <typename Session, typename WakeFn>
inline void dispatchImage(
    Session &sess, WakeFn &&wake,
    int32_t tag, int32_t kind, float width, float height, const std::string *strPayload) {
  static constexpr DirectEventKind kKinds[4] = {
      DirectEventKind::ImageLoadStart,
      DirectEventKind::ImageLoad,
      DirectEventKind::ImageError,
      DirectEventKind::ImageLoadEnd,
  };
  if (kind < 0 || kind >= 4) return;
  DirectEventRecord rec{};
  rec.kind = kKinds[kind];
  rec.tag = tag;
  rec.f[0] = width;
  rec.f[1] = height;
  sess.pushEvent(rec, strPayload, wake);
}

template <typename Session, typename WakeFn>
inline void dispatchModal(
    Session &sess, WakeFn &&wake,
    int32_t tag, int32_t kind, float width = 0.f, float height = 0.f) {
  static constexpr DirectEventKind kKinds[4] = {
      DirectEventKind::ModalRequestClose,
      DirectEventKind::ModalShow,
      DirectEventKind::ModalDismiss,
      DirectEventKind::ModalSize,
  };
  if (kind < 0 || kind >= 4) return;
  DirectEventRecord rec{};
  rec.kind = kKinds[kind];
  rec.tag = tag;
  rec.f[0] = width;
  rec.f[1] = height;
  sess.pushEvent(rec, nullptr, wake);
}

template <typename Session, typename WakeFn>
inline void dispatchAccessibilityAction(
    Session &sess, WakeFn &&wake, int32_t tag, const std::string &actionName) {
  DirectEventRecord rec{};
  rec.kind = DirectEventKind::AccessibilityAction;
  rec.tag = tag;
  sess.pushEvent(rec, &actionName, wake);
}

template <typename Session, typename WakeFn>
inline void dispatchNav(
    Session &sess, WakeFn &&wake,
    int32_t tag, DirectEventKind kind, int32_t intArg = 0, float f0 = 0.f, float f1 = 0.f,
    const std::string *key = nullptr) {
  DirectEventRecord rec{};
  rec.kind = kind;
  rec.tag = tag;
  rec.i0 = intArg;
  rec.f[0] = f0;
  rec.f[1] = f1;
  sess.pushEvent(rec, key, wake);
}

template <typename Session, typename WakeFn>
inline void dispatchNavByIndex(
    Session &sess, WakeFn &&wake,
    int32_t tag, int32_t kindIndex, int32_t intArg, float f0, float f1, const std::string *key) {
  static constexpr DirectEventKind kKinds[9] = {
      DirectEventKind::NavDismissed,
      DirectEventKind::NavExited,
      DirectEventKind::NavAppear,
      DirectEventKind::NavDisappear,
      DirectEventKind::NavCancel,
      DirectEventKind::NavDetentChange,
      DirectEventKind::NavMetrics,
      DirectEventKind::NavSelect,
      DirectEventKind::NavPress,
  };
  if (kindIndex < 0 || kindIndex >= 9) return;
  dispatchNav(sess, wake, tag, kKinds[kindIndex], intArg, f0, f1, key);
}

template <typename Session, typename WakeFn>
inline void dispatchSwipeEvent(Session &sess, WakeFn &&wake, int32_t tag, int32_t eventCode, int32_t side) {
  DirectEventRecord rec{};
  rec.kind = DirectEventKind::SwipeEvent;
  rec.tag = tag;
  rec.i0 = eventCode;
  rec.i1 = side;
  sess.pushEvent(rec, nullptr, wake);
}

template <typename Session, typename WakeFn>
inline void dispatchListRange(
    Session &sess, WakeFn &&wake,
    int32_t tag, int32_t reqStart, int32_t reqEnd, int32_t firstVisible, int32_t lastVisible,
    float scrollOffset, float contentExtent, float viewport, float velocity,
    bool isAtEnd, int32_t totalCount) {
  DirectEventRecord rec{};
  rec.kind = DirectEventKind::ListRange;
  rec.tag = tag;
  rec.i0 = reqStart;
  rec.i1 = reqEnd;
  rec.i2 = firstVisible;
  rec.i3 = lastVisible;
  const uint32_t clampedCount = totalCount > 0 ? static_cast<uint32_t>(totalCount) : 0u;
  rec.i4 = static_cast<int32_t>((clampedCount << 1) | (isAtEnd ? 1u : 0u));
  rec.f[0] = scrollOffset;
  rec.f[1] = contentExtent;
  rec.f[2] = viewport;
  rec.f[3] = velocity;
  sess.pushEvent(rec, nullptr, wake);
}

template <typename Session, typename WakeFn>
inline void dispatchMotionFinish(
    Session &sess, WakeFn &&wake, int32_t motionId, int32_t seq, bool finished, float value) {
  if (motionId <= 0) return;
  DirectEventRecord rec{};
  rec.kind = DirectEventKind::MotionFinish;
  rec.tag = motionId;
  rec.i0 = seq;
  rec.i1 = finished ? 1 : 0;
  rec.f[0] = value;
  rec.timestampMs = systemNowMs();
  sess.pushEvent(rec, nullptr, wake);
}

template <typename Session, typename WakeFn>
inline void dispatchGestureEvent(
    Session &sess, WakeFn &&wake,
    int32_t tag, int32_t gestureId, int32_t phase, int32_t stateFlags,
    float tx, float ty, float vx, float vy, float localX, float localY, float scale, float absY) {
  DirectEventRecord rec{};
  rec.kind = (phase == 2) ? DirectEventKind::GestureUpdate : DirectEventKind::GestureEvent;
  rec.tag = tag;
  rec.i0 = gestureId;
  rec.i1 = phase;
  rec.i2 = stateFlags;
  rec.f[0] = tx;
  rec.f[1] = ty;
  rec.f[2] = vx;
  rec.f[3] = vy;
  rec.f[4] = localX;
  rec.f[5] = localY;
  rec.f[6] = scale;
  rec.f[7] = absY;
  sess.pushEvent(rec, nullptr, wake);
}

}  // namespace expo::sveltecore::bridge
