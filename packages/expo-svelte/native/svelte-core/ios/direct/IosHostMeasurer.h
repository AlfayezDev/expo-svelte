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
// Keys its 512-entry 2-way LRU single-fragment cache on `(scale, fontScale, contentSizeCategoryToken, rtl, ...)`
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
  int32_t pushPrepared(SveltePreparedText *prepared) noexcept;

  TextMeasureCache<SveltePreparedText *> singleCache_{};
  std::atomic<int32_t> activeCategoryToken_{0};

  // Batch-local prepared text table (owned exclusively by JS thread during a single `submitBatch`).
  std::vector<SveltePreparedText *> batchPrepared_;
  DeterministicHostMeasurer fallback_{};
};

}  // namespace expo::sveltecore::ios
