import Foundation
import UIKit

/// Pluggable sink protocol implemented by `DirectMountingManager`.
/// Keeps `SvelteDirectModule` decoupled from UIKit view details during bootstrap and teardown.
public protocol SvelteDirectMountingSink: AnyObject {
  func onTransaction(
    surfaceId: Int32,
    ops: [Int32],
    strings: [String],
    preparedObjects: [Any]
  )
  func drainReclaimedDirectSlots() -> [NSNumber]
  func submitMotionBatch(ints: [Int32], floats: [Float])
  func submitGestureBatch(ints: [Int32], floats: [Float])
  func holdMounts()
  func releaseMounts()
  func dispatchCommand(tag: Int32, name: String, args: [Any])
  func measure(tag: Int32) -> [String: Double]?
  func invalidate()
}

/// Process-global registry allowing `DirectMountingManager` (and XCTest harnesses) to attach
/// a mounting sink to `SvelteDirectModule`.
public final class SvelteDirectSinkRegistry {
  public static let shared = SvelteDirectSinkRegistry()

  private let lock = NSLock()
  private weak var sink: SvelteDirectMountingSink?

  private init() {}

  public func register(_ newSink: SvelteDirectMountingSink?) {
    lock.lock()
    sink = newSink
    lock.unlock()
  }

  public func current() -> SvelteDirectMountingSink? {
    lock.lock()
    let value = sink
    lock.unlock()
    return value
  }
}

/// Main-thread UIKit mounting engine for the Direct Svelte Engine on iOS (parity with Android `MountingManager.kt`).
///
/// Law 3 & Law 5 invariants:
/// - O(1) generational slot table (`directViews`, `directTags`) matching `NodeArena`.
/// - Explicit `EXITING` pinning for dismissing modals/screens (`heldDirectSlots`) before returning
///   reclaimed slot indices to `DirectEngineCore` (`drainReclaimedDirectSlots`).
/// - Strict `bounds.size + center` layout (NEVER `.frame` under transform).
/// - Strict `directChildContainer` subview routing (`DirectBlurView` -> `effectView.contentView`,
///   dual shadow+clip `DirectView` -> `clipContainer`).
/// - Law 4: Pure UIKit + CoreText + C++20 core (zero legacy RN host view/surface dependencies).
public final class DirectMountingManager: SvelteDirectMountingSink {
  public static let shared = DirectMountingManager()

  public let rootView = DirectRootView(frame: .zero)
  public private(set) var motionHost: DirectMotionHost!
  public private(set) var gestureHost: DirectGestureHost!

  private var transactionOrder: DirectTransactionOrder!

  // O(1) generational slot table (grows by doubling, bounded by `kMaxSlots = 65536`)
  private var directViews: [DirectNodeView?] = Array(repeating: nil, count: 256)
  private var directTags: [Int32] = Array(repeating: 0, count: 256)
  private var directCount = 0

  // Thread-safe reclaimed slot queue drained on JS thread by `DirectEngineJsi.mm`.
  private let reclaimLock = NSLock()
  private var reclaimedSlots: [Int32] = []
  private var heldViews: [DirectNodeView] = []

  // Bounded per-Kind UIKit view recycle pool (`View=64, Text=64, Image=32, Scroll=8`, parity with Android `ViewPool`).
  private var viewPool: [DirectView] = []
  private var textPool: [DirectTextView] = []
  private var imagePool: [DirectImageView] = []
  private var scrollPool: [DirectScrollView] = []
  private static let kMaxViewPool = 64
  private static let kMaxTextPool = 64
  private static let kMaxImagePool = 32
  private static let kMaxScrollPool = 8
  private var memWarningObserver: NSObjectProtocol?

  // Reusable per-op prop decoder scratch (0 allocations on steady-state batches)
  private let scratch = DirectPropSet()

  // Dirty batch lists flushed atomically at `OP_END`
  private var dirtyStacks: [DirectStackView] = []
  private var dirtyTabs: [DirectTabsView] = []
  private var dirtyLists: [DirectListView] = []
  private var dirtyScrolls: [DirectScrollView] = []

  public var onFirstCommit: ((Int32) -> Void)?
  private var hasCommittedOnce = false

  public init() {
    self.motionHost = DirectMotionHost { [weak self] tag in
      self?.view(forTag: tag)
    }
    self.gestureHost = DirectGestureHost(motion: motionHost) { [weak self] tag in
      self?.view(forTag: tag)
    }
    self.gestureHost.onGestureActivated = { [weak self] in
      self?.rootView.cancelActiveObservedTouches()
    }
    self.rootView.gestureHost = self.gestureHost
    self.transactionOrder = DirectTransactionOrder { [weak self] item in
      self?.execute(item)
    }
    self.memWarningObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didReceiveMemoryWarningNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      self?.clearViewPools()
    }
  }

  deinit {
    if let obs = memWarningObserver {
      NotificationCenter.default.removeObserver(obs)
    }
  }

  public func clearViewPools() {
    viewPool.removeAll(keepingCapacity: false)
    textPool.removeAll(keepingCapacity: false)
    imagePool.removeAll(keepingCapacity: false)
    scrollPool.removeAll(keepingCapacity: false)
  }

  private var totalPooledViews: Int {
    viewPool.count + textPool.count + imagePool.count + scrollPool.count
  }

  public func attach(to container: UIView, surfaceId: Int32 = 1) {
    precondition(Thread.isMainThread, "attach(to:) must run on main thread")
    rootView.surfaceId = surfaceId
    if rootView.superview !== container {
      rootView.removeFromSuperview()
      rootView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      rootView.frame = container.bounds
      container.addSubview(rootView)
    }
    rootView.emitSurfaceConfigIfNeeded(force: true)
  }

  private func findActiveRootContainer() -> UIView? {
    for scene in UIApplication.shared.connectedScenes {
      guard let ws = scene as? UIWindowScene else { continue }
      if let key = ws.windows.first(where: { $0.isKeyWindow }), let v = key.rootViewController?.view {
        return v
      }
      if let v = ws.windows.first?.rootViewController?.view {
        return v
      }
    }
    return nil
  }

  public func view(forTag tag: Int32) -> DirectNodeView? {
    guard DirectHandle.isDirectTag(tag) else { return nil }
    let slot = DirectHandle.slotOf(tag)
    guard slot < directViews.count, directTags[slot] == tag else { return nil }
    return directViews[slot]
  }

  public func stats() -> [String: Int] {
    reclaimLock.lock()
    let pendingReclaim = reclaimedSlots.count
    reclaimLock.unlock()
    return [
      "liveViews": directCount,
      "pooledViews": totalPooledViews,
      "heldExiting": heldViews.count,
      "pendingReclaim": pendingReclaim,
    ]
  }

  // MARK: - SvelteDirectMountingSink

  public func onTransaction(surfaceId: Int32, ops: [Int32], strings: [String], preparedObjects: [Any]) {
    transactionOrder.enqueue(.transaction(
      surfaceId: surfaceId, ops: ops, strings: strings, preparedObjects: preparedObjects))
  }

  public func drainReclaimedDirectSlots() -> [NSNumber] {
    reclaimLock.lock()
    if reclaimedSlots.isEmpty {
      reclaimLock.unlock()
      return []
    }
    let out = reclaimedSlots.map { NSNumber(value: $0) }
    reclaimedSlots.removeAll(keepingCapacity: true)
    reclaimLock.unlock()
    return out
  }

  public func submitMotionBatch(ints: [Int32], floats: [Float]) {
    transactionOrder.enqueue(.motionBatch(ints: ints, floats: floats))
  }

  public func submitGestureBatch(ints: [Int32], floats: [Float]) {
    transactionOrder.enqueue(.gestureBatch(ints: ints, floats: floats))
  }

  public func holdMounts() {
    transactionOrder.holdMounts()
  }

  public func releaseMounts() {
    transactionOrder.releaseMounts()
  }

  public func dispatchCommand(tag: Int32, name: String, args: [Any]) {
    transactionOrder.enqueue(.command(tag: tag, name: name, args: args))
  }

  public func measure(tag: Int32) -> [String: Double]? {
    let perform: () -> [String: Double]? = { [weak self] in
      guard let self else { return nil }
      self.transactionOrder.flushSynchronouslyOnMain()
      guard let v = self.view(forTag: tag) else { return nil }
      let frameInRoot = v.convert(v.bounds, to: self.rootView)
      return [
        "x": Double(v.directState.x),
        "y": Double(v.directState.y),
        "width": Double(v.bounds.width),
        "height": Double(v.bounds.height),
        "pageX": Double(frameInRoot.origin.x),
        "pageY": Double(frameInRoot.origin.y),
      ]
    }
    if Thread.isMainThread { return perform() }
    var res: [String: Double]? = nil
    DispatchQueue.main.sync { res = perform() }
    return res
  }

  public func invalidate() {
    let cleanup = { [weak self] in
      guard let self else { return }
      self.transactionOrder.clear()
      self.motionHost.clear()
      self.gestureHost.clear()
      for idx in 0..<self.directViews.count {
        if let v = self.directViews[idx] {
          if let pluginHost = v as? DirectPluginHostView {
      pluginHost.onDestroy()
    }
    v.directWillUnmount()
          v.removeFromSuperview()
          self.directViews[idx] = nil
          self.directTags[idx] = 0
        }
      }
      self.directCount = 0
      self.heldViews.removeAll()
      self.dirtyStacks.removeAll()
      self.dirtyTabs.removeAll()
      self.dirtyLists.removeAll()
      self.dirtyScrolls.removeAll()
      self.clearViewPools()
      self.hasCommittedOnce = false
      self.reclaimLock.lock()
      self.reclaimedSlots.removeAll()
      self.reclaimLock.unlock()
    }
    if Thread.isMainThread { cleanup() }
    else { DispatchQueue.main.async(execute: cleanup) }
  }

  /// Synchronously executes a transaction on the main thread (used directly by XCTest / Simulator host checks).
  public func applyTransactionSynchronouslyOnMain(
    surfaceId: Int32,
    ops: [Int32],
    strings: [String],
    preparedObjects: [Any]
  ) {
    precondition(Thread.isMainThread, "applyTransactionSynchronouslyOnMain must run on main thread")
    applyTransaction(surfaceId: surfaceId, ops: ops, strings: strings, preparedObjects: preparedObjects)
  }

  // MARK: - Causal Queue Execution (Main Thread)

  private func execute(_ item: DirectTransactionOrder.Item) {
    switch item {
    case let .transaction(surfaceId, ops, strings, preparedObjects):
      applyTransaction(surfaceId: surfaceId, ops: ops, strings: strings, preparedObjects: preparedObjects)
    case let .command(tag, name, args):
      executeCommand(tag: tag, name: name, args: args)
    case let .motionBatch(ints, floats):
      motionHost.applyBatch(ints: ints, floats: floats)
    case let .gestureBatch(ints, floats):
      gestureHost.applyBatch(ints: ints, floats: floats)
    }
  }

  private func applyTransaction(surfaceId: Int32, ops: [Int32], strings: [String], preparedObjects: [Any]) {
    if surfaceId > 0 {
      if rootView.superview == nil, let host = findActiveRootContainer() {
        attach(to: host, surfaceId: surfaceId)
      } else if rootView.surfaceId != surfaceId {
        rootView.surfaceId = surfaceId
        rootView.emitSurfaceConfigIfNeeded(force: true)
      }
    }
    let n = ops.count
    var i = 0
    @inline(__always) func f(_ idx: Int) -> CGFloat { CGFloat(Float(bitPattern: UInt32(bitPattern: ops[idx]))) }

    while i < n {
      let opRaw = ops[i]
      i += 1
      guard let op = DirectMountOp(rawValue: opRaw) else {
        assertionFailure("DirectMountingManager: unknown mount opcode \(opRaw)")
        break
      }

      switch op {
      case .create:
        guard i + 3 <= n else { return }
        let tag = ops[i]
        let kind = DirectKind(rawValue: ops[i + 1]) ?? .view
        let nProps = Int(ops[i + 2])
        i += 3
        scratch.reset()
        i = scratch.decode(ops: ops, start: i, recordCount: nProps, strings: strings, objects: preparedObjects)
        let created = makeView(tag: tag, kind: kind)
        putView(tag: tag, view: created)
        applyAllProps(to: created, kind: kind, props: scratch)
        motionHost.onViewCreated(tag: tag)

      case .delete:
        guard i < n else { return }
        let tag = ops[i]
        i += 1
        deleteView(tag: tag)

      case .insert:
        guard i + 3 <= n else { return }
        let parentTag = ops[i]
        let childTag = ops[i + 1]
        let index = Int(ops[i + 2])
        i += 3
        insertChild(parentTag: parentTag, childTag: childTag, at: index, surfaceId: surfaceId)

      case .remove:
        guard i + 3 <= n else { return }
        let parentTag = ops[i]
        let childTag = ops[i + 1]
        i += 3 // skip index
        removeChild(parentTag: parentTag, childTag: childTag)

      case .updateProps:
        guard i + 3 <= n else { return }
        let tag = ops[i]
        let kind = DirectKind(rawValue: ops[i + 1]) ?? .view
        let nProps = Int(ops[i + 2])
        i += 3
        scratch.reset()
        i = scratch.decode(ops: ops, start: i, recordCount: nProps, strings: strings, objects: preparedObjects)
        if let v = view(forTag: tag) {
          applyAllProps(to: v, kind: kind, props: scratch)
        }

      case .updateState:
        guard i + 3 <= n else { return }
        let tag = ops[i]
        let kind = DirectKind(rawValue: ops[i + 1]) ?? .view
        let nProps = Int(ops[i + 2])
        i += 3
        scratch.reset()
        i = scratch.decode(ops: ops, start: i, recordCount: nProps, strings: strings, objects: preparedObjects)
        if let v = view(forTag: tag) {
          applyStateOnly(to: v, kind: kind, props: scratch)
        }

      case .updateLayout:
        guard i + 10 <= n else { return }
        let tag = ops[i]
        let x = f(i + 1), y = f(i + 2), w = f(i + 3), h = f(i + 4)
        let pL = f(i + 5), pT = f(i + 6), pR = f(i + 7), pB = f(i + 8)
        let displayNone = ops[i + 9] != 0
        i += 10
        if let v = view(forTag: tag) {
          let st = v.directState
          let oldX = st.x, oldY = st.y, oldW = st.width, oldH = st.height
          DirectStyleApplier.applyLayout(
            to: v, x: x, y: y, width: w, height: h,
            padL: pL, padT: pT, padR: pR, padB: pB, displayNone: displayNone)
          if motionHost.hasFlipArms {
            motionHost.onLayoutChanged(
              tag: tag, view: v,
              oldX: oldX, oldY: oldY, oldW: oldW, oldH: oldH,
              newX: x, newY: y, newW: w, newH: h)
          }
          if let list = v.superview as? DirectListView {
            markDirtyList(list)
          } else if let sv = v.superview as? DirectScrollView {
            markDirtyScroll(sv)
          }
          if let list = v as? DirectListView {
            markDirtyList(list)
          }
        }

      case .setVisibility:
        guard i + 2 <= n else { return }
        let tag = ops[i]
        let visRaw = ops[i + 1]
        i += 2
        let vis = DirectVisibility(rawValue: visRaw) ?? .visible
        if let v = view(forTag: tag) {
          v.directState.visibility = vis
          if let pluginHost = v as? DirectPluginHostView {
            pluginHost.notifyVisibility(vis)
          }
        }
        motionHost.setTagVisibility(tag: tag, visibility: visRaw)

      case .end:
        flushEndOfCommit(surfaceId: surfaceId)
      }
    }
  }

  private func flushEndOfCommit(surfaceId: Int32) {
    if !dirtyScrolls.isEmpty {
      for sv in dirtyScrolls { sv.updateContentSizeFromChildren() }
      dirtyScrolls.removeAll(keepingCapacity: true)
    }
    if !dirtyLists.isEmpty {
      for list in dirtyLists { list.reconcileListLayout(scrollDelta: 0, velocity: 0, forceEmitRange: false) }
      dirtyLists.removeAll(keepingCapacity: true)
    }
    if !dirtyStacks.isEmpty {
      for stack in dirtyStacks { stack.flushStack() }
      dirtyStacks.removeAll(keepingCapacity: true)
    }
    if !dirtyTabs.isEmpty {
      for tabs in dirtyTabs { tabs.syncTabs() }
      dirtyTabs.removeAll(keepingCapacity: true)
    }
    if !hasCommittedOnce {
      hasCommittedOnce = true
      onFirstCommit?(surfaceId)
    }
  }

  // MARK: - View Factory (All 21 Kinds)

  private func makeView(tag: Int32, kind: DirectKind) -> DirectNodeView {
    switch kind {
    case .view:
      if let reused = viewPool.popLast() {
        reused.directState.resetForPoolReuse(tag: tag, kind: .view)
        return reused
      }
      return DirectView(tag: tag, kind: .view)
    case .skip, .foreign:
      return DirectView(tag: tag, kind: kind)
    case .text:
      if let reused = textPool.popLast() {
        reused.directState.resetForPoolReuse(tag: tag, kind: .text)
        return reused
      }
      return DirectTextView(tag: tag)
    case .scroll:
      if let reused = scrollPool.popLast() {
        reused.directState.resetForPoolReuse(tag: tag, kind: .scroll)
        return reused
      }
      return DirectScrollView(tag: tag)
    case .input: return DirectInputView(tag: tag)
    case .switchControl: return DirectSwitchView(tag: tag)
    case .progress: return DirectSpinnerView(tag: tag)
    case .image:
      if let reused = imagePool.popLast() {
        reused.directState.resetForPoolReuse(tag: tag, kind: .image)
        return reused
      }
      return DirectImageView(tag: tag)
    case .modal: return DirectModalView(tag: tag)
    case .stack: return DirectStackView(tag: tag)
    case .screen: return DirectScreenView(tag: tag)
    case .header: return DirectHeaderView(tag: tag)
    case .headerSlot: return DirectHeaderSlotView(tag: tag)
    case .tabs: return DirectTabsView(tag: tag)
    case .tab: return DirectTabView(tag: tag)
    case .tabIcon: return DirectTabIconView(tag: tag)
    case .toolbar: return SvelteToolbarDirectView(tag: tag)
    case .toolbarItem: return SvelteToolbarDirectItemView(tag: tag)
    case .list: return DirectListView(tag: tag)
    case .swipeRow: return DirectSwipeRowView(tag: tag)
    case .blur: return DirectBlurView(tag: tag)
    case .directPlugin: return DirectPluginHostView(tag: tag, kind: .directPlugin)
    case .canvas: return DirectCanvasView(tag: tag, kind: .canvas)
    }
  }

  /// Applies `OP_UPDATE_STATE` strictly to text/input state records without clobbering Layer-0 props or input config.
  private func applyStateOnly(to view: DirectNodeView, kind: DirectKind, props: DirectPropSet) {
    switch kind {
    case .text:
      if props.textSeen, let tv = view as? DirectTextView {
        tv.applyText(from: props)
      }
    case .input:
      if let iv = view as? DirectInputView {
        iv.applyStateText(from: props)
      }
    default:
      break
    }
  }

  private func applyAllProps(to view: DirectNodeView, kind: DirectKind, props: DirectPropSet) {
    DirectStyleApplier.applyCommon(to: view, props: props)

    // Metadata props carried by child rows (Record 88 ListItem, Record 90 SwipeRole)
    if props.views.hasListItem {
      view.directState.hasListItem = true
      view.directState.listRole = props.views.listRole
      view.directState.listItemIndex = props.views.listItemIndex
      view.directState.listItemKey = props.views.listItemKey
      if let list = view.superview as? DirectListView { markDirtyList(list) }
    } else if view.directState.hasListItem {
      view.directState.hasListItem = false
      view.directState.listRole = 0
      view.directState.listItemIndex = -1
      view.directState.listItemKey = nil
      if let list = view.superview as? DirectListView { markDirtyList(list) }
    }
    if props.views.hasSwipeRole {
      let prevRole = view.directState.swipeRole
      view.directState.swipeRole = props.views.swipeRole
      if prevRole != props.views.swipeRole, let swipe = view.superview as? DirectSwipeRowView {
        swipe.refreshSwipeChildVisuals()
      }
    } else if view.directState.swipeRole != 0 {
      view.directState.swipeRole = 0
      if view.directState.swipeOverridesAlpha || view.directState.swipeOverridesTransform {
        view.directState.swipeOverridesAlpha = false
        view.directState.swipeOverridesTransform = false
        view.directState.swipeOverrideTransform = .identity
        let effOpacity = (view.directState.motionMask & (1 << 1)) != 0
          ? view.directState.motionOpacity
          : view.directState.opacity
        view.alpha = CGFloat(max(0, min(1, effOpacity)))
        DirectStyleApplier.applyEffectiveTransform(to: view)
      }
      if let swipe = view.superview as? DirectSwipeRowView {
        swipe.refreshSwipeChildVisuals()
      }
    }

    switch kind {
    case .text:
      if props.textSeen, let tv = view as? DirectTextView {
        tv.applyText(from: props)
      }
    case .scroll:
      if props.scrollTouched, let sv = view as? DirectScrollView {
        sv.applyScrollProps(from: props)
      }
    case .list:
      if props.views.hasListConfig, let lv = view as? DirectListView {
        lv.applyListConfig(from: props)
        markDirtyList(lv)
      }
    case .swipeRow:
      if props.views.hasSwipeConfig, let sr = view as? DirectSwipeRowView {
        sr.applySwipeConfig(from: props)
      }
    case .input:
      if props.views.touched, let iv = view as? DirectInputView {
        iv.applyInputProps(from: props)
      }
    case .switchControl:
      if props.views.touched, let sw = view as? DirectSwitchView {
        sw.applySwitchProps(from: props)
      }
    case .progress:
      if props.views.touched, let sp = view as? DirectSpinnerView {
        sp.applySpinnerProps(from: props)
      }
    case .image:
      if props.views.touched, let img = view as? DirectImageView {
        img.applyImageProps(from: props)
      }
    case .blur:
      if props.views.blurSeen, let blur = view as? DirectBlurView {
        blur.applyBlurProps(from: props)
      }
    case .directPlugin:
      if props.views.pluginSeen, let host = view as? DirectPluginHostView {
        host.applyPluginProps(
          typeId: props.views.pluginType,
          ints: props.views.pluginInts,
          floats: props.views.pluginFloats,
          strings: props.views.pluginStrings
        )
      }
    case .canvas:
      if props.views.canvasSeen, let canvas = view as? DirectCanvasView {
        canvas.applyCommands(ops: props.views.canvasOps, floats: props.views.canvasFloats)
      }
    case .modal:
      if props.views.modalSeen, let modal = view as? DirectModalView {
        modal.applyModalProps(from: props)
      }
    case .screen:
      if props.nav.touched, let sc = view as? DirectScreenView {
        sc.applyScreenProps(from: props)
        if let stack = sc.stack { markDirtyStack(stack) }
      }
    case .header:
      if props.nav.touched, let hdr = view as? DirectHeaderView {
        hdr.applyHeaderProps(from: props)
      }
    case .headerSlot:
      if props.nav.touched, let slot = view as? DirectHeaderSlotView {
        slot.applySlotProps(from: props)
      }
    case .tabs:
      if props.nav.touched, let tabs = view as? DirectTabsView {
        tabs.applyTabsProps(from: props)
        markDirtyTabs(tabs)
      }
    case .tab:
      if props.nav.touched, let tab = view as? DirectTabView {
        tab.applyTabProps(from: props)
        if let tabs = tab.tabs { markDirtyTabs(tabs) }
      }
    case .toolbar:
      if props.nav.touched, let tb = view as? SvelteToolbarDirectView {
        tb.applyToolbarProps(from: props)
      }
    case .toolbarItem:
      if props.nav.touched, let ti = view as? SvelteToolbarDirectItemView {
        ti.applyToolbarItemProps(from: props)
      }
    default:
      break
    }
  }

  // MARK: - Hierarchy & Slot Table Operations

  private func insertChild(parentTag: Int32, childTag: Int32, at index: Int, surfaceId: Int32) {
    guard let child = view(forTag: childTag) else { return }

    // Root attachment to surface
    if !DirectHandle.isDirectTag(parentTag) {
      rootView.surfaceId = surfaceId
      if child.superview !== rootView {
        child.removeFromSuperview()
        let clamped = max(0, min(index, rootView.subviews.count))
        rootView.insertSubview(child, at: clamped)
      }
      return
    }

    guard let parent = view(forTag: parentTag) else { return }

    // Semantic navigation parent-child relationships (UIKit controllers own their views)
    if let stack = parent as? DirectStackView, let screen = child as? DirectScreenView {
      stack.insertScreen(screen, at: index)
      markDirtyStack(stack)
      return
    }
    if let screen = parent as? DirectScreenView, let header = child as? DirectHeaderView {
      screen.registerHeader(header)
      return
    }
    if let screen = parent as? DirectScreenView, let toolbar = child as? SvelteToolbarDirectView {
      screen.registerToolbar(toolbar)
      return
    }
    if let header = parent as? DirectHeaderView, let slot = child as? DirectHeaderSlotView {
      header.addSlot(slot)
      return
    }
    if let tabs = parent as? DirectTabsView, let tab = child as? DirectTabView {
      tabs.insertTab(tab, at: index)
      markDirtyTabs(tabs)
      return
    }
    if let toolbar = parent as? SvelteToolbarDirectView, let item = child as? SvelteToolbarDirectItemView {
      toolbar.addItem(item, at: index)
      return
    }
    if let toolbar = parent as? SvelteToolbarDirectView, let slot = child as? DirectHeaderSlotView {
      toolbar.setCenterSlot(slot)
      return
    }

    // Standard UIView hierarchy routed through `directChildContainer` (Mutant #14 & #18 safe!)
    let container = parent.directChildContainer
    if child.superview !== container {
      child.removeFromSuperview()
    }
    let clamped = max(0, min(index, container.subviews.count))
    container.insertSubview(child, at: clamped)

    if let list = parent as? DirectListView { markDirtyList(list) }
    else if let sv = parent as? DirectScrollView { markDirtyScroll(sv) }
  }

  private func removeChild(parentTag: Int32, childTag: Int32) {
    guard let child = view(forTag: childTag) else { return }

    if let parent = view(forTag: parentTag) {
      if let stack = parent as? DirectStackView, let screen = child as? DirectScreenView {
        stack.removeScreen(screen)
        markDirtyStack(stack)
        return
      }
      if let screen = parent as? DirectScreenView, let header = child as? DirectHeaderView {
        if header.screen === screen { screen.registerHeader(nil) }
        return
      }
      if let screen = parent as? DirectScreenView, let toolbar = child as? SvelteToolbarDirectView {
        if toolbar.screen === screen { screen.registerToolbar(nil) }
        return
      }
      if let header = parent as? DirectHeaderView, let slot = child as? DirectHeaderSlotView {
        header.removeSlot(slot)
        return
      }
      if let tabs = parent as? DirectTabsView, let tab = child as? DirectTabView {
        tabs.removeTab(tab)
        markDirtyTabs(tabs)
        return
      }
      if let toolbar = parent as? SvelteToolbarDirectView, let item = child as? SvelteToolbarDirectItemView {
        toolbar.removeItem(item)
        return
      }
      if let toolbar = parent as? SvelteToolbarDirectView, let slot = child as? DirectHeaderSlotView {
        if slot.toolbar === toolbar { toolbar.setCenterSlot(nil) }
        return
      }
      if let list = parent as? DirectListView { markDirtyList(list) }
      else if let sv = parent as? DirectScrollView { markDirtyScroll(sv) }
    }

    child.removeFromSuperview()
  }

  private func deleteView(tag: Int32) {
    motionHost.onViewDeleted(tag: tag)
    gestureHost.onViewDeleted(tag: tag)

    guard let v = removeViewByTag(tag: tag) else {
      if DirectHandle.isDirectTag(tag) {
        enqueueReclaim(slot: Int32(DirectHandle.slotOf(tag)))
      }
      return
    }

    let slot = Int32(DirectHandle.slotOf(tag))
    v.directState.exiting = true
    // Hard Invariant (Mutant #16): hide EXITING view immediately from VoiceOver!
    v.accessibilityElementsHidden = true

    // Hard Invariant (Mutant #13): pin presenting/dismissing modal via inline `exitingSlot` until UIKit dismiss completes!
    if let modal = v as? DirectModalView, modal.needsExitPinning {
      modal.directState.exitingSlot = slot
      heldViews.append(modal)
      modal.beginDeleteDismissal { [weak self] in
        guard let self else { return }
        if let idx = self.heldViews.firstIndex(where: { $0 === modal }) {
          self.heldViews.remove(at: idx)
        }
        let heldSlot = modal.directState.exitingSlot
        modal.directState.exitingSlot = -1
        modal.removeFromSuperview()
        if heldSlot >= 0 {
          self.enqueueReclaim(slot: heldSlot)
        }
      }
      return
    }

    if let pluginHost = v as? DirectPluginHostView {
      pluginHost.onDestroy()
    }
    v.directWillUnmount()
    v.removeFromSuperview()
    tryPoolView(v)
    if DirectHandle.isDirectTag(tag) {
      enqueueReclaim(slot: slot)
    }
  }

  private func tryPoolView(_ v: DirectNodeView) {
    let kind = v.directState.kind
    switch kind {
    case .view:
      guard let dv = v as? DirectView, viewPool.count < Self.kMaxViewPool else { return }
      dv.prepareForDirectPoolReuse()
      dv.directState.resetForPoolReuse(tag: 0, kind: .view)
      viewPool.append(dv)
    case .text:
      guard let tv = v as? DirectTextView, textPool.count < Self.kMaxTextPool else { return }
      tv.prepareForDirectPoolReuse()
      tv.directState.resetForPoolReuse(tag: 0, kind: .text)
      textPool.append(tv)
    case .image:
      guard let iv = v as? DirectImageView, imagePool.count < Self.kMaxImagePool else { return }
      iv.prepareForDirectPoolReuse()
      iv.directState.resetForPoolReuse(tag: 0, kind: .image)
      imagePool.append(iv)
    case .scroll:
      guard type(of: v) == DirectScrollView.self,
            let sv = v as? DirectScrollView,
            !sv.isDragging && !sv.isDecelerating,
            scrollPool.count < Self.kMaxScrollPool else { return }
      sv.prepareForDirectPoolReuse()
      sv.directState.resetForPoolReuse(tag: 0, kind: .scroll)
      scrollPool.append(sv)
    default:
      break
    }
  }

  private func putView(tag: Int32, view: DirectNodeView) {
    guard DirectHandle.isDirectTag(tag) else { return }
    let slot = DirectHandle.slotOf(tag)
    if slot >= directViews.count {
      var next = directViews.count
      while next <= slot { next <<= 1 }
      directViews.append(contentsOf: repeatElement(nil, count: next - directViews.count))
      directTags.append(contentsOf: repeatElement(0, count: next - directTags.count))
    }
    if directViews[slot] == nil { directCount += 1 }
    directViews[slot] = view
    directTags[slot] = tag
  }

  private func removeViewByTag(tag: Int32) -> DirectNodeView? {
    guard DirectHandle.isDirectTag(tag) else { return nil }
    let slot = DirectHandle.slotOf(tag)
    guard slot < directViews.count, directTags[slot] == tag else { return nil }
    let v = directViews[slot]
    directViews[slot] = nil
    directTags[slot] = 0
    if v != nil { directCount = max(0, directCount - 1) }
    return v
  }

  private func enqueueReclaim(slot: Int32) {
    reclaimLock.lock()
    reclaimedSlots.append(slot)
    reclaimLock.unlock()
  }

  private func markDirtyStack(_ stack: DirectStackView) {
    if !dirtyStacks.contains(where: { $0 === stack }) { dirtyStacks.append(stack) }
  }
  private func markDirtyTabs(_ tabs: DirectTabsView) {
    if !dirtyTabs.contains(where: { $0 === tabs }) { dirtyTabs.append(tabs) }
  }
  private func markDirtyList(_ list: DirectListView) {
    if !dirtyLists.contains(where: { $0 === list }) { dirtyLists.append(list) }
  }
  private func markDirtyScroll(_ sv: DirectScrollView) {
    if !dirtyScrolls.contains(where: { $0 === sv }) { dirtyScrolls.append(sv) }
  }

  // MARK: - Imperative Commands

  private func executeCommand(tag: Int32, name: String, args: [Any]) {
    guard let v = view(forTag: tag) else { return }
    func num(_ idx: Int, _ def: Double = 0) -> Double {
      idx < args.count ? ((args[idx] as? NSNumber)?.doubleValue ?? def) : def
    }
    func flag(_ idx: Int, _ def: Bool = true) -> Bool {
      idx < args.count ? ((args[idx] as? Bool) ?? def) : def
    }

    switch name {
    case "focus":
      (v as? DirectInputView)?.focus()
    case "blur":
      (v as? DirectInputView)?.blur()
    case "setTextAndSelection":
      if let iv = v as? DirectInputView {
        let evCnt = Int32(num(0, 0))
        let txt = args.count > 1 ? (args[1] as? String) : nil
        let start = Int(num(2, -1))
        let end = Int(num(3, -1))
        iv.setTextAndSelection(eventCount: evCnt, text: txt, start: start, end: end)
      }
    case "scrollTo":
      if let sv = v as? DirectScrollView {
        sv.scrollTo(x: CGFloat(num(0, 0)), y: CGFloat(num(1, 0)), animated: flag(2, true))
      }
    case "scrollToEnd":
      if let sv = v as? DirectScrollView {
        sv.scrollToEnd(animated: flag(0, true))
      }
    case "flashScrollIndicators":
      (v as? UIScrollView)?.flashScrollIndicators()
    case "scrollToIndex":
      if let lv = v as? DirectListView {
        lv.scrollToListIndex(Int32(num(0, 0)), align: Float(num(1, 0)))
      }
    case "close":
      (v as? DirectSwipeRowView)?.snapClosed(animated: flag(0, true))
    default:
      break
    }
  }
}
