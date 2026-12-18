#pragma once

// Tier-1 Compile-Time Pre-Baked CSS Style Atom Pool.
//
// Loaded once at boot from the generated static CSS atom table. Each `atomId` refers to an immutable
// slice `[offset, offset + length)` of packed `(StylePropId, payload...)` ints that reuse the exact
// same binary property decoder as `CMD_SET_PROP`, eliminating per-render JS style object allocation
// and color/transform parsing on ~85-90% of static class lists.

#include "WireConstants.h"

#include <cstdint>
#include <string>
#include <vector>

namespace expo::sveltecore {

struct AtomSpan {
  uint32_t offset = 0;
  uint32_t length = 0;
  uint32_t metaFlags = 0;
};

// 32-bit metadata word carried alongside every pre-baked Tier-1 CSS atom.
enum AtomMetaFlag : uint32_t {
  kAtomMetaNone = 0u,
  kAtomMetaHasTextKeys = 1u << 0,
  kAtomMetaHasColor = 1u << 1,
  kAtomMetaIsFlex = 1u << 2,
  kAtomMetaIsInline = 1u << 3,
  kAtomMetaIsHidden = 1u << 4,
  kAtomMetaHasGridCols = 1u << 5,
  kAtomMetaHasGridSpan = 1u << 6,
  kAtomMetaHasClamp = 1u << 7,
  kAtomMetaHasLogicalRadius = 1u << 8,
};

class StyleAtomPool {
 public:
  [[nodiscard]] CoreStatus load(
      const int32_t *ops,
      uint32_t opCount,
      const uint32_t *offsets,
      const uint32_t *lengths,
      const uint32_t *metaFlags,
      uint32_t atomCount,
      const std::string *strings,
      uint32_t stringCount) {
    if (atomCount > kMaxAtomsInPool || opCount > kMaxCommandIntsPerBatch || stringCount > kMaxStringsPerBatch) {
      return CoreStatus::CapacityExceeded;
    }
    // Fail closed: validate every span lies within [0, opCount] before replacing pool state.
    for (uint32_t i = 0; i < atomCount; ++i) {
      const uint64_t end = static_cast<uint64_t>(offsets[i]) + static_cast<uint64_t>(lengths[i]);
      if (end > opCount) return CoreStatus::TruncatedCommand;
    }
    ops_.assign(ops, ops + opCount);
    spans_.resize(atomCount);
    for (uint32_t i = 0; i < atomCount; ++i) {
      spans_[i] = AtomSpan{offsets[i], lengths[i], metaFlags ? metaFlags[i] : 0u};
    }
    strings_.assign(strings, strings + stringCount);
    return CoreStatus::Ok;
  }

  void clear() {
    ops_.clear();
    spans_.clear();
    strings_.clear();
  }

  uint32_t atomCount() const noexcept { return static_cast<uint32_t>(spans_.size()); }
  bool hasAtom(uint32_t atomId) const noexcept { return atomId < spans_.size(); }
  const AtomSpan &spanOf(uint32_t atomId) const noexcept { return spans_[atomId]; }
  const int32_t *opsData() const noexcept { return ops_.data(); }
  const std::vector<std::string> &strings() const noexcept { return strings_; }

 private:
  std::vector<int32_t> ops_;
  std::vector<AtomSpan> spans_;
  std::vector<std::string> strings_;
};

}  // namespace expo::sveltecore
