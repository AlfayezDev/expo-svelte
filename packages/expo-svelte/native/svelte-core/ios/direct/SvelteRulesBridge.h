#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

// Pure Objective-C umbrella-safe bridge exposing the unified C++20 core rules engines
// (`ListAnchorCore`, `SwipeRowCore`, `MotionGraphCore`, `GestureArenaCore`, `SvelteScreensCore`)
// directly to Swift UIKit views (`DirectListView`, `DirectSwipeRowView`, `DirectMotionHost`,
// `DirectGestureHost`, `DirectStackView`).
// ZERO C++, Yoga, JSI, Fabric, or Folly headers may ever be imported here.

#ifndef SVELTE_DIRECT_EXPORT
#define SVELTE_DIRECT_EXPORT __attribute__((visibility("default")))
#endif

// MARK: - ListAnchorCore Bridge

typedef struct {
  int32_t slotIndex;
  int32_t role;
  int32_t itemIndex;
  uint64_t keyHash;
  float size;
} SvelteMountedListItem;

typedef struct {
  int32_t slotIndex;
  float start;
  float end;
} SveltePlacedListItem;

typedef struct {
  int32_t placedCount;
  float scrollOffset;
  float contentExtent;
  int32_t firstVisibleIndex;
  int32_t lastVisibleIndex;
  int32_t reqStart;
  int32_t reqEnd;
  BOOL isAtEnd;
  int32_t edgeClamp;
  float consumedDelta;
} SvelteListLayoutSummary;

SVELTE_DIRECT_EXPORT
@interface SvelteListAnchorBridge : NSObject

+ (uint64_t)hashItemKey:(nullable NSString *)key;

@property(nonatomic) int32_t totalCount;
@property(nonatomic) float estimatedItem;
@property(nonatomic) float padStart;
@property(nonatomic) float padEnd;
@property(nonatomic) float keyboardInset;
@property(nonatomic) int32_t overscan;
@property(nonatomic) BOOL alignToEnd;
@property(nonatomic) int32_t pendingJumpIndex;
@property(nonatomic) float pendingJumpAlign;
@property(nonatomic) BOOL pinnedToEnd;
@property(nonatomic, readonly) float lastScrollOffset;

- (void)updatePadStart:(float)nextPadStart;
- (void)resetForEmpty;
- (void)clearCaches;

- (SvelteListLayoutSummary)layoutWithViewport:(float)viewport
                                 mountedItems:(const SvelteMountedListItem *)mounted
                                 mountedCount:(int32_t)mountedCount
                                  scrollDelta:(float)scrollDelta
                               velocityPtPerS:(float)velocityPtPerS
                                    outPlaced:(SveltePlacedListItem *)outPlaced
                                 outPlacedCap:(int32_t)outPlacedCap;

@end

// MARK: - SwipeRowCore Bridge

typedef struct {
  float target;
  int32_t nextLatchedSide;
  int32_t actionSide;
} SvelteSwipeReleaseOutcome;

typedef struct {
  float pos;
  float vel;
  BOOL settled;
} SvelteSwipeSpringStep;

typedef struct {
  float opacity;
  float scale;
  float nudge;
  float rotationDeg;
} SveltePullBadgeVisual;

SVELTE_DIRECT_EXPORT
@interface SvelteSwipeRowBridge : NSObject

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
                     pullDir:(int32_t)pullDir;

+ (float)dragOffsetStart:(float)start
                      dx:(float)dx
                    mode:(int32_t)mode
               leftWidth:(float)leftWidth
              rightWidth:(float)rightWidth
                 maxDrag:(float)maxDrag
                 pullDir:(int32_t)pullDir
               linearEnd:(float)linearEnd
                 maxPull:(float)maxPull;

+ (int32_t)updateArmStateOffset:(float)offset
                      prevArmed:(int32_t)prevArmed
                           mode:(int32_t)mode
                      leftWidth:(float)leftWidth
                     rightWidth:(float)rightWidth
                            arm:(float)arm
                     hysteresis:(float)hysteresis
                        pullDir:(int32_t)pullDir
                        pullArm:(float)pullArm
                     pullDisarm:(float)pullDisarm;

+ (SvelteSwipeReleaseOutcome)resolveReleaseOffset:(float)offset
                                   velocityPtPerS:(float)velocityPtPerS
                                             mode:(int32_t)mode
                                        leftWidth:(float)leftWidth
                                       rightWidth:(float)rightWidth
                                        armedSide:(int32_t)armedSide
                                          pullDir:(int32_t)pullDir
                                        cancelled:(BOOL)cancelled;

+ (SvelteSwipeSpringStep)stepSpringPos:(float)pos
                                   vel:(float)vel
                                target:(float)target
                                 dtSec:(float)dtSec
                             stiffness:(float)stiffness
                               damping:(float)damping;

+ (SveltePullBadgeVisual)pullBadgeVisualOffset:(float)offset
                                       pullDir:(int32_t)pullDir
                                       pullArm:(float)pullArm
                                       maxPull:(float)maxPull
                                  reduceMotion:(BOOL)reduceMotion
                                 armedPopScale:(float)armedPopScale;

+ (float)trayAlphaAbsOffset:(float)absOffset trayWidth:(float)trayWidth;
+ (float)stepPopScaleCurrent:(float)current dtSec:(float)dtSec;

@end

// MARK: - MotionGraphCore Bridge

typedef struct {
  int32_t id;
  int32_t seq;
  BOOL finished;
  float value;
} SvelteMotionFinish;

typedef struct {
  int32_t scrollTag;
  int32_t valueId;
  int32_t axis;
  BOOL clampMax;
  float maxDp;
} SvelteMotionScrollLink;

typedef struct {
  int32_t targetTag;
  int32_t propCode;
  BOOL isColor;
  float floatValue;
  int32_t colorArgb;
} SvelteMotionPropWrite;

typedef void (^SvelteMotionBatchEffectHandler)(
    BOOL needsEval,
    const int32_t *releasedIds,
    int32_t releasedCount,
    const int32_t *unboundTags,
    int32_t unboundCount,
    const SvelteMotionScrollLink *scrollLinks,
    int32_t scrollLinkCount,
    BOOL keyboardLinksChanged);

SVELTE_DIRECT_EXPORT
@interface SvelteMotionGraphBridge : NSObject

@property(nonatomic, readonly) int32_t activeAnimCount;
@property(nonatomic, readonly) BOOL hasKeyboardLinks;
@property(nonatomic, readonly) BOOL hasFlipArms;

- (void)applyBatchInts:(const int32_t *)ints
              intCount:(int32_t)intCount
                floats:(nullable const float *)floats
            floatCount:(int32_t)floatCount
         effectHandler:(SvelteMotionBatchEffectHandler)handler;

- (BOOL)stepWithDtSec:(float)dtSec;
- (void)evaluateGraph;
- (BOOL)setValue:(float)value forNodeId:(int32_t)nodeId;
- (float)valueForNodeId:(int32_t)nodeId;
- (void)updateKeyboardHeight:(float)heightPt progress:(float)progress;
- (void)unbindTag:(int32_t)tag;
- (void)releaseOwnedByTag:(int32_t)tag;
- (BOOL)setTagVisibility:(int32_t)tag visibility:(int32_t)visibility;
- (void)clear;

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
                        curSy:(float)curSy;

/// Returns YES if `tag` currently has any active property binding or keyframe track.
- (BOOL)hasTargetBindingsForTag:(int32_t)tag;

/// Evaluates all current bindings and keyframe tracks for `tag` (used to replay pre-created animations on `onViewCreated`).
- (void)collectWritesForTag:(int32_t)tag
                 usingBlock:(void (^)(const SvelteMotionPropWrite *writes, int32_t count))block;

/// Drains tags whose active keyframe tracks finished (`FILL_NONE`) or were cancelled and need base prop restore.
- (void)drainRestoredTagsUsingBlock:(void (^)(int32_t tag))block;

/// Evaluates all dirty target bindings and keyframe tracks and invokes `visitor` once per dirty target tag.
- (void)drainDirtyTargetsUsingBlock:(void (^)(int32_t tag, const SvelteMotionPropWrite *writes, int32_t count))block;

/// Drains all dirty formatted numeric text bindings (`kCmdBindTextFormat`) on the UI thread.
- (void)drainDirtyTextWritesUsingBlock:(void (^)(int32_t tag, const char *utf8, int32_t length))block;

/// Evaluates formatted numeric text bindings for a newly created tag (`onViewCreated` replay).
- (void)collectTextWritesForTag:(int32_t)tag
                     usingBlock:(void (^)(const char *utf8, int32_t length))block;

/// Drains all completed/cancelled animation finish events since the last drain.
- (void)drainFinishesUsingBlock:(void (^)(SvelteMotionFinish finish))block;

@end

// MARK: - GestureArenaCore Bridge

typedef struct {
  int32_t gestureId;
  int32_t tag;
  int32_t type;
  int32_t flags;
  int32_t maxPointers;
  float minDistDp;
  float edgeZoneDp;
  int32_t driveTxId;
  int32_t driveTxMode;
  float txScale;
  float txMin;
  float txMax;
  int32_t driveTyId;
  int32_t driveTyMode;
  float tyScale;
  float tyMin;
  float tyMax;
  float rubberLinearEndDp;
  float rubberFactor;
  int32_t armMotionId;
  float armThreshold;
  float disarmThreshold;
  int32_t numberOfTaps;
  int32_t durationMs;
  float maxDistDp;
  int32_t pinchScaleId;
  int32_t pinchFocalXId;
  int32_t pinchFocalYId;
  float pinchMinScale;
  float pinchMaxScale;
} SvelteGestureSpecSnapshot;

SVELTE_DIRECT_EXPORT
@interface SvelteGestureArenaBridge : NSObject

- (BOOL)applyBatchInts:(const int32_t *)ints
              intCount:(int32_t)intCount
                floats:(nullable const float *)floats
            floatCount:(int32_t)floatCount;

- (BOOL)detachTag:(int32_t)tag;
- (void)clear;

/// Enumerates all active gesture specs currently registered for `tag`.
- (void)forEachSpecForTag:(int32_t)tag usingBlock:(void (^)(SvelteGestureSpecSnapshot spec))block;

- (BOOL)canBeginPanForGestureId:(int32_t)gestureId
                   pointerCount:(int32_t)pointerCount
                        localXPt:(float)localXPt
                    viewWidthPt:(float)viewWidthPt
                    scrollAtTop:(BOOL)scrollAtTop;

- (int32_t)evaluatePanMoveForGestureId:(int32_t)gestureId dxPt:(float)dxPt dyPt:(float)dyPt;

+ (float)mapPanDriveStart:(float)startValue
                  deltaPt:(float)deltaPt
                     mode:(int32_t)mode
                    scale:(float)scale
                   minVal:(float)minVal
                   maxVal:(float)maxVal
          rubberLinearEnd:(float)rubberLinearEnd
             rubberFactor:(float)rubberFactor;

+ (int32_t)updateArmHysteresisValue:(float)value
                          prevArmed:(int32_t)prevArmed
                          armThresh:(float)armThresh
                       disarmThresh:(float)disarmThresh;

+ (BOOL)isValidTapDx:(float)dxPt
                  dy:(float)dyPt
           elapsedMs:(int64_t)elapsedMs
           maxDistPt:(float)maxDistPt
       maxDurationMs:(int32_t)maxDurationMs;

+ (BOOL)isValidDoubleTapFirstUpMs:(int64_t)firstUpMs
                     secondDownMs:(int64_t)secondDownMs
                             dxPt:(float)dxPt
                             dyPt:(float)dyPt;

+ (float)clampPinchStartScale:(float)startScale
                    spanRatio:(float)spanRatio
                     minScale:(float)minScale
                     maxScale:(float)maxScale;

@end

// MARK: - SvelteScreensCore Stack Planner & Detent Bridge

typedef NS_ENUM(int32_t, SvelteStackStep) {
  SvelteStackStepNone = 0,
  SvelteStackStepReplace = 1,
  SvelteStackStepPush = 2,
  SvelteStackStepPop = 3,
};

SVELTE_DIRECT_EXPORT
@interface SvelteNavPlannerBridge : NSObject

+ (SvelteStackStep)planStackCurrent:(NSArray<NSNumber *> *)current
                            desired:(NSArray<NSNumber *> *)desired
                          outStaged:(NSMutableArray<NSNumber *> *)outStaged;

+ (double)detentHeightForFraction:(double)fraction
                        available:(double)available
                          maximum:(double)maximum
                          content:(double)content;

@end

NS_ASSUME_NONNULL_END
