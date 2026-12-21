#pragma once

// Objective-C++ CoreText implementation of `expo::sveltecore::HostMeasurer`.
// Kept strictly in `project_header_files` (never exposed in `SvelteCore-umbrella.h`).

#import "SvelteDirectBridge.h"
#include "TextMeasurer.h"

#include <atomic>
#include <cstdint>
#include <mutex>
#include <string>
#include <vector>

namespace expo::sveltecore::ios {

// Thread-safe CoreText measurer runnable off the main thread (JS thread during Yoga layout).
// Keys its 256-slot single-fragment cache on `(scale, fontScale, contentSizeCategoryToken, rtl, ...)`
// and retains immutable `SveltePreparedText` objects per commit batch so `DirectTextView` paints
// the exact `CTFramesetter`/`CTFrame` measured by Yoga.
class IosHostMeasurer final : public HostMeasurer {
 public:
  IosHostMeasurer() = default;
  ~IosHostMeasurer() override = default;

  void beginBatch() noexcept;
  bool hasPrepared() const noexcept;
  void clearPreparedBatch() noexcept;
  NSArray<id> *takePreparedBatch(const std::vector<int32_t> &handles) noexcept;

  // Invalidates cached CoreText entries on next measurement (called on Dynamic Type / trait flip).
  void setContentSizeCategoryToken(int32_t token) noexcept;

  MeasureResult measureText(
      const ParagraphSpec &spec,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode,
      float density,
      float fontScale,
      bool rtl) override;

  MeasureResult measureInput(
      const InputMeasureSpec &spec,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode,
      float density,
      float fontScale) override;

  MeasureResult measureIntrinsicView(Kind kind, int32_t styleCode, float density) override;

  MeasureResult measureForeign(
      int32_t slotTag,
      float widthDp,
      MeasureMode widthMode,
      float heightDp,
      MeasureMode heightMode) override;

 private:
  static constexpr size_t kSingleCacheSize = 256u;
  static_assert((kSingleCacheSize & (kSingleCacheSize - 1u)) == 0u,
                "kSingleCacheSize must be a power of two");

  struct SingleCacheEntry {
    bool valid = false;
    uint64_t hash = 0;
    int32_t widthMode = 0;
    int32_t heightMode = 0;
    float widthPt = 0.f;
    float heightPt = 0.f;
    float sizePt = 0.f;
    int32_t fontWeight = 0;
    bool italic = false;
    bool rtl = false;
    int32_t maxLines = 0;
    int32_t align = 0;
    int32_t ellipsize = 0;
    bool includeFontPadding = true;
    int32_t flags = 0;
    int32_t transform = 0;
    int32_t color = 0;
    int32_t bgColor = 0;
    int32_t fontVariant = 0;
    uint32_t letterPtBits = 0;
    uint32_t linePtBits = 0;
    std::string text;
    std::string fontFamily;
    float outW = 0.f;
    float outH = 0.f;
    SveltePreparedText *prepared = nil;
  };

  int32_t pushPrepared(SveltePreparedText *prepared) noexcept;

  std::mutex cacheMutex_;
  SingleCacheEntry singleCache_[kSingleCacheSize]{};
  float cachedScale_ = -1.f;
  float cachedFontScale_ = -1.f;
  int32_t cachedCategoryToken_ = 0;
  std::atomic<int32_t> activeCategoryToken_{0};

  // Batch-local prepared text table (owned exclusively by JS thread during a single `submitBatch`).
  std::vector<SveltePreparedText *> batchPrepared_;
  DeterministicHostMeasurer fallback_{};
};

}  // namespace expo::sveltecore::ios
