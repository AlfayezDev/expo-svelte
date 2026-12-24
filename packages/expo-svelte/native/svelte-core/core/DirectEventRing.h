#pragma once

// Pure C++20 typed event ring for the Direct Svelte Engine (`DirectEventRing.h`).
//
// Invariants (verified under ASan+UBSan+LSan VOPR):
//   1. At most ONE wake notification is in flight toward JS at any time (`wakeArmed_`), across ALL
//      event kinds combined (touch, scroll, input, switch, image, modal, a11y, nav, surfaceConfig).
//   2. Strict FIFO causal ordering across all events. Coalescable events (`isCoalescableEventKind`)
//      overwrite in place only when no lifecycle barrier for the same `tag` sits after them.
//   3. Zero heap allocations on the UI thread for numeric/touch/scroll/focus/click/modal/switch/config
//      events; string payloads live in a pre-reserved bounded pool cleared on drain.
//   4. Bounded capacity (`kMaxQueuedDirectEvents = 256`, power of 2): overflow evicts the oldest
//      coalescable event first, else drops the oldest entry and increments `droppedCount_` (fail-closed).
//
// ZERO Android, JNI, Folly, or JSI headers.

#include <cassert>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

namespace expo::sveltecore {

constexpr uint32_t kMaxQueuedDirectEvents = 256u;
static_assert(kMaxQueuedDirectEvents > 0u && (kMaxQueuedDirectEvents & (kMaxQueuedDirectEvents - 1u)) == 0u,
              "kMaxQueuedDirectEvents must be a positive power of two");
constexpr uint32_t kDirectEventRingMask = kMaxQueuedDirectEvents - 1u;
constexpr uint32_t kMaxDirectTouchPoints = 16u;
constexpr uint32_t kMaxDirectEventStrings = 256u;

enum class DirectEventKind : uint8_t {
  Scroll = 0,
  ScrollBeginDrag = 1,
  ScrollEndDrag = 2,
  MomentumScrollBegin = 3,
  MomentumScrollEnd = 4,
  TouchStart = 5,
  TouchMove = 6,
  TouchEnd = 7,
  TouchCancel = 8,
  Click = 9,
  InputChange = 10,
  InputFocus = 11,
  InputBlur = 12,
  InputEndEditing = 13,
  InputSubmitEditing = 14,
  InputKeyPress = 15,
  InputSelectionChange = 16,
  InputContentSizeChange = 17,
  InputScroll = 18,
  SwitchChange = 19,
  ImageLoadStart = 20,
  ImageLoad = 21,
  ImageError = 22,
  ImageLoadEnd = 23,
  ModalRequestClose = 24,
  ModalShow = 25,
  ModalDismiss = 26,
  ModalSize = 27,
  AccessibilityAction = 28,
  NavDismissed = 29,
  NavExited = 30,
  NavAppear = 31,
  NavDisappear = 32,
  NavCancel = 33,
  NavDetentChange = 34,
  NavMetrics = 35,
  NavSelect = 36,
  NavPress = 37,
  SurfaceConfig = 38,
  SwipeEvent = 39,
  ListRange = 40,
  MotionFinish = 41,
  GestureEvent = 42,
  GestureUpdate = 43,
};

struct DirectTouchPoint {
  int32_t target = 0;
  int32_t identifier = 0;
  float pageX = 0.f;
  float pageY = 0.f;
  float localX = 0.f;
  float localY = 0.f;
};

struct DirectEventRecord {
  DirectEventKind kind = DirectEventKind::Click;
  uint8_t touchCount = 0u;
  int8_t changedIndex = -1;
  uint8_t reserved = 0u;
  int32_t tag = 0;
  int32_t i0 = 0;
  int32_t i1 = 0;
  int32_t i2 = 0;
  int32_t i3 = 0;
  int32_t i4 = 0;
  int32_t strIndex = -1;
  float f[8] = {0.f, 0.f, 0.f, 0.f, 0.f, 0.f, 0.f, 0.f};
  double timestampMs = 0.0;
  DirectTouchPoint touches[kMaxDirectTouchPoints]{};
};

enum class EventPushOutcome : uint8_t {
  // Ring armed its single in-flight wake: caller MUST invoke `onDirectWake()` outside the lock.
  EmitWake = 0,
  // Event queued behind an already-armed wake: caller emits NOTHING.
  Queued = 1,
  // Coalescable event overwrote an earlier compatible entry in place: caller emits NOTHING.
  Coalesced = 2,
  // Invalid tag rejected fail-closed.
  InvalidTag = 3,
  // Event dropped because bounded string pool remained full even after compaction.
  Dropped = 4,
};

inline bool isCoalescableEventKind(DirectEventKind k) noexcept {
  switch (k) {
    case DirectEventKind::Scroll:
    case DirectEventKind::TouchMove:
    case DirectEventKind::SurfaceConfig:
    case DirectEventKind::ModalSize:
    case DirectEventKind::InputContentSizeChange:
    case DirectEventKind::InputScroll:
    case DirectEventKind::ListRange:
    case DirectEventKind::GestureUpdate:
      return true;
    default:
      return false;
  }
}

inline bool isScrollLifecycleBarrier(DirectEventKind k) noexcept {
  switch (k) {
    case DirectEventKind::ScrollBeginDrag:
    case DirectEventKind::ScrollEndDrag:
    case DirectEventKind::MomentumScrollBegin:
    case DirectEventKind::MomentumScrollEnd:
      return true;
    default:
      return false;
  }
}

inline bool isTouchLifecycleBarrier(DirectEventKind k) noexcept {
  switch (k) {
    case DirectEventKind::TouchStart:
    case DirectEventKind::TouchEnd:
    case DirectEventKind::TouchCancel:
      return true;
    default:
      return false;
  }
}

inline bool isGestureLifecycleBarrier(DirectEventKind k) noexcept {
  return k == DirectEventKind::GestureEvent;
}

class DirectEventRing {
 public:
  DirectEventRing() {
    strings_.reserve(32u);
  }

  [[nodiscard]] EventPushOutcome push(const DirectEventRecord &raw, const std::string *strPayload = nullptr) {
    if (raw.tag == 0) return EventPushOutcome::InvalidTag;
    DirectEventRecord ev = sanitize(raw);
    ev.strIndex = -1;

    // In-place coalescing for high-frequency events, bounded by causal lifecycle barriers.
    if (isCoalescableEventKind(ev.kind) && count_ > 0u) {
      for (uint32_t rev = 0u; rev < count_; ++rev) {
        const uint32_t idx = (head_ + count_ - 1u - rev) & kDirectEventRingMask;
        DirectEventRecord &cur = ring_[idx];
        // Multi-touch TouchStart/TouchEnd/TouchCancel on any tag blocks coalescing TouchMove across it.
        if (dstMutant_ != 2u && ev.kind == DirectEventKind::TouchMove && isTouchLifecycleBarrier(cur.kind)) {
          break;
        }
        if (cur.tag != ev.tag) continue;
        if (cur.kind == ev.kind && (ev.kind != DirectEventKind::GestureUpdate || cur.i0 == ev.i0)) {
          if (strPayload != nullptr) {
            if (cur.strIndex >= 0 && static_cast<uint32_t>(cur.strIndex) < strings_.size()) {
              strings_[static_cast<uint32_t>(cur.strIndex)] = *strPayload;
              ev.strIndex = cur.strIndex;
            } else {
              ev.strIndex = appendString(*strPayload);
              if (ev.strIndex < 0) return EventPushOutcome::Dropped;
            }
          }
          cur = ev;
          ++coalescedCount_;
          if (!wakeArmed_ || dstMutant_ == 1u) {
            wakeArmed_ = true;
            ++wakeCount_;
            assertInvariants();
            return EventPushOutcome::EmitWake;
          }
          assertInvariants();
          return EventPushOutcome::Coalesced;
        }
        // Respect causal ordering barriers (mutant #2 bypasses barriers so VOPR catches illegal reorder).
        if (dstMutant_ != 2u) {
          if (ev.kind == DirectEventKind::Scroll && isScrollLifecycleBarrier(cur.kind)) break;
          if (ev.kind == DirectEventKind::TouchMove && isTouchLifecycleBarrier(cur.kind)) break;
          if (ev.kind == DirectEventKind::GestureUpdate && isGestureLifecycleBarrier(cur.kind)) break;
        }
      }
    }

    // Bounded overflow eviction: prefer dropping the oldest coalescable event, else drop oldest entry.
    if (count_ == kMaxQueuedDirectEvents) {
      evictOneForSpace();
    }

    if (strPayload != nullptr) {
      ev.strIndex = appendString(*strPayload);
      if (ev.strIndex < 0) {
        assertInvariants();
        return EventPushOutcome::Dropped;
      }
    }

    const uint32_t tail = (head_ + count_) & kDirectEventRingMask;
    ring_[tail] = ev;
    ++count_;

    if (!wakeArmed_ || dstMutant_ == 1u) {
      wakeArmed_ = true;
      ++wakeCount_;
      assertInvariants();
      return EventPushOutcome::EmitWake;
    }
    assertInvariants();
    return EventPushOutcome::Queued;
  }

  // Drains all queued events in strict FIFO order and disarms the single in-flight wake atomically.
  void drain(std::vector<DirectEventRecord> &outEvents, std::vector<std::string> &outStrings) {
    outEvents.clear();
    outStrings.clear();
    if (count_ > 0u) {
      outEvents.reserve(count_);
      for (uint32_t i = 0u; i < count_; ++i) {
        outEvents.push_back(ring_[(head_ + i) & kDirectEventRingMask]);
      }
      outStrings.swap(strings_);
      strings_.clear();
      head_ = 0u;
      count_ = 0u;
    }
    wakeArmed_ = false;
    assert(count_ == 0u && !wakeArmed_ && strings_.empty());
    assertInvariants();
  }

  void clearAll() noexcept {
    head_ = 0u;
    count_ = 0u;
    wakeArmed_ = false;
    strings_.clear();
    assertInvariants();
  }

  uint32_t size() const noexcept { return count_; }
  bool wakeArmed() const noexcept { return wakeArmed_; }
  uint64_t wakeCount() const noexcept { return wakeCount_; }
  uint64_t coalescedCount() const noexcept { return coalescedCount_; }
  uint64_t droppedCount() const noexcept { return droppedCount_; }

  // Test-only mutation hook for anti-theatre DST (`0` = production, `1` = duplicate wakes, `2` = coalesce past barrier).
  void setDstMutant(uint32_t mutantId) noexcept { dstMutant_ = mutantId; }

  void assertInvariants() const noexcept {
    assert(count_ <= kMaxQueuedDirectEvents);
    assert(head_ < kMaxQueuedDirectEvents);
    if (count_ > 0u) {
      assert(wakeArmed_);
    }
    for (uint32_t i = 0u; i < count_; ++i) {
      const DirectEventRecord &e = ring_[(head_ + i) & kDirectEventRingMask];
      assert(e.tag != 0);
      assert(e.touchCount <= kMaxDirectTouchPoints);
      if (e.strIndex >= 0) {
        assert(static_cast<uint32_t>(e.strIndex) < strings_.size());
      }
    }
  }

 private:
  static float finiteOrZero(float v) noexcept { return std::isfinite(v) ? v : 0.f; }

  static DirectEventRecord sanitize(const DirectEventRecord &in) noexcept {
    DirectEventRecord out = in;
    if (out.touchCount > kMaxDirectTouchPoints) {
      out.touchCount = static_cast<uint8_t>(kMaxDirectTouchPoints);
    }
    for (uint32_t i = 0u; i < 8u; ++i) {
      out.f[i] = finiteOrZero(in.f[i]);
    }
    out.timestampMs = std::isfinite(in.timestampMs) ? in.timestampMs : 0.0;
    for (uint32_t i = 0u; i < out.touchCount; ++i) {
      out.touches[i].pageX = finiteOrZero(in.touches[i].pageX);
      out.touches[i].pageY = finiteOrZero(in.touches[i].pageY);
      out.touches[i].localX = finiteOrZero(in.touches[i].localX);
      out.touches[i].localY = finiteOrZero(in.touches[i].localY);
    }
    return out;
  }

  void compactStrings() {
    std::vector<std::string> compacted;
    compacted.reserve(std::min<size_t>(strings_.size(), kMaxDirectEventStrings));
    for (uint32_t i = 0u; i < count_; ++i) {
      DirectEventRecord &e = ring_[(head_ + i) & kDirectEventRingMask];
      if (e.strIndex >= 0 && static_cast<uint32_t>(e.strIndex) < strings_.size()) {
        const int32_t nextIdx = static_cast<int32_t>(compacted.size());
        compacted.push_back(std::move(strings_[static_cast<uint32_t>(e.strIndex)]));
        e.strIndex = nextIdx;
      }
    }
    strings_.swap(compacted);
  }

  int32_t appendString(const std::string &s) {
    if (strings_.size() >= kMaxDirectEventStrings) {
      compactStrings();
    }
    if (strings_.size() >= kMaxDirectEventStrings) {
      // Fail closed without clobbering an earlier queued event's string payload.
      ++droppedCount_;
      return -1;
    }
    strings_.push_back(s);
    return static_cast<int32_t>(strings_.size() - 1u);
  }

  void removeRelative(uint32_t rel) noexcept {
    assert(rel < count_);
    for (uint32_t i = rel; i + 1u < count_; ++i) {
      ring_[(head_ + i) & kDirectEventRingMask] = ring_[(head_ + i + 1u) & kDirectEventRingMask];
    }
    --count_;
  }

  void evictOneForSpace() noexcept {
    assert(count_ == kMaxQueuedDirectEvents);
    // Prefer dropping the oldest coalescable event so discrete lifecycle events survive backpressure.
    for (uint32_t i = 0u; i < count_; ++i) {
      const DirectEventRecord &e = ring_[(head_ + i) & kDirectEventRingMask];
      if (isCoalescableEventKind(e.kind)) {
        removeRelative(i);
        ++droppedCount_;
        return;
      }
    }
    head_ = (head_ + 1u) & kDirectEventRingMask;
    --count_;
    ++droppedCount_;
  }

  DirectEventRecord ring_[kMaxQueuedDirectEvents]{};
  std::vector<std::string> strings_;
  uint32_t head_ = 0u;
  uint32_t count_ = 0u;
  bool wakeArmed_ = false;
  uint64_t wakeCount_ = 0u;
  uint64_t coalescedCount_ = 0u;
  uint64_t droppedCount_ = 0u;
  uint32_t dstMutant_ = 0u;
};

}  // namespace expo::sveltecore
