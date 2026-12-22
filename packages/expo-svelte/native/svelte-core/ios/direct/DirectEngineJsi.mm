// iOS Objective-C++ JSI Bridge for `DirectEngineCore` (`emitPixels = false`).
//
// Invariants:
//   - Law 2 (Lock Hierarchy & Thread Confinement):
//       * `coreMutex` (L1) guards `DirectEngineCore` strictly on the JS thread and is ALWAYS
//         released BEFORE invoking Swift/UIKit callbacks (`onTransaction`, `onDrainReclaimed`, `onWake`).
//       * `eventRingMutex` (L0) guards `DirectEventRing` only; `onWake` is ALWAYS called OUTSIDE the lock.
//       * `scrollMutex_` (L0 inside `DirectEngineCore`) handles UI-thread `updateScrollOffset`,
//         `updateListItemOffsets`, and `setAnimatedTransform` with zero `coreMutex` contention.
//   - Reload Safety (Adversarial #8):
//       * `DirectEngineState` is heap-owned via `std::shared_ptr` with a monotonic `std::atomic<uint64_t> epoch`.
//       * `SvelteDirectBridge.invalidate` increments `epoch`, drops ObjC/Swift callback blocks under
//         `callbackMutex`, clears `DirectEventRing`, and drops transient `IosHostMeasurer` batches so
//         Hermes runtime teardown / Fast Refresh can never dereference a freed runtime or module.

#import "DirectEngineJsi.h"
#import "IosHostMeasurer.h"
#import "SvelteDirectBridge.h"

#include "DirectEngineJsiHost.h"
#include "DirectJsiPayloads.h"

#include <algorithm>
#include <atomic>
#include <chrono>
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

struct DirectEngineState {
  IosHostMeasurer measurer;
  DirectEngineCore core;
  std::mutex coreMutex;       // Level 1: JS thread only; released before any Swift/ObjC callback
  std::mutex eventRingMutex;  // Level 0: leaf lock; released before invoking `onWake`
  std::mutex callbackMutex;   // Level 0: leaf lock for copying/clearing ObjC callback blocks
  DirectEventRing eventRing;
  DirectEngineCallbacks callbacks;
  std::atomic<uint64_t> epoch{1u};

  DirectEngineState() : measurer(), core(&measurer) {
    // iOS UIKit operates in logical points; Yoga still snaps to physical Retina scale (`2.0`/`3.0`).
    core.setEmitPixels(false);
  }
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
  if (wake != nil) {
    wake();
  }
}

struct IosDirectSink {
  using PreparedToken = NSArray<id> *;

  std::shared_ptr<DirectEngineState> state;
  uint64_t boundEpoch = 0u;

  bool isEpochValid() const noexcept {
    return state->epoch.load(std::memory_order_acquire) == boundEpoch;
  }
  DirectEngineCore &core() noexcept { return state->core; }
  std::mutex &coreMutex() noexcept { return state->coreMutex; }
  DirectEventRing &eventRing() noexcept { return state->eventRing; }
  std::mutex &eventRingMutex() noexcept { return state->eventRingMutex; }

  void beforeExecLocked() noexcept {
    state->measurer.beginBatch();
  }

  PreparedToken afterExecLocked(CoreStatus status, const OutBatch &batch) noexcept {
    if (status == CoreStatus::Ok && !batch.ops.empty()) {
      return state->measurer.takePreparedBatch(batch.preparedObjects);
    }
    if (state->measurer.hasPrepared()) {
      state->measurer.clearPreparedBatch();
    }
    return nil;
  }

  void deliverBatch(CoreStatus status, const OutBatch &batch, PreparedToken &&prepared) {
    const auto cbs = snapshotCallbacks(state);
    if (status == CoreStatus::Ok && !batch.ops.empty() && cbs.onTransaction != nil) {
      @autoreleasepool {
        NSMutableArray<NSString *> *nsStrings =
            [NSMutableArray arrayWithCapacity:batch.strings.size()];
        for (const auto &s : batch.strings) {
          NSString *ns = [[NSString alloc] initWithBytes:s.data()
                                                  length:s.size()
                                                encoding:NSUTF8StringEncoding];
          [nsStrings addObject:(ns ?: @"")];
        }
        cbs.onTransaction(
            batch.surfaceId,
            batch.ops.data(),
            batch.ops.size(),
            nsStrings,
            prepared ?: @[]);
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
        outCandidates.reserve(rawSlots.count);
        for (NSNumber *num in rawSlots) {
          const int32_t s = num.intValue;
          if (s >= 0 && s < static_cast<int32_t>(kMaxSlots)) {
            outCandidates.push_back(static_cast<uint16_t>(s));
          }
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

using IosDirectEngineHostObject = expo::sveltecore::jsi_bridge::DirectEngineJsiHostObject<IosDirectSink>;

inline double steadyNowMs() noexcept {
  return std::chrono::duration<double, std::milli>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

}  // namespace

DirectEngineCore &directCoreSingleton() noexcept {
  return sharedState()->core;
}

void pushDirectEvent(const DirectEventRecord &ev, const std::string *strPayload) noexcept {
  auto st = sharedState();
  EventPushOutcome outcome;
  {
    std::lock_guard<std::mutex> lock(st->eventRingMutex);
    outcome = st->eventRing.push(ev, strPayload);
  }
  if (outcome == EventPushOutcome::EmitWake) {
    emitDirectWake(st);
  }
}

}  // namespace expo::sveltecore::ios

@implementation SvelteDirectBridge

+ (BOOL)installWithRawRuntime:(void *)rawRuntime
                onTransaction:(SvelteDirectTransactionHandler)onTransaction
             onDrainReclaimed:(SvelteDirectDrainReclaimedHandler)onDrainReclaimed
                       onWake:(SvelteDirectWakeHandler)onWake
                onMotionBatch:(nullable SvelteDirectBatchHandler)onMotionBatch
               onGestureBatch:(nullable SvelteDirectBatchHandler)onGestureBatch {
  if (rawRuntime == nullptr) return NO;
  auto st = expo::sveltecore::ios::sharedState();
  const uint64_t nextEpoch = st->epoch.fetch_add(1u, std::memory_order_acq_rel) + 1u;
  {
    std::lock_guard<std::mutex> lock(st->callbackMutex);
    st->callbacks.onTransaction = [onTransaction copy];
    st->callbacks.onDrainReclaimed = [onDrainReclaimed copy];
    st->callbacks.onWake = [onWake copy];
    st->callbacks.onMotionBatch = [onMotionBatch copy];
    st->callbacks.onGestureBatch = [onGestureBatch copy];
  }
  {
    std::lock_guard<std::mutex> lock(st->eventRingMutex);
    st->eventRing.clearAll();
  }
  // Reset process-global core state so a fresh JS runtime reload (slot 0, gen 1) starts cleanly in lockstep.
  {
    std::lock_guard<std::mutex> lock(st->coreMutex);
    st->core.resetAll();
    st->measurer.clearPreparedBatch();
  }
  try {
    auto *rt = reinterpret_cast<facebook::jsi::Runtime *>(rawRuntime);
    auto hostObj = std::make_shared<expo::sveltecore::ios::IosDirectEngineHostObject>(
        expo::sveltecore::ios::IosDirectSink{st, nextEpoch});
    rt->global().setProperty(
        *rt,
        "__svelteDirectEngine",
        facebook::jsi::Object::createFromHostObject(*rt, std::move(hostObj)));
    return YES;
  } catch (const std::exception &) {
    return NO;
  }
}

+ (void)invalidate {
  auto st = expo::sveltecore::ios::sharedState();
  st->epoch.fetch_add(1u, std::memory_order_acq_rel);
  {
    std::lock_guard<std::mutex> lock(st->callbackMutex);
    st->callbacks = {};
  }
  {
    std::lock_guard<std::mutex> lock(st->eventRingMutex);
    st->eventRing.clearAll();
  }
  // Reset process-global core state so a fresh JS runtime reload (slot 0, gen 1) starts cleanly in lockstep.
  {
    std::lock_guard<std::mutex> lock(st->coreMutex);
    st->core.resetAll();
    st->measurer.clearPreparedBatch();
  }
}

+ (uint64_t)currentEpoch {
  return expo::sveltecore::ios::sharedState()->epoch.load(std::memory_order_acquire);
}

+ (BOOL)isDirectTag:(int32_t)tag {
  return expo::sveltecore::isDirectTag(tag) ? YES : NO;
}

+ (void)updateScrollOffsetForTag:(int32_t)tag xPt:(float)xPt yPt:(float)yPt {
  expo::sveltecore::ios::sharedState()->core.updateScrollOffset(tag, xPt, yPt);
}

+ (void)updateListItemOffsetsWithTags:(const int32_t *)tags
                                  xPt:(const float *)xPt
                                  yPt:(const float *)yPt
                                count:(uint32_t)count {
  if (tags == nullptr || xPt == nullptr || yPt == nullptr || count == 0u) return;
  expo::sveltecore::ios::sharedState()->core.updateListItemOffsets(tags, xPt, yPt, count);
}

+ (void)setAnimatedTransformForTag:(int32_t)tag
                              txPt:(float)txPt
                              tyPt:(float)tyPt
                            scaleX:(float)scaleX
                            scaleY:(float)scaleY {
  expo::sveltecore::ios::sharedState()->core.setAnimatedTransform(tag, txPt, tyPt, scaleX, scaleY);
}

+ (void)clearAnimatedTransformForTag:(int32_t)tag {
  expo::sveltecore::ios::sharedState()->core.clearAnimatedTransform(tag);
}

+ (void)setContentSizeCategoryToken:(int32_t)categoryToken {
  expo::sveltecore::ios::sharedState()->measurer.setContentSizeCategoryToken(categoryToken);
}

+ (void)dispatchSurfaceConfigForSurfaceId:(int32_t)surfaceId
                                  widthPt:(float)widthPt
                                 heightPt:(float)heightPt
                                    scale:(float)scale
                                fontScale:(float)fontScale
                                      rtl:(BOOL)rtl {
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = expo::sveltecore::DirectEventKind::SurfaceConfig;
  rec.tag = surfaceId;
  rec.f[0] = widthPt;
  rec.f[1] = heightPt;
  rec.f[2] = scale;
  rec.f[3] = fontScale;
  rec.i0 = rtl ? 1 : 0;
  expo::sveltecore::ios::pushDirectEvent(rec);
}

+ (void)dispatchScrollForTag:(int32_t)tag
                        kind:(int32_t)kind
                     offsetX:(float)offsetX
                     offsetY:(float)offsetY
                    contentW:(float)contentW
                    contentH:(float)contentH
                  containerW:(float)containerW
                  containerH:(float)containerH
                   velocityX:(float)velocityX
                   velocityY:(float)velocityY {
  expo::sveltecore::ios::sharedState()->core.updateScrollOffset(tag, offsetX, offsetY);
  static constexpr expo::sveltecore::DirectEventKind kKinds[5] = {
      expo::sveltecore::DirectEventKind::Scroll,
      expo::sveltecore::DirectEventKind::ScrollBeginDrag,
      expo::sveltecore::DirectEventKind::ScrollEndDrag,
      expo::sveltecore::DirectEventKind::MomentumScrollBegin,
      expo::sveltecore::DirectEventKind::MomentumScrollEnd,
  };
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = (kind >= 0 && kind < 5) ? kKinds[kind] : expo::sveltecore::DirectEventKind::Scroll;
  rec.tag = tag;
  rec.f[0] = offsetX;
  rec.f[1] = offsetY;
  rec.f[2] = contentW;
  rec.f[3] = contentH;
  rec.f[4] = containerW;
  rec.f[5] = containerH;
  rec.f[6] = velocityX;
  rec.f[7] = velocityY;
  rec.timestampMs = expo::sveltecore::ios::steadyNowMs();
  expo::sveltecore::ios::pushDirectEvent(rec);
}

+ (void)dispatchTouchForTag:(int32_t)tag
                       kind:(int32_t)kind
                timestampMs:(double)timestampMs
               changedIndex:(int8_t)changedIndex
                 touchCount:(uint8_t)touchCount
                    targets:(const int32_t *)targets
                identifiers:(const int32_t *)identifiers
                      pageX:(const float *)pageX
                      pageY:(const float *)pageY
                     localX:(const float *)localX
                     localY:(const float *)localY {
  static constexpr expo::sveltecore::DirectEventKind kTouchKinds[4] = {
      expo::sveltecore::DirectEventKind::TouchStart,
      expo::sveltecore::DirectEventKind::TouchMove,
      expo::sveltecore::DirectEventKind::TouchEnd,
      expo::sveltecore::DirectEventKind::TouchCancel,
  };
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = (kind >= 0 && kind < 4) ? kTouchKinds[kind] : expo::sveltecore::DirectEventKind::TouchCancel;
  rec.tag = tag;
  rec.timestampMs = timestampMs;
  const uint8_t clamped = std::min<uint8_t>(
      touchCount, static_cast<uint8_t>(expo::sveltecore::kMaxDirectTouchPoints));
  rec.touchCount = clamped;
  rec.changedIndex = changedIndex;
  for (uint8_t i = 0u; i < clamped; ++i) {
    rec.touches[i].target = targets[i];
    rec.touches[i].identifier = identifiers[i];
    rec.touches[i].pageX = pageX[i];
    rec.touches[i].pageY = pageY[i];
    rec.touches[i].localX = localX[i];
    rec.touches[i].localY = localY[i];
  }
  expo::sveltecore::ios::pushDirectEvent(rec);
}

+ (void)dispatchClickForTag:(int32_t)tag {
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = expo::sveltecore::DirectEventKind::Click;
  rec.tag = tag;
  expo::sveltecore::ios::pushDirectEvent(rec);
}

+ (void)dispatchInputEventForTag:(int32_t)tag
                            kind:(int32_t)kind
                      eventCount:(int32_t)eventCount
                        selStart:(int32_t)selStart
                          selEnd:(int32_t)selEnd
                            text:(nullable NSString *)text {
  static constexpr expo::sveltecore::DirectEventKind kInputKinds[7] = {
      expo::sveltecore::DirectEventKind::InputChange,
      expo::sveltecore::DirectEventKind::InputFocus,
      expo::sveltecore::DirectEventKind::InputBlur,
      expo::sveltecore::DirectEventKind::InputEndEditing,
      expo::sveltecore::DirectEventKind::InputSubmitEditing,
      expo::sveltecore::DirectEventKind::InputKeyPress,
      expo::sveltecore::DirectEventKind::InputSelectionChange,
  };
  if (kind < 0 || kind >= 7) return;
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = kInputKinds[kind];
  rec.tag = tag;
  rec.i0 = eventCount;
  rec.i1 = selStart;
  rec.i2 = selEnd;
  if (text != nil) {
    std::string utf8(text.UTF8String ?: "");
    expo::sveltecore::ios::pushDirectEvent(rec, &utf8);
  } else {
    expo::sveltecore::ios::pushDirectEvent(rec);
  }
}

+ (void)dispatchInputContentSizeForTag:(int32_t)tag width:(float)width height:(float)height {
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = expo::sveltecore::DirectEventKind::InputContentSizeChange;
  rec.tag = tag;
  rec.f[0] = width;
  rec.f[1] = height;
  expo::sveltecore::ios::pushDirectEvent(rec);
}

+ (void)dispatchInputScrollForTag:(int32_t)tag
                          offsetX:(float)offsetX
                          offsetY:(float)offsetY
                        viewportW:(float)viewportW
                        viewportH:(float)viewportH
                      timestampMs:(double)timestampMs {
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = expo::sveltecore::DirectEventKind::InputScroll;
  rec.tag = tag;
  rec.f[0] = offsetX;
  rec.f[1] = offsetY;
  rec.f[2] = viewportW;
  rec.f[3] = viewportH;
  rec.timestampMs = timestampMs;
  expo::sveltecore::ios::pushDirectEvent(rec);
}

+ (void)dispatchSwitchChangeForTag:(int32_t)tag value:(BOOL)value {
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = expo::sveltecore::DirectEventKind::SwitchChange;
  rec.tag = tag;
  rec.i0 = value ? 1 : 0;
  expo::sveltecore::ios::pushDirectEvent(rec);
}

+ (void)dispatchImageEventForTag:(int32_t)tag
                            kind:(int32_t)kind
                           width:(float)width
                          height:(float)height
                   stringPayload:(nullable NSString *)stringPayload {
  static constexpr expo::sveltecore::DirectEventKind kImgKinds[4] = {
      expo::sveltecore::DirectEventKind::ImageLoadStart,
      expo::sveltecore::DirectEventKind::ImageLoad,
      expo::sveltecore::DirectEventKind::ImageError,
      expo::sveltecore::DirectEventKind::ImageLoadEnd,
  };
  if (kind < 0 || kind >= 4) return;
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = kImgKinds[kind];
  rec.tag = tag;
  rec.f[0] = width;
  rec.f[1] = height;
  if (stringPayload != nil) {
    std::string utf8(stringPayload.UTF8String ?: "");
    expo::sveltecore::ios::pushDirectEvent(rec, &utf8);
  } else {
    expo::sveltecore::ios::pushDirectEvent(rec);
  }
}

+ (void)dispatchModalEventForTag:(int32_t)tag
                            kind:(int32_t)kind
                           width:(float)width
                          height:(float)height {
  static constexpr expo::sveltecore::DirectEventKind kModalKinds[4] = {
      expo::sveltecore::DirectEventKind::ModalRequestClose,
      expo::sveltecore::DirectEventKind::ModalShow,
      expo::sveltecore::DirectEventKind::ModalDismiss,
      expo::sveltecore::DirectEventKind::ModalSize,
  };
  if (kind < 0 || kind >= 4) return;
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = kModalKinds[kind];
  rec.tag = tag;
  rec.f[0] = width;
  rec.f[1] = height;
  expo::sveltecore::ios::pushDirectEvent(rec);
}

+ (void)dispatchAccessibilityActionForTag:(int32_t)tag actionName:(NSString *)actionName {
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = expo::sveltecore::DirectEventKind::AccessibilityAction;
  rec.tag = tag;
  std::string utf8(actionName.UTF8String ?: "");
  expo::sveltecore::ios::pushDirectEvent(rec, &utf8);
}

+ (void)dispatchNavEventForTag:(int32_t)tag
                          kind:(int32_t)kind
                        intArg:(int32_t)intArg
                            f0:(float)f0
                            f1:(float)f1
                           key:(nullable NSString *)key {
  static constexpr expo::sveltecore::DirectEventKind kNavKinds[9] = {
      expo::sveltecore::DirectEventKind::NavDismissed,
      expo::sveltecore::DirectEventKind::NavExited,
      expo::sveltecore::DirectEventKind::NavAppear,
      expo::sveltecore::DirectEventKind::NavDisappear,
      expo::sveltecore::DirectEventKind::NavCancel,
      expo::sveltecore::DirectEventKind::NavDetentChange,
      expo::sveltecore::DirectEventKind::NavMetrics,
      expo::sveltecore::DirectEventKind::NavSelect,
      expo::sveltecore::DirectEventKind::NavPress,
  };
  if (kind < 0 || kind >= 9) return;
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = kNavKinds[kind];
  rec.tag = tag;
  rec.i0 = intArg;
  rec.f[0] = f0;
  rec.f[1] = f1;
  if (key != nil) {
    std::string utf8(key.UTF8String ?: "");
    expo::sveltecore::ios::pushDirectEvent(rec, &utf8);
  } else {
    expo::sveltecore::ios::pushDirectEvent(rec);
  }
}

+ (void)dispatchSwipeEventForTag:(int32_t)tag eventCode:(int32_t)eventCode side:(int32_t)side {
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = expo::sveltecore::DirectEventKind::SwipeEvent;
  rec.tag = tag;
  rec.i0 = eventCode;
  rec.i1 = side;
  expo::sveltecore::ios::pushDirectEvent(rec);
}

+ (void)dispatchListRangeForTag:(int32_t)tag
                       reqStart:(int32_t)reqStart
                         reqEnd:(int32_t)reqEnd
                   firstVisible:(int32_t)firstVisible
                    lastVisible:(int32_t)lastVisible
                  scrollOffsetPt:(float)scrollOffsetPt
                 contentExtentPt:(float)contentExtentPt
                      viewportPt:(float)viewportPt
                velocityPtPerSec:(float)velocityPtPerSec
                         isAtEnd:(BOOL)isAtEnd
                      totalCount:(int32_t)totalCount {
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = expo::sveltecore::DirectEventKind::ListRange;
  rec.tag = tag;
  rec.i0 = reqStart;
  rec.i1 = reqEnd;
  rec.i2 = firstVisible;
  rec.i3 = lastVisible;
  const uint32_t clampedCount = totalCount > 0 ? static_cast<uint32_t>(totalCount) : 0u;
  rec.i4 = static_cast<int32_t>((clampedCount << 1) | (isAtEnd ? 1u : 0u));
  rec.f[0] = scrollOffsetPt;
  rec.f[1] = contentExtentPt;
  rec.f[2] = viewportPt;
  rec.f[3] = velocityPtPerSec;
  expo::sveltecore::ios::pushDirectEvent(rec);
}

+ (void)dispatchMotionFinishForId:(int32_t)motionId
                              seq:(int32_t)seq
                         finished:(BOOL)finished
                            value:(float)value {
  if (motionId <= 0) return;
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = expo::sveltecore::DirectEventKind::MotionFinish;
  rec.tag = motionId;
  rec.i0 = seq;
  rec.i1 = finished ? 1 : 0;
  rec.f[0] = value;
  rec.timestampMs = std::chrono::duration<double, std::milli>(
                        std::chrono::system_clock::now().time_since_epoch())
                        .count();
  expo::sveltecore::ios::pushDirectEvent(rec);
}

+ (void)dispatchGestureEventForTag:(int32_t)tag
                         gestureId:(int32_t)gestureId
                             phase:(int32_t)phase
                        stateFlags:(int32_t)stateFlags
                                tx:(float)tx
                                ty:(float)ty
                                vx:(float)vx
                                vy:(float)vy
                            localX:(float)localX
                            localY:(float)localY
                             scale:(float)scale
                              absY:(float)absY {
  expo::sveltecore::DirectEventRecord rec{};
  rec.kind = (phase == 2) ? expo::sveltecore::DirectEventKind::GestureUpdate
                          : expo::sveltecore::DirectEventKind::GestureEvent;
  rec.tag = tag;
  rec.i0 = gestureId;
  rec.i1 = phase;
  rec.i2 = stateFlags;
  rec.f[0] = tx;
  rec.f[1] = ty;
  rec.f[2] = vx;
  rec.f[3] = vy;
  rec.f[4] = localX;
  rec.f[5] = localY;
  rec.f[6] = scale;
  rec.f[7] = absY;
  expo::sveltecore::ios::pushDirectEvent(rec);
}

+ (CGSize)measureSingleTextForTesting:(NSString *)text
                           fontSizePt:(float)fontSizePt
                               weight:(int32_t)weight
                               italic:(BOOL)italic
                           fontFamily:(nullable NSString *)fontFamily
                         lineHeightPt:(float)lineHeightPt
                             maxLines:(int32_t)maxLines
                              widthPt:(float)widthPt
                            widthMode:(int32_t)widthMode
                                scale:(float)scale
                            fontScale:(float)fontScale
                                  rtl:(BOOL)rtl {
  expo::sveltecore::ParagraphSpec spec;
  spec.maxLines = maxLines;
  expo::sveltecore::TextFragmentSpec frag;
  frag.text = std::string(text.UTF8String ?: "");
  frag.fontSizeDp = fontSizePt;
  frag.fontWeight = weight;
  frag.italic = italic ? true : false;
  if (fontFamily != nil) {
    frag.fontFamily = std::string(fontFamily.UTF8String ?: "");
  }
  frag.lineHeightDp = lineHeightPt;
  spec.fragments.push_back(std::move(frag));

  expo::sveltecore::MeasureMode wm = expo::sveltecore::MeasureMode::Undefined;
  if (widthMode == 1) wm = expo::sveltecore::MeasureMode::Exactly;
  else if (widthMode == 2) wm = expo::sveltecore::MeasureMode::AtMost;

  auto st = expo::sveltecore::ios::sharedState();
  st->measurer.beginBatch();
  const auto res = st->measurer.measureText(
      spec, widthPt, wm, 0.f, expo::sveltecore::MeasureMode::Undefined, scale, fontScale, rtl ? true : false);
  {
    std::lock_guard<std::mutex> lock(st->coreMutex);
    st->measurer.clearPreparedBatch();
  }
  return CGSizeMake(res.widthDp, res.heightDp);
}

@end
