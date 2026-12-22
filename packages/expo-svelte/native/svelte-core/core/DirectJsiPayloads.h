#pragma once

// Shared JSI payload builders and TypedArray readers for `DirectEngineCore` & `DirectEventRing`.
// Included ONLY by platform JSI bridges (`android/.../DirectEngineJsi.cpp` and `ios/direct/DirectEngineJsi.mm`).
// NEVER included by `DirectEngineCore.{h,cpp}` or headless Linux VOPR targets (keeps core 100% JSI-free).

#include "DirectEventRing.h"

#include <jsi/jsi.h>

#include <cstdint>
#include <cstring>
#include <string>
#include <utility>
#include <vector>

namespace expo::sveltecore::jsi_bridge {

inline const char *eventNameForKind(DirectEventKind kind) noexcept {
  switch (kind) {
    case DirectEventKind::Scroll: return "scroll";
    case DirectEventKind::ScrollBeginDrag: return "scrollBeginDrag";
    case DirectEventKind::ScrollEndDrag: return "scrollEndDrag";
    case DirectEventKind::MomentumScrollBegin: return "momentumScrollBegin";
    case DirectEventKind::MomentumScrollEnd: return "momentumScrollEnd";
    case DirectEventKind::TouchStart: return "touchStart";
    case DirectEventKind::TouchMove: return "touchMove";
    case DirectEventKind::TouchEnd: return "touchEnd";
    case DirectEventKind::TouchCancel: return "touchCancel";
    case DirectEventKind::Click: return "click";
    case DirectEventKind::InputChange: return "change";
    case DirectEventKind::InputFocus: return "focus";
    case DirectEventKind::InputBlur: return "blur";
    case DirectEventKind::InputEndEditing: return "endEditing";
    case DirectEventKind::InputSubmitEditing: return "submitEditing";
    case DirectEventKind::InputKeyPress: return "keyPress";
    case DirectEventKind::InputSelectionChange: return "selectionChange";
    case DirectEventKind::InputContentSizeChange: return "contentSizeChange";
    case DirectEventKind::InputScroll: return "scroll";
    case DirectEventKind::SwitchChange: return "change";
    case DirectEventKind::ImageLoadStart: return "loadStart";
    case DirectEventKind::ImageLoad: return "load";
    case DirectEventKind::ImageError: return "error";
    case DirectEventKind::ImageLoadEnd: return "loadEnd";
    case DirectEventKind::ModalRequestClose: return "requestClose";
    case DirectEventKind::ModalShow: return "show";
    case DirectEventKind::ModalDismiss: return "dismiss";
    case DirectEventKind::ModalSize: return "modalSize";
    case DirectEventKind::AccessibilityAction: return "accessibilityAction";
    case DirectEventKind::NavDismissed: return "dismissed";
    case DirectEventKind::NavExited: return "exited";
    case DirectEventKind::NavAppear: return "appear";
    case DirectEventKind::NavDisappear: return "disappear";
    case DirectEventKind::NavCancel: return "cancel";
    case DirectEventKind::NavDetentChange: return "detentChange";
    case DirectEventKind::NavMetrics: return "metrics";
    case DirectEventKind::NavSelect: return "select";
    case DirectEventKind::NavPress: return "press";
    case DirectEventKind::SurfaceConfig: return "surfaceConfig";
    case DirectEventKind::SwipeEvent: return "swipeEvent";
    case DirectEventKind::ListRange: return "listRange";
    case DirectEventKind::MotionFinish: return "motionFinish";
    case DirectEventKind::GestureEvent: return "gestureEvent";
    case DirectEventKind::GestureUpdate: return "gestureUpdate";
  }
  return "unknown";
}

inline facebook::jsi::Object buildScrollPayloadJsi(
    facebook::jsi::Runtime &rt,
    const DirectEventRecord &ev) {
  auto contentOffset = facebook::jsi::Object(rt);
  contentOffset.setProperty(rt, "x", static_cast<double>(ev.f[0]));
  contentOffset.setProperty(rt, "y", static_cast<double>(ev.f[1]));

  auto contentSize = facebook::jsi::Object(rt);
  contentSize.setProperty(rt, "width", static_cast<double>(ev.f[2]));
  contentSize.setProperty(rt, "height", static_cast<double>(ev.f[3]));

  auto layoutMeasurement = facebook::jsi::Object(rt);
  layoutMeasurement.setProperty(rt, "width", static_cast<double>(ev.f[4]));
  layoutMeasurement.setProperty(rt, "height", static_cast<double>(ev.f[5]));

  auto velocity = facebook::jsi::Object(rt);
  velocity.setProperty(rt, "x", static_cast<double>(ev.f[6]));
  velocity.setProperty(rt, "y", static_cast<double>(ev.f[7]));

  auto obj = facebook::jsi::Object(rt);
  obj.setProperty(rt, "target", ev.tag);
  obj.setProperty(rt, "timestamp", ev.timestampMs);
  obj.setProperty(rt, "contentOffset", std::move(contentOffset));
  obj.setProperty(rt, "contentSize", std::move(contentSize));
  obj.setProperty(rt, "layoutMeasurement", std::move(layoutMeasurement));
  obj.setProperty(rt, "velocity", std::move(velocity));
  return obj;
}

inline facebook::jsi::Object buildDirectPayloadJsi(
    facebook::jsi::Runtime &rt,
    const DirectEventRecord &ev,
    const std::vector<std::string> &strings) {
  namespace jsi = facebook::jsi;
  auto getStr = [&]() -> const std::string & {
    static const std::string kEmpty;
    if (ev.strIndex >= 0 && static_cast<size_t>(ev.strIndex) < strings.size()) {
      return strings[static_cast<size_t>(ev.strIndex)];
    }
    return kEmpty;
  };
  switch (ev.kind) {
    case DirectEventKind::Scroll:
    case DirectEventKind::ScrollBeginDrag:
    case DirectEventKind::ScrollEndDrag:
    case DirectEventKind::MomentumScrollBegin:
    case DirectEventKind::MomentumScrollEnd:
      return buildScrollPayloadJsi(rt, ev);

    case DirectEventKind::TouchStart:
    case DirectEventKind::TouchMove:
    case DirectEventKind::TouchEnd:
    case DirectEventKind::TouchCancel: {
      const bool single = (ev.kind == DirectEventKind::TouchStart || ev.kind == DirectEventKind::TouchEnd);
      const bool isMove = (ev.kind == DirectEventKind::TouchMove);
      const bool isEnd = (ev.kind == DirectEventKind::TouchEnd);
      const bool isCancel = (ev.kind == DirectEventKind::TouchCancel);
      const int count = static_cast<int>(ev.touchCount);
      const int chIdx = static_cast<int>(ev.changedIndex);
      const int primaryIdx = (single && chIdx >= 0 && chIdx < count) ? chIdx : 0;

      auto mkTouch = [&](int i) {
        const auto &tp = ev.touches[i];
        auto o = jsi::Object(rt);
        o.setProperty(rt, "identifier", tp.identifier);
        o.setProperty(rt, "target", tp.target);
        o.setProperty(rt, "pageX", static_cast<double>(tp.pageX));
        o.setProperty(rt, "pageY", static_cast<double>(tp.pageY));
        o.setProperty(rt, "locationX", static_cast<double>(tp.localX));
        o.setProperty(rt, "locationY", static_cast<double>(tp.localY));
        o.setProperty(rt, "timestamp", ev.timestampMs);
        return o;
      };

      int touchesN = 0;
      int changedN = 0;
      int targetN = 0;
      for (int i = 0; i < count; ++i) {
        if (isMove || isCancel || i == chIdx) ++changedN;
        if (!isCancel && !(isEnd && i == chIdx)) {
          ++touchesN;
          if (ev.touches[i].target == ev.tag) ++targetN;
        }
      }
      auto touchesArr = jsi::Array(rt, static_cast<size_t>(touchesN));
      auto changedArr = jsi::Array(rt, static_cast<size_t>(changedN));
      auto targetArr = jsi::Array(rt, static_cast<size_t>(targetN));
      size_t ti = 0, ci = 0, tti = 0;
      for (int i = 0; i < count; ++i) {
        if (isMove || isCancel || i == chIdx) {
          changedArr.setValueAtIndex(rt, ci++, mkTouch(i));
        }
        if (!isCancel && !(isEnd && i == chIdx)) {
          touchesArr.setValueAtIndex(rt, ti++, mkTouch(i));
          if (ev.touches[i].target == ev.tag) {
            targetArr.setValueAtIndex(rt, tti++, mkTouch(i));
          }
        }
      }

      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "target", ev.tag);
      obj.setProperty(rt, "timestamp", ev.timestampMs);
      if (count > 0) {
        const auto &p = ev.touches[primaryIdx];
        obj.setProperty(rt, "identifier", p.identifier);
        obj.setProperty(rt, "pageX", static_cast<double>(p.pageX));
        obj.setProperty(rt, "pageY", static_cast<double>(p.pageY));
        obj.setProperty(rt, "locationX", static_cast<double>(p.localX));
        obj.setProperty(rt, "locationY", static_cast<double>(p.localY));
      }
      obj.setProperty(rt, "touches", std::move(touchesArr));
      obj.setProperty(rt, "changedTouches", std::move(changedArr));
      obj.setProperty(rt, "targetTouches", std::move(targetArr));
      return obj;
    }

    case DirectEventKind::InputChange: {
      auto sel = jsi::Object(rt);
      sel.setProperty(rt, "start", ev.i1);
      sel.setProperty(rt, "end", ev.i2);
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "text", jsi::String::createFromUtf8(rt, getStr()));
      obj.setProperty(rt, "eventCount", ev.i0);
      obj.setProperty(rt, "target", ev.tag);
      obj.setProperty(rt, "selection", std::move(sel));
      return obj;
    }

    case DirectEventKind::InputEndEditing:
    case DirectEventKind::InputSubmitEditing: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "target", ev.tag);
      obj.setProperty(rt, "text", jsi::String::createFromUtf8(rt, getStr()));
      return obj;
    }

    case DirectEventKind::InputKeyPress: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "key", jsi::String::createFromUtf8(rt, getStr()));
      return obj;
    }

    case DirectEventKind::InputSelectionChange: {
      auto sel = jsi::Object(rt);
      sel.setProperty(rt, "start", ev.i1);
      sel.setProperty(rt, "end", ev.i2);
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "selection", std::move(sel));
      return obj;
    }

    case DirectEventKind::InputContentSizeChange: {
      auto cs = jsi::Object(rt);
      cs.setProperty(rt, "width", static_cast<double>(ev.f[0]));
      cs.setProperty(rt, "height", static_cast<double>(ev.f[1]));
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "contentSize", std::move(cs));
      obj.setProperty(rt, "target", ev.tag);
      return obj;
    }

    case DirectEventKind::InputScroll: {
      auto co = jsi::Object(rt);
      co.setProperty(rt, "x", static_cast<double>(ev.f[0]));
      co.setProperty(rt, "y", static_cast<double>(ev.f[1]));
      auto lm = jsi::Object(rt);
      lm.setProperty(rt, "width", static_cast<double>(ev.f[2]));
      lm.setProperty(rt, "height", static_cast<double>(ev.f[3]));
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "contentOffset", std::move(co));
      obj.setProperty(rt, "layoutMeasurement", std::move(lm));
      obj.setProperty(rt, "target", ev.tag);
      obj.setProperty(rt, "timestamp", ev.timestampMs);
      obj.setProperty(rt, "responderIgnoreScroll", true);
      return obj;
    }

    case DirectEventKind::SwitchChange: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "value", ev.i0 != 0);
      obj.setProperty(rt, "target", ev.tag);
      return obj;
    }

    case DirectEventKind::ImageLoad: {
      auto src = jsi::Object(rt);
      src.setProperty(rt, "uri", jsi::String::createFromUtf8(rt, getStr()));
      src.setProperty(rt, "width", static_cast<double>(ev.f[0]));
      src.setProperty(rt, "height", static_cast<double>(ev.f[1]));
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "source", std::move(src));
      return obj;
    }

    case DirectEventKind::ImageError: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "error", jsi::String::createFromUtf8(rt, getStr()));
      return obj;
    }

    case DirectEventKind::ModalSize: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "width", static_cast<double>(ev.f[0]));
      obj.setProperty(rt, "height", static_cast<double>(ev.f[1]));
      return obj;
    }

    case DirectEventKind::AccessibilityAction: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "actionName", jsi::String::createFromUtf8(rt, getStr()));
      return obj;
    }

    case DirectEventKind::NavDismissed: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "dismissCount", 1);
      obj.setProperty(rt, "target", ev.tag);
      return obj;
    }

    case DirectEventKind::NavDetentChange: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "index", ev.i0);
      obj.setProperty(rt, "fraction", static_cast<double>(ev.f[0]));
      obj.setProperty(rt, "target", ev.tag);
      return obj;
    }

    case DirectEventKind::NavMetrics: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "height", static_cast<double>(ev.f[0]));
      obj.setProperty(rt, "inset", static_cast<double>(ev.f[1]));
      obj.setProperty(rt, "target", ev.tag);
      return obj;
    }

    case DirectEventKind::NavSelect:
    case DirectEventKind::NavPress: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "key", jsi::String::createFromUtf8(rt, getStr()));
      obj.setProperty(rt, "index", ev.i0);
      obj.setProperty(rt, "target", ev.tag);
      return obj;
    }

    case DirectEventKind::SurfaceConfig: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "widthDp", static_cast<double>(ev.f[0]));
      obj.setProperty(rt, "heightDp", static_cast<double>(ev.f[1]));
      obj.setProperty(rt, "density", static_cast<double>(ev.f[2]));
      obj.setProperty(rt, "fontScale", static_cast<double>(ev.f[3]));
      obj.setProperty(rt, "rtl", ev.i0 != 0);
      return obj;
    }

    case DirectEventKind::SwipeEvent: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "target", ev.tag);
      obj.setProperty(rt, "eventCode", ev.i0);
      obj.setProperty(rt, "side", ev.i1);
      return obj;
    }

    case DirectEventKind::ListRange: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "target", ev.tag);
      obj.setProperty(rt, "reqStart", ev.i0);
      obj.setProperty(rt, "reqEnd", ev.i1);
      obj.setProperty(rt, "firstVisible", ev.i2);
      obj.setProperty(rt, "lastVisible", ev.i3);
      obj.setProperty(rt, "isAtEnd", (ev.i4 & 1) != 0);
      obj.setProperty(rt, "totalCount", ev.i4 >> 1);
      obj.setProperty(rt, "scrollOffset", static_cast<double>(ev.f[0]));
      obj.setProperty(rt, "contentExtent", static_cast<double>(ev.f[1]));
      obj.setProperty(rt, "viewport", static_cast<double>(ev.f[2]));
      obj.setProperty(rt, "velocity", static_cast<double>(ev.f[3]));
      return obj;
    }

    case DirectEventKind::MotionFinish: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "id", ev.tag);
      obj.setProperty(rt, "seq", ev.i0);
      obj.setProperty(rt, "finished", ev.i1 != 0);
      obj.setProperty(rt, "value", static_cast<double>(ev.f[0]));
      obj.setProperty(rt, "finishedAtMs", ev.timestampMs);
      return obj;
    }

    case DirectEventKind::GestureEvent:
    case DirectEventKind::GestureUpdate: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "target", ev.tag);
      obj.setProperty(rt, "gestureId", ev.i0);
      obj.setProperty(rt, "phase", ev.i1);
      obj.setProperty(rt, "state", ev.i2);
      obj.setProperty(rt, "translationX", static_cast<double>(ev.f[0]));
      obj.setProperty(rt, "translationY", static_cast<double>(ev.f[1]));
      obj.setProperty(rt, "velocityX", static_cast<double>(ev.f[2]));
      obj.setProperty(rt, "velocityY", static_cast<double>(ev.f[3]));
      obj.setProperty(rt, "x", static_cast<double>(ev.f[4]));
      obj.setProperty(rt, "y", static_cast<double>(ev.f[5]));
      obj.setProperty(rt, "scale", static_cast<double>(ev.f[6]));
      obj.setProperty(rt, "absoluteY", static_cast<double>(ev.f[7]));
      return obj;
    }

    case DirectEventKind::Click:
    case DirectEventKind::InputFocus:
    case DirectEventKind::InputBlur:
    case DirectEventKind::ImageLoadStart:
    case DirectEventKind::ImageLoadEnd:
    case DirectEventKind::ModalRequestClose:
    case DirectEventKind::ModalShow:
    case DirectEventKind::ModalDismiss:
    case DirectEventKind::NavExited:
    case DirectEventKind::NavAppear:
    case DirectEventKind::NavDisappear:
    case DirectEventKind::NavCancel:
    default: {
      auto obj = jsi::Object(rt);
      obj.setProperty(rt, "target", ev.tag);
      return obj;
    }
  }
}

// Reads a TypedArray (`Int32Array`/`Uint32Array`/`Float32Array`), raw `ArrayBuffer`, or plain JS `Array` of 32-bit words.
template <typename T>
inline bool readWordArray(facebook::jsi::Runtime &rt, const facebook::jsi::Value &val, std::vector<T> &out) {
  static_assert(sizeof(T) == 4, "readWordArray requires a 4-byte scalar type");
  if (!val.isObject()) return false;
  auto obj = val.asObject(rt);
  if (obj.isArrayBuffer(rt)) {
    auto ab = obj.getArrayBuffer(rt);
    const size_t n = ab.size(rt) / sizeof(T);
    out.resize(n);
    if (n > 0) std::memcpy(out.data(), ab.data(rt), n * sizeof(T));
    return true;
  }
  if (obj.isArray(rt)) {
    auto arr = obj.asArray(rt);
    const size_t n = arr.size(rt);
    out.resize(n);
    for (size_t i = 0; i < n; ++i) {
      out[i] = static_cast<T>(arr.getValueAtIndex(rt, i).asNumber());
    }
    return true;
  }
  if (obj.hasProperty(rt, "buffer") && obj.hasProperty(rt, "byteLength")) {
    auto bufVal = obj.getProperty(rt, "buffer");
    if (bufVal.isObject()) {
      auto bufObj = bufVal.asObject(rt);
      if (bufObj.isArrayBuffer(rt)) {
        auto ab = bufObj.getArrayBuffer(rt);
        const size_t byteOffset = obj.hasProperty(rt, "byteOffset")
            ? static_cast<size_t>(obj.getProperty(rt, "byteOffset").asNumber())
            : 0u;
        const size_t byteLength = static_cast<size_t>(obj.getProperty(rt, "byteLength").asNumber());
        const size_t abSize = ab.size(rt);
        if (byteOffset <= abSize && byteLength <= abSize - byteOffset) {
          const size_t n = byteLength / sizeof(T);
          out.resize(n);
          if (n > 0) std::memcpy(out.data(), ab.data(rt) + byteOffset, n * sizeof(T));
          return true;
        }
      }
    }
  }
  return false;
}

// Zero-copy pointer slice for aligned `Int32Array` / `ArrayBuffer`, returning false if copy fallback is needed.
inline bool tryBorrowInt32Slice(
    facebook::jsi::Runtime &rt,
    const facebook::jsi::Value &val,
    const int32_t *&outPtr,
    uint32_t &outCount) {
  if (!val.isObject()) return false;
  auto obj = val.asObject(rt);
  if (obj.isArrayBuffer(rt)) {
    auto ab = obj.getArrayBuffer(rt);
    const auto *raw = ab.data(rt);
    if ((reinterpret_cast<uintptr_t>(raw) & 3u) != 0u) return false;
    outPtr = reinterpret_cast<const int32_t *>(raw);
    outCount = static_cast<uint32_t>(ab.size(rt) / sizeof(int32_t));
    return true;
  }
  if (obj.hasProperty(rt, "buffer") && obj.hasProperty(rt, "byteLength")) {
    auto bufVal = obj.getProperty(rt, "buffer");
    if (bufVal.isObject()) {
      auto bufObj = bufVal.asObject(rt);
      if (bufObj.isArrayBuffer(rt)) {
        auto ab = bufObj.getArrayBuffer(rt);
        const size_t byteOffset = obj.hasProperty(rt, "byteOffset")
            ? static_cast<size_t>(obj.getProperty(rt, "byteOffset").asNumber())
            : 0u;
        const size_t byteLength = static_cast<size_t>(obj.getProperty(rt, "byteLength").asNumber());
        const size_t abSize = ab.size(rt);
        const auto *base = ab.data(rt);
        if ((byteOffset & 3u) == 0u &&
            (reinterpret_cast<uintptr_t>(base) & 3u) == 0u &&
            byteOffset <= abSize &&
            byteLength <= abSize - byteOffset) {
          outPtr = reinterpret_cast<const int32_t *>(base + byteOffset);
          outCount = static_cast<uint32_t>(byteLength / sizeof(int32_t));
          return true;
        }
      }
    }
  }
  return false;
}

inline bool readStringArray(
    facebook::jsi::Runtime &rt,
    const facebook::jsi::Value &val,
    std::vector<std::string> &out) {
  if (!val.isObject()) return false;
  auto obj = val.asObject(rt);
  if (!obj.isArray(rt)) return false;
  auto arr = obj.asArray(rt);
  const size_t n = arr.size(rt);
  out.clear();
  out.reserve(n);
  for (size_t i = 0; i < n; ++i) {
    out.push_back(arr.getValueAtIndex(rt, i).asString(rt).utf8(rt));
  }
  return true;
}

}  // namespace expo::sveltecore::jsi_bridge
