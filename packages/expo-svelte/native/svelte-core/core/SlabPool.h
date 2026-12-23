#pragma once

// Generational-slot companion slab pools and linear string arena (`SlabPool.h`).
// Platform-neutral C++20 — ZERO Android, UIKit, Fabric, Folly, or JSI headers.
//
// Tier 2 (Node-Slot Lifetime):
//   `SlabPool<T>` backs rare per-kind, per-edge, decor, a11y, text, nav, and override state so
//   `NodeProps` stays a trivially-destructible ~80 B POD. Pools retain internal heap capacity
//   across slot recycles via `resetForReuse()`, driving steady-state churn allocations to zero.
//
// Tier 2/3 (Surface / Scratch String Arena):
//   `LinearStringArena` packs strings into a contiguous byte buffer reset in O(1) at surface or
//   commit boundaries without per-string `malloc`/`free`.

#include <cassert>
#include <cstdint>
#include <cstring>
#include <string_view>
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
  static_assert(kMaxCap <= kNoSlab, "SlabPool kMaxCap must fit indices < kNoSlab (0xFFFF)");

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
    if (idx == kNoSlab || idx >= items_.size()) return overflowFallback_;
    return items_[idx];
  }

  const T &at(uint16_t idx) const noexcept {
    assert(idx != kNoSlab && idx < items_.size() && alive_[idx] == 1u);
    if (idx == kNoSlab || idx >= items_.size()) return overflowFallback_;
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
    (void)counted;
  }

 private:
  std::vector<T> items_;
  std::vector<uint16_t> freeList_;
  std::vector<uint8_t> alive_;
  uint32_t liveCount_ = 0u;
  T overflowFallback_{};
};

struct StringSlice {
  uint32_t offset = 0u;
  uint32_t len = 0u;
  bool empty() const noexcept { return len == 0u; }
};

class LinearStringArena {
 public:
  StringSlice push(std::string_view sv) {
    if (sv.empty()) return {};
    const uint32_t off = static_cast<uint32_t>(data_.size());
    const uint32_t len = static_cast<uint32_t>(sv.size());
    data_.resize(static_cast<size_t>(off) + len);
    std::memcpy(data_.data() + off, sv.data(), len);
    return {off, len};
  }

  std::string_view view(StringSlice slice) const noexcept {
    if (slice.len == 0u) return {};
    assert(static_cast<size_t>(slice.offset) + slice.len <= data_.size());
    return std::string_view(data_.data() + slice.offset, slice.len);
  }

  void reset() noexcept { data_.clear(); }
  void releaseMemory() noexcept {
    data_.clear();
    data_.shrink_to_fit();
  }
  size_t bytesUsed() const noexcept { return data_.size(); }

 private:
  std::vector<char> data_;
};

}  // namespace expo::sveltecore
