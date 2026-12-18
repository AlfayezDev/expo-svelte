#pragma once

// Generational Structure-of-Arrays (SoA) NodeArena + SurfaceSlot[16] with an explicit
// 5-state lifetime FSM (Free -> Allocated -> Live -> Exiting -> PendingReclaim -> Free).
//
// Design laws (TigerStyle):
//   - Zero `std::unordered_map`, zero per-node `malloc`, zero `std::vector` per node (intrusive sibling links).
//   - Direct O(1) indexing by 16-bit `slot`, monotonic 32-bit `gen[slot]`, FIFO `freeList` ring queue.
//   - Bit-packed 32-bit `tag` in [0x40020000..0x5FFFFFFE] compatible with Android `View.id` & RNGH.
//   - Every slot transitions back to `Free` ONLY after `reclaimSlot` confirms native teardown, making
//     ABA reuse while Kotlin still holds an in-flight or `Exiting` view mathematically impossible.
//   - Zero recursion; all tree walks bounded by `kMaxTreeDepth`.

#include "WireConstants.h"

#include <cassert>
#include <cstdint>
#include <vector>

namespace expo::sveltecore {

struct Handle {
  int32_t tag = 0;
  uint16_t slot = 0;
  uint32_t gen = 0;
};

struct AllocResult {
  CoreStatus status = CoreStatus::Ok;
  Handle handle{};
};

struct SurfaceSlot {
  bool active = false;
  int32_t surfaceId = 0;
  uint32_t surfaceGen = 0;
  uint32_t rootSlot = kNoSlot;
  float widthDp = 0.f;
  float heightDp = 0.f;
  float density = 1.f;
  float fontScale = 1.f;
  bool rtl = false;
  uint32_t headSlot = kNoSlot;
  uint32_t nodeCount = 0;
};

class NodeArena {
 public:
  NodeArena() { growTo(kInitialSlotCapacity); }

  uint32_t capacity() const noexcept { return capacity_; }
  uint32_t liveCount() const noexcept { return liveCount_; }
  uint32_t allocatedCount() const noexcept { return allocatedCount_; }
  uint32_t exitingCount() const noexcept { return exitingCount_; }
  uint32_t pendingReclaimCount() const noexcept { return pendingReclaimCount_; }
  uint32_t freeCount() const noexcept { return freeCount_; }

  // ---------------------------------------------------------------------------
  // SurfaceSlot[0..15] lifecycle
  // ---------------------------------------------------------------------------
  int32_t findSurfaceIndex(int32_t surfaceId) const noexcept {
    for (uint32_t i = 0; i < kMaxSurfaces; ++i) {
      if (surfaces_[i].active && surfaces_[i].surfaceId == surfaceId) {
        return static_cast<int32_t>(i);
      }
    }
    return -1;
  }

  SurfaceSlot *surfaceAt(uint32_t idx) noexcept {
    return idx < kMaxSurfaces && surfaces_[idx].active ? &surfaces_[idx] : nullptr;
  }
  const SurfaceSlot *surfaceAt(uint32_t idx) const noexcept {
    return idx < kMaxSurfaces && surfaces_[idx].active ? &surfaces_[idx] : nullptr;
  }

  [[nodiscard]] CoreStatus createSurface(
      int32_t surfaceId,
      float widthDp,
      float heightDp,
      float density,
      float fontScale,
      bool rtl,
      uint32_t &outSurfaceIdx) noexcept {
    if (findSurfaceIndex(surfaceId) >= 0) return CoreStatus::InvalidStateTransition;
    for (uint32_t i = 0; i < kMaxSurfaces; ++i) {
      if (!surfaces_[i].active) {
        auto &s = surfaces_[i];
        s.active = true;
        s.surfaceId = surfaceId;
        s.surfaceGen = nextSurfaceGen_++;
        if (s.surfaceGen == 0) s.surfaceGen = nextSurfaceGen_++;
        s.rootSlot = kNoSlot;
        s.widthDp = widthDp;
        s.heightDp = heightDp;
        s.density = density > 0.f ? density : 1.f;
        s.fontScale = fontScale > 0.f ? fontScale : 1.f;
        s.rtl = rtl;
        s.headSlot = kNoSlot;
        s.nodeCount = 0;
        outSurfaceIdx = i;
        return CoreStatus::Ok;
      }
    }
    return CoreStatus::SurfaceCapacityExceeded;
  }

  // ---------------------------------------------------------------------------
  // Slot allocation & exact-slot creation (JS-allocated handle lockstep)
  // ---------------------------------------------------------------------------
  [[nodiscard]] AllocResult allocateSlot(uint8_t surfaceIdx, Kind kind) noexcept {
    if (surfaceIdx >= kMaxSurfaces || !surfaces_[surfaceIdx].active) {
      return {CoreStatus::SurfaceNotFound, {}};
    }
    if (kind == kSkip || kind < 0 || kind > kMaxKind) {
      return {CoreStatus::InvalidKind, {}};
    }
    if (freeCount_ == 0) {
      if (capacity_ >= kMaxSlots) return {CoreStatus::ArenaFull, {}};
      growTo(capacity_ * 2u);
    }
    const uint16_t slot = popFree();
    assert(state_[slot] == SlotState::Free);
    uint32_t nextGen = gen_[slot] + 1u;
    if (nextGen == 0u) nextGen = 1u;
    initAllocatedSlot(slot, nextGen, surfaceIdx, kind);
    const Handle h{packDirectTag(slot, nextGen), slot, nextGen};
    assert(isDirectTag(h.tag));
    assert(slotOfTag(h.tag) == slot);
    return {CoreStatus::Ok, h};
  }

  // Accepts an explicit `(tag, gen32)` allocated by JS in lockstep with the arena.
  // Fails closed if `slot` is not `Free`, `tag` mismatches `(slot, gen32)`, or `gen32 <= gen_[slot]`.
  [[nodiscard]] CoreStatus createAtHandle(uint8_t surfaceIdx, int32_t tag, uint32_t fullGen, Kind kind) noexcept {
    if (surfaceIdx >= kMaxSurfaces || !surfaces_[surfaceIdx].active) return CoreStatus::SurfaceNotFound;
    if (kind == kSkip || kind < 0 || kind > kMaxKind) return CoreStatus::InvalidKind;
    if (!isDirectTag(tag) || fullGen == 0u) return CoreStatus::StaleGeneration;
    const uint16_t slot = slotOfTag(tag);
    if (packDirectTag(slot, fullGen) != tag) return CoreStatus::StaleGeneration;
    while (slot >= capacity_) {
      if (capacity_ >= kMaxSlots) return CoreStatus::ArenaFull;
      growTo(capacity_ * 2u);
    }
    if (state_[slot] != SlotState::Free) return CoreStatus::InvalidStateTransition;
    if (fullGen <= gen_[slot]) return CoreStatus::StaleGeneration;
    if (!removeFromFreeList(slot)) return CoreStatus::InvalidStateTransition;
    initAllocatedSlot(slot, fullGen, surfaceIdx, kind);
    return CoreStatus::Ok;
  }

  // Validates a 32-bit direct tag (checking bit pattern, slot bounds, state != Free, and genLow).
  bool resolveTag(int32_t tag, uint16_t &outSlot) const noexcept {
    if (!isDirectTag(tag)) return false;
    const uint16_t s = slotOfTag(tag);
    if (s >= capacity_) return false;
    if (state_[s] == SlotState::Free || state_[s] == SlotState::PendingReclaim) return false;
    if (genLowOf(gen_[s]) != genLowOfTag(tag)) return false;
    outSlot = s;
    return true;
  }

  // Strict validation with full 32-bit generation.
  bool resolveHandle(int32_t tag, uint32_t fullGen, uint16_t &outSlot) const noexcept {
    if (!resolveTag(tag, outSlot)) return false;
    return gen_[outSlot] == fullGen;
  }

  // ---------------------------------------------------------------------------
  // Explicit 5-State Lifecycle Transitions (with paired pre/postconditions)
  // ---------------------------------------------------------------------------
  [[nodiscard]] CoreStatus transitionToLive(uint16_t slot) noexcept {
    assert(slot < capacity_);
    if (state_[slot] == SlotState::Live) return CoreStatus::Ok;
    if (state_[slot] != SlotState::Allocated) return CoreStatus::InvalidStateTransition;
    --allocatedCount_;
    ++liveCount_;
    state_[slot] = SlotState::Live;
    return CoreStatus::Ok;
  }

  [[nodiscard]] CoreStatus transitionToExiting(uint16_t slot) noexcept {
    assert(slot < capacity_);
    if (state_[slot] != SlotState::Live) return CoreStatus::InvalidStateTransition;
    unlinkFromParent(slot);
    --liveCount_;
    ++exitingCount_;
    state_[slot] = SlotState::Exiting;
    return CoreStatus::Ok;
  }

  [[nodiscard]] CoreStatus transitionToPendingReclaim(uint16_t slot) noexcept {
    assert(slot < capacity_);
    const SlotState prev = state_[slot];
    if (prev == SlotState::Free || prev == SlotState::PendingReclaim) {
      return CoreStatus::InvalidStateTransition;
    }
    unlinkFromParent(slot);
    // Detach any remaining children so parent pointers never dangle.
    uint32_t child = firstChild_[slot];
    uint32_t hops = 0;
    while (child != kNoSlot && hops <= capacity_) {
      const uint32_t next = nextSibling_[child];
      parent_[child] = kNoSlot;
      prevSibling_[child] = kNoSlot;
      nextSibling_[child] = kNoSlot;
      child = next;
      ++hops;
    }
    firstChild_[slot] = kNoSlot;
    lastChild_[slot] = kNoSlot;
    childCount_[slot] = 0;
    unlinkFromSurface(slot);
    if (prev == SlotState::Allocated) --allocatedCount_;
    else if (prev == SlotState::Live) --liveCount_;
    else if (prev == SlotState::Exiting) --exitingCount_;
    ++pendingReclaimCount_;
    state_[slot] = SlotState::PendingReclaim;
    auxMask_[slot] = kAuxNone;
    return CoreStatus::Ok;
  }

  [[nodiscard]] CoreStatus reclaimSlot(uint16_t slot) noexcept {
    if (slot >= capacity_) return CoreStatus::InvalidStateTransition;
    if (state_[slot] != SlotState::PendingReclaim) return CoreStatus::InvalidStateTransition;
    assert(parent_[slot] == kNoSlot);
    assert(firstChild_[slot] == kNoSlot);
    assert(auxMask_[slot] == kAuxNone);
    --pendingReclaimCount_;
    state_[slot] = SlotState::Free;
    kind_[slot] = kSkip;
    surfaceSlot_[slot] = 0xFFu;
    pushFree(slot);
    return CoreStatus::Ok;
  }

  // ---------------------------------------------------------------------------
  // Intrusive Child-List Operations (O(1), zero heap allocations per node)
  // ---------------------------------------------------------------------------
  void unlinkFromParent(uint16_t child) noexcept {
    const uint32_t p = parent_[child];
    if (p == kNoSlot) return;
    const uint32_t prev = prevSibling_[child];
    const uint32_t next = nextSibling_[child];
    if (prev != kNoSlot) nextSibling_[prev] = next;
    else firstChild_[p] = next;
    if (next != kNoSlot) prevSibling_[next] = prev;
    else lastChild_[p] = prev;
    parent_[child] = kNoSlot;
    prevSibling_[child] = kNoSlot;
    nextSibling_[child] = kNoSlot;
    assert(childCount_[p] > 0);
    --childCount_[p];
  }

  [[nodiscard]] CoreStatus appendChild(uint16_t parent, uint16_t child) noexcept {
    if (parent == child) return CoreStatus::InvalidStateTransition;
    if (state_[parent] != SlotState::Allocated && state_[parent] != SlotState::Live) {
      return CoreStatus::InvalidStateTransition;
    }
    if (state_[child] != SlotState::Allocated && state_[child] != SlotState::Live) {
      return CoreStatus::InvalidStateTransition;
    }
    // Cycle & depth guard: walk ancestors of `parent` iteratively up to `kMaxTreeDepth`.
    uint32_t cur = parent;
    uint32_t depth = 1;
    while (cur != kNoSlot) {
      if (cur == child) return CoreStatus::InvalidStateTransition;
      cur = parent_[cur];
      ++depth;
      if (depth > kMaxTreeDepth) return CoreStatus::DepthLimitExceeded;
    }
    unlinkFromParent(child);
    parent_[child] = parent;
    const uint32_t tail = lastChild_[parent];
    prevSibling_[child] = tail;
    nextSibling_[child] = kNoSlot;
    if (tail != kNoSlot) nextSibling_[tail] = child;
    else firstChild_[parent] = child;
    lastChild_[parent] = child;
    ++childCount_[parent];
    return CoreStatus::Ok;
  }

  [[nodiscard]] CoreStatus prependChild(uint16_t parent, uint16_t child) noexcept {
    if (parent == child) return CoreStatus::InvalidStateTransition;
    if (state_[parent] != SlotState::Allocated && state_[parent] != SlotState::Live) {
      return CoreStatus::InvalidStateTransition;
    }
    if (state_[child] != SlotState::Allocated && state_[child] != SlotState::Live) {
      return CoreStatus::InvalidStateTransition;
    }
    uint32_t cur = parent;
    uint32_t depth = 1;
    while (cur != kNoSlot) {
      if (cur == child) return CoreStatus::InvalidStateTransition;
      cur = parent_[cur];
      ++depth;
      if (depth > kMaxTreeDepth) return CoreStatus::DepthLimitExceeded;
    }
    unlinkFromParent(child);
    parent_[child] = parent;
    const uint32_t head = firstChild_[parent];
    prevSibling_[child] = kNoSlot;
    nextSibling_[child] = head;
    if (head != kNoSlot) prevSibling_[head] = child;
    else lastChild_[parent] = child;
    firstChild_[parent] = child;
    ++childCount_[parent];
    return CoreStatus::Ok;
  }

  // Direct read/write accessors to parallel SoA arrays.
  uint32_t genOf(uint16_t s) const noexcept { return gen_[s]; }
  int32_t tagOf(uint16_t s) const noexcept { return packDirectTag(s, gen_[s]); }
  SlotState stateOf(uint16_t s) const noexcept { return state_[s]; }
  Kind kindOf(uint16_t s) const noexcept { return kind_[s]; }
  uint16_t auxMaskOf(uint16_t s) const noexcept { return auxMask_[s]; }
  void setAuxBit(uint16_t s, uint16_t bit) noexcept { auxMask_[s] |= bit; }
  void clearAuxBit(uint16_t s, uint16_t bit) noexcept { auxMask_[s] &= static_cast<uint16_t>(~bit); }
  uint8_t surfaceIdxOf(uint16_t s) const noexcept { return surfaceSlot_[s]; }
  uint32_t parentOf(uint16_t s) const noexcept { return parent_[s]; }
  uint32_t firstChildOf(uint16_t s) const noexcept { return firstChild_[s]; }
  uint32_t nextSiblingOf(uint16_t s) const noexcept { return nextSibling_[s]; }
  uint32_t childCountOf(uint16_t s) const noexcept { return childCount_[s]; }
  uint32_t surfaceNextOf(uint16_t s) const noexcept { return surfaceNext_[s]; }

  void deactivateSurface(uint32_t surfaceIdx) noexcept {
    if (surfaceIdx < kMaxSurfaces) {
      assert(surfaces_[surfaceIdx].nodeCount == 0);
      surfaces_[surfaceIdx].active = false;
      surfaces_[surfaceIdx].headSlot = kNoSlot;
      surfaces_[surfaceIdx].rootSlot = kNoSlot;
    }
  }

  // ---------------------------------------------------------------------------
  // Universal Arena Invariant Verifier (runs after every step in DST)
  // ---------------------------------------------------------------------------
  void assertInvariants() const {
    assert(allocatedCount_ + liveCount_ + exitingCount_ + pendingReclaimCount_ + freeCount_ == capacity_);
    uint32_t cFree = 0, cAlloc = 0, cLive = 0, cExit = 0, cPend = 0;
    uint32_t surfCounts[kMaxSurfaces] = {};
    for (uint32_t s = 0; s < capacity_; ++s) {
      switch (state_[s]) {
        case SlotState::Free:
          assert(parent_[s] == kNoSlot);
          assert(firstChild_[s] == kNoSlot);
          assert(lastChild_[s] == kNoSlot);
          assert(childCount_[s] == 0);
          assert(auxMask_[s] == kAuxNone);
          assert(surfaceSlot_[s] == 0xFFu);
          ++cFree;
          break;
        case SlotState::Allocated:
          assert(gen_[s] != 0u);
          assert(kind_[s] != kSkip);
          assert(surfaceSlot_[s] < kMaxSurfaces && surfaces_[surfaceSlot_[s]].active);
          ++surfCounts[surfaceSlot_[s]];
          ++cAlloc;
          break;
        case SlotState::Live: {
          assert(gen_[s] != 0u);
          assert(kind_[s] != kSkip);
          assert(surfaceSlot_[s] < kMaxSurfaces && surfaces_[surfaceSlot_[s]].active);
          // Acyclic parent walk bounded by kMaxTreeDepth.
          uint32_t cur = parent_[s];
          uint32_t hops = 0;
          while (cur != kNoSlot) {
            assert(cur < capacity_);
            assert(state_[cur] == SlotState::Live || state_[cur] == SlotState::Allocated);
            cur = parent_[cur];
            ++hops;
            assert(hops <= kMaxTreeDepth);
          }
          ++surfCounts[surfaceSlot_[s]];
          ++cLive;
          break;
        }
        case SlotState::Exiting:
          assert(parent_[s] == kNoSlot);
          assert(surfaceSlot_[s] < kMaxSurfaces && surfaces_[surfaceSlot_[s]].active);
          ++surfCounts[surfaceSlot_[s]];
          ++cExit;
          break;
        case SlotState::PendingReclaim:
          assert(parent_[s] == kNoSlot);
          assert(firstChild_[s] == kNoSlot);
          assert(auxMask_[s] == kAuxNone);
          assert(surfaceSlot_[s] == 0xFFu);
          ++cPend;
          break;
      }
      // Verify intrusive child list count matches `childCount_[s]`.
      uint32_t counted = 0;
      uint32_t prev = kNoSlot;
      for (uint32_t ch = firstChild_[s]; ch != kNoSlot; ch = nextSibling_[ch]) {
        assert(ch < capacity_);
        assert(parent_[ch] == s);
        assert(prevSibling_[ch] == prev);
        prev = ch;
        ++counted;
        assert(counted <= capacity_);
      }
      assert(counted == childCount_[s]);
      assert(prev == lastChild_[s]);
    }
    assert(cFree == freeCount_ && cAlloc == allocatedCount_ && cLive == liveCount_ &&
           cExit == exitingCount_ && cPend == pendingReclaimCount_);
    for (uint32_t i = 0; i < kMaxSurfaces; ++i) {
      if (surfaces_[i].active) assert(surfaces_[i].nodeCount == surfCounts[i]);
    }
    // Verify FIFO freeList contains exactly `freeCount_` unique `Free` slots.
    std::vector<uint8_t> seenFree(capacity_, 0);
    for (uint32_t k = 0; k < freeCount_; ++k) {
      const uint16_t slot = freeRing_[(freeHead_ + k) % freeRing_.size()];
      assert(slot < capacity_);
      assert(state_[slot] == SlotState::Free);
      assert(seenFree[slot] == 0);
      seenFree[slot] = 1;
    }
  }

 private:
  void initAllocatedSlot(uint16_t slot, uint32_t fullGen, uint8_t surfaceIdx, Kind kind) noexcept {
    gen_[slot] = fullGen;
    state_[slot] = SlotState::Allocated;
    kind_[slot] = kind;
    auxMask_[slot] = kAuxNone;
    surfaceSlot_[slot] = surfaceIdx;
    parent_[slot] = kNoSlot;
    firstChild_[slot] = kNoSlot;
    lastChild_[slot] = kNoSlot;
    prevSibling_[slot] = kNoSlot;
    nextSibling_[slot] = kNoSlot;
    childCount_[slot] = 0;
    linkToSurface(slot, surfaceIdx);
    ++allocatedCount_;
  }

  void linkToSurface(uint16_t slot, uint8_t surfaceIdx) noexcept {
    auto &surf = surfaces_[surfaceIdx];
    surfacePrev_[slot] = kNoSlot;
    surfaceNext_[slot] = surf.headSlot;
    if (surf.headSlot != kNoSlot) surfacePrev_[surf.headSlot] = slot;
    surf.headSlot = slot;
    ++surf.nodeCount;
  }

  void unlinkFromSurface(uint16_t slot) noexcept {
    const uint8_t idx = surfaceSlot_[slot];
    if (idx >= kMaxSurfaces) return;
    auto &surf = surfaces_[idx];
    const uint32_t prev = surfacePrev_[slot];
    const uint32_t next = surfaceNext_[slot];
    if (prev != kNoSlot) surfaceNext_[prev] = next;
    else surf.headSlot = next;
    if (next != kNoSlot) surfacePrev_[next] = prev;
    surfacePrev_[slot] = kNoSlot;
    surfaceNext_[slot] = kNoSlot;
    surfaceSlot_[slot] = 0xFFu;
    assert(surf.nodeCount > 0);
    --surf.nodeCount;
  }

  void growTo(uint32_t nextCap) {
    assert(nextCap > capacity_ && nextCap <= kMaxSlots);
    const uint32_t oldCap = capacity_;
    gen_.resize(nextCap, 0u);
    state_.resize(nextCap, SlotState::Free);
    kind_.resize(nextCap, kSkip);
    auxMask_.resize(nextCap, kAuxNone);
    surfaceSlot_.resize(nextCap, 0xFFu);
    parent_.resize(nextCap, kNoSlot);
    firstChild_.resize(nextCap, kNoSlot);
    lastChild_.resize(nextCap, kNoSlot);
    prevSibling_.resize(nextCap, kNoSlot);
    nextSibling_.resize(nextCap, kNoSlot);
    childCount_.resize(nextCap, 0u);
    surfacePrev_.resize(nextCap, kNoSlot);
    surfaceNext_.resize(nextCap, kNoSlot);

    // Rebuild FIFO ring linearly with new capacity before pushing fresh slots.
    std::vector<uint16_t> newRing(nextCap, 0u);
    for (uint32_t i = 0; i < freeCount_; ++i) {
      newRing[i] = freeRing_[(freeHead_ + i) % freeRing_.size()];
    }
    freeRing_.swap(newRing);
    freeHead_ = 0;
    freeTail_ = freeCount_;
    capacity_ = nextCap;
    for (uint32_t s = oldCap; s < nextCap; ++s) {
      pushFree(static_cast<uint16_t>(s));
    }
  }

  void pushFree(uint16_t slot) noexcept {
    assert(freeCount_ < freeRing_.size());
    freeRing_[freeTail_] = slot;
    freeTail_ = (freeTail_ + 1u) % static_cast<uint32_t>(freeRing_.size());
    ++freeCount_;
  }

  uint16_t popFree() noexcept {
    assert(freeCount_ > 0);
    const uint16_t slot = freeRing_[freeHead_];
    freeHead_ = (freeHead_ + 1u) % static_cast<uint32_t>(freeRing_.size());
    --freeCount_;
    return slot;
  }

  bool removeFromFreeList(uint16_t target) noexcept {
    const uint32_t ringSize = static_cast<uint32_t>(freeRing_.size());
    for (uint32_t k = 0; k < freeCount_; ++k) {
      const uint32_t idx = (freeHead_ + k) % ringSize;
      if (freeRing_[idx] == target) {
        // Shift trailing elements left by 1 to preserve FIFO order.
        for (uint32_t m = k; m + 1u < freeCount_; ++m) {
          freeRing_[(freeHead_ + m) % ringSize] = freeRing_[(freeHead_ + m + 1u) % ringSize];
        }
        freeTail_ = (freeTail_ + ringSize - 1u) % ringSize;
        --freeCount_;
        return true;
      }
    }
    return false;
  }

  uint32_t capacity_ = 0;
  uint32_t allocatedCount_ = 0;
  uint32_t liveCount_ = 0;
  uint32_t exitingCount_ = 0;
  uint32_t pendingReclaimCount_ = 0;
  uint32_t freeCount_ = 0;
  uint32_t freeHead_ = 0;
  uint32_t freeTail_ = 0;
  uint32_t nextSurfaceGen_ = 1;

  SurfaceSlot surfaces_[kMaxSurfaces]{};
  std::vector<uint16_t> freeRing_;

  std::vector<uint32_t> gen_;
  std::vector<SlotState> state_;
  std::vector<Kind> kind_;
  std::vector<uint16_t> auxMask_;
  std::vector<uint8_t> surfaceSlot_;
  std::vector<uint32_t> parent_;
  std::vector<uint32_t> firstChild_;
  std::vector<uint32_t> lastChild_;
  std::vector<uint32_t> prevSibling_;
  std::vector<uint32_t> nextSibling_;
  std::vector<uint32_t> childCount_;
  std::vector<uint32_t> surfacePrev_;
  std::vector<uint32_t> surfaceNext_;
};

}  // namespace expo::sveltecore
