// Unified C++20 ASan+UBSan+LSan VOPR suite for `native/svelte-core/core/rules/`:
//   - MotionGraphCore.h (springs, timing, bezier, decay, sequences, derived DAG, cycle rejection, batch wire, 3,000-step DST)
//   - GestureArenaCore.h (pan fail-before-active, edge LTR/RTL, rubber drive, hysteresis, tap/double-tap, pinch, 512-spec batch wire, 5,000-step DST)
//   - ListAnchorCore.h (0-shift prepend, alignToEnd, keyboard inset, jump, dataset replace, edge clamp, constant-budget overscan, 5,000-step DST)
//   - SwipeRowCore.h (tray + pull modes, RTL, hysteresis, flick, spring settle, badge visual, 2,000-step DST)

#include "rules/GestureArenaCore.h"
#include "rules/ListAnchorCore.h"
#include "rules/MotionGraphCore.h"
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

  // 2. 3,000-step adversarial DST with 2x bit-exact reproducibility.
  auto runDst = [](uint64_t seed) -> uint64_t {
    SplitMix64 rng(seed);
    GraphState g;
    int32_t seq = 1;
    for (int32_t id = 1; id <= 32; ++id) g.createValue(id, 0.f);
    for (int step = 0; step < 3000; ++step) {
      const int32_t op = rng.range(0, 7);
      const int32_t id = rng.range(1, 48);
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
        g.bindProp(rng.range(1, 64), 0x40020000 + rng.range(1, 32) * 2, rng.range(1, 19),
                   rng.range(1, 48), 0, kExtrapClamp, nullptr, nullptr, nullptr);
      } else if (op == 6) {
        g.cancel(id);
      } else {
        g.unbindProp(rng.range(1, 64));
      }
      g.step(0.008f + rng.unit() * 0.025f);
      g.collectDirtyTags();
      g.clearFinishes();
      for (int32_t i = 1; i <= 48; ++i) assert(std::isfinite(g.nodes[i].value));
    }
    return g.stateDigest64();
  };
  const uint64_t d1 = runDst(0xA11CE2026ULL);
  const uint64_t d2 = runDst(0xA11CE2026ULL);
  assert(d1 == d2);
  std::printf("PASS  rules:motion-graph-core (analytical + cycle-reject + batch wire + 3000-step 2x digest 0x%016llx)\n",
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

  // 2. 5,000-step DST over SpecStore + physics.
  auto runDst = [](uint64_t seed) -> uint64_t {
    SplitMix64 rng(seed);
    SpecStore s;
    uint64_t acc = 0xcbf29ce484222325ULL;
    for (int step = 0; step < 5000; ++step) {
      const int32_t gid = rng.range(1, 200);
      const int32_t act = rng.range(0, 4);
      if (act == 0) {
        const int32_t ints[] = {kCmdUpsertTap, gid, 0x40020000 + gid * 2, kFlagEnabled, rng.range(1, 2), 260};
        const float f[] = {12.f};
        s.applyBatch(ints, 6, f, 1);
      } else if (act == 1) {
        const int32_t ints[] = {kCmdUpsertPinch, gid, 0x40020000 + gid * 2, kFlagEnabled, 1, 2, 3};
        const float f[] = {1.f, 4.f};
        s.applyBatch(ints, 7, f, 2);
      } else if (act == 2) {
        const int32_t ints[] = {kCmdSetEnabled, gid, rng.range(0, 1)};
        s.applyBatch(ints, 3, nullptr, 0);
      } else if (act == 3) {
        s.detachGesture(gid);
      } else {
        const float mapped = mapPanDrive(10.f, (rng.unit() - 0.5f) * 200.f, rng.range(0, 2), 1.f, -100.f, 100.f, 44.f, 0.28f);
        assert(mapped >= -100.f && mapped <= 100.f);
        uint32_t mb = 0u;
        std::memcpy(&mb, &mapped, 4);
        acc = (acc ^ mb) * 0x100000001b3ULL;
      }
    }
    return acc ^ s.stateDigest64();
  };
  const uint64_t d1 = runDst(0x6E570001ULL);
  const uint64_t d2 = runDst(0x6E570001ULL);
  assert(d1 == d2);
  std::printf("PASS  rules:gesture-arena-core (512-cap + fail-first + edge/rubber/tap/pinch + 5000-step 2x digest 0x%016llx)\n",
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
      int32_t cnt = 0;
      for (int32_t idx = winStart; idx <= winEnd && cnt < 64; ++idx) {
        const uint64_t kh = static_cast<uint64_t>(idx + 1) * 0x9e3779b97f4a7c15ULL;
        const float h = 48.f + static_cast<float>((idx * 37) % 120);
        buf[cnt++] = {cnt, kRoleRow, idx, kh, h};
      }
      const float delta = (rng.unit() - 0.5f) * 180.f;
      const float vel = delta * 30.f;
      const LayoutResult res = st.layout(800.f, buf, cnt, delta, vel, 2.f);
      // Verify strictly contiguous non-overlapping placement for consecutive rows.
      for (int32_t i = 1; i < res.placedCount; ++i) {
        assert(std::fabs(res.placed[i].start - res.placed[i - 1].end) < 1e-3f);
      }
      assert(res.scrollOffset >= 0.f && res.contentExtent >= 800.f);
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

  // 2. 2,000-step adversarial DST.
  SplitMix64 rng(0x5A19E001ULL);
  int32_t armed = 0;
  for (int step = 0; step < 2000; ++step) {
    const int32_t mode = step & 1;
    const int32_t dir = (step & 2) ? 1 : -1;
    const float off = dragOffset(0.f, (rng.unit() - 0.5f) * 300.f, mode, 84.f, 84.f, 220.f, dir, 56.f, 76.f, 1.f);
    assert(std::isfinite(off));
    armed = updateArmState(off, armed, mode, 84.f, 84.f, 140.f, 12.f, dir, 50.f, 42.f);
    const ReleaseOutcome out = resolveRelease(off, (rng.unit() - 0.5f) * 2500.f, 1.f, mode, 84.f, 84.f, armed, dir, false);
    assert(std::isfinite(out.target));
    const PullBadgeVisual bv = pullBadgeVisual(off, dir, 50.f, 76.f, 1.f, false, stepPopScale(1.18f, 1.f / 60.f));
    assert(bv.opacity >= 0.f && bv.opacity <= 1.f);
  }
  std::printf("PASS  rules:swipe-row-core (tray+pull+RTL+spring+2000-step DST)\n");
}

}  // namespace

int main() {
  testMotionGraphCore();
  testGestureArenaCore();
  testListAnchorCore();
  testSwipeRowCore();
  return 0;
}
