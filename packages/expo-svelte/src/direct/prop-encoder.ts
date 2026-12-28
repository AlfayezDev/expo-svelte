/** Encodes common and per-kind DirectHost view props into CommandWriter. */

import type { normalizeNavSpec } from "../nav-spec.ts";
import { resolveSourceObject } from "../renderer.ts";
import { parseColorArgb } from "../runtime/color-parse.ts";
import { CANVAS_MAX_FLOATS, CANVAS_MAX_OPS } from "./canvas.ts";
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
import { isCurrentColorKeyword, type StyleObject } from "./style-atoms.ts";
import { Kind, StylePropId, type StylePropIdValue } from "./wire-constants.ts";

function isColorVal(v: unknown): v is string | number {
  return typeof v === "string" || typeof v === "number";
}

function finiteOr(v: unknown, def: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : def;
}

function finiteMin(v: unknown, min: number, def: number): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(min, v) : def;
}

function parseAriaBool(v: unknown): boolean | undefined {
  return v === true || v === "true" ? true : v === false || v === "false" ? false : undefined;
}

function emitOptString(w: CommandWriter, tag: number, mask: number, bit: number, prop: StylePropIdValue, val: unknown): number {
  if (typeof val === "string") {
    w.beginSetProp(tag, prop);
    w.putInt(w.addString(val));
    return mask | bit;
  }
  if ((mask & bit) !== 0) {
    w.unsetProp(tag, prop);
    return mask & ~bit;
  }
  return mask;
}

function emitOptEnum(
  w: CommandWriter,
  tag: number,
  mask: number,
  bit: number,
  prop: StylePropIdValue,
  val: unknown,
  table: Readonly<Record<string, number>>,
): number {
  if (typeof val === "string" && Object.hasOwn(table, val)) {
    w.beginSetProp(tag, prop);
    w.putInt(table[val]!);
    return mask | bit;
  }
  if ((mask & bit) !== 0) {
    w.unsetProp(tag, prop);
    return mask & ~bit;
  }
  return mask;
}

function emitOptFloat(w: CommandWriter, tag: number, mask: number, bit: number, prop: StylePropIdValue, val: unknown): number {
  if (typeof val === "number" && Number.isFinite(val)) {
    w.beginSetProp(tag, prop);
    w.putFloat(val);
    return mask | bit;
  }
  if ((mask & bit) !== 0) {
    w.unsetProp(tag, prop);
    return mask & ~bit;
  }
  return mask;
}

function emitOptColor(w: CommandWriter, tag: number, mask: number, bit: number, prop: StylePropIdValue, val: unknown): number {
  if (isColorVal(val)) {
    w.beginSetProp(tag, prop);
    w.putInt(1);
    w.putInt(parseColorArgb(val));
    return mask | bit;
  }
  if ((mask & bit) !== 0) {
    w.unsetProp(tag, prop);
    return mask & ~bit;
  }
  return mask;
}

// Common clear-mask bits (0..10); kind-specific bits reuse 11..20 safely (`rec.kind` is readonly).
const BIT_TEST_ID = 1 << 0;
const BIT_A11Y_LABEL = 1 << 1;
const BIT_ACCESSIBLE = 1 << 2;
const BIT_A11Y_ROLE_STR = 1 << 3;
const BIT_A11Y_ROLE = 1 << 4;
const BIT_A11Y_HINT = 1 << 5;
const BIT_A11Y_VALUE = 1 << 6;
const BIT_A11Y_ACTIONS = 1 << 7;
const BIT_HIT_SLOP = 1 << 8;
const BIT_LIST_ITEM = 1 << 9;
const BIT_SWIPE_ROLE = 1 << 10;

// Per-kind clear-mask bit base (bits 11..20).
const KBIT_0 = 1 << 11;
const KBIT_1 = 1 << 12;
const KBIT_2 = 1 << 13;
const KBIT_3 = 1 << 14;
const KBIT_4 = 1 << 15;
const KBIT_5 = 1 << 16;
const KBIT_6 = 1 << 17;
const KBIT_7 = 1 << 18;

export function encodeCommonAndKindProps(
  w: CommandWriter,
  ctx: DirectHostContext,
  rec: NodeRecord,
  attrs: Readonly<Record<string, unknown>>,
  style: StyleObject,
  inherited: TextInheritedStyle,
  navSpec: ReturnType<typeof normalizeNavSpec>,
): void {
  const tag = rec.tag;
  let clearMask = rec.prevClearMask;

  clearMask = emitOptString(w, tag, clearMask, BIT_TEST_ID, StylePropId.TestId, attrs.testID);
  const altLabel = rec.kind === Kind.Image && typeof attrs.alt === "string" && attrs.alt.length > 0 ? attrs.alt : undefined;
  const a11yLabel =
    typeof attrs["aria-label"] === "string"
      ? attrs["aria-label"]
      : typeof attrs.accessibilityLabel === "string"
        ? attrs.accessibilityLabel
        : altLabel;
  clearMask = emitOptString(w, tag, clearMask, BIT_A11Y_LABEL, StylePropId.AccessibilityLabel, a11yLabel);

  // Tri-state wire encoding: 1 = explicit true, 2 = explicit false (disables VoiceOver on iOS leaf views), unset = 0.
  const isAccessible = typeof attrs.accessible === "boolean" ? attrs.accessible : altLabel !== undefined ? true : undefined;
  if (isAccessible !== undefined) {
    clearMask |= BIT_ACCESSIBLE;
    w.beginSetProp(tag, StylePropId.Accessible);
    w.putInt(isAccessible ? 1 : 2);
  } else if ((clearMask & BIT_ACCESSIBLE) !== 0) {
    clearMask &= ~BIT_ACCESSIBLE;
    w.unsetProp(tag, StylePropId.Accessible);
  }

  clearMask = emitOptString(w, tag, clearMask, BIT_A11Y_ROLE_STR, StylePropId.AccessibilityRole, attrs.accessibilityRole);
  clearMask = emitOptEnum(w, tag, clearMask, BIT_A11Y_ROLE, StylePropId.A11yRole, attrs.role, ARIA_ROLES_MAP);
  clearMask = emitOptString(w, tag, clearMask, BIT_A11Y_HINT, StylePropId.A11yHint, attrs.accessibilityHint);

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
    clearMask |= BIT_A11Y_VALUE;
    w.beginSetProp(tag, StylePropId.A11yValue);
    w.putInt(valMask);
    if (valMask & 1) w.putInt(Math.round(ariaMin!));
    if (valMask & 2) w.putInt(Math.round(ariaMax!));
    if (valMask & 4) w.putInt(Math.round(ariaNow!));
    if (valMask & 8) w.putInt(w.addString(ariaValText!));
  } else if ((clearMask & BIT_A11Y_VALUE) !== 0) {
    clearMask &= ~BIT_A11Y_VALUE;
    w.unsetProp(tag, StylePropId.A11yValue);
  }

  // Zero-alloc 2-pass count + write for `accessibilityActions` (capped at 32).
  let actionCount = 0;
  const rawActions = Array.isArray(attrs.accessibilityActions) ? attrs.accessibilityActions : null;
  if (rawActions) {
    for (let i = 0; i < rawActions.length && actionCount < 32; i++) {
      const action = rawActions[i];
      if (action && typeof action === "object" && typeof (action as { name?: unknown }).name === "string") actionCount++;
    }
  }
  if (actionCount > 0 && rawActions) {
    clearMask |= BIT_A11Y_ACTIONS;
    w.beginSetProp(tag, StylePropId.A11yActions);
    w.putInt(actionCount);
    let emitted = 0;
    for (let i = 0; i < rawActions.length && emitted < actionCount; i++) {
      const action = rawActions[i];
      if (action && typeof action === "object" && typeof (action as { name?: unknown }).name === "string") {
        const a = action as { name: string; label?: unknown };
        w.putInt(w.addString(a.name));
        w.putInt(typeof a.label === "string" ? w.addString(a.label) : -1);
        emitted++;
      }
    }
  } else if ((clearMask & BIT_A11Y_ACTIONS) !== 0) {
    clearMask &= ~BIT_A11Y_ACTIONS;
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
    ariaDisabled !== undefined || ariaSelected !== undefined || ariaBusy !== undefined ||
    ariaChecked !== undefined || ariaExpanded !== undefined;
  const ariaCheckedBool = parseAriaBool(ariaChecked);
  const ariaExpandedBool = parseAriaBool(ariaExpanded);
  let stateBits = 0;
  if (parseAriaBool(ariaDisabled)) stateBits |= 1;
  if (parseAriaBool(ariaSelected)) stateBits |= 2;
  if (parseAriaBool(ariaBusy)) stateBits |= 4;
  if (ariaCheckedBool === false) stateBits |= 1 << 3;
  else if (ariaCheckedBool === true) stateBits |= 2 << 3;
  else if (ariaChecked === "mixed") stateBits |= 3 << 3;
  if (ariaExpandedBool === false) stateBits |= 1 << 5;
  else if (ariaExpandedBool === true) stateBits |= 2 << 5;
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
  const importantA11y = parseAriaBool(attrs["aria-hidden"]) || attrs.accessibilityElementsHidden === true
    ? 3
    : typeof attrs.importantForAccessibility === "string"
      ? (IMPORTANT_A11Y_CODE[attrs.importantForAccessibility] ?? 0)
      : 0;
  const a11yMode = (liveRegion & 3) | ((importantA11y & 3) << 2) | (attrs.accessibilityViewIsModal === true ? 16 : 0);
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
      hl = finiteOr(hs.left, 0);
      ht = finiteOr(hs.top, 0);
      hr = finiteOr(hs.right, 0);
      hb = finiteOr(hs.bottom, 0);
    }
  }
  const hasHitSlop = hl !== 0 || ht !== 0 || hr !== 0 || hb !== 0;
  if (hasHitSlop || (clearMask & BIT_HIT_SLOP) !== 0) {
    clearMask = hasHitSlop ? (clearMask | BIT_HIT_SLOP) : (clearMask & ~BIT_HIT_SLOP);
    w.beginSetProp(tag, StylePropId.HitSlop);
    w.putFloat(hl); w.putFloat(ht); w.putFloat(hr); w.putFloat(hb);
  }

  if (navSpec) {
    rec.prevClearMask = clearMask;
    writeNavRecordCommand(w, tag, navSpec);
    return;
  }

  // View flags: bit 0 offscreenAlpha, bit 1 renderToHardwareTextureAndroid, bit 2 clickable (excluding nav tags),
  // bit 3 image load events attached, bit 4 scroll events attached.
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
  const hasImageEvents =
    rec.kind === Kind.Image &&
    (typeof attrs.onLoadStart === "function" ||
      typeof attrs.onLoad === "function" ||
      typeof attrs.onError === "function" ||
      typeof attrs.onLoadEnd === "function" ||
      rec.node.listeners.has("loadStart") ||
      rec.node.listeners.has("LoadStart") ||
      rec.node.listeners.has("load") ||
      rec.node.listeners.has("Load") ||
      rec.node.listeners.has("error") ||
      rec.node.listeners.has("Error") ||
      rec.node.listeners.has("loadEnd") ||
      rec.node.listeners.has("LoadEnd"));
  const hasScrollEvents =
    (rec.kind === Kind.List || rec.kind === Kind.Scroll) &&
    (typeof attrs.onScroll === "function" ||
      typeof attrs.onScrollBeginDrag === "function" ||
      typeof attrs.onScrollEndDrag === "function" ||
      typeof attrs.onMomentumScrollBegin === "function" ||
      typeof attrs.onMomentumScrollEnd === "function" ||
      rec.node.listeners.has("scroll") ||
      rec.node.listeners.has("Scroll") ||
      rec.node.listeners.has("scrollBeginDrag") ||
      rec.node.listeners.has("ScrollBeginDrag") ||
      rec.node.listeners.has("scrollEndDrag") ||
      rec.node.listeners.has("ScrollEndDrag") ||
      rec.node.listeners.has("momentumScrollBegin") ||
      rec.node.listeners.has("MomentumScrollBegin") ||
      rec.node.listeners.has("momentumScrollEnd") ||
      rec.node.listeners.has("MomentumScrollEnd"));
  const viewFlags =
    (attrs.needsOffscreenAlphaCompositing === true ? 1 : 0) |
    (attrs.renderToHardwareTextureAndroid === true ? 2 : 0) |
    (hasPress ? 4 : 0) |
    (hasImageEvents ? 8 : 0) |
    (hasScrollEvents ? 16 : 0);
  if (viewFlags !== rec.prevViewFlags || (!rec.committedOnCore && viewFlags !== 0)) {
    rec.prevViewFlags = viewFlags;
    w.beginSetProp(tag, StylePropId.ViewFlags);
    w.putInt(viewFlags);
  }

  // Optional child metadata for `Kind.List` (record 88) and `Kind.SwipeRow` (record 90).
  const listItem = attrs.listItem;
  if (listItem && typeof listItem === "object") {
    const li = listItem as { role?: unknown; index?: unknown; key?: unknown };
    const keyStr = typeof li.key === "string" ? li.key : typeof li.key === "number" ? String(li.key) : "";
    clearMask |= BIT_LIST_ITEM;
    w.beginSetProp(tag, StylePropId.ListItem);
    w.putInt(typeof li.role === "number" ? li.role | 0 : 0);
    w.putInt(typeof li.index === "number" ? li.index | 0 : -1);
    w.putInt(keyStr.length > 0 ? w.addString(keyStr) : -1);
  } else if ((clearMask & BIT_LIST_ITEM) !== 0) {
    clearMask &= ~BIT_LIST_ITEM;
    w.unsetProp(tag, StylePropId.ListItem);
  }
  if (typeof attrs.swipeRole === "number" && attrs.swipeRole !== 0) {
    clearMask |= BIT_SWIPE_ROLE;
    w.beginSetProp(tag, StylePropId.SwipeRole);
    w.putInt(attrs.swipeRole | 0);
  } else if ((clearMask & BIT_SWIPE_ROLE) !== 0) {
    clearMask &= ~BIT_SWIPE_ROLE;
    w.unsetProp(tag, StylePropId.SwipeRole);
  }

  switch (rec.kind) {
    case Kind.Scroll: {
      const horiz = attrs.horizontal === true;
      w.beginSetProp(tag, StylePropId.ScrollHorizontal);
      w.putInt(horiz ? 1 : 0);
      w.beginSetProp(tag, StylePropId.ScrollIndicator);
      w.putInt((horiz ? attrs.showsHorizontalScrollIndicator : attrs.showsVerticalScrollIndicator) !== false ? 1 : 0);
      w.beginSetProp(tag, StylePropId.ScrollEnabled);
      w.putInt(attrs.scrollEnabled === false ? 0 : 1);
      clearMask = emitOptFloat(w, tag, clearMask, KBIT_0, StylePropId.ScrollThrottle, attrs.scrollEventThrottle);

      if (attrs.contentOffset && typeof attrs.contentOffset === "object") {
        const co = attrs.contentOffset as { x?: number; y?: number };
        clearMask |= KBIT_1;
        w.beginSetProp(tag, StylePropId.ScrollContentOffset);
        w.putFloat(finiteOr(co.x, 0));
        w.putFloat(finiteOr(co.y, 0));
      } else if ((clearMask & KBIT_1) !== 0) {
        clearMask &= ~KBIT_1;
        w.unsetProp(tag, StylePropId.ScrollContentOffset);
      }
      const snapInterval = finiteOr(attrs.snapToInterval, 0);
      if (
        attrs.pagingEnabled === true ||
        snapInterval > 0 ||
        typeof attrs.snapToAlignment === "string" ||
        attrs.disableIntervalMomentum === true ||
        attrs.snapToStart === false ||
        attrs.snapToEnd === false
      ) {
        clearMask |= KBIT_2;
        w.beginSetProp(tag, StylePropId.ScrollSnap);
        w.putInt(attrs.pagingEnabled === true ? 1 : 0);
        w.putFloat(snapInterval);
        w.putInt(typeof attrs.snapToAlignment === "string" ? (SNAP_ALIGN_CODE[attrs.snapToAlignment] ?? 0) : 0);
        w.putInt(attrs.disableIntervalMomentum === true ? 1 : 0);
        w.putInt(attrs.snapToStart === false ? 0 : 1);
        w.putInt(attrs.snapToEnd === false ? 0 : 1);
      } else if ((clearMask & KBIT_2) !== 0) {
        clearMask &= ~KBIT_2;
        w.unsetProp(tag, StylePropId.ScrollSnap);
      }

      // Zero-alloc 2-pass count + write for `snapToOffsets` (capped at 256).
      const rawOffs = Array.isArray(attrs.snapToOffsets) ? attrs.snapToOffsets : null;
      let offCount = 0;
      if (rawOffs) {
        for (let i = 0; i < rawOffs.length && offCount < 256; i++) {
          const v = rawOffs[i];
          if (typeof v === "number" && Number.isFinite(v)) offCount++;
        }
      }
      if (offCount > 0 && rawOffs) {
        clearMask |= KBIT_3;
        w.beginSetProp(tag, StylePropId.ScrollSnapOffsets);
        w.putInt(offCount);
        let written = 0;
        for (let i = 0; i < rawOffs.length && written < offCount; i++) {
          const v = rawOffs[i];
          if (typeof v === "number" && Number.isFinite(v)) {
            w.putFloat(v);
            written++;
          }
        }
      } else if ((clearMask & KBIT_3) !== 0) {
        clearMask &= ~KBIT_3;
        w.unsetProp(tag, StylePropId.ScrollSnapOffsets);
      }

      const decel =
        attrs.decelerationRate === undefined
          ? undefined
          : attrs.decelerationRate === "fast"
            ? 0.9
            : attrs.decelerationRate === "normal"
              ? 0.998
              : typeof attrs.decelerationRate === "number"
                ? attrs.decelerationRate
                : 0.998;
      clearMask = emitOptFloat(w, tag, clearMask, KBIT_4, StylePropId.ScrollDeceleration, decel);
      clearMask = emitOptEnum(w, tag, clearMask, KBIT_5, StylePropId.ScrollKeyboardDismiss, attrs.keyboardDismissMode, KEYBOARD_DISMISS_CODE);
      clearMask = emitOptEnum(w, tag, clearMask, KBIT_6, StylePropId.ScrollOverScroll, attrs.overScrollMode, OVERSCROLL_CODE);
      break;
    }
    case Kind.Input: {
      const controlledVal = typeof attrs.value === "string" ? attrs.value : null;
      const textStr = controlledVal ?? (typeof attrs.defaultValue === "string" ? attrs.defaultValue : "");
      // Uncontrolled inputs emit `defaultValue` once on mount; skip re-emitting after user edits
      // so style, placeholder, or theme re-renders never overwrite user text.
      if (controlledVal !== null || !rec.committedOnCore || rec.inputEventCount === 0) {
        w.beginSetProp(tag, StylePropId.InputTextProp);
        w.putInt(w.addString(textStr));
        w.putInt(rec.inputEventCount);
      }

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
      const phText = typeof attrs.placeholder === "string" ? attrs.placeholder : null;
      const hasPhColor = isColorVal(rawPhColor);
      if (phText !== null || hasPhColor) {
        clearMask |= KBIT_0;
        w.beginSetProp(tag, StylePropId.InputPlaceholder);
        w.putInt(phText !== null ? w.addString(phText) : -1);
        w.putInt(hasPhColor ? 1 : 0);
        w.putInt(hasPhColor ? parseColorArgb(rawPhColor) : 0);
      } else if ((clearMask & KBIT_0) !== 0) {
        clearMask &= ~KBIT_0;
        w.beginSetProp(tag, StylePropId.InputPlaceholder);
        w.putInt(-1); w.putInt(0); w.putInt(0);
      }

      w.beginSetProp(tag, StylePropId.InputBehavior);
      w.putInt(attrs.secureTextEntry === true ? 1 : 0);
      w.putInt(attrs.multiline === true ? 1 : 0);
      w.putInt(attrs.editable === false || attrs.readOnly === true ? 0 : 1);
      w.putInt(typeof attrs.maxLength === "number" && Number.isFinite(attrs.maxLength) && attrs.maxLength >= 0 ? attrs.maxLength | 0 : -1);
      w.putInt(style.includeFontPadding !== false ? 1 : 0);

      const hasAutoCorrect = typeof attrs.autoCorrect === "boolean";
      const autoCorrectCode = hasAutoCorrect ? (attrs.autoCorrect ? 1 : 2) : (clearMask & KBIT_1) !== 0 ? 0 : -1;
      clearMask = hasAutoCorrect ? (clearMask | KBIT_1) : (clearMask & ~KBIT_1);
      w.beginSetProp(tag, StylePropId.InputKeyboard);
      w.putInt(typeof attrs.keyboardType === "string" ? (KEYBOARD_TYPE_CODE[attrs.keyboardType] ?? 0) : 0);
      w.putInt(typeof attrs.autoCapitalize === "string" ? (AUTO_CAPITALIZE_CODE[attrs.autoCapitalize] ?? 3) : 3);
      w.putInt(autoCorrectCode);

      w.beginSetProp(tag, StylePropId.InputReturnKey);
      w.putInt(typeof attrs.returnKeyType === "string" ? (RETURN_KEY_CODE[attrs.returnKeyType] ?? 0) : 0);
      const defaultSubmitBehavior = attrs.multiline === true ? 3 : 2;
      w.putInt(typeof attrs.submitBehavior === "string" ? (SUBMIT_BEHAVIOR_CODE[attrs.submitBehavior] ?? defaultSubmitBehavior) : defaultSubmitBehavior);

      const selColor = isColorVal(attrs.selectionColor) ? attrs.selectionColor : null;
      const curColor = isColorVal(attrs.cursorColor) ? attrs.cursorColor : null;
      if (selColor !== null || curColor !== null) {
        clearMask |= KBIT_2;
        w.beginSetProp(tag, StylePropId.InputColors);
        w.putInt(selColor !== null ? 1 : 0);
        w.putInt(selColor !== null ? parseColorArgb(selColor) : 0);
        w.putInt(curColor !== null ? 1 : 0);
        w.putInt(curColor !== null ? parseColorArgb(curColor) : 0);
      } else if ((clearMask & KBIT_2) !== 0) {
        clearMask &= ~KBIT_2;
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
        clearMask |= KBIT_3;
        w.beginSetProp(tag, StylePropId.InputSelection);
        w.putInt(1);
        w.putInt(sel.start | 0);
        w.putInt(typeof sel.end === "number" ? sel.end | 0 : sel.start | 0);
      } else if ((clearMask & KBIT_3) !== 0) {
        clearMask &= ~KBIT_3;
        w.beginSetProp(tag, StylePropId.InputSelection);
        w.putInt(0); w.putInt(-1); w.putInt(-1);
      }

      const autoComplete =
        typeof attrs.autoComplete === "string" ? attrs.autoComplete :
        typeof attrs.textContentType === "string" ? attrs.textContentType : "";
      const importantAf = typeof attrs.importantForAutofill === "string" ? (IMPORTANT_FOR_AUTOFILL_CODE[attrs.importantForAutofill] ?? 0) : 0;
      const hasSoftInput = typeof attrs.showSoftInputOnFocus === "boolean";
      const softInput = hasSoftInput ? (attrs.showSoftInputOnFocus ? 1 : 2) : (clearMask & KBIT_4) !== 0 ? 0 : -1;
      clearMask = hasSoftInput ? (clearMask | KBIT_4) : (clearMask & ~KBIT_4);
      if (autoComplete.length > 0 || importantAf !== 0 || softInput !== -1) {
        clearMask |= KBIT_5;
        w.beginSetProp(tag, StylePropId.InputAutofill);
        w.putInt(autoComplete.length > 0 ? w.addString(autoComplete) : -1);
        w.putInt(importantAf);
        w.putInt(softInput);
      } else if ((clearMask & KBIT_5) !== 0) {
        clearMask &= ~KBIT_5;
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
        clearMask |= KBIT_6;
        w.beginSetProp(tag, StylePropId.InputEvents);
        w.putInt(hasContentSize ? 1 : 0);
        w.putInt(hasInputScroll ? 1 : 0);
      } else if ((clearMask & KBIT_6) !== 0) {
        clearMask &= ~KBIT_6;
        w.beginSetProp(tag, StylePropId.InputEvents);
        w.putInt(0); w.putInt(0);
      }

      const alignV = typeof style.textAlignVertical === "string"
        ? (TEXT_ALIGN_VERTICAL_CODE[style.textAlignVertical] ?? 0)
        : typeof attrs.textAlignVertical === "string"
          ? (TEXT_ALIGN_VERTICAL_CODE[attrs.textAlignVertical] ?? 0)
          : 0;
      const writingDir = typeof style.writingDirection === "string"
        ? (WRITING_DIR_CODE[style.writingDirection] ?? 0)
        : attrs.dir === "ltr" ? 1 : attrs.dir === "rtl" ? 2 : 0;
      if (alignV !== 0 || writingDir !== 0) {
        clearMask |= KBIT_7;
        w.beginSetProp(tag, StylePropId.InputAlignment);
        w.putInt(alignV);
        w.putInt(writingDir);
      } else if ((clearMask & KBIT_7) !== 0) {
        clearMask &= ~KBIT_7;
        w.unsetProp(tag, StylePropId.InputAlignment);
      }
      break;
    }
    case Kind.Switch: {
      w.beginSetProp(tag, StylePropId.SwitchValue);
      w.putInt(attrs.value === true ? 1 : 0);
      w.beginSetProp(tag, StylePropId.SwitchEnabled);
      w.putInt(attrs.disabled === true ? 0 : 1);
      clearMask = emitOptColor(w, tag, clearMask, KBIT_0, StylePropId.SwitchThumb, attrs.thumbColor ?? attrs.thumbTintColor);
      const track = attrs.trackColor && typeof attrs.trackColor === "object" ? (attrs.trackColor as { false?: unknown; true?: unknown }) : null;
      clearMask = emitOptColor(w, tag, clearMask, KBIT_1, StylePropId.SwitchTrackFalse, track?.false);
      clearMask = emitOptColor(w, tag, clearMask, KBIT_2, StylePropId.SwitchTrackTrue, track?.true);
      clearMask = emitOptColor(w, tag, clearMask, KBIT_3, StylePropId.SwitchTrackTint, attrs.trackTintColor);
      break;
    }
    case Kind.Progress: {
      w.beginSetProp(tag, StylePropId.SpinnerStyle);
      w.putInt(attrs.size === "large" ? 2 : attrs.size === "small" ? 1 : 0);
      w.beginSetProp(tag, StylePropId.SpinnerAnimating);
      w.putInt(attrs.animating === false ? 0 : 1);
      clearMask = emitOptColor(w, tag, clearMask, KBIT_0, StylePropId.SpinnerColor, attrs.color);
      clearMask = emitOptFloat(w, tag, clearMask, KBIT_1, StylePropId.SpinnerProgress, attrs.progress);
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
      w.putFloat(wDp); w.putFloat(hDp); w.putFloat(scale);

      const rm =
        typeof attrs.contentFit === "string" ? attrs.contentFit :
        typeof attrs.resizeMode === "string" ? attrs.resizeMode :
        typeof style.resizeMode === "string" ? style.resizeMode : undefined;
      clearMask = emitOptEnum(w, tag, clearMask, KBIT_0, StylePropId.ImageResizeMode, rm, RESIZE_MODE_CODE);

      const isRasterIcon = rec.node.getProp("nativeRasterIcon") === true;
      const rawTint = attrs.tintColor ?? style.tintColor ?? (isRasterIcon ? (attrs.color ?? style.color) : undefined);
      const isTintCurrentColor = isCurrentColorKeyword(rawTint);
      if (isRasterIcon && (rawTint == null || isTintCurrentColor)) {
        clearMask |= KBIT_1;
        w.beginSetProp(tag, StylePropId.ImageTint);
        w.putInt(1); w.putInt(inherited.color);
      } else if (isColorVal(rawTint)) {
        clearMask |= KBIT_1;
        w.beginSetProp(tag, StylePropId.ImageTint);
        w.putInt(1); w.putInt(isTintCurrentColor ? inherited.color : parseColorArgb(rawTint));
      } else if ((clearMask & KBIT_1) !== 0) {
        clearMask &= ~KBIT_1;
        w.beginSetProp(tag, StylePropId.ImageTint);
        w.putInt(0); w.putInt(0);
      }

      // Zero-alloc 2-pass count + write for image HTTP headers.
      const rawHeadersObj =
        typeof resolved === "object" && resolved !== null && "headers" in resolved
          ? resolved.headers
          : typeof rawSrc === "object" && rawSrc !== null && "headers" in rawSrc
            ? (rawSrc as { headers?: unknown }).headers
            : undefined;
      const rawHeaders =
        rawHeadersObj && typeof rawHeadersObj === "object" ? (rawHeadersObj as Record<string, unknown>) : undefined;
      let headerCount = 0;
      if (rawHeaders) {
        for (const hk in rawHeaders) {
          if (Object.hasOwn(rawHeaders, hk) && typeof rawHeaders[hk] === "string") headerCount++;
        }
      }
      if (headerCount > 0 && rawHeaders) {
        clearMask |= KBIT_2;
        w.beginSetProp(tag, StylePropId.ImageHeaders);
        w.putInt(headerCount);
        for (const hk in rawHeaders) {
          const hv = Object.hasOwn(rawHeaders, hk) ? rawHeaders[hk] : undefined;
          if (typeof hv === "string") {
            w.putInt(w.addString(hk));
            w.putInt(w.addString(hv));
          }
        }
      } else if ((clearMask & KBIT_2) !== 0) {
        clearMask &= ~KBIT_2;
        w.beginSetProp(tag, StylePropId.ImageHeaders);
        w.putInt(0);
      }

      const resolvedCacheKey =
        typeof resolved === "object" && resolved !== null && "cacheKey" in resolved && typeof resolved.cacheKey === "string"
          ? resolved.cacheKey : "";
      const cacheKey = typeof attrs.cacheKey === "string" && attrs.cacheKey.length > 0 ? attrs.cacheKey : resolvedCacheKey;
      const recyclingKey = typeof attrs.recyclingKey === "string" && attrs.recyclingKey.length > 0 ? attrs.recyclingKey : "";
      const cachePolicy = typeof attrs.cachePolicy === "string" && Object.hasOwn(IMAGE_CACHE_POLICY_CODE, attrs.cachePolicy)
        ? IMAGE_CACHE_POLICY_CODE[attrs.cachePolicy]! : 0;
      const rawDecode = typeof attrs.decodeFormat === "string" ? attrs.decodeFormat.toLowerCase() : "";
      const decodeFormat = rawDecode === "rgb" || rawDecode === "rgb565" ? 1 : 0;
      const rawTransition = attrs.transition;
      const rawDur =
        typeof rawTransition === "number" ? rawTransition :
        rawTransition && typeof rawTransition === "object" ? (rawTransition as { duration?: unknown }).duration : undefined;
      const transitionMs = typeof rawDur === "number" && Number.isFinite(rawDur) ? Math.max(0, Math.round(rawDur)) : 0;
      const hasImgOpts = cacheKey.length > 0 || recyclingKey.length > 0 || cachePolicy !== 0 || decodeFormat !== 0 || transitionMs !== 0;
      if (hasImgOpts || (clearMask & KBIT_3) !== 0) {
        clearMask = hasImgOpts ? (clearMask | KBIT_3) : (clearMask & ~KBIT_3);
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
      w.beginSetProp(tag, StylePropId.ModalProps);
      w.putInt(attrs.animationType === "slide" ? 1 : attrs.animationType === "fade" ? 2 : 0);
      w.putInt(attrs.transparent === true ? 1 : 0);
      w.putInt(attrs.statusBarTranslucent === true ? 1 : 0);
      w.putInt(attrs.navigationBarTranslucent === true ? 1 : 0);
      w.putInt(attrs.hardwareAccelerated === true ? 1 : 0);
      w.putInt(attrs.visible === false ? 0 : 1);
      break;
    }
    case Kind.List: {
      const cfg = attrs.listConfig && typeof attrs.listConfig === "object" ? (attrs.listConfig as Record<string, unknown>) : attrs;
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
      w.beginSetProp(tag, StylePropId.ListConfig);
      w.putInt(finiteMin(cfg.totalCount, 0, 0) | 0);
      w.putFloat(typeof cfg.estimatedItemDp === "number" && Number.isFinite(cfg.estimatedItemDp) && cfg.estimatedItemDp >= 1 ? cfg.estimatedItemDp : 96);
      w.putInt(flags);
      w.putFloat(finiteOr(cfg.padStartDp, 0));
      w.putFloat(finiteOr(cfg.padEndDp, 0));
      w.putInt(Math.min(64, finiteMin(cfg.overscan, 2, 6) | 0));
      w.putInt(finiteOr(cfg.initialIndex, -1) | 0);
      break;
    }
    case Kind.SwipeRow: {
      const cfg = attrs.swipeConfig && typeof attrs.swipeConfig === "object" ? (attrs.swipeConfig as Record<string, unknown>) : attrs;
      const linEnd = finiteMin(cfg.linearEnd, 1, 56);
      const resetKey = typeof cfg.resetKey === "string" ? cfg.resetKey : "";
      w.beginSetProp(tag, StylePropId.SwipeConfig);
      w.putInt(cfg.mode === "pull" || cfg.mode === 1 ? 1 : 0);
      w.putInt(cfg.enabled === false ? 0 : 1);
      w.putFloat(finiteMin(cfg.leftWidth, 0, 0));
      w.putFloat(finiteMin(cfg.rightWidth, 0, 0));
      w.putFloat(finiteMin(cfg.armThreshold, 0, 0));
      w.putFloat(finiteMin(cfg.hysteresis, 0, 12));
      w.putInt(typeof cfg.pullDirection === "number" && cfg.pullDirection >= 0 ? 1 : -1);
      w.putFloat(linEnd);
      w.putFloat(finiteMin(cfg.maxPull, linEnd, 76));
      w.putFloat(finiteMin(cfg.pullArm, 1, 50));
      w.putFloat(finiteMin(cfg.pullDisarm, 0, 42));
      w.putInt(cfg.reduceMotion === true ? 1 : 0);
      w.putInt(resetKey.length > 0 ? w.addString(resetKey) : -1);
      break;
    }
    case Kind.Blur: {
      const intensity = Math.min(100, finiteMin(attrs.intensity, 0, 50));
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
      const typeId = typeof payload?.pluginType === "string" ? payload.pluginType : typeof attrs.pluginType === "string" ? attrs.pluginType : "";
      const ints = Array.isArray(payload?.ints) ? payload.ints : [];
      const floats = Array.isArray(payload?.floats) ? payload.floats : [];
      const strings = Array.isArray(payload?.strings) ? payload.strings : [];
      const nInts = Math.min(ints.length, 64);
      const nFloats = Math.min(floats.length, 64);
      const nStrings = Math.min(strings.length, 32);
      w.beginSetProp(tag, StylePropId.PluginProps);
      w.putInt(typeId.length > 0 ? w.addString(typeId) : -1);
      w.putInt(nInts);
      for (let i = 0; i < nInts; i++) w.putInt((ints[i] ?? 0) | 0);
      w.putInt(nFloats);
      for (let i = 0; i < nFloats; i++) {
        const v = floats[i];
        w.putFloat(typeof v === "number" && Number.isFinite(v) ? v : 0);
      }
      w.putInt(nStrings);
      for (let i = 0; i < nStrings; i++) w.putInt(w.addString(String(strings[i] ?? "")));
      break;
    }
    case Kind.Canvas: {
      const cmdList = attrs.canvasCommands as
        | { readonly ops?: readonly number[]; readonly floats?: readonly number[] }
        | undefined;
      const ops = Array.isArray(cmdList?.ops) ? cmdList.ops : [];
      const floats = Array.isArray(cmdList?.floats) ? cmdList.floats : [];
      const nOps = Math.min(ops.length, CANVAS_MAX_OPS);
      const nFloats = Math.min(floats.length, CANVAS_MAX_FLOATS);
      w.beginSetProp(tag, StylePropId.CanvasCommands);
      w.putInt(nOps);
      for (let i = 0; i < nOps; i++) w.putInt((ops[i] ?? 0) | 0);
      w.putInt(nFloats);
      for (let i = 0; i < nFloats; i++) {
        const v = floats[i];
        w.putFloat(typeof v === "number" && Number.isFinite(v) ? v : 0);
      }
      break;
    }
    default:
      break;
  }
  rec.prevClearMask = clearMask;
}
