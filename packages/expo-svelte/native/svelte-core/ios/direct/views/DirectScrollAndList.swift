import QuartzCore
import UIKit

/// Direct Engine scroll view (`Kind::kScroll`), named `SvelteEngineScrollView` for QA parity.
/// `contentInsetAdjustmentBehavior = .never` (layout owns insets explicitly) except under a header, and
/// `suppressScrollDelegateDepth` is depth-counted so nested contentSize/prepend adjustments
/// do not fire re-entrant `scrollViewDidScroll`.
@objc(SvelteEngineScrollView)
public class DirectScrollView: UIScrollView, DirectNodeView, UIScrollViewDelegate {
  public let directState: DirectNodeState
  public var onScrollDidChange: ((CGFloat, CGFloat) -> Void)?

  private(set) var horizontal = false
  private var scrollThrottleMs: Double = 0
  private var lastScrollEmitMs: Double = 0
  private var snapInterval: CGFloat = 0
  private var snapAlignment: Int32 = 0
  private var disableIntervalMomentum = false
  private var snapOffsets: [CGFloat]? = nil
  private var suppressScrollDelegateDepth = 0
  private var appliedInitialOffset = false

  /// The screen whose large or translucent header the content rests under.
  private(set) weak var headerScreen: UIView?
  /// Where a large title in this view ends while the page is at its top.
  internal var titleBottom: CGFloat { 0 }
  /// How far the content rests below the top edge: the tallest bar seen since it was last at rest.
  private var headerInset: CGFloat = 0
  private var settledInset: CGFloat = 0
  private var settledWidth: CGFloat = 0
  /// While the device turns, the page keeps its distance to the bar, which gets another height.
  internal var isTurning = false {
    didSet {
      guard isTurning && headerScreen != nil && settledInset >= 0 else { return }
      headerInset = settledInset
      offsetY = scrollOffset.y
    }
  }
  private var offsetY: CGFloat = 0
  private var titleBackground: UIView?

  /// JavaScript's offset: 0 at rest, under a header too, and the same whatever the height of the bar.
  internal var scrollOffset: CGPoint { CGPoint(x: bounds.origin.x, y: bounds.origin.y + headerInset) }

  public init(tag: Int32, kind: DirectKind = .scroll) {
    self.directState = DirectNodeState(tag: tag, kind: kind)
    super.init(frame: .zero)
    contentInsetAdjustmentBehavior = .never
    delaysContentTouches = false
    delegate = self
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      topEdgeEffect.isHidden = true
      bottomEdgeEffect.isHidden = true
      leftEdgeEffect.isHidden = true
      rightEdgeEffect.isHidden = true
    }
    #endif
  }

  required init?(coder: NSCoder) {
    fatalError("DirectScrollView does not support NSCoder")
  }

  public var isScrollDelegateSuppressed: Bool {
    suppressScrollDelegateDepth > 0
  }

  public func withSuppressedScrollDelegate(_ body: () -> Void) {
    suppressScrollDelegateDepth += 1
    defer { suppressScrollDelegateDepth = max(0, suppressScrollDelegateDepth - 1) }
    body()
  }

  public func applyScrollProps(from props: DirectPropSet) {
    horizontal = props.horizontal
    isScrollEnabled = props.scrollEnabled
    showsHorizontalScrollIndicator = props.horizontal && props.showsIndicator
    showsVerticalScrollIndicator = !props.horizontal && props.showsIndicator
    scrollThrottleMs = Double(max(0, props.scrollThrottle))
    isPagingEnabled = props.paging
    snapInterval = CGFloat(max(0, props.snapInterval))
    snapAlignment = props.snapAlignment
    disableIntervalMomentum = props.disableIntervalMomentum
    snapOffsets = props.snapOffsets?.map { CGFloat($0) }
    decelerationRate = props.decelerationRate < 0.995 ? .fast : .normal
    switch props.keyboardDismiss {
    case 1: keyboardDismissMode = .onDrag
    case 2: keyboardDismissMode = .interactive
    default: keyboardDismissMode = .none
    }
    bounces = (props.overScroll != 2)

    if !appliedInitialOffset && (props.contentOffsetX != 0 || props.contentOffsetY != 0) {
      appliedInitialOffset = true
      offsetY = CGFloat(props.contentOffsetY)
      withSuppressedScrollDelegate {
        bounds.origin = CGPoint(x: CGFloat(props.contentOffsetX), y: offsetY - headerInset)
      }
      syncContentPosition()
    }
  }

  public func directDidUpdateLayout() {
    // A turned device has another bar: count from the one it has now.
    if headerScreen != nil && bounds.width != settledWidth {
      settledWidth = bounds.width
      headerInset = settledInset
      offsetY = scrollOffset.y
    }
    updateContentSizeFromChildren()
  }

  /// Lets UIKit inset the content by the bar of `screen` and collapse its large title; nil gives the top edge back.
  internal func restUnderHeader(of screen: UIView?) {
    guard screen !== headerScreen else { return }
    headerScreen = screen
    isTurning = false
    settledWidth = bounds.width
    withSuppressedScrollDelegate {
      contentInsetAdjustmentBehavior = screen == nil ? .never : .automatic
      if screen == nil { contentInset.bottom = 0 }
    }
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      let hideTop = (screen == nil)
      if topEdgeEffect.isHidden != hideTop { topEdgeEffect.isHidden = hideTop }
    }
    #endif
    if screen == nil { backLargeTitle(with: nil) }
    settledInset = -1
    settleUnderHeader()
  }

  public override func adjustedContentInsetDidChange() {
    super.adjustedContentInsetDidChange()
    settleUnderHeader()
  }

  /// Keeps JavaScript's offset when the bar changes its height. UIKit reports the inset or the scroll first, depending on the iOS version.
  fileprivate func settleUnderHeader() {
    let underHeader = headerScreen != nil
    if underHeader {
      // The bottom inset is the app's (`useSafeAreaInsets`), not UIKit's.
      let bottom = contentInset.bottom - adjustedContentInset.bottom
      if contentInset.bottom != bottom { withSuppressedScrollDelegate { contentInset.bottom = bottom } }
    }
    let top = underHeader ? adjustedContentInset.top : 0
    guard top != settledInset else { return }
    settledInset = top
    headerInset = underHeader && offsetY > 0 && !isTurning ? max(headerInset, top) : top
    let y = offsetY
    updateContentSizeFromChildren()
    offsetY = y
    // UIKit moves a dragged page itself.
    if !isDragging && !isDecelerating && abs(scrollOffset.y - y) > 0.01 {
      withSuppressedScrollDelegate { contentOffset.y = y - headerInset }
    }
    syncContentPosition()
  }

  /// Draws the bar's background behind a large title that UIKit put in this view, as far up as the page can be pulled down.
  internal func backLargeTitle(with color: UIColor?) {
    guard let color else {
      titleBackground?.removeFromSuperview()
      titleBackground = nil
      return
    }
    let view = titleBackground ?? UIView()
    if titleBackground == nil {
      titleBackground = view
      view.isUserInteractionEnabled = false
      view.layer.zPosition = -1000
      addSubview(view)
    }
    view.backgroundColor = color
    placeTitleBackground()
  }

  fileprivate func placeTitleBackground() {
    titleBackground?.frame = CGRect(x: 0, y: titleBottom - 2000, width: bounds.width, height: 2000)
  }

  /// `getBoundingClientRect` subtracts where the content is, not JavaScript's offset (leaf-locked L0 update).
  private func syncContentPosition() {
    SvelteDirectBridge.updateScrollOffset(
      forTag: directState.tag, xPt: Float(bounds.origin.x), yPt: Float(bounds.origin.y))
  }

  // The screen looks for its first scroll view again when one comes or goes after it was laid out.
  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil { enclosingScreen?.setNeedsLayout() }
  }

  public override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    if newWindow == nil { enclosingScreen?.setNeedsLayout() }
  }

  internal var scrollsSideways: Bool { horizontal }

  private var enclosingScreen: UIView? {
    guard !scrollsSideways else { return nil }
    var view = superview
    while let current = view, !(current is DirectScreenView) { view = current.superview }
    return view
  }

  public func prepareForDirectPoolReuse() {
    onScrollDidChange = nil
    // Remove only Direct node children so UIKit's private scroll indicator subviews remain intact.
    for child in subviews where child is DirectNodeView { child.removeFromSuperview() }
    horizontal = false
    scrollThrottleMs = 0
    lastScrollEmitMs = 0
    snapInterval = 0
    snapAlignment = 0
    disableIntervalMomentum = false
    snapOffsets = nil
    appliedInitialOffset = false
    headerScreen = nil
    backLargeTitle(with: nil)
    isTurning = false
    headerInset = 0
    settledInset = 0
    settledWidth = 0
    offsetY = 0
    DirectStyleApplier.resetBaseViewForPoolReuse(self)
    clipsToBounds = true
    isScrollEnabled = true
    isPagingEnabled = false
    showsHorizontalScrollIndicator = false
    showsVerticalScrollIndicator = true
    bounces = true
    keyboardDismissMode = .none
    decelerationRate = .normal
    contentInsetAdjustmentBehavior = .never
    delaysContentTouches = false
    delegate = self
    #if compiler(>=6.2)
    if #available(iOS 26.0, *) {
      topEdgeEffect.isHidden = true
      bottomEdgeEffect.isHidden = true
      leftEdgeEffect.isHidden = true
      rightEdgeEffect.isHidden = true
    }
    #endif
    withSuppressedScrollDelegate {
      contentInset = .zero
      contentSize = .zero
      bounds.origin = .zero
    }
  }

  public func updateContentSizeFromChildren() {
    var maxX: CGFloat = bounds.width
    var maxY: CGFloat = bounds.height - headerInset
    for sub in subviews {
      guard let node = sub as? DirectNodeView else { continue }
      let st = node.directState
      if st.displayNone { continue }
      maxX = max(maxX, st.x + st.width)
      maxY = max(maxY, st.y + st.height)
    }
    let next = CGSize(width: maxX, height: maxY)
    if contentSize != next {
      withSuppressedScrollDelegate {
        contentSize = next
      }
      offsetY = scrollOffset.y
    }
  }

  // MARK: - Imperative Commands

  public func scrollTo(x: CGFloat, y: CGFloat, animated: Bool) {
    let clampedX = max(0, min(max(0, contentSize.width - bounds.width), x))
    let clampedY = max(0, min(contentSize.height - bounds.height + headerInset, y))
    let target = CGPoint(x: clampedX, y: clampedY - headerInset)
    if animated {
      setContentOffset(target, animated: true)
    } else {
      offsetY = clampedY
      // Not `bounds.origin`: a large title only follows `contentOffset`.
      withSuppressedScrollDelegate { setContentOffset(target, animated: false) }
      emitScrollEvent(kind: 0, velocity: .zero)
    }
  }

  public func scrollToEnd(animated: Bool) {
    let targetX = horizontal ? max(0, contentSize.width - bounds.width) : bounds.origin.x
    let targetY = horizontal ? bounds.origin.y : contentSize.height - bounds.height + headerInset
    scrollTo(x: targetX, y: targetY, animated: animated)
  }

  // MARK: - UIScrollViewDelegate

  public func scrollViewDidScroll(_ scrollView: UIScrollView) {
    guard suppressScrollDelegateDepth == 0 else { return }

    settleUnderHeader()
    syncContentPosition()
    let offset = scrollOffset
    // Moved by the bar alone.
    if headerScreen != nil && abs(offset.y - offsetY) < 0.01 { return }
    offsetY = offset.y
    onScrollDidChange?(offset.x, offset.y)

    let nowMs = CACurrentMediaTime() * 1000.0
    if scrollThrottleMs > 0 && (nowMs - lastScrollEmitMs) < scrollThrottleMs {
      return
    }
    lastScrollEmitMs = nowMs
    let vPtPerS = panGestureRecognizer.velocity(in: self)
    emitScrollEvent(kind: 0, velocity: CGPoint(x: vPtPerS.x / 1000.0, y: vPtPerS.y / 1000.0))
  }

  public func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
    emitScrollEvent(kind: 1, velocity: .zero)
  }

  public func scrollViewWillEndDragging(
    _ scrollView: UIScrollView,
    withVelocity velocity: CGPoint,
    targetContentOffset: UnsafeMutablePointer<CGPoint>
  ) {
    if let offsets = snapOffsets, !offsets.isEmpty {
      let proposed = horizontal ? targetContentOffset.pointee.x : targetContentOffset.pointee.y + headerInset
      var best = offsets[0]
      var bestDist = abs(proposed - best)
      for cand in offsets {
        let d = abs(proposed - cand)
        if d < bestDist { bestDist = d; best = cand }
      }
      if horizontal { targetContentOffset.pointee.x = best }
      else { targetContentOffset.pointee.y = best - headerInset }
    } else if snapInterval > 1 {
      let proposed = horizontal ? targetContentOffset.pointee.x : targetContentOffset.pointee.y + headerInset
      let cur = horizontal ? bounds.origin.x : scrollOffset.y
      let snapped: CGFloat
      if disableIntervalMomentum {
        let baseIdx = floor(cur / snapInterval)
        if proposed > cur { snapped = (baseIdx + 1) * snapInterval }
        else if proposed < cur { snapped = max(0, baseIdx) * snapInterval }
        else { snapped = round(cur / snapInterval) * snapInterval }
      } else {
        snapped = round(proposed / snapInterval) * snapInterval
      }
      if horizontal { targetContentOffset.pointee.x = max(0, snapped) }
      else { targetContentOffset.pointee.y = max(0, snapped) - headerInset }
    }
    emitScrollEvent(kind: 2, velocity: velocity)
  }

  public func scrollViewWillBeginDecelerating(_ scrollView: UIScrollView) {
    let vPtPerS = panGestureRecognizer.velocity(in: self)
    emitScrollEvent(kind: 3, velocity: CGPoint(x: vPtPerS.x / 1000.0, y: vPtPerS.y / 1000.0))
  }

  public func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
    emitScrollEvent(kind: 4, velocity: .zero)
  }

  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    DirectStyleApplier.hitTestNonContainer(self, point: point, with: event) {
      super.hitTest(point, with: event)
    }
  }

  internal func emitScrollEvent(kind: Int32, velocity: CGPoint) {
    SvelteDirectBridge.dispatchScroll(
      forTag: directState.tag,
      kind: kind,
      offsetX: Float(scrollOffset.x),
      offsetY: Float(scrollOffset.y),
      contentW: Float(contentSize.width),
      contentH: Float(contentSize.height),
      containerW: Float(bounds.width),
      containerH: Float(bounds.height),
      velocityX: Float(velocity.x),
      velocityY: Float(velocity.y),
      headerInset: Float(headerInset)
    )
  }
}

/// Native Anchor-Based Virtualized List (`Kind::kList`) powered by C++20 `ListAnchorCore` (`SvelteListAnchorBridge`).
///
/// Named `SvelteEngineListScrollView` for QA parity; zero per-frame allocations, 0pt prepend invariance,
/// and direct `updateListItemOffsets` sync for `getBoundingClientRect`.
@objc(SvelteEngineListScrollView)
public final class DirectListView: DirectScrollView {
  private let anchor = SvelteListAnchorBridge()
  private var isHorizontal = false
  internal override var scrollsSideways: Bool { isHorizontal }
  private var titleInset: CGFloat = 0
  private var barInset: CGFloat = 0
  private var titleWidth: CGFloat = 0
  internal override var titleBottom: CGFloat { titleInset }
  /// `titleInset` by width, for a device that is turned back while the title is collapsed.
  private var titleInsets: [CGFloat: CGFloat] = [:]
  // Until the turn is over, the bar has heights that it doesn't keep.
  internal override var isTurning: Bool {
    didSet {
      guard isTurning != oldValue && headerScreen != nil else { return }
      if isTurning {
        titleInsets[titleWidth] = titleInset
      } else {
        titleInset = titleInsets[bounds.width] ?? 0
        settleUnderHeader()
      }
    }
  }
  private var mountedScratch: [SvelteMountedListItem] = []
  private var placedScratch: [SveltePlacedListItem] = []
  private var itemViewsScratch: [DirectNodeView] = []
  private var offsetTagsScratch: [Int32] = []
  private var offsetXScratch: [Float] = []
  private var offsetYScratch: [Float] = []
  private var lastScrollPos: CGFloat = 0
  private var initialConfigApplied = false
  private var initialIndexApplied = false
  private var lastReqStart: Int32 = -1
  private var lastReqEnd: Int32 = -2
  private var lastFirstVis: Int32 = -1
  private var lastLastVis: Int32 = -1
  private var lastAtEnd: Bool = false
  private var lastTotalCount: Int32 = -1
  private var lastContentExtent: Float = -1
  private var placedMaskScratch: [Bool] = []

  public init(tag: Int32) {
    super.init(tag: tag, kind: .list)
    mountedScratch.reserveCapacity(64)
    placedScratch.reserveCapacity(66)
    itemViewsScratch.reserveCapacity(64)
  }

  required init?(coder: NSCoder) {
    fatalError("DirectListView does not support NSCoder")
  }

  /// JavaScript pads the rows for the expanded title, and UIKit only expands a title again over a page that it insets. So it may
  /// inset the list, less the height of the expanded title: the rows stay where they are, and the title follows them.
  fileprivate override func settleUnderHeader() {
    if headerScreen == nil { titleInsets = [:] }
    if titleWidth != bounds.width {
      titleWidth = bounds.width
      titleInset = titleInsets[titleWidth] ?? 0
    }
    let top = adjustedContentInset.top - contentInset.top
    let bottom = adjustedContentInset.bottom - contentInset.bottom
    titleInset = headerScreen == nil ? 0 : max(titleInset, top)
    let next = headerScreen == nil ? .zero : UIEdgeInsets(top: -titleInset, left: 0, bottom: -bottom, right: 0)
    guard contentInset != next || barInset != top else { return }
    barInset = top
    placeTitleBackground()
    withSuppressedScrollDelegate {
      if contentInset != next { contentInset = next }
      // UIKit moves a dragged list itself, and any other by the height that the bar lost.
      if !isDragging && !isDecelerating && abs(contentOffset.y - lastScrollPos) > 0.25 { contentOffset.y = lastScrollPos }
    }
  }

  public func applyListConfig(from props: DirectPropSet) {
    let v = props.views
    let prevTotal = anchor.totalCount
    anchor.totalCount = max(0, v.listTotalCount)
    anchor.estimatedItem = max(1, v.listEstimatedItemPt)
    anchor.updatePadStart(v.listPadStartPt)
    anchor.padEnd = max(0, v.listPadEndPt)
    anchor.overscan = max(2, v.listOverscan)
    let flags = v.listFlags
    isHorizontal = (flags & (1 << 0)) != 0
    anchor.alignToEnd = (flags & (1 << 1)) != 0
    showsHorizontalScrollIndicator = isHorizontal && ((flags & (1 << 3)) != 0)
    showsVerticalScrollIndicator = !isHorizontal && ((flags & (1 << 3)) != 0)
    isScrollEnabled = (flags & (1 << 4)) != 0
    keyboardDismissMode = ((flags & (1 << 5)) != 0) ? .onDrag : .none
    bounces = ((flags & (1 << 6)) == 0)

    if !initialConfigApplied {
      initialConfigApplied = true
      anchor.pinnedToEnd = anchor.alignToEnd
    }
    if v.listTotalCount == 0 && prevTotal > 0 {
      anchor.resetForEmpty()
    } else if !initialIndexApplied && v.listInitialIndex >= 0 && v.listInitialIndex < anchor.totalCount {
      anchor.pendingJumpIndex = v.listInitialIndex
      anchor.pendingJumpAlign = (anchor.alignToEnd && v.listInitialIndex == anchor.totalCount - 1) ? 1.0 : 0.0
      initialIndexApplied = true
    }
  }

  public func scrollToListIndex(_ index: Int32, align: Float) {
    guard anchor.totalCount > 0 else { return }
    let clamped = max(0, min(anchor.totalCount - 1, index))
    let clampedAlign = max(0, min(1, align))
    anchor.pendingJumpIndex = clamped
    anchor.pendingJumpAlign = clampedAlign
    anchor.pinnedToEnd = anchor.alignToEnd && clamped == anchor.totalCount - 1 && clampedAlign >= 0.9
    reconcileListLayout(scrollDelta: 0, velocity: 0, forceEmitRange: true)
    emitScrollEvent(kind: 0, velocity: .zero)
  }

  public override func scrollTo(x: CGFloat, y: CGFloat, animated: Bool) {
    let target = isHorizontal ? x : y
    if target <= 0 {
      scrollToListIndex(0, align: 0)
      return
    }
    let cur = isHorizontal ? bounds.origin.x : bounds.origin.y
    let delta = target - cur
    let vp = max(1, isHorizontal ? bounds.width : bounds.height)
    if abs(delta) <= vp * 2 {
      reconcileListLayout(scrollDelta: Float(delta), velocity: 0, forceEmitRange: false)
    } else if anchor.totalCount > 0 {
      let est = max(1, CGFloat(anchor.estimatedItem))
      let estIdx = max(0, min(anchor.totalCount - 1, Int32(floor(target / est))))
      scrollToListIndex(estIdx, align: 0)
    }
  }

  public override func scrollToEnd(animated: Bool) {
    guard anchor.totalCount > 0 else { return }
    scrollToListIndex(anchor.totalCount - 1, align: 1.0)
  }

  public override func directDidUpdateLayout() {
    if titleWidth != bounds.width { settleUnderHeader() }
    reconcileListLayout(scrollDelta: 0, velocity: 0, forceEmitRange: false)
  }

  public override func scrollViewDidScroll(_ scrollView: UIScrollView) {
    guard !isScrollDelegateSuppressed else { return }
    settleUnderHeader()
    if isTurning && !isDragging && !isDecelerating {
      // UIKit moves the list with the bar of a turning device.
      withSuppressedScrollDelegate { contentOffset.y = lastScrollPos }
      return
    }
    let cur = isHorizontal ? bounds.origin.x : bounds.origin.y
    let delta = cur - lastScrollPos
    if abs(delta) >= 0.25 {
      lastScrollPos = cur
      let vel = panGestureRecognizer.velocity(in: self)
      let axisVel = isHorizontal ? Float(-vel.x) : Float(-vel.y)
      reconcileListLayout(scrollDelta: Float(delta), velocity: axisVel, forceEmitRange: false)
    }
    super.scrollViewDidScroll(scrollView)
  }

  public func reconcileListLayout(scrollDelta: Float, velocity: Float, forceEmitRange: Bool) {
    let viewport = Float(isHorizontal ? bounds.width : bounds.height)
    guard viewport > 0 else { return }

    mountedScratch.removeAll(keepingCapacity: true)
    itemViewsScratch.removeAll(keepingCapacity: true)

    for sub in subviews {
      guard let node = sub as? DirectNodeView else { continue }
      let st = node.directState
      if !st.hasListItem { continue }
      let slotIdx = Int32(itemViewsScratch.count)
      itemViewsScratch.append(node)
      let size = Float(isHorizontal ? st.width : st.height)
      let hash = SvelteListAnchorBridge.hashItemKey(st.listItemKey)
      mountedScratch.append(SvelteMountedListItem(
        slotIndex: slotIdx,
        role: st.listRole,
        itemIndex: st.listItemIndex,
        keyHash: hash,
        size: max(0, size)
      ))
    }

    let cap = max(64, itemViewsScratch.count + 4)
    if placedScratch.count < cap {
      placedScratch = Array(repeating: SveltePlacedListItem(slotIndex: 0, start: 0, end: 0), count: cap)
    }

    let summary: SvelteListLayoutSummary = mountedScratch.withUnsafeBufferPointer { mPtr in
      placedScratch.withUnsafeMutableBufferPointer { pPtr in
        anchor.layout(
          withViewport: viewport,
          mountedItems: mPtr.baseAddress,
          mountedCount: Int32(mountedScratch.count),
          scrollDelta: scrollDelta,
          velocityPtPerS: velocity,
          outPlaced: pPtr.baseAddress!,
          outPlacedCap: Int32(pPtr.count)
        )
      }
    }

    let scrollOff = CGFloat(summary.scrollOffset)
    let extent = CGFloat(summary.contentExtent)
    withSuppressedScrollDelegate {
      lastScrollPos = scrollOff
      let nextSize = isHorizontal
        ? CGSize(width: extent, height: bounds.height)
        : CGSize(width: bounds.width, height: extent)
      if contentSize != nextSize { contentSize = nextSize }
      if isHorizontal {
        if abs(bounds.origin.x - scrollOff) > 0.25 { bounds.origin.x = scrollOff }
      } else {
        if abs(bounds.origin.y - scrollOff) > 0.25 {
          // A large title only follows `contentOffset`, which would stop a list that is still moving.
          if headerScreen != nil && !isDragging && !isDecelerating { contentOffset.y = scrollOff } else { bounds.origin.y = scrollOff }
        }
      }
    }

    // Place each mounted row via `bounds.size + center` and sync live offsets to C++ core.
    offsetTagsScratch.removeAll(keepingCapacity: true)
    offsetXScratch.removeAll(keepingCapacity: true)
    offsetYScratch.removeAll(keepingCapacity: true)
    if placedMaskScratch.count < itemViewsScratch.count {
      placedMaskScratch = Array(repeating: false, count: max(64, itemViewsScratch.count))
    } else {
      for k in 0..<itemViewsScratch.count { placedMaskScratch[k] = false }
    }

    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for k in 0..<Int(summary.placedCount) {
      let p = placedScratch[k]
      let idx = Int(p.slotIndex)
      guard idx >= 0 && idx < itemViewsScratch.count else { continue }
      placedMaskScratch[idx] = true
      let itemView = itemViewsScratch[idx]
      let st = itemView.directState
      let crossX = st.x
      let crossY = st.y
      let viewportPos = CGFloat(p.start)
      let posInContent = scrollOff + viewportPos
      let nextX = isHorizontal ? posInContent : crossX
      let nextY = isHorizontal ? crossY : posInContent
      st.x = nextX
      st.y = nextY
      itemView.center = CGPoint(x: nextX + st.width * 0.5, y: nextY + st.height * 0.5)
      // `CoreLayout::getBoundingClientRect` never subtracts `scrollOffset` for `kList` (matching
      // Android `EngineList.kt`), so sync viewport-relative `p.start` while keeping UIKit's
      // `itemView.center` in `UIScrollView` content space (`scrollOff + p.start`) (#178).
      let viewportX = isHorizontal ? viewportPos : crossX
      let viewportY = isHorizontal ? crossY : viewportPos
      offsetTagsScratch.append(st.tag)
      offsetXScratch.append(Float(viewportX))
      offsetYScratch.append(Float(viewportY))
    }
    // Move unplaced children (e.g. header scrolled past top or recycled hidden slot) cleanly offscreen,
    // matching Android `EngineList.applyPlacement` so stale frames never overlap live content.
    let offscreenPos: CGFloat = -100_000
    for idx in 0..<itemViewsScratch.count where !placedMaskScratch[idx] {
      let itemView = itemViewsScratch[idx]
      let st = itemView.directState
      let nextX = isHorizontal ? offscreenPos : st.x
      let nextY = isHorizontal ? st.y : offscreenPos
      st.x = nextX
      st.y = nextY
      itemView.center = CGPoint(x: nextX + st.width * 0.5, y: nextY + st.height * 0.5)
      offsetTagsScratch.append(st.tag)
      offsetXScratch.append(Float(nextX))
      offsetYScratch.append(Float(nextY))
    }
    CATransaction.commit()

    if !offsetTagsScratch.isEmpty {
      offsetTagsScratch.withUnsafeBufferPointer { tPtr in
        offsetXScratch.withUnsafeBufferPointer { xPtr in
          offsetYScratch.withUnsafeBufferPointer { yPtr in
            SvelteDirectBridge.updateListItemOffsets(
              withTags: tPtr.baseAddress!,
              xPt: xPtr.baseAddress!,
              yPt: yPtr.baseAddress!,
              count: UInt32(offsetTagsScratch.count)
            )
          }
        }
      }
    }

    SvelteDirectBridge.updateScrollOffset(
      forTag: directState.tag,
      xPt: Float(bounds.origin.x),
      yPt: Float(bounds.origin.y)
    )
    onScrollDidChange?(bounds.origin.x, bounds.origin.y)

    // Parity with Android `EngineList.emitRangeIfNeeded`: ALWAYS re-emit when `totalCount`, `isAtEnd`,
    // or `edgeClamp` changes so rapid streaming updates never deadlock `List.svelte`'s stale-count filter.
    let isAtEndNow = summary.isAtEnd.boolValue
    let extentChanged = abs(summary.contentExtent - lastContentExtent) >= 0.5
    let rangeChanged = forceEmitRange ||
      summary.reqStart != lastReqStart ||
      summary.reqEnd != lastReqEnd ||
      summary.firstVisibleIndex != lastFirstVis ||
      summary.lastVisibleIndex != lastLastVis ||
      isAtEndNow != lastAtEnd ||
      anchor.totalCount != lastTotalCount ||
      extentChanged ||
      summary.edgeClamp != 0

    if rangeChanged {
      lastReqStart = summary.reqStart
      lastReqEnd = summary.reqEnd
      lastFirstVis = summary.firstVisibleIndex
      lastLastVis = summary.lastVisibleIndex
      lastAtEnd = isAtEndNow
      lastTotalCount = anchor.totalCount
      lastContentExtent = summary.contentExtent
      SvelteDirectBridge.dispatchListRange(
        forTag: directState.tag,
        reqStart: summary.reqStart,
        reqEnd: summary.reqEnd,
        firstVisible: summary.firstVisibleIndex,
        lastVisible: summary.lastVisibleIndex,
        scrollOffsetPt: summary.scrollOffset,
        contentExtentPt: summary.contentExtent,
        viewportPt: viewport,
        velocityPtPerSec: velocity,
        isAtEnd: isAtEndNow,
        totalCount: anchor.totalCount
      )
    }
  }
}

/// Native UI-thread SwipeRow (`Kind::kSwipeRow`) backed by C++20 `SwipeRowCore` (`SvelteSwipeRowBridge`).
/// Coordinates fail-before-active with `UINavigationController.interactivePopGestureRecognizer`,
/// runs spring settle on `.common` `CADisplayLink`, and triggers haptics on arm/disarm.
public final class DirectSwipeRowView: UIView, DirectNodeView, UIGestureRecognizerDelegate {
  public let directState: DirectNodeState

  private var mode: Int32 = 0
  private var enabled = true
  private var leftWidthPt: Float = 0
  private var rightWidthPt: Float = 0
  private var armPt: Float = 0
  private var hysteresisPt: Float = 12
  private var pullDir: Int32 = -1
  private var linearEndPt: Float = 56
  private var maxPullPt: Float = 76
  private var pullArmPt: Float = 50
  private var pullDisarmPt: Float = 42
  private var reduceMotion = false
  private var resetKey: String? = nil

  private var offsetPt: Float = 0
  private var velocityPt: Float = 0
  private var targetPt: Float = 0
  private var latchedSide: Int32 = 0
  private var armedSide: Int32 = 0
  private var dragStartOffsetPt: Float = 0
  private var armedPopScale: Float = 1.0

  private var panRecognizer: UIPanGestureRecognizer!
  private var displayLink: CADisplayLink?
  private var lastTickSec: CFTimeInterval = 0
  private let haptic = UIImpactFeedbackGenerator(style: .light)

  public init(tag: Int32) {
    self.directState = DirectNodeState(tag: tag, kind: .swipeRow)
    super.init(frame: .zero)
    clipsToBounds = true
    panRecognizer = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
    panRecognizer.delegate = self
    addGestureRecognizer(panRecognizer)
  }

  required init?(coder: NSCoder) {
    fatalError("DirectSwipeRowView does not support NSCoder")
  }

  deinit {
    stopDisplayLink()
  }

  public func applySwipeConfig(from props: DirectPropSet) {
    let v = props.views
    mode = v.swipeMode
    enabled = v.swipeEnabled
    leftWidthPt = v.swipeLeftWidthPt
    rightWidthPt = v.swipeRightWidthPt
    armPt = v.swipeArmPt
    hysteresisPt = v.swipeHysteresisPt
    pullDir = v.swipePullDir
    linearEndPt = v.swipeLinearEndPt
    maxPullPt = v.swipeMaxPullPt
    pullArmPt = v.swipePullArmPt
    pullDisarmPt = v.swipePullDisarmPt
    reduceMotion = v.swipeReduceMotion
    panRecognizer.isEnabled = enabled
    if !enabled && (latchedSide != 0 || offsetPt != 0) {
      snapClosed(animated: false)
    } else if v.swipeResetKey != resetKey {
      resetKey = v.swipeResetKey
      snapClosed(animated: false)
    } else {
      applyVisuals()
    }
  }

  public override func didAddSubview(_ subview: UIView) {
    super.didAddSubview(subview)
    applyVisuals()
  }

  public override func willRemoveSubview(_ subview: UIView) {
    super.willRemoveSubview(subview)
    if let node = subview as? DirectNodeView {
      let st = node.directState
      if st.swipeOverridesTransform || st.swipeOverridesAlpha {
        st.swipeOverridesTransform = false
        st.swipeOverrideTransform = .identity
        st.swipeOverridesAlpha = false
        let effOpacity = st.hasMotion(DirectMotionBit.opacity) ? st.motionOpacity : st.opacity
        subview.alpha = CGFloat(max(0, min(1, effOpacity)))
        DirectStyleApplier.applyEffectiveTransform(to: node)
      }
    }
  }

  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    DirectStyleApplier.hitTestNonContainer(self, point: point, with: event) {
      super.hitTest(point, with: event)
    }
  }

  public func directDidUpdateLayout() {
    applyVisuals()
  }

  public func snapClosed(animated: Bool) {
    latchedSide = 0
    armedSide = 0
    if animated {
      targetPt = 0
      startDisplayLink()
    } else {
      stopDisplayLink()
      offsetPt = 0
      velocityPt = 0
      targetPt = 0
      applyVisuals()
    }
  }

  public func directWillUnmount() {
    stopDisplayLink()
  }

  public var currentOffsetPt: Float {
    offsetPt
  }

  public var isDraggingSwipe: Bool {
    let s = panRecognizer.state
    return s == .began || s == .changed || s == .ended
  }

  public override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    guard gestureRecognizer === panRecognizer, enabled else { return false }
    let vel = panRecognizer.velocity(in: self)
    let trans = panRecognizer.translation(in: self)
    let dx = Float(trans.x != 0 ? trans.x : vel.x * 0.02)
    let dy = Float(trans.y != 0 ? trans.y : vel.y * 0.02)
    let decision = SvelteSwipeRowBridge.shouldInterceptDx(
      dx, dy: dy, touchSlop: 4, failVertical: 14, failOpposite: 16,
      enabled: enabled, mode: mode, leftWidth: leftWidthPt, rightWidth: rightWidthPt,
      latchedSide: latchedSide, pullDir: pullDir)
    // Only claim on explicit horizontal `kInterceptClaim` (1) so vertical list scrolls are never stolen on `kInterceptWait` (0).
    return decision == 1
  }

  public func gestureRecognizer(
    _ gestureRecognizer: UIGestureRecognizer,
    shouldRequireFailureOf otherGestureRecognizer: UIGestureRecognizer
  ) -> Bool {
    // Yield edge interactive-pop to UINavigationController in LTR and RTL.
    if let nav = nearestNavController(), otherGestureRecognizer === nav.interactivePopGestureRecognizer {
      return true
    }
    return false
  }

  @objc private func handlePan(_ gr: UIPanGestureRecognizer) {
    let trans = gr.translation(in: self)
    let vel = gr.velocity(in: self)
    switch gr.state {
    case .began:
      stopDisplayLink()
      dragStartOffsetPt = offsetPt
      haptic.prepare()
      SvelteDirectBridge.dispatchSwipeEvent(forTag: directState.tag, eventCode: 0, side: 0)
    case .changed:
      offsetPt = SvelteSwipeRowBridge.dragOffsetStart(
        dragStartOffsetPt,
        dx: Float(trans.x),
        mode: mode,
        leftWidth: leftWidthPt,
        rightWidth: rightWidthPt,
        maxDrag: max(Float(bounds.width) * 0.65, max(leftWidthPt, rightWidthPt)),
        pullDir: pullDir,
        linearEnd: linearEndPt,
        maxPull: maxPullPt
      )
      let nextArmed = SvelteSwipeRowBridge.updateArmStateOffset(
        offsetPt,
        prevArmed: armedSide,
        mode: mode,
        leftWidth: leftWidthPt,
        rightWidth: rightWidthPt,
        arm: armPt,
        hysteresis: hysteresisPt,
        pullDir: pullDir,
        pullArm: pullArmPt,
        pullDisarm: pullDisarmPt
      )
      if nextArmed != armedSide {
        armedSide = nextArmed
        if armedSide != 0 {
          armedPopScale = 1.24
          haptic.impactOccurred()
          SvelteDirectBridge.dispatchSwipeEvent(
            forTag: directState.tag, eventCode: armedSide > 0 ? 4 : 5, side: armedSide)
        } else {
          SvelteDirectBridge.dispatchSwipeEvent(forTag: directState.tag, eventCode: 6, side: 0)
        }
      }
      applyVisuals()
    case .ended, .cancelled, .failed:
      let cancelled = (gr.state != .ended)
      let outcome = SvelteSwipeRowBridge.resolveReleaseOffset(
        offsetPt,
        velocityPtPerS: Float(vel.x),
        mode: mode,
        leftWidth: leftWidthPt,
        rightWidth: rightWidthPt,
        armedSide: armedSide,
        pullDir: pullDir,
        cancelled: cancelled
      )
      targetPt = outcome.target
      velocityPt = Float(vel.x)
      latchedSide = outcome.nextLatchedSide
      armedSide = 0
      SvelteDirectBridge.dispatchSwipeEvent(forTag: directState.tag, eventCode: 9, side: latchedSide)
      if outcome.actionSide != 0 {
        SvelteDirectBridge.dispatchSwipeEvent(
          forTag: directState.tag, eventCode: outcome.actionSide > 0 ? 7 : 8, side: outcome.actionSide)
      } else if latchedSide != 0 {
        SvelteDirectBridge.dispatchSwipeEvent(
          forTag: directState.tag, eventCode: latchedSide > 0 ? 1 : 2, side: latchedSide)
      } else {
        SvelteDirectBridge.dispatchSwipeEvent(forTag: directState.tag, eventCode: 3, side: 0)
      }
      startDisplayLink()
    default:
      break
    }
  }

  private func startDisplayLink() {
    guard displayLink == nil else { return }
    let link = CADisplayLink(target: self, selector: #selector(onTick(_:)))
    if #available(iOS 15.0, *) {
      link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
    }
    // Attach to `.common` (`NSRunLoopCommonModes`) so spring settle continues during scroll tracking.
    link.add(to: .main, forMode: .common)
    lastTickSec = CACurrentMediaTime()
    displayLink = link
  }

  private func stopDisplayLink() {
    displayLink?.invalidate()
    displayLink = nil
  }

  @objc private func onTick(_ link: CADisplayLink) {
    let now = link.timestamp > 0 ? link.timestamp : CACurrentMediaTime()
    let dt = Float(max(0, min(0.05, now - lastTickSec)))
    lastTickSec = now
    let stiff: Float = (mode == 1) ? 520 : 380
    let damp: Float = (mode == 1) ? 38 : 36
    let step = SvelteSwipeRowBridge.stepSpringPos(
      offsetPt, vel: velocityPt, target: targetPt, dtSec: dt, stiffness: stiff, damping: damp)
    offsetPt = step.pos
    velocityPt = step.vel
    armedPopScale = SvelteSwipeRowBridge.stepPopScaleCurrent(armedPopScale, dtSec: dt)
    applyVisuals()
    if step.settled.boolValue && abs(armedPopScale - 1.0) < 0.01 {
      stopDisplayLink()
    }
  }

  public func applyVisuals() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }

    for sub in subviews {
      guard let node = sub as? DirectNodeView else { continue }
      let st = node.directState
      switch st.swipeRole {
      case 0: // content
        if st.swipeOverridesAlpha {
          st.swipeOverridesAlpha = false
          let effOpacity = st.hasMotion(DirectMotionBit.opacity) ? st.motionOpacity : st.opacity
          sub.alpha = CGFloat(max(0, min(1, effOpacity)))
        }
        if offsetPt != 0 {
          let t = CGAffineTransform(translationX: CGFloat(offsetPt), y: 0)
          st.swipeOverridesTransform = true
          st.swipeOverrideTransform = t
          st.hasNonIdentityTransform = true
          sub.transform = t
        } else if st.swipeOverridesTransform {
          st.swipeOverridesTransform = false
          st.swipeOverrideTransform = .identity
          DirectStyleApplier.applyEffectiveTransform(to: node)
        }
      case 1: // leftTray
        if st.swipeOverridesTransform {
          st.swipeOverridesTransform = false
          st.swipeOverrideTransform = .identity
          DirectStyleApplier.applyEffectiveTransform(to: node)
        }
        let a: CGFloat = (mode == 0 && offsetPt > 0.5)
          ? CGFloat(SvelteSwipeRowBridge.trayAlphaAbsOffset(offsetPt, trayWidth: leftWidthPt))
          : 0
        st.swipeOverridesAlpha = true
        st.swipeOverrideAlpha = a
        sub.alpha = a
      case 2: // rightTray
        if st.swipeOverridesTransform {
          st.swipeOverridesTransform = false
          st.swipeOverrideTransform = .identity
          DirectStyleApplier.applyEffectiveTransform(to: node)
        }
        let a: CGFloat = (mode == 0 && offsetPt < -0.5)
          ? CGFloat(SvelteSwipeRowBridge.trayAlphaAbsOffset(-offsetPt, trayWidth: rightWidthPt))
          : 0
        st.swipeOverridesAlpha = true
        st.swipeOverrideAlpha = a
        sub.alpha = a
      case 3: // pullBadge
        if mode == 1 {
          let vis = SvelteSwipeRowBridge.pullBadgeVisualOffset(
            offsetPt, pullDir: pullDir, pullArm: pullArmPt, maxPull: maxPullPt,
            reduceMotion: reduceMotion, armedPopScale: armedPopScale)
          let a = CGFloat(vis.opacity)
          let rad = CGFloat(vis.rotationDeg) * .pi / 180.0
          let t = CGAffineTransform(translationX: CGFloat(vis.nudge), y: 0)
            .rotated(by: rad)
            .scaledBy(x: CGFloat(vis.scale), y: CGFloat(vis.scale))
          st.swipeOverridesAlpha = true
          st.swipeOverrideAlpha = a
          st.swipeOverridesTransform = true
          st.swipeOverrideTransform = t
          st.hasNonIdentityTransform = !t.isIdentity
          sub.alpha = a
          sub.transform = t
        } else {
          if st.swipeOverridesTransform {
            st.swipeOverridesTransform = false
            st.swipeOverrideTransform = .identity
            DirectStyleApplier.applyEffectiveTransform(to: node)
          }
          st.swipeOverridesAlpha = true
          st.swipeOverrideAlpha = 0
          sub.alpha = 0
        }
      default:
        break
      }
    }
  }

  private func nearestNavController() -> UINavigationController? {
    var r: UIResponder? = self
    while let next = r?.next {
      if let nav = next as? UINavigationController { return nav }
      if let vc = next as? UIViewController, let nav = vc.navigationController { return nav }
      r = next
    }
    return nil
  }
}
