#pragma once

// Platform-neutral C++20 UI-thread MotionGraph Core (`native/svelte-core/core/rules/MotionGraphCore.h`).
// Shared by Android JNI (`MotionGraph`), iOS ObjC++ (`SvelteMotionModule`), and the Linux VOPR suite.
//
// Invariants:
// - Demand-grown power-of-two capacities (`kMaxNodes = 2048`, `kMaxBindings = 4096`, `kMaxStops = 8`, `kMaxSeqSteps = 4`).
// - No heap allocations inside steady-state `step`, `evaluateGraph`, `collectDirtyTags`, `wouldCreateCycle`.
// - Sub-stepped RK4 spring integration (`<= 1/240s`) for stability at high stiffness.

#include <algorithm>
#include <cassert>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <type_traits>
#include <vector>

namespace expo::sveltecore::motion {

constexpr int32_t kMaxNodes = 2048;
constexpr int32_t kMaxBindings = 4096;
constexpr int32_t kMaxStops = 8;
constexpr int32_t kMaxSeqSteps = 4;
constexpr int32_t kMaxEvalPasses = 8;
constexpr int32_t kMaxScrollLinks = 128;
constexpr int32_t kMaxKeyboardLinks = 32;
constexpr int32_t kMaxTracks = 256;
constexpr int32_t kMaxTrackFrames = 128;
constexpr int32_t kMaxFlipArms = 256;
constexpr int32_t kMaxTextBindings = 256;
constexpr int32_t kMaxOccludedTags = 1024;
constexpr int32_t kMaxTextAffixBytes = 24;
constexpr int32_t kMaxFormattedTextBytes = 96;
constexpr int32_t kTrackFloatPoolCap = 16384;
constexpr int32_t kTrackColorPoolCap = 4096;
constexpr int32_t kTransformStride = 5;
constexpr int32_t kThresholdFinishSeq = 0x3FFFFFFF;

static_assert(kMaxNodes > 0 && kMaxNodes <= 4096, "kMaxNodes within fixed table budget");
static_assert(kMaxBindings > 0 && kMaxBindings <= 8192, "kMaxBindings within fixed table budget");
static_assert(kMaxTracks > 0 && kMaxTracks <= 1024, "kMaxTracks within fixed table budget");
static_assert(kMaxFlipArms > 0 && kMaxFlipArms <= 1024, "kMaxFlipArms within fixed table budget");
static_assert(kMaxTextBindings > 0 && kMaxTextBindings <= 1024, "kMaxTextBindings within fixed table budget");
static_assert(kMaxOccludedTags > 0 && kMaxOccludedTags <= 1024, "kMaxOccludedTags within fixed table budget");

// Node kinds
constexpr int32_t kKindFree = 0;
constexpr int32_t kKindValue = 1;
constexpr int32_t kKindDerived = 2;

// Active animation kinds on a VALUE node
constexpr int32_t kAnimNone = 0;
constexpr int32_t kAnimTiming = 1;
constexpr int32_t kAnimSpring = 2;
constexpr int32_t kAnimDecay = 3;

// Easing modes
constexpr int32_t kEaseLinear = 0;
constexpr int32_t kEaseCubicOut = 1;
constexpr int32_t kEaseCubicInOut = 2;
constexpr int32_t kEaseQuadOut = 3;
constexpr int32_t kEaseBezier = 4;

// Extrapolation modes (single-side 0/1/2, or dual-side packed `0x100 | (left & 3) | ((right & 3) << 2)`)
constexpr int32_t kExtrapClamp = 0;
constexpr int32_t kExtrapExtend = 1;
constexpr int32_t kExtrapIdentity = 2;
constexpr int32_t kExtrapDualFlag = 0x100;

constexpr int32_t packExtrap(int32_t left, int32_t right) noexcept {
  return kExtrapDualFlag | (left & 3) | ((right & 3) << 2);
}

inline void decodeExtrap(int32_t packed, int32_t &left, int32_t &right) noexcept {
  if ((packed & kExtrapDualFlag) != 0) {
    left = packed & 3;
    right = (packed >> 2) & 3;
  } else {
    left = packed;
    right = packed;
  }
}

// Derived DAG ops
constexpr int32_t kOpInterp = 1;
constexpr int32_t kOpAdd = 2;
constexpr int32_t kOpSub = 3;
constexpr int32_t kOpMul = 4;
constexpr int32_t kOpDiv = 5;
constexpr int32_t kOpMin = 6;
constexpr int32_t kOpMax = 7;
constexpr int32_t kOpClamp = 8;
constexpr int32_t kOpAffine = 9;
constexpr int32_t kOpStep = 10;
constexpr int32_t kOpAbs = 11;
constexpr int32_t kOpScrollSticky = 12;
constexpr int32_t kOpScrollHide = 13;
constexpr int32_t kOpScrollThreshold = 14;

// Keyframe track bitmasks & fill modes (unifies `AnimRules` / Svelte transitions + native FLIP)
constexpr int32_t kTrackOpacity = 1 << 0;
constexpr int32_t kTrackTransform = 1 << 1;
constexpr int32_t kTrackBg = 1 << 2;
constexpr int32_t kTrackRadius = 1 << 3;
constexpr int32_t kTrackBorderColor = 1 << 4;
constexpr int32_t kTrackAll = kTrackOpacity | kTrackTransform | kTrackBg | kTrackRadius | kTrackBorderColor;

constexpr int32_t kFillNone = 0;
constexpr int32_t kFillForwards = 1;
constexpr int32_t kFillBackwards = 2;
constexpr int32_t kFillBoth = 3;

inline constexpr bool fillHasForwards(int32_t fill) noexcept { return fill == kFillForwards || fill == kFillBoth; }
inline constexpr bool fillHasBackwards(int32_t fill) noexcept { return fill == kFillBackwards || fill == kFillBoth; }

// Target view property codes (matches TS `src/direct/motion.ts`)
constexpr int32_t kPropOpacity = 1;
constexpr int32_t kPropTx = 2;
constexpr int32_t kPropTy = 3;
constexpr int32_t kPropSx = 4;
constexpr int32_t kPropSy = 5;
constexpr int32_t kPropScale = 6;
constexpr int32_t kPropRot = 7;
constexpr int32_t kPropBgColor = 8;
constexpr int32_t kPropBorderColor = 9;
constexpr int32_t kPropBorderRadius = 10;
constexpr int32_t kPropZIndex = 11;
constexpr int32_t kPropWidth = 12;
constexpr int32_t kPropHeight = 13;
constexpr int32_t kPropTop = 14;
constexpr int32_t kPropOriginX = 15;
constexpr int32_t kPropOriginY = 16;
constexpr int32_t kPropLeft = 17;
constexpr int32_t kPropPointerEvents = 18;
constexpr int32_t kPropTextColor = 19;
constexpr int32_t kPropCanvasScrubX = 20;
constexpr int32_t kPropCanvasProgress = 21;

// Wire opcodes (`__svelteDirectEngine.motionBatch(ints, floats)`)
constexpr int32_t kCmdCreateValue = 1;
constexpr int32_t kCmdSetValue = 2;
constexpr int32_t kCmdTiming = 3;
constexpr int32_t kCmdSpring = 4;
constexpr int32_t kCmdCancel = 5;
constexpr int32_t kCmdReleaseNode = 6;
constexpr int32_t kCmdDerive = 7;
constexpr int32_t kCmdBindProp = 8;
constexpr int32_t kCmdUnbindProp = 9;
constexpr int32_t kCmdUnbindTag = 10;
constexpr int32_t kCmdBindScroll = 11;
constexpr int32_t kCmdBindKeyboard = 12;
constexpr int32_t kCmdSequenceStep = 13;
constexpr int32_t kCmdDecay = 14;
constexpr int32_t kCmdSetNodeOwner = 15;
constexpr int32_t kCmdKeyframeTrack = 16;
constexpr int32_t kCmdCancelTrack = 17;
constexpr int32_t kCmdArmFlip = 18;
constexpr int32_t kCmdUnbindKeyboard = 19;
constexpr int32_t kCmdUnbindPropRestore = 20;
constexpr int32_t kCmdBindTextFormat = 21;
constexpr int32_t kCmdUnbindTextFormat = 22;
constexpr int32_t kCmdSetTagVisibility = 23;

// TextFormatBinding flags
constexpr uint8_t kTextFmtGrouping = 1u << 0;
constexpr uint8_t kTextFmtArabicDigits = 1u << 1;
constexpr uint8_t kTextFmtPlusSign = 1u << 2;
constexpr uint8_t kTextFmtClamp = 1u << 3;
constexpr uint8_t kTextFmtStep = 1u << 4;

inline bool isColorProp(int32_t propCode) noexcept {
  return propCode == kPropBgColor || propCode == kPropBorderColor || propCode == kPropTextColor;
}

inline bool isLayoutProp(int32_t propCode) noexcept {
  return propCode == kPropWidth || propCode == kPropHeight || propCode == kPropTop || propCode == kPropLeft;
}

// Zero-allocation observability snapshot for `MotionGraphCore::GraphState`.
struct MotionTelemetry {
  uint32_t nodesUsed = 0;
  uint32_t nodesCapacity = static_cast<uint32_t>(kMaxNodes - 1);
  uint32_t nodesPeak = 0;
  uint32_t bindingsUsed = 0;
  uint32_t bindingsCapacity = static_cast<uint32_t>(kMaxBindings);
  uint32_t bindingsPeak = 0;
  uint32_t textBindingsUsed = 0;
  uint32_t activeAnims = 0;
  uint32_t activeTracks = 0;
  uint32_t occludedPausedAnims = 0;
  uint32_t layoutPropWrites = 0;
  uint32_t overflowDrops = 0;
  uint32_t stepUs = 0;
  uint32_t maxStepUs = 0;
};
static_assert(std::is_trivially_copyable_v<MotionTelemetry>, "MotionTelemetry must be POD / trivially copyable");

inline float clampf(float v, float lo, float hi) noexcept {
  if (!(v >= lo)) return lo;
  if (!(v <= hi)) return hi;
  return v;
}

inline float cubicBezier(float xRaw, float x1, float y1, float x2, float y2) noexcept {
  const float x = clampf(xRaw, 0.f, 1.f);
  if (x <= 0.f) return 0.f;
  if (x >= 1.f) return 1.f;
  const float sx1 = clampf(x1, 0.f, 1.f);
  const float sx2 = clampf(x2, 0.f, 1.f);
  const float sy1 = std::isfinite(y1) ? clampf(y1, -10.f, 10.f) : 0.f;
  const float sy2 = std::isfinite(y2) ? clampf(y2, -10.f, 10.f) : 1.f;
  const float cx = 3.f * sx1;
  const float bx = 3.f * (sx2 - sx1) - cx;
  const float ax = 1.f - cx - bx;
  const float cy = 3.f * sy1;
  const float by = 3.f * (sy2 - sy1) - cy;
  const float ay = 1.f - cy - by;
  float t = x;
  for (int iter = 0; iter < 5; ++iter) {
    const float curX = ((ax * t + bx) * t + cx) * t - x;
    if (std::fabs(curX) < 1e-5f) break;
    const float dx = (3.f * ax * t + 2.f * bx) * t + cx;
    if (std::fabs(dx) < 1e-5f) break;
    t = clampf(t - curX / dx, 0.f, 1.f);
  }
  const float out = ((ay * t + by) * t + cy) * t;
  return std::isfinite(out) ? out : x;
}

inline float ease(float tRaw, int32_t easing, float x1, float y1, float x2, float y2) noexcept {
  const float t = clampf(tRaw, 0.f, 1.f);
  switch (easing) {
    case kEaseCubicOut: {
      const float u = 1.f - t;
      return 1.f - u * u * u;
    }
    case kEaseCubicInOut: {
      if (t < 0.5f) return 4.f * t * t * t;
      const float u = -2.f * t + 2.f;
      return 1.f - (u * u * u) * 0.5f;
    }
    case kEaseQuadOut: {
      const float u = 1.f - t;
      return 1.f - u * u;
    }
    case kEaseBezier:
      return cubicBezier(t, x1, y1, x2, y2);
    default:
      return t;
  }
}

inline float interpolateFloat(
    float x,
    const float *inputs,
    const float *outputs,
    int32_t count,
    int32_t extrap) noexcept {
  if (count <= 0) return std::isfinite(x) ? x : 0.f;
  if (std::isnan(x)) return 0.f;
  auto safeOut = [](float v) noexcept -> float { return std::isfinite(v) ? v : 0.f; };
  int32_t extrapLeft = kExtrapClamp;
  int32_t extrapRight = kExtrapClamp;
  decodeExtrap(extrap, extrapLeft, extrapRight);
  if (count == 1) {
    if (x < inputs[0] && extrapLeft == kExtrapIdentity) return std::isfinite(x) ? x : safeOut(outputs[0]);
    if (x > inputs[0] && extrapRight == kExtrapIdentity) return std::isfinite(x) ? x : safeOut(outputs[0]);
    return safeOut(outputs[0]);
  }
  if (x <= inputs[0]) {
    if (x == inputs[0] || extrapLeft == kExtrapClamp || !std::isfinite(x)) return safeOut(outputs[0]);
    if (extrapLeft == kExtrapIdentity) return x;
    const float span = inputs[1] - inputs[0];
    if (!std::isfinite(span) || std::fabs(span) < 1e-6f) return safeOut(outputs[0]);
    return safeOut(outputs[0] + ((x - inputs[0]) / span) * (outputs[1] - outputs[0]));
  }
  const int32_t last = count - 1;
  if (x >= inputs[last]) {
    if (x == inputs[last] || extrapRight == kExtrapClamp || !std::isfinite(x)) return safeOut(outputs[last]);
    if (extrapRight == kExtrapIdentity) return x;
    const float span = inputs[last] - inputs[last - 1];
    if (!std::isfinite(span) || std::fabs(span) < 1e-6f) return safeOut(outputs[last]);
    return safeOut(outputs[last - 1] + ((x - inputs[last - 1]) / span) * (outputs[last] - outputs[last - 1]));
  }
  for (int32_t i = 0; i < last; ++i) {
    const float lo = inputs[i];
    const float hi = inputs[i + 1];
    if (x <= hi) {
      const float span = hi - lo;
      const float frac = (!std::isfinite(span) || std::fabs(span) < 1e-6f) ? 0.f : clampf((x - lo) / span, 0.f, 1.f);
      return safeOut(outputs[i] + (outputs[i + 1] - outputs[i]) * frac);
    }
  }
  return safeOut(outputs[last]);
}

// Premultiplied-alpha ARGB color blend matching CSS / Web Animations (`ScrollRules.blendArgb`).
inline int32_t blendArgb(int32_t c0, int32_t c1, float tRaw) noexcept {
  const float t = clampf(tRaw, 0.f, 1.f);
  if (t <= 0.f) return c0;
  if (t >= 1.f) return c1;
  const uint32_t u0 = static_cast<uint32_t>(c0);
  const uint32_t u1 = static_cast<uint32_t>(c1);
  const float a0 = static_cast<float>((u0 >> 24) & 0xFFu) / 255.f;
  const float a1 = static_cast<float>((u1 >> 24) & 0xFFu) / 255.f;
  const float a = a0 + (a1 - a0) * t;
  if (!(a > 1e-6f)) return 0;
  const float r0 = static_cast<float>((u0 >> 16) & 0xFFu) * a0;
  const float g0 = static_cast<float>((u0 >> 8) & 0xFFu) * a0;
  const float b0 = static_cast<float>(u0 & 0xFFu) * a0;
  const float r1 = static_cast<float>((u1 >> 16) & 0xFFu) * a1;
  const float g1 = static_cast<float>((u1 >> 8) & 0xFFu) * a1;
  const float b1 = static_cast<float>(u1 & 0xFFu) * a1;
  auto toByte = [](float v) noexcept -> uint32_t {
    const float clamped = !(v >= 0.f) ? 0.f : (!(v <= 255.f) ? 255.f : v);
    const int32_t i = static_cast<int32_t>(std::floor(clamped + 0.5f));
    return static_cast<uint32_t>(i < 0 ? 0 : (i > 255 ? 255 : i));
  };
  const uint32_t ai = toByte(a * 255.f);
  const uint32_t ri = toByte((r0 + (r1 - r0) * t) / a);
  const uint32_t gi = toByte((g0 + (g1 - g0) * t) / a);
  const uint32_t bi = toByte((b0 + (b1 - b0) * t) / a);
  return static_cast<int32_t>((ai << 24) | (ri << 16) | (gi << 8) | bi);
}

inline float evalScrollSticky(float scrollDp, float startDp, float endDp) noexcept {
  if (!std::isfinite(scrollDp) || !std::isfinite(startDp) || scrollDp <= startDp) return 0.f;
  const float raw = scrollDp - startDp;
  if (!std::isfinite(raw)) return 0.f;
  if (!std::isfinite(endDp) || endDp <= startDp) return raw;
  const float cap = endDp - startDp;
  return std::isfinite(cap) ? std::min(raw, cap) : raw;
}

struct TrackSample {
  int32_t writtenMask = 0;
  float opacity = 1.f;
  float txDp = 0.f;
  float tyDp = 0.f;
  float sx = 1.f;
  float sy = 1.f;
  float rotDeg = 0.f;
  int32_t bg = 0;
  float radiusDp = 0.f;
  int32_t borderColor = 0;
};

struct KeyframeTrack {
  bool active = false;
  bool finished = false;
  bool dirty = false;
  int32_t trackId = 0;
  int32_t targetTag = 0;
  int32_t fill = kFillNone;
  int32_t easing = kEaseLinear;
  int32_t trackMask = 0;
  int32_t frames = 0;
  float delayMs = 0.f;
  float durationMs = 0.f;
  float elapsedMs = 0.f;
  // Flat offsets into `GraphState::trackFloats` / `GraphState::trackColors` (`-1` when absent).
  int32_t opacityOff = -1;
  int32_t transformOff = -1;
  int32_t radiusOff = -1;
  int32_t bgOff = -1;
  int32_t borderColorOff = -1;
  int32_t floatStart = 0;
  int32_t floatLen = 0;
  int32_t colorStart = 0;
  int32_t colorLen = 0;
};

struct FlipArm {
  bool active = false;
  int32_t tag = 0;
  float durationMs = 240.f;
  int32_t easing = kEaseCubicOut;
  int32_t activeTrackId = 0;
};

inline bool computeFlipStart(
    float oldL,
    float oldT,
    float oldW,
    float oldH,
    float newL,
    float newT,
    float newW,
    float newH,
    float curTxPx,
    float curTyPx,
    float curSx,
    float curSy,
    float scale,
    float out5[kTransformStride]) noexcept {
  if (!std::isfinite(oldL) || !std::isfinite(oldT) || !std::isfinite(oldW) || !std::isfinite(oldH) ||
      !std::isfinite(newL) || !std::isfinite(newT) || !std::isfinite(newW) || !std::isfinite(newH) ||
      !std::isfinite(curTxPx) || !std::isfinite(curTyPx) || !std::isfinite(curSx) || !std::isfinite(curSy)) {
    return false;
  }
  if (newW <= 0.f || newH <= 0.f || oldW <= 0.f || oldH <= 0.f) return false;
  const float invScale = (std::isfinite(scale) && scale > 0.f) ? (1.f / scale) : 1.f;
  const float prevVisualCx = oldL + oldW * 0.5f + curTxPx;
  const float prevVisualCy = oldT + oldH * 0.5f + curTyPx;
  const float prevVisualW = oldW * curSx;
  const float prevVisualH = oldH * curSy;
  const float newCx = newL + newW * 0.5f;
  const float newCy = newT + newH * 0.5f;
  const float dxPx = prevVisualCx - newCx;
  const float dyPx = prevVisualCy - newCy;
  const float sx = clampf(prevVisualW / newW, 0.05f, 20.f);
  const float sy = clampf(prevVisualH / newH, 0.05f, 20.f);
  const float dxDp = dxPx * invScale;
  const float dyDp = dyPx * invScale;
  if (!std::isfinite(dxDp) || !std::isfinite(dyDp)) return false;
  if (std::fabs(dxPx) < 0.5f && std::fabs(dyPx) < 0.5f &&
      std::fabs(sx - 1.f) < 0.005f && std::fabs(sy - 1.f) < 0.005f) {
    return false;
  }
  out5[0] = dxDp;
  out5[1] = dyDp;
  out5[2] = sx;
  out5[3] = sy;
  out5[4] = 0.f;
  return true;
}

inline int32_t interpolateColor(
    float x,
    const float *inputs,
    const int32_t *colors,
    int32_t count) noexcept {
  if (count <= 0) return 0;
  if (std::isnan(x) || count == 1 || x <= inputs[0]) return colors[0];
  const int32_t last = count - 1;
  if (x >= inputs[last]) return colors[last];
  for (int32_t i = 0; i < last; ++i) {
    const float lo = inputs[i];
    const float hi = inputs[i + 1];
    if (x <= hi) {
      const float span = hi - lo;
      const float frac = (!std::isfinite(span) || std::fabs(span) < 1e-6f) ? 0.f : clampf((x - lo) / span, 0.f, 1.f);
      return blendArgb(colors[i], colors[i + 1], frac);
    }
  }
  return colors[last];
}

struct SeqStep {
  int32_t animKind = kAnimNone;
  int32_t seq = 0;
  float toValue = 0.f;
  float durationMs = 0.f;
  float delayMs = 0.f;
  int32_t easing = kEaseLinear;
  float bx1 = 0.f, by1 = 0.f, bx2 = 1.f, by2 = 1.f;
  float stiffness = 380.f, damping = 36.f, mass = 1.f;
  bool overshootClamping = false;
  float restDisp = 0.005f, restSpeed = 0.005f;
};

struct Node {
  int32_t kind = kKindFree;
  int32_t ownerTag = 0;
  float value = 0.f;
  bool dirty = false;

  int32_t animKind = kAnimNone;
  int32_t animSeq = 0;
  float fromValue = 0.f;
  float toValue = 0.f;
  float velocity = 0.f;
  float elapsedMs = 0.f;
  float delayMs = 0.f;
  float durationMs = 0.f;
  int32_t easing = kEaseLinear;
  float bx1 = 0.f, by1 = 0.f, bx2 = 1.f, by2 = 1.f;
  float stiffness = 380.f;
  float damping = 36.f;
  float mass = 1.f;
  bool overshootClamping = false;
  float restDisp = 0.005f;
  float restSpeed = 0.005f;
  float decayDecel = 0.998f;
  float clampMin = -std::numeric_limits<float>::infinity();
  float clampMax = std::numeric_limits<float>::infinity();

  SeqStep seqQueue[kMaxSeqSteps]{};
  int32_t seqCount = 0;

  int32_t op = 0;
  int32_t parentA = 0;
  int32_t parentB = 0;
  float p0 = 0.f;
  float p1 = 0.f;
  int32_t stopCount = 0;
  int32_t extrap = kExtrapClamp;
  float inputs[kMaxStops]{};
  float outputs[kMaxStops]{};

  // Stateful scroll operator memory (`kOpScrollHide` & `kOpScrollThreshold`).
  bool scrollOpInit = false;
  bool threshAbove = false;
  int32_t hideDir = 0;
  float hideLastScroll = 0.f;
  float hideOffset = 0.f;
  float hidePendingReverse = 0.f;

  void reset() noexcept {
    kind = kKindFree;
    ownerTag = 0;
    value = 0.f;
    dirty = false;
    animKind = kAnimNone;
    animSeq = 0;
    velocity = 0.f;
    elapsedMs = 0.f;
    seqCount = 0;
    op = 0;
    parentA = 0;
    parentB = 0;
    p0 = 0.f;
    p1 = 0.f;
    stopCount = 0;
    extrap = kExtrapClamp;
    scrollOpInit = false;
    threshAbove = false;
    hideDir = 0;
    hideLastScroll = 0.f;
    hideOffset = 0.f;
    hidePendingReverse = 0.f;
  }
};

struct PropBinding {
  bool active = false;
  int32_t bindingId = 0;
  int32_t targetTag = 0;
  int32_t propCode = 0;
  int32_t valueId = 0;
  int32_t stopCount = 0;
  int32_t extrap = kExtrapClamp;
  float inputs[kMaxStops]{};
  float outputs[kMaxStops]{};
  int32_t colors[kMaxStops]{};
};

// Zero-allocation UI-thread formatted numeric text binding (`kCmdBindTextFormat`).
struct TextFormatBinding {
  bool active = false;
  bool dirty = false;
  int32_t bindingId = 0;
  int32_t targetTag = 0;
  int32_t valueId = 0;
  uint8_t decimals = 0;
  uint8_t flags = 0;
  uint32_t groupingChar = static_cast<uint32_t>(',');
  uint32_t decimalChar = static_cast<uint32_t>('.');
  float scale = 1.f;
  float offset = 0.f;
  float minVal = 0.f;
  float maxVal = 0.f;
  float step = 0.f;
  uint8_t prefixLen = 0;
  char prefix[kMaxTextAffixBytes]{};
  uint8_t suffixLen = 0;
  char suffix[kMaxTextAffixBytes]{};
  uint8_t lastLen = 0;
  bool hasEmitted = false;
  char lastFormatted[kMaxFormattedTextBytes]{};
};

struct DirtyTextWrite {
  int32_t targetTag = 0;
  uint8_t len = 0;
  char utf8[kMaxFormattedTextBytes]{};
};

inline uint8_t clampUtf8PrefixLen(const char *s, uint8_t rawLen, uint8_t maxBytes) noexcept {
  if (!s || rawLen == 0u || maxBytes == 0u) return 0u;
  if (rawLen <= maxBytes) return rawLen;
  // A non-continuation byte at `maxBytes` means `s[0..maxBytes-1]` already ends on a codepoint boundary.
  if ((static_cast<uint8_t>(s[maxBytes]) & 0xC0u) != 0x80u) return maxBytes;
  uint8_t len = maxBytes;
  while (len > 0u && (static_cast<uint8_t>(s[len - 1u]) & 0xC0u) == 0x80u) {
    --len;
  }
  if (len > 0u) --len;
  return len;
}

// Pure, zero-allocation numeric formatter into a bounded UTF-8 stack buffer.
// Supports thousands grouping (ASCII or Unicode codepoints like Arabic U+066C/U+066B),
// 0..6 decimals, step quantization, clamp, sign, prefix/suffix, and Arabic-Indic digits.
inline uint8_t formatMotionNumber(float rawVal, const TextFormatBinding &tb, char outBuf[kMaxFormattedTextBytes]) noexcept {
  double v = std::isfinite(rawVal) ? (static_cast<double>(rawVal) * static_cast<double>(tb.scale) + static_cast<double>(tb.offset)) : 0.0;
  if (!std::isfinite(v)) v = 0.0;
  const bool hasClamp = (tb.flags & kTextFmtClamp) != 0u;
  const double lo = hasClamp ? static_cast<double>(std::min(tb.minVal, tb.maxVal)) : 0.0;
  const double hi = hasClamp ? static_cast<double>(std::max(tb.minVal, tb.maxVal)) : 0.0;
  if (hasClamp) {
    if (v < lo) v = lo;
    if (v > hi) v = hi;
  }
  if ((tb.flags & kTextFmtStep) != 0u && tb.step > 0.f && std::isfinite(tb.step)) {
    const double st = static_cast<double>(tb.step);
    v = std::round(v / st) * st;
    if (hasClamp) {
      if (v < lo) v = lo;
      if (v > hi) v = hi;
    }
  }
  const uint8_t dec = tb.decimals > 6u ? 6u : tb.decimals;
  static constexpr int64_t kPow10[7] = {1, 10, 100, 1000, 10000, 100000, 1000000};
  const int64_t mult = kPow10[dec];
  const double clampedMag = std::min(std::fabs(v), 9.0e11);
  const int64_t scaled = static_cast<int64_t>(std::llround(clampedMag * static_cast<double>(mult)));
  const bool neg = (v < 0.0) && (scaled > 0);
  const bool posPlus = (!neg) && (scaled > 0) && ((tb.flags & kTextFmtPlusSign) != 0u);
  const int64_t intPart = scaled / mult;
  const int64_t fracPart = scaled % mult;

  uint8_t pos = 0u;
  constexpr uint8_t kCap = static_cast<uint8_t>(kMaxFormattedTextBytes - 1);
  auto pushByte = [&](char c) noexcept {
    if (pos < kCap) outBuf[pos++] = c;
  };
  auto pushCodePoint = [&](uint32_t cp) noexcept {
    if (cp == 0u || cp > 0x10FFFFu) return;
    if (cp < 0x80u) {
      pushByte(static_cast<char>(cp));
    } else if (cp < 0x800u) {
      if (pos + 1u < kCap) {
        outBuf[pos++] = static_cast<char>(0xC0u | (cp >> 6));
        outBuf[pos++] = static_cast<char>(0x80u | (cp & 0x3Fu));
      }
    } else if (cp < 0x10000u) {
      if (pos + 2u < kCap) {
        outBuf[pos++] = static_cast<char>(0xE0u | (cp >> 12));
        outBuf[pos++] = static_cast<char>(0x80u | ((cp >> 6) & 0x3Fu));
        outBuf[pos++] = static_cast<char>(0x80u | (cp & 0x3Fu));
      }
    } else if (pos + 3u < kCap) {
      outBuf[pos++] = static_cast<char>(0xF0u | (cp >> 18));
      outBuf[pos++] = static_cast<char>(0x80u | ((cp >> 12) & 0x3Fu));
      outBuf[pos++] = static_cast<char>(0x80u | ((cp >> 6) & 0x3Fu));
      outBuf[pos++] = static_cast<char>(0x80u | (cp & 0x3Fu));
    }
  };
  auto pushDigit = [&](int d) noexcept {
    if ((tb.flags & kTextFmtArabicDigits) != 0u) {
      // UTF-8 encoding of Eastern Arabic-Indic digits U+0660..U+0669 (`0xD9 0xA0..0xA9`)
      if (pos + 1u < kCap) {
        outBuf[pos++] = static_cast<char>(0xD9);
        outBuf[pos++] = static_cast<char>(0xA0 + (d & 0xF));
      }
    } else {
      pushByte(static_cast<char>('0' + d));
    }
  };

  for (uint8_t i = 0u; i < tb.prefixLen && i < kMaxTextAffixBytes; ++i) pushByte(tb.prefix[i]);
  if (neg) pushByte('-');
  else if (posPlus) pushByte('+');

  char intDigits[20]{};
  int intCount = 0;
  int64_t rem = intPart;
  do {
    intDigits[intCount++] = static_cast<char>(rem % 10);
    rem /= 10;
  } while (rem > 0 && intCount < 20);

  const bool useGroup = ((tb.flags & kTextFmtGrouping) != 0u) && (tb.groupingChar != 0u);
  for (int i = intCount - 1; i >= 0; --i) {
    pushDigit(static_cast<int>(intDigits[i]));
    if (useGroup && i > 0 && (i % 3) == 0) {
      pushCodePoint(tb.groupingChar);
    }
  }

  if (dec > 0u) {
    pushCodePoint(tb.decimalChar != 0u ? tb.decimalChar : static_cast<uint32_t>('.'));
    int64_t div = mult / 10;
    for (uint8_t i = 0u; i < dec; ++i) {
      const int d = static_cast<int>((fracPart / div) % 10);
      pushDigit(d);
      div /= 10;
    }
  }

  for (uint8_t i = 0u; i < tb.suffixLen && i < kMaxTextAffixBytes; ++i) pushByte(tb.suffix[i]);
  outBuf[pos] = '\0';
  return pos;
}

struct FinishEvent {
  int32_t id = 0;
  int32_t seq = 0;
  bool finished = false;
  float value = 0.f;
};

struct ScrollLink {
  int32_t scrollTag = 0;
  int32_t valueId = 0;
  int32_t axis = 0;       // 0 = y, 1 = x (matches TS `motion.ts`, Android `MotionGraph.kt`, iOS `DirectMotionAndGestureHost.swift`)
  bool clamp = false;
  float maxDp = 0.f;
};

struct KeyboardLink {
  int32_t heightId = 0;
  int32_t progressId = 0;
};

struct BatchEffects {
  bool needsEval = false;
  int32_t unboundTagCount = 0;
  int32_t unboundTags[64]{};
  int32_t addedScrollCount = 0;
  ScrollLink addedScrollLinks[kMaxScrollLinks]{};
  int32_t removedScrollValueCount = 0;
  int32_t removedScrollValues[kMaxScrollLinks]{};
  bool keyboardLinksChanged = false;
};

class GraphState {
 public:
  // Demand-allocated power-of-two pools (`64 -> 128 -> ... -> kMaxNodes/kMaxBindings`), zero RAM until used
  // and zero allocations during steady-state `step()` / `evaluateGraph()` / `collectDirtyTags()`.
  std::vector<Node> nodes;
  std::vector<uint8_t> scrollBound;
  mutable std::vector<uint8_t> hasConsumerScratch;
  mutable std::vector<uint8_t> hasUnpausedConsumerScratch;
  std::vector<PropBinding> bindings;
  TextFormatBinding textBindings[kMaxTextBindings]{};
  std::vector<FinishEvent> finishes;
  std::vector<int32_t> dirtyTags;
  int32_t restoredTags[kMaxTracks]{};
  KeyboardLink keyboardLinks[kMaxKeyboardLinks]{};
  KeyframeTrack tracks[kMaxTracks]{};
  FlipArm flipArms[kMaxFlipArms]{};
  float trackFloats[kTrackFloatPoolCap]{};
  int32_t trackColors[kTrackColorPoolCap]{};
  int32_t pausedTags[kMaxOccludedTags]{};

  int32_t highWaterNodeId = 0;
  int32_t pausedTagCount = 0;
  int32_t activeAnimCount = 0;
  int32_t activeTrackCount = 0;
  int32_t trackCount = 0;
  int32_t trackFloatUsed = 0;
  int32_t trackColorUsed = 0;
  int32_t flipArmCount = 0;
  int32_t nextInternalFlipId = -1;
  int32_t bindingCount = 0;
  int32_t textBindingCount = 0;
  int32_t finishCount = 0;
  int32_t dirtyTagCount = 0;
  int32_t restoredTagCount = 0;
  int32_t keyboardLinkCount = 0;
  int32_t pendingRemovedScrollCount = 0;
  int32_t pendingRemovedScrollValues[kMaxScrollLinks]{};
  bool pendingKeyboardLinksChanged = false;
  uint32_t liveNodesCount = 0;
  uint32_t nodesPeak = 0;
  uint32_t bindingsPeak = 0;
  uint32_t layoutPropWrites = 0;
  uint32_t overflowDrops = 0;
  uint32_t occludedPausedAnims = 0;
  uint32_t lastStepUs = 0;
  uint32_t maxStepUs = 0;
  uint32_t dstMutant = 0;

  void setDstMutant(uint32_t mutantId) noexcept { dstMutant = mutantId; }
  MotionTelemetry telemetry() const noexcept {
    MotionTelemetry t{};
    t.nodesUsed = liveNodesCount;
    t.nodesCapacity = static_cast<uint32_t>(kMaxNodes - 1);
    t.nodesPeak = nodesPeak;
    t.bindingsUsed = static_cast<uint32_t>(bindingCount);
    t.bindingsCapacity = static_cast<uint32_t>(kMaxBindings);
    t.bindingsPeak = bindingsPeak;
    t.textBindingsUsed = static_cast<uint32_t>(textBindingCount);
    t.activeAnims = static_cast<uint32_t>(activeAnimCount);
    t.activeTracks = static_cast<uint32_t>(activeTrackCount);
    t.occludedPausedAnims = occludedPausedAnims;
    t.layoutPropWrites = layoutPropWrites;
    t.overflowDrops = overflowDrops;
    t.stepUs = lastStepUs;
    t.maxStepUs = maxStepUs;
    return t;
  }
  void resetTelemetry() noexcept {
    nodesPeak = liveNodesCount;
    bindingsPeak = static_cast<uint32_t>(bindingCount);
    layoutPropWrites = 0u;
    overflowDrops = 0u;
    occludedPausedAnims = 0u;
    lastStepUs = 0u;
    maxStepUs = 0u;
  }
  void clearFinishes() noexcept { finishCount = 0; }
  bool hasActiveWork() const noexcept { return activeAnimCount > 0 || activeTrackCount > 0; }
  int32_t totalActiveWorkCount() const noexcept { return activeAnimCount + activeTrackCount; }

  static constexpr bool validId(int32_t id) noexcept { return id >= 1 && id < kMaxNodes; }
  bool hasNodeSlot(int32_t id) const noexcept { return id >= 1 && id < static_cast<int32_t>(nodes.size()); }
  float readValue(int32_t id) const noexcept { return hasNodeSlot(id) ? nodes[id].value : 0.f; }

  bool ensureNodeCapacity(int32_t id) {
    if (!validId(id)) return false;
    if (id < static_cast<int32_t>(nodes.size())) {
      if (id > highWaterNodeId) highWaterNodeId = id;
      return true;
    }
    int32_t nextCap = nodes.empty() ? 64 : static_cast<int32_t>(nodes.size());
    while (nextCap <= id && nextCap < kMaxNodes) nextCap <<= 1;
    if (nextCap > kMaxNodes) nextCap = kMaxNodes;
    nodes.resize(static_cast<size_t>(nextCap));
    scrollBound.resize(static_cast<size_t>(nextCap), 0u);
    hasConsumerScratch.resize(static_cast<size_t>(nextCap), 0u);
    hasUnpausedConsumerScratch.resize(static_cast<size_t>(nextCap), 0u);
    if (static_cast<int32_t>(finishes.size()) < nextCap) finishes.resize(static_cast<size_t>(nextCap));
    if (id > highWaterNodeId) highWaterNodeId = id;
    assert(id < static_cast<int32_t>(nodes.size()));
    return true;
  }

  bool ensureBindingCapacity(int32_t needed) {
    if (needed > kMaxBindings) return false;
    if (needed <= static_cast<int32_t>(bindings.size())) return true;
    int32_t nextCap = bindings.empty() ? 64 : static_cast<int32_t>(bindings.size());
    while (nextCap < needed && nextCap < kMaxBindings) nextCap <<= 1;
    if (nextCap > kMaxBindings) nextCap = kMaxBindings;
    bindings.resize(static_cast<size_t>(nextCap));
    if (static_cast<int32_t>(dirtyTags.size()) < nextCap) dirtyTags.resize(static_cast<size_t>(nextCap), 0);
    assert(needed <= static_cast<int32_t>(bindings.size()));
    return true;
  }

  bool isTagPaused(int32_t tag) const noexcept {
    if (pausedTagCount == 0 || tag <= 0 || dstMutant == 33) return false;
    for (int32_t i = 0; i < pausedTagCount; ++i) {
      if (pausedTags[i] == tag) return true;
    }
    return false;
  }

  void buildPausedNodeSummary() const noexcept {
    if (pausedTagCount == 0 || dstMutant == 33 || highWaterNodeId <= 0) return;
    const int32_t n = std::min<int32_t>(highWaterNodeId, static_cast<int32_t>(hasConsumerScratch.size()) - 1);
    for (int32_t i = 1; i <= n; ++i) {
      hasConsumerScratch[i] = 0u;
      hasUnpausedConsumerScratch[i] = 0u;
    }
    for (int32_t i = 0; i < bindingCount; ++i) {
      const PropBinding &b = bindings[i];
      if (!b.active || b.valueId < 1 || b.valueId > n) continue;
      hasConsumerScratch[b.valueId] = 1u;
      if (!isTagPaused(b.targetTag)) hasUnpausedConsumerScratch[b.valueId] = 1u;
    }
    for (int32_t i = 0; i < textBindingCount; ++i) {
      const TextFormatBinding &tb = textBindings[i];
      if (!tb.active || tb.valueId < 1 || tb.valueId > n) continue;
      hasConsumerScratch[tb.valueId] = 1u;
      if (!isTagPaused(tb.targetTag)) hasUnpausedConsumerScratch[tb.valueId] = 1u;
    }
    for (int32_t pass = 0; pass < kMaxEvalPasses; ++pass) {
      bool changed = false;
      for (int32_t d = 1; d <= n; ++d) {
        if (nodes[d].kind != kKindDerived || hasConsumerScratch[d] == 0u) continue;
        const uint8_t unpausedC = hasUnpausedConsumerScratch[d];
        const int32_t parents[2] = {nodes[d].parentA, nodes[d].parentB};
        for (int32_t p : parents) {
          if (p < 1 || p > n) continue;
          if (hasConsumerScratch[p] == 0u) {
            hasConsumerScratch[p] = 1u;
            changed = true;
          }
          if (unpausedC != 0u && hasUnpausedConsumerScratch[p] == 0u) {
            hasUnpausedConsumerScratch[p] = 1u;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
  }

  bool isNodePausedSummary(int32_t id) const noexcept {
    if (pausedTagCount == 0 || dstMutant == 33 || !hasNodeSlot(id)) return false;
    const Node &n = nodes[id];
    if (n.ownerTag > 0 && isTagPaused(n.ownerTag)) return true;
    return hasConsumerScratch[id] != 0u && hasUnpausedConsumerScratch[id] == 0u;
  }

  int32_t runnableWorkCount() const noexcept {
    if (pausedTagCount == 0 || dstMutant == 33) return totalActiveWorkCount();
    buildPausedNodeSummary();
    int32_t runnable = 0;
    for (int32_t id = 1; id <= highWaterNodeId; ++id) {
      const Node &n = nodes[id];
      if (n.kind == kKindValue && n.animKind != kAnimNone && !isNodePausedSummary(id)) ++runnable;
    }
    for (int32_t i = 0; i < trackCount; ++i) {
      if (tracks[i].active && !tracks[i].finished && !isTagPaused(tracks[i].targetTag)) ++runnable;
    }
    return runnable;
  }

  bool hasRunnableWork() const noexcept { return runnableWorkCount() > 0; }

  // 2-bit Visibility FSM integration: `Visible (0)` resumes, `Offscreen (1) | Occluded (2) | Background (3)` pauses.
  // Returns `true` if runnable (unpaused) animations/tracks exist so Choreographer/CADisplayLink can wake.
  bool setTagVisibility(int32_t tag, uint8_t vis) noexcept {
    if (tag <= 0) return hasRunnableWork();
    const uint8_t clampedVis = vis > 3u ? 3u : vis;
    const bool pause = (clampedVis != 0u);
    int32_t idx = -1;
    for (int32_t i = 0; i < pausedTagCount; ++i) {
      if (pausedTags[i] == tag) { idx = i; break; }
    }
    if (pause) {
      if (idx < 0) {
        if (pausedTagCount < kMaxOccludedTags) {
          pausedTags[pausedTagCount++] = tag;
        } else {
          ++overflowDrops;
        }
      }
    } else if (idx >= 0) {
      pausedTags[idx] = pausedTags[--pausedTagCount];
    }
    const int32_t total = totalActiveWorkCount();
    const int32_t runnable = runnableWorkCount();
    occludedPausedAnims = total > runnable ? static_cast<uint32_t>(total - runnable) : 0u;
    return runnable > 0;
  }

  bool createValue(int32_t id, float initial) noexcept {
    if (!ensureNodeCapacity(id)) {
      ++overflowDrops;
      return false;
    }
    Node &n = nodes[id];
    const bool wasFree = (n.kind == kKindFree);
    if (n.animKind != kAnimNone && activeAnimCount > 0) --activeAnimCount;
    n.reset();
    n.kind = kKindValue;
    n.value = std::isfinite(initial) ? initial : 0.f;
    n.dirty = true;
    if (wasFree) {
      ++liveNodesCount;
      if (liveNodesCount > nodesPeak) nodesPeak = liveNodesCount;
    }
    return true;
  }

  bool setValue(int32_t id, float value, bool allowCreate = true) noexcept {
    if (!validId(id)) return false;
    if (!hasNodeSlot(id)) {
      if (!allowCreate || !ensureNodeCapacity(id)) return false;
    }
    Node &n = nodes[id];
    if (n.kind == kKindFree) {
      if (!allowCreate) return false;
      n.kind = kKindValue;
      ++liveNodesCount;
      if (liveNodesCount > nodesPeak) nodesPeak = liveNodesCount;
    } else if (n.kind != kKindValue) {
      return false;
    }
    cancelInternal(id, n);
    const float safe = std::isfinite(value) ? value : 0.f;
    if (n.value != safe || !n.dirty) {
      n.value = safe;
      n.dirty = true;
    }
    return true;
  }

  bool setValueIfLive(int32_t id, float value) noexcept {
    return setValue(id, value, false);
  }

  bool startTiming(
      int32_t id,
      int32_t seq,
      float toValue,
      float durationMs,
      int32_t easing,
      float delayMs = 0.f,
      float bx1 = 0.f,
      float by1 = 0.f,
      float bx2 = 1.f,
      float by2 = 1.f) noexcept {
    if (!std::isfinite(toValue) || !ensureNodeCapacity(id)) return false;
    Node &n = nodes[id];
    if (n.kind == kKindFree) {
      n.kind = kKindValue;
      ++liveNodesCount;
      if (liveNodesCount > nodesPeak) nodesPeak = liveNodesCount;
    }
    if (n.kind != kKindValue) return false;
    cancelInternal(id, n);
    const float safeDur = std::isfinite(durationMs) ? clampf(durationMs, 0.f, 600000.f) : 0.f;
    const float safeDelay = std::isfinite(delayMs) ? clampf(delayMs, 0.f, 600000.f) : 0.f;
    if (safeDur <= 0.f && safeDelay <= 0.f) {
      n.value = toValue;
      n.dirty = true;
      pushFinish(id, seq, true, toValue);
      return true;
    }
    n.animKind = kAnimTiming;
    n.animSeq = seq;
    n.fromValue = std::isfinite(n.value) ? n.value : 0.f;
    n.toValue = toValue;
    n.elapsedMs = 0.f;
    n.delayMs = safeDelay;
    n.durationMs = safeDur;
    n.easing = easing;
    n.bx1 = clampf(bx1, 0.f, 1.f);
    n.by1 = std::isfinite(by1) ? clampf(by1, -10.f, 10.f) : 0.f;
    n.bx2 = clampf(bx2, 0.f, 1.f);
    n.by2 = std::isfinite(by2) ? clampf(by2, -10.f, 10.f) : 1.f;
    ++activeAnimCount;
    return true;
  }

  bool startSpring(
      int32_t id,
      int32_t seq,
      float toValue,
      float stiffness,
      float damping,
      float mass,
      float initVelocity = std::numeric_limits<float>::quiet_NaN(),
      bool overshootClamping = false,
      float restDisp = 0.005f,
      float restSpeed = 0.005f) noexcept {
    if (!std::isfinite(toValue) || !ensureNodeCapacity(id)) return false;
    Node &n = nodes[id];
    if (n.kind == kKindFree) {
      n.kind = kKindValue;
      ++liveNodesCount;
      if (liveNodesCount > nodesPeak) nodesPeak = liveNodesCount;
    }
    if (n.kind != kKindValue) return false;
    const float inheritedVel = std::isfinite(initVelocity)
        ? clampf(initVelocity, -1e6f, 1e6f)
        : (n.animKind == kAnimSpring && std::isfinite(n.velocity) ? clampf(n.velocity, -1e6f, 1e6f) : 0.f);
    cancelInternal(id, n);
    n.animKind = kAnimSpring;
    n.animSeq = seq;
    n.fromValue = std::isfinite(n.value) ? n.value : 0.f;
    n.toValue = toValue;
    n.velocity = inheritedVel;
    n.stiffness = std::isfinite(stiffness) ? clampf(stiffness, 1.f, 10000.f) : 380.f;
    n.damping = std::isfinite(damping) ? clampf(damping, 0.1f, 2000.f) : 36.f;
    n.mass = std::isfinite(mass) ? clampf(mass, 0.05f, 100.f) : 1.f;
    n.overshootClamping = overshootClamping;
    n.restDisp = std::isfinite(restDisp) ? clampf(restDisp, 1e-4f, 1e4f) : 0.005f;
    n.restSpeed = std::isfinite(restSpeed) ? clampf(restSpeed, 1e-4f, 1e4f) : 0.005f;
    ++activeAnimCount;
    return true;
  }

  bool startDecay(
      int32_t id,
      int32_t seq,
      float velocity,
      float deceleration = 0.998f,
      float clampMin = -std::numeric_limits<float>::infinity(),
      float clampMax = std::numeric_limits<float>::infinity()) noexcept {
    if (!std::isfinite(velocity) || !ensureNodeCapacity(id)) return false;
    Node &n = nodes[id];
    if (n.kind == kKindFree) {
      n.kind = kKindValue;
      ++liveNodesCount;
      if (liveNodesCount > nodesPeak) nodesPeak = liveNodesCount;
    }
    if (n.kind != kKindValue) return false;
    cancelInternal(id, n);
    n.animKind = kAnimDecay;
    n.animSeq = seq;
    n.velocity = clampf(velocity, -1e6f, 1e6f);
    n.decayDecel = std::isfinite(deceleration) ? clampf(deceleration, 0.8f, 0.9999f) : 0.998f;
    const float safeMin = std::isnan(clampMin) ? -std::numeric_limits<float>::infinity() : clampMin;
    const float safeMax = std::isnan(clampMax) ? std::numeric_limits<float>::infinity() : clampMax;
    n.clampMin = std::min(safeMin, safeMax);
    n.clampMax = std::max(safeMin, safeMax);
    ++activeAnimCount;
    return true;
  }

  bool enqueueSequenceTiming(
      int32_t id,
      int32_t seq,
      float toValue,
      float durationMs,
      int32_t easing,
      float delayMs = 0.f,
      float bx1 = 0.f,
      float by1 = 0.f,
      float bx2 = 1.f,
      float by2 = 1.f) noexcept {
    if (!std::isfinite(toValue) || !hasNodeSlot(id)) return false;
    Node &n = nodes[id];
    if (n.kind != kKindValue) return false;
    if (n.animKind == kAnimNone) {
      return startTiming(id, seq, toValue, durationMs, easing, delayMs, bx1, by1, bx2, by2);
    }
    if (n.seqCount >= kMaxSeqSteps) return false;
    SeqStep &s = n.seqQueue[n.seqCount++];
    s = SeqStep{};
    s.animKind = kAnimTiming;
    s.seq = seq;
    s.toValue = toValue;
    s.durationMs = std::isfinite(durationMs) ? clampf(durationMs, 0.f, 600000.f) : 0.f;
    s.delayMs = std::isfinite(delayMs) ? clampf(delayMs, 0.f, 600000.f) : 0.f;
    s.easing = easing;
    s.bx1 = clampf(bx1, 0.f, 1.f);
    s.by1 = std::isfinite(by1) ? clampf(by1, -10.f, 10.f) : 0.f;
    s.bx2 = clampf(bx2, 0.f, 1.f);
    s.by2 = std::isfinite(by2) ? clampf(by2, -10.f, 10.f) : 1.f;
    return true;
  }

  bool enqueueSequenceSpring(
      int32_t id,
      int32_t seq,
      float toValue,
      float stiffness,
      float damping,
      float mass,
      bool overshootClamping = false,
      float restDisp = 0.005f,
      float restSpeed = 0.005f) noexcept {
    if (!std::isfinite(toValue) || !hasNodeSlot(id)) return false;
    Node &n = nodes[id];
    if (n.kind != kKindValue) return false;
    if (n.animKind == kAnimNone) {
      return startSpring(
          id, seq, toValue, stiffness, damping, mass,
          std::numeric_limits<float>::quiet_NaN(), overshootClamping, restDisp, restSpeed);
    }
    if (n.seqCount >= kMaxSeqSteps) return false;
    SeqStep &s = n.seqQueue[n.seqCount++];
    s = SeqStep{};
    s.animKind = kAnimSpring;
    s.seq = seq;
    s.toValue = toValue;
    s.stiffness = std::isfinite(stiffness) ? clampf(stiffness, 1.f, 10000.f) : 380.f;
    s.damping = std::isfinite(damping) ? clampf(damping, 0.1f, 2000.f) : 36.f;
    s.mass = std::isfinite(mass) ? clampf(mass, 0.05f, 100.f) : 1.f;
    s.overshootClamping = overshootClamping;
    s.restDisp = std::isfinite(restDisp) ? clampf(restDisp, 1e-4f, 1e4f) : 0.005f;
    s.restSpeed = std::isfinite(restSpeed) ? clampf(restSpeed, 1e-4f, 1e4f) : 0.005f;
    return true;
  }

  void cancel(int32_t id) noexcept {
    if (!hasNodeSlot(id)) return;
    cancelInternal(id, nodes[id]);
  }

  bool defineDerived(
      int32_t outId,
      int32_t op,
      int32_t aId,
      int32_t bId,
      float p0 = 0.f,
      float p1 = 0.f,
      int32_t stopCount = 0,
      int32_t extrap = kExtrapClamp,
      const float *inputs = nullptr,
      const float *outputs = nullptr) noexcept {
    if (!ensureNodeCapacity(outId)) {
      ++overflowDrops;
      return false;
    }
    if (wouldCreateCycle(outId, aId) || wouldCreateCycle(outId, bId)) return false;
    Node &n = nodes[outId];
    const bool wasFree = (n.kind == kKindFree);
    if (n.animKind != kAnimNone && activeAnimCount > 0) --activeAnimCount;
    n.reset();
    n.kind = kKindDerived;
    if (wasFree) {
      ++liveNodesCount;
      if (liveNodesCount > nodesPeak) nodesPeak = liveNodesCount;
    }
    n.op = op;
    n.parentA = validId(aId) ? aId : 0;
    n.parentB = validId(bId) ? bId : 0;
    n.p0 = std::isfinite(p0) ? p0 : 0.f;
    n.p1 = std::isfinite(p1) ? p1 : 0.f;
    const int32_t sc = stopCount < 0 ? 0 : (stopCount > kMaxStops ? kMaxStops : stopCount);
    n.stopCount = sc;
    n.extrap = extrap;
    if (sc > 0 && inputs != nullptr && outputs != nullptr) {
      for (int32_t i = 0; i < sc; ++i) {
        n.inputs[i] = std::isfinite(inputs[i]) ? inputs[i] : 0.f;
        n.outputs[i] = std::isfinite(outputs[i]) ? outputs[i] : 0.f;
      }
    }
    n.dirty = true;
    return true;
  }

  void releaseNode(int32_t id) noexcept {
    if (!hasNodeSlot(id)) return;
    Node &n = nodes[id];
    const bool wasLive = (n.kind != kKindFree);
    if (n.animKind != kAnimNone && activeAnimCount > 0) --activeAnimCount;
    n.reset();
    if (wasLive && liveNodesCount > 0u) --liveNodesCount;
    if (scrollBound[id] != 0u) {
      scrollBound[id] = 0u;
      bool seen = false;
      for (int32_t i = 0; i < pendingRemovedScrollCount; ++i) {
        if (pendingRemovedScrollValues[i] == id) { seen = true; break; }
      }
      if (!seen && pendingRemovedScrollCount < kMaxScrollLinks) {
        pendingRemovedScrollValues[pendingRemovedScrollCount++] = id;
      }
    }
    for (int32_t i = 0; i < bindingCount; ++i) {
      if (bindings[i].active && bindings[i].valueId == id) bindings[i].active = false;
    }
    compactBindings();
    for (int32_t i = 0; i < textBindingCount; ++i) {
      if (textBindings[i].active && textBindings[i].valueId == id) textBindings[i].active = false;
    }
    compactTextBindings();
    // Drop any queued finishes/threshold crossings for this node so a recycled ID never fires a stale callback.
    int32_t fw = 0;
    for (int32_t i = 0; i < finishCount; ++i) {
      if (finishes[i].id != id) {
        if (fw != i) finishes[fw] = finishes[i];
        ++fw;
      }
    }
    finishCount = fw;
    int32_t kw = 0;
    bool kbChanged = false;
    for (int32_t i = 0; i < keyboardLinkCount; ++i) {
      KeyboardLink lnk = keyboardLinks[i];
      if (lnk.heightId == id) { lnk.heightId = 0; kbChanged = true; }
      if (lnk.progressId == id) { lnk.progressId = 0; kbChanged = true; }
      if (lnk.heightId != 0 || lnk.progressId != 0) {
        keyboardLinks[kw++] = lnk;
      }
    }
    if (kbChanged) {
      keyboardLinkCount = kw;
      pendingKeyboardLinksChanged = true;
    }
    while (highWaterNodeId > 0 && nodes[highWaterNodeId].kind == kKindFree) {
      --highWaterNodeId;
    }
  }

  bool setNodeOwner(int32_t id, int32_t ownerTag) noexcept {
    if (!hasNodeSlot(id) || nodes[id].kind == kKindFree) return false;
    nodes[id].ownerTag = ownerTag;
    return true;
  }

  // Releases motion nodes owned by `ownerTag` and unbinds all bindings/tracks/arms targeting it.
  int32_t releaseOwnedByTag(int32_t ownerTag) noexcept {
    if (ownerTag == 0) return 0;
    int32_t removed = 0;
    for (int32_t id = 1; id <= highWaterNodeId; ++id) {
      if (nodes[id].kind != kKindFree && nodes[id].ownerTag == ownerTag) {
        releaseNode(id);
        ++removed;
      }
    }
    const int32_t prevBindings = bindingCount;
    unbindTag(ownerTag);
    removed += (prevBindings - bindingCount);
    return removed;
  }

  int32_t liveNodeCount() const noexcept { return static_cast<int32_t>(liveNodesCount); }

  int32_t liveBindingCount() const noexcept { return bindingCount; }

  bool bindProp(
      int32_t bindingId,
      int32_t targetTag,
      int32_t propCode,
      int32_t valueId,
      int32_t stopCount,
      int32_t extrap,
      const float *inputs,
      const float *outputs,
      const int32_t *colors) noexcept {
    if (targetTag <= 0 || !ensureNodeCapacity(valueId)) return false;
    int32_t slot = -1;
    for (int32_t i = 0; i < bindingCount; ++i) {
      if (bindings[i].active && bindings[i].bindingId == bindingId) {
        slot = i;
        break;
      }
    }
    if (slot < 0) {
      if (!ensureBindingCapacity(bindingCount + 1)) {
        ++overflowDrops;
        return false;
      }
      slot = bindingCount++;
      if (static_cast<uint32_t>(bindingCount) > bindingsPeak) {
        bindingsPeak = static_cast<uint32_t>(bindingCount);
      }
    }
    PropBinding &b = bindings[slot];
    b.active = true;
    b.bindingId = bindingId;
    b.targetTag = targetTag;
    b.propCode = propCode;
    b.valueId = valueId;
    const int32_t sc = stopCount < 0 ? 0 : (stopCount > kMaxStops ? kMaxStops : stopCount);
    b.stopCount = sc;
    b.extrap = extrap;
    for (int32_t i = 0; i < sc; ++i) {
      b.inputs[i] = (inputs && std::isfinite(inputs[i])) ? inputs[i] : 0.f;
      b.outputs[i] = (outputs && std::isfinite(outputs[i])) ? outputs[i] : 0.f;
      b.colors[i] = colors ? colors[i] : 0;
    }
    nodes[valueId].dirty = true;
    return true;
  }

  int32_t unbindProp(int32_t bindingId) noexcept {
    int32_t tag = 0;
    bool changed = false;
    for (int32_t i = 0; i < bindingCount; ++i) {
      if (bindings[i].active && bindings[i].bindingId == bindingId) {
        tag = bindings[i].targetTag;
        bindings[i].active = false;
        changed = true;
      }
    }
    if (changed) compactBindings();
    return tag;
  }

  bool bindTextFormat(
      int32_t bindingId,
      int32_t targetTag,
      int32_t valueId,
      uint8_t decimals,
      uint8_t flags,
      uint32_t groupingChar,
      uint32_t decimalChar,
      float scale,
      float offset,
      float minVal,
      float maxVal,
      float step,
      const char *prefix,
      uint8_t prefixLen,
      const char *suffix,
      uint8_t suffixLen) noexcept {
    if (targetTag <= 0 || !ensureNodeCapacity(valueId)) return false;
    int32_t slot = -1;
    for (int32_t i = 0; i < textBindingCount; ++i) {
      if (textBindings[i].active && textBindings[i].bindingId == bindingId) {
        slot = i;
        break;
      }
    }
    if (slot < 0) {
      if (textBindingCount >= kMaxTextBindings) {
        ++overflowDrops;
        return false;
      }
      slot = textBindingCount++;
    }
    TextFormatBinding &tb = textBindings[slot];
    tb = TextFormatBinding{};
    tb.active = true;
    tb.dirty = true;
    tb.bindingId = bindingId;
    tb.targetTag = targetTag;
    tb.valueId = valueId;
    tb.decimals = decimals > 6u ? 6u : decimals;
    tb.flags = flags;
    tb.groupingChar = groupingChar;
    tb.decimalChar = decimalChar;
    tb.scale = std::isfinite(scale) ? scale : 1.f;
    tb.offset = std::isfinite(offset) ? offset : 0.f;
    tb.minVal = std::isfinite(minVal) ? minVal : 0.f;
    tb.maxVal = std::isfinite(maxVal) ? maxVal : 0.f;
    tb.step = std::isfinite(step) ? step : 0.f;
    tb.prefixLen = clampUtf8PrefixLen(prefix, prefixLen, kMaxTextAffixBytes);
    if (tb.prefixLen > 0u) {
      std::memcpy(tb.prefix, prefix, tb.prefixLen);
    }
    tb.suffixLen = clampUtf8PrefixLen(suffix, suffixLen, kMaxTextAffixBytes);
    if (tb.suffixLen > 0u) {
      std::memcpy(tb.suffix, suffix, tb.suffixLen);
    }
    nodes[valueId].dirty = true;
    return true;
  }

  void unbindTextFormat(int32_t bindingId) noexcept {
    bool changed = false;
    for (int32_t i = 0; i < textBindingCount; ++i) {
      if (textBindings[i].active && textBindings[i].bindingId == bindingId) {
        textBindings[i].active = false;
        changed = true;
      }
    }
    if (changed) compactTextBindings();
  }

  bool hasTextBindingsForTag(int32_t tag) const noexcept {
    if (tag <= 0) return false;
    for (int32_t i = 0; i < textBindingCount; ++i) {
      if (textBindings[i].active && textBindings[i].targetTag == tag) return true;
    }
    return false;
  }

  bool applyKeyboardFrame(float heightDp, float progress) noexcept {
    if (keyboardLinkCount <= 0) return false;
    bool dirty = false;
    for (int32_t i = 0; i < keyboardLinkCount; ++i) {
      const auto &lnk = keyboardLinks[i];
      if (lnk.heightId > 0 && setValueIfLive(lnk.heightId, heightDp)) dirty = true;
      if (lnk.progressId > 0 && setValueIfLive(lnk.progressId, progress)) dirty = true;
    }
    if (dirty) evaluateGraph();
    return dirty;
  }

  bool hasTargetBindings(int32_t tag) const noexcept {
    if (tag <= 0) return false;
    for (int32_t i = 0; i < bindingCount; ++i) {
      if (bindings[i].active && bindings[i].targetTag == tag) return true;
    }
    for (int32_t i = 0; i < trackCount; ++i) {
      if (tracks[i].active && tracks[i].targetTag == tag) return true;
    }
    return hasTextBindingsForTag(tag);
  }

  // Emits all property writes (value bindings + active keyframe/FLIP tracks) for `tag`.
  // Callback signature: `emit(int32_t propCode, bool isColor, float floatVal, int32_t colorArgb)`.
  template <typename EmitFn>
  void forEachTagWrite(int32_t tag, EmitFn &&emit) const {
    for (int32_t bi = 0; bi < bindingCount; ++bi) {
      const auto &b = bindings[bi];
      if (!b.active || b.targetTag != tag) continue;
      if (isColorProp(b.propCode)) {
        emit(b.propCode, true, 0.f, evaluateBindingColor(b));
      } else {
        emit(b.propCode, false, evaluateBindingFloat(b), 0);
      }
    }
    TrackSample ts{};
    evaluateTagTracks(tag, ts);
    if ((ts.writtenMask & kTrackOpacity) != 0) emit(kPropOpacity, false, ts.opacity, 0);
    if ((ts.writtenMask & kTrackTransform) != 0) {
      emit(kPropTx, false, ts.txDp, 0);
      emit(kPropTy, false, ts.tyDp, 0);
      emit(kPropSx, false, ts.sx, 0);
      emit(kPropSy, false, ts.sy, 0);
      emit(kPropRot, false, ts.rotDeg, 0);
    }
    if ((ts.writtenMask & kTrackBg) != 0) emit(kPropBgColor, true, 0.f, ts.bg);
    if ((ts.writtenMask & kTrackRadius) != 0) emit(kPropBorderRadius, false, ts.radiusDp, 0);
    if ((ts.writtenMask & kTrackBorderColor) != 0) emit(kPropBorderColor, true, 0.f, ts.borderColor);
  }

  int32_t collectDirtyTextWrites(DirtyTextWrite *out, int32_t cap) noexcept {
    if (!out || cap <= 0) return 0;
    static constexpr uint8_t kMaxCopyLen = static_cast<uint8_t>(kMaxFormattedTextBytes - 1);
    const int32_t limit = std::min<int32_t>(textBindingCount, kMaxTextBindings);
    int32_t written = 0;
    for (int32_t i = 0; i < limit && written < cap; ++i) {
      TextFormatBinding &tb = textBindings[i];
      if (!tb.active || !hasNodeSlot(tb.valueId)) continue;
      if (!tb.dirty && !nodes[tb.valueId].dirty) continue;
      tb.dirty = false;
      char buf[kMaxFormattedTextBytes]{};
      const uint8_t rawLen = formatMotionNumber(nodes[tb.valueId].value, tb, buf);
      const uint8_t len = rawLen <= kMaxCopyLen ? rawLen : kMaxCopyLen;
      buf[len] = '\0';
      if (tb.hasEmitted && len == tb.lastLen && std::memcmp(buf, tb.lastFormatted, len) == 0) {
        continue;
      }
      const size_t copyBytes = std::min<size_t>(static_cast<size_t>(len) + 1u, static_cast<size_t>(kMaxFormattedTextBytes));
      tb.hasEmitted = true;
      tb.lastLen = len;
      std::memcpy(tb.lastFormatted, buf, copyBytes);
      DirtyTextWrite &w = out[written++];
      w.targetTag = tb.targetTag;
      w.len = len;
      std::memcpy(w.utf8, buf, copyBytes);
    }
    return written;
  }

  int32_t collectTagTextWrites(int32_t tag, DirtyTextWrite *out, int32_t cap) noexcept {
    if (tag <= 0 || !out || cap <= 0) return 0;
    static constexpr uint8_t kMaxCopyLen = static_cast<uint8_t>(kMaxFormattedTextBytes - 1);
    const int32_t limit = std::min<int32_t>(textBindingCount, kMaxTextBindings);
    int32_t written = 0;
    for (int32_t i = 0; i < limit && written < cap; ++i) {
      TextFormatBinding &tb = textBindings[i];
      if (!tb.active || tb.targetTag != tag || !hasNodeSlot(tb.valueId)) continue;
      tb.dirty = false;
      char buf[kMaxFormattedTextBytes]{};
      const uint8_t rawLen = formatMotionNumber(nodes[tb.valueId].value, tb, buf);
      const uint8_t len = rawLen <= kMaxCopyLen ? rawLen : kMaxCopyLen;
      buf[len] = '\0';
      const size_t copyBytes = std::min<size_t>(static_cast<size_t>(len) + 1u, static_cast<size_t>(kMaxFormattedTextBytes));
      tb.hasEmitted = true;
      tb.lastLen = len;
      std::memcpy(tb.lastFormatted, buf, copyBytes);
      DirtyTextWrite &w = out[written++];
      w.targetTag = tb.targetTag;
      w.len = len;
      std::memcpy(w.utf8, buf, copyBytes);
    }
    return written;
  }

  void unbindTag(int32_t targetTag) noexcept {
    bool changed = false;
    for (int32_t i = 0; i < bindingCount; ++i) {
      if (bindings[i].active && bindings[i].targetTag == targetTag) {
        bindings[i].active = false;
        changed = true;
      }
    }
    if (changed) compactBindings();
    bool textChanged = false;
    for (int32_t i = 0; i < textBindingCount; ++i) {
      if (textBindings[i].active && textBindings[i].targetTag == targetTag) {
        textBindings[i].active = false;
        textChanged = true;
      }
    }
    if (textChanged) compactTextBindings();
    for (int32_t i = trackCount - 1; i >= 0; --i) {
      if (tracks[i].targetTag == targetTag) {
        const int32_t tid = tracks[i].trackId;
        const bool wasRunning = !tracks[i].finished;
        removeTrackAt(i);
        if (wasRunning && tid > 0) pushFinish(tid, 1, false, 0.f);
      }
    }
    int32_t fw = 0;
    for (int32_t i = 0; i < flipArmCount; ++i) {
      if (flipArms[i].active && flipArms[i].tag != targetTag) {
        if (fw != i) flipArms[fw] = flipArms[i];
        ++fw;
      }
    }
    flipArmCount = fw;
    for (int32_t i = 0; i < pausedTagCount; ++i) {
      if (pausedTags[i] == targetTag) {
        pausedTags[i] = pausedTags[--pausedTagCount];
        break;
      }
    }
  }

  bool startKeyframeTrack(
      int32_t trackId,
      int32_t targetTag,
      float delayMs,
      float durationMs,
      int32_t fill,
      int32_t easing,
      int32_t trackMask,
      int32_t frames,
      const float *opacities,
      const float *transforms,
      const float *radii,
      const int32_t *bgs,
      const int32_t *borderColors) noexcept {
    if (targetTag <= 0 || frames <= 0 || frames > kMaxTrackFrames) return false;
    const int32_t mask = trackMask & kTrackAll;
    if (mask == 0 || !std::isfinite(delayMs) || delayMs < 0.f || !std::isfinite(durationMs) || durationMs < 0.f) {
      return false;
    }
    // Fail before mutating an existing track.
    int32_t needFloats = 0;
    int32_t needColors = 0;
    if ((mask & kTrackOpacity) != 0) { if (!opacities) return false; needFloats += frames; }
    if ((mask & kTrackTransform) != 0) { if (!transforms) return false; needFloats += frames * kTransformStride; }
    if ((mask & kTrackRadius) != 0) { if (!radii) return false; needFloats += frames; }
    if ((mask & kTrackBg) != 0) { if (!bgs) return false; needColors += frames; }
    if ((mask & kTrackBorderColor) != 0) { if (!borderColors) return false; needColors += frames; }
    int32_t reclaimTracks = 0;
    int32_t reclaimFloats = 0;
    int32_t reclaimColors = 0;
    for (int32_t i = 0; i < trackCount; ++i) {
      if (tracks[i].trackId == trackId) {
        ++reclaimTracks;
        reclaimFloats += tracks[i].floatLen;
        reclaimColors += tracks[i].colorLen;
      }
    }
    if (trackCount - reclaimTracks >= kMaxTracks ||
        trackFloatUsed - reclaimFloats + needFloats > kTrackFloatPoolCap ||
        trackColorUsed - reclaimColors + needColors > kTrackColorPoolCap) {
      ++overflowDrops;
      return false;
    }
    if (static_cast<int32_t>(dirtyTags.size()) < kMaxTracks) dirtyTags.resize(static_cast<size_t>(kMaxTracks), 0);
    if (static_cast<int32_t>(finishes.size()) < kMaxTracks) finishes.resize(static_cast<size_t>(kMaxTracks));
    // Restore dropped track channels (or prior tag if trackId retargeted to a new view).
    int32_t replacedOldMask = 0;
    int32_t replacedOldTag = 0;
    for (int32_t i = trackCount - 1; i >= 0; --i) {
      if (tracks[i].trackId == trackId) {
        replacedOldMask |= tracks[i].trackMask;
        replacedOldTag = tracks[i].targetTag;
        removeTrackAt(i);
      }
    }
    if (replacedOldTag > 0 && replacedOldTag != targetTag) {
      markRestoredTag(replacedOldTag);
      markRemainingTracksDirty(replacedOldTag);
    } else if ((replacedOldMask & ~mask) != 0) {
      markRestoredTag(targetTag);
      markRemainingTracksDirty(targetTag);
    }
    assert(trackCount < kMaxTracks);
    assert(trackFloatUsed + needFloats <= kTrackFloatPoolCap);
    assert(trackColorUsed + needColors <= kTrackColorPoolCap);

    KeyframeTrack &t = tracks[trackCount++];
    t = KeyframeTrack{};
    t.active = true;
    t.finished = false;
    t.dirty = true;
    t.trackId = trackId;
    t.targetTag = targetTag;
    t.fill = fill;
    t.easing = easing;
    t.trackMask = mask;
    t.frames = frames;
    t.delayMs = std::isfinite(delayMs) ? clampf(delayMs, 0.f, 600000.f) : 0.f;
    t.durationMs = std::isfinite(durationMs) ? clampf(durationMs, 0.f, 600000.f) : 0.f;
    t.elapsedMs = 0.f;
    t.floatStart = trackFloatUsed;
    t.floatLen = needFloats;
    t.colorStart = trackColorUsed;
    t.colorLen = needColors;

    int32_t fCur = trackFloatUsed;
    int32_t cCur = trackColorUsed;
    if ((mask & kTrackOpacity) != 0) {
      t.opacityOff = fCur;
      for (int32_t i = 0; i < frames; ++i) {
        trackFloats[fCur + i] = clampf(opacities[i], 0.f, 1.f);
      }
      fCur += frames;
    }
    if ((mask & kTrackTransform) != 0) {
      t.transformOff = fCur;
      for (int32_t i = 0; i < frames; ++i) {
        const int32_t base = i * kTransformStride;
        trackFloats[fCur + base + 0] = std::isfinite(transforms[base + 0]) ? clampf(transforms[base + 0], -1e6f, 1e6f) : 0.f;
        trackFloats[fCur + base + 1] = std::isfinite(transforms[base + 1]) ? clampf(transforms[base + 1], -1e6f, 1e6f) : 0.f;
        trackFloats[fCur + base + 2] = std::isfinite(transforms[base + 2]) ? clampf(transforms[base + 2], -1e4f, 1e4f) : 1.f;
        trackFloats[fCur + base + 3] = std::isfinite(transforms[base + 3]) ? clampf(transforms[base + 3], -1e4f, 1e4f) : 1.f;
        trackFloats[fCur + base + 4] = std::isfinite(transforms[base + 4]) ? clampf(transforms[base + 4], -1e6f, 1e6f) : 0.f;
      }
      fCur += frames * kTransformStride;
    }
    if ((mask & kTrackRadius) != 0) {
      t.radiusOff = fCur;
      for (int32_t i = 0; i < frames; ++i) {
        trackFloats[fCur + i] = std::isfinite(radii[i]) ? clampf(radii[i], 0.f, 1e5f) : 0.f;
      }
      fCur += frames;
    }
    if ((mask & kTrackBg) != 0) {
      t.bgOff = cCur;
      std::memcpy(trackColors + cCur, bgs, static_cast<size_t>(frames) * sizeof(int32_t));
      cCur += frames;
    }
    if ((mask & kTrackBorderColor) != 0) {
      t.borderColorOff = cCur;
      std::memcpy(trackColors + cCur, borderColors, static_cast<size_t>(frames) * sizeof(int32_t));
      cCur += frames;
    }
    trackFloatUsed = fCur;
    trackColorUsed = cCur;

    if (delayMs <= 0.f && durationMs <= 0.f) {
      t.finished = true;
      if (fillHasForwards(fill)) {
        t.dirty = true;
      } else {
        removeTrackAt(trackCount - 1);
        markRestoredTag(targetTag);
      }
      if (trackId > 0) pushFinish(trackId, 1, true, 1.f);
    } else {
      ++activeTrackCount;
    }
    return true;
  }

  bool cancelKeyframeTrack(int32_t trackId, int32_t targetTag = 0) noexcept {
    bool removedAny = false;
    for (int32_t i = trackCount - 1; i >= 0; --i) {
      if (tracks[i].trackId == trackId && (targetTag <= 0 || tracks[i].targetTag == targetTag)) {
        const int32_t tag = tracks[i].targetTag;
        const bool wasRunning = !tracks[i].finished;
        removeTrackAt(i);
        removedAny = true;
        if (wasRunning && trackId > 0) pushFinish(trackId, 1, false, 0.f);
        // Mutant M23 omits restoring base props when cancelling a FILL_FORWARDS / active track.
        if (dstMutant != 23) {
          markRestoredTag(tag);
          markRemainingTracksDirty(tag);
        }
      }
    }
    return removedAny;
  }

  bool armFlip(int32_t tag, float durationMs, int32_t easing) noexcept {
    if (tag <= 0) return false;
    if (!std::isfinite(durationMs) || durationMs <= 0.f) {
      int32_t fw = 0;
      for (int32_t i = 0; i < flipArmCount; ++i) {
        if (flipArms[i].active && flipArms[i].tag != tag) {
          if (fw != i) flipArms[fw] = flipArms[i];
          ++fw;
        }
      }
      flipArmCount = fw;
      return true;
    }
    for (int32_t i = 0; i < flipArmCount; ++i) {
      if (flipArms[i].active && flipArms[i].tag == tag) {
        flipArms[i].durationMs = durationMs;
        flipArms[i].easing = easing;
        return true;
      }
    }
    if (flipArmCount >= kMaxFlipArms) return false;
    FlipArm &arm = flipArms[flipArmCount++];
    arm.active = true;
    arm.tag = tag;
    arm.durationMs = durationMs;
    arm.easing = easing;
    arm.activeTrackId = 0;
    return true;
  }

  bool onLayoutChanged(
      int32_t tag,
      float oldL,
      float oldT,
      float oldW,
      float oldH,
      float newL,
      float newT,
      float newW,
      float newH,
      float curTxPx,
      float curTyPx,
      float curSx,
      float curSy,
      float scale) noexcept {
    FlipArm *arm = nullptr;
    for (int32_t i = 0; i < flipArmCount; ++i) {
      if (flipArms[i].active && flipArms[i].tag == tag) {
        arm = &flipArms[i];
        break;
      }
    }
    if (!arm) return false;
    float start5[kTransformStride]{};
    if (!computeFlipStart(oldL, oldT, oldW, oldH, newL, newT, newW, newH, curTxPx, curTyPx, curSx, curSy, scale, start5)) {
      return false;
    }
    if (arm->activeTrackId != 0) {
      cancelKeyframeTrack(arm->activeTrackId, tag);
      arm->activeTrackId = 0;
    }
    const int32_t flipId = nextInternalFlipId--;
    if (nextInternalFlipId > -1) nextInternalFlipId = -1;
    const float frames10[10] = {
        start5[0], start5[1], start5[2], start5[3], start5[4],
        0.f, 0.f, 1.f, 1.f, 0.f,
    };
    const bool ok = startKeyframeTrack(
        flipId, tag, 0.f, std::max(1.f, arm->durationMs), kFillNone, arm->easing,
        kTrackTransform, 2, nullptr, frames10, nullptr, nullptr, nullptr);
    if (ok) arm->activeTrackId = flipId;
    return ok;
  }

  void evaluateTagTracks(int32_t targetTag, TrackSample &out) const noexcept {
    out = TrackSample{};
    for (int32_t i = 0; i < trackCount; ++i) {
      const KeyframeTrack &t = tracks[i];
      if (!t.active || t.targetTag != targetTag) continue;
      sampleTrackInto(t, out);
    }
  }

  int32_t collectRestoredTags() noexcept {
    const int32_t n = restoredTagCount;
    restoredTagCount = 0;
    return n;
  }

  /** Zero-allocation binary batch decoder shared verbatim across Android & iOS. */
  BatchEffects applyBatch(
      const int32_t *ints,
      uint32_t iLen,
      const float *floats,
      uint32_t fLen,
      float lastKbHeightDp = 0.f,
      float lastKbProgress = 0.f) noexcept {
    BatchEffects fx{};
    if (pendingRemovedScrollCount > 0) {
      for (int32_t i = 0; i < pendingRemovedScrollCount && fx.removedScrollValueCount < kMaxScrollLinks; ++i) {
        fx.removedScrollValues[fx.removedScrollValueCount++] = pendingRemovedScrollValues[i];
      }
      pendingRemovedScrollCount = 0;
    }
    if (pendingKeyboardLinksChanged) {
      fx.keyboardLinksChanged = true;
      pendingKeyboardLinksChanged = false;
    }
    if (!ints || iLen == 0u) return fx;
    uint32_t ii = 0u;
    uint32_t fi = 0u;
    while (ii < iLen) {
      const int32_t cmd = ints[ii++];
      switch (cmd) {
        case kCmdCreateValue: {
          if (ii + 1u > iLen || !floats || fi + 1u > fLen) return fx;
          const int32_t id = ints[ii++];
          const float initVal = floats[fi++];
          if (createValue(id, initVal)) fx.needsEval = true;
          break;
        }
        case kCmdSetValue: {
          if (ii + 1u > iLen || !floats || fi + 1u > fLen) return fx;
          const int32_t id = ints[ii++];
          const float v = floats[fi++];
          if (setValue(id, v)) fx.needsEval = true;
          break;
        }
        case kCmdTiming: {
          if (ii + 4u > iLen || !floats || fi + 6u > fLen) return fx;
          const int32_t id = ints[ii++];
          const int32_t seq = ints[ii++];
          const int32_t easing = ints[ii++];
          const float delayMs = static_cast<float>(ints[ii++]);
          const float toVal = floats[fi++];
          const float durMs = floats[fi++];
          const float bx1 = floats[fi++], by1 = floats[fi++], bx2 = floats[fi++], by2 = floats[fi++];
          if (startTiming(id, seq, toVal, durMs, easing, delayMs, bx1, by1, bx2, by2)) fx.needsEval = true;
          break;
        }
        case kCmdSpring: {
          if (ii + 3u > iLen || !floats || fi + 7u > fLen) return fx;
          const int32_t id = ints[ii++];
          const int32_t seq = ints[ii++];
          const bool clamp = ints[ii++] != 0;
          const float toVal = floats[fi++], stiff = floats[fi++], damp = floats[fi++], mass = floats[fi++];
          const float vel = floats[fi++], rDisp = floats[fi++], rSpeed = floats[fi++];
          if (startSpring(id, seq, toVal, stiff, damp, mass, vel, clamp, rDisp, rSpeed)) fx.needsEval = true;
          break;
        }
        case kCmdDecay: {
          if (ii + 2u > iLen || !floats || fi + 4u > fLen) return fx;
          const int32_t id = ints[ii++];
          const int32_t seq = ints[ii++];
          const float vel = floats[fi++], decel = floats[fi++], cMin = floats[fi++], cMax = floats[fi++];
          if (startDecay(id, seq, vel, decel, cMin, cMax)) fx.needsEval = true;
          break;
        }
        case kCmdSequenceStep: {
          if (ii + 5u > iLen || !floats || fi + 7u > fLen) return fx;
          const int32_t id = ints[ii++];
          const int32_t seq = ints[ii++];
          const int32_t animKind = ints[ii++];
          const int32_t easingOrClamp = ints[ii++];
          const float delayMs = static_cast<float>(ints[ii++]);
          const float toVal = floats[fi++];
          const float p0 = floats[fi++], p1 = floats[fi++], p2 = floats[fi++], p3 = floats[fi++], p4 = floats[fi++];
          ++fi;  // p5 reserved
          if (animKind == kAnimTiming) {
            enqueueSequenceTiming(id, seq, toVal, p0, easingOrClamp, delayMs, p1, p2, p3, p4);
          } else if (animKind == kAnimSpring) {
            enqueueSequenceSpring(id, seq, toVal, p0, p1, p2, easingOrClamp != 0, p3, p4);
          }
          fx.needsEval = true;
          break;
        }
        case kCmdCancel: {
          if (ii + 1u > iLen) return fx;
          cancel(ints[ii++]);
          break;
        }
        case kCmdReleaseNode: {
          if (ii + 1u > iLen) return fx;
          const int32_t id = ints[ii++];
          // Strip any same-batch BindScroll for `id` so hosts never attach a link for a released node.
          int32_t aw = 0;
          for (int32_t a = 0; a < fx.addedScrollCount; ++a) {
            if (fx.addedScrollLinks[a].valueId != id) {
              fx.addedScrollLinks[aw++] = fx.addedScrollLinks[a];
            }
          }
          fx.addedScrollCount = aw;
          releaseNode(id);
          if (pendingRemovedScrollCount > 0) {
            for (int32_t r = 0; r < pendingRemovedScrollCount && fx.removedScrollValueCount < kMaxScrollLinks; ++r) {
              fx.removedScrollValues[fx.removedScrollValueCount++] = pendingRemovedScrollValues[r];
            }
            pendingRemovedScrollCount = 0;
          }
          if (pendingKeyboardLinksChanged) {
            fx.keyboardLinksChanged = true;
            pendingKeyboardLinksChanged = false;
          }
          break;
        }
        case kCmdDerive: {
          if (ii + 6u > iLen || !floats || fi + 2u > fLen) return fx;
          const int32_t outId = ints[ii++], op = ints[ii++], aId = ints[ii++], bId = ints[ii++];
          const int32_t rawSc = ints[ii++];
          const int32_t sc = rawSc < 0 ? 0 : (rawSc > kMaxStops ? kMaxStops : rawSc);
          const int32_t extrap = ints[ii++];
          const float p0 = floats[fi++], p1 = floats[fi++];
          if (fi + static_cast<uint32_t>(sc * 2) > fLen) return fx;
          const float *ins = sc > 0 ? (floats + fi) : nullptr;
          fi += static_cast<uint32_t>(sc);
          const float *outs = sc > 0 ? (floats + fi) : nullptr;
          fi += static_cast<uint32_t>(sc);
          if (defineDerived(outId, op, aId, bId, p0, p1, sc, extrap, ins, outs)) fx.needsEval = true;
          break;
        }
        case kCmdBindProp: {
          if (ii + 6u > iLen) return fx;
          const int32_t bid = ints[ii++], targetTag = ints[ii++], propCode = ints[ii++], valueId = ints[ii++];
          const int32_t rawSc = ints[ii++];
          const int32_t sc = rawSc < 0 ? 0 : (rawSc > kMaxStops ? kMaxStops : rawSc);
          const int32_t extrap = ints[ii++];
          const float *ins = nullptr;
          const float *outs = nullptr;
          const int32_t *cols = nullptr;
          if (sc > 0) {
            if (isColorProp(propCode)) {
              if (!floats || fi + static_cast<uint32_t>(sc) > fLen || ii + static_cast<uint32_t>(sc) > iLen) return fx;
              ins = floats + fi; fi += static_cast<uint32_t>(sc);
              cols = ints + ii; ii += static_cast<uint32_t>(sc);
            } else {
              if (!floats || fi + static_cast<uint32_t>(sc * 2) > fLen) return fx;
              ins = floats + fi; fi += static_cast<uint32_t>(sc);
              outs = floats + fi; fi += static_cast<uint32_t>(sc);
            }
          }
          if (bindProp(bid, targetTag, propCode, valueId, sc, extrap, ins, outs, cols)) fx.needsEval = true;
          break;
        }
        case kCmdUnbindProp: {
          if (ii + 1u > iLen) return fx;
          unbindProp(ints[ii++]);
          break;
        }
        case kCmdUnbindPropRestore: {
          if (ii + 1u > iLen) return fx;
          const int32_t tag = unbindProp(ints[ii++]);
          if (tag > 0) {
            bool seen = false;
            for (int32_t u = 0; u < fx.unboundTagCount; ++u) {
              if (fx.unboundTags[u] == tag) { seen = true; break; }
            }
            if (!seen && fx.unboundTagCount < 64) fx.unboundTags[fx.unboundTagCount++] = tag;
            if (markRemainingTracksDirty(tag)) fx.needsEval = true;
          }
          break;
        }
        case kCmdUnbindTag: {
          if (ii + 1u > iLen) return fx;
          const int32_t tag = ints[ii++];
          unbindTag(tag);
          bool seen = false;
          for (int32_t u = 0; u < fx.unboundTagCount; ++u) {
            if (fx.unboundTags[u] == tag) { seen = true; break; }
          }
          if (!seen && fx.unboundTagCount < 64) fx.unboundTags[fx.unboundTagCount++] = tag;
          break;
        }
        case kCmdBindScroll: {
          if (ii + 4u > iLen || !floats || fi + 1u > fLen) return fx;
          ScrollLink lnk{};
          lnk.scrollTag = ints[ii++];
          lnk.valueId = ints[ii++];
          lnk.axis = ints[ii++];
          lnk.clamp = ints[ii++] != 0;
          lnk.maxDp = std::isfinite(floats[fi]) ? floats[fi] : 0.f;
          ++fi;
          if (ensureNodeCapacity(lnk.valueId)) scrollBound[lnk.valueId] = 1u;
          if (fx.addedScrollCount < kMaxScrollLinks) fx.addedScrollLinks[fx.addedScrollCount++] = lnk;
          fx.needsEval = true;
          break;
        }
        case kCmdBindKeyboard: {
          if (ii + 2u > iLen) return fx;
          const int32_t hId = ints[ii++];
          const int32_t pId = ints[ii++];
          int32_t kw = 0;
          for (int32_t i = 0; i < keyboardLinkCount; ++i) {
            if (!(keyboardLinks[i].heightId == hId && keyboardLinks[i].progressId == pId)) {
              keyboardLinks[kw++] = keyboardLinks[i];
            }
          }
          keyboardLinkCount = kw;
          if ((hId > 0 || pId > 0) && keyboardLinkCount < kMaxKeyboardLinks) {
            keyboardLinks[keyboardLinkCount++] = {hId, pId};
            if (hId > 0) setValue(hId, lastKbHeightDp);
            if (pId > 0) setValue(pId, lastKbProgress);
            fx.keyboardLinksChanged = true;
            fx.needsEval = true;
          }
          break;
        }
        case kCmdUnbindKeyboard: {
          if (ii + 2u > iLen) return fx;
          const int32_t hId = ints[ii++];
          const int32_t pId = ints[ii++];
          int32_t kw = 0;
          for (int32_t i = 0; i < keyboardLinkCount; ++i) {
            if (!(keyboardLinks[i].heightId == hId && keyboardLinks[i].progressId == pId)) {
              keyboardLinks[kw++] = keyboardLinks[i];
            }
          }
          if (kw != keyboardLinkCount) {
            keyboardLinkCount = kw;
            fx.keyboardLinksChanged = true;
          }
          break;
        }
        case kCmdSetNodeOwner: {
          if (ii + 2u > iLen) return fx;
          const int32_t id = ints[ii++];
          const int32_t ownerTag = ints[ii++];
          setNodeOwner(id, ownerTag);
          break;
        }
        case kCmdKeyframeTrack: {
          if (ii + 7u > iLen || !floats || fi + 1u > fLen) return fx;
          const int32_t tid = ints[ii++];
          const int32_t targetTag = ints[ii++];
          const int32_t fill = ints[ii++];
          const int32_t easing = ints[ii++];
          const int32_t mask = ints[ii++];
          const int32_t frames = ints[ii++];
          const float delayMs = static_cast<float>(ints[ii++]);
          const float durationMs = floats[fi++];
          if (frames <= 0 || frames > kMaxTrackFrames) return fx;
          const float *opPtr = nullptr;
          const float *txPtr = nullptr;
          const float *radPtr = nullptr;
          const int32_t *bgPtr = nullptr;
          const int32_t *bcPtr = nullptr;
          if ((mask & kTrackOpacity) != 0) {
            if (fi + static_cast<uint32_t>(frames) > fLen) return fx;
            opPtr = floats + fi;
            fi += static_cast<uint32_t>(frames);
          }
          if ((mask & kTrackTransform) != 0) {
            const uint32_t need = static_cast<uint32_t>(frames * kTransformStride);
            if (fi + need > fLen) return fx;
            txPtr = floats + fi;
            fi += need;
          }
          if ((mask & kTrackRadius) != 0) {
            if (fi + static_cast<uint32_t>(frames) > fLen) return fx;
            radPtr = floats + fi;
            fi += static_cast<uint32_t>(frames);
          }
          if ((mask & kTrackBg) != 0) {
            if (ii + static_cast<uint32_t>(frames) > iLen) return fx;
            bgPtr = ints + ii;
            ii += static_cast<uint32_t>(frames);
          }
          if ((mask & kTrackBorderColor) != 0) {
            if (ii + static_cast<uint32_t>(frames) > iLen) return fx;
            bcPtr = ints + ii;
            ii += static_cast<uint32_t>(frames);
          }
          if (startKeyframeTrack(tid, targetTag, delayMs, durationMs, fill, easing, mask, frames, opPtr, txPtr, radPtr, bgPtr, bcPtr)) {
            fx.needsEval = true;
          }
          break;
        }
        case kCmdCancelTrack: {
          if (ii + 2u > iLen) return fx;
          const int32_t tid = ints[ii++];
          const int32_t targetTag = ints[ii++];
          if (cancelKeyframeTrack(tid, targetTag)) fx.needsEval = true;
          break;
        }
        case kCmdArmFlip: {
          if (ii + 2u > iLen || !floats || fi + 1u > fLen) return fx;
          const int32_t targetTag = ints[ii++];
          const int32_t easing = ints[ii++];
          const float durMs = floats[fi++];
          armFlip(targetTag, durMs, easing);
          break;
        }
        case kCmdBindTextFormat: {
          if (ii + 8u > iLen || !floats || fi + 5u > fLen) return fx;
          const int32_t bid = ints[ii++];
          const int32_t targetTag = ints[ii++];
          const int32_t valueId = ints[ii++];
          const uint8_t dec = static_cast<uint8_t>(std::max<int32_t>(0, ints[ii++]));
          const uint8_t flags = static_cast<uint8_t>(ints[ii++] & 0xFF);
          const uint32_t groupCh = static_cast<uint32_t>(std::max<int32_t>(0, ints[ii++]));
          const uint32_t decCh = static_cast<uint32_t>(std::max<int32_t>(0, ints[ii++]));
          const int32_t rawPreLen = ints[ii++];
          const uint32_t preLen = rawPreLen > 0 ? static_cast<uint32_t>(rawPreLen) : 0u;
          const uint32_t preWords = (preLen + 3u) / 4u;
          if (preLen > static_cast<uint32_t>(kMaxTextAffixBytes) || ii + preWords + 1u > iLen) return fx;
          char preBuf[kMaxTextAffixBytes]{};
          for (uint32_t w = 0u; w < preWords; ++w) {
            const uint32_t word = static_cast<uint32_t>(ints[ii++]);
            for (uint32_t b = 0u; b < 4u && (w * 4u + b) < preLen; ++b) {
              preBuf[w * 4u + b] = static_cast<char>((word >> (b * 8u)) & 0xFFu);
            }
          }
          const int32_t rawSufLen = ints[ii++];
          const uint32_t sufLen = rawSufLen > 0 ? static_cast<uint32_t>(rawSufLen) : 0u;
          const uint32_t sufWords = (sufLen + 3u) / 4u;
          if (sufLen > static_cast<uint32_t>(kMaxTextAffixBytes) || ii + sufWords > iLen) return fx;
          char sufBuf[kMaxTextAffixBytes]{};
          for (uint32_t w = 0u; w < sufWords; ++w) {
            const uint32_t word = static_cast<uint32_t>(ints[ii++]);
            for (uint32_t b = 0u; b < 4u && (w * 4u + b) < sufLen; ++b) {
              sufBuf[w * 4u + b] = static_cast<char>((word >> (b * 8u)) & 0xFFu);
            }
          }
          const float scale = floats[fi++];
          const float offset = floats[fi++];
          const float minVal = floats[fi++];
          const float maxVal = floats[fi++];
          const float step = floats[fi++];
          if (bindTextFormat(
                  bid, targetTag, valueId, dec, flags, groupCh, decCh,
                  scale, offset, minVal, maxVal, step,
                  preBuf, static_cast<uint8_t>(preLen),
                  sufBuf, static_cast<uint8_t>(sufLen))) {
            fx.needsEval = true;
          }
          break;
        }
        case kCmdUnbindTextFormat: {
          if (ii + 1u > iLen) return fx;
          unbindTextFormat(ints[ii++]);
          break;
        }
        case kCmdSetTagVisibility: {
          if (ii + 2u > iLen) return fx;
          const int32_t tag = ints[ii++];
          const int32_t vis = ints[ii++];
          (void)setTagVisibility(tag, static_cast<uint8_t>(vis < 0 ? 0 : (vis > 3 ? 3 : vis)));
          break;
        }
        default:
          return fx;
      }
    }
    return fx;
  }

  bool step(float dtSecRaw) noexcept {
    const auto tStepStart = std::chrono::steady_clock::now();
    // Mutant #35 bypasses NaN/Inf clamping on dtSecRaw to prove hostile-float UBSan fuzzer catches unguarded ingress.
    const float dtSec = (dstMutant == 35) ? dtSecRaw : clampf(dtSecRaw, 0.f, 0.05f);
    const float dtMs = dtSec * 1000.f;
    bool anyMoved = false;
    int32_t remaining = 0;
    uint32_t pausedNow = 0u;
    buildPausedNodeSummary();
    for (int32_t id = 1; id <= highWaterNodeId; ++id) {
      Node &n = nodes[id];
      if (n.kind != kKindValue || n.animKind == kAnimNone) continue;
      if (isNodePausedSummary(id)) {
        ++pausedNow;
        ++remaining;
        continue;
      }
      const bool settled = advanceNode(n, dtSec, dtMs);
      n.dirty = true;
      anyMoved = true;
      if (settled) {
        const int32_t doneSeq = n.animSeq;
        const float doneVal = n.value;
        if (n.seqCount > 0) {
          popNextSequenceStep(n);
          ++remaining;
        } else {
          n.animKind = kAnimNone;
          n.animSeq = 0;
          pushFinish(id, doneSeq, true, doneVal);
        }
      } else {
        ++remaining;
      }
    }
    activeAnimCount = remaining;

    int32_t tracksRemaining = 0;
    for (int32_t i = trackCount - 1; i >= 0; --i) {
      KeyframeTrack &t = tracks[i];
      if (!t.active || t.finished) continue;
      if (isTagPaused(t.targetTag)) {
        ++pausedNow;
        ++tracksRemaining;
        continue;
      }
      t.elapsedMs += dtMs;
      t.dirty = true;
      anyMoved = true;
      const float total = t.delayMs + t.durationMs;
      if (t.elapsedMs >= total) {
        const int32_t tid = t.trackId;
        const int32_t tag = t.targetTag;
        if (fillHasForwards(t.fill)) {
          t.finished = true;
          t.elapsedMs = total;
          if (tid > 0) pushFinish(tid, 1, true, 1.f);
        } else {
          removeTrackAt(i);
          markRestoredTag(tag);
          markRemainingTracksDirty(tag);
          if (tid > 0) pushFinish(tid, 1, true, 1.f);
        }
      } else {
        ++tracksRemaining;
      }
    }
    activeTrackCount = tracksRemaining;
    occludedPausedAnims = pausedNow;

    evaluateGraph();
    lastStepUs = static_cast<uint32_t>(
        std::chrono::duration_cast<std::chrono::microseconds>(
            std::chrono::steady_clock::now() - tStepStart)
            .count());
    if (lastStepUs > maxStepUs) maxStepUs = lastStepUs;
    return anyMoved;
  }

  void evaluateGraph() noexcept {
    auto evalPurePasses = [&]() noexcept {
      for (int32_t pass = 0; pass < kMaxEvalPasses; ++pass) {
        bool changed = false;
        for (int32_t id = 1; id <= highWaterNodeId; ++id) {
          Node &n = nodes[id];
          if (n.kind != kKindDerived || n.op == kOpScrollHide || n.op == kOpScrollThreshold) continue;
          const float a = hasNodeSlot(n.parentA) ? nodes[n.parentA].value : 0.f;
          const float b = hasNodeSlot(n.parentB) ? nodes[n.parentB].value : 0.f;
          float nextVal = 0.f;
          switch (n.op) {
            case kOpInterp: nextVal = interpolateFloat(a, n.inputs, n.outputs, n.stopCount, n.extrap); break;
            case kOpAdd: nextVal = a + b; break;
            case kOpSub: nextVal = a - b; break;
            case kOpMul: nextVal = a * b; break;
            case kOpDiv: nextVal = std::fabs(b) > 1e-6f ? (a / b) : 0.f; break;
            case kOpMin: nextVal = std::min(a, b); break;
            case kOpMax: nextVal = std::max(a, b); break;
            case kOpClamp: nextVal = clampf(a, std::min(n.p0, n.p1), std::max(n.p0, n.p1)); break;
            case kOpAffine: nextVal = a * n.p0 + n.p1; break;
            case kOpStep: nextVal = a >= n.p0 ? n.p1 : 0.f; break;
            case kOpAbs: nextVal = std::fabs(a); break;
            case kOpScrollSticky: nextVal = evalScrollSticky(a, n.p0, n.p1); break;
            default: break;
          }
          const float safe = std::isfinite(nextVal) ? nextVal : 0.f;
          if (safe != n.value) {
            n.value = safe;
            n.dirty = true;
            changed = true;
          }
        }
        if (!changed) break;
      }
    };

    // Converge all pure derived ops first so stateful scroll ops see final inputs and never fire bogus crossings.
    evalPurePasses();

    bool statefulChanged = false;
    for (int32_t id = 1; id <= highWaterNodeId; ++id) {
      Node &n = nodes[id];
      if (n.kind != kKindDerived || (n.op != kOpScrollHide && n.op != kOpScrollThreshold)) continue;
      const float a = hasNodeSlot(n.parentA) ? nodes[n.parentA].value : 0.f;
      float nextVal = 0.f;
      if (n.op == kOpScrollHide) {
        const float h = (n.p0 > 0.f && std::isfinite(n.p0)) ? n.p0 : 0.f;
        const float thresh = (n.p1 > 0.f && std::isfinite(n.p1)) ? n.p1 : 0.f;
        const bool hideUp = n.extrap != 0;
        if (h == 0.f || std::isnan(a)) {
          nextVal = 0.f;
        } else if (!n.scrollOpInit) {
          n.scrollOpInit = true;
          n.hideLastScroll = a;
          n.hideOffset = 0.f;
          n.hideDir = 0;
          n.hidePendingReverse = 0.f;
          nextVal = 0.f;
        } else if (a <= 0.f) {
          n.hideLastScroll = a;
          n.hideOffset = 0.f;
          n.hideDir = -1;
          n.hidePendingReverse = 0.f;
          nextVal = 0.f;
        } else {
          const float delta = a - n.hideLastScroll;
          n.hideLastScroll = a;
          if (delta != 0.f) {
            const int32_t stepDir = delta > 0.f ? 1 : -1;
            if (thresh <= 0.f || n.hideDir == 0 || n.hideDir == stepDir) {
              n.hideDir = stepDir;
              n.hidePendingReverse = 0.f;
              n.hideOffset = clampf(n.hideOffset + delta, 0.f, h);
            } else {
              n.hidePendingReverse += std::fabs(delta);
              if (n.hidePendingReverse >= thresh) {
                const float overshoot = n.hidePendingReverse - thresh;
                n.hideDir = stepDir;
                n.hidePendingReverse = 0.f;
                n.hideOffset = clampf(n.hideOffset + static_cast<float>(stepDir) * overshoot, 0.f, h);
              }
            }
          }
          nextVal = hideUp ? -n.hideOffset : n.hideOffset;
        }
      } else {
        if (!std::isnan(a) && !std::isnan(n.p0)) {
          const float hyst = (n.p1 > 0.f && std::isfinite(n.p1)) ? n.p1 : 0.f;
          int32_t crossing = 0;
          if (!n.scrollOpInit) {
            n.scrollOpInit = true;
            n.hideLastScroll = a;
            n.threshAbove = (a >= n.p0);
            if (n.threshAbove) crossing = 1;
          } else if (a != n.hideLastScroll) {
            n.hideLastScroll = a;
            if (!n.threshAbove && a >= n.p0) {
              n.threshAbove = true;
              crossing = 1;
            } else if (n.threshAbove) {
              // Mutant M24 inverts the hysteresis band (`+ hyst` instead of `- hyst`) so threshold chatters.
              const float fallLimit = (dstMutant == 24) ? (n.p0 + hyst) : (n.p0 - hyst);
              if (a < fallLimit) {
                n.threshAbove = false;
                crossing = -1;
              }
            }
          }
          if (crossing != 0) {
            pushFinish(id, kThresholdFinishSeq, crossing > 0, a);
          }
        }
        nextVal = n.threshAbove ? 1.f : 0.f;
      }
      const float safe = std::isfinite(nextVal) ? nextVal : 0.f;
      if (safe != n.value) {
        n.value = safe;
        n.dirty = true;
        statefulChanged = true;
      }
    }
    if (statefulChanged) evalPurePasses();
  }

  int32_t collectDirtyTags() noexcept {
    dirtyTagCount = 0;
    const int32_t neededDirty = bindingCount + trackCount;
    if (neededDirty > static_cast<int32_t>(dirtyTags.size())) {
      dirtyTags.resize(static_cast<size_t>(std::min<int32_t>(neededDirty, kMaxBindings + kMaxTracks)), 0);
    }
    const int32_t dirtyCap = static_cast<int32_t>(dirtyTags.size());
    auto pushDirty = [&](int32_t tag) noexcept {
      for (int32_t k = 0; k < dirtyTagCount; ++k) {
        if (dirtyTags[k] == tag) return;
      }
      if (dirtyTagCount < dirtyCap) dirtyTags[dirtyTagCount++] = tag;
    };
    for (int32_t i = 0; i < bindingCount; ++i) {
      const PropBinding &b = bindings[i];
      if (!b.active || !hasNodeSlot(b.valueId) || !nodes[b.valueId].dirty) continue;
      if (isLayoutProp(b.propCode)) ++layoutPropWrites;
      pushDirty(b.targetTag);
    }
    for (int32_t i = 0; i < trackCount; ++i) {
      if (tracks[i].active && tracks[i].dirty) {
        pushDirty(tracks[i].targetTag);
        tracks[i].dirty = false;
      }
    }
    for (int32_t i = 0; i < textBindingCount; ++i) {
      if (textBindings[i].active && hasNodeSlot(textBindings[i].valueId) && nodes[textBindings[i].valueId].dirty) {
        textBindings[i].dirty = true;
      }
    }
    for (int32_t id = 1; id <= highWaterNodeId; ++id) nodes[id].dirty = false;
    return dirtyTagCount;
  }

  float evaluateBindingFloat(const PropBinding &b) const noexcept {
    const float v = readValue(b.valueId);
    return b.stopCount > 0 ? interpolateFloat(v, b.inputs, b.outputs, b.stopCount, b.extrap) : v;
  }

  int32_t evaluateBindingColor(const PropBinding &b) const noexcept {
    const float v = readValue(b.valueId);
    return b.stopCount > 0 ? interpolateColor(v, b.inputs, b.colors, b.stopCount) : 0;
  }

  void clear() noexcept {
    for (int32_t id = 1; id <= highWaterNodeId; ++id) {
      nodes[id].reset();
      scrollBound[id] = 0u;
    }
    for (int32_t i = 0; i < bindingCount; ++i) bindings[i].active = false;
    for (int32_t i = 0; i < textBindingCount; ++i) textBindings[i].active = false;
    for (int32_t i = 0; i < trackCount; ++i) tracks[i].active = false;
    for (int32_t i = 0; i < flipArmCount; ++i) flipArms[i].active = false;
    highWaterNodeId = 0;
    pausedTagCount = 0;
    bindingCount = 0;
    textBindingCount = 0;
    trackCount = 0;
    trackFloatUsed = 0;
    trackColorUsed = 0;
    flipArmCount = 0;
    activeAnimCount = 0;
    activeTrackCount = 0;
    finishCount = 0;
    dirtyTagCount = 0;
    restoredTagCount = 0;
    keyboardLinkCount = 0;
    pendingRemovedScrollCount = 0;
    pendingKeyboardLinksChanged = false;
    liveNodesCount = 0u;
    nodesPeak = 0u;
    bindingsPeak = 0u;
    layoutPropWrites = 0u;
    overflowDrops = 0u;
    occludedPausedAnims = 0u;
    lastStepUs = 0u;
    maxStepUs = 0u;
  }

  void assertInvariants() const {
    assert(highWaterNodeId >= 0 && highWaterNodeId <= static_cast<int32_t>(nodes.size()));
    assert(bindingCount >= 0 && bindingCount <= static_cast<int32_t>(bindings.size()));
    assert(textBindingCount >= 0 && textBindingCount <= kMaxTextBindings);
    assert(trackCount >= 0 && trackCount <= kMaxTracks);
    assert(trackFloatUsed >= 0 && trackFloatUsed <= kTrackFloatPoolCap);
    assert(trackColorUsed >= 0 && trackColorUsed <= kTrackColorPoolCap);
    assert(flipArmCount >= 0 && flipArmCount <= kMaxFlipArms);
    assert(pausedTagCount >= 0 && pausedTagCount <= kMaxOccludedTags);
    assert(activeAnimCount >= 0 && activeTrackCount >= 0);
  }

  uint64_t stateDigest64() const noexcept {
    uint64_t h = 0xcbf29ce484222325ULL;
    auto mix = [&](uint64_t v) noexcept { h ^= v; h *= 0x100000001b3ULL; };
    auto fbits = [](float f) noexcept -> uint32_t {
      uint32_t b = 0u;
      const float norm = (f == 0.f) ? 0.f : f;
      std::memcpy(&b, &norm, 4);
      return b;
    };
    mix((static_cast<uint64_t>(activeAnimCount) << 32) | static_cast<uint32_t>(activeTrackCount));
    mix((static_cast<uint64_t>(bindingCount) << 32) | static_cast<uint32_t>(textBindingCount));
    mix((static_cast<uint64_t>(trackCount) << 32) | static_cast<uint32_t>(flipArmCount));
    mix((static_cast<uint64_t>(pausedTagCount) << 32) | static_cast<uint32_t>(keyboardLinkCount));
    mix((static_cast<uint64_t>(overflowDrops) << 32) | layoutPropWrites);
    mix(occludedPausedAnims);
    for (int32_t id = 1; id <= highWaterNodeId; ++id) {
      const Node &n = nodes[id];
      if (n.kind == kKindFree) continue;
      mix((static_cast<uint64_t>(id) << 32) | fbits(n.value));
      mix((static_cast<uint64_t>(fbits(n.velocity)) << 32) | fbits(n.toValue));
      mix((static_cast<uint64_t>(n.kind) << 24) | (static_cast<uint64_t>(n.animKind) << 16) |
          (static_cast<uint64_t>(n.seqCount) << 8) | scrollBound[id]);
    }
    for (int32_t i = 0; i < bindingCount; ++i) {
      const PropBinding &b = bindings[i];
      if (!b.active) continue;
      mix((static_cast<uint64_t>(static_cast<uint32_t>(b.targetTag)) << 32) |
          (static_cast<uint32_t>(b.valueId) << 8) | static_cast<uint32_t>(b.propCode & 0xFF));
    }
    for (int32_t i = 0; i < textBindingCount; ++i) {
      const TextFormatBinding &tb = textBindings[i];
      if (!tb.active) continue;
      mix((static_cast<uint64_t>(static_cast<uint32_t>(tb.targetTag)) << 32) |
          (static_cast<uint32_t>(tb.valueId) << 8) | tb.lastLen);
    }
    for (int32_t i = 0; i < trackCount; ++i) {
      const KeyframeTrack &t = tracks[i];
      if (!t.active) continue;
      mix((static_cast<uint64_t>(static_cast<uint32_t>(t.targetTag)) << 32) | fbits(t.elapsedMs));
      mix((static_cast<uint64_t>(static_cast<uint32_t>(t.trackMask)) << 8) | (t.finished ? 1u : 0u));
    }
    for (int32_t i = 0; i < pausedTagCount; ++i) {
      mix(static_cast<uint64_t>(static_cast<uint32_t>(pausedTags[i])));
    }
    return h;
  }

 private:
  void markRestoredTag(int32_t tag) noexcept {
    if (tag <= 0) return;
    for (int32_t i = 0; i < restoredTagCount; ++i) {
      if (restoredTags[i] == tag) return;
    }
    if (restoredTagCount < kMaxTracks) restoredTags[restoredTagCount++] = tag;
  }

  bool markRemainingTracksDirty(int32_t tag) noexcept {
    if (tag <= 0) return false;
    bool hasSurviving = false;
    for (int32_t i = 0; i < trackCount; ++i) {
      if (tracks[i].active && tracks[i].targetTag == tag) {
        tracks[i].dirty = true;
        hasSurviving = true;
      }
    }
    for (int32_t i = 0; i < bindingCount; ++i) {
      if (bindings[i].active && bindings[i].targetTag == tag && hasNodeSlot(bindings[i].valueId)) {
        nodes[bindings[i].valueId].dirty = true;
        hasSurviving = true;
      }
    }
    return hasSurviving;
  }

  void removeTrackAt(int32_t idx) noexcept {
    if (idx < 0 || idx >= trackCount) return;
    const KeyframeTrack removed = tracks[idx];
    if (!removed.finished && activeTrackCount > 0) --activeTrackCount;
    const int32_t fStart = removed.floatStart;
    const int32_t fLen = removed.floatLen;
    const int32_t cStart = removed.colorStart;
    const int32_t cLen = removed.colorLen;
    if (fLen > 0) {
      const int32_t tail = trackFloatUsed - (fStart + fLen);
      if (tail > 0) {
        std::memmove(trackFloats + fStart, trackFloats + fStart + fLen, static_cast<size_t>(tail) * sizeof(float));
      }
      trackFloatUsed -= fLen;
    }
    if (cLen > 0) {
      const int32_t tail = trackColorUsed - (cStart + cLen);
      if (tail > 0) {
        std::memmove(trackColors + cStart, trackColors + cStart + cLen, static_cast<size_t>(tail) * sizeof(int32_t));
      }
      trackColorUsed -= cLen;
    }
    for (int32_t i = idx + 1; i < trackCount; ++i) {
      KeyframeTrack t = tracks[i];
      if (fLen > 0 && t.floatStart > fStart) {
        t.floatStart -= fLen;
        if (t.opacityOff >= 0) t.opacityOff -= fLen;
        if (t.transformOff >= 0) t.transformOff -= fLen;
        if (t.radiusOff >= 0) t.radiusOff -= fLen;
      }
      if (cLen > 0 && t.colorStart > cStart) {
        t.colorStart -= cLen;
        if (t.bgOff >= 0) t.bgOff -= cLen;
        if (t.borderColorOff >= 0) t.borderColorOff -= cLen;
      }
      tracks[i - 1] = t;
    }
    --trackCount;
    tracks[trackCount].active = false;
  }

  void sampleTrackInto(const KeyframeTrack &t, TrackSample &out) const noexcept {
    const float total = t.delayMs + t.durationMs;
    const bool running = !t.finished && t.elapsedMs < total;
    float rawLocal = 0.f;
    if (t.elapsedMs < t.delayMs) {
      if (!fillHasBackwards(t.fill)) return;
      rawLocal = 0.f;
    } else if (!running) {
      if (!fillHasForwards(t.fill)) return;
      rawLocal = 1.f;
    } else {
      rawLocal = t.durationMs > 0.f ? clampf((t.elapsedMs - t.delayMs) / t.durationMs, 0.f, 1.f) : 1.f;
    }
    const float local = ease(rawLocal, t.easing, 0.f, 0.f, 1.f, 1.f);
    const int32_t last = t.frames - 1;
    int32_t index = 0;
    float frac = 0.f;
    if (last > 0) {
      const float at = clampf(local, 0.f, 1.f) * static_cast<float>(last);
      index = static_cast<int32_t>(std::floor(at));
      if (index < 0) { index = 0; frac = 0.f; }
      else if (index >= last) { index = last - 1; frac = 1.f; }
      else frac = at - static_cast<float>(index);
    }
    const int32_t next = last > 0 ? (index + 1) : index;
    if ((t.trackMask & kTrackOpacity) != 0 && t.opacityOff >= 0) {
      const float a = trackFloats[t.opacityOff + index];
      const float b = trackFloats[t.opacityOff + next];
      out.opacity = clampf(a + (b - a) * frac, 0.f, 1.f);
      out.writtenMask |= kTrackOpacity;
    }
    if ((t.trackMask & kTrackTransform) != 0 && t.transformOff >= 0) {
      const int32_t i0 = t.transformOff + index * kTransformStride;
      const int32_t i1 = t.transformOff + next * kTransformStride;
      out.txDp = trackFloats[i0] + (trackFloats[i1] - trackFloats[i0]) * frac;
      out.tyDp = trackFloats[i0 + 1] + (trackFloats[i1 + 1] - trackFloats[i0 + 1]) * frac;
      out.sx = trackFloats[i0 + 2] + (trackFloats[i1 + 2] - trackFloats[i0 + 2]) * frac;
      out.sy = trackFloats[i0 + 3] + (trackFloats[i1 + 3] - trackFloats[i0 + 3]) * frac;
      out.rotDeg = trackFloats[i0 + 4] + (trackFloats[i1 + 4] - trackFloats[i0 + 4]) * frac;
      out.writtenMask |= kTrackTransform;
    }
    if ((t.trackMask & kTrackRadius) != 0 && t.radiusOff >= 0) {
      const float a = trackFloats[t.radiusOff + index];
      const float b = trackFloats[t.radiusOff + next];
      out.radiusDp = std::max(0.f, a + (b - a) * frac);
      out.writtenMask |= kTrackRadius;
    }
    if ((t.trackMask & kTrackBg) != 0 && t.bgOff >= 0) {
      out.bg = blendArgb(trackColors[t.bgOff + index], trackColors[t.bgOff + next], frac);
      out.writtenMask |= kTrackBg;
    }
    if ((t.trackMask & kTrackBorderColor) != 0 && t.borderColorOff >= 0) {
      out.borderColor = blendArgb(trackColors[t.borderColorOff + index], trackColors[t.borderColorOff + next], frac);
      out.writtenMask |= kTrackBorderColor;
    }
  }

  void pushFinish(int32_t id, int32_t seq, bool finished, float value) noexcept {
    if (seq <= 0 || finishCount >= static_cast<int32_t>(finishes.size())) return;
    FinishEvent &e = finishes[finishCount++];
    e.id = id;
    e.seq = seq;
    e.finished = finished;
    e.value = value;
  }

  void cancelInternal(int32_t id, Node &n) noexcept {
    if (n.animKind != kAnimNone) {
      const int32_t prevSeq = n.animSeq;
      n.animKind = kAnimNone;
      n.animSeq = 0;
      n.seqCount = 0;
      if (activeAnimCount > 0) --activeAnimCount;
      pushFinish(id, prevSeq, false, n.value);
    }
  }

  bool wouldCreateCycle(int32_t outId, int32_t depId) const noexcept {
    if (depId == 0) return false;
    if (depId == outId) return true;
    int32_t stack[64]{};
    int32_t visited[64]{};
    int32_t sp = 0;
    int32_t visitedCount = 0;
    stack[sp++] = depId;
    while (sp > 0) {
      const int32_t cur = stack[--sp];
      if (cur == outId) return true;
      bool seen = false;
      for (int32_t v = 0; v < visitedCount; ++v) {
        if (visited[v] == cur) { seen = true; break; }
      }
      if (seen) continue;
      if (visitedCount >= 64) return true;
      visited[visitedCount++] = cur;
      if (!hasNodeSlot(cur)) continue;
      const Node &cn = nodes[cur];
      if (cn.kind != kKindDerived) continue;
      if (cn.parentA != 0) {
        if (sp >= 64) return true;
        stack[sp++] = cn.parentA;
      }
      if (cn.parentB != 0) {
        if (sp >= 64) return true;
        stack[sp++] = cn.parentB;
      }
    }
    return false;
  }

  void compactBindings() noexcept {
    int32_t write = 0;
    for (int32_t read = 0; read < bindingCount; ++read) {
      if (bindings[read].active) {
        if (write != read) bindings[write] = bindings[read];
        ++write;
      }
    }
    bindingCount = write;
  }

  void compactTextBindings() noexcept {
    int32_t write = 0;
    for (int32_t read = 0; read < textBindingCount; ++read) {
      if (textBindings[read].active) {
        if (write != read) textBindings[write] = textBindings[read];
        ++write;
      }
    }
    textBindingCount = write;
  }

  static bool advanceNode(Node &n, float dtSec, float dtMs) noexcept {
    switch (n.animKind) {
      case kAnimTiming: {
        n.elapsedMs += dtMs;
        if (!std::isfinite(n.elapsedMs)) {
          n.value = std::isfinite(n.toValue) ? n.toValue : 0.f;
          n.velocity = 0.f;
          return true;
        }
        if (n.elapsedMs < n.delayMs) return false;
        const float active = n.elapsedMs - n.delayMs;
        if (n.durationMs <= 0.f || active >= n.durationMs) {
          n.value = std::isfinite(n.toValue) ? n.toValue : 0.f;
          n.velocity = 0.f;
          return true;
        }
        const float u = ease(active / n.durationMs, n.easing, n.bx1, n.by1, n.bx2, n.by2);
        const float nextVal = n.fromValue + (n.toValue - n.fromValue) * u;
        n.value = std::isfinite(nextVal) ? nextVal : (std::isfinite(n.toValue) ? n.toValue : 0.f);
        return false;
      }
      case kAnimSpring: {
        const int32_t subSteps = std::max<int32_t>(1, static_cast<int32_t>(dtSec / 0.004f) + 1);
        const float h = dtSec / static_cast<float>(subSteps);
        float x = n.value;
        float v = n.velocity;
        const float target = n.toValue;
        const float k = n.stiffness;
        const float c = n.damping;
        const float invM = 1.f / n.mass;
        const float startSide = target - n.fromValue;
        for (int32_t s = 0; s < subSteps; ++s) {
          const float prevX = x;
          const float a1 = (k * (target - x) - c * v) * invM;
          const float x2 = x + 0.5f * h * v;
          const float v2 = v + 0.5f * h * a1;
          const float a2 = (k * (target - x2) - c * v2) * invM;
          const float x3 = x + 0.5f * h * v2;
          const float v3 = v + 0.5f * h * a2;
          const float a3 = (k * (target - x3) - c * v3) * invM;
          const float x4 = x + h * v3;
          const float v4 = v + h * a3;
          const float a4 = (k * (target - x4) - c * v4) * invM;
          x += (h / 6.f) * (v + 2.f * v2 + 2.f * v3 + v4);
          v += (h / 6.f) * (a1 + 2.f * a2 + 2.f * a3 + a4);
          if (n.overshootClamping) {
            const bool crossed = (startSide > 0.f && x >= target) ||
                                 (startSide < 0.f && x <= target) ||
                                 (startSide == 0.f && prevX != target && (prevX - target) * (x - target) <= 0.f);
            if (crossed) {
              n.value = target;
              n.velocity = 0.f;
              return true;
            }
          }
        }
        if (!std::isfinite(x) || !std::isfinite(v)) {
          n.value = target;
          n.velocity = 0.f;
          return true;
        }
        n.value = x;
        n.velocity = v;
        const bool done = std::fabs(target - x) <= n.restDisp && std::fabs(v) <= n.restSpeed;
        if (done) {
          n.value = target;
          n.velocity = 0.f;
        }
        return done;
      }
      case kAnimDecay: {
        const float safeDecel = clampf(n.decayDecel, 0.8f, 0.9999f);
        const float factor = static_cast<float>(std::pow(static_cast<double>(safeDecel), static_cast<double>(dtMs)));
        const float nextVel = n.velocity * factor;
        const float avgVel = 0.5f * (n.velocity + nextVel);
        float nextPos = n.value + avgVel * dtSec;
        bool clamped = false;
        if (std::isfinite(n.clampMin) && nextPos < n.clampMin) { nextPos = n.clampMin; clamped = true; }
        if (std::isfinite(n.clampMax) && nextPos > n.clampMax) { nextPos = n.clampMax; clamped = true; }
        if (!std::isfinite(nextPos) || !std::isfinite(nextVel)) {
          if (!std::isfinite(n.value)) n.value = 0.f;
          n.velocity = 0.f;
          return true;
        }
        n.value = nextPos;
        n.velocity = clamped ? 0.f : nextVel;
        return clamped || std::fabs(n.velocity) < 5.f;
      }
      default:
        return true;
    }
  }

  static void popNextSequenceStep(Node &n) noexcept {
    const SeqStep s = n.seqQueue[0];
    n.animKind = s.animKind;
    n.animSeq = s.seq;
    n.fromValue = n.value;
    n.toValue = s.toValue;
    n.elapsedMs = 0.f;
    n.delayMs = s.delayMs;
    n.durationMs = s.durationMs;
    n.easing = s.easing;
    n.bx1 = s.bx1; n.by1 = s.by1; n.bx2 = s.bx2; n.by2 = s.by2;
    n.stiffness = s.stiffness; n.damping = s.damping; n.mass = s.mass;
    n.overshootClamping = s.overshootClamping;
    n.restDisp = s.restDisp; n.restSpeed = s.restSpeed;
    for (int32_t i = 1; i < n.seqCount; ++i) {
      n.seqQueue[i - 1] = n.seqQueue[i];
    }
    --n.seqCount;
  }
};

}  // namespace expo::sveltecore::motion
