/**
 * Wire property encoder for common, accessibility, scroll, input, switch, spinner,
 * image, list, swipe-row, blur, and modal props (`DirectHost -> CommandWriter`).
 * ZERO imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 */

import type { normalizeNavSpec } from "../nav-spec.ts";
import { resolveSourceObject } from "../renderer.ts";
import { parseColorArgb } from "../runtime/color-parse.ts";
import type { CommandWriter } from "./command-wire.ts";
import type { DirectHostContext } from "./host-context.ts";
import {
  ARIA_ROLES_MAP,
  AUTO_CAPITALIZE_CODE,
  IMAGE_CACHE_POLICY_CODE,
  IMPORTANT_A11Y_CODE,
  IMPORTANT_FOR_AUTOFILL_CODE,
  INPUT_TEXT_ALIGN_CODE,
  KEYBOARD_DISMISS_CODE,
  KEYBOARD_TYPE_CODE,
  LIVE_REGION_CODE,
  NAV_TAG_NAMES,
  OVERSCROLL_CODE,
  RESIZE_MODE_CODE,
  resolveFontFamilyForText,
  RETURN_KEY_CODE,
  SNAP_ALIGN_CODE,
  SUBMIT_BEHAVIOR_CODE,
  TEXT_ALIGN_VERTICAL_CODE,
  WRITING_DIR_CODE,
  type NodeRecord,
  type TextInheritedStyle,
} from "./host-types.ts";
import { writeNavRecordCommand } from "./nav-binary.ts";
import type { StyleObject } from "./style-atoms.ts";
import { Kind, StylePropId } from "./wire-constants.ts";

export function encodeCommonAndKindProps(
  writer: CommandWriter,
  ctx: DirectHostContext,
  rec: NodeRecord,
  attrs: Readonly<Record<string, unknown>>,
  style: StyleObject,
  inherited: TextInheritedStyle,
  navSpec: ReturnType<typeof normalizeNavSpec>,
): void {
  const w = writer;
  const tag = rec.tag;

  // Common accessibility & testID props (`data-testid` forwarded via `mergeHostProps`).
  // Every optional prop tracks a clear bit in `rec.prevClearMask` so `set -> undefined/false/[]` cleanly resets C++ state.
  let clearMask = rec.prevClearMask;

  if (typeof attrs.testID === "string") {
    clearMask |= 1 << 0;
    w.beginSetProp(tag, StylePropId.TestId);
    w.putInt(w.addString(attrs.testID));
  } else if ((clearMask & (1 << 0)) !== 0) {
    clearMask &= ~(1 << 0);
    w.unsetProp(tag, StylePropId.TestId);
  }
  const altLabel = rec.kind === Kind.Image && typeof attrs.alt === "string" && attrs.alt.length > 0 ? attrs.alt : undefined;
  const a11yLabel =
    typeof attrs["aria-label"] === "string"
      ? attrs["aria-label"]
      : typeof attrs.accessibilityLabel === "string"
        ? attrs.accessibilityLabel
        : altLabel;
  if (a11yLabel !== undefined) {
    clearMask |= 1 << 1;
    w.beginSetProp(tag, StylePropId.AccessibilityLabel);
    w.putInt(w.addString(a11yLabel));
  } else if ((clearMask & (1 << 1)) !== 0) {
    clearMask &= ~(1 << 1);
    w.unsetProp(tag, StylePropId.AccessibilityLabel);
  }
  // Tri-state wire encoding: 1 = explicit true, 2 = explicit false (disables VoiceOver on iOS leaf views), unset = 0.
  const isAccessible = typeof attrs.accessible === "boolean" ? attrs.accessible : altLabel !== undefined ? true : undefined;
  if (isAccessible !== undefined) {
    clearMask |= 1 << 2;
    w.beginSetProp(tag, StylePropId.Accessible);
    w.putInt(isAccessible ? 1 : 2);
  } else if ((clearMask & (1 << 2)) !== 0) {
    clearMask &= ~(1 << 2);
    w.unsetProp(tag, StylePropId.Accessible);
  }
  if (typeof attrs.accessibilityRole === "string") {
    clearMask |= 1 << 3;
    w.beginSetProp(tag, StylePropId.AccessibilityRole);
    w.putInt(w.addString(attrs.accessibilityRole));
  } else if ((clearMask & (1 << 3)) !== 0) {
    clearMask &= ~(1 << 3);
    w.unsetProp(tag, StylePropId.AccessibilityRole);
  }
  if (typeof attrs.role === "string" && Object.hasOwn(ARIA_ROLES_MAP, attrs.role)) {
    clearMask |= 1 << 4;
    w.beginSetProp(tag, StylePropId.A11yRole);
    w.putInt(ARIA_ROLES_MAP[attrs.role]!);
  } else if ((clearMask & (1 << 4)) !== 0) {
    clearMask &= ~(1 << 4);
    w.unsetProp(tag, StylePropId.A11yRole);
  }
  if (typeof attrs.accessibilityHint === "string") {
    clearMask |= 1 << 5;
    w.beginSetProp(tag, StylePropId.A11yHint);
    w.putInt(w.addString(attrs.accessibilityHint));
  } else if ((clearMask & (1 << 5)) !== 0) {
    clearMask &= ~(1 << 5);
    w.unsetProp(tag, StylePropId.A11yHint);
  }
  const rawVal = attrs.accessibilityValue && typeof attrs.accessibilityValue === "object"
    ? (attrs.accessibilityValue as { min?: unknown; max?: unknown; now?: unknown; text?: unknown })
    : null;
  const ariaMin = typeof attrs["aria-valuemin"] === "number" ? attrs["aria-valuemin"] : typeof rawVal?.min === "number" ? rawVal.min : undefined;
  const ariaMax = typeof attrs["aria-valuemax"] === "number" ? attrs["aria-valuemax"] : typeof rawVal?.max === "number" ? rawVal.max : undefined;
  const ariaNow = typeof attrs["aria-valuenow"] === "number" ? attrs["aria-valuenow"] : typeof rawVal?.now === "number" ? rawVal.now : undefined;
  const ariaValText = typeof attrs["aria-valuetext"] === "string" ? attrs["aria-valuetext"] : typeof rawVal?.text === "string" ? rawVal.text : undefined;
  const valMask =
    (ariaMin !== undefined && Number.isFinite(ariaMin) ? 1 : 0) |
    (ariaMax !== undefined && Number.isFinite(ariaMax) ? 2 : 0) |
    (ariaNow !== undefined && Number.isFinite(ariaNow) ? 4 : 0) |
    (ariaValText !== undefined ? 8 : 0);
  if (valMask !== 0) {
    clearMask |= 1 << 6;
    w.beginSetProp(tag, StylePropId.A11yValue);
    w.putInt(valMask);
    if (valMask & 1) w.putInt(Math.round(ariaMin!));
    if (valMask & 2) w.putInt(Math.round(ariaMax!));
    if (valMask & 4) w.putInt(Math.round(ariaNow!));
    if (valMask & 8) w.putInt(w.addString(ariaValText!));
  } else if ((clearMask & (1 << 6)) !== 0) {
    clearMask &= ~(1 << 6);
    w.unsetProp(tag, StylePropId.A11yValue);
  }
  if (Array.isArray(attrs.accessibilityActions) && attrs.accessibilityActions.length > 0) {
    const actions: Array<{ name: string; label?: string }> = [];
    for (const item of attrs.accessibilityActions) {
      if (actions.length >= 32) break;
      if (item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string") {
        const a = item as { name: string; label?: unknown };
        actions.push({ name: a.name, label: typeof a.label === "string" ? a.label : undefined });
      }
    }
    if (actions.length > 0) {
      clearMask |= 1 << 7;
      w.beginSetProp(tag, StylePropId.A11yActions);
      w.putInt(actions.length);
      for (const a of actions) {
        w.putInt(w.addString(a.name));
        w.putInt(a.label !== undefined ? w.addString(a.label) : -1);
      }
    } else if ((clearMask & (1 << 7)) !== 0) {
      clearMask &= ~(1 << 7);
      w.unsetProp(tag, StylePropId.A11yActions);
    }
  } else if ((clearMask & (1 << 7)) !== 0) {
    clearMask &= ~(1 << 7);
    w.unsetProp(tag, StylePropId.A11yActions);
  }
  const rawState = attrs.accessibilityState && typeof attrs.accessibilityState === "object"
    ? (attrs.accessibilityState as Record<string, unknown>)
    : null;
  const ariaDisabled = attrs["aria-disabled"] ?? rawState?.disabled ?? (typeof attrs.disabled === "boolean" ? attrs.disabled : undefined);
  const ariaSelected = attrs["aria-selected"] ?? rawState?.selected;
  const ariaBusy = attrs["aria-busy"] ?? rawState?.busy;
  const ariaChecked = attrs["aria-checked"] ?? rawState?.checked;
  const ariaExpanded = attrs["aria-expanded"] ?? rawState?.expanded;
  const hasExplicitState =
    ariaDisabled !== undefined ||
    ariaSelected !== undefined ||
    ariaBusy !== undefined ||
    ariaChecked !== undefined ||
    ariaExpanded !== undefined;
  let stateBits = 0;
  if (ariaDisabled === true) stateBits |= 1;
  if (ariaSelected === true) stateBits |= 2;
  if (ariaBusy === true) stateBits |= 4;
  if (ariaChecked === false) stateBits |= 1 << 3;
  else if (ariaChecked === true) stateBits |= 2 << 3;
  else if (ariaChecked === "mixed") stateBits |= 3 << 3;
  if (ariaExpanded === false) stateBits |= 1 << 5;
  else if (ariaExpanded === true) stateBits |= 2 << 5;
  if (stateBits !== rec.prevA11yState || (!rec.committedOnCore && hasExplicitState)) {
    rec.prevA11yState = stateBits;
    w.beginSetProp(tag, StylePropId.A11yState);
    w.putInt(stateBits);
  }
  const liveRegion = typeof attrs["aria-live"] === "string"
    ? (LIVE_REGION_CODE[attrs["aria-live"]] ?? 0)
    : typeof attrs.accessibilityLiveRegion === "string"
      ? (LIVE_REGION_CODE[attrs.accessibilityLiveRegion] ?? 0)
      : 0;
  const importantA11y = attrs["aria-hidden"] === true || attrs.accessibilityElementsHidden === true
    ? 3
    : typeof attrs.importantForAccessibility === "string"
      ? (IMPORTANT_A11Y_CODE[attrs.importantForAccessibility] ?? 0)
      : 0;
  const viewIsModal = attrs.accessibilityViewIsModal === true ? 16 : 0;
  const a11yMode = (liveRegion & 3) | ((importantA11y & 3) << 2) | viewIsModal;
  if (a11yMode !== rec.prevA11yMode || (!rec.committedOnCore && a11yMode !== 0)) {
    rec.prevA11yMode = a11yMode;
    w.beginSetProp(tag, StylePropId.A11yMode);
    w.putInt(a11yMode);
  }
  let hl = 0; let ht = 0; let hr = 0; let hb = 0;
  if (attrs.hitSlop !== undefined && attrs.hitSlop !== null) {
    if (typeof attrs.hitSlop === "number" && Number.isFinite(attrs.hitSlop)) {
      hl = ht = hr = hb = attrs.hitSlop;
    } else if (typeof attrs.hitSlop === "object") {
      const hs = attrs.hitSlop as Record<string, unknown>;
      hl = typeof hs.left === "number" ? hs.left : 0;
      ht = typeof hs.top === "number" ? hs.top : 0;
      hr = typeof hs.right === "number" ? hs.right : 0;
      hb = typeof hs.bottom === "number" ? hs.bottom : 0;
    }
  }
  const hasHitSlop = hl !== 0 || ht !== 0 || hr !== 0 || hb !== 0;
  if (hasHitSlop || (rec.prevAuxMask & 1) !== 0) {
    rec.prevAuxMask = hasHitSlop ? (rec.prevAuxMask | 1) : (rec.prevAuxMask & ~1);
    w.beginSetProp(tag, StylePropId.HitSlop);
    w.putFloat(hl); w.putFloat(ht); w.putFloat(hr); w.putFloat(hb);
  }

  // Navigation binary record (replaces URI string `nativeID` encoding).
  if (navSpec) {
    rec.prevClearMask = clearMask;
    writeNavRecordCommand(w, tag, navSpec);
    return;
  }

  // View flags: bit 1 offscreenAlpha, bit 2 renderToHardwareTextureAndroid, bit 4 clickable (excluding nav tags).
  const hasPress =
    !NAV_TAG_NAMES.has(rec.node.name) &&
    (typeof attrs.onPress === "function" ||
      typeof attrs.onLongPress === "function" ||
      typeof attrs.onStartShouldSetResponder === "function" ||
      typeof attrs.onMoveShouldSetResponder === "function" ||
      typeof attrs.onResponderGrant === "function" ||
      typeof attrs.onTouchStart === "function" ||
      rec.node.listeners.has("press") ||
      rec.node.listeners.has("Press") ||
      rec.node.listeners.has("longPress") ||
      rec.node.listeners.has("LongPress") ||
      rec.node.listeners.has("click"));
  const viewFlags =
    (attrs.needsOffscreenAlphaCompositing === true ? 1 : 0) |
    (attrs.renderToHardwareTextureAndroid === true ? 2 : 0) |
    (hasPress ? 4 : 0);
  if (viewFlags !== rec.prevViewFlags || (!rec.committedOnCore && viewFlags !== 0)) {
    rec.prevViewFlags = viewFlags;
    w.beginSetProp(tag, StylePropId.ViewFlags);
    w.putInt(viewFlags);
  }

  // Optional child metadata for `Kind.List` (record 88) and `Kind.SwipeRow` (record 90).
  const listItem = attrs.listItem;
  if (listItem && typeof listItem === "object") {
    const li = listItem as { role?: unknown; index?: unknown; key?: unknown };
    const role = typeof li.role === "number" ? li.role | 0 : 0;
    const idx = typeof li.index === "number" ? li.index | 0 : -1;
    const keyStr = typeof li.key === "string" ? li.key : typeof li.key === "number" ? String(li.key) : "";
    rec.prevAuxMask |= 2;
    w.beginSetProp(tag, StylePropId.ListItem);
    w.putInt(role);
    w.putInt(idx);
    w.putInt(keyStr.length > 0 ? w.addString(keyStr) : -1);
  } else if ((rec.prevAuxMask & 2) !== 0) {
    rec.prevAuxMask &= ~2;
    w.unsetProp(tag, StylePropId.ListItem);
  }
  if (typeof attrs.swipeRole === "number" && attrs.swipeRole !== 0) {
    rec.prevAuxMask |= 4;
    w.beginSetProp(tag, StylePropId.SwipeRole);
    w.putInt(attrs.swipeRole | 0);
  } else if ((rec.prevAuxMask & 4) !== 0) {
    rec.prevAuxMask &= ~4;
    w.unsetProp(tag, StylePropId.SwipeRole);
  }

  switch (rec.kind) {
    case Kind.Scroll: {
      const horiz = attrs.horizontal === true;
      w.beginSetProp(tag, StylePropId.ScrollHorizontal);
      w.putInt(horiz ? 1 : 0);
      const showInd = horiz
        ? attrs.showsHorizontalScrollIndicator !== false
        : attrs.showsVerticalScrollIndicator !== false;
      w.beginSetProp(tag, StylePropId.ScrollIndicator);
      w.putInt(showInd ? 1 : 0);
      w.beginSetProp(tag, StylePropId.ScrollEnabled);
      w.putInt(attrs.scrollEnabled === false ? 0 : 1);
      if (typeof attrs.scrollEventThrottle === "number" && Number.isFinite(attrs.scrollEventThrottle)) {
        clearMask |= 1 << 8;
        w.beginSetProp(tag, StylePropId.ScrollThrottle);
        w.putFloat(attrs.scrollEventThrottle);
      } else if ((clearMask & (1 << 8)) !== 0) {
        clearMask &= ~(1 << 8);
        w.unsetProp(tag, StylePropId.ScrollThrottle);
      }
      if (attrs.contentOffset && typeof attrs.contentOffset === "object") {
        const co = attrs.contentOffset as { x?: number; y?: number };
        clearMask |= 1 << 9;
        w.beginSetProp(tag, StylePropId.ScrollContentOffset);
        w.putFloat(typeof co.x === "number" ? co.x : 0);
        w.putFloat(typeof co.y === "number" ? co.y : 0);
      } else if ((clearMask & (1 << 9)) !== 0) {
        clearMask &= ~(1 << 9);
        w.unsetProp(tag, StylePropId.ScrollContentOffset);
      }
      if (
        attrs.pagingEnabled === true ||
        (typeof attrs.snapToInterval === "number" && attrs.snapToInterval > 0) ||
        typeof attrs.snapToAlignment === "string" ||
        attrs.disableIntervalMomentum === true ||
        attrs.snapToStart === false ||
        attrs.snapToEnd === false
      ) {
        clearMask |= 1 << 10;
        w.beginSetProp(tag, StylePropId.ScrollSnap);
        w.putInt(attrs.pagingEnabled === true ? 1 : 0);
        w.putFloat(typeof attrs.snapToInterval === "number" ? attrs.snapToInterval : 0);
        w.putInt(typeof attrs.snapToAlignment === "string" ? (SNAP_ALIGN_CODE[attrs.snapToAlignment] ?? 0) : 0);
        w.putInt(attrs.disableIntervalMomentum === true ? 1 : 0);
        w.putInt(attrs.snapToStart === false ? 0 : 1);
        w.putInt(attrs.snapToEnd === false ? 0 : 1);
      } else if ((clearMask & (1 << 10)) !== 0) {
        clearMask &= ~(1 << 10);
        w.unsetProp(tag, StylePropId.ScrollSnap);
      }
      if (Array.isArray(attrs.snapToOffsets) && attrs.snapToOffsets.length > 0) {
        const offs: number[] = [];
        for (const v of attrs.snapToOffsets) {
          if (offs.length >= 256) break;
          if (typeof v === "number" && Number.isFinite(v)) offs.push(v);
        }
        if (offs.length > 0) {
          clearMask |= 1 << 11;
          w.beginSetProp(tag, StylePropId.ScrollSnapOffsets);
          w.putInt(offs.length);
          for (const v of offs) w.putFloat(v);
        } else if ((clearMask & (1 << 11)) !== 0) {
          clearMask &= ~(1 << 11);
          w.unsetProp(tag, StylePropId.ScrollSnapOffsets);
        }
      } else if ((clearMask & (1 << 11)) !== 0) {
        clearMask &= ~(1 << 11);
        w.unsetProp(tag, StylePropId.ScrollSnapOffsets);
      }
      if (attrs.decelerationRate !== undefined) {
        const decel =
          attrs.decelerationRate === "fast"
            ? 0.9
            : attrs.decelerationRate === "normal"
              ? 0.998
              : typeof attrs.decelerationRate === "number"
                ? attrs.decelerationRate
                : 0.998;
        clearMask |= 1 << 12;
        w.beginSetProp(tag, StylePropId.ScrollDeceleration);
        w.putFloat(decel);
      } else if ((clearMask & (1 << 12)) !== 0) {
        clearMask &= ~(1 << 12);
        w.unsetProp(tag, StylePropId.ScrollDeceleration);
      }
      if (typeof attrs.keyboardDismissMode === "string" && Object.hasOwn(KEYBOARD_DISMISS_CODE, attrs.keyboardDismissMode)) {
        clearMask |= 1 << 13;
        w.beginSetProp(tag, StylePropId.ScrollKeyboardDismiss);
        w.putInt(KEYBOARD_DISMISS_CODE[attrs.keyboardDismissMode]!);
      } else if ((clearMask & (1 << 13)) !== 0) {
        clearMask &= ~(1 << 13);
        w.unsetProp(tag, StylePropId.ScrollKeyboardDismiss);
      }
      if (typeof attrs.overScrollMode === "string" && Object.hasOwn(OVERSCROLL_CODE, attrs.overScrollMode)) {
        clearMask |= 1 << 14;
        w.beginSetProp(tag, StylePropId.ScrollOverScroll);
        w.putInt(OVERSCROLL_CODE[attrs.overScrollMode]!);
      } else if ((clearMask & (1 << 14)) !== 0) {
        clearMask &= ~(1 << 14);
        w.unsetProp(tag, StylePropId.ScrollOverScroll);
      }
      break;
    }
    case Kind.Input: {
      const textStr = typeof attrs.value === "string" ? attrs.value : typeof attrs.defaultValue === "string" ? attrs.defaultValue : "";
      w.beginSetProp(tag, StylePropId.InputTextProp);
      w.putInt(w.addString(textStr));
      w.putInt(rec.inputEventCount);

      const inputFam = inherited.fontFamily ? resolveFontFamilyForText(inherited.fontFamily, textStr || (typeof attrs.placeholder === "string" ? attrs.placeholder : "")) : undefined;
      w.beginSetProp(tag, StylePropId.InputTextStyle);
      w.putFloat(inherited.fontSizeDp);
      w.putInt(1);
      w.putInt(inherited.color);
      w.putInt(inherited.fontWeight);
      w.putInt(inherited.italic ? 1 : 0);
      w.putInt(inputFam ? w.addString(inputFam) : -1);
      w.putFloat(inherited.letterSpacingDp);
      // Single-line inputs strip both own and inherited `lineHeight` so iOS/Android center text vertically.
      w.putFloat(attrs.multiline === true ? inherited.lineHeightDp : Number.NaN);
      w.putInt(typeof style.textAlign === "string" ? (INPUT_TEXT_ALIGN_CODE[style.textAlign] ?? 0) : 0);
      w.putInt(inherited.allowFontScaling ? 1 : 0);
      w.putFloat(inherited.maxFontSizeMultiplier > 0 ? inherited.maxFontSizeMultiplier : Number.NaN);

      const rawPhColor = attrs.placeholderTextColor ?? style.placeholderTextColor;
      const hasPhText = typeof attrs.placeholder === "string";
      const hasPhColor = typeof rawPhColor === "string" || typeof rawPhColor === "number";
      if (hasPhText || hasPhColor) {
        rec.prevAuxMask |= 32;
        w.beginSetProp(tag, StylePropId.InputPlaceholder);
        w.putInt(hasPhText ? w.addString(attrs.placeholder as string) : -1);
        w.putInt(hasPhColor ? 1 : 0);
        w.putInt(hasPhColor ? parseColorArgb(rawPhColor as string | number) : 0);
      } else if ((rec.prevAuxMask & 32) !== 0) {
        rec.prevAuxMask &= ~32;
        w.beginSetProp(tag, StylePropId.InputPlaceholder);
        w.putInt(-1);
        w.putInt(0);
        w.putInt(0);
      }
      w.beginSetProp(tag, StylePropId.InputBehavior);
      w.putInt(attrs.secureTextEntry === true ? 1 : 0);
      w.putInt(attrs.multiline === true ? 1 : 0);
      w.putInt(attrs.editable === false || attrs.readOnly === true ? 0 : 1);
      w.putInt(typeof attrs.maxLength === "number" ? attrs.maxLength | 0 : -1);
      w.putInt(style.includeFontPadding !== false ? 1 : 0);

      const hasAutoCorrect = typeof attrs.autoCorrect === "boolean";
      const autoCorrectCode = hasAutoCorrect
        ? (attrs.autoCorrect ? 1 : 2)
        : (clearMask & (1 << 18)) !== 0
          ? 0 // AUTO_CORRECT_CLEARED: explicitly clear prior false/true back to platform default
          : -1;
      if (hasAutoCorrect) clearMask |= 1 << 18;
      else clearMask &= ~(1 << 18);
      w.beginSetProp(tag, StylePropId.InputKeyboard);
      w.putInt(typeof attrs.keyboardType === "string" ? (KEYBOARD_TYPE_CODE[attrs.keyboardType] ?? 0) : 0);
      w.putInt(typeof attrs.autoCapitalize === "string" ? (AUTO_CAPITALIZE_CODE[attrs.autoCapitalize] ?? 3) : 3);
      w.putInt(autoCorrectCode);

      w.beginSetProp(tag, StylePropId.InputReturnKey);
      w.putInt(typeof attrs.returnKeyType === "string" ? (RETURN_KEY_CODE[attrs.returnKeyType] ?? 0) : 0);
      const defaultSubmitBehavior = attrs.multiline === true ? 3 : 2;
      w.putInt(
        typeof attrs.submitBehavior === "string"
          ? (SUBMIT_BEHAVIOR_CODE[attrs.submitBehavior] ?? defaultSubmitBehavior)
          : defaultSubmitBehavior,
      );

      const hasSelC = typeof attrs.selectionColor === "string" || typeof attrs.selectionColor === "number";
      const hasCurC = typeof attrs.cursorColor === "string" || typeof attrs.cursorColor === "number";
      if (hasSelC || hasCurC) {
        clearMask |= 1 << 15;
        w.beginSetProp(tag, StylePropId.InputColors);
        w.putInt(hasSelC ? 1 : 0);
        w.putInt(hasSelC ? parseColorArgb(attrs.selectionColor as string | number) : 0);
        w.putInt(hasCurC ? 1 : 0);
        w.putInt(hasCurC ? parseColorArgb(attrs.cursorColor as string | number) : 0);
      } else if ((clearMask & (1 << 15)) !== 0) {
        clearMask &= ~(1 << 15);
        w.unsetProp(tag, StylePropId.InputColors);
      }
      w.beginSetProp(tag, StylePropId.InputFocusFlags);
      w.putInt(attrs.autoFocus === true ? 1 : 0);
      w.putInt(attrs.selectTextOnFocus === true ? 1 : 0);
      w.putInt(attrs.caretHidden === true ? 1 : 0);

      const sel = attrs.selection && typeof attrs.selection === "object"
        ? (attrs.selection as { start?: unknown; end?: unknown })
        : null;
      if (sel && typeof sel.start === "number") {
        clearMask |= 1 << 16;
        w.beginSetProp(tag, StylePropId.InputSelection);
        w.putInt(1);
        w.putInt(sel.start | 0);
        w.putInt(typeof sel.end === "number" ? sel.end | 0 : sel.start | 0);
      } else if ((clearMask & (1 << 16)) !== 0) {
        clearMask &= ~(1 << 16);
        // SELECTION_CLEARED (0): clears controlled selection on both Android & iOS so caret never snaps back.
        w.beginSetProp(tag, StylePropId.InputSelection);
        w.putInt(0);
        w.putInt(-1);
        w.putInt(-1);
      }
      const autoComplete =
        typeof attrs.autoComplete === "string"
          ? attrs.autoComplete
          : typeof attrs.textContentType === "string"
            ? attrs.textContentType
            : "";
      const importantAf = typeof attrs.importantForAutofill === "string" ? (IMPORTANT_FOR_AUTOFILL_CODE[attrs.importantForAutofill] ?? 0) : 0;
      const hasSoftInput = typeof attrs.showSoftInputOnFocus === "boolean";
      const hadSoftInput = (clearMask & (1 << 26)) !== 0;
      const softInput = hasSoftInput ? (attrs.showSoftInputOnFocus ? 1 : 2) : hadSoftInput ? 0 : -1;
      if (hasSoftInput) clearMask |= 1 << 26;
      else clearMask &= ~(1 << 26);
      if (autoComplete.length > 0 || importantAf !== 0 || softInput !== -1) {
        clearMask |= 1 << 17;
        w.beginSetProp(tag, StylePropId.InputAutofill);
        w.putInt(autoComplete.length > 0 ? w.addString(autoComplete) : -1);
        w.putInt(importantAf);
        w.putInt(softInput);
      } else if ((clearMask & (1 << 17)) !== 0) {
        clearMask &= ~(1 << 17);
        w.unsetProp(tag, StylePropId.InputAutofill);
      }
      const hasContentSize =
        typeof attrs.onContentSizeChange === "function" ||
        rec.node.listeners.has("contentSizeChange") ||
        rec.node.listeners.has("ContentSizeChange");
      const hasInputScroll =
        typeof attrs.onScroll === "function" ||
        rec.node.listeners.has("scroll") ||
        rec.node.listeners.has("Scroll");
      if (hasContentSize || hasInputScroll) {
        rec.prevAuxMask |= 64;
        w.beginSetProp(tag, StylePropId.InputEvents);
        w.putInt(hasContentSize ? 1 : 0);
        w.putInt(hasInputScroll ? 1 : 0);
      } else if ((rec.prevAuxMask & 64) !== 0) {
        rec.prevAuxMask &= ~64;
        w.beginSetProp(tag, StylePropId.InputEvents);
        w.putInt(0);
        w.putInt(0);
      }
      const alignV = typeof style.textAlignVertical === "string"
        ? (TEXT_ALIGN_VERTICAL_CODE[style.textAlignVertical] ?? 0)
        : typeof attrs.textAlignVertical === "string"
          ? (TEXT_ALIGN_VERTICAL_CODE[attrs.textAlignVertical] ?? 0)
          : 0;
      const writingDir = typeof style.writingDirection === "string"
        ? (WRITING_DIR_CODE[style.writingDirection] ?? 0)
        : attrs.dir === "ltr"
          ? 1
          : attrs.dir === "rtl"
            ? 2
            : 0;
      if (alignV !== 0 || writingDir !== 0) {
        clearMask |= 1 << 19;
        w.beginSetProp(tag, StylePropId.InputAlignment);
        w.putInt(alignV);
        w.putInt(writingDir);
      } else if ((clearMask & (1 << 19)) !== 0) {
        clearMask &= ~(1 << 19);
        w.unsetProp(tag, StylePropId.InputAlignment);
      }
      break;
    }
    case Kind.Switch: {
      w.beginSetProp(tag, StylePropId.SwitchValue);
      w.putInt(attrs.value === true ? 1 : 0);
      w.beginSetProp(tag, StylePropId.SwitchEnabled);
      w.putInt(attrs.disabled === true ? 0 : 1);
      const thumb = attrs.thumbColor ?? attrs.thumbTintColor;
      if (typeof thumb === "string" || typeof thumb === "number") {
        clearMask |= 1 << 20;
        w.beginSetProp(tag, StylePropId.SwitchThumb);
        w.putInt(1);
        w.putInt(parseColorArgb(thumb));
      } else if ((clearMask & (1 << 20)) !== 0) {
        clearMask &= ~(1 << 20);
        w.unsetProp(tag, StylePropId.SwitchThumb);
      }
      const track = attrs.trackColor && typeof attrs.trackColor === "object" ? (attrs.trackColor as { false?: unknown; true?: unknown }) : null;
      if (track && (typeof track.false === "string" || typeof track.false === "number")) {
        clearMask |= 1 << 21;
        w.beginSetProp(tag, StylePropId.SwitchTrackFalse);
        w.putInt(1);
        w.putInt(parseColorArgb(track.false));
      } else if ((clearMask & (1 << 21)) !== 0) {
        clearMask &= ~(1 << 21);
        w.unsetProp(tag, StylePropId.SwitchTrackFalse);
      }
      if (track && (typeof track.true === "string" || typeof track.true === "number")) {
        clearMask |= 1 << 22;
        w.beginSetProp(tag, StylePropId.SwitchTrackTrue);
        w.putInt(1);
        w.putInt(parseColorArgb(track.true));
      } else if ((clearMask & (1 << 22)) !== 0) {
        clearMask &= ~(1 << 22);
        w.unsetProp(tag, StylePropId.SwitchTrackTrue);
      }
      if (typeof attrs.trackTintColor === "string" || typeof attrs.trackTintColor === "number") {
        clearMask |= 1 << 23;
        w.beginSetProp(tag, StylePropId.SwitchTrackTint);
        w.putInt(1);
        w.putInt(parseColorArgb(attrs.trackTintColor));
      } else if ((clearMask & (1 << 23)) !== 0) {
        clearMask &= ~(1 << 23);
        w.unsetProp(tag, StylePropId.SwitchTrackTint);
      }
      break;
    }
    case Kind.Progress: {
      w.beginSetProp(tag, StylePropId.SpinnerStyle);
      w.putInt(attrs.size === "large" ? 2 : attrs.size === "small" ? 1 : 0);
      w.beginSetProp(tag, StylePropId.SpinnerAnimating);
      w.putInt(attrs.animating === false ? 0 : 1);
      if (typeof attrs.color === "string" || typeof attrs.color === "number") {
        clearMask |= 1 << 24;
        w.beginSetProp(tag, StylePropId.SpinnerColor);
        w.putInt(1);
        w.putInt(parseColorArgb(attrs.color));
      } else if ((clearMask & (1 << 24)) !== 0) {
        clearMask &= ~(1 << 24);
        w.unsetProp(tag, StylePropId.SpinnerColor);
      }
      break;
    }
    case Kind.Image: {
      const rawSrc = attrs.source;
      const resolved =
        typeof rawSrc === "number" && ctx.resolveAssetSource
          ? ctx.resolveAssetSource(rawSrc)
          : (resolveSourceObject(rawSrc) as {
              uri?: string; width?: number; height?: number; scale?: number;
              headers?: Record<string, string>; cacheKey?: string;
            } | string | undefined);
      const uri = typeof resolved === "string" ? resolved : typeof resolved?.uri === "string" ? resolved.uri : "";
      const wDp = typeof resolved === "object" && typeof resolved?.width === "number" ? resolved.width : 0;
      const hDp = typeof resolved === "object" && typeof resolved?.height === "number" ? resolved.height : 0;
      const scale = typeof resolved === "object" && typeof resolved?.scale === "number" ? resolved.scale : 1;
      w.beginSetProp(tag, StylePropId.ImageSource);
      w.putInt(uri.length > 0 ? w.addString(uri) : -1);
      w.putFloat(wDp);
      w.putFloat(hDp);
      w.putFloat(scale);
      const rm =
        typeof attrs.contentFit === "string" ? attrs.contentFit :
        typeof attrs.resizeMode === "string" ? attrs.resizeMode :
        typeof style.resizeMode === "string" ? style.resizeMode : undefined;
      if (rm !== undefined && Object.hasOwn(RESIZE_MODE_CODE, rm)) {
        clearMask |= 1 << 25;
        w.beginSetProp(tag, StylePropId.ImageResizeMode);
        w.putInt(RESIZE_MODE_CODE[rm]!);
      } else if ((clearMask & (1 << 25)) !== 0) {
        clearMask &= ~(1 << 25);
        w.unsetProp(tag, StylePropId.ImageResizeMode);
      }
      const isRasterIcon = rec.node.getProp("nativeRasterIcon") === true;
      const rawTint =
        attrs.tintColor ?? style.tintColor ?? (isRasterIcon ? (attrs.color ?? style.color) : undefined);
      if (isRasterIcon && (rawTint == null || rawTint === "currentColor")) {
        // Rasterized monochrome SVG icon (`<RasterIcon>`) inherits enclosing HTML text color / reactive system ink.
        rec.prevAuxMask |= 8;
        w.beginSetProp(tag, StylePropId.ImageTint);
        w.putInt(1);
        w.putInt(inherited.color);
      } else if (typeof rawTint === "string" || typeof rawTint === "number") {
        rec.prevAuxMask |= 8;
        w.beginSetProp(tag, StylePropId.ImageTint);
        w.putInt(1);
        w.putInt(rawTint === "currentColor" ? inherited.color : parseColorArgb(rawTint));
      } else if ((rec.prevAuxMask & 8) !== 0) {
        rec.prevAuxMask &= ~8;
        w.beginSetProp(tag, StylePropId.ImageTint);
        w.putInt(0);
        w.putInt(0);
      }
      const rawHeaders =
        typeof resolved === "object" && resolved !== null && "headers" in resolved
          ? resolved.headers
          : typeof rawSrc === "object" && rawSrc !== null && "headers" in rawSrc
            ? (rawSrc as { headers?: Record<string, string> }).headers
            : undefined;
      const headerEntries =
        rawHeaders && typeof rawHeaders === "object"
          ? Object.entries(rawHeaders).filter(([, v]) => typeof v === "string")
          : [];
      if (headerEntries.length > 0) {
        rec.prevAuxMask |= 16;
        w.beginSetProp(tag, StylePropId.ImageHeaders);
        w.putInt(headerEntries.length);
        for (const [hk, hv] of headerEntries) {
          w.putInt(w.addString(hk));
          w.putInt(w.addString(hv));
        }
      } else if ((rec.prevAuxMask & 16) !== 0) {
        rec.prevAuxMask &= ~16;
        w.beginSetProp(tag, StylePropId.ImageHeaders);
        w.putInt(0);
      }
      const resolvedCacheKey =
        typeof resolved === "object" && resolved !== null && "cacheKey" in resolved && typeof resolved.cacheKey === "string"
          ? resolved.cacheKey
          : "";
      const cacheKey =
        typeof attrs.cacheKey === "string" && attrs.cacheKey.length > 0
          ? attrs.cacheKey
          : resolvedCacheKey;
      const recyclingKey =
        typeof attrs.recyclingKey === "string" && attrs.recyclingKey.length > 0
          ? attrs.recyclingKey
          : "";
      const cachePolicy =
        typeof attrs.cachePolicy === "string" && Object.hasOwn(IMAGE_CACHE_POLICY_CODE, attrs.cachePolicy)
          ? IMAGE_CACHE_POLICY_CODE[attrs.cachePolicy]!
          : 0;
      const rawDecode = typeof attrs.decodeFormat === "string" ? attrs.decodeFormat.toLowerCase() : "";
      const decodeFormat = rawDecode === "rgb" || rawDecode === "rgb565" ? 1 : 0;
      const rawTransition = attrs.transition;
      const transitionMs =
        typeof rawTransition === "number" && Number.isFinite(rawTransition)
          ? Math.max(0, Math.round(rawTransition))
          : rawTransition && typeof rawTransition === "object" && typeof (rawTransition as { duration?: unknown }).duration === "number"
            ? Math.max(0, Math.round((rawTransition as { duration: number }).duration))
            : 0;
      const hasImgOpts = cacheKey.length > 0 || recyclingKey.length > 0 || cachePolicy !== 0 || decodeFormat !== 0 || transitionMs !== 0;
      if (hasImgOpts || (rec.prevAuxMask & 32) !== 0) {
        rec.prevAuxMask = hasImgOpts ? (rec.prevAuxMask | 32) : (rec.prevAuxMask & ~32);
        w.beginSetProp(tag, StylePropId.ImageOptions);
        w.putInt(cacheKey.length > 0 ? w.addString(cacheKey) : -1);
        w.putInt(recyclingKey.length > 0 ? w.addString(recyclingKey) : -1);
        w.putInt(cachePolicy);
        w.putInt(decodeFormat);
        w.putInt(transitionMs);
      }
      break;
    }
    case Kind.Modal: {
      const anim = attrs.animationType === "slide" ? 1 : attrs.animationType === "fade" ? 2 : 0;
      w.beginSetProp(tag, StylePropId.ModalProps);
      w.putInt(anim);
      w.putInt(attrs.transparent === true ? 1 : 0);
      w.putInt(attrs.statusBarTranslucent === true ? 1 : 0);
      w.putInt(attrs.navigationBarTranslucent === true ? 1 : 0);
      w.putInt(attrs.hardwareAccelerated === true ? 1 : 0);
      w.putInt(attrs.visible === false ? 0 : 1);
      break;
    }
    case Kind.List: {
      const cfg = attrs.listConfig && typeof attrs.listConfig === "object"
        ? (attrs.listConfig as Record<string, unknown>)
        : attrs;
      const totalCount = typeof cfg.totalCount === "number" && Number.isFinite(cfg.totalCount) ? Math.max(0, cfg.totalCount | 0) : 0;
      const estDp = typeof cfg.estimatedItemDp === "number" && Number.isFinite(cfg.estimatedItemDp) && cfg.estimatedItemDp >= 1 ? cfg.estimatedItemDp : 96;
      const horiz = cfg.horizontal === true;
      const showInd = horiz
        ? cfg.showsHorizontalScrollIndicator !== false && attrs.showsHorizontalScrollIndicator !== false
        : cfg.showsVerticalScrollIndicator !== false && attrs.showsVerticalScrollIndicator !== false;
      const flags =
        (horiz ? 1 << 0 : 0) |
        (cfg.alignToEnd === true ? 1 << 1 : 0) |
        (cfg.maintainVisible === true ? 1 << 2 : 0) |
        (showInd ? 1 << 3 : 0) |
        (cfg.scrollEnabled === false || attrs.scrollEnabled === false ? 0 : 1 << 4) |
        (attrs.keyboardDismissMode === "on-drag" || attrs.keyboardDismissMode === "interactive" ? 1 << 5 : 0) |
        (attrs.overScrollMode === "never" ? 1 << 6 : 0);
      const padStartDp = typeof cfg.padStartDp === "number" && Number.isFinite(cfg.padStartDp) ? cfg.padStartDp : 0;
      const padEndDp = typeof cfg.padEndDp === "number" && Number.isFinite(cfg.padEndDp) ? cfg.padEndDp : 0;
      const overscan = typeof cfg.overscan === "number" && Number.isFinite(cfg.overscan) ? Math.max(2, Math.min(64, cfg.overscan | 0)) : 6;
      const initialIndex = typeof cfg.initialIndex === "number" && Number.isFinite(cfg.initialIndex) ? cfg.initialIndex | 0 : -1;
      w.beginSetProp(tag, StylePropId.ListConfig);
      w.putInt(totalCount);
      w.putFloat(estDp);
      w.putInt(flags);
      w.putFloat(padStartDp);
      w.putFloat(padEndDp);
      w.putInt(overscan);
      w.putInt(initialIndex);
      break;
    }
    case Kind.SwipeRow: {
      const cfg = attrs.swipeConfig && typeof attrs.swipeConfig === "object"
        ? (attrs.swipeConfig as Record<string, unknown>)
        : attrs;
      const mode = cfg.mode === "pull" || cfg.mode === 1 ? 1 : 0;
      const enabled = cfg.enabled === false ? 0 : 1;
      const leftW = typeof cfg.leftWidth === "number" && Number.isFinite(cfg.leftWidth) ? Math.max(0, cfg.leftWidth) : 0;
      const rightW = typeof cfg.rightWidth === "number" && Number.isFinite(cfg.rightWidth) ? Math.max(0, cfg.rightWidth) : 0;
      const arm = typeof cfg.armThreshold === "number" && Number.isFinite(cfg.armThreshold) ? Math.max(0, cfg.armThreshold) : 0;
      const hyst = typeof cfg.hysteresis === "number" && Number.isFinite(cfg.hysteresis) ? Math.max(0, cfg.hysteresis) : 12;
      const pullDir = typeof cfg.pullDirection === "number" && cfg.pullDirection >= 0 ? 1 : -1;
      const linEnd = typeof cfg.linearEnd === "number" && Number.isFinite(cfg.linearEnd) ? Math.max(1, cfg.linearEnd) : 56;
      const maxPull = typeof cfg.maxPull === "number" && Number.isFinite(cfg.maxPull) ? Math.max(linEnd, cfg.maxPull) : 76;
      const pullArm = typeof cfg.pullArm === "number" && Number.isFinite(cfg.pullArm) ? Math.max(1, cfg.pullArm) : 50;
      const pullDisarm = typeof cfg.pullDisarm === "number" && Number.isFinite(cfg.pullDisarm) ? Math.max(0, cfg.pullDisarm) : 42;
      const reduceMotion = cfg.reduceMotion === true ? 1 : 0;
      const resetKey = typeof cfg.resetKey === "string" ? cfg.resetKey : "";
      w.beginSetProp(tag, StylePropId.SwipeConfig);
      w.putInt(mode);
      w.putInt(enabled);
      w.putFloat(leftW);
      w.putFloat(rightW);
      w.putFloat(arm);
      w.putFloat(hyst);
      w.putInt(pullDir);
      w.putFloat(linEnd);
      w.putFloat(maxPull);
      w.putFloat(pullArm);
      w.putFloat(pullDisarm);
      w.putInt(reduceMotion);
      w.putInt(resetKey.length > 0 ? w.addString(resetKey) : -1);
      break;
    }
    case Kind.Blur: {
      const rawInt = attrs.intensity;
      const intensity = typeof rawInt === "number" && Number.isFinite(rawInt)
        ? Math.max(0, Math.min(100, rawInt))
        : 50;
      const tint = typeof attrs.tint === "string" && attrs.tint.length > 0 ? attrs.tint : "default";
      w.beginSetProp(tag, StylePropId.BlurConfig);
      w.putFloat(intensity);
      w.putInt(w.addString(tint));
      break;
    }
    case Kind.DirectPlugin: {
      const payload = attrs.pluginProps as
        | { readonly pluginType?: string; readonly ints?: readonly number[]; readonly floats?: readonly number[]; readonly strings?: readonly string[] }
        | undefined;
      const typeId =
        typeof payload?.pluginType === "string"
          ? payload.pluginType
          : typeof attrs.pluginType === "string"
            ? attrs.pluginType
            : "";
      const ints = Array.isArray(payload?.ints) ? payload.ints.slice(0, 64) : [];
      const floats = Array.isArray(payload?.floats) ? payload.floats.slice(0, 64) : [];
      const strings = Array.isArray(payload?.strings) ? payload.strings.slice(0, 32) : [];
      w.beginSetProp(tag, StylePropId.PluginProps);
      w.putInt(typeId.length > 0 ? w.addString(typeId) : -1);
      w.putInt(ints.length);
      for (let i = 0; i < ints.length; i++) w.putInt(ints[i]! | 0);
      w.putInt(floats.length);
      for (let i = 0; i < floats.length; i++) w.putFloat(Number.isFinite(floats[i]) ? floats[i]! : 0);
      w.putInt(strings.length);
      for (let i = 0; i < strings.length; i++) w.putInt(w.addString(String(strings[i] ?? "")));
      break;
    }
    case Kind.Canvas: {
      const cmdList = attrs.canvasCommands as
        | { readonly ops?: readonly number[]; readonly floats?: readonly number[] }
        | undefined;
      const ops = Array.isArray(cmdList?.ops) ? cmdList.ops.slice(0, 4096) : [];
      const floats = Array.isArray(cmdList?.floats) ? cmdList.floats.slice(0, 8192) : [];
      w.beginSetProp(tag, StylePropId.CanvasCommands);
      w.putInt(ops.length);
      for (let i = 0; i < ops.length; i++) w.putInt(ops[i]! | 0);
      w.putInt(floats.length);
      for (let i = 0; i < floats.length; i++) w.putFloat(Number.isFinite(floats[i]) ? floats[i]! : 0);
      break;
    }
    default:
      break;
  }
  rec.prevClearMask = clearMask;
}

