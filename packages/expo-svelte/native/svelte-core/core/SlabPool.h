#pragma once

// Generational-slot companion slab pools (`SlabPool.h`).
// Platform-neutral C++20 — ZERO Android, UIKit, Fabric, Folly, or JSI headers.
//
// Tier 2 (Node-Slot Lifetime):
//   `SlabPool<T>` backs rare per-kind, per-edge, decor, a11y, text, nav, and override state so
//   `NodeProps` stays a trivially-destructible ~80 B POD. Pools retain internal heap capacity
//   across slot recycles via `resetForReuse()`, driving steady-state churn allocations to zero.

#include <cassert>
#include <cstdint>
#include <vector>

namespace expo::sveltecore {

constexpr uint16_t kNoSlab = 0xFFFFu;

template <typename T>
concept HasResetForReuse = requires(T &v) {
  v.resetForReuse();
};

template <typename T, uint16_t kMaxCap = 65535u>
class SlabPool {
 public:
  static_assert(kMaxCap <= kNoSlab, "SlabPool kMaxCap must fit indices [0..kNoSlab-1]");

  uint16_t alloc() {
    if (!freeList_.empty()) {
      const uint16_t idx = freeList_.back();
      freeList_.pop_back();
      assert(idx < items_.size());
      assert(alive_[idx] == 0u);
      alive_[idx] = 1u;
      ++liveCount_;
      return idx;
    }
    if (items_.size() >= kMaxCap) {
      return kNoSlab;
    }
    const uint16_t idx = static_cast<uint16_t>(items_.size());
    items_.emplace_back();
    alive_.push_back(1u);
    if (freeList_.capacity() < items_.size()) {
      freeList_.reserve(items_.capacity());
    }
    ++liveCount_;
    return idx;
  }

  void release(uint16_t &idx, bool skipResetForMutant = false) noexcept {
    if (idx == kNoSlab) return;
    assert(idx < items_.size());
    assert(alive_[idx] == 1u);
    assert(liveCount_ > 0u);
    if (!skipResetForMutant) {
      if constexpr (HasResetForReuse<T>) {
        items_[idx].resetForReuse();
      } else {
        items_[idx] = T{};
      }
    }
    alive_[idx] = 0u;
    freeList_.push_back(idx);
    --liveCount_;
    idx = kNoSlab;
  }

  T &at(uint16_t idx) noexcept {
    assert(idx != kNoSlab && idx < items_.size() && alive_[idx] == 1u);
    if (idx == kNoSlab || idx >= items_.size() || alive_[idx] == 0u) return overflowFallback_;
    return items_[idx];
  }

  const T &at(uint16_t idx) const noexcept {
    assert(idx != kNoSlab && idx < items_.size() && alive_[idx] == 1u);
    if (idx == kNoSlab || idx >= items_.size() || alive_[idx] == 0u) return overflowFallback_;
    return items_[idx];
  }

  bool isAlive(uint16_t idx) const noexcept {
    return idx != kNoSlab && idx < alive_.size() && alive_[idx] == 1u;
  }

  uint32_t liveCount() const noexcept { return liveCount_; }
  size_t capacity() const noexcept { return items_.size(); }

  void resetAll() noexcept {
    freeList_.clear();
    freeList_.reserve(items_.size());
    for (size_t i = items_.size(); i > 0; --i) {
      const uint16_t idx = static_cast<uint16_t>(i - 1);
      if (alive_[idx] != 0u) {
        if constexpr (HasResetForReuse<T>) {
          items_[idx].resetForReuse();
        } else {
          items_[idx] = T{};
        }
        alive_[idx] = 0u;
      }
      freeList_.push_back(idx);
    }
    liveCount_ = 0u;
    if constexpr (HasResetForReuse<T>) {
      overflowFallback_.resetForReuse();
    } else {
      overflowFallback_ = T{};
    }
  }

  void assertInvariants() const {
    assert(items_.size() == alive_.size());
    assert(liveCount_ + freeList_.size() == items_.size());
    uint32_t counted = 0u;
    for (uint8_t a : alive_) {
      assert(a == 0u || a == 1u);
      counted += a;
    }
    assert(counted == liveCount_);
    std::vector<uint8_t> seenFree(items_.size(), 0u);
    for (uint16_t idx : freeList_) {
      assert(idx < items_.size());
      assert(alive_[idx] == 0u);
      assert(seenFree[idx] == 0u);
      seenFree[idx] = 1u;
    }
    (void)counted;
  }

 private:
  std::vector<T> items_;
  std::vector<uint16_t> freeList_;
  std::vector<uint8_t> alive_;
  uint32_t liveCount_ = 0u;
  T overflowFallback_{};
};

}  // namespace expo::sveltecore
