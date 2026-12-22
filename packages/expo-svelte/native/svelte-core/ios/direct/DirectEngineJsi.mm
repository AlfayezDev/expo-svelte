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

namespace jsi = facebook::jsi;
using expo::sveltecore::jsi_bridge::buildDirectPayloadJsi;
using expo::sveltecore::jsi_bridge::eventNameForKind;
using expo::sveltecore::jsi_bridge::readStringArray;
using expo::sveltecore::jsi_bridge::readWordArray;
using expo::sveltecore::jsi_bridge::tryBorrowInt32Slice;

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

class IosDirectEngineHostObject final : public jsi::HostObject {
 public:
  IosDirectEngineHostObject(std::shared_ptr<DirectEngineState> state, uint64_t boundEpoch)
      : state_(std::move(state)), boundEpoch_(boundEpoch) {}

  jsi::Value get(jsi::Runtime &rt, const jsi::PropNameID &name) override {
    const std::string prop = name.utf8(rt);

    if (prop == "loadStyleAtomPool") {
      return jsi::Function::createFromHostFunction(
          rt, name, 5,
          [st = state_, ep = boundEpoch_](
              jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (st->epoch.load(std::memory_order_acquire) != ep) {
              return jsi::Value(static_cast<int>(CoreStatus::SurfaceNotFound));
            }
            if (count < 5) return jsi::Value(static_cast<int>(CoreStatus::TruncatedCommand));
            try {
              std::vector<int32_t> ops;
              std::vector<uint32_t> offsets, lengths, metas;
              std::vector<std::string> strings;
              if (!readWordArray(runtime, args[0], ops) ||
                  !readWordArray(runtime, args[1], offsets) ||
                  !readWordArray(runtime, args[2], lengths) ||
                  !readWordArray(runtime, args[3], metas) ||
                  !readStringArray(runtime, args[4], strings)) {
                return jsi::Value(static_cast<int>(CoreStatus::TruncatedCommand));
              }
              if (offsets.size() != lengths.size() || offsets.size() != metas.size()) {
                return jsi::Value(static_cast<int>(CoreStatus::TruncatedCommand));
              }
              CoreStatus status;
              {
                std::lock_guard<std::mutex> lock(st->coreMutex);
                status = st->core.atomPool().load(
                    ops.data(), static_cast<uint32_t>(ops.size()),
                    offsets.data(), lengths.data(), metas.data(),
                    static_cast<uint32_t>(offsets.size()),
                    strings.data(), static_cast<uint32_t>(strings.size()));
              }
              return jsi::Value(static_cast<int>(status));
            } catch (const std::exception &) {
              return jsi::Value(static_cast<int>(CoreStatus::LayoutException));
            }
          });
    }

    if (prop == "submitBatch") {
      return jsi::Function::createFromHostFunction(
          rt, name, 2,
          [this](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            auto makeErr = [&](CoreStatus code) {
              auto obj = jsi::Object(runtime);
              obj.setProperty(runtime, "status", static_cast<int>(code));
              return obj;
            };
            if (state_->epoch.load(std::memory_order_acquire) != boundEpoch_) {
              return makeErr(CoreStatus::SurfaceNotFound);
            }
            if (count < 2) return makeErr(CoreStatus::TruncatedCommand);
            try {
              const int32_t *cmdPtr = nullptr;
              uint32_t cmdCount = 0u;
              if (!tryBorrowInt32Slice(runtime, args[0], cmdPtr, cmdCount)) {
                if (!readWordArray(runtime, args[0], scratchCmds_)) {
                  return makeErr(CoreStatus::TruncatedCommand);
                }
                cmdPtr = scratchCmds_.data();
                cmdCount = static_cast<uint32_t>(scratchCmds_.size());
              }
              if (!readStringArray(runtime, args[1], scratchStrings_)) {
                return makeErr(CoreStatus::TruncatedCommand);
              }

              scratchOutBatch_.clear();
              CoreStatus status;
              size_t pendingReclaim = 0u;
              NSArray<id> *prepared = nil;
              {
                std::lock_guard<std::mutex> lock(state_->coreMutex);
                state_->measurer.beginBatch();
                status = state_->core.execCommands(
                    cmdPtr, cmdCount,
                    scratchStrings_.data(), static_cast<uint32_t>(scratchStrings_.size()),
                    &scratchOutBatch_);
                pendingReclaim = state_->core.arena().pendingReclaimCount();
                if (status == CoreStatus::Ok && !scratchOutBatch_.ops.empty()) {
                  prepared = state_->measurer.takePreparedBatch(scratchOutBatch_.preparedObjects);
                } else if (state_->measurer.hasPrepared()) {
                  state_->measurer.clearPreparedBatch();
                }
              }

              const auto cbs = snapshotCallbacks(state_);
              if (status == CoreStatus::Ok && !scratchOutBatch_.ops.empty() && cbs.onTransaction != nil) {
                @autoreleasepool {
                  NSMutableArray<NSString *> *nsStrings =
                      [NSMutableArray arrayWithCapacity:scratchOutBatch_.strings.size()];
                  for (const auto &s : scratchOutBatch_.strings) {
                    NSString *ns = [[NSString alloc] initWithBytes:s.data()
                                                            length:s.size()
                                                          encoding:NSUTF8StringEncoding];
                    [nsStrings addObject:(ns ?: @"")];
                  }
                  cbs.onTransaction(
                      scratchOutBatch_.surfaceId,
                      scratchOutBatch_.ops.data(),
                      scratchOutBatch_.ops.size(),
                      nsStrings,
                      prepared ?: @[]);
                }
              }

              // Drain UIKit-confirmed deleted/exited slots only when pending reclaims exist.
              std::vector<uint16_t> reclaimed;
              if (pendingReclaim > 0u && cbs.onDrainReclaimed != nil) {
                std::vector<uint16_t> candidateReclaimed;
                @autoreleasepool {
                  NSArray<NSNumber *> *rawSlots = cbs.onDrainReclaimed();
                  if (rawSlots.count > 0u) {
                    candidateReclaimed.reserve(rawSlots.count);
                    for (NSNumber *num in rawSlots) {
                      const int32_t s = num.intValue;
                      if (s >= 0 && s < static_cast<int32_t>(kMaxSlots)) {
                        candidateReclaimed.push_back(static_cast<uint16_t>(s));
                      }
                    }
                  }
                }
                if (!candidateReclaimed.empty()) {
                  std::lock_guard<std::mutex> lock(state_->coreMutex);
                  state_->core.reclaimSlotsFiltering(
                      candidateReclaimed.data(),
                      static_cast<uint32_t>(candidateReclaimed.size()),
                      reclaimed);
                }
              }

              auto result = jsi::Object(runtime);
              result.setProperty(runtime, "status", static_cast<int>(status));
              result.setProperty(runtime, "opCount", static_cast<int>(scratchOutBatch_.ops.size()));

              if (!reclaimed.empty()) {
                auto recArr = jsi::Array(runtime, reclaimed.size());
                for (size_t i = 0; i < reclaimed.size(); ++i) {
                  recArr.setValueAtIndex(runtime, i, static_cast<int>(reclaimed[i]));
                }
                result.setProperty(runtime, "reclaimedSlots", std::move(recArr));
              }

              if (!scratchOutBatch_.foreignFrames.empty()) {
                auto ffArr = jsi::Array(runtime, scratchOutBatch_.foreignFrames.size());
                for (size_t i = 0; i < scratchOutBatch_.foreignFrames.size(); ++i) {
                  const auto &ff = scratchOutBatch_.foreignFrames[i];
                  auto item = jsi::Object(runtime);
                  item.setProperty(runtime, "slotTag", ff.slotTag);
                  item.setProperty(runtime, "widthPx", ff.widthPx);
                  item.setProperty(runtime, "heightPx", ff.heightPx);
                  item.setProperty(runtime, "widthDp", static_cast<double>(ff.widthDp));
                  item.setProperty(runtime, "heightDp", static_cast<double>(ff.heightDp));
                  ffArr.setValueAtIndex(runtime, i, std::move(item));
                }
                result.setProperty(runtime, "foreignFrames", std::move(ffArr));
              }

              return result;
            } catch (const std::exception &) {
              std::lock_guard<std::mutex> lock(state_->coreMutex);
              state_->measurer.clearPreparedBatch();
              return makeErr(CoreStatus::LayoutException);
            }
          });
    }

    if (prop == "getBoundingClientRect" || prop == "getLayoutFrame") {
      const bool frameOnly = (prop == "getLayoutFrame");
      return jsi::Function::createFromHostFunction(
          rt, name, 2,
          [st = state_, ep = boundEpoch_, frameOnly](
              jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (st->epoch.load(std::memory_order_acquire) != ep) return jsi::Value::null();
            if (count < 1 || !args[0].isNumber()) return jsi::Value::null();
            try {
              const int32_t tag = static_cast<int32_t>(args[0].asNumber());
              LayoutRect r{};
              bool ok = false;
              {
                std::lock_guard<std::mutex> lock(st->coreMutex);
                if (frameOnly) {
                  ok = st->core.getLayoutFrame(tag, r);
                } else {
                  const bool includeTransform = (count >= 2 && args[1].isBool()) ? args[1].getBool() : true;
                  ok = st->core.getBoundingClientRect(tag, includeTransform, r);
                }
              }
              if (!ok) return jsi::Value::null();
              auto obj = jsi::Object(runtime);
              obj.setProperty(runtime, "x", static_cast<double>(r.x));
              obj.setProperty(runtime, "y", static_cast<double>(r.y));
              obj.setProperty(runtime, "width", static_cast<double>(r.width));
              obj.setProperty(runtime, "height", static_cast<double>(r.height));
              return obj;
            } catch (const std::exception &) {
              return jsi::Value::null();
            }
          });
    }

    if (prop == "drainEvents") {
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [this](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
            if (state_->epoch.load(std::memory_order_acquire) != boundEpoch_) {
              return jsi::Array(runtime, 0);
            }
            scratchDrainedEvents_.clear();
            scratchDrainedStrings_.clear();
            {
              std::lock_guard<std::mutex> lock(state_->eventRingMutex);
              state_->eventRing.drain(scratchDrainedEvents_, scratchDrainedStrings_);
            }
            const size_t n = scratchDrainedEvents_.size();
            auto out = jsi::Array(runtime, n);
            for (size_t i = 0; i < n; ++i) {
              const auto &ev = scratchDrainedEvents_[i];
              auto item = jsi::Object(runtime);
              item.setProperty(runtime, "tag", ev.tag);
              item.setProperty(runtime, "name", jsi::String::createFromAscii(runtime, eventNameForKind(ev.kind)));
              item.setProperty(runtime, "payload", buildDirectPayloadJsi(runtime, ev, scratchDrainedStrings_));
              out.setValueAtIndex(runtime, i, std::move(item));
            }
            return out;
          });
    }

    if (prop == "motionBatch" || prop == "gestureBatch") {
      const bool isMotion = (prop == "motionBatch");
      return jsi::Function::createFromHostFunction(
          rt, name, 2,
          [st = state_, ep = boundEpoch_, isMotion](
              jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (st->epoch.load(std::memory_order_acquire) != ep) return jsi::Value(false);
            if (count < 2) return jsi::Value(false);
            const auto cbs = snapshotCallbacks(st);
            SvelteDirectBatchHandler handler = isMotion ? cbs.onMotionBatch : cbs.onGestureBatch;
            if (handler == nil) return jsi::Value(false);
            try {
              std::vector<int32_t> ints;
              std::vector<float> floats;
              if (!readWordArray<int32_t>(runtime, args[0], ints) ||
                  !readWordArray<float>(runtime, args[1], floats)) {
                return jsi::Value(false);
              }
              if (ints.empty()) return jsi::Value(true);
              handler(ints.data(), ints.size(), floats.data(), floats.size());
              return jsi::Value(true);
            } catch (const std::exception &) {
              return jsi::Value(false);
            }
          });
    }

    return jsi::Value::undefined();
  }

 private:
  std::shared_ptr<DirectEngineState> state_;
  uint64_t boundEpoch_ = 0u;
  std::vector<int32_t> scratchCmds_;
  std::vector<std::string> scratchStrings_;
  OutBatch scratchOutBatch_;
  std::vector<DirectEventRecord> scratchDrainedEvents_;
  std::vector<std::string> scratchDrainedStrings_;
};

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
    auto hostObj = std::make_shared<expo::sveltecore::ios::IosDirectEngineHostObject>(st, nextEpoch);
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
  {
    std::lock_guard<std::mutex> lock(st->coreMutex);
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
