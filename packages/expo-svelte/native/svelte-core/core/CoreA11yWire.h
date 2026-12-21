#pragma once

// Platform-neutral C++20 accessibility & fragment-target wire encoders (records 16..19, 25..27).
// Zero React Native, Folly, JSI, or JNI headers. Matches `A11yWire.kt` and `FragmentWire.kt` bit-for-bit.

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace expo::sveltecore::a11y {

enum Record : int32_t {
  kState = 16,
  kValue = 17,
  kHint = 18,
  kActions = 19,
  kMode = 25,
  kRole = 26,
};

constexpr uint32_t kValueMin = 1u << 0;
constexpr uint32_t kValueMax = 1u << 1;
constexpr uint32_t kValueNow = 1u << 2;
constexpr uint32_t kValueText = 1u << 3;
constexpr int32_t kMaxActions = 32;

constexpr int32_t kDisabled = 1;
constexpr int32_t kSelected = 2;
constexpr int32_t kBusy = 4;
constexpr int32_t kCheckedShift = 3;
constexpr int32_t kExpandedShift = 5;

enum class CheckedState : uint8_t { None = 0, Unchecked = 1, Checked = 2, Mixed = 3 };
enum class ExpandedState : uint8_t { Unset = 0, Collapsed = 1, Expanded = 2 };
enum class LiveRegion : uint8_t { None = 0, Polite = 1, Assertive = 2 };
enum class Important : uint8_t { Auto = 0, Yes = 1, No = 2, NoHideDescendants = 3 };

struct State {
  bool disabled = false;
  bool selected = false;
  bool busy = false;
  CheckedState checked = CheckedState::None;
  ExpandedState expanded = ExpandedState::Unset;
};

struct Value {
  uint32_t mask = 0;
  int32_t min = 0;
  int32_t max = 0;
  int32_t now = 0;
  std::string text;
};

struct Action {
  std::string name;
  std::string label;
  bool hasLabel = false;
};

struct Fields {
  std::optional<State> state;
  Value value{};
  std::string hint;
  std::vector<Action> actions;
  LiveRegion liveRegion = LiveRegion::None;
  Important important = Important::Auto;
  bool viewIsModal = false;
  // Ordinal matching `A11yRules.kt` / `facebook::react::Role` (-1 = unset, 0 = alert, ...).
  int32_t roleOrdinal = -1;
};

inline constexpr int32_t stateBits(const State &s) noexcept {
  int32_t bits = (s.disabled ? kDisabled : 0) | (s.selected ? kSelected : 0) | (s.busy ? kBusy : 0);
  bits |= static_cast<int32_t>(s.checked) << kCheckedShift;
  bits |= static_cast<int32_t>(s.expanded) << kExpandedShift;
  return bits;
}

inline constexpr int32_t modeBits(LiveRegion live, Important important, bool viewIsModal = false) noexcept {
  return (static_cast<int32_t>(live) & 3) | ((static_cast<int32_t>(important) & 3) << 2) | (viewIsModal ? (1 << 4) : 0);
}

template <class Out>
int32_t encode(Out &out, const Fields &f) {
  int32_t records = 0;
  if (f.state.has_value()) {
    out.begin(kState);
    out.putInt(stateBits(*f.state));
    ++records;
  }
  if (f.value.mask != 0u) {
    out.begin(kValue);
    out.putInt(static_cast<int32_t>(f.value.mask));
    if (f.value.mask & kValueMin) out.putInt(f.value.min);
    if (f.value.mask & kValueMax) out.putInt(f.value.max);
    if (f.value.mask & kValueNow) out.putInt(f.value.now);
    if (f.value.mask & kValueText) out.putInt(out.addString(f.value.text));
    ++records;
  }
  if (!f.hint.empty()) {
    out.begin(kHint);
    out.putInt(out.addString(f.hint));
    ++records;
  }
  if (!f.actions.empty()) {
    out.begin(kActions);
    const int32_t n = static_cast<int32_t>(
        f.actions.size() > static_cast<size_t>(kMaxActions) ? static_cast<size_t>(kMaxActions) : f.actions.size());
    out.putInt(n);
    for (int32_t i = 0; i < n; ++i) {
      out.putInt(out.addString(f.actions[static_cast<size_t>(i)].name));
      out.putInt(f.actions[static_cast<size_t>(i)].hasLabel ? out.addString(f.actions[static_cast<size_t>(i)].label) : -1);
    }
    ++records;
  }
  const int32_t mode = modeBits(f.liveRegion, f.important, f.viewIsModal);
  if (mode != 0) {
    out.begin(kMode);
    out.putInt(mode);
    ++records;
  }
  if (f.roleOrdinal >= 0) {
    out.begin(kRole);
    out.putInt(f.roleOrdinal);
    ++records;
  }
  return records;
}

// Record 27: nested text fragment touch target tag + link flag.
constexpr int32_t kFragmentTarget = 27;
constexpr int32_t kFragmentLinkFlag = 1;

template <class Out>
void encodeFragmentTarget(Out &out, int32_t tag, bool isLink) {
  out.begin(kFragmentTarget);
  out.putInt(tag);
  out.putInt(isLink ? kFragmentLinkFlag : 0);
}

}  // namespace expo::sveltecore::a11y
