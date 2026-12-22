// Layer 3 — Real C++20 ASan + UBSan VOPR against Direct Engine production C++ headers.
//
// Directly `#include`s production headers (`core/NavBinaryWire.h` and `core/rules/SvelteScreensCore.h`)
// with ZERO copies and ZERO mirrors, compiled under `-fsanitize=address,undefined`.
// (Legacy Fabric-only `ForeignSplit.h`, `AnimatedBridge.h`, `PropsEncoderNavRecords.h`, and
// `ExpoSvelteID.cpp` were evicted in Phase 4A and superseded by `tests/dst/direct/` C++20 VOPR.)

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <limits>
#include <string>
#include <unordered_set>
#include <vector>

#include "NavBinaryWire.h"
#include "SvelteScreensCore.h"

namespace {

struct SimRng {
  uint64_t s[4]{};
  explicit SimRng(uint64_t seed) {
    uint64_t z = seed;
    for (int i = 0; i < 4; ++i) {
      z += 0x9e3779b97f4a7c15ULL;
      uint64_t x = z;
      x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9ULL;
      x = (x ^ (x >> 27)) * 0x94d049bb133111ebULL;
      s[i] = x ^ (x >> 31);
    }
  }
  static uint64_t rotl(uint64_t x, int k) { return (x << k) | (x >> (64 - k)); }
  uint64_t nextU64() {
    uint64_t res = rotl(s[1] * 5ULL, 7) * 9ULL;
    uint64_t t = s[1] << 17;
    s[2] ^= s[0];
    s[3] ^= s[1];
    s[1] ^= s[2];
    s[0] ^= s[3];
    s[2] ^= t;
    s[3] = rotl(s[3], 45);
    return res;
  }
  int32_t rangeInt(int32_t lo, int32_t hi) {
    uint64_t span = static_cast<uint64_t>(static_cast<int64_t>(hi) - static_cast<int64_t>(lo) + 1);
    return static_cast<int32_t>(static_cast<int64_t>(lo) + static_cast<int64_t>(nextU64() % span));
  }
  bool chance(int pct) { return rangeInt(0, 99) < pct; }
};

uint64_t fnvMix(uint64_t h, uint64_t v) { return (h ^ v) * 0x00000100000001b3ULL; }

struct Report {
  std::string suite;
  bool ok = true;
  int steps = 0;
  uint64_t digest = 0xcbf29ce484222325ULL;
  std::string error;
};

bool wantProbe(bool hunt, const std::string &probe, const char *id) {
  return hunt || probe == id;
}

struct WireSink {
  std::vector<int32_t> ints;
  std::vector<std::string> strings;

  void putInt(int32_t v) { ints.push_back(v); }
  void putFloat(float v) {
    int32_t bits = 0;
    std::memcpy(&bits, &v, sizeof(bits));
    ints.push_back(bits);
  }
  int32_t addString(const std::string &s) {
    int32_t idx = static_cast<int32_t>(strings.size());
    strings.push_back(s);
    return idx;
  }
};

float bitsToFloat(int32_t bits) {
  float f = 0.0f;
  std::memcpy(&f, &bits, sizeof(f));
  return f;
}

// ============================================================================
// Suite 1: `nav-binary` — REAL `core/NavBinaryWire.h`
// ============================================================================
Report runNavBinary(SimRng rng, int steps, bool hunt, const std::string &probe) {
  using namespace expo::sveltecore;
  Report rep{"nav-binary", true, steps, 0xcbf29ce484222325ULL, ""};

  for (int step = 0; step < steps; ++step) {
    nav::NavSpec spec{};
    const int pick = rng.rangeInt(0, 6);
    WireSink sink{};
    switch (pick) {
      case 0: {
        spec.kind = kScreen;
        spec.screen.activityState = rng.rangeInt(0, 2);
        spec.screen.presentation = rng.rangeInt(0, 4);
        spec.screen.gestureEnabled = rng.rangeInt(0, 1);
        spec.screen.animation = rng.rangeInt(0, 4);
        spec.screen.nativeBack = rng.rangeInt(0, 1);
        spec.screen.detentCount = rng.rangeInt(-2, 6);
        for (int i = 0; i < nav::kMaxSheetDetents; ++i) {
          spec.screen.detents[i] = 0.25f * static_cast<float>(i + 1);
        }
        spec.screen.initialDetent = rng.rangeInt(-4, 6);
        spec.screen.hasSystemBars = rng.chance(50);
        spec.screen.navBarColor = {rng.chance(50), static_cast<int32_t>(rng.nextU64())};
        break;
      }
      case 1: {
        spec.kind = kHeader;
        spec.header.flags = rng.rangeInt(0, 15);
        spec.header.hasTitle = rng.chance(70);
        spec.header.title = "Inbox";
        spec.header.hasSubtitle = rng.chance(40);
        spec.header.subtitle = "2 unread";
        spec.header.slotMask = rng.rangeInt(0, 15);
        break;
      }
      case 2: {
        spec.kind = kHeaderSlot;
        spec.slot.slotCode = rng.rangeInt(0, 4);
        spec.slot.isSearch = (spec.slot.slotCode == 3) || rng.chance(25);
        spec.slot.hasPlaceholder = rng.chance(50);
        spec.slot.placeholder = "Search";
        spec.slot.eventCount = rng.rangeInt(0, 10);
        break;
      }
      case 3: {
        spec.kind = kTabs;
        spec.tabs.selectedIndex = rng.rangeInt(0, 4);
        spec.tabs.selectCount = rng.rangeInt(0, 20);
        spec.tabs.hideLabels = rng.rangeInt(0, 1);
        break;
      }
      case 4: {
        spec.kind = kTab;
        spec.tab.hasKey = true;
        spec.tab.key = "tab-0";
        spec.tab.hasBadge = rng.chance(50);
        spec.tab.badge = rng.chance(50) ? "" : "3";
        spec.tab.disabled = rng.rangeInt(0, 1);
        break;
      }
      case 5: {
        spec.kind = kToolbar;
        spec.toolbar.flags = rng.rangeInt(0, 3);
        spec.toolbar.slotMask = rng.rangeInt(0, 7);
        break;
      }
      default: {
        spec.kind = kToolbarItem;
        spec.toolbarItem.hasKey = true;
        spec.toolbarItem.key = "item-0";
        spec.toolbarItem.spacer = rng.rangeInt(0, 1);
        break;
      }
    }

    const int32_t count = nav::encodeNavRecords(sink, spec);
    if (count <= 0 || sink.ints.empty()) {
      rep.ok = false;
      rep.error = "NavBinaryWire::encodeNavRecords emitted empty output for valid nav kind";
      return rep;
    }

    // Verify sheet detent invariants whenever a sheet/formSheet record is emitted.
    if (spec.kind == kScreen && (spec.screen.presentation == 3 || spec.screen.presentation == 4)) {
      // Layout: [kRecNavScreen, activity, pres, gest, anim, back, kRecNavSheet, count, detents..., initialDetent, ...]
      if (sink.ints.size() < 12 || sink.ints[6] != kRecNavSheet) {
        rep.ok = false;
        rep.error = "NavBinaryWire::encodeNavRecords missing kRecNavSheet record";
        return rep;
      }
      const int32_t detentCount = sink.ints[7];
      if (detentCount < 1 || detentCount > nav::kMaxSheetDetents) {
        rep.ok = false;
        rep.error = "NavBinaryWire emitted out-of-range detentCount=" + std::to_string(detentCount);
        return rep;
      }
      const int32_t initialDetent = sink.ints[8 + detentCount];
      if (initialDetent < 0 || initialDetent >= detentCount) {
        rep.ok = false;
        rep.error = "NavBinaryWire emitted unclamped initialDetent=" + std::to_string(initialDetent);
        return rep;
      }
    }

    rep.digest = fnvMix(rep.digest, static_cast<uint64_t>(count));
    for (int32_t w : sink.ints) rep.digest = fnvMix(rep.digest, static_cast<uint32_t>(w));
  }

  // BUG-CPP-07: Empty detent list (`detentCount == 0`) must fall back to default 2 detents (0.5, 1.0)
  // with valid non-negative initialDetent.
  if (wantProbe(hunt, probe, "BUG-CPP-07")) {
    nav::NavSpec spec{};
    spec.kind = kScreen;
    spec.screen.presentation = 3;
    spec.screen.detentCount = 0;
    spec.screen.initialDetent = 0;
    WireSink sink{};
    nav::encodeNavRecords(sink, spec);
    if (sink.ints.size() < 12 || sink.ints[6] != kRecNavSheet || sink.ints[7] != 2 ||
        bitsToFloat(sink.ints[8]) != 0.5f || bitsToFloat(sink.ints[9]) != 1.0f || sink.ints[10] < 0) {
      rep.ok = false;
      rep.error = "[BUG-CPP-07] NavBinaryWire empty sheet detentCount failed default (0.5, 1.0) fallback";
      return rep;
    }
  }

  // BUG-CPP-08: Negative `initialDetent = -3` must clamp to 0 on the binary nav wire.
  if (wantProbe(hunt, probe, "BUG-CPP-08")) {
    nav::NavSpec spec{};
    spec.kind = kScreen;
    spec.screen.presentation = 3;
    spec.screen.detentCount = 2;
    spec.screen.detents[0] = 0.5f;
    spec.screen.detents[1] = 1.0f;
    spec.screen.initialDetent = -3;
    WireSink sink{};
    nav::encodeNavRecords(sink, spec);
    const int32_t initialDetent = sink.ints[10];
    if (initialDetent != 0) {
      rep.ok = false;
      rep.error = "[BUG-CPP-08] Negative sheet initialDetent (-3) emitted unclamped: " + std::to_string(initialDetent);
      return rep;
    }
  }

  return rep;
}

// ============================================================================
// Suite 2: `screens` — REAL `core/rules/SvelteScreensCore.h`
// ============================================================================
Report runScreens(SimRng rng, int steps, bool hunt, const std::string &probe) {
  Report rep{"screens", true, steps, 0xcbf29ce484222325ULL, ""};

  auto randomStack = [&](int maxLen) {
    int n = rng.rangeInt(0, maxLen);
    std::vector<int> out;
    std::unordered_set<int> used;
    while (static_cast<int>(out.size()) < n) {
      int id = rng.rangeInt(1, 12);
      if (used.insert(id).second) out.push_back(id);
    }
    return out;
  };

  for (int step = 0; step < steps; ++step) {
    auto cur = randomStack(6);
    auto des = randomStack(6);
    if (des.empty()) continue;
    auto plan = svelte::planStack(cur, des);

    // Simulate UINavigationController executing `plan` and assert exact convergence to `des`!
    std::vector<int> result;
    switch (plan.step) {
      case svelte::StackStep::None:
        result = cur;
        break;
      case svelte::StackStep::Replace:
        result = plan.staged;
        break;
      case svelte::StackStep::Push:
        result = plan.staged;
        result.push_back(des.back());
        break;
      case svelte::StackStep::Pop:
        result = plan.staged;
        if (!result.empty()) result.pop_back();
        break;
    }
    if (result != des) {
      rep.ok = false;
      rep.error = "SvelteScreensCore::planStack failed to converge to desired stack";
      return rep;
    }
    // Verify no duplicate screen IDs inside `plan.staged` (UIKit crashes on duplicate controllers in setViewControllers!).
    std::unordered_set<int> uniq(plan.staged.begin(), plan.staged.end());
    if (uniq.size() != plan.staged.size()) {
      rep.ok = false;
      rep.error = "SvelteScreensCore::planStack produced duplicate screen IDs in staged";
      return rep;
    }
    double h = svelte::detentHeight(0.5, 800.0, 750.0, 300.0);
    if (h < 0.0 || h > 750.0) {
      rep.ok = false;
      rep.error = "SvelteScreensCore::detentHeight out of bounds";
      return rep;
    }
    rep.digest = fnvMix(rep.digest, static_cast<uint64_t>(plan.step) ^ (plan.staged.size() << 8));
  }

  // HUNT BUG-CPP-09: `detentHeight(NaN, ...)` or `detentHeight(-1, 800, 750, NaN)` passes NaN into std::clamp -> returns NaN!
  if (wantProbe(hunt, probe, "BUG-CPP-09")) {
    double h = svelte::detentHeight(-1.0, 800.0, 750.0, std::numeric_limits<double>::quiet_NaN());
    if (!std::isfinite(h)) {
      rep.ok = false;
      rep.error = "[BUG-CPP-09] SvelteScreensCore::detentHeight returned non-finite NaN when content height was NaN (std::clamp precondition UB)";
      return rep;
    }
  }

  return rep;
}

uint64_t parseSeed(const char *raw) {
  std::string s(raw);
  std::string clean;
  for (char c : s) {
    if (c != '_') clean.push_back(c);
  }
  return std::stoull(clean, nullptr, 0);
}

} // namespace

int main(int argc, char **argv) {
  uint64_t seed = 1;
  int steps = 400;
  std::string suite = "all";
  bool hunt = true;
  std::string probe;

  for (int i = 1; i < argc; ++i) {
    std::string a = argv[i];
    if (a == "--seed" && i + 1 < argc) seed = parseSeed(argv[++i]);
    else if (a == "--steps" && i + 1 < argc) steps = std::atoi(argv[++i]);
    else if (a == "--suite" && i + 1 < argc) suite = argv[++i];
    else if (a == "--hunt" && i + 1 < argc) hunt = (std::string(argv[++i]) == "true");
    else if (a == "--probe" && i + 1 < argc) probe = argv[++i];
  }

  std::vector<std::string> suites;
  if (suite == "all") suites = {"nav-binary", "screens"};
  else suites = {suite};

  bool allOk = true;
  for (const auto &name : suites) {
    Report r;
    if (name == "nav-binary") r = runNavBinary(SimRng(seed ^ 0x3333ULL), steps, hunt, probe);
    else if (name == "screens") r = runScreens(SimRng(seed ^ 0x4444ULL), steps, hunt, probe);
    else {
      std::cerr << "Unknown C++ VOPR suite: " << name << "\n";
      return 2;
    }

    if (r.ok) {
      std::printf("PASS  cpp:%-10s steps=%d digest=0x%016llx\n", r.suite.c_str(), r.steps, static_cast<unsigned long long>(r.digest));
    } else {
      allOk = false;
      std::printf("FAIL  cpp:%-10s seed=0x%llx\n      %s\n", r.suite.c_str(), static_cast<unsigned long long>(seed), r.error.c_str());
    }
  }
  return allOk ? 0 : 1;
}
