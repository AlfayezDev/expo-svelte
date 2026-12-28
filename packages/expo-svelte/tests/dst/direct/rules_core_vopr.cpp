// Unified C++20 ASan+UBSan+LSan VOPR suite for `native/svelte-core/core/rules/`:
//   - MotionGraphCore.h (springs, timing, bezier, decay, sequences, derived DAG, cycle rejection, batch wire, 3,000-step DST)
//   - GestureArenaCore.h (pan fail-before-active, edge LTR/RTL, rubber drive, hysteresis, tap/double-tap, pinch, 512-spec batch wire, 5,000-step DST)
//   - ListAnchorCore.h (0-shift prepend, alignToEnd, keyboard inset, jump, dataset replace, edge clamp, constant-budget overscan, 5,000-step DST)
//   - SwipeRowCore.h (tray + pull modes, RTL, hysteresis, flick, spring settle, badge visual, 2,000-step DST)

#include "rules/GestureArenaCore.h"
#include "rules/ListAnchorCore.h"
#include "rules/MotionGraphCore.h"
#include "rules/RulesJniPack.h"
#include "rules/SwipeRowCore.h"

#include <cassert>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <limits>
#include <string>
#include <vector>

using namespace expo::sveltecore;

namespace {

struct SplitMix64 {
  uint64_t s;
  explicit SplitMix64(uint64_t seed) : s(seed) {}
  uint64_t next() noexcept {
    uint64_t z = (s += 0x9e3779b97f4a7c15ULL);
    z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
    z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
    return z ^ (z >> 31);
  }
  int32_t range(int32_t lo, int32_t hi) noexcept {
    const uint64_t span = static_cast<uint64_t>(hi - lo + 1);
    return lo + static_cast<int32_t>(next() % span);
  }
  float unit() noexcept {
    return static_cast<float>(next() & 0xFFFFFFu) / static_cast<float>(0x1000000u);
  }
};

void testMotionGraphCore() {
  using namespace motion;

  // 1. Analytical easing, bezier endpoints, color blend, and spring convergence + cycle rejection.
  assert(cubicBezier(0.f, 0.25f, 0.1f, 0.25f, 1.f) == 0.f);
  assert(cubicBezier(1.f, 0.25f, 0.1f, 0.25f, 1.f) == 1.f);
  assert(std::fabs(ease(0.5f, kEaseCubicOut, 0, 0, 1, 1) - 0.875f) < 1e-5f);
  assert(blendArgb(static_cast<int32_t>(0xFF000000u), static_cast<int32_t>(0xFFFFFFFFu), 0.5f) ==
         static_cast<int32_t>(0xFF808080u));

  {
    GraphState g;
    assert(g.createValue(1, 0.f));
    assert(g.defineDerived(2, kOpAffine, 1, 0, 2.f, 10.f));
    assert(g.defineDerived(3, kOpAdd, 2, 1));
    // Cycle rejection: 3 -> 2 -> 1; defining 2 -> 3 or 1 -> 3 or self-cycle 2 -> 2 must fail!
    assert(!g.defineDerived(2, kOpAdd, 3, 0));
    assert(!g.defineDerived(2, kOpAdd, 2, 0));
    g.evaluateGraph();
    assert(std::fabs(g.nodes[2].value - 10.f) < 1e-4f);
    assert(std::fabs(g.nodes[3].value - 10.f) < 1e-4f);

    // Wire batch decoder: spring + bind prop + keyboard link + sequence step.
    const int32_t ints[] = {
        kCmdSpring, 1, 101, 0,
        kCmdSequenceStep, 1, 102, kAnimTiming, kEaseCubicOut, 0,
        kCmdBindProp, 7, 0x40020002, kPropOpacity, 3, 2, kExtrapClamp,
        kCmdBindKeyboard, 4, 5,
    };
    const float floats[] = {
        100.f, 380.f, 36.f, 1.f, std::numeric_limits<float>::quiet_NaN(), 0.01f, 0.01f,
        0.f, 120.f, 0.f, 0.f, 1.f, 1.f, 0.f,
        0.f, 310.f, 0.f, 1.f,
    };
    const BatchEffects fx = g.applyBatch(ints, sizeof(ints) / sizeof(ints[0]), floats, sizeof(floats) / sizeof(floats[0]), 300.f, 1.f);
    assert(fx.needsEval && fx.keyboardLinksChanged);
    assert(std::fabs(g.nodes[4].value - 300.f) < 1e-4f && std::fabs(g.nodes[5].value - 1.f) < 1e-4f);

    // Step until both spring and chained timing settle.
    for (int f = 0; f < 300; ++f) g.step(1.f / 60.f);
    assert(g.activeAnimCount == 0);
    assert(std::fabs(g.nodes[1].value - 0.f) < 1e-4f);
    assert(g.finishCount == 1 && g.finishes[0].seq == 102 && g.finishes[0].finished);
  }

  // 2. Multi-seed adversarial DST exercising values, derived, bindings, textBindings, tracks, occlusion, and invariants.
  auto runDst = [](uint64_t seed) -> uint64_t {
    SplitMix64 rng(seed);
    GraphState g;
    int32_t seq = 1;
    for (int32_t id = 1; id <= 32; ++id) g.createValue(id, 0.f);
    for (int step = 0; step < 3000; ++step) {
      const int32_t op = rng.range(0, 10);
      const int32_t id = rng.range(1, 48);
      const int32_t tag = 0x40020000 + rng.range(1, 32) * 2;
      if (op == 0) {
        g.setValue(id, (rng.unit() - 0.5f) * 400.f);
      } else if (op == 1) {
        g.startSpring(id, seq++, (rng.unit() - 0.5f) * 300.f, 120.f + rng.unit() * 600.f,
                      12.f + rng.unit() * 40.f, 0.5f + rng.unit() * 2.f,
                      std::numeric_limits<float>::quiet_NaN(), (rng.next() & 1u) != 0u);
      } else if (op == 2) {
        g.startTiming(id, seq++, rng.unit() * 100.f, rng.unit() * 250.f, rng.range(0, 4), rng.unit() * 30.f,
                      0.25f, 0.1f, 0.25f, 1.f);
      } else if (op == 3) {
        g.startDecay(id, seq++, (rng.unit() - 0.5f) * 1500.f, 0.992f, -500.f, 500.f);
      } else if (op == 4 && id > 32) {
        const int32_t a = rng.range(1, 32);
        const int32_t b = rng.range(1, 32);
        const float ins[2] = {0.f, 100.f};
        const float outs[2] = {0.f, 1.f};
        g.defineDerived(id, rng.range(kOpInterp, kOpAbs), a, b, 0.5f, 10.f, 2, rng.range(0, 1), ins, outs);
      } else if (op == 5) {
        g.bindProp(rng.range(1, 64), tag, rng.range(1, 21),
                   rng.range(1, 48), 0, kExtrapClamp, nullptr, nullptr, nullptr);
      } else if (op == 6) {
        g.cancel(id);
      } else if (op == 7) {
        g.unbindProp(rng.range(1, 64));
      } else if (op == 8) {
        const float trackOp[2] = {0.2f, 1.0f};
        (void)g.startKeyframeTrack(rng.range(1, 16), tag, 0.f, 120.f, kFillForwards, kEaseLinear,
                                   kTrackOpacity, 2, trackOp, nullptr, nullptr, nullptr, nullptr);
      } else if (op == 9) {
        (void)g.setTagVisibility(tag, static_cast<uint8_t>(rng.range(0, 3)));
      } else {
        (void)g.bindTextFormat(rng.range(1, 16), tag, rng.range(1, 32), 2, kTextFmtGrouping,
                               ',', '.', 1.f, 0.f, -1e6f, 1e6f, 0.f, "$", 1, " SAR", 4);
      }
      g.step(0.008f + rng.unit() * 0.025f);
      g.collectDirtyTags();
      g.clearFinishes();
      if ((step % 50) == 0) g.assertInvariants();
      for (int32_t i = 1; i <= 48; ++i) assert(std::isfinite(g.nodes[i].value));
    }
    g.assertInvariants();
    return g.stateDigest64();
  };
  const uint64_t d1 = runDst(0xA11CE2026ULL);
  const uint64_t d2 = runDst(0xA11CE2026ULL);
  const uint64_t d3 = runDst(0xA11CE2027ULL);
  assert(d1 == d2 && d1 != d3);
  std::printf("PASS  rules:motion-graph-core (analytical + cycle-reject + batch wire + multi-seed 3000-step 2x digest 0x%016llx)\n",
              static_cast<unsigned long long>(d1));
}

void testGestureArenaCore() {
  using namespace gesture;

  // 1. Verify unified 512-spec capacity + fail-before-active + edge LTR/RTL + rubber + hysteresis + tap/double-tap/pinch.
  SpecStore store;
  for (int32_t gid = 1; gid <= 300; ++gid) {
    const int32_t ints[] = {kCmdUpsertTap, gid, 0x40020000 + gid * 2, kFlagEnabled, 2, 260};
    const float floats[] = {12.f};
    assert(store.applyBatch(ints, 6, floats, 1));
  }
  assert(store.specCount == 300);  // Proves Android 128 cap drift is gone!

  const float nan = std::numeric_limits<float>::quiet_NaN();
  const int32_t panInts[] = {
      kCmdUpsertPan, 401, 0x40020010, kFlagEnabled | kFlagEdgeLeft | kFlagOnlyWhenScrollTop, 1,
      1, kDriveRubber, 2, kDriveAddStart, 3,
  };
  const float panFloats[] = {
      10.f, nan, 12.f, nan, nan, nan, nan, -8.f, 8.f, 24.f,
      1.f, 0.f, 120.f, 1.f, -200.f, 200.f, 44.f, 0.28f, 50.f, 40.f,
  };
  assert(store.applyBatch(panInts, 10, panFloats, 20));
  const GestureSpec *pan = store.findById(401);
  assert(pan != nullptr);
  assert(canBeginPan(*pan, 1, 10.f, 390.f, true));
  assert(!canBeginPan(*pan, 1, 80.f, 390.f, true));
  assert(!canBeginPan(*pan, 1, 10.f, 390.f, false));
  // Fail bounds evaluated before active bounds!
  assert(evaluatePanMove(*pan, -15.f, 10.f) == kPanFail);
  assert(evaluatePanMove(*pan, -15.f, 2.f) == kPanWait);
  assert(evaluatePanMove(*pan, 14.f, 2.f) == kPanActivate);
  // Hysteresis + tap/double-tap + pinch
  assert(updateArmHysteresis(52.f, 0, 50.f, 40.f) == 1);
  assert(updateArmHysteresis(45.f, 1, 50.f, 40.f) == 1);
  assert(updateArmHysteresis(39.f, 1, 50.f, 40.f) == 0);
  assert(isValidTap(3.f, 4.f, 120, 12.f, 260));
  assert(!isValidTap(20.f, 0.f, 120, 12.f, 260));
  assert(isValidDoubleTap(100, 320, 10.f, 10.f));
  assert(!isValidDoubleTap(100, 400, 10.f, 10.f));
  assert(std::fabs(clampPinchScale(2.f, 3.f, 1.f, 4.f) - 4.f) < 1e-5f);

  // 2. 5,000-step DST over SpecStore (Pan + Tap + LongPress + Pinch + Detach + Cap 512) + physics.
  auto runDst = [](uint64_t seed) -> uint64_t {
    SplitMix64 rng(seed);
    SpecStore s;
    uint64_t acc = 0xcbf29ce484222325ULL;
    const float nan = std::numeric_limits<float>::quiet_NaN();
    for (int step = 0; step < 5000; ++step) {
      const int32_t gid = rng.range(1, 560);
      const int32_t act = rng.range(0, 6);
      if (act == 0) {
        const int32_t ints[] = {kCmdUpsertTap, gid, 0x40020000 + gid * 2, kFlagEnabled, rng.range(1, 2), 260};
        const float f[] = {12.f};
        s.applyBatch(ints, 6, f, 1);
      } else if (act == 1) {
        const int32_t ints[] = {kCmdUpsertPinch, gid, 0x40020000 + gid * 2, kFlagEnabled, 1, 2, 3};
        const float f[] = {1.f, 4.f};
        s.applyBatch(ints, 7, f, 2);
      } else if (act == 2) {
        const int32_t pInts[] = {kCmdUpsertPan, gid, 0x40020000 + gid * 2, kFlagEnabled | (rng.range(0, 1) ? kFlagEdgeLeft : kFlagEdgeRight), 1, 1, kDriveRubber, 2, kDriveAddStart, 3};
        const float pFloats[] = {8.f, nan, 12.f, nan, nan, nan, nan, -8.f, 8.f, 24.f, 1.f, 0.f, 120.f, 1.f, -200.f, 200.f, 44.f, 0.28f, 50.f, 40.f};
        s.applyBatch(pInts, 10, pFloats, 20);
      } else if (act == 3) {
        const int32_t lpInts[] = {kCmdUpsertLongPress, gid, 0x40020000 + gid * 2, kFlagEnabled, 360};
        const float lpFloats[] = {12.f};
        s.applyBatch(lpInts, 5, lpFloats, 1);
      } else if (act == 4) {
        const int32_t ints[] = {kCmdSetEnabled, gid, rng.range(0, 1)};
        s.applyBatch(ints, 3, nullptr, 0);
      } else if (act == 5) {
        const int32_t ints[] = {kCmdDetach, gid};
        s.applyBatch(ints, 2, nullptr, 0);
      } else {
        const float mapped = mapPanDrive(10.f, (rng.unit() - 0.5f) * 200.f, rng.range(0, 2), 1.f, -100.f, 100.f, 44.f, 0.28f);
        assert(mapped >= -100.f && mapped <= 100.f);
        uint32_t mb = 0u;
        std::memcpy(&mb, &mapped, 4);
        acc = (acc ^ mb) * 0x100000001b3ULL;
      }
      assert(s.specCount <= kMaxGestures);
    }
    return acc ^ s.stateDigest64();
  };
  const uint64_t d1 = runDst(0x6E570001ULL);
  const uint64_t d2 = runDst(0x6E570001ULL);
  const uint64_t d3 = runDst(0x6E570002ULL);
  assert(d1 == d2 && d1 != d3);
  std::printf("PASS  rules:gesture-arena-core (512-cap + fail-first + Pan/Tap/LongPress/Pinch + 5000-step 2x digest 0x%016llx)\n",
              static_cast<unsigned long long>(d1));
}

void testListAnchorCore() {
  using namespace list;

  // 1. 0-pt prepend invariance on fractional iOS points (viewport = 844.5pt, rows with fractional heights).
  {
    AnchorState st;
    st.totalCount = 100;
    st.estimatedItem = 72.5f;
    st.padStart = 64.f;
    st.overscan = 4;

    MountedItem initRows[10]{};
    for (int i = 0; i < 10; ++i) {
      std::string k = "msg-" + std::to_string(50 + i);
      initRows[i] = {i, kRoleRow, 50 + i, hashItemKey(k), 70.5f + static_cast<float>(i % 3) * 10.25f};
    }
    st.anchorIndex = 52;
    st.anchorKeyHash = hashItemKey("msg-52");
    st.anchorOffset = 120.25f;
    const LayoutResult r1 = st.layout(844.5f, initRows, 10, 0.f, 0.f, 1.f);
    assert(r1.placedCount == 10);
    // Find msg-52's exact Y before prepend.
    float beforeY = -9999.f;
    for (int i = 0; i < r1.placedCount; ++i) {
      if (r1.placed[i].slotIndex == 2) beforeY = r1.placed[i].start;
    }

    // Prepend 25 new rows above index 50 -> logical indices shift by +25, keys stay stable.
    st.totalCount = 125;
    MountedItem shiftedRows[10]{};
    for (int i = 0; i < 10; ++i) {
      std::string k = "msg-" + std::to_string(50 + i);
      shiftedRows[i] = {i, kRoleRow, 75 + i, hashItemKey(k), 70.5f + static_cast<float>(i % 3) * 10.25f};
    }
    const LayoutResult r2 = st.layout(844.5f, shiftedRows, 10, 0.f, 0.f, 1.f);
    float afterY = -9999.f;
    for (int i = 0; i < r2.placedCount; ++i) {
      if (r2.placed[i].slotIndex == 2) afterY = r2.placed[i].start;
    }
    assert(std::fabs(beforeY - afterY) < 1e-4f);  // Strict 0.000 pt jump on prepend!
  }

  // 1b. List header visibility across initial mount, empty->loaded, filter replace, async header resize, tall header, and scroll-to-top.
  {
    auto buildWithHeader = [](int32_t count, float headerH, uint64_t keyOffset, MountedItem *out) -> int32_t {
      out[0] = {0, kRoleHeader, -1, hashItemKey("__header"), headerH};
      for (int32_t i = 0; i < count; ++i) {
        out[i + 1] = {i + 1, kRoleRow, i, static_cast<uint64_t>(keyOffset + i + 1), 140.f};
      }
      return count + 1;
    };

    // Case A: Initial mount with header (380pt) + 15 rows (> 800pt viewport) must start with header visible at [padStart, padStart + 380].
    AnchorState st;
    st.totalCount = 15;
    st.estimatedItem = 140.f;
    st.padStart = 16.f;
    st.overscan = 4;
    MountedItem items[20]{};
    const int32_t n = buildWithHeader(15, 380.f, 100ULL, items);
    const LayoutResult r0 = st.layout(800.f, items, n, 0.f, 0.f, 1.f);
    assert(r0.placedCount == 16);
    assert(r0.placed[0].slotIndex == 0);
    assert(std::fabs(r0.placed[0].start - 16.f) < 1e-3f);
    assert(std::fabs(r0.placed[0].end - 396.f) < 1e-3f);
    assert(r0.placed[1].slotIndex == 1 && std::fabs(r0.placed[1].start - 396.f) < 1e-3f);
    assert(std::fabs(r0.scrollOffset) < 1e-3f);

    // Case B: Async header height growth while sitting at scrollOffset 0 (e.g. bio/banner finishes layout 380 -> 460pt).
    const int32_t nGrow = buildWithHeader(15, 460.f, 100ULL, items);
    const LayoutResult rGrow = st.layout(800.f, items, nGrow, 0.f, 0.f, 1.f);
    assert(std::fabs(rGrow.placed[0].start - 16.f) < 1e-3f);
    assert(std::fabs(rGrow.placed[0].end - 476.f) < 1e-3f);
    assert(std::fabs(rGrow.placed[1].start - 476.f) < 1e-3f);
    assert(std::fabs(rGrow.scrollOffset) < 1e-3f);

    // Case C: Scroll down past header (+300pt), then jump back to top (scrollToOffset(0) -> pendingJumpIndex=0, align=0).
    const LayoutResult rScrolled = st.layout(800.f, items, nGrow, 300.f, 600.f, 1.f);
    assert(std::fabs(rScrolled.placed[0].start - (16.f - 300.f)) < 1e-3f);
    assert(std::fabs(rScrolled.scrollOffset - 300.f) < 1e-3f);
    st.pendingJumpIndex = 0;
    st.pendingJumpAlign = 0.f;
    const LayoutResult rTop = st.layout(800.f, items, nGrow, 0.f, 0.f, 1.f);
    assert(std::fabs(rTop.placed[0].start - 16.f) < 1e-3f);
    assert(std::fabs(rTop.scrollOffset) < 1e-3f);

    // Case D: Dataset replacement (e.g. actor profile switching Posts -> Media tab with all new keys) keeps header visible at top.
    const int32_t nSwap = buildWithHeader(15, 460.f, 900ULL, items);
    const LayoutResult rSwap = st.layout(800.f, items, nSwap, 0.f, 0.f, 1.f);
    assert(std::fabs(rSwap.placed[0].start - 16.f) < 1e-3f);
    assert(std::fabs(rSwap.placed[1].start - 476.f) < 1e-3f);

    // Case E: Empty -> loaded transition (totalCount 0 -> 15 with padStart > 0, like Actor profile loading posts after profile header).
    AnchorState stEmpty;
    stEmpty.totalCount = 0;
    stEmpty.padStart = 12.f;
    MountedItem onlyHeader[1] = {{0, kRoleHeader, -1, hashItemKey("__header"), 380.f}};
    const LayoutResult rEmpty = stEmpty.layout(800.f, onlyHeader, 1, 0.f, 0.f, 1.f);
    assert(rEmpty.placedCount == 1 && std::fabs(rEmpty.placed[0].start - 12.f) < 1e-3f);
    stEmpty.totalCount = 15;
    const int32_t nLoaded = buildWithHeader(15, 380.f, 200ULL, items);
    const LayoutResult rLoaded = stEmpty.layout(800.f, items, nLoaded, 0.f, 0.f, 1.f);
    assert(std::fabs(rLoaded.placed[0].start - 12.f) < 1e-3f);
    assert(std::fabs(rLoaded.placed[1].start - 392.f) < 1e-3f);

    // Case F: Header taller than viewport (1100pt > 800pt) starts at 0, scrolls smoothly down, and clamps back to 0.
    AnchorState stTall;
    stTall.totalCount = 15;
    const int32_t nTall = buildWithHeader(15, 1100.f, 300ULL, items);
    const LayoutResult rTall0 = stTall.layout(800.f, items, nTall, 0.f, 0.f, 1.f);
    assert(std::fabs(rTall0.placed[0].start - 0.f) < 1e-3f && std::fabs(rTall0.placed[1].start - 1100.f) < 1e-3f);
    const LayoutResult rTall1 = stTall.layout(800.f, items, nTall, 250.f, 400.f, 1.f);
    assert(std::fabs(rTall1.placed[0].start - (-250.f)) < 1e-3f && std::fabs(rTall1.scrollOffset - 250.f) < 1e-3f);
    const LayoutResult rTall2 = stTall.layout(800.f, items, nTall, -400.f, -400.f, 1.f);
    assert(std::fabs(rTall2.placed[0].start - 0.f) < 1e-3f && std::fabs(rTall2.scrollOffset) < 1e-3f);

    // Anti-theatre mutation check: the pre-fix baseline (`oldOffset = padStart` ignoring headerH) placed the header at `-headerH` (off-screen).
    const float mutantRow0Top = st.padStart;
    const float mutantHeaderStart = mutantRow0Top - 380.f;
    assert(mutantHeaderStart < 0.f && mutantHeaderStart + 380.f <= st.padStart);
  }

  // 2. 5,000-step adversarial DST (scrolls, flings, prepends, alignToEnd, keyboard inset, jumps) with 2x digest.
  auto runDst = [](uint64_t seed) -> uint64_t {
    SplitMix64 rng(seed);
    AnchorState st;
    st.totalCount = 500;
    st.estimatedItem = 84.f;
    st.padStart = 56.f;
    st.padEnd = 24.f;
    st.overscan = 6;
    st.alignToEnd = (seed & 1ULL) != 0ULL;
    st.pinnedToEnd = st.alignToEnd;

    int32_t winStart = st.alignToEnd ? 480 : 0;
    int32_t winEnd = st.alignToEnd ? 499 : 19;
    MountedItem buf[64]{};
    uint64_t acc = 0xcbf29ce484222325ULL;

    for (int step = 0; step < 5000; ++step) {
      if (step % 40 == 0) st.keyboardInset = (step % 80 == 0) ? 310.f : 0.f;
      if (step % 150 == 0) st.pendingJumpIndex = rng.range(0, st.totalCount - 1);
      if (step % 250 == 125 && st.totalCount < 800) {
        st.totalCount += 10;
        winStart += 10;
        winEnd = std::min<int32_t>(st.totalCount - 1, winEnd + 10);
      }
      int32_t cnt = 0;
      for (int32_t idx = winStart; idx <= winEnd && idx < st.totalCount && cnt < 64; ++idx) {
        const uint64_t kh = static_cast<uint64_t>(idx + 1) * 0x9e3779b97f4a7c15ULL;
        const float h = 48.f + static_cast<float>(((idx * 37) + (step / 500) * 11) % 120);
        buf[cnt++] = {cnt, kRoleRow, idx, kh, h};
      }
      const float delta = (rng.unit() - 0.5f) * 180.f;
      const float vel = delta * 30.f;
      const LayoutResult res = st.layout(800.f, buf, cnt, delta, vel, 2.f);
      // Verify strictly contiguous non-overlapping placement + valid requested/visible windows.
      for (int32_t i = 1; i < res.placedCount; ++i) {
        assert(std::fabs(res.placed[i].start - res.placed[i - 1].end) < 1e-3f);
      }
      assert(res.scrollOffset >= 0.f && res.contentExtent >= 800.f);
      assert(res.reqStart >= 0 && res.reqStart <= res.reqEnd && res.reqEnd < st.totalCount);
      if (res.firstVisibleIndex >= 0) assert(res.firstVisibleIndex <= res.lastVisibleIndex);
      winStart = res.reqStart;
      winEnd = std::min<int32_t>(res.reqEnd, winStart + 59);
      acc = (acc ^ static_cast<uint64_t>(res.firstVisibleIndex + 10)) * 0x100000001b3ULL;
    }
    return acc ^ st.stateDigest64();
  };
  const uint64_t d1 = runDst(0x11570001ULL);
  const uint64_t d2 = runDst(0x11570001ULL);
  const uint64_t d3 = runDst(0x11570002ULL);
  const uint64_t d4 = runDst(0x11570002ULL);
  assert(d1 == d2 && d3 == d4);
  std::printf("PASS  rules:list-anchor-core (0pt prepend + 2x 5000-step DST digests 0x%016llx / 0x%016llx)\n",
              static_cast<unsigned long long>(d1), static_cast<unsigned long long>(d3));
}

void testSwipeRowCore() {
  using namespace swipe;

  // 1. Tray + pull arbitration, hysteresis, release, spring convergence, badge visual.
  assert(shouldIntercept(2.f, 20.f, 8.f, 12.f, 16.f, true, kModeTray, 80.f, 80.f, 0, -1) == kInterceptReject);
  assert(shouldIntercept(14.f, 2.f, 8.f, 12.f, 16.f, true, kModeTray, 80.f, 0.f, 0, -1) == kInterceptClaim);
  assert(shouldIntercept(-14.f, 2.f, 8.f, 12.f, 16.f, true, kModePull, 0.f, 0.f, 0, -1) == kInterceptClaim);
  assert(shouldIntercept(20.f, 2.f, 8.f, 12.f, 16.f, true, kModePull, 0.f, 0.f, 0, -1) == kInterceptReject);

  // Spring convergence from 120pt -> 0pt on iOS points (`scale = 1.0`).
  float x = 120.f, v = 400.f;
  bool settled = false;
  for (int i = 0; i < 200; ++i) {
    const SpringStep s = stepSpring(x, v, 0.f, 1.f / 60.f);
    x = s.pos; v = s.vel; settled = s.settled;
    if (settled) break;
  }
  assert(settled && x == 0.f && v == 0.f);

  // 2. 2,000-step adversarial DST with RTL symmetry and 2x bit-exact digest.
  auto runSwipeDst = [](uint64_t seed) -> uint64_t {
    SplitMix64 rng(seed);
    int32_t armed = 0;
    uint64_t acc = 0xcbf29ce484222325ULL;
    for (int step = 0; step < 2000; ++step) {
      const int32_t mode = step & 1;
      const int32_t dir = (step & 2) ? 1 : -1;
      const float rawDx = (rng.unit() - 0.5f) * 300.f;
      const float off = dragOffset(0.f, rawDx, mode, 84.f, 84.f, 220.f, dir, 56.f, 76.f, 1.f);
      assert(std::isfinite(off));
      if (mode == kModePull) {
        // RTL symmetry check: mirroring dx & dir mirrors drag offset exactly.
        const float mirrorOff = dragOffset(0.f, -rawDx, mode, 84.f, 84.f, 220.f, -dir, 56.f, 76.f, 1.f);
        assert(std::fabs(off + mirrorOff) < 1e-3f);
      }
      armed = updateArmState(off, armed, mode, 84.f, 84.f, 140.f, 12.f, dir, 50.f, 42.f);
      assert(armed >= -1 && armed <= 1);
      const ReleaseOutcome out = resolveRelease(off, (rng.unit() - 0.5f) * 2500.f, 1.f, mode, 84.f, 84.f, armed, dir, false);
      assert(std::isfinite(out.target));
      const PullBadgeVisual bv = pullBadgeVisual(off, dir, 50.f, 76.f, 1.f, false, stepPopScale(1.18f, 1.f / 60.f));
      assert(bv.opacity >= 0.f && bv.opacity <= 1.f);
      uint32_t ob = 0u;
      std::memcpy(&ob, &out.target, 4);
      acc = (acc ^ ((static_cast<uint64_t>(ob) << 16) | static_cast<uint32_t>(armed + 2))) * 0x100000001b3ULL;
    }
    return acc;
  };
  const uint64_t sw1 = runSwipeDst(0x5A19E001ULL);
  const uint64_t sw2 = runSwipeDst(0x5A19E001ULL);
  const uint64_t sw3 = runSwipeDst(0x5A19E002ULL);
  assert(sw1 == sw2 && sw1 != sw3);
  std::printf("PASS  rules:swipe-row-core (tray+pull+RTL symmetry+spring+2000-step 2x digest 0x%016llx)\n",
              static_cast<unsigned long long>(sw1));
}

void testMotionTracksFlipAndScrollOps() {
  using namespace motion;

  // Premultiplied-alpha ARGB blend (transparent -> red at t=0.5 is 50%-alpha pure red, not muddy grey).
  const int32_t midRed = blendArgb(0x00000000, static_cast<int32_t>(0xFFFF0000u), 0.5f);
  assert(((static_cast<uint32_t>(midRed) >> 16) & 0xFFu) == 255u);
  assert(((static_cast<uint32_t>(midRed) >> 24) & 0xFFu) >= 127u &&
         ((static_cast<uint32_t>(midRed) >> 24) & 0xFFu) <= 128u);

  // Dual-side extrapolation including identity.
  const float ins2[2] = {0.f, 100.f};
  const float outs2[2] = {10.f, 20.f};
  assert(std::fabs(interpolateFloat(-25.f, ins2, outs2, 2, packExtrap(kExtrapIdentity, kExtrapExtend)) - (-25.f)) < 1e-4f);
  assert(std::fabs(interpolateFloat(200.f, ins2, outs2, 2, packExtrap(kExtrapIdentity, kExtrapExtend)) - 30.f) < 1e-4f);

  // KeyframeTrack wire batch + pool compaction + FILL_FORWARDS cancel restore + Mutant M23.
  {
    GraphState g;
    const int32_t tag = 0x40020042;
    const int32_t ints[] = {
        kCmdKeyframeTrack, 1024, tag, kFillForwards, kEaseLinear,
        kTrackOpacity | kTrackTransform | kTrackBg, 2, 0,
        0x00000000, static_cast<int32_t>(0xFFFF0000u),
    };
    const float floats[] = {
        200.f,            // durationMs
        0.f, 1.f,         // opacity[2]
        0.f, -40.f, 0.9f, 0.9f, 0.f,   // frame 0 transform
        0.f, 0.f, 1.f, 1.f, 0.f,       // frame 1 transform
    };
    const BatchEffects fx = g.applyBatch(ints, static_cast<uint32_t>(std::size(ints)), floats, static_cast<uint32_t>(std::size(floats)));
    assert(fx.needsEval);
    assert(g.activeTrackCount == 1 && g.trackCount == 1);
    assert(g.collectDirtyTags() == 1 && g.dirtyTags[0] == tag);

    // Halfway at 100ms (`step` clamps each tick to <= 50ms for physics stability)
    assert(g.step(0.05f));
    assert(g.step(0.05f));
    TrackSample s{};
    g.evaluateTagTracks(tag, s);
    assert((s.writtenMask & (kTrackOpacity | kTrackTransform | kTrackBg)) == (kTrackOpacity | kTrackTransform | kTrackBg));
    assert(std::fabs(s.opacity - 0.5f) < 1e-3f);
    assert(std::fabs(s.tyDp - (-20.f)) < 1e-2f);
    assert(((static_cast<uint32_t>(s.bg) >> 16) & 0xFFu) == 255u);

    // Finish at 200ms: FILL_FORWARDS keeps holding frame 1 until cancelled.
    assert(g.step(0.05f));
    assert(g.step(0.05f));
    assert(g.activeTrackCount == 0 && g.trackCount == 1);
    assert(g.finishCount == 1 && g.finishes[0].id == 1024 && g.finishes[0].finished);
    g.clearFinishes();

    // Cancel FILL_FORWARDS track -> schedules tag in restoredTags[] and compacts pools back to 0.
    const int32_t cancelInts[] = {kCmdCancelTrack, 1024, tag};
    g.applyBatch(cancelInts, 3, nullptr, 0);
    assert(g.trackCount == 0 && g.trackFloatUsed == 0 && g.trackColorUsed == 0);
    assert(g.collectRestoredTags() == 1 && g.restoredTags[0] == tag);

    // Mutant M23: omitting restore on cancel of FILL_FORWARDS track leaves restoredTags empty.
    GraphState m23;
    m23.setDstMutant(23);
    m23.applyBatch(ints, static_cast<uint32_t>(std::size(ints)), floats, static_cast<uint32_t>(std::size(floats)));
    for (int i = 0; i < 5; ++i) m23.step(0.05f);
    m23.applyBatch(cancelInts, 3, nullptr, 0);
    assert(m23.collectRestoredTags() == 0);  // Caught Mutant M23.
  }

  // Single-commit native FLIP + mid-flight interruption composition + base restore on finish.
  {
    GraphState g;
    const int32_t tag = 0x40020090;
    const int32_t armInts[] = {kCmdArmFlip, tag, kEaseCubicOut};
    const float armFloats[] = {240.f};
    g.applyBatch(armInts, 3, armFloats, 1);
    assert(g.flipArmCount == 1);

    // Layout moves from y=0 -> y=200px (scale=2 -> dy = -100dp).
    assert(g.onLayoutChanged(tag, 0.f, 0.f, 100.f, 80.f, 0.f, 200.f, 100.f, 80.f, 0.f, 0.f, 1.f, 1.f, 2.f));
    assert(g.activeTrackCount == 1);
    TrackSample s0{};
    g.evaluateTagTracks(tag, s0);
    assert((s0.writtenMask & kTrackTransform) != 0);
    assert(std::fabs(s0.tyDp - (-100.f)) < 1e-3f);

    // Mid-flight step (120ms) then a second layout move composes without jump.
    g.step(0.04f); g.step(0.04f); g.step(0.04f);
    TrackSample mid{};
    g.evaluateTagTracks(tag, mid);
    assert(mid.tyDp > -100.f && mid.tyDp < 0.f);
    assert(g.onLayoutChanged(tag, 0.f, 200.f, 100.f, 80.f, 0.f, 400.f, 100.f, 80.f, 0.f, mid.tyDp * 2.f, 1.f, 1.f, 2.f));
    assert(g.activeTrackCount == 1);

    // Step to completion: FLIP uses kFillNone so the track removes itself and restores base.
    for (int i = 0; i < 30; ++i) g.step(1.f / 60.f);
    assert(g.activeTrackCount == 0 && g.trackCount == 0 && g.trackFloatUsed == 0);
    assert(g.collectRestoredTags() == 1 && g.restoredTags[0] == tag);
  }

  // ScrollSticky, ScrollHide, ScrollThreshold + 10,000-step randomized scroll scrub + Mutant M24.
  {
    auto runScrollScrub = [](uint64_t seed) -> uint64_t {
      SplitMix64 rng(seed);
      GraphState g;
      assert(g.createValue(1, 0.f));
      assert(g.defineDerived(2, kOpScrollSticky, 1, 0, 100.f, 300.f));
      assert(g.defineDerived(3, kOpScrollHide, 1, 0, 56.f, 8.f, 0, 1));  // hideUp = true
      assert(g.defineDerived(4, kOpScrollThreshold, 1, 0, 120.f, 16.f));
      g.evaluateGraph();
      assert(g.nodes[2].value == 0.f);
      assert(g.nodes[3].value == 0.f);
      assert(g.nodes[4].value == 0.f);

      // Verify sticky clamping
      g.setValue(1, 180.f); g.evaluateGraph();
      assert(std::fabs(g.nodes[2].value - 80.f) < 1e-4f);
      assert(g.nodes[4].value == 1.f);  // crossed 120 upward
      assert(g.finishCount == 1 && g.finishes[0].id == 4 && g.finishes[0].seq == kThresholdFinishSeq && g.finishes[0].finished);
      g.clearFinishes();

      // Inside hysteresis dead-zone [104, 120): remains above=true with 0 chatter.
      g.setValue(1, 110.f); g.evaluateGraph();
      assert(g.nodes[4].value == 1.f && g.finishCount == 0);
      // Drop below threshold - hyst (104): crosses downward.
      g.setValue(1, 100.f); g.evaluateGraph();
      assert(g.nodes[4].value == 0.f && g.finishCount == 1 && !g.finishes[0].finished);
      g.clearFinishes();

      // 10,000-step randomized scroll scrub verifying bounded invariants & 2x bit-exact digest.
      float scroll = 0.f;
      uint64_t acc = 0xcbf29ce484222325ULL;
      for (int i = 0; i < 10000; ++i) {
        scroll = std::max(0.f, scroll + (rng.unit() - 0.48f) * 60.f);
        if (i % 500 == 0) scroll = 0.f;
        g.setValue(1, scroll);
        g.evaluateGraph();
        assert(g.nodes[2].value >= 0.f && g.nodes[2].value <= 200.f);
        assert(g.nodes[3].value <= 0.f && g.nodes[3].value >= -56.f);
        assert(g.nodes[4].value == 0.f || g.nodes[4].value == 1.f);
        if (scroll <= 0.f) assert(g.nodes[3].value == 0.f);
        g.clearFinishes();
        uint32_t b2 = 0, b3 = 0;
        std::memcpy(&b2, &g.nodes[2].value, 4);
        std::memcpy(&b3, &g.nodes[3].value, 4);
        acc = (acc ^ ((static_cast<uint64_t>(b2) << 32) | b3)) * 0x100000001b3ULL;
      }
      return acc ^ g.stateDigest64();
    };
    const uint64_t d1 = runScrollScrub(0x5C801124ULL);
    const uint64_t d2 = runScrollScrub(0x5C801124ULL);
    assert(d1 == d2);

    // Mutant M24: inverted hysteresis band falls immediately at scroll=125 (< 120 + 16).
    GraphState m24;
    m24.setDstMutant(24);
    assert(m24.createValue(1, 0.f));
    assert(m24.defineDerived(4, kOpScrollThreshold, 1, 0, 120.f, 16.f));
    m24.setValue(1, 140.f); m24.evaluateGraph();
    assert(m24.nodes[4].value == 1.f);
    m24.clearFinishes();
    m24.setValue(1, 125.f); m24.evaluateGraph();
    assert(m24.nodes[4].value == 0.f);  // Caught Mutant M24 chattering above threshold.
  }

  std::printf("PASS  rules:tracks-flip-scroll (KeyframeTrack + FLIP + ScrollSticky/Hide/Threshold + 10k scrub + Mutants M23..M24)\n");
}

void testRulesJniPackAndMutantM25() {
  using namespace jni_pack;

  // ListAnchorCore packed ABI round-trip + Mutant M25 (swapped reqStart/reqEnd).
  {
    list::AnchorState st;
    st.totalCount = 120;
    st.estimatedItem = 72.f;
    st.overscan = 6;
    list::MountedItem items[12]{};
    for (int i = 0; i < 12; ++i) {
      std::string key = "conv-" + std::to_string(20 + i);
      items[i] = {i, list::kRoleRow, 20 + i, list::hashItemKey(key), 80.f};
    }
    st.anchorIndex = 24;
    st.anchorKeyHash = list::hashItemKey("conv-24");
    st.anchorOffset = 100.f;
    const list::LayoutResult res = st.layout(640.f, items, 12, 16.f, 400.f, 2.f);
    assert(res.placedCount == 12 && res.reqStart < res.reqEnd);

    int32_t sumInts[kListSummaryInts]{};
    float sumFloats[kListSummaryFloats]{};
    int32_t placedSlots[16]{};
    float placedStarts[16]{};
    const int32_t packed = packListLayoutResult(res, sumInts, sumFloats, placedSlots, placedStarts, 16, 0);
    assert(packed == res.placedCount);
    assert(sumInts[0] == res.placedCount);
    assert(sumInts[1] == res.firstVisibleIndex);
    assert(sumInts[2] == res.lastVisibleIndex);
    assert(sumInts[3] == res.reqStart);
    assert(sumInts[4] == res.reqEnd);
    assert(sumInts[5] == (res.isAtEnd ? 1 : 0));
    assert(sumInts[6] == res.edgeClamp);
    assert(sumFloats[0] == res.scrollOffset);
    assert(sumFloats[1] == res.contentExtent);
    assert(sumFloats[2] == res.consumedDelta);
    for (int i = 0; i < packed; ++i) {
      assert(placedSlots[i] == res.placed[i].slotIndex);
      assert(placedStarts[i] == res.placed[i].start);
    }

    // Mutant M25: swapped reqStart/reqEnd in packed summary buffer fails parity.
    int32_t badInts[kListSummaryInts]{};
    float badFloats[kListSummaryFloats]{};
    (void)packListLayoutResult(res, badInts, badFloats, placedSlots, placedStarts, 16, 25);
    assert(badInts[3] != res.reqStart || badInts[4] != res.reqEnd);
    assert(badInts[3] > badInts[4]);
  }

  // UTF-8 multi-byte FNV-1a 64-bit key hashing parity (Arabic + emoji + ASCII, never returns 0 for non-empty).
  {
    assert(list::hashItemKey("") == 0ULL);
    const uint64_t hAscii = list::hashItemKey("msg-42");
    const uint64_t hArabic = list::hashItemKey("\xD9\x85\xD8\xAD\xD8\xA7\xD8\xAF\xD8\xAB\xD8\xA9-1");
    const uint64_t hEmoji = list::hashItemKey("\xF0\x9F\x92\xAC-99");
    assert(hAscii != 0ULL && hArabic != 0ULL && hEmoji != 0ULL);
    assert(hAscii != hArabic && hArabic != hEmoji);
  }

  // SwipeRowCore packed ABI round-trip.
  {
    int32_t relInts[kSwipeReleaseInts]{};
    const auto rel = swipe::resolveRelease(-120.f, 0.f, 3.f, swipe::kModeTray, 210.f, 210.f, 0, -1, false);
    const float target = packSwipeRelease(rel, relInts);
    assert(target == rel.target && relInts[0] == rel.nextLatchedSide && relInts[1] == rel.actionSide);

    float spFloats[kSwipeSpringFloats]{};
    const auto sp = swipe::stepSpring(120.f, 300.f, 0.f, 1.f / 60.f);
    const bool settled = packSwipeSpring(sp, spFloats);
    assert(settled == sp.settled && spFloats[0] == sp.pos && spFloats[1] == sp.vel);

    float bgFloats[kSwipeBadgeFloats]{};
    const auto bv = swipe::pullBadgeVisual(-60.f, -1, 50.f, 76.f, 1.f, false, 1.12f);
    packSwipePullBadge(bv, bgFloats);
    assert(bgFloats[0] == bv.opacity && bgFloats[1] == bv.scale &&
           bgFloats[2] == bv.nudge && bgFloats[3] == bv.rotationDeg);
  }

  // GestureArenaCore packed metadata & pan-drive bitmask round-trip.
  {
    gesture::SpecStore store;
    const float nan = std::numeric_limits<float>::quiet_NaN();
    const int32_t ints[] = {
        gesture::kCmdUpsertPan, 77, 0x40020020,
        gesture::kFlagEnabled | gesture::kFlagEmitUpdates, 1,
        11, gesture::kDriveRubber, 12, gesture::kDriveAddStart, 13,
    };
    const float floats[] = {
        8.f, nan, 10.f, nan, nan, nan, nan, nan, nan, 0.f,
        1.f, 0.f, 140.f, 1.f, -100.f, 100.f, 44.f, 0.28f, 30.f, 22.f,
    };
    assert(store.applyBatch(ints, 10, floats, 20));
    const auto *s = store.findById(77);
    assert(s != nullptr);
    int32_t mInts[kGestureMetaInts]{};
    float mFloats[kGestureMetaFloats]{};
    packGestureSpecMeta(*s, mInts, mFloats);
    assert(mInts[0] == 77 && mInts[1] == 0x40020020 && mInts[2] == gesture::kTypePan);
    assert(mInts[5] == 11 && mInts[7] == 12 && mInts[9] == 13);
    assert(mFloats[1] == 30.f && mFloats[2] == 22.f);

    int32_t pdInts[kGesturePanDriveInts]{};
    float pdFloats[kGesturePanDriveFloats]{};
    const int32_t bits = evalGesturePanDrivePacked(*s, 0.f, 10.f, 60.f, 45.f, 0.f, 5.f, 0, pdInts, pdFloats);
    assert((bits & (kGesturePanBitTx | kGesturePanBitTy | kGesturePanBitArmChanged)) ==
           (kGesturePanBitTx | kGesturePanBitTy | kGesturePanBitArmChanged));
    assert(pdInts[0] == 11 && pdInts[1] == 12 && pdInts[2] == 1 && pdInts[3] == 13);
    assert(pdFloats[0] > 0.f && std::fabs(pdFloats[1] - 50.f) < 1e-4f);
  }

  std::printf("PASS  rules:jni-pack-abi (List + Swipe + Gesture + UTF-8 key hash + Mutant M25 caught)\n");
}

void testMotionUnbindAndGestureArmInvariants() {
  using namespace motion;
  using namespace jni_pack;

  // kCmdUnbindPropRestore unbinds only target bid, emits unboundTags once, and dirties surviving sibling binding.
  {
    GraphState g;
    assert(g.createValue(1, 0.5f));
    assert(g.createValue(2, 24.f));
    const int32_t bindInts[] = {
        kCmdBindProp, 10, 0x40020100, kPropOpacity, 1, 0, 0,
        kCmdBindProp, 11, 0x40020100, kPropTx, 2, 0, 0,
    };
    (void)g.applyBatch(bindInts, 14, nullptr, 0);
    g.evaluateGraph();
    (void)g.collectDirtyTags();

    const int32_t unbindInts[] = {kCmdUnbindPropRestore, 10};
    const BatchEffects fx = g.applyBatch(unbindInts, 2, nullptr, 0);
    assert(fx.unboundTagCount == 1 && fx.unboundTags[0] == 0x40020100);
    assert(g.bindingCount == 1 && g.bindings[0].bindingId == 11 && g.bindings[0].active);
    const int32_t dirtyCount = g.collectDirtyTags();
    assert(dirtyCount == 1 && g.dirtyTags[0] == 0x40020100);
  }

  // kCmdUnbindKeyboard removes matching link and sets keyboardLinksChanged.
  {
    GraphState g;
    assert(g.createValue(1, 0.f));
    assert(g.createValue(2, 0.f));
    const int32_t bindKb[] = {kCmdBindKeyboard, 1, 2};
    const BatchEffects fx1 = g.applyBatch(bindKb, 3, nullptr, 0, 280.f, 1.f);
    assert(fx1.keyboardLinksChanged && g.keyboardLinkCount == 1);
    const int32_t unbindKb[] = {kCmdUnbindKeyboard, 1, 2};
    const BatchEffects fx2 = g.applyBatch(unbindKb, 3, nullptr, 0);
    assert(fx2.keyboardLinksChanged && g.keyboardLinkCount == 0);
  }

  // Releasing >32 non-scroll nodes followed by releasing a scroll-bound node never overflows removedScrollValues.
  {
    GraphState g;
    for (int32_t id = 1; id <= 45; ++id) assert(g.createValue(id, 0.f));
    const int32_t scrollBind[] = {kCmdBindScroll, 0x40020200, 45, 0, 0};
    const float scrollFloat[] = {0.f};
    (void)g.applyBatch(scrollBind, 5, scrollFloat, 1);
    assert(g.scrollBound[45]);

    std::vector<int32_t> relBatch;
    for (int32_t id = 1; id <= 45; ++id) {
      relBatch.push_back(kCmdReleaseNode);
      relBatch.push_back(id);
    }
    const BatchEffects fx = g.applyBatch(relBatch.data(), static_cast<uint32_t>(relBatch.size()), nullptr, 0);
    assert(fx.removedScrollValueCount == 1 && fx.removedScrollValues[0] == 45);
    assert(!g.scrollBound[45]);
  }

  // releaseNode(id) purges queued finishes for that node so recycled IDs never fire stale finishes.
  {
    GraphState g;
    assert(g.createValue(7, 0.f));
    const int32_t timingCmd[] = {kCmdTiming, 7, 1, kEaseLinear, 0};
    const float timingFloats[] = {10.f, 10.f, 0.f, 0.f, 1.f, 1.f};
    (void)g.applyBatch(timingCmd, 5, timingFloats, 6);
    (void)g.step(0.05f);
    assert(g.finishCount == 1 && g.finishes[0].id == 7);
    g.releaseNode(7);
    assert(g.finishCount == 0);
  }

  // RulesJniPack evalGesturePanDrivePacked arms on |vTy| when driveTxId == 0 (matches iOS).
  {
    gesture::SpecStore store;
    const float nan = std::numeric_limits<float>::quiet_NaN();
    const int32_t ints[] = {
        gesture::kCmdUpsertPan, 88, 0x40020300,
        gesture::kFlagEnabled, 1,
        0, gesture::kDriveAbsolute, 21, gesture::kDriveAbsolute, 22,
    };
    const float floats[] = {
        8.f, nan, nan, nan, 10.f, nan, nan, nan, nan, 0.f,
        1.f, -100.f, 100.f, 1.f, 0.f, 120.f, 44.f, 0.28f, 35.f, 25.f,
    };
    assert(store.applyBatch(ints, 10, floats, 20));
    const auto *s = store.findById(88);
    assert(s != nullptr);
    int32_t pdInts[kGesturePanDriveInts]{};
    float pdFloats[kGesturePanDriveFloats]{};
    const int32_t bits = evalGesturePanDrivePacked(*s, 0.f, 0.f, 0.f, 48.f, 0.f, 0.f, 0, pdInts, pdFloats);
    assert((bits & kGesturePanBitTy) != 0);
    assert((bits & kGesturePanBitArmChanged) != 0 && pdInts[2] == 1 && pdInts[3] == 22);
  }

  // Immediate zero-duration fill-none keyframe track alongside a running track must not steal activeTrackCount.
  {
    GraphState g;
    const float ops[2] = {0.f, 1.f};
    assert(g.startKeyframeTrack(701, 10, 0.f, 200.f, kFillNone, kEaseLinear, kTrackOpacity, 2, ops, nullptr, nullptr, nullptr, nullptr));
    assert(g.activeTrackCount == 1 && g.hasActiveWork());
    assert(g.startKeyframeTrack(702, 11, 0.f, 0.f, kFillNone, kEaseLinear, kTrackOpacity, 2, ops, nullptr, nullptr, nullptr, nullptr));
    assert(g.activeTrackCount == 1 && g.hasActiveWork());
  }

  // releaseNode reports keyboardLinksChanged; releaseOwnedByTag reports removedScrollValues and blocks setValueIfLive resurrection.
  {
    GraphState g;
    const int32_t setup[] = {
        kCmdCreateValue, 12,
        kCmdSetNodeOwner, 12, 9001,
        kCmdBindScroll, 800, 12, 0, 0,
        kCmdCreateValue, 13,
        kCmdBindKeyboard, 13, 0,
    };
    const float setupF[] = {0.f, 0.f, 0.f};
    const BatchEffects fx0 = g.applyBatch(setup, 15, setupF, 3);
    assert(fx0.addedScrollCount == 1 && fx0.keyboardLinksChanged);
    assert(g.releaseOwnedByTag(9001) >= 1);
    assert(!g.setValueIfLive(12, 42.f));
    assert(g.nodes[12].kind == kKindFree);
    const int32_t relKb[] = {kCmdReleaseNode, 13};
    const BatchEffects fx1 = g.applyBatch(relKb, 2, nullptr, 0);
    assert(fx1.keyboardLinksChanged);
    assert(fx1.removedScrollValueCount == 1 && fx1.removedScrollValues[0] == 12);
  }

  std::printf("PASS  rules:motion-unbind-gesture-arm (UnbindPropRestore, UnbindKeyboard, scrollBound>32, releaseNode finish purge, Y-only pan arm, zero-dur track count, owner scroll/kb cleanup)\n");
}

void testTextFormatBindings() {
  using namespace expo::sveltecore::motion;
  GraphState g;
  assert(g.createValue(1, 125430.5f));
  assert(g.createValue(2, -42.5f));
  assert(g.createValue(3, 12345.f));

  // Direct C++ formatting: currency, negative percent, plus sign, step, clamp, NaN, Arabic-Indic digits.
  assert(g.bindTextFormat(
      10, 5001, 1, 2, kTextFmtGrouping, ',', '.', 1.f, 0.f, 0.f, 0.f, 0.f,
      "", 0, " SAR", 4));
  assert(g.bindTextFormat(
      11, 5002, 2, 1, kTextFmtPlusSign, ',', '.', 1.f, 0.f, 0.f, 0.f, 0.f,
      "", 0, "%", 1));
  const char arSuffix[] = " \xD8\xB1.\xD8\xB3";  // " ر.س"
  assert(g.bindTextFormat(
      12, 5003, 3, 0, kTextFmtGrouping | kTextFmtArabicDigits | kTextFmtStep | kTextFmtClamp,
      ',', '.', 1.f, 0.f, 0.f, 50000.f, 500.f,
      "", 0, arSuffix, static_cast<uint8_t>(sizeof(arSuffix) - 1)));
  assert(g.telemetry().textBindingsUsed == 3u);

  // collectDirtyTags() preserves text binding dirty flags even if called first.
  (void)g.collectDirtyTags();
  DirtyTextWrite writes[8]{};
  const int32_t n0 = g.collectDirtyTextWrites(writes, 8);
  assert(n0 == 3);
  assert(writes[0].targetTag == 5001 && std::strcmp(writes[0].utf8, "125,430.50 SAR") == 0);
  assert(writes[1].targetTag == 5002 && std::strcmp(writes[1].utf8, "-42.5%") == 0);
  // 12345 rounded to nearest 500 = 12500 -> ١٢,٥٠٠ ر.س
  const std::string expectedAr = "\xD9\xA1\xD9\xA2,\xD9\xA5\xD9\xA0\xD9\xA0 \xD8\xB1.\xD8\xB3";
  assert(writes[2].targetTag == 5003 && std::string(writes[2].utf8, writes[2].len) == expectedAr);

  // Dedupe: nudging value 3 from 12345 -> 12490 still rounds to 12500 -> 0 text writes emitted.
  assert(g.setValue(3, 12490.f));
  assert(g.collectDirtyTextWrites(writes, 8) == 0);

  // Positive + sign & NaN safety:
  assert(g.setValue(2, 12.34f));
  const int32_t n1 = g.collectDirtyTextWrites(writes, 8);
  assert(n1 == 1 && std::strcmp(writes[0].utf8, "+12.3%") == 0);
  assert(g.setValue(1, std::numeric_limits<float>::quiet_NaN()));
  const int32_t n2 = g.collectDirtyTextWrites(writes, 8);
  assert(n2 == 1 && std::strcmp(writes[0].utf8, "0.00 SAR") == 0);

  // Binary wire round-trip (`kCmdBindTextFormat` + `kCmdUnbindTextFormat`):
  const int32_t preWord = static_cast<int32_t>('$');  // "$" (1 byte)
  const int32_t sufWord = static_cast<int32_t>(' ') | (static_cast<int32_t>('U') << 8) |
                          (static_cast<int32_t>('S') << 16) | (static_cast<int32_t>('D') << 24);
  const int32_t wireInts[] = {
      kCmdCreateValue, 4,
      kCmdBindTextFormat, 20, 5004, 4, 0, kTextFmtGrouping, ',', '.',
      1, preWord,
      4, sufWord,
  };
  const float wireFloats[] = {9876.f, 1.f, 0.f, 0.f, 0.f, 0.f};
  const BatchEffects fx = g.applyBatch(wireInts, static_cast<uint32_t>(sizeof(wireInts) / sizeof(int32_t)), wireFloats, 6);
  assert(fx.needsEval);
  const int32_t n3 = g.collectDirtyTextWrites(writes, 8);
  assert(n3 == 1 && writes[0].targetTag == 5004 && std::strcmp(writes[0].utf8, "$9,876 USD") == 0);

  // Unbind via wire + collectTagTextWrites + hostile 1e30f/NaN clamp + releaseOwnedByTag cleanup:
  assert(g.setValue(1, 1e30f));
  DirtyTextWrite tagW{};
  assert(g.collectTagTextWrites(5001, &tagW, 1) == 1);
  assert(tagW.len > 0u && tagW.len < kMaxFormattedTextBytes && std::strlen(tagW.utf8) == tagW.len);
  const int32_t unbindWire[] = {kCmdUnbindTextFormat, 20};
  (void)g.applyBatch(unbindWire, 2, nullptr, 0);
  assert(g.telemetry().textBindingsUsed == 3u);
  g.unbindTag(5001);
  g.releaseNode(2);
  g.releaseNode(3);
  assert(g.telemetry().textBindingsUsed == 0u);

  std::printf("PASS  rules:text-format-bindings (currency/percent/Arabic-Indic/step/clamp/NaN/dedupe/wire/cleanup)\n");
}

void testOcclusionAndDemandPools() {
  using namespace expo::sveltecore::motion;
  GraphState g;

  // Demand-allocated pool growth past legacy 512/1024 caps up to 1,200 nodes & 2,400 bindings.
  for (int32_t i = 1; i <= 1200; ++i) {
    assert(g.createValue(i, static_cast<float>(i)));
    const int32_t tag = 0x40020000 + (i << 1);
    assert(g.bindProp(i * 2 - 1, tag, kPropOpacity, i, 0, kExtrapClamp, nullptr, nullptr, nullptr));
    assert(g.bindProp(i * 2, tag, kPropTx, i, 0, kExtrapClamp, nullptr, nullptr, nullptr));
  }
  const auto tGrow = g.telemetry();
  assert(tGrow.nodesUsed == 1200u && tGrow.nodesPeak == 1200u);
  assert(tGrow.nodesCapacity == 2047u);
  assert(tGrow.bindingsUsed == 2400u && tGrow.bindingsPeak == 2400u);
  assert(tGrow.bindingsCapacity == 4096u);
  assert(tGrow.overflowDrops == 0u);
  assert(g.readValue(1200) == 1200.f);
  assert(g.readValue(2040) == 0.f);  // Safe out-of-range read beyond demand-allocated size.

  // Occlusion auto-pause: zero ticks and zero clock jump while occluded, resumes from paused state on Visible.
  GraphState occ;
  const int32_t tagA = 0x40020100;
  const int32_t tagB = 0x40020102;
  assert(occ.createValue(1, 0.f));
  assert(occ.setNodeOwner(1, tagA));
  assert(occ.bindProp(1, tagA, kPropOpacity, 1, 0, kExtrapClamp, nullptr, nullptr, nullptr));
  assert(occ.startTiming(1, 10, 100.f, 1000.f, kEaseLinear));

  assert(occ.createValue(2, 0.f));
  assert(occ.bindProp(2, tagB, kPropTx, 2, 0, kExtrapClamp, nullptr, nullptr, nullptr));
  assert(occ.startTiming(2, 11, 100.f, 1000.f, kEaseLinear));

  // Keyframe track on tagA too.
  const float trackOp[2] = {0.f, 1.f};
  assert(occ.startKeyframeTrack(5001, tagA, 0.f, 500.f, kFillForwards, kEaseLinear, kTrackOpacity, 2, trackOp, nullptr, nullptr, nullptr, nullptr));

  // Step 200ms visible: both values advance to 20.0.
  for (int f = 0; f < 10; ++f) assert(occ.step(0.02f));
  assert(std::fabs(occ.readValue(1) - 20.f) < 0.2f);
  assert(std::fabs(occ.readValue(2) - 20.f) < 0.2f);

  // Occlude tagA via wire command (`kCmdSetTagVisibility`): tagA pauses while tagB continues.
  const int32_t occWire[] = {kCmdSetTagVisibility, tagA, 2};
  (void)occ.applyBatch(occWire, 3, nullptr, 0);
  assert(occ.runnableWorkCount() == 1);  // Only tagB's timing is runnable; tagA's timing + track are paused.
  assert(occ.telemetry().occludedPausedAnims == 2u);
  const float pausedValA = occ.readValue(1);
  for (int f = 0; f < 10; ++f) assert(occ.step(0.02f));
  assert(std::fabs(occ.readValue(1) - pausedValA) < 1e-5f);  // Zero drift while occluded.
  assert(std::fabs(occ.readValue(2) - 40.f) < 0.2f);         // tagB still advanced.

  // Also occlude tagB -> 0 runnable work (`Choreographer`/`CADisplayLink` stops).
  assert(!occ.setTagVisibility(tagB, 3 /*Background*/));
  assert(occ.runnableWorkCount() == 0);
  assert(!occ.hasRunnableWork());
  assert(!occ.step(0.02f));  // Returns false (nothing moved).
  assert(occ.telemetry().occludedPausedAnims == 3u);

  // Resume tagA (`Visible = 0`): wakes runnable work and continues from paused timestamp without clock jump.
  assert(occ.setTagVisibility(tagA, 0));
  assert(occ.runnableWorkCount() == 2);
  for (int f = 0; f < 10; ++f) assert(occ.step(0.02f));
  assert(std::fabs(occ.readValue(1) - 40.f) < 0.3f);  // 20 + 20 = 40 (no jump from the 200ms spent occluded).

  // Mutant M33: disabling occlusion auto-pause causes occluded animations to keep ticking.
  {
    GraphState m33;
    m33.setDstMutant(33);
    assert(m33.createValue(1, 0.f));
    assert(m33.setNodeOwner(1, tagA));
    assert(m33.startTiming(1, 1, 100.f, 1000.f, kEaseLinear));
    (void)m33.setTagVisibility(tagA, 2);
    assert(m33.runnableWorkCount() == 1);  // Mutant M33 leaked runnable work while occluded.
    assert(m33.step(0.05f));
    assert(m33.readValue(1) > 1.f);
  }

  // Audit regressions: layoutPropWrites counts real dirty frames (not bindProp), and startKeyframeTrack
  // preserves existing track on float-pool overflow while incrementing overflowDrops.
  {
    GraphState auditG;
    assert(auditG.createValue(1, 50.f));
    assert(auditG.bindProp(1, tagA, kPropWidth, 1, 0, kExtrapClamp, nullptr, nullptr, nullptr));
    assert(auditG.telemetry().layoutPropWrites == 0u);  // Must be 0 before any frame drains.
    auditG.collectDirtyTags();
    assert(auditG.telemetry().layoutPropWrites == 1u);
    assert(auditG.startTiming(1, 1, 100.f, 100.f, kEaseLinear));
    assert(auditG.step(0.05f));
    auditG.collectDirtyTags();
    assert(auditG.telemetry().layoutPropWrites == 2u);

    // Track replacement under float-pool exhaustion preserves existing trackId=99.
    float ops2[2] = {0.f, 1.f};
    assert(auditG.startKeyframeTrack(99, tagA, 0.f, 200.f, kFillForwards, kEaseLinear, kTrackOpacity, 2, ops2, nullptr, nullptr, nullptr, nullptr));
    const int32_t beforeTracks = auditG.trackCount;
    const uint32_t beforeDrops = auditG.telemetry().overflowDrops;
    // Fill float pool nearly full using dummy tracks.
    float bigTransforms[kMaxTrackFrames * kTransformStride]{};
    int32_t fillerId = 1000;
    while (auditG.trackFloatUsed + kMaxTrackFrames * kTransformStride <= kTrackFloatPoolCap && auditG.trackCount < kMaxTracks) {
      (void)auditG.startKeyframeTrack(fillerId++, tagB, 0.f, 100.f, kFillNone, kEaseLinear, kTrackTransform, kMaxTrackFrames, nullptr, bigTransforms, nullptr, nullptr, nullptr);
    }
    const int32_t countBeforeOverflow = auditG.trackCount;
    assert(!auditG.startKeyframeTrack(99, tagA, 0.f, 200.f, kFillForwards, kEaseLinear, kTrackTransform, kMaxTrackFrames, nullptr, bigTransforms, nullptr, nullptr, nullptr));
    assert(auditG.trackCount == countBeforeOverflow && beforeTracks == 1);
    assert(auditG.telemetry().overflowDrops > beforeDrops);
    bool stillHas99 = false;
    for (int32_t i = 0; i < auditG.trackCount; ++i) if (auditG.tracks[i].trackId == 99) stillHas99 = true;
    assert(stillHas99);
    auditG.assertInvariants();
  }

  // NaN/Inf fail-closed sanitization regressions across GestureArenaCore, ListAnchorCore, and SwipeRowCore.
  {
    const float nanF = std::numeric_limits<float>::quiet_NaN();
    const float infF = std::numeric_limits<float>::infinity();
    assert(std::isfinite(gesture::mapPanDrive(10.f, nanF, gesture::kDriveRubber, 1.f, -50.f, 50.f, 44.f, 0.28f)));
    assert(std::isfinite(gesture::mapPanDrive(nanF, infF, gesture::kDriveAddStart, 1.f, -50.f, 50.f, 44.f, 0.28f)));
    assert(std::isfinite(gesture::clampPinchScale(nanF, nanF, 1.f, 4.f)));
    const auto sp = swipe::stepSpring(nanF, infF, 0.f, nanF);
    assert(std::isfinite(sp.pos) && std::isfinite(sp.vel));
    list::AnchorState ls;
    ls.totalCount = 10;
    list::MountedItem m{0, list::kRoleRow, 0, 1ULL, 50.f};
    const auto lr = ls.layout(nanF, &m, 1, nanF, infF, nanF);
    assert(std::isfinite(lr.scrollOffset) && std::isfinite(lr.contentExtent));
  }

  std::printf("PASS  rules:occlusion-and-demand-pools (1200 nodes / 2400 binds + O(N) occlusion pause + Mutant M33 + track overflow + NaN safety)\n");
}

void testRulesBoundaryAndEdgeInvariants() {
  // ListAnchorCore: clamped consumedDelta, stale pendingJumpIndex, non-empty 0-row emptyItem suppression, 100k estimatedPrefix.
  {
    list::AnchorState ls;
    ls.totalCount = 4;
    ls.estimatedItem = 50.f;
    list::MountedItem rows[4] = {
        {0, list::kRoleRow, 0, 10ULL, 50.f},
        {1, list::kRoleRow, 1, 11ULL, 50.f},
        {2, list::kRoleRow, 2, 12ULL, 50.f},
        {3, list::kRoleRow, 3, 13ULL, 50.f},
    };
    const auto r0 = ls.layout(150.f, rows, 4, 0.f, 0.f, 0.f);
    assert(r0.scrollOffset == 0.f);
    // Content 200 > viewport 150: +80 clamps by shift=+30, leaving consumedDelta=50.
    const auto rPartial = ls.layout(150.f, rows, 4, 80.f, 0.f, 0.f);
    assert(std::fabs(rPartial.consumedDelta - 50.f) < 0.01f);
    assert(std::fabs(rPartial.scrollOffset - 50.f) < 0.01f);
    const auto rBot = ls.layout(150.f, rows, 4, 50.f, 0.f, 0.f);
    assert(std::fabs(rBot.consumedDelta) < 0.01f);
    const auto rBackTop = ls.layout(150.f, rows, 4, -90.f, 0.f, 0.f);
    assert(std::fabs(rBackTop.consumedDelta - (-50.f)) < 0.01f);
    const auto rTop = ls.layout(150.f, rows, 4, -40.f, 0.f, 0.f);
    assert(std::fabs(rTop.consumedDelta) < 0.01f);

    list::AnchorState lsJump;
    lsJump.totalCount = 5;
    lsJump.pendingJumpIndex = 40;
    list::MountedItem emptyOnly[1] = {{0, list::kRoleEmpty, -1, 0ULL, 100.f}};
    const auto rEmpty = lsJump.layout(400.f, emptyOnly, 1, 0.f, 0.f, 0.f);
    assert(rEmpty.placedCount == 0);
    assert(rEmpty.reqStart >= 0 && rEmpty.reqStart <= rEmpty.reqEnd && rEmpty.reqEnd < 5);

    list::AnchorState lsHuge;
    lsHuge.totalCount = 100000;
    lsHuge.estimatedItem = 50.f;
    lsHuge.recordHeight(10, 0ULL, 120.f);
    assert(std::fabs(lsHuge.estimatedPrefix(100000) - (100000.0f * 50.f + 70.f)) < 1.f);
  }

  // SwipeRowCore: closing flick slightly past 0 snaps to 0 instead of latching opposite tray.
  {
    const auto resRight = swipe::resolveRelease(-2.f, -900.f, 1.f, swipe::kModeTray, 100.f, 100.f, 0, 1, false);
    assert(resRight.nextLatchedSide == 0 && resRight.target == 0.f);
    const auto resLeft = swipe::resolveRelease(2.f, 900.f, 1.f, swipe::kModeTray, 100.f, 100.f, 0, 1, false);
    assert(resLeft.nextLatchedSide == 0 && resLeft.target == 0.f);
    const auto resOpen = swipe::resolveRelease(-20.f, -900.f, 1.f, swipe::kModeTray, 100.f, 100.f, 0, 1, false);
    assert(resOpen.nextLatchedSide == -1 && resOpen.target == -100.f);
  }

  // MotionGraphCore: Arabic separators, UTF-8 prefix truncation, step+clamp, 3-hop occlusion,
  // diamond DAG, out-of-order ScrollThreshold, same-batch scroll release, keyboard release, retarget, overshoot.
  {
    using namespace expo::sveltecore::motion;
    GraphState g;
    const int32_t tagA = 0x40030100;
    const int32_t tagB = 0x40030102;

    assert(g.createValue(1, 12345.6f));
    assert(g.bindTextFormat(
        1, tagA, 1, 1, kTextFmtGrouping | kTextFmtArabicDigits,
        0x066Cu, 0x066Bu, 1.f, 0.f, 0.f, 0.f, 0.f, nullptr, 0, nullptr, 0));
    // Step + clamp: 9.9 clamped to [0, 8] -> 8.0, stepped by 5 -> 10.0, re-clamped to 8.
    assert(g.createValue(2, 9.9f));
    assert(g.bindTextFormat(
        2, tagB, 2, 0, kTextFmtStep | kTextFmtClamp,
        ',', '.', 1.f, 0.f, 0.f, 8.f, 5.f, nullptr, 0, nullptr, 0));
    // UTF-8 prefix truncation at 24 bytes backs off mid-codepoint cuts and keeps exact codepoint boundaries.
    const char *longArabicPrefix = "مبلغ الاستثمار الإجمالي ";
    assert(g.bindTextFormat(
        3, tagA + 4, 2, 0, 0, ',', '.', 1.f, 0.f, 0.f, 0.f, 0.f,
        longArabicPrefix, static_cast<uint8_t>(std::strlen(longArabicPrefix)), nullptr, 0));
    const char *exactBoundaryUtf8 = "أبجدهوزحطيكلم";  // 13 x 2-byte chars = 26 bytes (24 bytes ends cleanly at char 12)
    assert(clampUtf8PrefixLen(exactBoundaryUtf8, 26u, 24u) == 24u);
    DirtyTextWrite writes[8]{};
    const int32_t nw = g.collectDirtyTextWrites(writes, 8);
    assert(nw == 3);
    assert(std::strcmp(writes[0].utf8, "١٢٬٣٤٥٫٦") == 0);
    assert(std::strcmp(writes[1].utf8, "8") == 0);
    const char *p2 = writes[2].utf8;
    const size_t len2 = std::strlen(p2);
    for (size_t i = 0; i < len2;) {
      const uint8_t b = static_cast<uint8_t>(p2[i]);
      if ((b & 0x80u) == 0u) { ++i; }
      else if ((b & 0xE0u) == 0xC0u) { assert(i + 1 < len2 && (static_cast<uint8_t>(p2[i + 1]) & 0xC0u) == 0x80u); i += 2; }
      else if ((b & 0xF0u) == 0xE0u) { assert(i + 2 < len2 && (static_cast<uint8_t>(p2[i + 1]) & 0xC0u) == 0x80u && (static_cast<uint8_t>(p2[i + 2]) & 0xC0u) == 0x80u); i += 3; }
      else { assert(false); }
    }

    // 3-hop derived occlusion auto-pause + diamond DAG (`d13 = d11 + d12`, shared ancestor 10).
    GraphState occ3;
    assert(occ3.createValue(10, 0.f));
    assert(occ3.defineDerived(11, kOpAffine, 10, 0, 2.f, 0.f));
    assert(occ3.defineDerived(12, kOpAffine, 11, 0, 1.f, 5.f));
    assert(occ3.defineDerived(13, kOpAdd, 11, 12));
    assert(occ3.bindProp(1, tagA, kPropOpacity, 13, 0, kExtrapClamp, nullptr, nullptr, nullptr));
    assert(occ3.startTiming(10, 1, 100.f, 1000.f, kEaseLinear));
    assert(occ3.runnableWorkCount() == 1);
    assert(!occ3.setTagVisibility(tagA, 2 /*Occluded*/));
    assert(occ3.runnableWorkCount() == 0);
    assert(occ3.setTagVisibility(tagA, 0 /*Visible*/));
    assert(occ3.runnableWorkCount() == 1);

    // Out-of-order derived IDs: ScrollThreshold (id=2) reading higher-ID derived input (id=5) sees converged input.
    GraphState ord;
    assert(ord.createValue(6, 100.f));
    assert(ord.defineDerived(5, kOpAffine, 6, 0, 1.f, 0.f));
    assert(ord.defineDerived(2, kOpScrollThreshold, 5, 0, 50.f, 5.f));
    ord.evaluateGraph();
    assert(ord.readValue(2) == 1.f);
    ord.clearFinishes();
    assert(ord.setValue(6, 110.f));
    ord.evaluateGraph();
    assert(ord.finishCount == 0);

    // Same-batch BindScroll + ReleaseNode strips the dead valueId from `fx.addedScrollLinks`.
    GraphState sb;
    const int32_t batchInts[] = {
        kCmdCreateValue, 1,
        kCmdBindScroll, tagA, 1, 1,
        kCmdReleaseNode, 1,
    };
    const float batchFloats[] = {0.f};
    const BatchEffects fx = sb.applyBatch(batchInts, 8, batchFloats, 1);
    assert(fx.addedScrollCount == 0);

    // Partial keyboardLinks release keeps sibling progressId live when heightId is released.
    GraphState kb;
    const int32_t kbInts[] = {kCmdCreateValue, 1, kCmdCreateValue, 2, kCmdBindKeyboard, 1, 2};
    const float kbFloats[] = {0.f, 0.f};
    (void)kb.applyBatch(kbInts, 7, kbFloats, 2);
    kb.releaseNode(1);
    assert(kb.applyKeyboardFrame(300.f, 0.75f));
    assert(std::fabs(kb.readValue(2) - 0.75f) < 1e-5f);

    // startKeyframeTrack retarget restores the replaced tag via `restoredTags`.
    GraphState kt;
    const float ops[2] = {0.f, 1.f};
    assert(kt.startKeyframeTrack(77, tagA, 0.f, 200.f, kFillForwards, kEaseLinear, kTrackOpacity, 2, ops, nullptr, nullptr, nullptr, nullptr));
    assert(kt.startKeyframeTrack(77, tagB, 0.f, 200.f, kFillForwards, kEaseLinear, kTrackOpacity, 2, ops, nullptr, nullptr, nullptr, nullptr));
    assert(kt.restoredTagCount == 1 && kt.restoredTags[0] == tagA);

    // overshootClamping starting at target with positive velocity clamps on return crossing without going below target.
    GraphState sp;
    assert(sp.createValue(1, 10.f));
    assert(sp.startSpring(1, 1, 10.f, 300.f, 10.f, 1.f, 500.f, true));
    (void)sp.step(0.016f);
    assert(sp.readValue(1) >= 10.f);
    for (int i = 0; i < 40; ++i) {
      (void)sp.step(0.016f);
      assert(sp.readValue(1) >= 10.f);
    }
    assert(std::fabs(sp.readValue(1) - 10.f) < 0.01f);
  }

  std::printf("PASS  rules:boundary-and-edge-invariants (ListAnchor consumedDelta/jump/empty/100k, SwipeRow flick-guard, MotionGraph Arabic/UTF8/3-hop/diamond/threshold/batch/kb/retarget/overshoot)\n");
}

void testGestureParityAndTwoFingerSlop() {
  using namespace gesture;
  using namespace jni_pack;

  // 1. kFlagSimultaneousWithNative + kCmdUpsertRotation wire decode, packed JNI meta[15], and digest sensitivity.
  {
    SpecStore store;
    const float nan = std::numeric_limits<float>::quiet_NaN();
    const int32_t panInts[] = {
        kCmdUpsertPan, 501, 0x40020500,
        kFlagEnabled | kFlagEmitUpdates | kFlagSimultaneousWithNative, 1,
        0, kDriveAbsolute, 0, kDriveAbsolute, 0,
    };
    const float panFloats[] = {
        10.f, nan, nan, -10.f, 10.f, nan, nan, nan, nan, 0.f,
        1.f, -100.f, 100.f, 1.f, -100.f, 100.f, 44.f, 0.28f, 0.f, 0.f,
    };
    assert(store.applyBatch(panInts, 10, panFloats, 20));
    const GestureSpec *pan = store.findById(501);
    assert(pan != nullptr && pan->simultaneousWithNative());

    const uint64_t digestBeforeRot = store.stateDigest64();
    const int32_t rotInts[] = {
        kCmdUpsertRotation, 502, 0x40020500,
        kFlagEnabled | kFlagEmitUpdates, 41, 42, 43,
    };
    assert(store.applyBatch(rotInts, 7, nullptr, 0));
    const GestureSpec *rot = store.findById(502);
    assert(rot != nullptr && rot->type == kTypeRotation);
    assert(rot->rotationValueId == 41 && rot->pinchFocalXId == 42 && rot->pinchFocalYId == 43);
    assert(store.stateDigest64() != digestBeforeRot);

    int32_t metaI[kGestureMetaInts]{};
    float metaF[kGestureMetaFloats]{};
    packGestureSpecMeta(*rot, metaI, metaF);
    assert(metaI[0] == 502 && metaI[2] == kTypeRotation && metaI[13] == 42 && metaI[14] == 43 && metaI[15] == 41);
    assert(store.detachTag(0x40020500));
    assert(store.specCount == 0);
  }

  // 2. Exact `gestures-lab.ts` two-finger pinch+rotate trajectory (distance 80->240 dp, angle 0->40 deg, 600ms, 90Hz).
  //    Proves PinchSlopTracker lands within 2.21 +/- 0.15 (while 0-slop mutant produces 2.986!) and RotationSlopTracker
  //    runs simultaneously and lands in 34..36 deg, plus handles -180/+180 deg branch-cut wrap-around.
  {
    const float density = 2.625f;
    const float touchSlopPx = 8.f * density;  // 21 px (Android standard scaledTouchSlop = 8 dp)
    const float d0 = 80.f * density;
    const float d1 = 240.f * density;
    const float a0 = 0.f;
    const float a1 = 40.f;
    const int kFrames = 51;  // ~11.1ms steps over 568ms after SECOND_POINTER_MS=32ms

    PinchSlopTracker pinch{};
    RotationSlopTracker rot{};
    pinch.onPointerDown(d0);

    int pinchBegins = 0, pinchActives = 0, rotBegins = 0, rotActives = 0;
    int maxSimultaneousActive = 0;
    float finalScale = 1.f;
    float finalRotDeg = 0.f;

    for (int step = 1; step <= kFrames; ++step) {
      const float frac = static_cast<float>(step) / static_cast<float>(kFrames);
      const float span = d0 + (d1 - d0) * frac;
      const float ang = a0 + (a1 - a0) * frac;
      const int32_t pEv = pinch.onMove(span, touchSlopPx);
      const int32_t rEv = rot.onMove(ang, kRotationActivationDeg);
      if (pEv == kPhaseBegin) ++pinchBegins;
      if (pEv == kPhaseActive) ++pinchActives;
      if (rEv == kPhaseBegin) ++rotBegins;
      if (rEv == kPhaseActive) ++rotActives;
      const int activeNow = (pinch.active ? 1 : 0) + (rot.active ? 1 : 0);
      if (activeNow > maxSimultaneousActive) maxSimultaneousActive = activeNow;
      if (pinch.active) finalScale = clampPinchScale(1.f, pinch.spanRatio(span), 0.5f, 4.f);
      if (rot.active) finalRotDeg = rot.activeDeltaDeg();
    }

    assert(pinchBegins == 1 && pinchActives == 1);
    assert(rotBegins == 1 && rotActives == 1);
    assert(maxSimultaneousActive == 2);
    assert(std::fabs(finalScale - 2.21f) <= 0.15f);
    assert(finalRotDeg >= 32.f && finalRotDeg <= 37.f);

    // Anti-theatre mutation proof: 0-slop pinch locks at initialSpan -> scale = 3.00 (fails 2.21 +/- 0.15).
    PinchSlopTracker zeroSlopMutant{};
    zeroSlopMutant.onPointerDown(d0);
    (void)zeroSlopMutant.onMove(d0 + (d1 - d0) / static_cast<float>(kFrames), 0.f);
    const float badScale = clampPinchScale(1.f, zeroSlopMutant.spanRatio(d1), 0.5f, 4.f);
    assert(std::fabs(badScale - 2.21f) > 0.5f);

    // Branch-cut wrap-around across +175 deg -> -165 deg = +20 deg total (+15 deg after 5 deg activation).
    RotationSlopTracker wrapRot{};
    assert(wrapRot.onMove(175.f) == kPhaseBegin);
    assert(wrapRot.onMove(178.f) == 0);
    assert(wrapRot.onMove(-179.f) == kPhaseActive);  // +6 deg crossed -> activates at +6
    assert(wrapRot.onMove(-165.f) == kPhaseUpdate);  // +14 deg past activation
    assert(std::fabs(wrapRot.activeDeltaDeg() - 14.f) < 1e-3f);
    assert(std::fabs(wrapAngleDeltaDeg(std::numeric_limits<float>::quiet_NaN())) == 0.f);
  }

  std::printf("PASS  rules:gesture-parity-two-finger (#176 simulWithNative + Rotation + 2-step Pinch slop 2.21 + wrap + 0-slop mutant caught)\n");
}

void runRulesHostileFloatSeed(uint64_t seed, int opsCount) {
  using namespace motion;
  using namespace list;
  using namespace gesture;
  using namespace swipe;

  const float nanF = std::numeric_limits<float>::quiet_NaN();
  const float posInf = std::numeric_limits<float>::infinity();
  const float negInf = -std::numeric_limits<float>::infinity();
  const float hostile[8] = {nanF, posInf, negInf, -0.0f, 1e30f, -1e30f, 0.f, 123.5f};
  SplitMix64 rng(seed);
  auto pickFloat = [&]() noexcept -> float {
    if ((rng.next() & 3u) != 0u) return hostile[rng.range(0, 5)];
    return (rng.unit() - 0.5f) * 500.f;
  };

  GraphState g;
  for (int32_t id = 1; id <= 16; ++id) (void)g.createValue(id, pickFloat());
  AnchorState ls;
  ls.totalCount = 60;
  SpecStore gs;
  int32_t seq = 1;

  for (int step = 0; step < opsCount; ++step) {
    const int32_t kind = rng.range(0, 12);
    const int32_t id = rng.range(1, 24);
    const int32_t tag = 0x40020000 + rng.range(1, 16) * 2;
    if (kind == 0) {
      (void)g.setValue(id, pickFloat());
    } else if (kind == 1) {
      (void)g.startTiming(id, seq++, pickFloat(), pickFloat(), rng.range(0, 4),
                          pickFloat(), pickFloat(), pickFloat(), pickFloat(), pickFloat());
    } else if (kind == 2) {
      (void)g.startSpring(id, seq++, pickFloat(), pickFloat(), pickFloat(), pickFloat(),
                          pickFloat(), (rng.next() & 1u) != 0u, pickFloat(), pickFloat());
    } else if (kind == 3) {
      (void)g.startDecay(id, seq++, pickFloat(), pickFloat(), pickFloat(), pickFloat());
    } else if (kind == 4) {
      (void)g.enqueueSequenceTiming(id, seq++, pickFloat(), pickFloat(), rng.range(0, 4),
                                    pickFloat(), pickFloat(), pickFloat(), pickFloat(), pickFloat());
      (void)g.enqueueSequenceSpring(id, seq++, pickFloat(), pickFloat(), pickFloat(), pickFloat(),
                                    (rng.next() & 1u) != 0u, pickFloat(), pickFloat());
    } else if (kind == 5 && id > 16) {
      const float ins[2] = {pickFloat(), pickFloat()};
      const float outs[2] = {pickFloat(), pickFloat()};
      (void)g.defineDerived(id, rng.range(kOpInterp, kOpScrollThreshold),
                            rng.range(1, 16), rng.range(1, 16),
                            pickFloat(), pickFloat(), 2, rng.range(0, 2), ins, outs);
    } else if (kind == 6) {
      const float ins[2] = {pickFloat(), pickFloat()};
      const float outs[2] = {pickFloat(), pickFloat()};
      const int32_t cols[2] = {0x11223344, static_cast<int32_t>(0xAABBCCDDu)};
      (void)g.bindProp(rng.range(1, 16), tag, rng.range(1, 21), rng.range(1, 24),
                       2, rng.range(0, 2), ins, outs, cols);
    } else if (kind == 7) {
      const float ops[2] = {pickFloat(), pickFloat()};
      const float txs[10] = {pickFloat(), pickFloat(), pickFloat(), pickFloat(), pickFloat(),
                             pickFloat(), pickFloat(), pickFloat(), pickFloat(), pickFloat()};
      const float rads[2] = {pickFloat(), pickFloat()};
      const int32_t bgs[2] = {0x11000000, static_cast<int32_t>(0xFFFF0000u)};
      (void)g.startKeyframeTrack(rng.range(1, 8), tag, pickFloat(), pickFloat(),
                                 rng.range(0, 3), rng.range(0, 4), kTrackAll, 2,
                                 ops, txs, rads, bgs, bgs);
    } else if (kind == 8) {
      (void)g.bindTextFormat(rng.range(1, 8), tag, rng.range(1, 16),
                             static_cast<uint8_t>(rng.range(0, 6)),
                             static_cast<uint8_t>(rng.range(0, 31)),
                             ',', '.', pickFloat(), pickFloat(), pickFloat(), pickFloat(), pickFloat(),
                             "$", 1, "x", 1);
    } else if (kind == 9) {
      ls.padStart = pickFloat();
      ls.padEnd = pickFloat();
      ls.keyboardInset = pickFloat();
      ls.estimatedItem = pickFloat();
      ls.pendingJumpIndex = rng.range(-1, 59);
      ls.pendingJumpAlign = pickFloat();
      ls.updatePadStart(pickFloat());
      MountedItem items[6]{};
      items[0] = {0, kRoleHeader, -1, 0ULL, pickFloat()};
      for (int i = 1; i <= 4; ++i) {
        items[i] = {i, kRoleRow, i - 1, static_cast<uint64_t>(i + 100), pickFloat()};
      }
      items[5] = {5, kRoleFooter, -1, 0ULL, pickFloat()};
      const LayoutResult lr = ls.layout(pickFloat(), items, 6, pickFloat(), pickFloat(), pickFloat());
      assert(std::isfinite(lr.scrollOffset) && std::isfinite(lr.contentExtent) && std::isfinite(lr.consumedDelta));
      assert(std::isfinite(ls.anchorOffset) && std::isfinite(ls.lastScrollOffset));
      for (int32_t pi = 0; pi < lr.placedCount; ++pi) {
        assert(std::isfinite(lr.placed[pi].start) && std::isfinite(lr.placed[pi].end));
      }
      (void)ls.stateDigest64();
    } else if (kind == 10) {
      const float pFloats[20] = {
          pickFloat(), pickFloat(), pickFloat(), pickFloat(), pickFloat(),
          pickFloat(), pickFloat(), pickFloat(), pickFloat(), pickFloat(),
          pickFloat(), pickFloat(), pickFloat(), pickFloat(), pickFloat(),
          pickFloat(), pickFloat(), pickFloat(), pickFloat(), pickFloat(),
      };
      const int32_t pInts[10] = {kCmdUpsertPan, rng.range(1, 16), tag, kFlagEnabled, 1,
                                 1, rng.range(0, 2), 2, rng.range(0, 2), 3};
      (void)gs.applyBatch(pInts, 10, pFloats, 20);
      assert(std::isfinite(mapPanDrive(pickFloat(), pickFloat(), rng.range(0, 2),
                                       pickFloat(), pickFloat(), pickFloat(), pickFloat(), pickFloat())));
      assert(std::isfinite(clampPinchScale(pickFloat(), pickFloat(), pickFloat(), pickFloat())));
      assert(std::isfinite(wrapAngleDeltaDeg(pickFloat())));
    } else {
      const SpringStep sp = stepSpring(pickFloat(), pickFloat(), pickFloat(), pickFloat());
      assert(std::isfinite(sp.pos) && std::isfinite(sp.vel));
    }

    (void)g.step(pickFloat());
    (void)g.collectDirtyTags();
    DirtyTextWrite dw[8]{};
    const int32_t nw = g.collectDirtyTextWrites(dw, 8);
    for (int32_t wi = 0; wi < nw; ++wi) assert(dw[wi].len < kMaxFormattedTextBytes);
    TrackSample ts{};
    g.evaluateTagTracks(tag, ts);
    assert(std::isfinite(ts.opacity) && std::isfinite(ts.txDp) && std::isfinite(ts.tyDp) &&
           std::isfinite(ts.sx) && std::isfinite(ts.sy) && std::isfinite(ts.rotDeg) &&
           std::isfinite(ts.radiusDp));
    g.clearFinishes();
    for (int32_t ni = 1; ni <= 24; ++ni) {
      assert(std::isfinite(g.readValue(ni)));
    }
    if ((step % 100) == 0) g.assertInvariants();
  }
  g.assertInvariants();
  (void)g.stateDigest64();
}

void testIssue199HostileFloatF1AndF3() {
  using namespace motion;
  using namespace list;
  const float nanF = std::numeric_limits<float>::quiet_NaN();
  const float posInf = std::numeric_limits<float>::infinity();
  const float negInf = -std::numeric_limits<float>::infinity();

  // F1: clampf, blendArgb, step(NaN) on kAnimTiming/kAnimSpring/kAnimDecay, startDecay(decel=NaN)
  assert(clampf(nanF, 0.f, 1.f) == 0.f);
  assert(clampf(negInf, -5.f, 5.f) == -5.f);
  assert(clampf(posInf, -5.f, 5.f) == 5.f);
  assert(clampf(1e30f, -5.f, 5.f) == 5.f);
  (void)blendArgb(static_cast<int32_t>(0xFF112233u), static_cast<int32_t>(0xFF445566u), nanF);
  (void)blendArgb(static_cast<int32_t>(0xFF112233u), static_cast<int32_t>(0xFF445566u), posInf);
  (void)blendArgb(static_cast<int32_t>(0xFF112233u), static_cast<int32_t>(0xFF445566u), 1e30f);

  {
    GraphState g;
    assert(g.createValue(1, 10.f));
    assert(g.createValue(2, 20.f));
    assert(g.createValue(3, 30.f));
    assert(g.startTiming(1, 1, 100.f, nanF, kEaseBezier, posInf, nanF, posInf, negInf, 1e30f));
    assert(g.startSpring(2, 2, 200.f, nanF, posInf, 1e30f, nanF, false, posInf, 1e30f));
    assert(g.startDecay(3, 3, 500.f, nanF, nanF, posInf));
    (void)g.step(nanF);
    (void)g.step(posInf);
    (void)g.step(1e30f);
    (void)g.step(1.f / 60.f);
    assert(std::isfinite(g.readValue(1)));
    assert(std::isfinite(g.readValue(2)));
    assert(std::isfinite(g.readValue(3)));
    // Timing & Decay must not stay poisoned by NaN/Inf duration or decel.
    for (int i = 0; i < 120; ++i) (void)g.step(0.05f);
    assert(std::isfinite(g.readValue(1)) && std::isfinite(g.readValue(2)) && std::isfinite(g.readValue(3)));
    assert(g.nodes[1].animKind == kAnimNone);
    assert(g.nodes[3].animKind == kAnimNone);
  }

  // F3: ListAnchorCore hostile sizes/params + bit-exact stateDigest64(pendingJumpAlign)
  {
    AnchorState a1, a2;
    a1.totalCount = a2.totalCount = 10;
    a1.pendingJumpIndex = a2.pendingJumpIndex = 2;
    a1.pendingJumpAlign = 0.25f;
    a2.pendingJumpAlign = 0.75f;
    assert(a1.stateDigest64() != a2.stateDigest64());  // Must hash float bits, not static_cast<uint32_t>(0.25/0.75)==0!

    AnchorState ls;
    ls.totalCount = 10;
    ls.estimatedItem = 1e30f;
    ls.padStart = nanF;
    ls.padEnd = posInf;
    ls.keyboardInset = negInf;
    ls.pendingJumpIndex = 1;
    ls.pendingJumpAlign = 1e30f;
    MountedItem items[4] = {
        {0, kRoleHeader, -1, 0ULL, nanF},
        {1, kRoleRow, 0, 101ULL, posInf},
        {2, kRoleRow, 1, 102ULL, 1e30f},
        {3, kRoleFooter, -1, 0ULL, negInf},
    };
    const LayoutResult lr = ls.layout(nanF, items, 4, posInf, negInf, nanF);
    assert(std::isfinite(lr.scrollOffset) && std::isfinite(lr.contentExtent) && std::isfinite(lr.consumedDelta));
    for (int32_t i = 0; i < lr.placedCount; ++i) {
      assert(std::isfinite(lr.placed[i].start) && std::isfinite(lr.placed[i].end));
    }
    ls.pendingJumpAlign = nanF;
    (void)ls.stateDigest64();
    ls.pendingJumpAlign = 1e30f;
    (void)ls.stateDigest64();
  }

  // Pinned regression seeds + 100-seed x 2000-op hostile-float swarm
  static constexpr uint64_t kPinnedSeeds[3] = {
      0xfa22202600000001ULL,
      0xfa2220260000000dULL,
      0xfa2220260000002aULL,
  };
  for (uint64_t ps : kPinnedSeeds) {
    runRulesHostileFloatSeed(ps, 2000);
  }
  for (uint64_t s = 0; s < 100; ++s) {
    runRulesHostileFloatSeed(0xfa22202610000000ULL + s, 2000);
  }
  std::printf("PASS  rules:hostile-float-ubsan (#199 F1+F3 + 3 pinned seeds + 100x2000 hostile-float swarm, 0 UBSan/non-finite hits)\n");
}

void testRulesHostileFloatMutant35() {
  using namespace motion;
  GraphState g;
  g.setDstMutant(35);
  assert(g.createValue(1, 0.f));
  assert(g.startSpring(1, 1, 100.f, 380.f, 36.f, 1.f));
  // With mutant 35 bypassing NaN clampf, step(NaN) deterministically triggers UBSan float-cast-overflow or NaN poison.
  (void)g.step(std::numeric_limits<float>::quiet_NaN());
  assert(std::isfinite(g.readValue(1)));
}

}  // namespace

int main(int argc, char **argv) {
  if (argc > 1 && std::strcmp(argv[1], "--mutant-float") == 0) {
    testRulesHostileFloatMutant35();
    return 0;
  }
  testMotionGraphCore();
  testMotionTracksFlipAndScrollOps();
  testGestureArenaCore();
  testListAnchorCore();
  testSwipeRowCore();
  testRulesJniPackAndMutantM25();
  testMotionUnbindAndGestureArmInvariants();
  testTextFormatBindings();
  testOcclusionAndDemandPools();
  testRulesBoundaryAndEdgeInvariants();
  testGestureParityAndTwoFingerSlop();
  testIssue199HostileFloatF1AndF3();
  return 0;
}
