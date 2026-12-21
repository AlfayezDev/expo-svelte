#pragma once

// Platform-neutral C++20 box-style wire encoder (records 140..144: boxShadow, borderSides, transformOrigin, filter, linearGradient).
// Zero React Native, Folly, JSI, or JNI headers.

#include <cstdint>
#include <optional>

namespace expo::svelteengine::stylewire {

enum Record : int32_t {
  kBoxShadow = 140,
  kBorderSides = 141,
  kTransformOrigin = 142,
  kFilter = 143,
  kLinearGradient = 144,
};

constexpr int32_t kMaxGradientStops = 16;

struct GradientStop {
  int32_t color = 0;
  float position = 0.f;
};

struct LinearGradient {
  float x0 = 0.f, y0 = 0.f, x1 = 0.f, y1 = 1.f;
  int32_t count = 0;
  GradientStop stops[kMaxGradientStops]{};
};

template <class Out>
bool encodeLinearGradient(Out &out, const LinearGradient &g) {
  if (g.count < 2 || g.count > kMaxGradientStops) return false;
  out.begin(kLinearGradient);
  out.putInt(g.count);
  out.putFloat(g.x0);
  out.putFloat(g.y0);
  out.putFloat(g.x1);
  out.putFloat(g.y1);
  for (int32_t i = 0; i < g.count; ++i) {
    out.putInt(g.stops[i].color);
    out.putFloat(g.stops[i].position);
  }
  return true;
}

enum FilterOp : int32_t {
  kFilterBlur = 0,
  kFilterBrightness = 1,
  kFilterContrast = 2,
  kFilterGrayscale = 3,
  kFilterHueRotate = 4,
  kFilterInvert = 5,
  kFilterOpacity = 6,
  kFilterSaturate = 7,
  kFilterSepia = 8,
  kFilterDropShadow = 9,
};

struct FilterItem {
  int32_t op = 0;
  float a = 0, b = 0, c = 0;
  int32_t color = 0;
};

template <class Out>
void encodeFilters(Out &out, const FilterItem *items, int32_t count) {
  if (count <= 0) return;
  out.begin(kFilter);
  out.putInt(count);
  for (int32_t i = 0; i < count; ++i) {
    out.putInt(items[i].op);
    out.putFloat(items[i].a);
    out.putFloat(items[i].b);
    out.putFloat(items[i].c);
    out.putInt(items[i].color);
  }
}

constexpr int32_t kBlack = static_cast<int32_t>(0xFF000000);

struct Shadow {
  float offsetX = 0, offsetY = 0, blurRadius = 0, spreadDistance = 0;
  int32_t color = 0;
  bool inset = false;
};

template <class Out>
void encodeShadows(Out &out, const Shadow *shadows, int32_t count) {
  if (count <= 0) return;
  out.begin(kBoxShadow);
  out.putInt(count);
  for (int32_t i = 0; i < count; ++i) {
    out.putFloat(shadows[i].offsetX);
    out.putFloat(shadows[i].offsetY);
    out.putFloat(shadows[i].blurRadius);
    out.putFloat(shadows[i].spreadDistance);
    out.putInt(shadows[i].color);
    out.putInt(shadows[i].inset ? 1 : 0);
  }
}

struct Sides {
  bool set[4] = {false, false, false, false};
  int32_t color[4] = {0, 0, 0, 0};
  int32_t style = 0;
};

inline int32_t sideColor(const Sides &s, int32_t side) { return s.set[side] ? s.color[side] : kBlack; }

inline bool sidesUniform(const Sides &s) {
  const int32_t first = sideColor(s, 0);
  for (int32_t i = 1; i < 4; ++i) {
    if (sideColor(s, i) != first) return false;
  }
  return true;
}

inline int32_t uniformColor(const Sides &s) { return sidesUniform(s) ? sideColor(s, 0) : sideColor(s, 1); }

template <class Out>
bool encodeSides(Out &out, const Sides &s) {
  if (sidesUniform(s) && s.style == 0) return false;
  out.begin(kBorderSides);
  out.putInt(s.style);
  int32_t mask = 0;
  for (int32_t i = 0; i < 4; ++i) {
    if (s.set[i]) mask |= 1 << i;
  }
  out.putInt(mask);
  for (int32_t i = 0; i < 4; ++i) out.putInt(s.set[i] ? s.color[i] : 0);
  return true;
}

struct Origin {
  int32_t xUnit = 0, yUnit = 0;
  float x = 0, y = 0;
};

template <class Out>
bool encodeOrigin(Out &out, const Origin &o) {
  if (o.xUnit == 0 && o.yUnit == 0) return false;
  out.begin(kTransformOrigin);
  out.putInt(o.xUnit);
  out.putFloat(o.x);
  out.putInt(o.yUnit);
  out.putFloat(o.y);
  return true;
}

template <class T>
void turnLeftAndRight(std::optional<T> &left, std::optional<T> &right, std::optional<T> &start, std::optional<T> &end) {
  if (left.has_value()) {
    start = left;
    left.reset();
  }
  if (right.has_value()) {
    end = right;
    right.reset();
  }
}

}  // namespace expo::svelteengine::stylewire
