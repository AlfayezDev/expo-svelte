#import "SvelteRulesBridge.h"
#include "DirectEngineJsi.h"

#include "rules/SvelteScreensCore.h"
#include "rules/GestureArenaCore.h"
#include "rules/ListAnchorCore.h"
#include "rules/MotionGraphCore.h"
#include "rules/SwipeRowCore.h"

#include <algorithm>
#include <string_view>
#include <vector>

// MARK: - ListAnchorCore Bridge

@implementation SvelteListAnchorBridge {
  expo::sveltecore::list::AnchorState _state;
  std::vector<expo::sveltecore::list::MountedItem> _scratchMounted;
}

+ (uint64_t)hashItemKey:(nullable NSString *)key {
  if (key == nil || key.length == 0u) return 0ULL;
  const char *utf8 = key.UTF8String;
  if (utf8 == nullptr) return 0ULL;
  return expo::sveltecore::list::hashItemKey(std::string_view(utf8));
}

- (int32_t)totalCount { return _state.totalCount; }
- (void)setTotalCount:(int32_t)v { _state.totalCount = v; }

- (float)estimatedItem { return _state.estimatedItem; }
- (void)setEstimatedItem:(float)v { _state.estimatedItem = v; }

- (float)padStart { return _state.padStart; }
- (void)setPadStart:(float)v { _state.padStart = v; }

- (float)padEnd { return _state.padEnd; }
- (void)setPadEnd:(float)v { _state.padEnd = v; }

- (float)keyboardInset { return _state.keyboardInset; }
- (void)setKeyboardInset:(float)v { _state.keyboardInset = v; }

- (int32_t)overscan { return _state.overscan; }
- (void)setOverscan:(int32_t)v { _state.overscan = v; }

- (BOOL)alignToEnd { return _state.alignToEnd ? YES : NO; }
- (void)setAlignToEnd:(BOOL)v { _state.alignToEnd = (v != NO); }

- (int32_t)pendingJumpIndex { return _state.pendingJumpIndex; }
- (void)setPendingJumpIndex:(int32_t)v { _state.pendingJumpIndex = v; }

- (float)pendingJumpAlign { return _state.pendingJumpAlign; }
- (void)setPendingJumpAlign:(float)v { _state.pendingJumpAlign = v; }

- (BOOL)pinnedToEnd { return _state.pinnedToEnd ? YES : NO; }
- (void)setPinnedToEnd:(BOOL)v { _state.pinnedToEnd = (v != NO); }
- (float)lastScrollOffset { return _state.lastScrollOffset; }

- (void)updatePadStart:(float)nextPadStart {
  _state.updatePadStart(nextPadStart);
}

- (void)resetForEmpty {
  _state.resetForEmpty();
}

- (void)clearCaches {
  _state.clearCaches();
}

- (SvelteListLayoutSummary)layoutWithViewport:(float)viewport
                                 mountedItems:(const SvelteMountedListItem *)mounted
                                 mountedCount:(int32_t)mountedCount
                                  scrollDelta:(float)scrollDelta
                               velocityPtPerS:(float)velocityPtPerS
                                    outPlaced:(SveltePlacedListItem *)outPlaced
                                 outPlacedCap:(int32_t)outPlacedCap {
  const int32_t safeCount = std::max<int32_t>(0, mountedCount);
  _scratchMounted.resize(static_cast<size_t>(safeCount));
  for (int32_t i = 0; i < safeCount; ++i) {
    _scratchMounted[static_cast<size_t>(i)] = {
        mounted[i].slotIndex,
        mounted[i].role,
        mounted[i].itemIndex,
        mounted[i].keyHash,
        mounted[i].size,
    };
  }
  const auto res = _state.layout(
      viewport,
      _scratchMounted.empty() ? nullptr : _scratchMounted.data(),
      safeCount,
      scrollDelta,
      velocityPtPerS,
      /*scaleForTolerance=*/1.0f);

  const int32_t copyCount = std::min<int32_t>(res.placedCount, std::max<int32_t>(0, outPlacedCap));
  for (int32_t i = 0; i < copyCount; ++i) {
    outPlaced[i].slotIndex = res.placed[i].slotIndex;
    outPlaced[i].start = res.placed[i].start;
    outPlaced[i].end = res.placed[i].end;
  }

  SvelteListLayoutSummary summary{};
  summary.placedCount = copyCount;
  summary.scrollOffset = res.scrollOffset;
  summary.contentExtent = res.contentExtent;
  summary.firstVisibleIndex = res.firstVisibleIndex;
  summary.lastVisibleIndex = res.lastVisibleIndex;
  summary.reqStart = res.reqStart;
  summary.reqEnd = res.reqEnd;
  summary.isAtEnd = res.isAtEnd ? YES : NO;
  summary.edgeClamp = res.edgeClamp;
  summary.consumedDelta = res.consumedDelta;
  return summary;
}

@end

// MARK: - SwipeRowCore Bridge

@implementation SvelteSwipeRowBridge

+ (int32_t)shouldInterceptDx:(float)dx
                          dy:(float)dy
                   touchSlop:(float)touchSlop
                failVertical:(float)failVertical
                failOpposite:(float)failOpposite
                     enabled:(BOOL)enabled
                        mode:(int32_t)mode
                   leftWidth:(float)leftWidth
                  rightWidth:(float)rightWidth
                 latchedSide:(int32_t)latchedSide
                     pullDir:(int32_t)pullDir {
  return expo::sveltecore::swipe::shouldIntercept(
      dx, dy, touchSlop, failVertical, failOpposite, enabled != NO, mode, leftWidth, rightWidth, latchedSide, pullDir);
}

+ (float)dragOffsetStart:(float)start
                      dx:(float)dx
                    mode:(int32_t)mode
               leftWidth:(float)leftWidth
              rightWidth:(float)rightWidth
                 maxDrag:(float)maxDrag
                 pullDir:(int32_t)pullDir
               linearEnd:(float)linearEnd
                 maxPull:(float)maxPull {
  return expo::sveltecore::swipe::dragOffset(
      start, dx, mode, leftWidth, rightWidth, maxDrag, pullDir, linearEnd, maxPull, 1.0f);
}

+ (int32_t)updateArmStateOffset:(float)offset
                      prevArmed:(int32_t)prevArmed
                           mode:(int32_t)mode
                      leftWidth:(float)leftWidth
                     rightWidth:(float)rightWidth
                            arm:(float)arm
                     hysteresis:(float)hysteresis
                        pullDir:(int32_t)pullDir
                        pullArm:(float)pullArm
                     pullDisarm:(float)pullDisarm {
  return expo::sveltecore::swipe::updateArmState(
      offset, prevArmed, mode, leftWidth, rightWidth, arm, hysteresis, pullDir, pullArm, pullDisarm);
}

+ (SvelteSwipeReleaseOutcome)resolveReleaseOffset:(float)offset
                                   velocityPtPerS:(float)velocityPtPerS
                                             mode:(int32_t)mode
                                        leftWidth:(float)leftWidth
                                       rightWidth:(float)rightWidth
                                        armedSide:(int32_t)armedSide
                                          pullDir:(int32_t)pullDir
                                        cancelled:(BOOL)cancelled {
  const auto r = expo::sveltecore::swipe::resolveRelease(
      offset, velocityPtPerS, 1.0f, mode, leftWidth, rightWidth, armedSide, pullDir, cancelled != NO);
  return {r.target, r.nextLatchedSide, r.actionSide};
}

+ (SvelteSwipeSpringStep)stepSpringPos:(float)pos
                                   vel:(float)vel
                                target:(float)target
                                 dtSec:(float)dtSec
                             stiffness:(float)stiffness
                               damping:(float)damping {
  const auto s = expo::sveltecore::swipe::stepSpring(pos, vel, target, dtSec, stiffness, damping);
  return {s.pos, s.vel, s.settled ? YES : NO};
}

+ (SveltePullBadgeVisual)pullBadgeVisualOffset:(float)offset
                                       pullDir:(int32_t)pullDir
                                       pullArm:(float)pullArm
                                       maxPull:(float)maxPull
                                  reduceMotion:(BOOL)reduceMotion
                                 armedPopScale:(float)armedPopScale {
  const auto v = expo::sveltecore::swipe::pullBadgeVisual(
      offset, pullDir, pullArm, maxPull, 1.0f, reduceMotion != NO, armedPopScale);
  return {v.opacity, v.scale, v.nudge, v.rotationDeg};
}

+ (float)trayAlphaAbsOffset:(float)absOffset trayWidth:(float)trayWidth {
  return expo::sveltecore::swipe::trayAlpha(absOffset, trayWidth);
}

+ (float)stepPopScaleCurrent:(float)current dtSec:(float)dtSec {
  return expo::sveltecore::swipe::stepPopScale(current, dtSec);
}

@end

// MARK: - MotionGraphCore Bridge

@implementation SvelteMotionGraphBridge {
  expo::sveltecore::motion::GraphState _graph;
  std::vector<SvelteMotionPropWrite> _scratchWrites;
  float _lastKbHeightPt;
  float _lastKbProgress;
}

- (int32_t)activeAnimCount {
  return _graph.runnableWorkCount();
}

- (BOOL)hasKeyboardLinks {
  return _graph.keyboardLinkCount > 0 ? YES : NO;
}

- (BOOL)hasFlipArms {
  return _graph.flipArmCount > 0 ? YES : NO;
}

- (void)applyBatchInts:(const int32_t *)ints
              intCount:(int32_t)intCount
                floats:(nullable const float *)floats
            floatCount:(int32_t)floatCount
         effectHandler:(SvelteMotionBatchEffectHandler)handler {
  if (ints == nullptr || intCount <= 0) return;
  const auto fx = _graph.applyBatch(
      ints,
      static_cast<uint32_t>(intCount),
      floats,
      static_cast<uint32_t>(std::max<int32_t>(0, floatCount)),
      _lastKbHeightPt,
      _lastKbProgress);
  expo::sveltecore::ios::directCoreSingleton().publishMotionTelemetry(_graph.telemetry());
  if (handler == nil) return;
  SvelteMotionScrollLink links[expo::sveltecore::motion::kMaxScrollLinks]{};
  const int32_t linkCnt = std::min<int32_t>(fx.addedScrollCount, expo::sveltecore::motion::kMaxScrollLinks);
  for (int32_t i = 0; i < linkCnt; ++i) {
    links[i].scrollTag = fx.addedScrollLinks[i].scrollTag;
    links[i].valueId = fx.addedScrollLinks[i].valueId;
    links[i].axis = fx.addedScrollLinks[i].axis;
    links[i].clampMax = fx.addedScrollLinks[i].clamp ? YES : NO;
    links[i].maxDp = fx.addedScrollLinks[i].maxDp;
  }
  handler(
      fx.needsEval ? YES : NO,
      fx.removedScrollValues,
      fx.removedScrollValueCount,
      fx.unboundTags,
      fx.unboundTagCount,
      links,
      linkCnt,
      fx.keyboardLinksChanged ? YES : NO);
}

- (BOOL)stepWithDtSec:(float)dtSec {
  const bool moved = _graph.step(dtSec);
  expo::sveltecore::ios::directCoreSingleton().publishMotionTelemetry(_graph.telemetry());
  return moved ? YES : NO;
}

- (void)evaluateGraph {
  _graph.evaluateGraph();
}

- (BOOL)setValue:(float)value forNodeId:(int32_t)nodeId {
  return _graph.setValueIfLive(nodeId, value) ? YES : NO;
}

- (float)valueForNodeId:(int32_t)nodeId {
  return _graph.readValue(nodeId);
}

- (void)updateKeyboardHeight:(float)heightPt progress:(float)progress {
  _lastKbHeightPt = heightPt;
  _lastKbProgress = progress;
  bool any = false;
  for (int32_t i = 0; i < _graph.keyboardLinkCount; ++i) {
    const auto &lnk = _graph.keyboardLinks[i];
    if (lnk.heightId > 0 && _graph.setValueIfLive(lnk.heightId, heightPt)) any = true;
    if (lnk.progressId > 0 && _graph.setValueIfLive(lnk.progressId, progress)) any = true;
  }
  if (any) _graph.evaluateGraph();
}

- (void)unbindTag:(int32_t)tag {
  _graph.unbindTag(tag);
}

- (void)releaseOwnedByTag:(int32_t)tag {
  (void)_graph.releaseOwnedByTag(tag);
}

- (BOOL)setTagVisibility:(int32_t)tag visibility:(int32_t)visibility {
  const uint8_t vis = static_cast<uint8_t>(visibility < 0 ? 0 : (visibility > 3 ? 3 : visibility));
  const bool runnable = _graph.setTagVisibility(tag, vis);
  expo::sveltecore::ios::directCoreSingleton().publishMotionTelemetry(_graph.telemetry());
  return runnable ? YES : NO;
}

- (void)clear {
  _graph.clear();
  expo::sveltecore::ios::directCoreSingleton().publishMotionTelemetry(_graph.telemetry());
}

- (BOOL)onLayoutChangedForTag:(int32_t)tag
                         oldL:(float)oldL
                         oldT:(float)oldT
                         oldW:(float)oldW
                         oldH:(float)oldH
                         newL:(float)newL
                         newT:(float)newT
                         newW:(float)newW
                         newH:(float)newH
                        curTx:(float)curTx
                        curTy:(float)curTy
                        curSx:(float)curSx
                        curSy:(float)curSy {
  return _graph.onLayoutChanged(tag, oldL, oldT, oldW, oldH, newL, newT, newW, newH, curTx, curTy, curSx, curSy, 1.0f) ? YES : NO;
}

- (void)fillWritesForTag:(int32_t)tag {
  _scratchWrites.clear();
  for (int32_t bi = 0; bi < _graph.bindingCount; ++bi) {
    const auto &b = _graph.bindings[bi];
    if (!b.active || b.targetTag != tag) continue;
    SvelteMotionPropWrite w{};
    w.targetTag = tag;
    w.propCode = b.propCode;
    w.isColor = expo::sveltecore::motion::isColorProp(b.propCode) ? YES : NO;
    if (w.isColor) {
      w.colorArgb = _graph.evaluateBindingColor(b);
    } else {
      w.floatValue = _graph.evaluateBindingFloat(b);
    }
    _scratchWrites.push_back(w);
  }
  expo::sveltecore::motion::TrackSample ts{};
  _graph.evaluateTagTracks(tag, ts);
  if ((ts.writtenMask & expo::sveltecore::motion::kTrackOpacity) != 0) {
    _scratchWrites.push_back({tag, expo::sveltecore::motion::kPropOpacity, NO, ts.opacity, 0});
  }
  if ((ts.writtenMask & expo::sveltecore::motion::kTrackTransform) != 0) {
    _scratchWrites.push_back({tag, expo::sveltecore::motion::kPropTx, NO, ts.txDp, 0});
    _scratchWrites.push_back({tag, expo::sveltecore::motion::kPropTy, NO, ts.tyDp, 0});
    _scratchWrites.push_back({tag, expo::sveltecore::motion::kPropSx, NO, ts.sx, 0});
    _scratchWrites.push_back({tag, expo::sveltecore::motion::kPropSy, NO, ts.sy, 0});
    _scratchWrites.push_back({tag, expo::sveltecore::motion::kPropRot, NO, ts.rotDeg, 0});
  }
  if ((ts.writtenMask & expo::sveltecore::motion::kTrackBg) != 0) {
    _scratchWrites.push_back({tag, expo::sveltecore::motion::kPropBgColor, YES, 0.f, ts.bg});
  }
  if ((ts.writtenMask & expo::sveltecore::motion::kTrackRadius) != 0) {
    _scratchWrites.push_back({tag, expo::sveltecore::motion::kPropBorderRadius, NO, ts.radiusDp, 0});
  }
  if ((ts.writtenMask & expo::sveltecore::motion::kTrackBorderColor) != 0) {
    _scratchWrites.push_back({tag, expo::sveltecore::motion::kPropBorderColor, YES, 0.f, ts.borderColor});
  }
}

- (BOOL)hasTargetBindingsForTag:(int32_t)tag {
  for (int32_t bi = 0; bi < _graph.bindingCount; ++bi) {
    const auto &b = _graph.bindings[bi];
    if (b.active && b.targetTag == tag) return YES;
  }
  for (int32_t ti = 0; ti < _graph.trackCount; ++ti) {
    const auto &t = _graph.tracks[ti];
    if (t.active && t.targetTag == tag) return YES;
  }
  if (_graph.hasTextBindingsForTag(tag)) return YES;
  return NO;
}

- (void)collectWritesForTag:(int32_t)tag
                 usingBlock:(void (^)(const SvelteMotionPropWrite *writes, int32_t count))block {
  if (block == nil) return;
  [self fillWritesForTag:tag];
  if (!_scratchWrites.empty()) {
    block(_scratchWrites.data(), static_cast<int32_t>(_scratchWrites.size()));
  }
}

- (void)drainRestoredTagsUsingBlock:(void (^)(int32_t tag))block {
  const int32_t n = _graph.collectRestoredTags();
  if (block == nil) return;
  for (int32_t i = 0; i < n; ++i) {
    block(_graph.restoredTags[i]);
  }
}

- (void)drainDirtyTargetsUsingBlock:(void (^)(int32_t tag, const SvelteMotionPropWrite *writes, int32_t count))block {
  if (block == nil) {
    (void)_graph.collectDirtyTags();
    return;
  }
  const int32_t nTags = _graph.collectDirtyTags();
  for (int32_t ti = 0; ti < nTags; ++ti) {
    const int32_t tag = _graph.dirtyTags[ti];
    [self fillWritesForTag:tag];
    if (!_scratchWrites.empty()) {
      block(tag, _scratchWrites.data(), static_cast<int32_t>(_scratchWrites.size()));
    }
  }
}

- (void)drainDirtyTextWritesUsingBlock:(void (^)(int32_t tag, const char *utf8, int32_t length))block {
  expo::sveltecore::motion::DirtyTextWrite buf[64]{};
  const int32_t n = _graph.collectDirtyTextWrites(buf, 64);
  if (block == nil) return;
  for (int32_t i = 0; i < n; ++i) {
    block(buf[i].targetTag, buf[i].utf8, static_cast<int32_t>(buf[i].len));
  }
}

- (void)collectTextWritesForTag:(int32_t)tag
                     usingBlock:(void (^)(const char *utf8, int32_t length))block {
  if (block == nil) return;
  expo::sveltecore::motion::DirtyTextWrite w{};
  const int32_t n = _graph.collectTagTextWrites(tag, &w, 1);
  if (n > 0) {
    block(w.utf8, static_cast<int32_t>(w.len));
  }
}

- (void)drainFinishesUsingBlock:(void (^)(SvelteMotionFinish finish))block {
  const int32_t n = _graph.finishCount;
  _graph.finishCount = 0;
  if (block == nil) return;
  for (int32_t i = 0; i < n; ++i) {
    const auto &e = _graph.finishes[i];
    SvelteMotionFinish f{e.id, e.seq, e.finished ? YES : NO, e.value};
    block(f);
  }
}

@end

// MARK: - GestureArenaCore Bridge

@implementation SvelteGestureArenaBridge {
  expo::sveltecore::gesture::SpecStore _store;
}

- (BOOL)applyBatchInts:(const int32_t *)ints
              intCount:(int32_t)intCount
                floats:(nullable const float *)floats
            floatCount:(int32_t)floatCount {
  if (ints == nullptr || intCount <= 0) return NO;
  return _store.applyBatch(
             ints, static_cast<uint32_t>(intCount), floats, static_cast<uint32_t>(std::max<int32_t>(0, floatCount)))
      ? YES
      : NO;
}

- (BOOL)detachTag:(int32_t)tag {
  return _store.detachTag(tag) ? YES : NO;
}

- (void)clear {
  _store.clear();
}

- (void)forEachSpecForTag:(int32_t)tag usingBlock:(void (^)(SvelteGestureSpecSnapshot spec))block {
  if (block == nil) return;
  for (int32_t i = 0; i < _store.specCount; ++i) {
    const auto &s = _store.specs[i];
    if (!s.active || s.tag != tag) continue;
    SvelteGestureSpecSnapshot snap{
        s.gestureId, s.tag, s.type, s.flags, s.maxPointers,
        s.minDistDp, s.edgeZoneDp,
        s.driveTxId, s.driveTxMode, s.txScale, s.txMin, s.txMax,
        s.driveTyId, s.driveTyMode, s.tyScale, s.tyMin, s.tyMax,
        s.rubberLinearEndDp, s.rubberFactor,
        s.armMotionId, s.armThreshold, s.disarmThreshold,
        s.numberOfTaps, s.durationMs, s.maxDistDp,
        s.pinchScaleId, s.pinchFocalXId, s.pinchFocalYId, s.pinchMinScale, s.pinchMaxScale,
    };
    block(snap);
  }
}

- (BOOL)canBeginPanForGestureId:(int32_t)gestureId
                   pointerCount:(int32_t)pointerCount
                        localXPt:(float)localXPt
                    viewWidthPt:(float)viewWidthPt
                    scrollAtTop:(BOOL)scrollAtTop {
  const auto *spec = _store.findById(gestureId);
  if (spec == nullptr) return NO;
  return expo::sveltecore::gesture::canBeginPan(*spec, pointerCount, localXPt, viewWidthPt, scrollAtTop != NO) ? YES : NO;
}

- (int32_t)evaluatePanMoveForGestureId:(int32_t)gestureId dxPt:(float)dxPt dyPt:(float)dyPt {
  const auto *spec = _store.findById(gestureId);
  if (spec == nullptr) return expo::sveltecore::gesture::kPanFail;
  return expo::sveltecore::gesture::evaluatePanMove(*spec, dxPt, dyPt);
}

+ (float)mapPanDriveStart:(float)startValue
                  deltaPt:(float)deltaPt
                     mode:(int32_t)mode
                    scale:(float)scale
                   minVal:(float)minVal
                   maxVal:(float)maxVal
          rubberLinearEnd:(float)rubberLinearEnd
             rubberFactor:(float)rubberFactor {
  return expo::sveltecore::gesture::mapPanDrive(
      startValue, deltaPt, mode, scale, minVal, maxVal, rubberLinearEnd, rubberFactor);
}

+ (int32_t)updateArmHysteresisValue:(float)value
                          prevArmed:(int32_t)prevArmed
                          armThresh:(float)armThresh
                       disarmThresh:(float)disarmThresh {
  return expo::sveltecore::gesture::updateArmHysteresis(value, prevArmed, armThresh, disarmThresh);
}

+ (BOOL)isValidTapDx:(float)dxPt
                  dy:(float)dyPt
           elapsedMs:(int64_t)elapsedMs
           maxDistPt:(float)maxDistPt
       maxDurationMs:(int32_t)maxDurationMs {
  return expo::sveltecore::gesture::isValidTap(dxPt, dyPt, elapsedMs, maxDistPt, maxDurationMs) ? YES : NO;
}

+ (BOOL)isValidDoubleTapFirstUpMs:(int64_t)firstUpMs
                     secondDownMs:(int64_t)secondDownMs
                             dxPt:(float)dxPt
                             dyPt:(float)dyPt {
  return expo::sveltecore::gesture::isValidDoubleTap(firstUpMs, secondDownMs, dxPt, dyPt) ? YES : NO;
}

+ (float)clampPinchStartScale:(float)startScale
                    spanRatio:(float)spanRatio
                     minScale:(float)minScale
                     maxScale:(float)maxScale {
  return expo::sveltecore::gesture::clampPinchScale(startScale, spanRatio, minScale, maxScale);
}

@end

// MARK: - SvelteScreensCore Planner Bridge

@implementation SvelteNavPlannerBridge

+ (SvelteStackStep)planStackCurrent:(NSArray<NSNumber *> *)current
                            desired:(NSArray<NSNumber *> *)desired
                          outStaged:(NSMutableArray<NSNumber *> *)outStaged {
  std::vector<int> cur;
  cur.reserve(current.count);
  for (NSNumber *n in current) cur.push_back(n.intValue);
  std::vector<int> des;
  des.reserve(desired.count);
  for (NSNumber *n in desired) des.push_back(n.intValue);

  const auto plan = svelte::planStack(cur, des);
  [outStaged removeAllObjects];
  for (int id : plan.staged) [outStaged addObject:@(id)];

  switch (plan.step) {
    case svelte::StackStep::Replace: return SvelteStackStepReplace;
    case svelte::StackStep::Push: return SvelteStackStepPush;
    case svelte::StackStep::Pop: return SvelteStackStepPop;
    case svelte::StackStep::None:
    default: return SvelteStackStepNone;
  }
}

+ (double)detentHeightForFraction:(double)fraction
                        available:(double)available
                          maximum:(double)maximum
                          content:(double)content {
  return svelte::detentHeight(fraction, available, maximum, content);
}

@end
