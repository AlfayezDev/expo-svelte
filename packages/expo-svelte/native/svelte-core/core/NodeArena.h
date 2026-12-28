#pragma once

// Generational Structure-of-Arrays (SoA) NodeArena + SurfaceSlot[16] with an explicit
// 4-state core lifetime FSM (Free -> Allocated -> Live -> PendingReclaim -> Free; native hosts
// hold exiting views during `PendingReclaim` until `reclaimSlot` confirms teardown).
//
// Design laws (TigerStyle):
//   - Zero `std::unordered_map`, zero per-node `malloc`, zero `std::vector` per node (intrusive sibling links).
//   - Direct O(1) indexing by 16-bit `slot`, monotonic 32-bit `gen[slot]`, FIFO `freeList` ring queue.
//   - Bit-packed 32-bit `tag` in [0x40020000..0x5FFFFFFE] compatible with Android `View.id` & RNGH.
//   - Every slot transitions back to `Free` only after `reclaimSlot` confirms native teardown,
//     preventing ABA reuse while Kotlin still holds an in-flight or `Exiting` view.
//   - Zero recursion; all tree walks bounded by `kMaxTreeDepth`.

#include "WireConstants.h"

#include <algorithm>
#include <cassert>
#include <cmath>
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
  static_assert(kMaxSlots > 0u && kMaxSlots <= 65536u && (kMaxSlots & (kMaxSlots - 1u)) == 0u,
                "kMaxSlots must be a power of two fitting uint16_t slot indices");
  static_assert(kNoSlot >= kMaxSlots, "kNoSlot sentinel must be outside [0..kMaxSlots-1]");
  static_assert(kMaxSurfaces > 0u && kMaxSurfaces <= 254u, "kMaxSurfaces must fit uint8_t with 0xFF sentinel");
  static_assert(kInitialSlotCapacity > 0u && (kInitialSlotCapacity & (kInitialSlotCapacity - 1u)) == 0u,
                "kInitialSlotCapacity must be a power of two");

  // Reserve 1 slot below 65536 so live+allocated nodes never exceed SlabPool::kMaxCap (65535, reserving 0xFFFF=kNoSlab).
  static constexpr uint32_t kMaxActiveSlots = 65535u;
  static_assert(kMaxActiveSlots < kMaxSlots, "kMaxActiveSlots must fit below kMaxSlots");

  NodeArena() { growTo(kInitialSlotCapacity); }

  uint32_t capacity() const noexcept { return capacity_; }
  uint32_t liveCount() const noexcept { return liveCount_; }
  uint32_t allocatedCount() const noexcept { return allocatedCount_; }
  uint32_t pendingReclaimCount() const noexcept { return pendingReclaimCount_; }
  uint32_t freeCount() const noexcept { return freeCount_; }

  // SurfaceSlot[0..15] lifecycle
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
        s.rootSlot = kNoSlot;
        s.widthDp = std::isfinite(widthDp) ? std::clamp(widthDp, 0.f, 1e6f) : 0.f;
        s.heightDp = std::isfinite(heightDp) ? std::clamp(heightDp, 0.f, 1e6f) : 0.f;
        s.density = (std::isfinite(density) && density > 0.f) ? std::clamp(density, 0.1f, 32.f) : 1.f;
        s.fontScale = (std::isfinite(fontScale) && fontScale > 0.f) ? std::clamp(fontScale, 0.1f, 16.f) : 1.f;
        s.rtl = rtl;
        s.headSlot = kNoSlot;
        s.nodeCount = 0;
        outSurfaceIdx = i;
        return CoreStatus::Ok;
      }
    }
    return CoreStatus::SurfaceCapacityExceeded;
  }

  // Slot allocation & exact-slot creation (JS-allocated handle lockstep)
  [[nodiscard]] AllocResult allocateSlot(uint8_t surfaceIdx, Kind kind) noexcept {
    if (surfaceIdx >= kMaxSurfaces || !surfaces_[surfaceIdx].active) {
      return {CoreStatus::SurfaceNotFound, {}};
    }
    if (!isValidKind(kind)) {
      return {CoreStatus::InvalidKind, {}};
    }
    if (allocatedCount_ + liveCount_ >= kMaxActiveSlots) {
      return {CoreStatus::ArenaFull, {}};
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
    if (!isValidKind(kind)) return CoreStatus::InvalidKind;
    if (!isDirectTag(tag) || fullGen == 0u) return CoreStatus::StaleGeneration;
    if (allocatedCount_ + liveCount_ >= kMaxActiveSlots) return CoreStatus::ArenaFull;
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

  // Validates a 32-bit direct tag (bit pattern, slot bounds, live/allocated state, and genLow).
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

  // Explicit slot lifecycle transitions (with paired pre/postconditions)
  [[nodiscard]] CoreStatus transitionToLive(uint16_t slot) noexcept {
    assert(slot < capacity_);
    if (state_[slot] == SlotState::Live) return CoreStatus::Ok;
    if (state_[slot] != SlotState::Allocated) return CoreStatus::InvalidStateTransition;
    --allocatedCount_;
    ++liveCount_;
    state_[slot] = SlotState::Live;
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
    ++pendingReclaimCount_;
    state_[slot] = SlotState::PendingReclaim;
    return CoreStatus::Ok;
  }

  [[nodiscard]] CoreStatus reclaimSlot(uint16_t slot) noexcept {
    if (slot >= capacity_) return CoreStatus::InvalidStateTransition;
    if (state_[slot] != SlotState::PendingReclaim) return CoreStatus::InvalidStateTransition;
    assert(parent_[slot] == kNoSlot);
    assert(firstChild_[slot] == kNoSlot);
    --pendingReclaimCount_;
    state_[slot] = SlotState::Free;
    kind_[slot] = kSkip;
    surfaceSlot_[slot] = 0xFFu;
    pushFree(slot);
    return CoreStatus::Ok;
  }

  // Intrusive child-list operations (O(1), zero heap allocations per node)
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

  uint32_t genOf(uint16_t s) const noexcept { return gen_[s]; }
  int32_t tagOf(uint16_t s) const noexcept { return packDirectTag(s, gen_[s]); }
  SlotState stateOf(uint16_t s) const noexcept { return state_[s]; }
  Kind kindOf(uint16_t s) const noexcept { return kind_[s]; }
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

  // Full process-lifetime reset for JS runtime reload (P0-1): clears all surfaces, zeroes all
  // slot generations so a fresh JS HandleAllocator starting at (slot=0, gen=1) stays in lockstep,
  // and rebuilds the FIFO free ring cleanly.
  void resetAll() noexcept {
    for (uint32_t i = 0; i < kMaxSurfaces; ++i) {
      surfaces_[i] = SurfaceSlot{};
    }
    allocatedCount_ = 0;
    liveCount_ = 0;
    pendingReclaimCount_ = 0;
    for (uint32_t s = 0; s < capacity_; ++s) {
      gen_[s] = 0u;
      state_[s] = SlotState::Free;
      kind_[s] = kSkip;
      surfaceSlot_[s] = 0xFFu;
      parent_[s] = kNoSlot;
      firstChild_[s] = kNoSlot;
      lastChild_[s] = kNoSlot;
      prevSibling_[s] = kNoSlot;
      nextSibling_[s] = kNoSlot;
      childCount_[s] = 0u;
      surfacePrev_[s] = kNoSlot;
      surfaceNext_[s] = kNoSlot;
      freePrev_[s] = kNoSlot;
      freeNext_[s] = kNoSlot;
      inFreeList_[s] = 0u;
    }
    freeHead_ = kNoSlot;
    freeTail_ = kNoSlot;
    freeCount_ = 0u;
    for (uint32_t s = 0; s < capacity_; ++s) {
      pushFree(static_cast<uint16_t>(s));
    }
    assertInvariants();
  }

  void assertInvariants() const {
    assert(allocatedCount_ + liveCount_ + pendingReclaimCount_ + freeCount_ == capacity_);
    uint32_t cFree = 0, cAlloc = 0, cLive = 0, cPend = 0;
    uint32_t surfCounts[kMaxSurfaces] = {};
    for (uint32_t s = 0; s < capacity_; ++s) {
      switch (state_[s]) {
        case SlotState::Free:
          assert(parent_[s] == kNoSlot);
          assert(firstChild_[s] == kNoSlot);
          assert(lastChild_[s] == kNoSlot);
          assert(childCount_[s] == 0);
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
          (void)hops;
          ++surfCounts[surfaceSlot_[s]];
          ++cLive;
          break;
        }
        case SlotState::Exiting:
          assert(false && "NodeArena does not transition directly into Exiting");
          break;
        case SlotState::PendingReclaim:
          assert(parent_[s] == kNoSlot);
          assert(firstChild_[s] == kNoSlot);
          assert(surfaceSlot_[s] == 0xFFu);
          ++cPend;
          break;
      }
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
      (void)counted;
      (void)prev;
    }
    assert(cFree == freeCount_ && cAlloc == allocatedCount_ && cLive == liveCount_ &&
           cPend == pendingReclaimCount_);
    (void)cFree;
    (void)cAlloc;
    (void)cLive;
    (void)cPend;
    for (uint32_t i = 0; i < kMaxSurfaces; ++i) {
      if (surfaces_[i].active) assert(surfaces_[i].nodeCount == surfCounts[i]);
    }
    // Verify O(1) intrusive FIFO free list contains exactly `freeCount_` unique `Free` slots.
    std::vector<uint8_t> seenFree(capacity_, 0);
    uint32_t walkedFree = 0;
    uint32_t prevFree = kNoSlot;
    for (uint32_t cur = freeHead_; cur != kNoSlot; cur = freeNext_[cur]) {
      assert(cur < capacity_);
      assert(state_[cur] == SlotState::Free);
      assert(inFreeList_[cur] == 1u);
      assert(freePrev_[cur] == prevFree);
      assert(seenFree[cur] == 0);
      seenFree[cur] = 1;
      prevFree = cur;
      ++walkedFree;
      assert(walkedFree <= capacity_);
    }
    assert(walkedFree == freeCount_);
    assert(prevFree == freeTail_);
    for (uint32_t s = 0; s < capacity_; ++s) {
      assert(inFreeList_[s] == (state_[s] == SlotState::Free ? 1u : 0u));
    }
    (void)walkedFree;
    (void)prevFree;
  }

 private:
  void initAllocatedSlot(uint16_t slot, uint32_t fullGen, uint8_t surfaceIdx, Kind kind) noexcept {
    gen_[slot] = fullGen;
    state_[slot] = SlotState::Allocated;
    kind_[slot] = kind;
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
    surfaceSlot_.resize(nextCap, 0xFFu);
    parent_.resize(nextCap, kNoSlot);
    firstChild_.resize(nextCap, kNoSlot);
    lastChild_.resize(nextCap, kNoSlot);
    prevSibling_.resize(nextCap, kNoSlot);
    nextSibling_.resize(nextCap, kNoSlot);
    childCount_.resize(nextCap, 0u);
    surfacePrev_.resize(nextCap, kNoSlot);
    surfaceNext_.resize(nextCap, kNoSlot);
    freePrev_.resize(nextCap, kNoSlot);
    freeNext_.resize(nextCap, kNoSlot);
    inFreeList_.resize(nextCap, 0u);

    capacity_ = nextCap;
    for (uint32_t s = oldCap; s < nextCap; ++s) {
      pushFree(static_cast<uint16_t>(s));
    }
  }

  void pushFree(uint16_t slot) noexcept {
    assert(slot < capacity_);
    assert(inFreeList_[slot] == 0u);
    freePrev_[slot] = freeTail_;
    freeNext_[slot] = kNoSlot;
    if (freeTail_ != kNoSlot) freeNext_[freeTail_] = slot;
    else freeHead_ = slot;
    freeTail_ = slot;
    inFreeList_[slot] = 1u;
    ++freeCount_;
  }

  uint16_t popFree() noexcept {
    assert(freeCount_ > 0 && freeHead_ != kNoSlot);
    const uint16_t slot = static_cast<uint16_t>(freeHead_);
    const uint32_t next = freeNext_[slot];
    freeHead_ = next;
    if (next != kNoSlot) freePrev_[next] = kNoSlot;
    else freeTail_ = kNoSlot;
    freePrev_[slot] = kNoSlot;
    freeNext_[slot] = kNoSlot;
    inFreeList_[slot] = 0u;
    --freeCount_;
    return slot;
  }

  // O(1) arbitrary-slot unlink from the intrusive FIFO free list (hot on `kCmdCreateAt` list jumps).
  bool removeFromFreeList(uint16_t target) noexcept {
    if (target >= capacity_ || inFreeList_[target] == 0u) return false;
    const uint32_t prev = freePrev_[target];
    const uint32_t next = freeNext_[target];
    if (prev != kNoSlot) freeNext_[prev] = next;
    else freeHead_ = next;
    if (next != kNoSlot) freePrev_[next] = prev;
    else freeTail_ = prev;
    freePrev_[target] = kNoSlot;
    freeNext_[target] = kNoSlot;
    inFreeList_[target] = 0u;
    --freeCount_;
    return true;
  }

  uint32_t capacity_ = 0;
  uint32_t allocatedCount_ = 0;
  uint32_t liveCount_ = 0;
  uint32_t pendingReclaimCount_ = 0;
  uint32_t freeCount_ = 0;
  uint32_t freeHead_ = kNoSlot;
  uint32_t freeTail_ = kNoSlot;

  SurfaceSlot surfaces_[kMaxSurfaces]{};
  std::vector<uint32_t> freePrev_;
  std::vector<uint32_t> freeNext_;
  std::vector<uint8_t> inFreeList_;

  std::vector<uint32_t> gen_;
  std::vector<SlotState> state_;
  std::vector<Kind> kind_;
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
