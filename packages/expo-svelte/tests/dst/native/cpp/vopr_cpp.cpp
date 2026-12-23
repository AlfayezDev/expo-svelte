// Layer 3 — Real C++20 ASan + UBSan VOPR Fuzzer against live shared C++20 Direct Engine core headers.
//
// Directly `#include`s production headers (`rules/MotionGraphCore.h`, `rules/SvelteScreensCore.h`,
// `NavBinaryWire.h`, `CoreStyleWire.h`, `CoreA11yWire.h`) — ZERO copies, ZERO mirrors, `-fsanitize=address,undefined`.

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

#include "CoreA11yWire.h"
#include "CoreStyleWire.h"
#include "NavBinaryWire.h"
#include "rules/MotionGraphCore.h"
#include "rules/SvelteScreensCore.h"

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

bool wantProbe(bool hunt, const std::string &probe, const char *bugId) {
  if (!probe.empty()) return probe == bugId;
  return hunt;
}

float bitsToFloat(int32_t bits) {
  float f = 0.0f;
  std::memcpy(&f, &bits, sizeof(f));
  return f;
}

struct WireSink {
  std::vector<int32_t> ops;
  std::vector<std::string> strings;
  void begin(int32_t rec) { ops.push_back(rec); }
  void putInt(int32_t v) { ops.push_back(v); }
  void putFloat(float v) {
    int32_t bits = 0;
    std::memcpy(&bits, &v, sizeof(bits));
    ops.push_back(bits);
  }
  int32_t addString(const std::string &s) {
    int32_t idx = static_cast<int32_t>(strings.size());
    strings.push_back(s);
    return idx;
  }
};

// ============================================================================
// Suite 1: `motion` — Unified C++20 `MotionGraphCore` (`KeyframeTrack`, FLIP, ScrollOps)
// ============================================================================
Report runMotion(SimRng rng, int steps, bool hunt, const std::string &probe) {
  using namespace expo::sveltecore::motion;
  Report rep{"motion", true, steps, 0xcbf29ce484222325ULL, ""};
  GraphState g;
  std::vector<int32_t> liveTracks;
  int32_t nextTrackId = 2000;
  int32_t finishedTotal = 0;

  for (int s = 0; s < steps; ++s) {
    const int op = rng.rangeInt(0, 4);
    if (op <= 1) {
      const int32_t tid = nextTrackId++;
      const int32_t tag = rng.rangeInt(1, 8);
      const float ops[2] = {0.f, 1.f};
      const bool ok = g.startKeyframeTrack(
          tid, tag, static_cast<float>(rng.rangeInt(0, 32)), static_cast<float>(rng.rangeInt(16, 160)),
          rng.rangeInt(0, 3), rng.rangeInt(0, 3), kTrackOpacity, 2, ops, nullptr, nullptr, nullptr, nullptr);
      if (ok) liveTracks.push_back(tid);
    } else if (op == 2 && !liveTracks.empty()) {
      const size_t idx = static_cast<size_t>(rng.rangeInt(0, static_cast<int32_t>(liveTracks.size() - 1)));
      const int32_t tid = liveTracks[idx];
      liveTracks.erase(liveTracks.begin() + static_cast<ptrdiff_t>(idx));
      g.cancelKeyframeTrack(tid);
    } else if (op == 3) {
      g.step(0.016f);
      finishedTotal += g.finishCount;
      g.clearFinishes();
      (void)g.collectRestoredTags();
      (void)g.collectDirtyTags();
    } else {
      const int32_t tag = rng.rangeInt(1, 8);
      g.armFlip(tag, 120.f, kEaseCubicOut);
      g.onLayoutChanged(tag, 0.f, 0.f, 100.f, 50.f, 20.f, 40.f, 120.f, 60.f, 0.f, 0.f, 1.f, 1.f, 2.f);
    }
    rep.digest = fnvMix(rep.digest, static_cast<uint64_t>(g.trackCount) ^ (static_cast<uint64_t>(finishedTotal) << 12));
  }

  for (int i = 0; i < 30; ++i) {
    g.step(0.05f);
    finishedTotal += g.finishCount;
    g.clearFinishes();
  }

  if (wantProbe(hunt, probe, "BUG-KT-02")) {
    g.clear();
    std::unordered_set<int32_t> expected;
    const float ops[2] = {0.f, 1.f};
    for (int k = 0; k < 10; ++k) {
      const int32_t tid = 40000 + k;
      expected.insert(tid);
      if (!g.startKeyframeTrack(tid, 99, 0.f, 40.f, kFillNone, kEaseLinear, kTrackOpacity, 2, ops, nullptr, nullptr, nullptr, nullptr)) {
        rep.ok = false;
        rep.error = "[BUG-KT-02] Failed to start simultaneous track #" + std::to_string(k);
        return rep;
      }
    }
    g.step(0.05f);
    for (int32_t i = 0; i < g.finishCount; ++i) {
      if (g.finishes[i].finished) expected.erase(g.finishes[i].id);
    }
    if (!expected.empty()) {
      rep.ok = false;
      rep.error = "[BUG-KT-02] MotionGraphCore dropped " + std::to_string(expected.size()) + "/10 simultaneous completions";
      return rep;
    }
  }

  if (wantProbe(hunt, probe, "BUG-KT-03")) {
    g.clear();
    const float ops[2] = {0.f, 1.f};
    const float tf[10] = {0.f, 0.f, 1.f, 1.f, 0.f, 20.f, 0.f, 1.f, 1.f, 0.f};
    g.startKeyframeTrack(50000, 77, 0.f, 100.f, kFillNone, kEaseLinear, kTrackOpacity | kTrackTransform, 2, ops, tf, nullptr, nullptr, nullptr);
    (void)g.collectRestoredTags();
    g.startKeyframeTrack(50000, 77, 0.f, 100.f, kFillNone, kEaseLinear, kTrackOpacity, 2, ops, nullptr, nullptr, nullptr, nullptr);
    const int32_t rc = g.collectRestoredTags();
    bool sawTag77 = false;
    for (int32_t i = 0; i < rc; ++i) {
      if (g.restoredTags[i] == 77) sawTag77 = true;
    }
    if (!sawTag77) {
      rep.ok = false;
      rep.error = "[BUG-KT-03] Replacing trackId=50000 with narrower trackMask leaked dropped TRACK_TRANSFORM without restore";
      return rep;
    }
  }

  rep.digest = fnvMix(rep.digest, static_cast<uint64_t>(finishedTotal));
  return rep;
}

// ============================================================================
// Suite 2: `nav-wire` — Shared `NavBinaryWire.h` encode & sheet detent clamps
// ============================================================================
Report runNavWire(SimRng rng, int steps, bool hunt, const std::string &probe) {
  using namespace expo::sveltecore;
  Report rep{"nav-wire", true, steps, 0xcbf29ce484222325ULL, ""};
  WireSink sink;

  for (int s = 0; s < steps; ++s) {
    sink.ops.clear();
    sink.strings.clear();
    nav::NavSpec spec{};
    const int pick = rng.rangeInt(0, 6);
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

    const int32_t recs = nav::encodeNavRecords(sink, spec);
    if (recs <= 0 || sink.ops.empty()) {
      rep.ok = false;
      rep.error = "NavBinaryWire::encodeNavRecords emitted empty output for valid nav kind";
      return rep;
    }

    if (spec.kind == kScreen && (spec.screen.presentation == 3 || spec.screen.presentation == 4)) {
      if (sink.ops.size() < 12 || sink.ops[6] != kRecNavSheet) {
        rep.ok = false;
        rep.error = "NavBinaryWire::encodeNavRecords missing kRecNavSheet record";
        return rep;
      }
      const int32_t detentCount = sink.ops[7];
      if (detentCount < 1 || detentCount > nav::kMaxSheetDetents) {
        rep.ok = false;
        rep.error = "NavBinaryWire emitted out-of-range detentCount=" + std::to_string(detentCount);
        return rep;
      }
      const int32_t initialDetent = sink.ops[8 + detentCount];
      if (initialDetent < 0 || initialDetent >= detentCount) {
        rep.ok = false;
        rep.error = "NavBinaryWire emitted unclamped initialDetent=" + std::to_string(initialDetent);
        return rep;
      }
    }

    rep.digest = fnvMix(rep.digest, static_cast<uint64_t>(recs) ^ (sink.ops.size() << 4));
    for (int32_t w : sink.ops) rep.digest = fnvMix(rep.digest, static_cast<uint32_t>(w));
  }

  if (wantProbe(hunt, probe, "BUG-CPP-07")) {
    sink.ops.clear();
    sink.strings.clear();
    nav::NavSpec spec{};
    spec.kind = kScreen;
    spec.screen.presentation = 3;
    spec.screen.detentCount = 0;
    spec.screen.initialDetent = 0;
    nav::encodeNavRecords(sink, spec);
    if (sink.ops.size() < 12 || sink.ops[6] != kRecNavSheet || sink.ops[7] != 2 ||
        bitsToFloat(sink.ops[8]) != 0.5f || bitsToFloat(sink.ops[9]) != 1.0f || sink.ops[10] < 0) {
      rep.ok = false;
      rep.error = "[BUG-CPP-07] NavBinaryWire empty sheet detentCount failed default (0.5, 1.0) fallback";
      return rep;
    }
  }

  if (wantProbe(hunt, probe, "BUG-CPP-08")) {
    sink.ops.clear();
    sink.strings.clear();
    nav::NavSpec spec{};
    spec.kind = kScreen;
    spec.screen.presentation = 3;
    spec.screen.detentCount = 2;
    spec.screen.detents[0] = 0.5f;
    spec.screen.detents[1] = 1.0f;
    spec.screen.initialDetent = -3;
    nav::encodeNavRecords(sink, spec);
    if (sink.ops.size() < 11 || sink.ops[10] != 0) {
      rep.ok = false;
      rep.error = "[BUG-CPP-08] NavBinaryWire accepted negative sheetInitialDetent=-3 unclamped";
      return rep;
    }
  }

  return rep;
}

// ============================================================================
// Suite 3: `style-wire` — Shared `CoreStyleWire.h` & `CoreA11yWire.h`
// ============================================================================
Report runStyleWire(SimRng rng, int steps) {
  using namespace expo::svelteengine::stylewire;
  using namespace expo::sveltecore;
  Report rep{"style-wire", true, steps, 0xcbf29ce484222325ULL, ""};
  WireSink sink;

  for (int s = 0; s < steps; ++s) {
    sink.ops.clear();
    sink.strings.clear();
    Sides sides{};
    for (int i = 0; i < 4; ++i) {
      sides.set[i] = rng.chance(50);
      sides.color[i] = rng.rangeInt(0, 0x00ffffff) | static_cast<int32_t>(0xff000000u);
    }
    sides.style = rng.rangeInt(0, 2);
    encodeSides(sink, sides);

    Origin origin{};
    origin.xUnit = rng.rangeInt(0, 2);
    origin.x = static_cast<float>(rng.rangeInt(-50, 150));
    origin.yUnit = rng.rangeInt(0, 2);
    origin.y = static_cast<float>(rng.rangeInt(-50, 150));
    encodeOrigin(sink, origin);

    a11y::Fields af{};
    af.state = a11y::State{rng.chance(50), rng.chance(50), rng.chance(20), a11y::CheckedState::Checked, a11y::ExpandedState::Expanded};
    af.liveRegion = static_cast<a11y::LiveRegion>(rng.rangeInt(0, 2));
    af.roleOrdinal = rng.rangeInt(-1, 20);
    a11y::encode(sink, af);

    rep.digest = fnvMix(rep.digest, static_cast<uint64_t>(sink.ops.size()));
    for (int32_t w : sink.ops) rep.digest = fnvMix(rep.digest, static_cast<uint32_t>(w));
  }
  return rep;
}

// ============================================================================
// Suite 4: `screens` — Shared `SvelteScreensCore.h` (`planStack` & `detentHeight`)
// ============================================================================
Report runScreens(SimRng rng, int steps, bool hunt, const std::string &probe) {
  Report rep{"screens", true, steps, 0xcbf29ce484222325ULL, ""};
  for (int s = 0; s < steps; ++s) {
    const int curN = rng.rangeInt(0, 6);
    const int desN = rng.rangeInt(1, 6);
    std::vector<int> cur;
    std::vector<int> des;
    std::unordered_set<int> usedCur, usedDes;
    for (int i = 0; i < curN; ++i) {
      int id = rng.rangeInt(1, 12);
      if (usedCur.insert(id).second) cur.push_back(id);
    }
    for (int i = 0; i < desN; ++i) {
      int id = rng.rangeInt(1, 12);
      if (usedDes.insert(id).second) des.push_back(id);
    }
    const auto plan = svelte::planStack(cur, des);
    std::vector<int> result;
    switch (plan.step) {
      case svelte::StackStep::None: result = cur; break;
      case svelte::StackStep::Replace: result = plan.staged; break;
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
      rep.error = "SvelteScreensCore::planStack failed to converge";
      return rep;
    }
    std::unordered_set<int> uniq(plan.staged.begin(), plan.staged.end());
    if (uniq.size() != plan.staged.size()) {
      rep.ok = false;
      rep.error = "SvelteScreensCore::planStack produced duplicate screen IDs";
      return rep;
    }
    const double h = svelte::detentHeight(0.5, 800.0, 750.0, 300.0);
    if (h < 0.0 || h > 750.0) {
      rep.ok = false;
      rep.error = "SvelteScreensCore::detentHeight out of bounds";
      return rep;
    }
    rep.digest = fnvMix(rep.digest, static_cast<uint64_t>(plan.step) ^ (plan.staged.size() << 8));
  }

  if (wantProbe(hunt, probe, "BUG-CPP-09")) {
    const double h = svelte::detentHeight(-1.0, 800.0, 750.0, std::numeric_limits<double>::quiet_NaN());
    if (!std::isfinite(h)) {
      rep.ok = false;
      rep.error = "[BUG-CPP-09] SvelteScreensCore::detentHeight returned non-finite NaN";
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
  if (suite == "all") suites = {"motion", "nav-wire", "style-wire", "screens"};
  else suites = {suite};

  bool allOk = true;
  for (const auto &name : suites) {
    Report r;
    if (name == "motion") r = runMotion(SimRng(seed ^ 0x1111ULL), steps, hunt, probe);
    else if (name == "nav-wire" || name == "nav-binary") r = runNavWire(SimRng(seed ^ 0x2222ULL), steps, hunt, probe);
    else if (name == "style-wire") r = runStyleWire(SimRng(seed ^ 0x3333ULL), steps);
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
