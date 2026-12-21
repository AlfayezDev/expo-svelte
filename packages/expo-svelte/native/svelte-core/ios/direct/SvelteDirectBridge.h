#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

// Pure Objective-C umbrella-safe bridge between Swift (`SvelteDirectModule`, `DirectMountingManager`)
// and Objective-C++ (`DirectEngineJsi.mm`, `IosHostMeasurer.mm`).
// ZERO C++, JSI, Yoga, Fabric, or Folly headers may ever be imported here.

#ifndef SVELTE_DIRECT_EXPORT
#define SVELTE_DIRECT_EXPORT __attribute__((visibility("default")))
#endif

/// Immutable prepared CoreText layout object built once on the JS thread during Yoga measurement
/// and passed directly to UIKit `DirectTextView` via Record 22 (`preparedObjects`) for measure == draw parity.
SVELTE_DIRECT_EXPORT
@interface SveltePreparedText : NSObject

@property(nonatomic, readonly, strong) NSAttributedString *attributedString;
@property(nonatomic, readonly) CGSize measuredSize;
@property(nonatomic, readonly) CGFloat constraintWidth;
@property(nonatomic, readonly) int32_t maxLines;
@property(nonatomic, readonly) int32_t ellipsize;
@property(nonatomic, readonly) int32_t alignment;
@property(nonatomic, readonly) int32_t textAlignVertical;
@property(nonatomic, readonly) BOOL rtl;
@property(nonatomic, readonly) BOOL truncated;
@property(nonatomic, readonly, copy) NSArray<NSValue *> *fragmentRanges;
@property(nonatomic, readonly, copy) NSArray<NSNumber *> *fragmentTargetTags;
@property(nonatomic, readonly, copy) NSArray<NSNumber *> *fragmentIsLinks;

/// Returns the retained `CTFramesetterRef` (opaque `CFTypeRef`) built during measurement, if present.
- (nullable CFTypeRef)framesetterRef CF_RETURNS_NOT_RETAINED;

/// Returns the retained `CTFrameRef` (opaque `CFTypeRef`) built during measurement, if present.
- (nullable CFTypeRef)frameRef CF_RETURNS_NOT_RETAINED;

@end

typedef void (^SvelteDirectTransactionHandler)(
    int32_t surfaceId,
    const int32_t *ops,
    NSUInteger opCount,
    NSArray<NSString *> *strings,
    NSArray<id> *preparedObjects);

typedef NSArray<NSNumber *> * _Nonnull (^SvelteDirectDrainReclaimedHandler)(void);
typedef void (^SvelteDirectWakeHandler)(void);
typedef void (^SvelteDirectBatchHandler)(
    const int32_t *ints,
    NSUInteger intCount,
    const float *floats,
    NSUInteger floatCount);

SVELTE_DIRECT_EXPORT
@interface SvelteDirectBridge : NSObject

/// Installs `globalThis.__svelteDirectEngine` onto the raw `facebook::jsi::Runtime*` obtained
/// inside `ExpoRuntime.withUnsafePointee` on the JS thread.
+ (BOOL)installWithRawRuntime:(void *)rawRuntime
                onTransaction:(SvelteDirectTransactionHandler)onTransaction
             onDrainReclaimed:(SvelteDirectDrainReclaimedHandler)onDrainReclaimed
                       onWake:(SvelteDirectWakeHandler)onWake
                onMotionBatch:(nullable SvelteDirectBatchHandler)onMotionBatch
               onGestureBatch:(nullable SvelteDirectBatchHandler)onGestureBatch;

/// Invalidates the current runtime epoch, detaches all Swift/ObjC callbacks, clears `DirectEventRing`,
/// and flushes transient prepared text handles. Safe to call from any thread on module destroy / HMR reload.
+ (void)invalidate;

/// Returns the monotonic invalidation epoch (useful for reload teardown tests).
+ (uint64_t)currentEpoch;

/// Returns YES if `tag` is in the Direct Engine generational handle range `[0x40020000..0x5FFFFFFE]`.
+ (BOOL)isDirectTag:(int32_t)tag;

/// Leaf-locked (L0 `scrollMutex_`, never blocks on `gCoreMutex`): updates scroll offset in points.
+ (void)updateScrollOffsetForTag:(int32_t)tag xPt:(float)xPt yPt:(float)yPt;

/// Leaf-locked (L0 `scrollMutex_`): batch-updates virtualized list item offsets in points.
+ (void)updateListItemOffsetsWithTags:(const int32_t *)tags
                                  xPt:(const float *)xPt
                                  yPt:(const float *)yPt
                                count:(uint32_t)count;

/// Leaf-locked (L0 `scrollMutex_`): mirrors live UI-thread animated transform into `DirectEngineCore`.
+ (void)setAnimatedTransformForTag:(int32_t)tag
                              txPt:(float)txPt
                              tyPt:(float)tyPt
                            scaleX:(float)scaleX
                            scaleY:(float)scaleY;

/// Leaf-locked (L0 `scrollMutex_`): clears live animated transform override for `tag`.
+ (void)clearAnimatedTransformForTag:(int32_t)tag;

/// Updates the active Dynamic Type content-size category token so `IosHostMeasurer` invalidates stale cache entries.
+ (void)setContentSizeCategoryToken:(int32_t)categoryToken;

// MARK: - Direct Event Ring Pushers (L0 `gEventRingMutex`, emit `onWake` strictly outside lock)

+ (void)dispatchSurfaceConfigForSurfaceId:(int32_t)surfaceId
                                  widthPt:(float)widthPt
                                 heightPt:(float)heightPt
                                    scale:(float)scale
                                fontScale:(float)fontScale
                                      rtl:(BOOL)rtl;

+ (void)dispatchScrollForTag:(int32_t)tag
                        kind:(int32_t)kind
                     offsetX:(float)offsetX
                     offsetY:(float)offsetY
                    contentW:(float)contentW
                    contentH:(float)contentH
                  containerW:(float)containerW
                  containerH:(float)containerH
                   velocityX:(float)velocityX
                   velocityY:(float)velocityY;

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
                     localY:(const float *)localY;

+ (void)dispatchClickForTag:(int32_t)tag;

+ (void)dispatchInputEventForTag:(int32_t)tag
                            kind:(int32_t)kind
                      eventCount:(int32_t)eventCount
                        selStart:(int32_t)selStart
                          selEnd:(int32_t)selEnd
                            text:(nullable NSString *)text;

+ (void)dispatchInputContentSizeForTag:(int32_t)tag width:(float)width height:(float)height;

+ (void)dispatchInputScrollForTag:(int32_t)tag
                          offsetX:(float)offsetX
                          offsetY:(float)offsetY
                        viewportW:(float)viewportW
                        viewportH:(float)viewportH
                      timestampMs:(double)timestampMs;

+ (void)dispatchSwitchChangeForTag:(int32_t)tag value:(BOOL)value;

+ (void)dispatchImageEventForTag:(int32_t)tag
                            kind:(int32_t)kind
                           width:(float)width
                          height:(float)height
                   stringPayload:(nullable NSString *)stringPayload;

+ (void)dispatchModalEventForTag:(int32_t)tag
                            kind:(int32_t)kind
                           width:(float)width
                          height:(float)height;

+ (void)dispatchAccessibilityActionForTag:(int32_t)tag actionName:(NSString *)actionName;

+ (void)dispatchNavEventForTag:(int32_t)tag
                          kind:(int32_t)kind
                        intArg:(int32_t)intArg
                            f0:(float)f0
                            f1:(float)f1
                           key:(nullable NSString *)key;

+ (void)dispatchSwipeEventForTag:(int32_t)tag eventCode:(int32_t)eventCode side:(int32_t)side;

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
                      totalCount:(int32_t)totalCount;

+ (void)dispatchMotionFinishForId:(int32_t)motionId
                              seq:(int32_t)seq
                         finished:(BOOL)finished
                            value:(float)value;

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
                              absY:(float)absY;

/// Direct CoreText measurement entry point for unit / XCTest verification.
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
                                  rtl:(BOOL)rtl;

@end

NS_ASSUME_NONNULL_END
