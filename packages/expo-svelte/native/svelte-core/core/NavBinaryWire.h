#pragma once

// Typed Binary Navigation Wire (`NavBinaryWire.h`) — replaces `nativeID="svelte:..."` URI-encoding
// on the Direct Engine path while emitting the EXACT Kotlin wire records `110, 120..129` decoded by
// `MountingManager.kt` / `Props.kt`.
//
// Zero React Native, Folly, JSI, or JNI headers. Tested differentially against BOTH Android's
// `PropsEncoderNavRecords.h` AND iOS's `ExpoSvelteID.cpp` from a shared `NavSpec`.

#include "WireConstants.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

namespace expo::sveltecore::nav {

constexpr int32_t kMaxSheetDetents = 4;
constexpr float kDefaultSheetDetents[2] = {0.5f, 1.0f};

struct OptColor {
  bool set = false;
  int32_t argb = 0;
};

struct ScreenSpec {
  int32_t activityState = 2;
  int32_t presentation = 0;  // 0 push, 1 modal, 2 transparentModal, 3 sheet, 4 formSheet
  int32_t gestureEnabled = 1;
  int32_t animation = 0;
  int32_t nativeBack = 1;
  // Sheet / formSheet fields (emitted when presentation == 3 || presentation == 4)
  float detents[kMaxSheetDetents] = {0.5f, 1.0f, 0.f, 0.f};
  int32_t detentCount = 2;
  int32_t initialDetent = 0;
  int32_t grabber = 1;
  int32_t dismissible = 1;
  int32_t noBackdrop = 0;
  // System bars (emitted when `hasSystemBars`)
  bool hasSystemBars = false;
  int32_t statusBarStyle = 0;
  int32_t statusBarHidden = 0;
  OptColor navBarColor{};
  int32_t navBarStyle = 0;
};

struct HeaderSpec {
  int32_t flags = 0;  // bit0 large, bit1 translucent, bit2 backButton, bit3 hideShadow
  bool hasTitle = false;
  std::string title;
  bool hasSubtitle = false;
  std::string subtitle;
  bool hasBackTitle = false;
  std::string backTitle;
  OptColor tintColor{};
  OptColor bgColor{};
  int32_t slotMask = 0;
};

struct SlotSpec {
  int32_t slotCode = 0;  // 0 header-left, 1 header-center, 2 header-right, 3 header-search, 4 toolbar-center
  bool isSearch = false;
  bool hasPlaceholder = false;
  std::string placeholder;
  bool hasValue = false;
  std::string value;
  int32_t eventCount = 0;
};

struct TabsSpec {
  int32_t selectedIndex = 0;
  int32_t selectCount = 0;
  OptColor tintColor{};
  OptColor inactiveTintColor{};
  OptColor bgColor{};
  int32_t hideLabels = 0;
};

struct TabSpec {
  bool hasKey = false;
  std::string key;
  bool hasTitle = false;
  std::string title;
  bool hasIcon = false;
  std::string icon;
  bool hasSelectedIcon = false;
  std::string selectedIcon;
  int32_t iconIsView = 0;
  int32_t badgeMode = 0;  // 0 none, 1 dot (empty badge), 2 text
  bool hasBadge = false;
  std::string badge;
  int32_t disabled = 0;
};

struct ToolbarSpec {
  int32_t flags = 0;  // bit0 hidden, bit1 translucent
  OptColor tintColor{};
  OptColor bgColor{};
  int32_t slotMask = 0;
};

struct ToolbarItemSpec {
  bool hasKey = false;
  std::string key;
  bool hasTitle = false;
  std::string title;
  bool hasIcon = false;
  std::string icon;
  int32_t iconIsView = 0;
  int32_t badgeMode = 0;  // 0 none, 1 dot, 2 text
  bool hasBadge = false;
  std::string badge;
  int32_t disabled = 0;
  int32_t spacer = 0;
};

struct NavSpec {
  Kind kind = kSkip;
  ScreenSpec screen{};
  HeaderSpec header{};
  SlotSpec slot{};
  TabsSpec tabs{};
  TabSpec tab{};
  ToolbarSpec toolbar{};
  ToolbarItemSpec toolbarItem{};
};

template <class Sink>
inline void putOptString(Sink &out, bool present, const std::string &s) {
  out.putInt(present ? out.addString(s) : -1);
}

template <class Sink>
inline void putOptColor(Sink &out, const OptColor &c) {
  out.putInt(c.set ? 1 : 0);
  out.putInt(c.set ? c.argb : 0);
}

// Emits the exact navigation prop records (`110`, `120..129`) expected by `MountingManager.kt` / `Props.kt`.
// Returns the number of records emitted.
template <class Sink>
int32_t encodeNavRecords(Sink &out, const NavSpec &spec) {
  int32_t count = 0;
  switch (spec.kind) {
    case kScreen: {
      const auto &sc = spec.screen;
      out.putInt(kRecNavScreen);
      ++count;
      out.putInt(sc.activityState);
      out.putInt(sc.presentation);
      out.putInt(sc.gestureEnabled);
      out.putInt(sc.animation);
      out.putInt(sc.nativeBack);
      if (sc.presentation == 3 || sc.presentation == 4) {
        const bool isForm = sc.presentation == 4;
        const int32_t nDetents = isForm ? 1 : std::clamp(sc.detentCount, 0, kMaxSheetDetents);
        const int32_t effectiveCount = nDetents > 0 ? nDetents : 2;
        out.putInt(kRecNavSheet);
        ++count;
        out.putInt(effectiveCount);
        if (isForm) {
          out.putFloat(1.0f);
        } else if (nDetents > 0) {
          for (int32_t i = 0; i < nDetents; ++i) out.putFloat(sc.detents[i]);
        } else {
          out.putFloat(kDefaultSheetDetents[0]);
          out.putFloat(kDefaultSheetDetents[1]);
        }
        const int32_t clampedInitial = sc.initialDetent < 0
            ? 0
            : (sc.initialDetent < effectiveCount - 1 ? sc.initialDetent : effectiveCount - 1);
        out.putInt(clampedInitial);
        out.putInt(sc.grabber);
        out.putInt(sc.dismissible);
        out.putInt(sc.noBackdrop);
      }
      if (sc.hasSystemBars) {
        out.putInt(kRecNavSystemBars);
        ++count;
        out.putInt(sc.statusBarStyle);
        out.putInt(sc.statusBarHidden);
        putOptColor(out, sc.navBarColor);
        out.putInt(sc.navBarStyle);
      }
      break;
    }
    case kHeader: {
      const auto &h = spec.header;
      out.putInt(kRecNavHeader);
      ++count;
      out.putInt(h.flags);
      putOptString(out, h.hasTitle, h.title);
      putOptString(out, h.hasSubtitle, h.subtitle);
      putOptString(out, h.hasBackTitle, h.backTitle);
      putOptColor(out, h.tintColor);
      putOptColor(out, h.bgColor);
      out.putInt(kRecNavHeaderSearch);  // 121 = HeaderSlotsRecord (matches PropsEncoderNavRecords.h)
      ++count;
      out.putInt(h.slotMask);
      break;
    }
    case kHeaderSlot: {
      const auto &sl = spec.slot;
      out.putInt(kRecNavHeaderSlot);  // 126 = SlotRecord
      ++count;
      out.putInt(sl.slotCode);
      if (sl.isSearch || sl.slotCode == 3) {
        out.putInt(kRecNavToolbarSlot);  // 127 = SearchRecord (matches PropsEncoderNavRecords.h)
        ++count;
        putOptString(out, sl.hasPlaceholder, sl.placeholder);
        putOptString(out, sl.hasValue, sl.value);
        out.putInt(sl.eventCount);
      }
      break;
    }
    case kTabs: {
      const auto &t = spec.tabs;
      out.putInt(kRecNavTabs);
      ++count;
      out.putInt(t.selectedIndex);
      out.putInt(t.selectCount);
      putOptColor(out, t.tintColor);
      putOptColor(out, t.inactiveTintColor);
      putOptColor(out, t.bgColor);
      out.putInt(t.hideLabels);
      break;
    }
    case kTab: {
      const auto &tb = spec.tab;
      out.putInt(kRecNavTab);
      ++count;
      putOptString(out, tb.hasKey, tb.key);
      putOptString(out, tb.hasTitle, tb.title);
      putOptString(out, tb.hasIcon, tb.icon);
      putOptString(out, tb.hasSelectedIcon, tb.selectedIcon);
      out.putInt(tb.iconIsView);
      const int32_t mode = !tb.hasBadge ? 0 : (tb.badge.empty() ? 1 : 2);
      out.putInt(mode);
      putOptString(out, tb.hasBadge, tb.badge);
      out.putInt(tb.disabled);
      break;
    }
    case kToolbar: {
      const auto &bar = spec.toolbar;
      out.putInt(kRecNavToolbar);
      ++count;
      out.putInt(bar.flags);
      putOptColor(out, bar.tintColor);
      putOptColor(out, bar.bgColor);
      out.putInt(bar.slotMask);
      break;
    }
    case kToolbarItem: {
      const auto &it = spec.toolbarItem;
      out.putInt(kRecNavToolbarItem);
      ++count;
      putOptString(out, it.hasKey, it.key);
      putOptString(out, it.hasTitle, it.title);
      putOptString(out, it.hasIcon, it.icon);
      out.putInt(it.iconIsView);
      const int32_t mode = !it.hasBadge ? 0 : (it.badge.empty() ? 1 : 2);
      out.putInt(mode);
      putOptString(out, it.hasBadge, it.badge);
      out.putInt(it.disabled);
      out.putInt(it.spacer);
      break;
    }
    default:
      break;
  }
  return count;
}

}  // namespace expo::sveltecore::nav
