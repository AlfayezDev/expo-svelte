// iOS Objective-C++ JSI Bridge for `DirectEngineCore` (`emitPixels = false`).
//
// Invariants:
//   - Lock Hierarchy: `coreMutex` (L1, JS thread) is released BEFORE any Swift/UIKit callback;
//     `eventRingMutex` (L0) is released BEFORE invoking `onWake`.
//   - Reload Safety: `DirectEngineSession` owns a monotonic `epoch` bumped on install/invalidate.

#import "DirectEngineJsi.h"
#import "IosHostMeasurer.h"
#import "SvelteDirectBridge.h"

#include "DirectEngineBridge.h"
#include "DirectEngineJsiHost.h"

#include <cstdint>
#include <exception>
#include <memory>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

namespace expo::sveltecore::ios {

namespace {

struct DirectEngineCallbacks {
  SvelteDirectTransactionHandler onTransaction = nil;
  SvelteDirectDrainReclaimedHandler onDrainReclaimed = nil;
  SvelteDirectWakeHandler onWake = nil;
  SvelteDirectBatchHandler onMotionBatch = nil;
  SvelteDirectBatchHandler onGestureBatch = nil;
};

struct DirectEngineState : public expo::sveltecore::bridge::DirectEngineSession<IosHostMeasurer> {
  std::mutex callbackMutex;  // Level 0: leaf lock for copying/clearing ObjC callback blocks
  DirectEngineCallbacks callbacks;

  // iOS UIKit operates in logical points; Yoga still snaps to physical Retina scale (`2.0`/`3.0`).
  DirectEngineState() : DirectEngineSession(/*emitPixels=*/false) {}
};

std::shared_ptr<DirectEngineState> sharedState() noexcept {
  static auto *holder = new std::shared_ptr<DirectEngineState>(std::make_shared<DirectEngineState>());
  return *holder;
}

DirectEngineCallbacks snapshotCallbacks(const std::shared_ptr<DirectEngineState> &st) noexcept {
  std::lock_guard<std::mutex> lock(st->callbackMutex);
  return st->callbacks;
}

void emitDirectWake(const std::shared_ptr<DirectEngineState> &st) noexcept {
  SvelteDirectWakeHandler wake = nil;
  {
    std::lock_guard<std::mutex> lock(st->callbackMutex);
    wake = st->callbacks.onWake;
  }
  if (wake != nil) wake();
}

struct IosDirectSink {
  using PreparedToken = NSArray<id> *;

  std::shared_ptr<DirectEngineState> state;
  uint64_t boundEpoch = 0u;

  bool isEpochValid() const noexcept { return state->currentEpoch() == boundEpoch; }
  DirectEngineCore &core() noexcept { return state->core; }
  std::mutex &coreMutex() noexcept { return state->coreMutex; }
  DirectEventRing &eventRing() noexcept { return state->eventRing; }
  std::mutex &eventRingMutex() noexcept { return state->eventRingMutex; }

  void beforeExecLocked() noexcept { state->measurer.beginBatch(); }

  PreparedToken afterExecLocked(CoreStatus status, const OutBatch &batch) noexcept {
    if (status == CoreStatus::Ok && !batch.ops.empty()) {
      return state->measurer.takePreparedBatch(batch.preparedObjects);
    }
    if (state->measurer.hasPrepared()) state->measurer.clearPreparedBatch();
    return nil;
  }

  void deliverBatch(CoreStatus status, const OutBatch &batch, PreparedToken &&prepared) {
    const auto cbs = snapshotCallbacks(state);
    if (status == CoreStatus::Ok && !batch.ops.empty() && cbs.onTransaction != nil) {
      @autoreleasepool {
        NSMutableArray<NSString *> *nsStrings = [NSMutableArray arrayWithCapacity:batch.strings.size()];
        for (const auto &s : batch.strings) {
          NSString *ns = [[NSString alloc] initWithBytes:s.data() length:s.size() encoding:NSUTF8StringEncoding];
          [nsStrings addObject:(ns ?: @"")];
        }
        cbs.onTransaction(batch.surfaceId, batch.ops.data(), batch.ops.size(), nsStrings, prepared ?: @[]);
      }
    }
  }

  void onBatchException() noexcept {
    std::lock_guard<std::mutex> lock(state->coreMutex);
    state->measurer.clearPreparedBatch();
  }

  void drainReclaimedSlots(std::vector<uint16_t> &outCandidates) {
    const auto cbs = snapshotCallbacks(state);
    if (cbs.onDrainReclaimed == nil) return;
    @autoreleasepool {
      NSArray<NSNumber *> *rawSlots = cbs.onDrainReclaimed();
      if (rawSlots.count > 0u) {
        outCandidates.reserve(outCandidates.size() + rawSlots.count);
        for (NSNumber *num in rawSlots) {
          expo::sveltecore::jsi_bridge::appendValidReclaimedSlot(outCandidates, num.intValue);
        }
      }
    }
  }

  bool submitRulesBatch(bool isMotion, const std::vector<int32_t> &ints, const std::vector<float> &floats) {
    const auto cbs = snapshotCallbacks(state);
    SvelteDirectBatchHandler handler = isMotion ? cbs.onMotionBatch : cbs.onGestureBatch;
    if (handler == nil) return false;
    handler(ints.data(), ints.size(), floats.data(), floats.size());
    return true;
  }

  void logError(const char *, const char *) const noexcept {}
};

inline auto wakeFor(const std::shared_ptr<DirectEngineState> &st) {
  return [&st]() noexcept { emitDirectWake(st); };
}

}  // namespace

DirectEngineCore &directCoreSingleton() noexcept { return sharedState()->core; }

void pushDirectEvent(const DirectEventRecord &ev, const std::string *strPayload) noexcept {
  auto st = sharedState();
  st->pushEvent(ev, strPayload, wakeFor(st));
}

}  // namespace expo::sveltecore::ios

namespace bridge = expo::sveltecore::bridge;

@implementation SvelteDirectBridge

+ (BOOL)installWithRawRuntime:(void *)rawRuntime
                onTransaction:(SvelteDirectTransactionHandler)onTransaction
             onDrainReclaimed:(SvelteDirectDrainReclaimedHandler)onDrainReclaimed
                       onWake:(SvelteDirectWakeHandler)onWake
                onMotionBatch:(nullable SvelteDirectBatchHandler)onMotionBatch
               onGestureBatch:(nullable SvelteDirectBatchHandler)onGestureBatch {
  if (rawRuntime == nullptr) return NO;
  auto st = expo::sveltecore::ios::sharedState();
  const uint64_t nextEpoch = st->bumpEpoch();
  {
    std::lock_guard<std::mutex> lock(st->callbackMutex);
    st->callbacks.onTransaction = [onTransaction copy];
    st->callbacks.onDrainReclaimed = [onDrainReclaimed copy];
    st->callbacks.onWake = [onWake copy];
    st->callbacks.onMotionBatch = [onMotionBatch copy];
    st->callbacks.onGestureBatch = [onGestureBatch copy];
  }
  st->resetForReload([](expo::sveltecore::ios::IosHostMeasurer &m) { m.clearPreparedBatch(); });
  try {
    auto *rt = reinterpret_cast<facebook::jsi::Runtime *>(rawRuntime);
    expo::sveltecore::jsi_bridge::installDirectEngineHostObject(
        *rt, expo::sveltecore::ios::IosDirectSink{st, nextEpoch});
    return YES;
  } catch (const std::exception &) {
    return NO;
  }
}

+ (void)invalidate {
  auto st = expo::sveltecore::ios::sharedState();
  st->bumpEpoch();
  {
    std::lock_guard<std::mutex> lock(st->callbackMutex);
    st->callbacks = {};
  }
  st->resetForReload([](expo::sveltecore::ios::IosHostMeasurer &m) { m.clearPreparedBatch(); });
}

+ (uint64_t)currentEpoch { return expo::sveltecore::ios::sharedState()->currentEpoch(); }
+ (BOOL)isDirectTag:(int32_t)tag { return expo::sveltecore::isDirectTag(tag) ? YES : NO; }

+ (void)updateScrollOffsetForTag:(int32_t)tag xPt:(float)xPt yPt:(float)yPt {
  expo::sveltecore::ios::sharedState()->core.updateScrollOffset(tag, xPt, yPt);
}

+ (void)updateListItemOffsetsWithTags:(const int32_t *)tags xPt:(const float *)xPt yPt:(const float *)yPt count:(uint32_t)count {
  if (tags == nullptr || xPt == nullptr || yPt == nullptr || count == 0u) return;
  expo::sveltecore::ios::sharedState()->core.updateListItemOffsets(tags, xPt, yPt, count);
}

+ (void)setAnimatedTransformForTag:(int32_t)tag txPt:(float)txPt tyPt:(float)tyPt scaleX:(float)scaleX scaleY:(float)scaleY {
  expo::sveltecore::ios::sharedState()->core.setAnimatedTransform(tag, txPt, tyPt, scaleX, scaleY);
}

+ (void)clearAnimatedTransformForTag:(int32_t)tag {
  expo::sveltecore::ios::sharedState()->core.clearAnimatedTransform(tag);
}

+ (void)setContentSizeCategoryToken:(int32_t)categoryToken {
  expo::sveltecore::ios::sharedState()->measurer.setContentSizeCategoryToken(categoryToken);
}

+ (void)dispatchSurfaceConfigForSurfaceId:(int32_t)surfaceId widthPt:(float)widthPt heightPt:(float)heightPt
                                    scale:(float)scale fontScale:(float)fontScale rtl:(BOOL)rtl {
  auto st = expo::sveltecore::ios::sharedState();
  bridge::dispatchSurfaceConfig(*st, expo::sveltecore::ios::wakeFor(st), surfaceId, widthPt, heightPt, scale, fontScale, rtl != NO);
}

+ (void)dispatchScrollForTag:(int32_t)tag kind:(int32_t)kind offsetX:(float)offsetX offsetY:(float)offsetY
                    contentW:(float)contentW contentH:(float)contentH containerW:(float)containerW
                  containerH:(float)containerH velocityX:(float)velocityX velocityY:(float)velocityY {
  auto st = expo::sveltecore::ios::sharedState();
  bridge::dispatchScroll(*st, expo::sveltecore::ios::wakeFor(st), tag, kind, offsetX, offsetY, contentW, contentH, containerW, containerH, velocityX, velocityY);
}

+ (void)dispatchTouchForTag:(int32_t)tag kind:(int32_t)kind timestampMs:(double)timestampMs
               changedIndex:(int8_t)changedIndex touchCount:(uint8_t)touchCount
                    targets:(const int32_t *)targets identifiers:(const int32_t *)identifiers
                      pageX:(const float *)pageX pageY:(const float *)pageY
                     localX:(const float *)localX localY:(const float *)localY {
  auto st = expo::sveltecore::ios::sharedState();
  bridge::dispatchTouch(*st, expo::sveltecore::ios::wakeFor(st), tag, kind, timestampMs, changedIndex, touchCount, targets, identifiers, pageX, pageY, localX, localY);
}

+ (void)dispatchClickForTag:(int32_t)tag {
  auto st = expo::sveltecore::ios::sharedState();
  bridge::dispatchClick(*st, expo::sveltecore::ios::wakeFor(st), tag);
}

+ (void)dispatchInputEventForTag:(int32_t)tag kind:(int32_t)kind eventCount:(int32_t)eventCount
                        selStart:(int32_t)selStart selEnd:(int32_t)selEnd text:(nullable NSString *)text {
  auto st = expo::sveltecore::ios::sharedState();
  std::string utf8;
  const std::string *payload = nil;
  if (text != nil) { utf8.assign(text.UTF8String ?: ""); payload = &utf8; }
  bridge::dispatchInput(*st, expo::sveltecore::ios::wakeFor(st), tag, kind, eventCount, selStart, selEnd, payload);
}

+ (void)dispatchInputContentSizeForTag:(int32_t)tag width:(float)width height:(float)height {
  auto st = expo::sveltecore::ios::sharedState();
  bridge::dispatchInputContentSize(*st, expo::sveltecore::ios::wakeFor(st), tag, width, height);
}

+ (void)dispatchInputScrollForTag:(int32_t)tag offsetX:(float)offsetX offsetY:(float)offsetY
                        viewportW:(float)viewportW viewportH:(float)viewportH timestampMs:(double)timestampMs {
  auto st = expo::sveltecore::ios::sharedState();
  bridge::dispatchInputScroll(*st, expo::sveltecore::ios::wakeFor(st), tag, offsetX, offsetY, viewportW, viewportH, timestampMs);
}

+ (void)dispatchSwitchChangeForTag:(int32_t)tag value:(BOOL)value {
  auto st = expo::sveltecore::ios::sharedState();
  bridge::dispatchSwitchChange(*st, expo::sveltecore::ios::wakeFor(st), tag, value != NO);
}

+ (void)dispatchImageEventForTag:(int32_t)tag kind:(int32_t)kind width:(float)width height:(float)height
                   stringPayload:(nullable NSString *)stringPayload {
  auto st = expo::sveltecore::ios::sharedState();
  std::string utf8;
  const std::string *payload = nullptr;
  if (stringPayload != nil) { utf8.assign(stringPayload.UTF8String ?: ""); payload = &utf8; }
  bridge::dispatchImage(*st, expo::sveltecore::ios::wakeFor(st), tag, kind, width, height, payload);
}

+ (void)dispatchModalEventForTag:(int32_t)tag kind:(int32_t)kind width:(float)width height:(float)height {
  auto st = expo::sveltecore::ios::sharedState();
  bridge::dispatchModal(*st, expo::sveltecore::ios::wakeFor(st), tag, kind, width, height);
}

+ (void)dispatchAccessibilityActionForTag:(int32_t)tag actionName:(NSString *)actionName {
  auto st = expo::sveltecore::ios::sharedState();
  const std::string utf8(actionName.UTF8String ?: "");
  bridge::dispatchAccessibilityAction(*st, expo::sveltecore::ios::wakeFor(st), tag, utf8);
}

+ (void)dispatchNavEventForTag:(int32_t)tag kind:(int32_t)kind intArg:(int32_t)intArg
                            f0:(float)f0 f1:(float)f1 key:(nullable NSString *)key {
  auto st = expo::sveltecore::ios::sharedState();
  std::string utf8;
  const std::string *payload = nullptr;
  if (key != nil) { utf8.assign(key.UTF8String ?: ""); payload = &utf8; }
  bridge::dispatchNavByIndex(*st, expo::sveltecore::ios::wakeFor(st), tag, kind, intArg, f0, f1, payload);
}

+ (void)dispatchSwipeEventForTag:(int32_t)tag eventCode:(int32_t)eventCode side:(int32_t)side {
  auto st = expo::sveltecore::ios::sharedState();
  bridge::dispatchSwipeEvent(*st, expo::sveltecore::ios::wakeFor(st), tag, eventCode, side);
}

+ (void)dispatchListRangeForTag:(int32_t)tag reqStart:(int32_t)reqStart reqEnd:(int32_t)reqEnd
                   firstVisible:(int32_t)firstVisible lastVisible:(int32_t)lastVisible
                 scrollOffsetPt:(float)scrollOffsetPt contentExtentPt:(float)contentExtentPt
                     viewportPt:(float)viewportPt velocityPtPerSec:(float)velocityPtPerSec
                        isAtEnd:(BOOL)isAtEnd totalCount:(int32_t)totalCount {
  auto st = expo::sveltecore::ios::sharedState();
  bridge::dispatchListRange(*st, expo::sveltecore::ios::wakeFor(st), tag, reqStart, reqEnd, firstVisible, lastVisible,
                            scrollOffsetPt, contentExtentPt, viewportPt, velocityPtPerSec, isAtEnd != NO, totalCount);
}

+ (void)dispatchMotionFinishForId:(int32_t)motionId seq:(int32_t)seq finished:(BOOL)finished value:(float)value {
  auto st = expo::sveltecore::ios::sharedState();
  bridge::dispatchMotionFinish(*st, expo::sveltecore::ios::wakeFor(st), motionId, seq, finished != NO, value);
}

+ (void)dispatchGestureEventForTag:(int32_t)tag gestureId:(int32_t)gestureId phase:(int32_t)phase
                        stateFlags:(int32_t)stateFlags tx:(float)tx ty:(float)ty vx:(float)vx vy:(float)vy
                            localX:(float)localX localY:(float)localY scale:(float)scale absY:(float)absY {
  auto st = expo::sveltecore::ios::sharedState();
  bridge::dispatchGestureEvent(*st, expo::sveltecore::ios::wakeFor(st), tag, gestureId, phase, stateFlags,
                               tx, ty, vx, vy, localX, localY, scale, absY);
}

+ (CGSize)measureSingleTextForTesting:(NSString *)text fontSizePt:(float)fontSizePt weight:(int32_t)weight
                               italic:(BOOL)italic fontFamily:(nullable NSString *)fontFamily
                         lineHeightPt:(float)lineHeightPt maxLines:(int32_t)maxLines
                              widthPt:(float)widthPt widthMode:(int32_t)widthMode
                                scale:(float)scale fontScale:(float)fontScale rtl:(BOOL)rtl {
  expo::sveltecore::ParagraphSpec spec;
  spec.maxLines = maxLines;
  expo::sveltecore::TextFragmentSpec frag;
  frag.text = std::string(text.UTF8String ?: "");
  frag.fontSizeDp = fontSizePt;
  frag.fontWeight = weight;
  frag.italic = (italic != NO);
  if (fontFamily != nil) frag.fontFamily = std::string(fontFamily.UTF8String ?: "");
  frag.lineHeightDp = lineHeightPt;
  spec.fragments.push_back(std::move(frag));

  expo::sveltecore::MeasureMode wm = expo::sveltecore::MeasureMode::Undefined;
  if (widthMode == 1) wm = expo::sveltecore::MeasureMode::Exactly;
  else if (widthMode == 2) wm = expo::sveltecore::MeasureMode::AtMost;

  auto st = expo::sveltecore::ios::sharedState();
  std::lock_guard<std::mutex> lock(st->coreMutex);
  st->measurer.beginBatch();
  const auto res = st->measurer.measureText(
      spec, widthPt, wm, 0.f, expo::sveltecore::MeasureMode::Undefined, scale, fontScale, rtl != NO);
  st->measurer.clearPreparedBatch();
  return CGSizeMake(res.widthDp, res.heightDp);
}

@end
