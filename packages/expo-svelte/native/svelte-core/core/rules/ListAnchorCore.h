#pragma once

// Platform-neutral C++20 Anchor-Based Virtualized List Core (`native/svelte-core/core/rules/ListAnchorCore.h`).
// Single source of truth shared by Android (`EngineList`), iOS (`DirectListView`), and Linux VOPR DST.
//
// TigerStyle invariants:
// - Unit-agnostic `float` coordinates (works in exact fractional `pt` on iOS and `px` on Android).
// - Bounded scratch buffers (`rows_`, `placed_`) for placement; `measuredByIndex_` grows on demand up to `kMaxIndexCache`.
// - 0-shift prepend invariance via `(anchorKeyHash, anchorOffset)`.
// - Constant-budget velocity-biased overscan (`above + below == 2 * base`).

#include <algorithm>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <string_view>
#include <vector>

namespace expo::sveltecore::list {

constexpr int32_t kRoleRow = 0;
constexpr int32_t kRoleHeader = 1;
constexpr int32_t kRoleFooter = 2;
constexpr int32_t kRoleEmpty = 3;

constexpr int32_t kFlagHorizontal = 1 << 0;
constexpr int32_t kFlagAlignToEnd = 1 << 1;
constexpr int32_t kFlagMaintainVisible = 1 << 2;
constexpr int32_t kFlagShowsIndicator = 1 << 3;
constexpr int32_t kFlagScrollEnabled = 1 << 4;
constexpr int32_t kFlagKeyboardDismiss = 1 << 5;
constexpr int32_t kFlagOverscrollNever = 1 << 6;

constexpr int32_t kEdgeClampNone = 0;
constexpr int32_t kEdgeClampTopMounted = 1;
constexpr int32_t kEdgeClampBottomMounted = 2;

constexpr float kPinEndToleranceDp = 40.f;
constexpr uint32_t kMaxMountedRows = 512u;
constexpr uint32_t kKeyCacheSize = 2048u;
constexpr uint32_t kMaxIndexCache = 65536u;

static_assert((kKeyCacheSize & (kKeyCacheSize - 1u)) == 0u, "kKeyCacheSize must be power of two");

/** FNV-1a 64-bit hash mapping any non-empty item key string to a non-zero `uint64_t` (0 = empty key). */
inline uint64_t hashItemKey(std::string_view key) noexcept {
  if (key.empty()) return 0ULL;
  uint64_t h = 0xcbf29ce484222325ULL;
  for (unsigned char c : key) {
    h ^= static_cast<uint64_t>(c);
    h *= 0x100000001b3ULL;
  }
  return h == 0ULL ? 1ULL : h;
}

struct MountedItem {
  int32_t slotIndex = 0;
  int32_t role = kRoleRow;
  int32_t itemIndex = -1;
  uint64_t keyHash = 0ULL;
  float size = 0.f;
};

struct PlacedItem {
  int32_t slotIndex = 0;
  float start = 0.f;
  float end = 0.f;
};

struct WindowRange {
  int32_t start = 0;
  int32_t end = -1;
};

struct LayoutResult {
  const PlacedItem *placed = nullptr;
  int32_t placedCount = 0;
  float scrollOffset = 0.f;
  float contentExtent = 0.f;
  int32_t firstVisibleIndex = -1;
  int32_t lastVisibleIndex = -1;
  int32_t reqStart = 0;
  int32_t reqEnd = -1;
  bool isAtEnd = true;
  int32_t edgeClamp = kEdgeClampNone;
  float consumedDelta = 0.f;
};

/**
 * Computes directional `[reqStart, reqEnd]` inclusive window with constant-budget
 * (`above + below == 2 * base`) velocity-biased overscan.
 */
inline WindowRange computeRequestedWindow(
    int32_t firstVisIndex,
    int32_t lastVisIndex,
    int32_t totalCount,
    int32_t overscan,
    float velocityUnitsPerSec) noexcept {
  if (totalCount <= 0) return {0, -1};
  const int32_t base = std::max<int32_t>(2, overscan);
  const int32_t total = base * 2;
  const float speed = std::fabs(velocityUnitsPerSec);
  int32_t lead = base;
  if (speed > 1800.f) {
    lead = std::min<int32_t>(total - 2, static_cast<int32_t>(std::lround(static_cast<float>(base) * 1.75f)));
  } else if (speed > 250.f) {
    lead = std::min<int32_t>(total - 2, static_cast<int32_t>(std::lround(static_cast<float>(base) * 1.4f)));
  }
  const int32_t trail = std::max<int32_t>(2, total - lead);
  const int32_t above = velocityUnitsPerSec < -250.f ? lead : (velocityUnitsPerSec > 250.f ? trail : base);
  const int32_t below = velocityUnitsPerSec > 250.f ? lead : (velocityUnitsPerSec < -250.f ? trail : base);
  const int32_t start = std::max<int32_t>(0, firstVisIndex - above);
  const int32_t end = std::min<int32_t>(totalCount - 1, lastVisIndex + below);
  return {start, end};
}

class AnchorState {
 public:
  int32_t totalCount = 0;
  float estimatedItem = 96.f;
  float padStart = 0.f;
  float padEnd = 0.f;
  float keyboardInset = 0.f;
  int32_t overscan = 6;
  bool alignToEnd = false;

  int32_t anchorIndex = 0;
  uint64_t anchorKeyHash = 0ULL;
  float anchorOffset = 0.f;
  bool pinnedToEnd = false;

  int32_t pendingJumpIndex = -1;
  float pendingJumpAlign = 0.f;

  bool initialized = false;
  float lastScrollOffset = 0.f;
  float lastHeaderH = 0.f;

  void updatePadStart(float nextPadStart) noexcept {
    const float clamped = (std::isfinite(nextPadStart) && nextPadStart >= 0.f) ? std::min(nextPadStart, 1e6f) : 0.f;
    const float prev = padStart;
    padStart = clamped;
    if (!initialized || (lastScrollOffset <= 0.5f && !pinnedToEnd)) {
      anchorOffset += (clamped - prev);
    }
  }

  void resetForEmpty() noexcept {
    anchorIndex = 0;
    anchorKeyHash = 0ULL;
    anchorOffset = padStart;
    initialized = false;
    lastScrollOffset = 0.f;
    lastHeaderH = 0.f;
    pendingJumpIndex = -1;
    pinnedToEnd = alignToEnd;
  }

  bool hasMeasuredKey(uint64_t keyHash) const noexcept {
    if (keyHash == 0ULL) return false;
    const uint32_t idx = static_cast<uint32_t>(keyHash) & (kKeyCacheSize - 1u);
    return keyHashes_[idx] == keyHash && keySizes_[idx] > 0.f;
  }

  void recordHeight(int32_t index, uint64_t keyHash, float size) {
    if (!(size > 0.f) || !std::isfinite(size)) return;
    const float safeSize = std::min(size, 1e6f);
    if (keyHash != 0ULL) {
      const uint32_t idx = static_cast<uint32_t>(keyHash) & (kKeyCacheSize - 1u);
      keyHashes_[idx] = keyHash;
      keySizes_[idx] = safeSize;
    }
    if (index >= 0 && static_cast<uint32_t>(index) < kMaxIndexCache) {
      if (static_cast<size_t>(index) >= measuredByIndex_.size()) {
        size_t nextLen = std::max<size_t>(static_cast<size_t>(index) + 1u, std::max<size_t>(32u, measuredByIndex_.size() * 2u));
        if (nextLen > kMaxIndexCache) nextLen = kMaxIndexCache;
        measuredByIndex_.resize(nextLen, 0.f);
      }
      measuredByIndex_[static_cast<size_t>(index)] = safeSize;
    }
  }

  float estimatedPrefix(int32_t index) const noexcept {
    if (index <= 0) return 0.f;
    const float safeEst = (std::isfinite(estimatedItem) && estimatedItem >= 1.f) ? std::min(estimatedItem, 1e6f) : 96.f;
    const double est = static_cast<double>(safeEst);
    const int32_t limit = std::min(index, totalCount);
    const int32_t arrLimit = static_cast<int32_t>(std::min<size_t>(static_cast<size_t>(limit), measuredByIndex_.size()));
    double sum = 0.0;
    for (int32_t i = 0; i < arrLimit; ++i) {
      const float h = measuredByIndex_[static_cast<size_t>(i)];
      sum += (h > 0.f) ? static_cast<double>(h) : est;
    }
    if (limit > arrLimit) {
      sum += static_cast<double>(limit - arrLimit) * est;
    }
    return static_cast<float>(sum);
  }

  float estimatedTotalRows() const noexcept { return estimatedPrefix(totalCount); }

  LayoutResult layout(
      float viewport,
      const MountedItem *mounted,
      int32_t mountedCount,
      float scrollDelta = 0.f,
      float velocityUnitsPerSec = 0.f,
      float scaleForTolerance = 1.f) {
    // Fail-closed NaN/Inf sanitization so hostile touch/scroll telemetry can never poison anchor state.
    auto sanitizeNonNeg = [](float v, float fallback = 0.f) noexcept -> float {
      return (std::isfinite(v) && v >= 0.f) ? std::min(v, 1e6f) : fallback;
    };
    const float vp = sanitizeNonNeg(viewport, 0.f);
    padStart = sanitizeNonNeg(padStart, 0.f);
    padEnd = sanitizeNonNeg(padEnd, 0.f);
    keyboardInset = sanitizeNonNeg(keyboardInset, 0.f);
    estimatedItem = (std::isfinite(estimatedItem) && estimatedItem >= 1.f) ? std::min(estimatedItem, 1e6f) : 96.f;
    if (!std::isfinite(anchorOffset)) anchorOffset = padStart;
    else anchorOffset = std::clamp(anchorOffset, -1e7f, 1e7f);
    if (!std::isfinite(lastScrollOffset) || lastScrollOffset < 0.f) lastScrollOffset = 0.f;
    else lastScrollOffset = std::min(lastScrollOffset, 1e9f);
    if (!std::isfinite(pendingJumpAlign)) pendingJumpAlign = 0.f;
    else pendingJumpAlign = std::clamp(pendingJumpAlign, 0.f, 1.f);
    scrollDelta = std::isfinite(scrollDelta) ? std::clamp(scrollDelta, -1e6f, 1e6f) : 0.f;
    velocityUnitsPerSec = std::isfinite(velocityUnitsPerSec) ? std::clamp(velocityUnitsPerSec, -1e6f, 1e6f) : 0.f;
    scaleForTolerance = (std::isfinite(scaleForTolerance) && scaleForTolerance > 0.f) ? std::clamp(scaleForTolerance, 0.1f, 32.f) : 1.f;
    const float effectivePadEnd = padEnd + keyboardInset;

    bool hasHeader = false, hasFooter = false, hasEmpty = false;
    MountedItem header{}, footer{}, emptyItem{};
    bool hadAnyKnownKey = false;
    int32_t rowCount = 0;

    for (int32_t i = 0; i < mountedCount; ++i) {
      MountedItem m = mounted[i];
      m.size = sanitizeNonNeg(m.size, 0.f);
      if (m.role == kRoleHeader) {
        header = m; hasHeader = true;
      } else if (m.role == kRoleFooter) {
        footer = m; hasFooter = true;
      } else if (m.role == kRoleEmpty) {
        emptyItem = m; hasEmpty = true;
      } else if (m.itemIndex >= 0 && m.itemIndex < totalCount && rowCount < static_cast<int32_t>(kMaxMountedRows)) {
        if (m.keyHash != 0ULL && hasMeasuredKey(m.keyHash)) hadAnyKnownKey = true;
        recordHeight(m.itemIndex, m.keyHash, m.size);
        rows_[rowCount++] = m;
      }
    }

    // Insertion sort (nearly sorted, 0 heap allocs).
    for (int32_t i = 1; i < rowCount; ++i) {
      const MountedItem key = rows_[i];
      int32_t j = i - 1;
      while (j >= 0 && rows_[j].itemIndex > key.itemIndex) {
        rows_[j + 1] = rows_[j];
        --j;
      }
      rows_[j + 1] = key;
    }

    const float headerH = hasHeader ? std::max(0.f, header.size) : 0.f;
    const float footerH = hasFooter ? std::max(0.f, footer.size) : 0.f;
    int32_t placedCount = 0;

    if (totalCount <= 0 || rowCount == 0) {
      float y = padStart;
      if (hasHeader) { placed_[placedCount++] = {header.slotIndex, y, y + headerH}; y += headerH; }
      if (hasEmpty && totalCount <= 0) {
        const float eh = std::max(emptyItem.size, std::max(0.f, vp - y - effectivePadEnd - footerH));
        placed_[placedCount++] = {emptyItem.slotIndex, y, y + eh};
        y += eh;
      }
      if (hasFooter) { placed_[placedCount++] = {footer.slotIndex, y, y + footerH}; y += footerH; }
      const float contentTotal = y + effectivePadEnd;
      const int32_t target = pendingJumpIndex >= 0
          ? (totalCount > 0 ? std::min<int32_t>(pendingJumpIndex, totalCount - 1) : 0)
          : (alignToEnd && totalCount > 0 ? totalCount - 1 : 0);
      const WindowRange req = computeRequestedWindow(target, target, totalCount, overscan, velocityUnitsPerSec);
      lastHeaderH = headerH;
      return LayoutResult{
          placed_, placedCount, 0.f, std::max(contentTotal, vp),
          -1, -1, req.start, req.end, true, kEdgeClampNone, 0.f};
    }

    if (scrollDelta < 0.f && pinnedToEnd) pinnedToEnd = false;

    const MountedItem &firstRow = rows_[0];
    const MountedItem &lastRow = rows_[rowCount - 1];
    const bool coversTop = firstRow.itemIndex == 0;
    const bool coversBottom = lastRow.itemIndex == totalCount - 1;

    int32_t anchorPos = -1;
    float anchorTop = 0.f;

    if (pendingJumpIndex >= 0) {
      const int32_t targetIdx = std::max<int32_t>(0, std::min<int32_t>(pendingJumpIndex, totalCount - 1));
      int32_t exactPos = -1;
      for (int32_t i = 0; i < rowCount; ++i) {
        if (rows_[i].itemIndex == targetIdx) { exactPos = i; break; }
      }
      if (exactPos >= 0) {
        anchorPos = exactPos;
        const float rowH = rows_[exactPos].size;
        const float align = pendingJumpAlign < 0.f ? 0.f : (pendingJumpAlign > 1.f ? 1.f : pendingJumpAlign);
        const float avail = std::max(0.f, vp - padStart - effectivePadEnd);
        const float topHeaderOffset = (targetIdx == 0 && align <= 0.001f && coversTop) ? headerH : 0.f;
        anchorTop = padStart + topHeaderOffset + (avail - rowH) * align - scrollDelta;
        pendingJumpIndex = -1;
        pinnedToEnd = alignToEnd && targetIdx == totalCount - 1 && align >= 0.9f;
      }
    }

    if (anchorPos < 0 && pinnedToEnd && alignToEnd && coversBottom) {
      anchorPos = rowCount - 1;
      anchorTop = vp - effectivePadEnd - footerH - lastRow.size - scrollDelta;
    }

    if (anchorPos < 0) {
      if (anchorKeyHash != 0ULL) {
        for (int32_t i = 0; i < rowCount; ++i) {
          if (rows_[i].keyHash == anchorKeyHash) { anchorPos = i; break; }
        }
      }
      if (anchorPos >= 0) {
        if (initialized && !alignToEnd && coversTop && !pinnedToEnd &&
            lastScrollOffset <= 0.5f && scrollDelta == 0.f && std::fabs(headerH - lastHeaderH) > 0.01f) {
          anchorOffset += (headerH - lastHeaderH);
        }
        anchorTop = anchorOffset - scrollDelta;
      } else {
        const bool datasetReplaced = !alignToEnd && coversTop && anchorKeyHash != 0ULL && !hadAnyKnownKey;
        int32_t bestIdx = 0;
        int32_t bestDist = std::numeric_limits<int32_t>::max();
        if (!datasetReplaced) {
          for (int32_t i = 0; i < rowCount; ++i) {
            const int32_t d = std::abs(rows_[i].itemIndex - anchorIndex);
            if (d < bestDist) { bestDist = d; bestIdx = i; }
          }
        }
        anchorPos = bestIdx;
        const bool resetToTop = datasetReplaced ||
            (!initialized && anchorKeyHash == 0ULL) ||
            (!alignToEnd && coversTop && bestIdx == 0 && (anchorIndex >= totalCount || bestDist > 2));
        const float oldOffset = resetToTop
            ? (padStart + (coversTop ? headerH : 0.f))
            : anchorOffset;
        anchorTop = (alignToEnd && coversBottom && anchorIndex >= totalCount - 1)
            ? (vp - effectivePadEnd - footerH - rows_[bestIdx].size - scrollDelta)
            : (oldOffset - scrollDelta);
      }
    }

    rowTops_[anchorPos] = anchorTop;
    rowBottoms_[anchorPos] = anchorTop + rows_[anchorPos].size;
    for (int32_t i = anchorPos - 1; i >= 0; --i) {
      rowBottoms_[i] = rowTops_[i + 1];
      rowTops_[i] = rowBottoms_[i] - rows_[i].size;
    }
    for (int32_t i = anchorPos + 1; i < rowCount; ++i) {
      rowTops_[i] = rowBottoms_[i - 1];
      rowBottoms_[i] = rowTops_[i] + rows_[i].size;
    }

    float contentTop = rowTops_[0] - (coversTop ? headerH : 0.f);
    float contentBottom = rowBottoms_[rowCount - 1] + (coversBottom ? footerH : 0.f);
    float shift = 0.f;
    int32_t edgeClamp = kEdgeClampNone;

    const float mountedSpan = contentBottom - contentTop;
    const float innerVp = std::max(0.f, vp - padStart - effectivePadEnd);

    if (coversTop && coversBottom && mountedSpan <= innerVp) {
      shift = padStart - contentTop;
    } else {
      const float minBottom = coversBottom ? (vp - effectivePadEnd) : vp;
      if (contentBottom < minBottom) {
        const float delta = minBottom - contentBottom;
        shift += delta;
        contentTop += delta;
        contentBottom += delta;
        if (!coversBottom) edgeClamp = kEdgeClampBottomMounted;
      }
      const float maxTop = coversTop ? padStart : 0.f;
      if (contentTop > maxTop) {
        const float delta = maxTop - contentTop;
        shift += delta;
        contentTop += delta;
        contentBottom += delta;
        if (!coversTop) edgeClamp = kEdgeClampTopMounted;
      }
    }

    if (shift != 0.f) {
      for (int32_t i = 0; i < rowCount; ++i) {
        rowTops_[i] += shift;
        rowBottoms_[i] += shift;
      }
    }

    if (hasHeader && coversTop) {
      placed_[placedCount++] = {header.slotIndex, rowTops_[0] - headerH, rowTops_[0]};
    }
    for (int32_t i = 0; i < rowCount; ++i) {
      placed_[placedCount++] = {rows_[i].slotIndex, rowTops_[i], rowBottoms_[i]};
    }
    if (hasFooter && coversBottom) {
      const float fTop = rowBottoms_[rowCount - 1];
      placed_[placedCount++] = {footer.slotIndex, fTop, fTop + footerH};
    }

    int32_t firstVis = -1, lastVis = -1;
    for (int32_t i = 0; i < rowCount; ++i) {
      if (rowBottoms_[i] > 0.f && rowTops_[i] < vp) {
        if (firstVis < 0) firstVis = i;
        lastVis = i;
      }
    }
    const int32_t refPos = firstVis >= 0 ? firstVis : 0;
    const int32_t refLastPos = lastVis >= 0 ? lastVis : (rowCount - 1);
    anchorIndex = rows_[refPos].itemIndex;
    anchorKeyHash = rows_[refPos].keyHash;
    anchorOffset = rowTops_[refPos];

    const float safeScale = std::max(1.f, scaleForTolerance);
    const float endTolerance = kPinEndToleranceDp * safeScale;
    const float distFromEnd = coversBottom
        ? std::max(0.f, (rowBottoms_[rowCount - 1] + footerH) - (vp - effectivePadEnd))
        : std::numeric_limits<float>::infinity();
    const bool isAtEnd = coversBottom && distFromEnd <= endTolerance;
    if (alignToEnd && coversBottom && scrollDelta >= 0.f && distFromEnd <= 4.f * safeScale) {
      pinnedToEnd = true;
    } else if (coversBottom && !isAtEnd) {
      pinnedToEnd = false;
    }

    const float prefixAboveFirst = estimatedPrefix(firstRow.itemIndex);
    const float virtualContentTop = rowTops_[0] - prefixAboveFirst - headerH - padStart;
    const float scrollOffset = std::max(0.f, -virtualContentTop);
    initialized = true;
    lastScrollOffset = scrollOffset;
    lastHeaderH = headerH;
    const float totalRows = estimatedTotalRows();
    const float contentExtent = std::max(vp, padStart + headerH + totalRows + footerH + effectivePadEnd);

    const int32_t firstVisIdx = rows_[refPos].itemIndex;
    const int32_t lastVisIdx = rows_[refLastPos].itemIndex;
    WindowRange req{};
    if (pendingJumpIndex >= 0) {
      const int32_t clampedJump = std::min<int32_t>(pendingJumpIndex, totalCount - 1);
      req = computeRequestedWindow(clampedJump, clampedJump, totalCount, overscan, 0.f);
    } else if (pinnedToEnd && alignToEnd && !coversBottom) {
      req = computeRequestedWindow(std::max<int32_t>(0, totalCount - 1 - overscan), totalCount - 1, totalCount, overscan, 0.f);
    } else {
      req = computeRequestedWindow(firstVisIdx, lastVisIdx, totalCount, overscan, velocityUnitsPerSec);
    }

    // `shift` pushes content back in the opposite direction of `scrollDelta` (e.g. +50 down hits bottom -> shift = +50 -> consumed = 0).
    const float consumed = scrollDelta == 0.f ? 0.f : (scrollDelta - shift);
    return LayoutResult{
        placed_, placedCount, scrollOffset, contentExtent,
        firstVisIdx, lastVisIdx, req.start, req.end, isAtEnd, edgeClamp, consumed};
  }

  uint64_t stateDigest64() const noexcept {
    uint64_t h = 0xcbf29ce484222325ULL;
    auto mix = [&](uint64_t v) noexcept { h ^= v; h *= 0x100000001b3ULL; };
    auto fbits = [](float f) noexcept -> uint32_t {
      if (std::isnan(f)) return 0x7FC00000u;
      uint32_t b = 0u;
      const float norm = (f == 0.f) ? 0.f : f;
      std::memcpy(&b, &norm, 4);
      return b;
    };
    assert(totalCount >= 0);
    mix((static_cast<uint64_t>(static_cast<uint32_t>(totalCount)) << 32) | static_cast<uint32_t>(anchorIndex));
    mix(anchorKeyHash);
    mix((static_cast<uint64_t>(fbits(anchorOffset)) << 32) | fbits(lastScrollOffset));
    mix((static_cast<uint64_t>(static_cast<uint32_t>(pendingJumpIndex)) << 32) |
        static_cast<uint64_t>(fbits(pendingJumpAlign)));
    mix((static_cast<uint64_t>(fbits(lastHeaderH)) << 32) | (pinnedToEnd ? 2ULL : 0ULL) | (initialized ? 1ULL : 0ULL));
    mix(static_cast<uint64_t>(measuredByIndex_.size()));
    for (size_t i = 0; i < measuredByIndex_.size(); ++i) {
      if (measuredByIndex_[i] > 0.f) {
        mix((static_cast<uint64_t>(i) << 32) | fbits(measuredByIndex_[i]));
      }
    }
    return h;
  }

 private:
  uint64_t keyHashes_[kKeyCacheSize]{};
  float keySizes_[kKeyCacheSize]{};
  std::vector<float> measuredByIndex_;

  // Zero-allocation per-frame layout scratch buffers
  MountedItem rows_[kMaxMountedRows]{};
  float rowTops_[kMaxMountedRows]{};
  float rowBottoms_[kMaxMountedRows]{};
  PlacedItem placed_[kMaxMountedRows + 2u]{};
};

}  // namespace expo::sveltecore::list
