#pragma once

// Platform-neutral C++20 SwipeRow Physics & Arbitration Core (`native/svelte-core/core/rules/SwipeRowCore.h`).
// Single source of truth shared by Android (`EngineSwipeRow`), iOS (`DirectSwipeRowView`), and Linux VOPR DST.
// Unit-agnostic: pass `density = 1.0f` when operating in points (iOS) or `displayMetrics.density` in pixels (Android).

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace expo::sveltecore::swipe {

constexpr int32_t kModeTray = 0;
constexpr int32_t kModePull = 1;

constexpr int32_t kRoleContent = 0;
constexpr int32_t kRoleLeftTray = 1;
constexpr int32_t kRoleRightTray = 2;
constexpr int32_t kRolePullBadge = 3;

constexpr int32_t kInterceptWait = 0;
constexpr int32_t kInterceptClaim = 1;
constexpr int32_t kInterceptReject = 2;

constexpr int32_t kEventDragStart = 0;
constexpr int32_t kEventOpenLeft = 1;
constexpr int32_t kEventOpenRight = 2;
constexpr int32_t kEventClosed = 3;
constexpr int32_t kEventArmLeft = 4;
constexpr int32_t kEventArmRight = 5;
constexpr int32_t kEventDisarm = 6;
constexpr int32_t kEventActionLeft = 7;
constexpr int32_t kEventActionRight = 8;
constexpr int32_t kEventDragEnd = 9;

constexpr float kOpenThresholdShare = 0.45f;
constexpr float kFastFlickDpS = 1050.f;
constexpr float kLatchFlickDpS = 320.f;
constexpr float kPullRubberFactor = 0.34f;
constexpr float kActionlessRubberFactor = 0.16f;
constexpr float kActionlessCapDp = 26.f;
constexpr float kSpringStiffness = 380.f;
constexpr float kSpringDamping = 36.f;
constexpr float kPullSpringStiffness = 520.f;
constexpr float kPullSpringDamping = 38.f;

struct ReleaseOutcome {
  float target = 0.f;
  int32_t nextLatchedSide = 0;  // -1 right open (tx < 0), 0 closed, +1 left open (tx > 0)
  int32_t actionSide = 0;       // -1 right action, 0 none, +1 left action
};

struct SpringStep {
  float pos = 0.f;
  float vel = 0.f;
  bool settled = false;
};

struct PullBadgeVisual {
  float opacity = 0.f;
  float scale = 0.55f;
  float nudge = 0.f;
  float rotationDeg = 0.f;
};

inline int32_t shouldIntercept(
    float dx,
    float dy,
    float touchSlop,
    float failVertical,
    float failOpposite,
    bool enabled,
    int32_t mode,
    float leftWidth,
    float rightWidth,
    int32_t latchedSide,
    int32_t pullDir) noexcept {
  if (!enabled) return kInterceptReject;
  const float adx = std::fabs(dx);
  const float ady = std::fabs(dy);
  if (ady >= failVertical && ady >= adx) return kInterceptReject;

  if (mode == kModePull) {
    const float dir = pullDir >= 0 ? 1.f : -1.f;
    const float toward = dx * dir;
    if (toward <= -failOpposite) return kInterceptReject;
    if (toward >= touchSlop && adx > ady * 1.15f) return kInterceptClaim;
    return kInterceptWait;
  }

  const bool hasLeft = leftWidth > 0.5f;
  const bool hasRight = rightWidth > 0.5f;
  if (!hasLeft && !hasRight && latchedSide == 0) return kInterceptReject;

  if (latchedSide == 0) {
    if (hasLeft && !hasRight && dx <= -failOpposite) return kInterceptReject;
    if (hasRight && !hasLeft && dx >= failOpposite) return kInterceptReject;
  }
  if (adx >= touchSlop && adx > ady * 1.15f) {
    if (latchedSide == 0) {
      if (dx > 0.f && !hasLeft) return kInterceptReject;
      if (dx < 0.f && !hasRight) return kInterceptReject;
    }
    return kInterceptClaim;
  }
  return kInterceptWait;
}

inline float dragOffset(
    float start,
    float dx,
    int32_t mode,
    float leftWidth,
    float rightWidth,
    float maxDrag,
    int32_t pullDir,
    float linearEnd,
    float maxPull,
    float scale) noexcept {
  if (mode == kModePull) {
    const float dir = pullDir >= 0 ? 1.f : -1.f;
    const float rawPull = dx * dir;
    if (rawPull <= 0.f) return 0.f;
    const float lin = std::max(1.f, linearEnd);
    const float cap = std::max(lin, maxPull);
    const float visual = rawPull <= lin ? rawPull : std::min(cap, lin + (rawPull - lin) * kPullRubberFactor);
    return dir * visual;
  }

  const float raw = start + dx;
  const float cap = std::max(std::max(leftWidth, rightWidth), maxDrag);
  const float actionlessCap = kActionlessCapDp * std::max(1.f, scale);
  if (raw > 0.f) {
    return leftWidth <= 0.5f ? std::min(actionlessCap, raw * kActionlessRubberFactor) : std::min(cap, raw);
  }
  if (raw < 0.f) {
    return rightWidth <= 0.5f ? -std::min(actionlessCap, (-raw) * kActionlessRubberFactor) : -std::min(cap, -raw);
  }
  return 0.f;
}

inline int32_t updateArmState(
    float offset,
    int32_t prevArmed,
    int32_t mode,
    float leftWidth,
    float rightWidth,
    float arm,
    float hysteresis,
    int32_t pullDir,
    float pullArm,
    float pullDisarm) noexcept {
  if (mode == kModePull) {
    const int32_t dir = pullDir >= 0 ? 1 : -1;
    const float mag = offset * static_cast<float>(dir);
    if (mag <= 0.f) return 0;
    if (prevArmed == 0 && mag >= pullArm) return dir;
    if (prevArmed != 0 && mag < pullDisarm) return 0;
    return prevArmed;
  }

  const float disarmThreshold = std::max(0.f, arm - hysteresis);
  if (offset > 0.f && leftWidth > 0.5f && arm > 0.f) {
    if (prevArmed == 1) return offset < disarmThreshold ? 0 : 1;
    return offset >= arm ? 1 : 0;
  }
  if (offset < 0.f && rightWidth > 0.5f && arm > 0.f) {
    const float mag = -offset;
    if (prevArmed == -1) return mag < disarmThreshold ? 0 : -1;
    return mag >= arm ? -1 : 0;
  }
  return 0;
}

inline ReleaseOutcome resolveRelease(
    float offset,
    float velocityPerSec,
    float scale,
    int32_t mode,
    float leftWidth,
    float rightWidth,
    int32_t armedSide,
    int32_t pullDir,
    bool cancelled) noexcept {
  if (cancelled) return {0.f, 0, 0};
  if (mode == kModePull) {
    const int32_t dir = pullDir >= 0 ? 1 : -1;
    return {0.f, 0, armedSide != 0 ? dir : 0};
  }

  if (armedSide == 1 && leftWidth > 0.5f) return {0.f, 0, 1};
  if (armedSide == -1 && rightWidth > 0.5f) return {0.f, 0, -1};

  const float safeD = std::max(1.f, scale);
  const float fastFlick = kFastFlickDpS * safeD;
  const float latchFlick = kLatchFlickDpS * safeD;

  if (offset > 0.f && velocityPerSec < -latchFlick) return {0.f, 0, 0};
  if (offset < 0.f && velocityPerSec > latchFlick) return {0.f, 0, 0};

  if (offset > 0.f && leftWidth > 0.5f) {
    if (velocityPerSec > fastFlick && offset >= leftWidth * 0.75f) return {0.f, 0, 1};
    if (offset >= leftWidth * kOpenThresholdShare || (velocityPerSec > latchFlick && offset >= leftWidth * 0.15f)) {
      return {leftWidth, 1, 0};
    }
  }
  if (offset < 0.f && rightWidth > 0.5f) {
    const float mag = -offset;
    if (velocityPerSec < -fastFlick && mag >= rightWidth * 0.75f) return {0.f, 0, -1};
    if (mag >= rightWidth * kOpenThresholdShare || (velocityPerSec < -latchFlick && mag >= rightWidth * 0.15f)) {
      return {-rightWidth, -1, 0};
    }
  }
  return {0.f, 0, 0};
}

inline SpringStep stepSpring(
    float pos,
    float vel,
    float target,
    float dtSec,
    float stiffness = kSpringStiffness,
    float damping = kSpringDamping,
    float epsilonPos = 0.35f,
    float epsilonVel = 5.f) noexcept {
  const float safeTarget = std::isfinite(target) ? target : 0.f;
  const float safePos = std::isfinite(pos) ? pos : safeTarget;
  const float safeVel = std::isfinite(vel) ? vel : 0.f;
  const float dt = (!std::isfinite(dtSec) || dtSec < 0.f) ? 0.f : (dtSec > 0.05f ? 0.05f : dtSec);
  if (dt == 0.f) {
    const bool done = std::fabs(safePos - safeTarget) <= epsilonPos && std::fabs(safeVel) <= epsilonVel;
    return done ? SpringStep{safeTarget, 0.f, true} : SpringStep{safePos, safeVel, false};
  }
  const float sub = dt / 4.f;
  float x = safePos;
  float v = safeVel;
  for (int k = 0; k < 4; ++k) {
    const float accel = -stiffness * (x - safeTarget) - damping * v;
    v += accel * sub;
    x += v * sub;
  }
  if (!std::isfinite(x) || !std::isfinite(v)) {
    return {safeTarget, 0.f, true};
  }
  if (std::fabs(x - safeTarget) <= epsilonPos && std::fabs(v) <= epsilonVel) {
    return {safeTarget, 0.f, true};
  }
  return {x, v, false};
}

inline PullBadgeVisual pullBadgeVisual(
    float offset,
    int32_t pullDir,
    float pullArm,
    float maxPull,
    float scale,
    bool reduceMotion,
    float armedPopScale) noexcept {
  const float dir = pullDir >= 0 ? 1.f : -1.f;
  const float mag = offset * dir;
  const float safeD = std::max(1.f, scale);
  if (mag <= safeD) return {0.f, 0.55f, 0.f, 0.f};
  const float opStart = 4.f * safeD;
  const float opEnd = 22.f * safeD;
  const float rawOp = (mag - opStart) / std::max(1.f, opEnd - opStart);
  const float opacity = rawOp < 0.f ? 0.f : (rawOp > 1.f ? 1.f : rawOp);
  if (reduceMotion) return {opacity, 1.f, 0.f, 0.f};
  const float rawArmT = (mag - opStart) / std::max(1.f, pullArm - opStart);
  const float armT = rawArmT < 0.f ? 0.f : (rawArmT > 1.f ? 1.f : rawArmT);
  const float popScale = (0.55f + 0.45f * armT) * armedPopScale;
  const float rawNudgeT = mag / std::max(1.f, maxPull);
  const float nudgeT = rawNudgeT < 0.f ? 0.f : (rawNudgeT > 1.f ? 1.f : rawNudgeT);
  const float nudge = -dir * (14.f * safeD) * (1.f - nudgeT);
  const float rotDeg = -dir * 18.f * (1.f - armT);
  return {opacity, popScale, nudge, rotDeg};
}

inline float trayAlpha(float absOffset, float trayWidth) noexcept {
  if (trayWidth <= 0.5f || absOffset <= 0.5f) return 0.f;
  const float v = absOffset / (trayWidth * 0.6f);
  return v < 0.f ? 0.f : (v > 1.f ? 1.f : v);
}

inline float stepPopScale(float current, float dtSec) noexcept {
  if (std::fabs(current - 1.f) < 0.004f) return 1.f;
  const float dt = dtSec < 0.f ? 0.f : (dtSec > 0.05f ? 0.05f : dtSec);
  return 1.f + (current - 1.f) * std::exp(-18.f * dt);
}

}  // namespace expo::sveltecore::swipe
