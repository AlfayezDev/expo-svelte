#pragma once

// Platform-neutral C++20 Gesture Arena Core (`native/svelte-core/core/rules/GestureArenaCore.h`).
// Single source of truth shared by Android JNI (`EngineGestureHost`), iOS ObjC++ (`SvelteGestureModule`),
// and the Linux ASan+UBSan+LSan VOPR suite. ZERO Android, UIKit, Fabric, Folly, or JSI headers.
//
// Fixes prior Android (128) vs iOS (512) capacity drift by unifying `kMaxGestures = 512`.

#include <algorithm>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>

namespace expo::sveltecore::gesture {

constexpr int32_t kMaxGestures = 512;
static_assert(kMaxGestures > 0 && kMaxGestures <= 4096, "kMaxGestures within bounded arena");

// Recognizer types
constexpr int32_t kTypePan = 1;
constexpr int32_t kTypeTap = 2;
constexpr int32_t kTypeLongPress = 3;
constexpr int32_t kTypePinch = 4;
constexpr int32_t kTypeRotation = 5;

// Event phases (`DirectEventKind::GestureEvent = 42` / `GestureUpdate = 43`)
constexpr int32_t kPhaseActive = 1;
constexpr int32_t kPhaseUpdate = 2;
constexpr int32_t kPhaseEnd = 3;
constexpr int32_t kPhaseCancel = 4;
constexpr int32_t kPhaseBegin = 5;

// Config flags
constexpr int32_t kFlagEnabled = 1 << 0;
constexpr int32_t kFlagOnlyWhenScrollTop = 1 << 1;
constexpr int32_t kFlagEmitUpdates = 1 << 2;
constexpr int32_t kFlagEdgeLeft = 1 << 3;
constexpr int32_t kFlagEdgeRight = 1 << 4;
constexpr int32_t kFlagSimultaneousWithNative = 1 << 5;

// Direct MotionValue drive modes
constexpr int32_t kDriveAbsolute = 0;
constexpr int32_t kDriveAddStart = 1;
constexpr int32_t kDriveRubber = 2;

// Pan move decision
constexpr int32_t kPanWait = 0;
constexpr int32_t kPanActivate = 1;
constexpr int32_t kPanFail = 2;

// Wire opcodes (`__svelteDirectEngine.gestureBatch(ints, floats)`)
constexpr int32_t kCmdUpsertPan = 1;
constexpr int32_t kCmdUpsertTap = 2;
constexpr int32_t kCmdUpsertLongPress = 3;
constexpr int32_t kCmdUpsertPinch = 4;
constexpr int32_t kCmdSetEnabled = 5;
constexpr int32_t kCmdDetach = 6;
constexpr int32_t kCmdUpsertRotation = 7;

// Two-finger rotation activation threshold (matches Android `RotationGestureHandler` & `gestures-lab.ts`).
constexpr float kRotationActivationDeg = 5.f;

struct GestureSpec {
  bool active = false;
  int32_t gestureId = 0;
  int32_t tag = 0;
  int32_t type = 0;
  int32_t flags = kFlagEnabled;
  int32_t maxPointers = 1;

  // Pan thresholds (dp/pt)
  float minDistDp = 10.f;
  float activeXMinDp = std::numeric_limits<float>::quiet_NaN();
  float activeXMaxDp = std::numeric_limits<float>::quiet_NaN();
  float activeYMinDp = std::numeric_limits<float>::quiet_NaN();
  float activeYMaxDp = std::numeric_limits<float>::quiet_NaN();
  float failXMinDp = std::numeric_limits<float>::quiet_NaN();
  float failXMaxDp = std::numeric_limits<float>::quiet_NaN();
  float failYMinDp = std::numeric_limits<float>::quiet_NaN();
  float failYMaxDp = std::numeric_limits<float>::quiet_NaN();
  float edgeZoneDp = 0.f;

  // Direct MotionValue drive for Pan
  int32_t driveTxId = 0;
  int32_t driveTxMode = kDriveAbsolute;
  float txScale = 1.f;
  float txMin = -std::numeric_limits<float>::infinity();
  float txMax = std::numeric_limits<float>::infinity();

  int32_t driveTyId = 0;
  int32_t driveTyMode = kDriveAbsolute;
  float tyScale = 1.f;
  float tyMin = -std::numeric_limits<float>::infinity();
  float tyMax = std::numeric_limits<float>::infinity();

  float rubberLinearEndDp = 44.f;
  float rubberFactor = 0.28f;
  int32_t armMotionId = 0;
  float armThreshold = 0.f;
  float disarmThreshold = 0.f;

  // Tap / DoubleTap / LongPress
  int32_t numberOfTaps = 1;
  int32_t durationMs = 260;
  float maxDistDp = 12.f;

  // Pinch & Rotation
  int32_t pinchScaleId = 0;
  int32_t pinchFocalXId = 0;
  int32_t pinchFocalYId = 0;
  int32_t rotationValueId = 0;
  float pinchMinScale = 1.f;
  float pinchMaxScale = 4.f;

  bool enabled() const noexcept { return (flags & kFlagEnabled) != 0; }
  bool onlyWhenScrollTop() const noexcept { return (flags & kFlagOnlyWhenScrollTop) != 0; }
  bool emitUpdates() const noexcept { return (flags & kFlagEmitUpdates) != 0; }
  bool edgeLeft() const noexcept { return (flags & kFlagEdgeLeft) != 0; }
  bool edgeRight() const noexcept { return (flags & kFlagEdgeRight) != 0; }
  bool simultaneousWithNative() const noexcept { return (flags & kFlagSimultaneousWithNative) != 0; }

  void reset() noexcept { *this = GestureSpec{}; flags = 0; }
};

inline bool canBeginPan(
    const GestureSpec &spec,
    int32_t pointerCount,
    float localXDp,
    float viewWidthDp,
    bool scrollAtTop) noexcept {
  if (!spec.enabled() || spec.type != kTypePan) return false;
  if (spec.maxPointers > 0 && pointerCount > spec.maxPointers) return false;
  if (spec.onlyWhenScrollTop() && !scrollAtTop) return false;
  if (spec.edgeZoneDp > 0.f && (spec.edgeLeft() || spec.edgeRight())) {
    const bool onLeft = spec.edgeLeft() && localXDp <= spec.edgeZoneDp;
    const bool onRight = spec.edgeRight() && (viewWidthDp - localXDp) <= spec.edgeZoneDp;
    if (!onLeft && !onRight) return false;
  }
  return true;
}

inline int32_t evaluatePanMove(const GestureSpec &spec, float dxDp, float dyDp) noexcept {
  if (!spec.enabled()) return kPanFail;
  // Fail bounds checked first so vertical scroll cleanly rejects horizontal pan and vice versa.
  if (!std::isnan(spec.failXMinDp) && dxDp <= spec.failXMinDp) return kPanFail;
  if (!std::isnan(spec.failXMaxDp) && dxDp >= spec.failXMaxDp) return kPanFail;
  if (!std::isnan(spec.failYMinDp) && dyDp <= spec.failYMinDp) return kPanFail;
  if (!std::isnan(spec.failYMaxDp) && dyDp >= spec.failYMaxDp) return kPanFail;

  const bool hasActiveX = !std::isnan(spec.activeXMinDp) || !std::isnan(spec.activeXMaxDp);
  const bool hasActiveY = !std::isnan(spec.activeYMinDp) || !std::isnan(spec.activeYMaxDp);
  if (hasActiveX || hasActiveY) {
    if (!std::isnan(spec.activeXMinDp) && dxDp <= spec.activeXMinDp) return kPanActivate;
    if (!std::isnan(spec.activeXMaxDp) && dxDp >= spec.activeXMaxDp) return kPanActivate;
    if (!std::isnan(spec.activeYMinDp) && dyDp <= spec.activeYMinDp) return kPanActivate;
    if (!std::isnan(spec.activeYMaxDp) && dyDp >= spec.activeYMaxDp) return kPanActivate;
    return kPanWait;
  }
  const float dist = std::hypot(dxDp, dyDp);
  return dist >= std::max(0.f, spec.minDistDp) ? kPanActivate : kPanWait;
}

inline float mapPanDrive(
    float startValue,
    float deltaDp,
    int32_t mode,
    float scale,
    float minVal,
    float maxVal,
    float rubberLinearEndDp,
    float rubberFactor) noexcept {
  const float safeStart = std::isfinite(startValue) ? startValue : 0.f;
  const float safeDelta = std::isfinite(deltaDp) ? deltaDp : 0.f;
  const float safeScale = std::isfinite(scale) ? scale : 1.f;
  float raw = 0.f;
  if (mode == kDriveAddStart) {
    raw = safeStart + safeDelta * safeScale;
  } else if (mode == kDriveRubber) {
    const float scaled = safeDelta * safeScale;
    if (scaled <= 0.f) {
      raw = safeStart;
    } else {
      const float lin = std::isfinite(rubberLinearEndDp) ? std::max(1.f, rubberLinearEndDp) : 44.f;
      const float rfRaw = std::isfinite(rubberFactor) ? rubberFactor : 0.28f;
      const float rf = rfRaw < 0.05f ? 0.05f : (rfRaw > 1.f ? 1.f : rfRaw);
      const float mapped = scaled <= lin ? (scaled * 0.72f) : (lin * 0.72f + (scaled - lin) * rf);
      raw = safeStart + mapped;
    }
  } else {
    raw = safeDelta * safeScale;
  }
  const float lo = std::isfinite(minVal) ? minVal : -std::numeric_limits<float>::infinity();
  const float hi = std::isfinite(maxVal) ? maxVal : std::numeric_limits<float>::infinity();
  const float mn = std::min(lo, hi);
  const float mx = std::max(lo, hi);
  if (!std::isfinite(raw)) {
    const float fallback = safeStart < mn ? mn : (safeStart > mx ? mx : safeStart);
    return std::isfinite(fallback) ? fallback : 0.f;
  }
  return raw < mn ? mn : (raw > mx ? mx : raw);
}

inline int32_t updateArmHysteresis(
    float value,
    int32_t prevArmed,
    float armThresh,
    float disarmThresh) noexcept {
  if (armThresh <= 0.f) return 0;
  const float disarm = (disarmThresh > 0.f && disarmThresh < armThresh) ? disarmThresh : (armThresh * 0.85f);
  if (prevArmed == 0 && value >= armThresh) return 1;
  if (prevArmed != 0 && value < disarm) return 0;
  return prevArmed;
}

inline bool isValidTap(
    float dxDp,
    float dyDp,
    int64_t elapsedMs,
    float maxDistDp,
    int32_t maxDurationMs) noexcept {
  if (elapsedMs < 0 || elapsedMs > static_cast<int64_t>(maxDurationMs)) return false;
  return std::hypot(dxDp, dyDp) <= std::max(1.f, maxDistDp);
}

inline bool isValidDoubleTap(
    int64_t firstUpMs,
    int64_t secondDownMs,
    float dxBetweenTapsDp,
    float dyBetweenTapsDp,
    int32_t maxDelayMs = 260,
    float maxSlopDp = 36.f) noexcept {
  const int64_t gap = secondDownMs - firstUpMs;
  if (gap < 0 || gap > static_cast<int64_t>(maxDelayMs)) return false;
  return std::hypot(dxBetweenTapsDp, dyBetweenTapsDp) <= maxSlopDp;
}

inline float clampPinchScale(
    float startScale,
    float spanRatio,
    float minScale,
    float maxScale) noexcept {
  const float safeMin = std::isfinite(minScale) ? minScale : 1.f;
  const float safeMax = std::isfinite(maxScale) ? maxScale : 4.f;
  const float lo = std::min(safeMin, safeMax);
  const float hi = std::max(safeMin, safeMax);
  const float safeStart = std::isfinite(startScale) ? startScale : lo;
  if (!std::isfinite(spanRatio) || spanRatio <= 0.f) {
    return safeStart < lo ? lo : (safeStart > hi ? hi : safeStart);
  }
  const float s = safeStart * spanRatio;
  if (!std::isfinite(s)) return s > 0.f ? hi : lo;
  return s < lo ? lo : (s > hi ? hi : s);
}

/** Wraps an angle delta in degrees into `(-180, 180]` (NaN/Inf -> 0). */
inline float wrapAngleDeltaDeg(float deltaDeg) noexcept {
  if (!std::isfinite(deltaDeg)) return 0.f;
  float d = std::remainder(deltaDeg, 360.f);
  if (d <= -180.f) d += 360.f;
  if (d > 180.f) d -= 360.f;
  return d == 0.f ? 0.f : d;
}

/** Angle in degrees of the vector from pointer 0 to pointer 1 (`atan2(y1 - y0, x1 - x0)`). */
inline float pointerAngleDeg(float x0, float y0, float x1, float y1) noexcept {
  constexpr float kRadToDeg = 180.f / 3.14159265358979323846f;
  const float dx = x1 - x0;
  const float dy = y1 - y0;
  if (!std::isfinite(dx) || !std::isfinite(dy)) return 0.f;
  return std::atan2(dy, dx) * kRadToDeg;
}

/**
 * Pure two-step Pinch slop state machine matching Android `ScaleGestureDetector` (`2 * touchSlopPx`
 * span slop to begin) + `PinchGestureHandler` (`1 * touchSlopPx` to activate and lock `activeSpanPx`
 * so `scale = span / activeSpanPx` starts at 1.0 at activation).
 */
struct PinchSlopTracker {
  float initialSpanPx = 0.f;
  float beganSpanPx = 0.f;
  float activeSpanPx = 0.f;
  bool hasInitial = false;
  bool began = false;
  bool active = false;

  void reset() noexcept { *this = PinchSlopTracker{}; }

  void onPointerDown(float spanPx) noexcept {
    reset();
    if (std::isfinite(spanPx) && spanPx > 1.f) {
      initialSpanPx = spanPx;
      hasInitial = true;
    }
  }

  /** Returns `0` (wait), `kPhaseBegin`, `kPhaseActive`, or `kPhaseUpdate`. */
  int32_t onMove(float spanPx, float touchSlopPx) noexcept {
    if (!std::isfinite(spanPx) || spanPx <= 1.f) return 0;
    if (!hasInitial) {
      initialSpanPx = spanPx;
      hasInitial = true;
      return 0;
    }
    const float slop = (std::isfinite(touchSlopPx) && touchSlopPx > 0.f) ? touchSlopPx : 0.f;
    if (!began) {
      if (slop == 0.f) {
        began = true;
        active = true;
        beganSpanPx = spanPx;
        activeSpanPx = spanPx;
        return kPhaseActive;
      }
      if (std::fabs(spanPx - initialSpanPx) > 2.f * slop) {
        began = true;
        beganSpanPx = spanPx;
        return kPhaseBegin;
      }
      return 0;
    }
    if (!active) {
      if (std::fabs(spanPx - beganSpanPx) >= slop) {
        active = true;
        activeSpanPx = spanPx;
        return kPhaseActive;
      }
      return 0;
    }
    return kPhaseUpdate;
  }

  float spanRatio(float spanPx) const noexcept {
    if (!active || !std::isfinite(spanPx) || activeSpanPx <= 1.f) return 1.f;
    return spanPx / activeSpanPx;
  }
};

/**
 * Pure two-finger Rotation state machine matching Android `RotationGestureDetector` (first move sets
 * baseline angle) + `RotationGestureHandler` (`>= 5 deg` activates and zeroes rotation at activation).
 */
struct RotationSlopTracker {
  float prevAngleDeg = 0.f;
  float accumDeg = 0.f;
  float activeOffsetDeg = 0.f;
  bool hasBaseline = false;
  bool active = false;

  void reset() noexcept { *this = RotationSlopTracker{}; }

  /** Returns `0` (wait), `kPhaseBegin`, `kPhaseActive`, or `kPhaseUpdate`. */
  int32_t onMove(float angleDeg, float activationDeg = kRotationActivationDeg) noexcept {
    if (!std::isfinite(angleDeg)) return 0;
    if (!hasBaseline) {
      hasBaseline = true;
      prevAngleDeg = angleDeg;
      accumDeg = 0.f;
      return kPhaseBegin;
    }
    accumDeg += wrapAngleDeltaDeg(angleDeg - prevAngleDeg);
    prevAngleDeg = angleDeg;
    if (!active) {
      const float thresh = (std::isfinite(activationDeg) && activationDeg >= 0.f) ? activationDeg : kRotationActivationDeg;
      if (std::fabs(accumDeg) >= thresh) {
        active = true;
        activeOffsetDeg = accumDeg;
        return kPhaseActive;
      }
      return 0;
    }
    return kPhaseUpdate;
  }

  float activeDeltaDeg() const noexcept { return active ? (accumDeg - activeOffsetDeg) : 0.f; }
};

/** Fixed-capacity zero-allocation gesture spec store + wire batch decoder. */
class SpecStore {
 public:
  GestureSpec specs[kMaxGestures]{};
  int32_t specCount = 0;

  GestureSpec *findById(int32_t gestureId) noexcept {
    for (int32_t i = 0; i < specCount; ++i) {
      if (specs[i].active && specs[i].gestureId == gestureId) return &specs[i];
    }
    return nullptr;
  }

  const GestureSpec *findById(int32_t gestureId) const noexcept {
    for (int32_t i = 0; i < specCount; ++i) {
      if (specs[i].active && specs[i].gestureId == gestureId) return &specs[i];
    }
    return nullptr;
  }

  bool detachGesture(int32_t gestureId) noexcept {
    bool changed = false;
    for (int32_t i = 0; i < specCount; ++i) {
      if (specs[i].active && specs[i].gestureId == gestureId) {
        specs[i].reset();
        changed = true;
      }
    }
    if (changed) compact();
    return changed;
  }

  bool detachTag(int32_t tag) noexcept {
    bool changed = false;
    for (int32_t i = 0; i < specCount; ++i) {
      if (specs[i].active && specs[i].tag == tag) {
        specs[i].reset();
        changed = true;
      }
    }
    if (changed) compact();
    return changed;
  }

  void clear() noexcept {
    for (int32_t i = 0; i < specCount; ++i) specs[i].reset();
    specCount = 0;
  }

  int32_t liveGestureCount() const noexcept { return specCount; }

  /** Decodes `__svelteDirectEngine.gestureBatch(ints, floats)` identically on Android & iOS. */
  bool applyBatch(const int32_t *ints, uint32_t iLen, const float *floats, uint32_t fLen) noexcept {
    if (!ints || iLen == 0u) return false;
    uint32_t ii = 0u;
    uint32_t fi = 0u;
    bool changed = false;
    while (ii < iLen) {
      const int32_t cmd = ints[ii++];
      switch (cmd) {
        case kCmdUpsertPan: {
          if (ii + 9u > iLen || !floats || fi + 20u > fLen) return changed;
          const int32_t gid = ints[ii++], tag = ints[ii++], flags = ints[ii++], maxPtr = ints[ii++];
          const int32_t dTxId = ints[ii++], dTxMode = ints[ii++], dTyId = ints[ii++], dTyMode = ints[ii++], armId = ints[ii++];
          GestureSpec *s = obtain(gid);
          if (!s) {
            fi += 20u;
            continue;
          }
          s->reset();
          s->active = true; s->gestureId = gid; s->tag = tag; s->type = kTypePan;
          s->flags = flags; s->maxPointers = maxPtr;
          s->driveTxId = dTxId; s->driveTxMode = dTxMode;
          s->driveTyId = dTyId; s->driveTyMode = dTyMode; s->armMotionId = armId;
          s->minDistDp = floats[fi++];
          s->activeXMinDp = floats[fi++]; s->activeXMaxDp = floats[fi++];
          s->activeYMinDp = floats[fi++]; s->activeYMaxDp = floats[fi++];
          s->failXMinDp = floats[fi++]; s->failXMaxDp = floats[fi++];
          s->failYMinDp = floats[fi++]; s->failYMaxDp = floats[fi++];
          s->edgeZoneDp = floats[fi++];
          s->txScale = floats[fi++]; s->txMin = floats[fi++]; s->txMax = floats[fi++];
          s->tyScale = floats[fi++]; s->tyMin = floats[fi++]; s->tyMax = floats[fi++];
          s->rubberLinearEndDp = floats[fi++]; s->rubberFactor = floats[fi++];
          s->armThreshold = floats[fi++]; s->disarmThreshold = floats[fi++];
          changed = true;
          break;
        }
        case kCmdUpsertTap: {
          if (ii + 5u > iLen || !floats || fi + 1u > fLen) return changed;
          const int32_t gid = ints[ii++], tag = ints[ii++], flags = ints[ii++], taps = ints[ii++], maxDur = ints[ii++];
          const float maxDist = floats[fi++];
          GestureSpec *s = obtain(gid);
          if (!s) continue;
          s->reset();
          s->active = true; s->gestureId = gid; s->tag = tag; s->type = kTypeTap;
          s->flags = flags; s->numberOfTaps = std::max<int32_t>(1, taps);
          s->durationMs = std::max<int32_t>(50, maxDur); s->maxDistDp = maxDist;
          changed = true;
          break;
        }
        case kCmdUpsertLongPress: {
          if (ii + 4u > iLen || !floats || fi + 1u > fLen) return changed;
          const int32_t gid = ints[ii++], tag = ints[ii++], flags = ints[ii++], minDur = ints[ii++];
          const float maxDist = floats[fi++];
          GestureSpec *s = obtain(gid);
          if (!s) continue;
          s->reset();
          s->active = true; s->gestureId = gid; s->tag = tag; s->type = kTypeLongPress;
          s->flags = flags; s->durationMs = std::max<int32_t>(100, minDur); s->maxDistDp = maxDist;
          changed = true;
          break;
        }
        case kCmdUpsertPinch: {
          if (ii + 6u > iLen || !floats || fi + 2u > fLen) return changed;
          const int32_t gid = ints[ii++], tag = ints[ii++], flags = ints[ii++];
          const int32_t scId = ints[ii++], fxId = ints[ii++], fyId = ints[ii++];
          const float minS = floats[fi++], maxS = floats[fi++];
          GestureSpec *s = obtain(gid);
          if (!s) continue;
          s->reset();
          s->active = true; s->gestureId = gid; s->tag = tag; s->type = kTypePinch;
          s->flags = flags; s->pinchScaleId = scId; s->pinchFocalXId = fxId; s->pinchFocalYId = fyId;
          s->pinchMinScale = minS; s->pinchMaxScale = maxS;
          changed = true;
          break;
        }
        case kCmdUpsertRotation: {
          if (ii + 6u > iLen) return changed;
          const int32_t gid = ints[ii++], tag = ints[ii++], flags = ints[ii++];
          const int32_t rotId = ints[ii++], fxId = ints[ii++], fyId = ints[ii++];
          GestureSpec *s = obtain(gid);
          if (!s) continue;
          s->reset();
          s->active = true; s->gestureId = gid; s->tag = tag; s->type = kTypeRotation;
          s->flags = flags; s->rotationValueId = rotId; s->pinchFocalXId = fxId; s->pinchFocalYId = fyId;
          changed = true;
          break;
        }
        case kCmdSetEnabled: {
          if (ii + 2u > iLen) return changed;
          const int32_t gid = ints[ii++];
          const bool en = ints[ii++] != 0;
          if (GestureSpec *s = findById(gid)) {
            s->flags = en ? (s->flags | kFlagEnabled) : (s->flags & ~kFlagEnabled);
            changed = true;
          }
          break;
        }
        case kCmdDetach: {
          if (ii + 1u > iLen) return changed;
          if (detachGesture(ints[ii++])) changed = true;
          break;
        }
        default:
          return changed;
      }
    }
    return changed;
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
    assert(specCount >= 0 && specCount <= kMaxGestures);
    mix(static_cast<uint64_t>(specCount));
    for (int32_t i = 0; i < specCount; ++i) {
      const GestureSpec &s = specs[i];
      if (!s.active) continue;
      mix((static_cast<uint64_t>(static_cast<uint32_t>(s.gestureId)) << 32) | static_cast<uint32_t>(s.tag));
      mix((static_cast<uint64_t>(static_cast<uint32_t>(s.type)) << 32) | static_cast<uint32_t>(s.flags));
      mix((static_cast<uint64_t>(fbits(s.activeXMinDp)) << 32) | fbits(s.activeXMaxDp));
      mix((static_cast<uint64_t>(fbits(s.activeYMinDp)) << 32) | fbits(s.activeYMaxDp));
      mix((static_cast<uint64_t>(fbits(s.failXMinDp)) << 32) | fbits(s.failXMaxDp));
      mix((static_cast<uint64_t>(fbits(s.failYMinDp)) << 32) | fbits(s.failYMaxDp));
      mix((static_cast<uint64_t>(static_cast<uint32_t>(s.maxPointers)) << 32) | fbits(s.minDistDp));
      mix((static_cast<uint64_t>(fbits(s.edgeZoneDp)) << 32) | fbits(s.rubberLinearEndDp));
      mix((static_cast<uint64_t>(static_cast<uint32_t>(s.driveTxId)) << 32) | static_cast<uint32_t>(s.driveTyId));
      mix((static_cast<uint64_t>(static_cast<uint32_t>(s.driveTxMode)) << 32) | static_cast<uint32_t>(s.driveTyMode));
      mix((static_cast<uint64_t>(fbits(s.txScale)) << 32) | fbits(s.tyScale));
      mix((static_cast<uint64_t>(fbits(s.txMin)) << 32) | fbits(s.txMax));
      mix((static_cast<uint64_t>(fbits(s.tyMin)) << 32) | fbits(s.tyMax));
      mix((static_cast<uint64_t>(fbits(s.rubberFactor)) << 32) | fbits(s.armThreshold));
      mix((static_cast<uint64_t>(static_cast<uint32_t>(s.armMotionId)) << 32) | fbits(s.disarmThreshold));
      mix((static_cast<uint64_t>(static_cast<uint32_t>(s.numberOfTaps)) << 32) | static_cast<uint32_t>(s.durationMs));
      mix((static_cast<uint64_t>(fbits(s.maxDistDp)) << 32) | static_cast<uint32_t>(s.pinchScaleId));
      mix((static_cast<uint64_t>(static_cast<uint32_t>(s.pinchFocalXId)) << 32) | static_cast<uint32_t>(s.pinchFocalYId));
      mix((static_cast<uint64_t>(fbits(s.pinchMinScale)) << 32) | fbits(s.pinchMaxScale));
      mix(static_cast<uint64_t>(static_cast<uint32_t>(s.rotationValueId)));
    }
    return h;
  }

 private:
  GestureSpec *obtain(int32_t gestureId) noexcept {
    if (GestureSpec *existing = findById(gestureId)) return existing;
    if (specCount >= kMaxGestures) return nullptr;
    return &specs[specCount++];
  }

  void compact() noexcept {
    int32_t write = 0;
    for (int32_t read = 0; read < specCount; ++read) {
      if (specs[read].active) {
        if (write != read) specs[write] = specs[read];
        ++write;
      }
    }
    specCount = write;
  }
};

}  // namespace expo::sveltecore::gesture
