import UIKit

/// Single-line `UITextField` subclass named `SvelteEngineTextField` so `a11y.ts` (`/TextField/`) recognizes it.
@objc(SvelteEngineTextField)
public final class SvelteEngineTextField: UITextField {
  var textInsets = UIEdgeInsets(top: 4, left: 0, bottom: 4, right: 0)

  public override func textRect(forBounds bounds: CGRect) -> CGRect {
    bounds.inset(by: textInsets)
  }

  public override func editingRect(forBounds bounds: CGRect) -> CGRect {
    bounds.inset(by: textInsets)
  }
}

/// Multiline `UITextView` subclass named `SvelteEngineTextView` so `a11y.ts` (`/TextView/`) recognizes it.
@objc(SvelteEngineTextView)
public final class SvelteEngineTextView: UITextView {
  let placeholderLabel = UILabel()

  public override init(frame: CGRect, textContainer: NSTextContainer?) {
    super.init(frame: frame, textContainer: textContainer)
    backgroundColor = .clear
    textContainerInset = UIEdgeInsets(top: 8, left: 0, bottom: 8, right: 0)
    self.textContainer.lineFragmentPadding = 0
    placeholderLabel.numberOfLines = 0
    placeholderLabel.isUserInteractionEnabled = false
    placeholderLabel.isAccessibilityElement = false
    addSubview(placeholderLabel)
  }

  required init?(coder: NSCoder) {
    fatalError("SvelteEngineTextView does not support NSCoder")
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    let inset = textContainerInset
    let maxW = max(0, bounds.width - inset.left - inset.right)
    let fit = placeholderLabel.sizeThatFits(CGSize(width: maxW, height: .greatestFiniteMagnitude))
    placeholderLabel.frame = CGRect(x: inset.left, y: inset.top, width: maxW, height: fit.height)
  }
}

/// Direct Engine text input host (`Kind::kInput`).
/// Preserves active Arabic/CJK IME composition (`markedTextRange != nil`) and tracks monotonic
/// `nativeEventCount` so stale JS echoes are ignored.
public final class DirectInputView: UIView, DirectNodeView, UITextFieldDelegate, UITextViewDelegate {
  public let directState: DirectNodeState

  private var textField: SvelteEngineTextField?
  private var textView: SvelteEngineTextView?
  private var isMultiline = false
  private var isEditable = true
  private var maxLength: Int = -1
  private var submitBehavior: Int32 = 0
  private var emitContentSize = false
  private var emitScroll = false
  private var nativeEventCount: Int32 = 0
  private var lastContentSize: CGSize = .zero
  private var didAutoFocus = false
  private var selectTextOnFocus = false
  private var baseTextColor: UIColor = .label
  private var motionTextColorArgb: Int32? = nil
  private var layoutRtl: Bool = false
  private var textAlignCode: Int32 = 0
  private var writingDirectionCode: Int32 = 0
  private var currentFont: UIFont = UIFont.systemFont(ofSize: 14)
  private var currentPlaceholder: String? = nil
  private var currentPlaceholderColor: UIColor = .placeholderText
  private var a11yIsElement: Bool = true
  private var a11yIdentifier: String? = nil
  private var a11yLabel: String? = nil
  private var a11yHint: String? = nil
  private var a11yTraits: UIAccessibilityTraits = []
  private var a11yValue: String? = nil
  private var a11yCustomActions: [UIAccessibilityCustomAction]? = nil

  public init(tag: Int32, rtl: Bool = DirectMountingManager.shared.currentRtl) {
    self.directState = DirectNodeState(tag: tag, kind: .input)
    self.layoutRtl = rtl
    super.init(frame: .zero)
    isAccessibilityElement = false
    ensureField(multiline: false)
  }

  required init?(coder: NSCoder) {
    fatalError("DirectInputView does not support NSCoder")
  }

  public var activeControl: UIView {
    (isMultiline ? textView : textField) ?? self
  }

  public func syncControlAccessibility(
    isElement: Bool,
    identifier: String?,
    label: String?,
    hint: String?,
    traits: UIAccessibilityTraits,
    value: String?,
    customActions: [UIAccessibilityCustomAction]?
  ) {
    a11yIsElement = isElement
    a11yIdentifier = identifier
    a11yLabel = label
    a11yHint = hint
    a11yTraits = traits
    a11yValue = value
    a11yCustomActions = customActions
    applyStoredAccessibilityToActiveControl()
  }

  private func applyStoredAccessibilityToActiveControl() {
    let ctrl = activeControl
    guard ctrl !== self else { return }
    ctrl.isAccessibilityElement = a11yIsElement
    ctrl.accessibilityIdentifier = a11yIdentifier
    ctrl.accessibilityLabel = a11yLabel
    ctrl.accessibilityHint = a11yHint
    ctrl.accessibilityTraits = a11yTraits
    if let v = a11yValue { ctrl.accessibilityValue = v }
    ctrl.accessibilityCustomActions = a11yCustomActions
  }

  public func directDidUpdateLayout() {
    let inset = UIEdgeInsets(
      top: directState.padT, left: directState.padL, bottom: directState.padB, right: directState.padR)
    let size = bounds.size
    if let tf = textField {
      tf.bounds = CGRect(origin: .zero, size: size)
      tf.center = CGPoint(x: size.width * 0.5, y: size.height * 0.5)
      tf.textInsets = UIEdgeInsets(
        top: max(4, inset.top), left: inset.left, bottom: max(4, inset.bottom), right: inset.right)
    }
    if let tv = textView {
      tv.bounds = CGRect(origin: .zero, size: size)
      tv.center = CGPoint(x: size.width * 0.5, y: size.height * 0.5)
      tv.textContainerInset = UIEdgeInsets(
        top: max(8, inset.top), left: inset.left, bottom: max(8, inset.bottom), right: inset.right)
    }
  }

  public func directWillUnmount() {
    textField?.resignFirstResponder()
    textView?.resignFirstResponder()
  }

  public func applyInputProps(from props: DirectPropSet) {
    let v = props.views
    ensureField(multiline: v.multiline)

    isEditable = v.editable
    maxLength = Int(v.maxLength)
    submitBehavior = v.submitBehavior
    selectTextOnFocus = v.selectTextOnFocus
    if v.onContentSizeChange >= 0 { emitContentSize = (v.onContentSizeChange == 1) }
    if v.onScroll >= 0 { emitScroll = (v.onScroll == 1) }

    // Font & colors (honoring Dynamic Type allowFontScaling + maxFontScale)
    let rawScale: Float = v.allowFontScaling
      ? Float(max(0.5, min(4.0, UIFont.preferredFont(forTextStyle: .body, compatibleWith: traitCollection).pointSize / 17.0)))
      : 1.0
    let effFontScale: Float = (v.allowFontScaling && v.maxFontScale.isFinite && v.maxFontScale >= 1.0)
      ? min(rawScale, v.maxFontScale)
      : rawScale
    let font = buildInputFont(sizePt: max(1, v.fontSize * effFontScale), weight: v.weight, italic: v.italic, family: v.family)
    baseTextColor = v.hasColor ? uiColorFromArgb(v.color) : UIColor.label
    let textColor = motionTextColorArgb.map(uiColorFromArgb) ?? baseTextColor
    let placeholderColor = v.hasPlaceholderColor ? uiColorFromArgb(v.placeholderColor) : UIColor.placeholderText
    currentFont = font
    currentPlaceholder = v.placeholder
    currentPlaceholderColor = placeholderColor
    textAlignCode = v.textAlign
    writingDirectionCode = v.writingDirection
    let kbType = uiKeyboardType(from: v.keyboard)
    let capType = uiAutoCap(from: v.capitalize)
    let corrType = uiAutoCorrect(from: v.autoCorrect)
    let retType = uiReturnKey(from: v.returnKey)
    let contentType = uiContentType(from: v.autoComplete)

    if let tf = textField {
      tf.font = font
      tf.textColor = textColor
      tf.isSecureTextEntry = v.secure
      tf.isEnabled = v.editable
      tf.keyboardType = kbType
      tf.autocapitalizationType = capType
      tf.autocorrectionType = corrType
      tf.returnKeyType = retType
      tf.textContentType = contentType
      if v.hasCursorColor { tf.tintColor = uiColorFromArgb(v.cursorColor) }
      else if v.hasSelectionColor { tf.tintColor = uiColorFromArgb(v.selectionColor) }
      syncDirectionAndAlignment()
      applyEchoProtectedText(to: tf, propText: v.propText, propCount: v.propCount, stateText: v.stateText, stateCount: v.stateCount)
      if v.selectionCode == 1 {
        applySelection(to: tf, start: Int(v.selectionStart), end: Int(v.selectionEnd))
      }
    } else if let tv = textView {
      tv.font = font
      tv.textColor = textColor
      tv.isSecureTextEntry = v.secure
      tv.isEditable = v.editable
      tv.keyboardType = kbType
      tv.autocapitalizationType = capType
      tv.autocorrectionType = corrType
      tv.returnKeyType = retType
      tv.textContentType = contentType
      if v.hasCursorColor { tv.tintColor = uiColorFromArgb(v.cursorColor) }
      else if v.hasSelectionColor { tv.tintColor = uiColorFromArgb(v.selectionColor) }
      syncDirectionAndAlignment()
      applyEchoProtectedText(to: tv, propText: v.propText, propCount: v.propCount, stateText: v.stateText, stateCount: v.stateCount)
      tv.placeholderLabel.isHidden = !(tv.text?.isEmpty ?? true)
      if v.selectionCode == 1 {
        applySelection(to: tv, start: Int(v.selectionStart), end: Int(v.selectionEnd))
      }
    }

    if v.autoFocus && !didAutoFocus {
      didAutoFocus = true
      DispatchQueue.main.async { [weak self] in
        self?.focus()
      }
    }
  }

  /// Applies or clears a UI-thread MotionGraph `textColor` override (propCode 19).
  public func setMotionTextColor(_ argb: Int32?) {
    if motionTextColorArgb == argb { return }
    motionTextColorArgb = argb
    let eff = argb.map(uiColorFromArgb) ?? baseTextColor
    textField?.textColor = eff
    textView?.textColor = eff
  }

  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    DirectStyleApplier.hitTestNonContainer(
      self, point: point, with: event,
      isSelfView: { _ in true },
      boxOnlyReturnsSuperHit: true
    ) {
      super.hitTest(point, with: event)
    }
  }

  /// Applies `OP_UPDATE_STATE` (Record 48 text + eventCount) without resetting any input props/styles.
  public func applyStateText(from props: DirectPropSet) {
    let v = props.views
    if let tf = textField {
      applyEchoProtectedText(to: tf, propText: nil, propCount: -1, stateText: v.stateText, stateCount: v.stateCount)
    } else if let tv = textView {
      applyEchoProtectedText(to: tv, propText: nil, propCount: -1, stateText: v.stateText, stateCount: v.stateCount)
      tv.placeholderLabel.isHidden = !(tv.text?.isEmpty ?? true)
    }
  }

  // MARK: - Commands (`focus`, `blur`, `setTextAndSelection`)

  public func focus() {
    if isMultiline { textView?.becomeFirstResponder() }
    else { textField?.becomeFirstResponder() }
  }

  public func blur() {
    textField?.resignFirstResponder()
    textView?.resignFirstResponder()
  }

  public func setTextAndSelection(eventCount: Int32, text: String?, start: Int, end: Int) {
    if let tf = textField {
      if let text, tf.markedTextRange == nil, eventCount >= nativeEventCount {
        tf.text = text
      }
      if start >= 0 && end >= start {
        applySelection(to: tf, start: start, end: end)
      }
    } else if let tv = textView {
      if let text, tv.markedTextRange == nil, eventCount >= nativeEventCount {
        tv.text = text
        tv.placeholderLabel.isHidden = !text.isEmpty
      }
      if start >= 0 && end >= start {
        applySelection(to: tv, start: start, end: end)
      }
    }
  }

  // MARK: - IME Echo Guard

  private func applyEchoProtectedText(
    to input: UITextInput & UIView,
    propText: String?,
    propCount: Int32,
    stateText: String?,
    stateCount: Int32
  ) {
    // Do not overwrite `.text` while an Arabic/CJK IME composition is active.
    guard input.markedTextRange == nil else { return }

    let chosenText: String?
    let chosenCount: Int32
    if let st = stateText, stateCount >= propCount {
      chosenText = st; chosenCount = stateCount
    } else {
      chosenText = propText; chosenCount = propCount
    }
    guard let nextText = chosenText else { return }
    guard chosenCount >= nativeEventCount else { return }

    if let tf = input as? UITextField {
      if tf.text != nextText { tf.text = nextText }
    } else if let tv = input as? UITextView {
      if tv.text != nextText { tv.text = nextText }
    }
  }

  private func applySelection(to input: UITextInput, start: Int, end: Int) {
    guard input.markedTextRange == nil, start >= 0, end >= start else { return }
    guard let p1 = input.position(from: input.beginningOfDocument, offset: start),
          let p2 = input.position(from: input.beginningOfDocument, offset: end) else { return }
    input.selectedTextRange = input.textRange(from: p1, to: p2)
  }

  private func currentSelection(of input: UITextInput) -> (Int32, Int32) {
    guard let range = input.selectedTextRange else { return (0, 0) }
    let s = input.offset(from: input.beginningOfDocument, to: range.start)
    let e = input.offset(from: input.beginningOfDocument, to: range.end)
    return (Int32(max(0, s)), Int32(max(0, e)))
  }

  // MARK: - UITextFieldDelegate

  @objc private func textFieldDidChange(_ tf: UITextField) {
    nativeEventCount += 1
    let sel = currentSelection(of: tf)
    SvelteDirectBridge.dispatchInputEvent(
      forTag: directState.tag, kind: 0, eventCount: nativeEventCount,
      selStart: sel.0, selEnd: sel.1, text: tf.text ?? "")
  }

  public func textFieldDidBeginEditing(_ textField: UITextField) {
    if selectTextOnFocus { textField.selectAll(nil) }
    SvelteDirectBridge.dispatchInputEvent(
      forTag: directState.tag, kind: 1, eventCount: nativeEventCount, selStart: 0, selEnd: 0, text: nil)
  }

  public func textFieldDidEndEditing(_ textField: UITextField) {
    let txt = textField.text ?? ""
    SvelteDirectBridge.dispatchInputEvent(
      forTag: directState.tag, kind: 3, eventCount: nativeEventCount, selStart: 0, selEnd: 0, text: txt)
    SvelteDirectBridge.dispatchInputEvent(
      forTag: directState.tag, kind: 2, eventCount: nativeEventCount, selStart: 0, selEnd: 0, text: nil)
  }

  public func textFieldShouldReturn(_ textField: UITextField) -> Bool {
    let txt = textField.text ?? ""
    // Wire enum matches TS/Android: 0=default (blurAndSubmit for single-line), 1=submit, 2=blurAndSubmit, 3=newline.
    let effective = submitBehavior == 0 ? 2 : submitBehavior
    if effective == 1 || effective == 2 {
      SvelteDirectBridge.dispatchInputEvent(
        forTag: directState.tag, kind: 4, eventCount: nativeEventCount, selStart: 0, selEnd: 0, text: txt)
    }
    if effective == 2 {
      textField.resignFirstResponder()
    }
    return false
  }

  public func textField(
    _ textField: UITextField,
    shouldChangeCharactersIn range: NSRange,
    replacementString string: String
  ) -> Bool {
    guard isEditable else { return false }
    let keyName = string.isEmpty ? "Backspace" : (string == "\n" ? "Enter" : string)
    SvelteDirectBridge.dispatchInputEvent(
      forTag: directState.tag, kind: 5, eventCount: nativeEventCount, selStart: 0, selEnd: 0, text: keyName)
    if maxLength >= 0 && textField.markedTextRange == nil {
      let cur = textField.text ?? ""
      if let r = Range(range, in: cur) {
        let next = cur.replacingCharacters(in: r, with: string)
        if next.count > maxLength { return false }
      }
    }
    return true
  }

  // MARK: - UITextViewDelegate

  public func textViewDidChange(_ textView: UITextView) {
    nativeEventCount += 1
    if let tv = textView as? SvelteEngineTextView {
      tv.placeholderLabel.isHidden = !tv.text.isEmpty
    }
    let sel = currentSelection(of: textView)
    SvelteDirectBridge.dispatchInputEvent(
      forTag: directState.tag, kind: 0, eventCount: nativeEventCount,
      selStart: sel.0, selEnd: sel.1, text: textView.text ?? "")
    reportContentSizeIfChanged(textView)
  }

  public func textViewDidBeginEditing(_ textView: UITextView) {
    if selectTextOnFocus { textView.selectAll(nil) }
    SvelteDirectBridge.dispatchInputEvent(
      forTag: directState.tag, kind: 1, eventCount: nativeEventCount, selStart: 0, selEnd: 0, text: nil)
  }

  public func textViewDidEndEditing(_ textView: UITextView) {
    let txt = textView.text ?? ""
    SvelteDirectBridge.dispatchInputEvent(
      forTag: directState.tag, kind: 3, eventCount: nativeEventCount, selStart: 0, selEnd: 0, text: txt)
    SvelteDirectBridge.dispatchInputEvent(
      forTag: directState.tag, kind: 2, eventCount: nativeEventCount, selStart: 0, selEnd: 0, text: nil)
  }

  public func textViewDidChangeSelection(_ textView: UITextView) {
    let sel = currentSelection(of: textView)
    SvelteDirectBridge.dispatchInputEvent(
      forTag: directState.tag, kind: 6, eventCount: nativeEventCount, selStart: sel.0, selEnd: sel.1, text: nil)
  }

  public func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
    guard isEditable else { return false }
    let keyName = text.isEmpty ? "Backspace" : (text == "\n" ? "Enter" : text)
    SvelteDirectBridge.dispatchInputEvent(
      forTag: directState.tag, kind: 5, eventCount: nativeEventCount, selStart: 0, selEnd: 0, text: keyName)
    if text == "\n" && (submitBehavior == 1 || submitBehavior == 2) {
      SvelteDirectBridge.dispatchInputEvent(
        forTag: directState.tag, kind: 4, eventCount: nativeEventCount, selStart: 0, selEnd: 0, text: textView.text ?? "")
      if submitBehavior == 2 { textView.resignFirstResponder() }
      return false
    }
    if maxLength >= 0 && textView.markedTextRange == nil {
      let cur = textView.text ?? ""
      if let r = Range(range, in: cur) {
        let next = cur.replacingCharacters(in: r, with: text)
        if next.count > maxLength { return false }
      }
    }
    return true
  }

  public func scrollViewDidScroll(_ scrollView: UIScrollView) {
    guard emitScroll else { return }
    SvelteDirectBridge.dispatchInputScroll(
      forTag: directState.tag,
      offsetX: Float(scrollView.contentOffset.x),
      offsetY: Float(scrollView.contentOffset.y),
      viewportW: Float(scrollView.bounds.width),
      viewportH: Float(scrollView.bounds.height),
      timestampMs: CACurrentMediaTime() * 1000.0
    )
  }

  private func reportContentSizeIfChanged(_ tv: UITextView) {
    guard emitContentSize else { return }
    let sz = tv.sizeThatFits(CGSize(width: max(1, tv.bounds.width), height: .greatestFiniteMagnitude))
    if abs(sz.width - lastContentSize.width) > 0.5 || abs(sz.height - lastContentSize.height) > 0.5 {
      lastContentSize = sz
      SvelteDirectBridge.dispatchInputContentSize(
        forTag: directState.tag, width: Float(sz.width), height: Float(sz.height))
    }
  }

  private func ensureField(multiline: Bool) {
    if multiline == isMultiline && ((multiline && textView != nil) || (!multiline && textField != nil)) {
      return
    }
    let preservedText = isMultiline ? textView?.text : textField?.text
    textField?.removeFromSuperview()
    textField = nil
    textView?.removeFromSuperview()
    textView = nil
    isMultiline = multiline

    if multiline {
      let tv = SvelteEngineTextView(frame: bounds)
      tv.delegate = self
      tv.text = preservedText
      addSubview(tv)
      textView = tv
    } else {
      let tf = SvelteEngineTextField(frame: bounds)
      tf.delegate = self
      tf.addTarget(self, action: #selector(textFieldDidChange(_:)), for: .editingChanged)
      tf.text = preservedText
      addSubview(tf)
      textField = tf
    }
    applyStoredAccessibilityToActiveControl()
    syncDirectionAndAlignment()
    directDidUpdateLayout()
  }

  /// Applies an explicit layout direction from `DirectMountingManager.applyDirection(rtl:)` to
  /// both single-line `UITextField` and multiline `UITextView` (+ placeholder), honoring explicit
  /// `textAlign` and `writingDirection` props when set (#203).
  public func applyDirection(rtl: Bool) {
    layoutRtl = rtl
    syncDirectionAndAlignment()
  }

  private var effectiveRtl: Bool {
    switch writingDirectionCode {
    case 1: return false
    case 2: return true
    default: return layoutRtl
    }
  }

  private func syncDirectionAndAlignment() {
    let rtl = effectiveRtl
    let attr: UISemanticContentAttribute = rtl ? .forceRightToLeft : .forceLeftToRight
    let alignment = resolvedAlignment(rtl: rtl)
    let writingDir: NSWritingDirection = rtl ? .rightToLeft : .leftToRight
    let textColor = motionTextColorArgb.map(uiColorFromArgb) ?? baseTextColor

    if semanticContentAttribute != attr {
      semanticContentAttribute = attr
    }

    let pStyle = NSMutableParagraphStyle()
    pStyle.alignment = alignment
    pStyle.baseWritingDirection = writingDir

    if let tf = textField {
      if tf.semanticContentAttribute != attr {
        tf.semanticContentAttribute = attr
      }
      tf.textAlignment = alignment
      if tf.markedTextRange == nil {
        var defaultAttrs = tf.defaultTextAttributes
        defaultAttrs[.font] = currentFont
        defaultAttrs[.foregroundColor] = textColor
        defaultAttrs[.paragraphStyle] = pStyle
        tf.defaultTextAttributes = defaultAttrs
        tf.font = currentFont
        tf.textColor = textColor
        tf.textAlignment = alignment
      }
      if let ph = currentPlaceholder {
        tf.attributedPlaceholder = NSAttributedString(
          string: ph,
          attributes: [
            .foregroundColor: currentPlaceholderColor,
            .font: currentFont,
            .paragraphStyle: pStyle,
          ]
        )
      } else {
        tf.attributedPlaceholder = nil
      }
      tf.setNeedsLayout()
    } else if let tv = textView {
      if tv.semanticContentAttribute != attr {
        tv.semanticContentAttribute = attr
      }
      tv.textAlignment = alignment
      if tv.markedTextRange == nil {
        var typing = tv.typingAttributes
        typing[.font] = currentFont
        typing[.foregroundColor] = textColor
        typing[.paragraphStyle] = pStyle
        tv.typingAttributes = typing
      }
      if tv.placeholderLabel.semanticContentAttribute != attr {
        tv.placeholderLabel.semanticContentAttribute = attr
      }
      tv.placeholderLabel.textAlignment = alignment
      if let ph = currentPlaceholder {
        tv.placeholderLabel.attributedText = NSAttributedString(
          string: ph,
          attributes: [
            .foregroundColor: currentPlaceholderColor,
            .font: currentFont,
            .paragraphStyle: pStyle,
          ]
        )
      } else {
        tv.placeholderLabel.attributedText = nil
      }
      tv.setNeedsLayout()
    }
  }

  // MARK: - Helpers

  private func buildInputFont(sizePt: Float, weight: Int32, italic: Bool, family: String?) -> UIFont {
    let sz = CGFloat(max(1, sizePt))
    let w: UIFont.Weight = {
      switch weight {
      case ...150: return weight <= 0 ? .regular : .ultraLight
      case 151...250: return .thin
      case 251...350: return .light
      case 351...450: return .regular
      case 451...550: return .medium
      case 551...650: return .semibold
      case 651...750: return .bold
      case 751...850: return .heavy
      default: return .black
      }
    }()
    var base: UIFont
    if let fam = family, !fam.isEmpty {
      if let custom = UIFont(name: fam, size: sz) {
        base = custom
      } else if !UIFont.fontNames(forFamilyName: fam).isEmpty {
        let desc = UIFontDescriptor(fontAttributes: [
          .family: fam,
          .traits: [UIFontDescriptor.TraitKey.weight: w],
        ])
        base = UIFont(descriptor: desc, size: sz)
      } else {
        base = UIFont.systemFont(ofSize: sz, weight: w)
      }
    } else {
      base = UIFont.systemFont(ofSize: sz, weight: w)
    }
    if italic, let desc = base.fontDescriptor.withSymbolicTraits(base.fontDescriptor.symbolicTraits.union(.traitItalic)) {
      base = UIFont(descriptor: desc, size: sz)
    }
    return base
  }

  private func resolvedAlignment(rtl: Bool) -> NSTextAlignment {
    switch textAlignCode {
    case 1: return .center
    case 2: return .right
    case 3: return .justified
    case 4: return .left
    default: return rtl ? .right : .left
    }
  }

  private func uiKeyboardType(from code: Int32) -> UIKeyboardType {
    // Matches `KEYBOARD_TYPE_CODE` (`src/direct/host.ts`) and `InputRules.kt` bit-for-bit.
    switch code {
    case 1: return .numbersAndPunctuation // numeric
    case 2: return .numberPad             // number-pad
    case 3: return .decimalPad            // decimal-pad
    case 4: return .emailAddress          // email-address
    case 5: return .phonePad              // phone-pad
    case 6: return .asciiCapable          // visible-password
    case 7: return .URL                   // url
    default: return .default
    }
  }

  private func uiAutoCap(from code: Int32) -> UITextAutocapitalizationType {
    switch code {
    case 0: return .none
    case 1: return .allCharacters
    case 2: return .words
    default: return .sentences
    }
  }

  private func uiAutoCorrect(from code: Int32) -> UITextAutocorrectionType {
    switch code {
    case 1: return .yes
    case 2: return .no
    default: return .default
    }
  }

  private func uiReturnKey(from code: Int32) -> UIReturnKeyType {
    // Matches `RETURN_KEY_CODE` (`src/direct/host.ts`) and `EngineInput.kt` bit-for-bit.
    switch code {
    case 0: return .done
    case 1: return .go
    case 2: return .next
    case 3: return .default // none
    case 4: return .default // previous
    case 5: return .search
    case 6: return .send
    default: return .done
    }
  }

  private func uiContentType(from token: String?) -> UITextContentType? {
    guard let token else { return nil }
    switch token {
    case "none", "off": return nil
    case "email", "emailAddress": return .emailAddress
    case "password", "current-password": return .password
    case "newPassword", "new-password", "password-new": return .newPassword
    case "username": return .username
    case "oneTimeCode", "one-time-code", "sms-otp": return .oneTimeCode
    case "telephoneNumber", "tel": return .telephoneNumber
    case "name": return .name
    case "givenName", "name-given": return .givenName
    case "familyName", "name-family": return .familyName
    case "middleName", "name-middle": return .middleName
    case "namePrefix", "name-prefix": return .namePrefix
    case "nameSuffix", "name-suffix": return .nameSuffix
    case "nickname": return .nickname
    case "URL", "url": return .URL
    case "organizationName": return .organizationName
    case "jobTitle": return .jobTitle
    case "fullStreetAddress", "street-address": return .fullStreetAddress
    case "streetAddressLine1": return .streetAddressLine1
    case "streetAddressLine2": return .streetAddressLine2
    case "postalCode", "postal-code": return .postalCode
    case "countryName", "postal-address-country": return .countryName
    case "creditCardNumber", "cc-number": return .creditCardNumber
    default: return nil
    }
  }
}
