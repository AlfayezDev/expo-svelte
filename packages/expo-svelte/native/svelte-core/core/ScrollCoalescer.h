#pragma once

// Pure C++20 per-tag scroll-event coalescer for the Direct Svelte Engine (`ScrollCoalescer.h`).
//
// Invariant: at most ONE `"scroll"` wake notification per scroll tag may be in flight toward the
// JS thread at any time. While JS is busy flushing an earlier frame, every subsequent UI-thread
// `onScrollChanged` (90/120 Hz) overwrites the latest coordinates in-place with zero heap
// allocation, zero JSON serialization, and zero JNI/Expo bridge enqueueing. When JS calls
// `takePendingScroll(tag)`, it atomically reads the latest snapshot and clears the in-flight bit
// BEFORE running JS handlers, so any scroll step that arrives during the JS flush arms a fresh
// single wake for the next frame.
//
// ZERO Android, JNI, Folly, or JSI headers — tested directly under C++20 ASan+UBSan+LSan VOPR.

#include <cassert>
#include <cmath>
#include <cstdint>

namespace expo::sveltecore {

constexpr uint32_t kMaxPendingScrollSlots = 64u;
static_assert(kMaxPendingScrollSlots > 0u && (kMaxPendingScrollSlots & (kMaxPendingScrollSlots - 1u)) == 0u,
              "kMaxPendingScrollSlots must be a positive power of two");

struct DirectScrollSnapshot {
  int32_t tag = 0;
  float offsetX = 0.f;
  float offsetY = 0.f;
  float contentW = 0.f;
  float contentH = 0.f;
  float containerW = 0.f;
  float containerH = 0.f;
  float velocityX = 0.f;
  float velocityY = 0.f;
  double timestampMs = 0.0;
};

enum class ScrollPushOutcome : uint8_t {
  // Slot transitioned idle -> active: caller MUST emit exactly one lightweight wake to JS.
  EmitWake = 0,
  // Slot was already active: latest coordinates overwritten in place; caller emits NOTHING.
  Coalesced = 1,
  // All `kMaxPendingScrollSlots` slots are simultaneously in flight: caller should fall back.
  Overflow = 2,
  // Invalid (zero) tag rejected fail-closed.
  InvalidTag = 3,
};

class ScrollCoalescer {
 public:
  ScrollCoalescer() noexcept = default;

  [[nodiscard]] ScrollPushOutcome push(const DirectScrollSnapshot &raw) noexcept {
    if (raw.tag == 0) return ScrollPushOutcome::InvalidTag;
    const DirectScrollSnapshot snap = sanitize(raw);

    // First check if this tag already has an in-flight wake: overwrite latest snapshot in place.
    uint32_t freeIdx = kMaxPendingScrollSlots;
    for (uint32_t i = 0; i < kMaxPendingScrollSlots; ++i) {
      if (slots_[i].active) {
        if (slots_[i].snap.tag == snap.tag) {
          slots_[i].snap = snap;
          if (dstMutant_ == 1u) {
            // Test-only mutation: forgets to suppress duplicate wakes (must trip VOPR invariant).
            ++wakeCount_;
            return ScrollPushOutcome::EmitWake;
          }
          ++coalescedCount_;
          assertInvariants();
          return ScrollPushOutcome::Coalesced;
        }
      } else if (freeIdx == kMaxPendingScrollSlots) {
        freeIdx = i;
      }
    }

    if (freeIdx == kMaxPendingScrollSlots) {
      assertInvariants();
      return ScrollPushOutcome::Overflow;
    }

    slots_[freeIdx].active = true;
    slots_[freeIdx].snap = snap;
    ++activeCount_;
    ++wakeCount_;
    assertInvariants();
    return ScrollPushOutcome::EmitWake;
  }

  [[nodiscard]] bool take(int32_t tag, DirectScrollSnapshot &out) noexcept {
    if (tag == 0) return false;
    for (uint32_t i = 0; i < kMaxPendingScrollSlots; ++i) {
      if (slots_[i].active && slots_[i].snap.tag == tag) {
        out = slots_[i].snap;
        slots_[i].active = false;
        slots_[i].snap = DirectScrollSnapshot{};
        assert(activeCount_ > 0u);
        --activeCount_;
        assertInvariants();
        return true;
      }
    }
    return false;
  }

  void clearTag(int32_t tag) noexcept {
    if (tag == 0) return;
    for (uint32_t i = 0; i < kMaxPendingScrollSlots; ++i) {
      if (slots_[i].active && slots_[i].snap.tag == tag) {
        slots_[i].active = false;
        slots_[i].snap = DirectScrollSnapshot{};
        assert(activeCount_ > 0u);
        --activeCount_;
        assertInvariants();
        return;
      }
    }
  }

  void clearAll() noexcept {
    for (uint32_t i = 0; i < kMaxPendingScrollSlots; ++i) {
      slots_[i].active = false;
      slots_[i].snap = DirectScrollSnapshot{};
    }
    activeCount_ = 0u;
    assertInvariants();
  }

  uint32_t activeCount() const noexcept { return activeCount_; }
  uint64_t wakeCount() const noexcept { return wakeCount_; }
  uint64_t coalescedCount() const noexcept { return coalescedCount_; }

  // Test-only mutation hook for anti-theatre DST verification (`0` = production).
  void setDstMutant(uint32_t mutantId) noexcept { dstMutant_ = mutantId; }

  void assertInvariants() const noexcept {
    uint32_t counted = 0u;
    for (uint32_t i = 0; i < kMaxPendingScrollSlots; ++i) {
      if (!slots_[i].active) continue;
      assert(slots_[i].snap.tag != 0);
      ++counted;
      for (uint32_t j = i + 1u; j < kMaxPendingScrollSlots; ++j) {
        if (slots_[j].active) {
          assert(slots_[j].snap.tag != slots_[i].snap.tag);
        }
      }
    }
    assert(counted == activeCount_);
    assert(activeCount_ <= kMaxPendingScrollSlots);
  }

 private:
  struct Slot {
    bool active = false;
    DirectScrollSnapshot snap{};
  };

  static float finiteOrZero(float v) noexcept { return std::isfinite(v) ? v : 0.f; }

  static DirectScrollSnapshot sanitize(const DirectScrollSnapshot &in) noexcept {
    DirectScrollSnapshot out = in;
    out.offsetX = finiteOrZero(in.offsetX);
    out.offsetY = finiteOrZero(in.offsetY);
    out.contentW = finiteOrZero(in.contentW);
    out.contentH = finiteOrZero(in.contentH);
    out.containerW = finiteOrZero(in.containerW);
    out.containerH = finiteOrZero(in.containerH);
    out.velocityX = finiteOrZero(in.velocityX);
    out.velocityY = finiteOrZero(in.velocityY);
    out.timestampMs = std::isfinite(in.timestampMs) ? in.timestampMs : 0.0;
    return out;
  }

  Slot slots_[kMaxPendingScrollSlots]{};
  uint32_t activeCount_ = 0u;
  uint64_t wakeCount_ = 0u;
  uint64_t coalescedCount_ = 0u;
  uint32_t dstMutant_ = 0u;
};

}  // namespace expo::sveltecore
