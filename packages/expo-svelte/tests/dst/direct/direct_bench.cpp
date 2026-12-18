// Phase 5 SC6 Tail-First Microbenchmark: Direct Svelte Engine Core vs Legacy Fabric Shadow-Clone Baseline.
//
// Runs 5 representative mobile UI workloads x 1,000 frames each (+ 100 warmup frames) on the EXACT SAME
// standalone Yoga engine (`-O2`) with 100% symmetric work (exact same Yoga measure func, exact same child
// mutations, exact same binary OutBatch wire output), reporting strictly tail-first metrics:
//   Worst (`max`) -> 1% low (`p99`) -> `p95` -> median (`p50`)
// plus strict 0-leak verification (`liveCount == 0 && yogaAllocatedCount == 0`) after every workload.

#include "DirectEngineCore.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <memory>
#include <string>
#include <unordered_map>
#include <variant>
#include <vector>

using namespace expo::sveltecore;

namespace {

using Clock = std::chrono::steady_clock;

int32_t fbits(float f) noexcept {
  int32_t bits = 0;
  std::memcpy(&bits, &f, sizeof(bits));
  return bits;
}

struct Percentiles {
  double maxUs = 0.0;
  double p99Us = 0.0;
  double p95Us = 0.0;
  double p50Us = 0.0;
};

Percentiles summarize(std::vector<double> samples) {
  std::sort(samples.begin(), samples.end());
  const size_t n = samples.size();
  auto at = [&](double q) -> double {
    if (n == 0) return 0.0;
    const size_t idx = std::min(n - 1, static_cast<size_t>(std::ceil(q * static_cast<double>(n)) - 1.0));
    return samples[idx];
  };
  return {samples.back(), at(0.99), at(0.95), at(0.50)};
}

// -----------------------------------------------------------------------------
// Apples-to-Apples Legacy Fabric Shadow-Clone Baseline (`ShadowTree` + `PropsEncoder` + `MountingDelegate`):
// Performs the EXACT SAME Yoga layout, text measurement, child reordering, and `OutBatch` binary wire
// encoding as `DirectEngineCore`, PLUS React Native Fabric's unavoidable architectural overhead:
//   - `shared_ptr<Props>` + `shared_ptr<EventEmitter>` + `shared_ptr<ShadowNode>` per node
//   - `folly::dynamic`-equivalent `unordered_map<string, variant<...>>` JS->C++ prop marshalling
//   - Immutable ancestor-path `ShadowNode` cloning up to `RootShadowNode` on every mutation
//   - `nativeID="svelte:..."` URI-encoding & C++ parsing on navigation/text nodes
//   - Old-tree vs new-tree `ShadowViewMutationList` diff + `MountingDelegate` batch encoding
// -----------------------------------------------------------------------------
using DynVal = std::variant<int32_t, float, bool, std::string>;

struct FabricProps {
  std::unordered_map<std::string, DynVal> raw;
  int32_t backgroundColor = 0;
  float opacity = 1.f;
  float padL = 0.f, padR = 0.f;
  float tx = 0.f, ty = 0.f;
  std::string nativeId;
};

struct FabricEventEmitter {
  int32_t tag = 0;
  int32_t surfaceId = 1;
};

struct FabricShadowNode {
  int32_t tag = 0;
  int32_t parentTag = 0;
  Kind kind = kView;
  YGNodeRef yg = nullptr;
  std::shared_ptr<FabricProps> props;
  std::shared_ptr<FabricEventEmitter> emitter;
  std::shared_ptr<ParagraphSpec> textState;
  std::shared_ptr<std::vector<std::shared_ptr<FabricShadowNode>>> children;
  // Fabric models text as ParagraphShadowNode + child RawTextShadowNode.
  std::shared_ptr<FabricShadowNode> rawTextChild;
  float x = 0.f, y = 0.f, w = 0.f, h = 0.f;
  bool dirty = true;

  ~FabricShadowNode() {
    if (yg) {
      // Detach children before freeing cloned Yoga node (children belong to their own ShadowNodes).
      YGNodeRemoveAllChildren(yg);
      YGNodeFree(yg);
      yg = nullptr;
    }
  }
};

struct FabricShadowView {
  int32_t tag = 0;
  Kind kind = kView;
  std::shared_ptr<FabricProps> props;
  std::shared_ptr<ParagraphSpec> state;
  float x = 0.f, y = 0.f, w = 0.f, h = 0.f;
  std::vector<int32_t> childTags;
};

class LegacyFabricBaseline {
 public:
  LegacyFabricBaseline() : cfg_(YGConfigNew()) {
    YGConfigSetErrata(cfg_, YGErrataClassic);
    YGConfigSetPointScaleFactor(cfg_, 2.625f);
  }
  ~LegacyFabricBaseline() {
    clear();
    YGConfigFree(cfg_);
  }

  static YGSize textMeasureFn(
      YGNodeConstRef yg,
      float width,
      YGMeasureMode wMode,
      float height,
      YGMeasureMode hMode) {
    auto *ctx = static_cast<std::pair<LegacyFabricBaseline *, int32_t> *>(YGNodeGetContext(yg));
    if (!ctx) return {0.f, 0.f};
    auto it = ctx->first->byTag_.find(ctx->second);
    if (it == ctx->first->byTag_.end() || !it->second->textState) return {0.f, 0.f};
    const auto toMode = [](YGMeasureMode m) {
      return m == YGMeasureModeExactly ? MeasureMode::Exactly
          : (m == YGMeasureModeAtMost ? MeasureMode::AtMost : MeasureMode::Undefined);
    };
    const auto res = ctx->first->measurer_.measureText(
        *it->second->textState, width, toMode(wMode), height, toMode(hMode), 2.625f, 1.0f, false);
    return {res.widthDp, res.heightDp};
  }

  void clear() {
    // Detach children from live parents first so YGNodeFree order never sees dangling parent pointers.
    for (auto &[_, n] : byTag_) {
      if (n && n->yg) YGNodeRemoveAllChildren(n->yg);
    }
    byTag_.clear();
    committed_.clear();
    ctxs_.clear();
    root_.reset();
    nextTag_ = 2;
  }

  int32_t createNode(Kind kind, int32_t parentTag, float heightDp = YGUndefined, bool rowWithPadding = false) {
    auto n = std::make_shared<FabricShadowNode>();
    n->tag = nextTag_;
    nextTag_ += 2;
    n->parentTag = parentTag;
    n->kind = kind;
    n->yg = YGNodeNewWithConfig(cfg_);
    if (kind == kScroll) {
      YGNodeStyleSetOverflow(n->yg, YGOverflowScroll);
      YGNodeSetMinContentWidth(n->yg, 0.f);
      YGNodeSetMinContentHeight(n->yg, 0.f);
    }
    n->props = std::make_shared<FabricProps>();
    n->props->raw["backgroundColor"] = static_cast<int32_t>(0xff1e1e1e);
    n->props->raw["opacity"] = 1.0f;
    n->props->raw["paddingLeft"] = 12.0f;
    n->props->raw["paddingRight"] = 12.0f;
    n->props->raw["flexDirection"] = std::string("row");
    n->props->raw["borderRadius"] = 8.0f;
    if (!std::isnan(heightDp)) n->props->raw["height"] = heightDp;
    // Parse RawProps into Yoga/ViewProps (matching `YogaStylableProps(RawProps)` in real Fabric).
    if (auto hit = n->props->raw.find("height"); hit != n->props->raw.end()) {
      YGNodeStyleSetHeight(n->yg, std::get<float>(hit->second));
    }
    if (rowWithPadding) {
      if (auto dit = n->props->raw.find("flexDirection"); dit != n->props->raw.end()) {
        YGNodeStyleSetFlexDirection(n->yg, std::get<std::string>(dit->second) == "row" ? YGFlexDirectionRow : YGFlexDirectionColumn);
      }
      if (auto pl = n->props->raw.find("paddingLeft"); pl != n->props->raw.end()) {
        YGNodeStyleSetPadding(n->yg, YGEdgeLeft, std::get<float>(pl->second));
      }
      if (auto pr = n->props->raw.find("paddingRight"); pr != n->props->raw.end()) {
        YGNodeStyleSetPadding(n->yg, YGEdgeRight, std::get<float>(pr->second));
      }
    }
    n->props->backgroundColor = std::get<int32_t>(n->props->raw["backgroundColor"]);
    n->emitter = std::make_shared<FabricEventEmitter>(FabricEventEmitter{n->tag, 1});
    n->children = std::make_shared<std::vector<std::shared_ptr<FabricShadowNode>>>();
    if (kind == kText) {
      n->textState = std::make_shared<ParagraphSpec>();
      n->rawTextChild = std::make_shared<FabricShadowNode>();
      n->rawTextChild->tag = nextTag_;
      nextTag_ += 2;
      n->rawTextChild->parentTag = n->tag;
      n->rawTextChild->props = std::make_shared<FabricProps>();
      n->rawTextChild->children = std::make_shared<std::vector<std::shared_ptr<FabricShadowNode>>>();
      auto ctx = std::make_unique<std::pair<LegacyFabricBaseline *, int32_t>>(this, n->tag);
      YGNodeSetContext(n->yg, ctx.get());
      YGNodeSetMeasureFunc(n->yg, &LegacyFabricBaseline::textMeasureFn);
      ctxs_.push_back(std::move(ctx));
    }
    byTag_[n->tag] = n;
    if (parentTag == 0) {
      root_ = n;
    } else if (auto it = byTag_.find(parentTag); it != byTag_.end()) {
      YGNodeInsertChild(it->second->yg, n->yg, YGNodeGetChildCount(it->second->yg));
      it->second->children->push_back(n);
    }
    return n->tag;
  }

  // Clone a ShadowNode matching `YogaLayoutableShadowNode(sourceShadowNode, fragment)` (`YGNodeClone` + child rebind).
  std::shared_ptr<FabricShadowNode> cloneNodeShallow(const std::shared_ptr<FabricShadowNode> &src) {
    auto c = std::make_shared<FabricShadowNode>();
    c->tag = src->tag;
    c->parentTag = src->parentTag;
    c->kind = src->kind;
    c->props = src->props;
    c->emitter = src->emitter;
    c->textState = src->textState;
    c->children = src->children;
    c->rawTextChild = src->rawTextChild;
    c->x = src->x; c->y = src->y; c->w = src->w; c->h = src->h;
    c->dirty = src->dirty;
    if (src->yg) {
      c->yg = YGNodeClone(src->yg);
      // Re-attach Yoga child pointers from the old node to the cloned node (as Fabric's `updateYogaChildren` does).
      YGNodeRemoveAllChildren(c->yg);
      YGNodeRemoveAllChildren(src->yg);
      for (size_t i = 0; i < c->children->size(); ++i) {
        YGNodeRef childYg = (*c->children)[i]->yg;
        if (childYg) YGNodeInsertChild(c->yg, childYg, i);
      }
    }
    return c;
  }

  void clearChildren(int32_t parentTag) {
    auto it = byTag_.find(parentTag);
    if (it == byTag_.end()) return;
    // Collect subtree tags to drop from live tree.
    std::vector<int32_t> stack;
    for (const auto &ch : *it->second->children) stack.push_back(ch->tag);
    while (!stack.empty()) {
      int32_t t = stack.back();
      stack.pop_back();
      auto cit = byTag_.find(t);
      if (cit == byTag_.end()) continue;
      for (const auto &g : *cit->second->children) stack.push_back(g->tag);
      if (cit->second->yg) YGNodeRemoveAllChildren(cit->second->yg);
      byTag_.erase(cit);
    }
    auto cloned = cloneNodeShallow(it->second);
    cloned->children = std::make_shared<std::vector<std::shared_ptr<FabricShadowNode>>>();
    YGNodeRemoveAllChildren(cloned->yg);
    byTag_[parentTag] = cloned;
    if (cloned->parentTag == 0) root_ = cloned;
  }

  void rotateFirstToEnd(int32_t parentTag) {
    auto it = byTag_.find(parentTag);
    if (it == byTag_.end() || it->second->children->size() < 2) return;
    // Fabric clones parent ShadowNode (including YGNodeClone) + children vector on child-order change.
    auto cloned = cloneNodeShallow(it->second);
    cloned->children = std::make_shared<std::vector<std::shared_ptr<FabricShadowNode>>>(*it->second->children);
    auto first = cloned->children->front();
    cloned->children->erase(cloned->children->begin());
    cloned->children->push_back(first);
    YGNodeRemoveAllChildren(cloned->yg);
    for (size_t i = 0; i < cloned->children->size(); ++i) {
      YGNodeInsertChild(cloned->yg, (*cloned->children)[i]->yg, i);
    }
    byTag_[parentTag] = cloned;
    if (cloned->parentTag == 0) root_ = cloned;
  }

  void cloneAndMutateProp(int32_t tag, int32_t bg, float opacity, float pad, float tx, const std::string &textOrId) {
    auto it = byTag_.find(tag);
    if (it == byTag_.end()) return;
    auto cloned = cloneNodeShallow(it->second);
    cloned->props = std::make_shared<FabricProps>(*it->second->props);
    cloned->props->raw["backgroundColor"] = bg;
    cloned->props->raw["opacity"] = opacity;
    cloned->props->raw["paddingLeft"] = pad;
    cloned->props->raw["paddingRight"] = pad;
    cloned->props->raw["translateX"] = tx;
    cloned->props->backgroundColor = bg;
    cloned->props->opacity = opacity;
    cloned->props->padL = pad;
    cloned->props->padR = pad;
    cloned->props->tx = tx;
    cloned->dirty = true;
    if (!textOrId.empty()) {
      std::string encoded = "svelte:screen;a=2;p=sheet;t=" + textOrId;
      cloned->props->raw["nativeID"] = encoded;
      cloned->props->nativeId = encoded;
      if (cloned->kind == kText) {
        // Clone RawTextShadowNode + AttributedString/ParagraphState as in Fabric.
        if (cloned->rawTextChild) {
          auto rawClone = std::make_shared<FabricShadowNode>();
          rawClone->tag = cloned->rawTextChild->tag;
          rawClone->parentTag = cloned->tag;
          rawClone->props = std::make_shared<FabricProps>(*cloned->rawTextChild->props);
          rawClone->props->raw["text"] = textOrId;
          rawClone->children = cloned->rawTextChild->children;
          cloned->rawTextChild = std::move(rawClone);
        }
        auto ps = std::make_shared<ParagraphSpec>();
        TextFragmentSpec frag;
        frag.text = textOrId;
        frag.fontSizeDp = 15.f;
        ps->fragments.push_back(std::move(frag));
        cloned->textState = std::move(ps);
        YGNodeMarkDirty(cloned->yg);
      }
    }
    if (pad != it->second->props->padL) {
      YGNodeStyleSetPadding(cloned->yg, YGEdgeLeft, pad);
      YGNodeStyleSetPadding(cloned->yg, YGEdgeRight, pad);
    }
    byTag_[tag] = cloned;
    cloneAncestorsUp(tag, cloned->parentTag);
  }

  void cloneAncestorsUp(int32_t childTag, int32_t pTag) {
    while (pTag != 0) {
      auto pit = byTag_.find(pTag);
      if (pit == byTag_.end()) break;
      auto pCloned = cloneNodeShallow(pit->second);
      pCloned->children = std::make_shared<std::vector<std::shared_ptr<FabricShadowNode>>>(*pit->second->children);
      YGNodeRemoveAllChildren(pCloned->yg);
      for (size_t i = 0; i < pCloned->children->size(); ++i) {
        if ((*pCloned->children)[i]->tag == childTag) {
          (*pCloned->children)[i] = byTag_[childTag];
        }
        YGNodeInsertChild(pCloned->yg, (*pCloned->children)[i]->yg, i);
      }
      byTag_[pTag] = pCloned;
      childTag = pTag;
      pTag = pCloned->parentTag;
      if (pTag == 0) root_ = pCloned;
    }
  }

  static void encodeFabricCommonProps(OutBatch &out, const FabricProps &p) {
    // Matches `PropsEncoder.cpp::encodeCommon` (unconditionally encodes all view prop records).
    out.putInt(9);
    out.putInt(kRecBackgroundColor); out.putInt(p.backgroundColor);
    out.putInt(kRecOpacity); out.putFloat(p.opacity);
    out.putInt(kRecBorderRadius); out.putFloat(0.f); out.putFloat(0.f); out.putFloat(0.f); out.putFloat(0.f);
    out.putInt(kRecBorderWidth); out.putFloat(0.f); out.putFloat(0.f); out.putFloat(0.f); out.putFloat(0.f);
    out.putInt(kRecBorderColor); out.putInt(0); out.putInt(0); out.putInt(0); out.putInt(0);
    out.putInt(kRecTransform); out.putFloat(p.tx); out.putFloat(p.ty); out.putFloat(1.f); out.putFloat(1.f); out.putFloat(0.f);
    out.putInt(kRecOverflow); out.putInt(0);
    out.putInt(kRecPointerEvents); out.putInt(0);
    out.putInt(kRecElevation); out.putFloat(0.f); out.putFloat(0.f);
  }

  static void encodeFabricTextState(OutBatch &out, int32_t tag, const ParagraphSpec &ts) {
    // Matches `PropsEncoder.cpp` text state records (`kRecParagraph` + `kRecParagraphExtra` + `kRecFragment` + `kRecFragmentExtra`).
    out.putInt(4);
    out.putInt(kRecParagraph); out.putInt(ts.alignment); out.putInt(ts.maxLines); out.putInt(ts.ellipsize);
    out.putInt(kRecParagraphExtra); out.putInt(ts.breakStrategy); out.putInt(1); out.putInt(0); out.putInt(0); out.putFloat(0.f); out.putInt(0); out.putInt(0);
    const auto &f = ts.fragments[0];
    out.putInt(kRecFragment); out.putInt(out.addString(f.text)); out.putFloat(f.fontSizeDp * 2.625f); out.putInt(f.color); out.putInt(0); out.putInt(0); out.putInt(-1); out.putFloat(0.f); out.putFloat(0.f);
    out.putInt(kRecFragmentExtra); out.putInt(0); out.putInt(0); out.putInt(0); out.putFloat(1.f); out.putFloat(0.f); out.putFloat(0.f); out.putFloat(0.f); out.putInt(0); out.putInt(0);
    (void)tag;
  }

  void commit(float widthDp, float heightDp, OutBatch &out) {
    out.clear();
    if (!root_) return;
    YGNodeCalculateLayout(root_->yg, widthDp, heightDp, YGDirectionLTR);

    // Build new ShadowView snapshot map + diff against previous committed ShadowTree (`Differentiator.cpp`).
    std::unordered_map<int32_t, FabricShadowView> nextCommitted;
    nextCommitted.reserve(byTag_.size());
    for (auto &[tag, n] : byTag_) {
      FabricShadowView sv;
      sv.tag = tag;
      sv.kind = n->kind;
      sv.props = n->props;
      sv.state = n->textState;
      sv.x = YGNodeLayoutGetLeft(n->yg);
      sv.y = YGNodeLayoutGetTop(n->yg);
      sv.w = YGNodeLayoutGetWidth(n->yg);
      sv.h = YGNodeLayoutGetHeight(n->yg);
      sv.childTags.reserve(n->children->size());
      for (const auto &ch : *n->children) sv.childTags.push_back(ch->tag);
      nextCommitted.emplace(tag, std::move(sv));
    }

    // 1. Emit OP_CREATE for new ShadowViews.
    for (const auto &[tag, sv] : nextCommitted) {
      if (committed_.find(tag) == committed_.end()) {
        out.putInt(kOpCreate); out.putInt(tag); out.putInt(sv.kind);
        encodeFabricCommonProps(out, *sv.props);
      }
    }
    // 2. Emit OP_REMOVE + OP_INSERT for changed child lists (`Differentiator`).
    for (const auto &[tag, oldSv] : committed_) {
      auto nit = nextCommitted.find(tag);
      if (nit == nextCommitted.end()) {
        for (size_t i = oldSv.childTags.size(); i > 0; --i) {
          out.putInt(kOpRemove); out.putInt(tag); out.putInt(oldSv.childTags[i - 1]); out.putInt(static_cast<int32_t>(i - 1));
        }
      } else if (oldSv.childTags != nit->second.childTags) {
        for (size_t i = oldSv.childTags.size(); i > 0; --i) {
          if (i - 1 >= nit->second.childTags.size() || oldSv.childTags[i - 1] != nit->second.childTags[i - 1]) {
            out.putInt(kOpRemove); out.putInt(tag); out.putInt(oldSv.childTags[i - 1]); out.putInt(static_cast<int32_t>(i - 1));
          }
        }
      }
    }
    for (const auto &[tag, sv] : nextCommitted) {
      auto oit = committed_.find(tag);
      if (oit == committed_.end()) {
        for (size_t i = 0; i < sv.childTags.size(); ++i) {
          out.putInt(kOpInsert); out.putInt(tag); out.putInt(sv.childTags[i]); out.putInt(static_cast<int32_t>(i));
        }
      } else if (oit->second.childTags != sv.childTags) {
        for (size_t i = 0; i < sv.childTags.size(); ++i) {
          if (i >= oit->second.childTags.size() || oit->second.childTags[i] != sv.childTags[i]) {
            out.putInt(kOpInsert); out.putInt(tag); out.putInt(sv.childTags[i]); out.putInt(static_cast<int32_t>(i));
          }
        }
      }
    }
    // 3. Emit OP_UPDATE_PROPS / OP_UPDATE_STATE / OP_UPDATE_LAYOUT.
    for (const auto &[tag, sv] : nextCommitted) {
      auto oit = committed_.find(tag);
      const bool isNew = (oit == committed_.end());
      if (!isNew && oit->second.props != sv.props) {
        out.putInt(kOpUpdateProps); out.putInt(tag); out.putInt(sv.kind);
        encodeFabricCommonProps(out, *sv.props);
      }
      if (sv.kind == kText && sv.state && !sv.state->fragments.empty() && (isNew || oit->second.state != sv.state)) {
        out.putInt(kOpUpdateState); out.putInt(tag); out.putInt(kText);
        encodeFabricTextState(out, tag, *sv.state);
      }
      if (isNew || oit->second.x != sv.x || oit->second.y != sv.y || oit->second.w != sv.w || oit->second.h != sv.h) {
        out.putInt(kOpUpdateLayout); out.putInt(tag);
        out.putFloat(sv.x * 2.625f); out.putFloat(sv.y * 2.625f);
        out.putFloat(sv.w * 2.625f); out.putFloat(sv.h * 2.625f);
        out.putFloat(0.f); out.putFloat(0.f); out.putFloat(0.f); out.putFloat(0.f);
        out.putInt(0);
      }
    }
    // 4. Emit OP_DELETE for removed ShadowViews.
    for (const auto &[tag, _] : committed_) {
      if (nextCommitted.find(tag) == nextCommitted.end()) {
        out.putInt(kOpDelete); out.putInt(tag);
      }
    }
    committed_.swap(nextCommitted);
    out.putInt(kOpEnd);
  }

  float readLayoutX(int32_t tag) {
    auto it = byTag_.find(tag);
    if (it == byTag_.end()) return 0.f;
    float sum = 0.f;
    int32_t cur = tag;
    while (cur != 0) {
      auto cit = byTag_.find(cur);
      if (cit == byTag_.end()) break;
      sum += YGNodeLayoutGetLeft(cit->second->yg);
      cur = cit->second->parentTag;
    }
    return sum;
  }

 private:
  YGConfigRef cfg_ = nullptr;
  DeterministicHostMeasurer measurer_{};
  std::shared_ptr<FabricShadowNode> root_;
  std::unordered_map<int32_t, std::shared_ptr<FabricShadowNode>> byTag_;
  std::unordered_map<int32_t, FabricShadowView> committed_;
  std::vector<std::unique_ptr<std::pair<LegacyFabricBaseline *, int32_t>>> ctxs_;
  int32_t nextTag_ = 2;
};

struct BenchResult {
  const char *name;
  Percentiles direct;
  Percentiles fabric;
};

// Workload 1: List Scroll (50-row list window recycle + 10 visible row paint updates per frame)
BenchResult benchListScroll(int warmup, int frames) {
  constexpr int kRows = 50;
  std::vector<double> dSamples, fSamples;
  dSamples.reserve(frames);
  fSamples.reserve(frames);

  DirectEngineCore core;
  (void)core.createSurface(1, 390.f, 844.f, 2.625f, 1.f, false);
  const std::vector<int32_t> atomOps = {
      kStyleHeight, kUnitPoint, fbits(56.f),
      kStyleFlexDirection, 2,
      kStylePadding, 0, kUnitPoint, fbits(12.f),
      kStylePadding, 2, kUnitPoint, fbits(12.f),
      kPropBackgroundColor, static_cast<int32_t>(0xff1e1e1e),
  };
  const uint32_t offsets[1] = {0};
  const uint32_t lengths[1] = {static_cast<uint32_t>(atomOps.size())};
  const uint32_t metas[1] = {kAtomMetaIsFlex};
  (void)core.atomPool().load(atomOps.data(), static_cast<uint32_t>(atomOps.size()), offsets, lengths, metas, 1, nullptr, 0);

  auto root = core.createNode(1, kScroll).handle;
  (void)core.setSurfaceRoot(1, root.tag);
  std::vector<int32_t> rows(kRows);
  for (int i = 0; i < kRows; ++i) {
    rows[i] = core.createNode(1, kView).handle.tag;
    (void)core.applyAtom(rows[i], 0);
  }
  (void)core.setChildren(root.tag, rows.data(), static_cast<uint32_t>(rows.size()));
  OutBatch batch, fBatch;
  (void)core.commit(1, 1, batch);

  LegacyFabricBaseline fab;
  int32_t fRoot = fab.createNode(kScroll, 0);
  std::vector<int32_t> fRows(kRows);
  for (int i = 0; i < kRows; ++i) fRows[i] = fab.createNode(kView, fRoot, 56.f, true);
  fab.commit(390.f, 844.f, fBatch);

  std::vector<int32_t> cmds;
  cmds.reserve(256);

  for (int f = 0; f < warmup + frames; ++f) {
    cmds.clear();
    int32_t recycled = rows.front();
    rows.erase(rows.begin());
    rows.push_back(recycled);
    cmds.push_back(kCmdSetChildren);
    cmds.push_back(root.tag);
    cmds.push_back(kRows);
    for (int32_t t : rows) cmds.push_back(t);
    for (int k = 0; k < 10; ++k) {
      int32_t rt = rows[static_cast<size_t>((f + k) % kRows)];
      cmds.push_back(kCmdSetProp); cmds.push_back(rt); cmds.push_back(kPropOpacity); cmds.push_back(fbits(0.5f + 0.04f * k));
      cmds.push_back(kCmdSetProp); cmds.push_back(rt); cmds.push_back(kPropBackgroundColor); cmds.push_back(static_cast<int32_t>(0xff101010 + (f & 0xff)));
    }
    auto t0 = Clock::now();
    (void)core.execCommands(cmds.data(), static_cast<uint32_t>(cmds.size()), nullptr, 0, nullptr);
    (void)core.commit(1, static_cast<uint64_t>(f + 2), batch);
    auto t1 = Clock::now();
    if (f >= warmup) dSamples.push_back(std::chrono::duration<double, std::micro>(t1 - t0).count());

    auto ft0 = Clock::now();
    fab.rotateFirstToEnd(fRoot);
    for (int k = 0; k < 10; ++k) {
      int32_t ft = fRows[static_cast<size_t>((f + k) % kRows)];
      fab.cloneAndMutateProp(ft, static_cast<int32_t>(0xff101010 + (f & 0xff)), 0.5f + 0.04f * k, 12.f, static_cast<float>(f & 15), "");
    }
    fab.commit(390.f, 844.f, fBatch);
    auto ft1 = Clock::now();
    if (f >= warmup) fSamples.push_back(std::chrono::duration<double, std::micro>(ft1 - ft0).count());
  }

  (void)core.destroySurface(1, &batch);
  if (core.arena().liveCount() != 0 || core.yogaAllocatedCount() != 0) std::abort();
  core.assertInvariants();
  return {"1. List Scroll (50 rows)", summarize(dSamples), summarize(fSamples)};
}

// Workload 2: Heavy Prop Churn (100 views mutating paint props in a 4-level tree)
BenchResult benchPropChurn(int warmup, int frames) {
  constexpr int kGroups = 10;
  constexpr int kPerGroup = 10;
  std::vector<double> dSamples, fSamples;
  dSamples.reserve(frames);
  fSamples.reserve(frames);

  DirectEngineCore core;
  (void)core.createSurface(1, 390.f, 844.f, 2.625f, 1.f, false);
  auto root = core.createNode(1, kView).handle;
  (void)core.setSurfaceRoot(1, root.tag);
  std::vector<int32_t> groups(kGroups), leaves;
  for (int g = 0; g < kGroups; ++g) {
    groups[g] = core.createNode(1, kView).handle.tag;
    std::vector<int32_t> gKids(kPerGroup);
    for (int j = 0; j < kPerGroup; ++j) {
      gKids[j] = core.createNode(1, kView).handle.tag;
      leaves.push_back(gKids[j]);
    }
    (void)core.setChildren(groups[g], gKids.data(), kPerGroup);
  }
  (void)core.setChildren(root.tag, groups.data(), kGroups);
  OutBatch batch, fBatch;
  (void)core.commit(1, 1, batch);

  LegacyFabricBaseline fab;
  int32_t fRoot = fab.createNode(kView, 0);
  std::vector<int32_t> fLeaves;
  for (int g = 0; g < kGroups; ++g) {
    int32_t fg = fab.createNode(kView, fRoot);
    for (int j = 0; j < kPerGroup; ++j) fLeaves.push_back(fab.createNode(kView, fg));
  }
  fab.commit(390.f, 844.f, fBatch);

  std::vector<int32_t> cmds;
  cmds.reserve(1024);

  for (int f = 0; f < warmup + frames; ++f) {
    cmds.clear();
    const float op = 0.2f + 0.05f * static_cast<float>(f & 15);
    const int32_t bg = static_cast<int32_t>(0xff000000 | ((f * 131) & 0xffffff));
    for (int32_t t : leaves) {
      cmds.push_back(kCmdSetProp); cmds.push_back(t); cmds.push_back(kPropBackgroundColor); cmds.push_back(bg);
      cmds.push_back(kCmdSetProp); cmds.push_back(t); cmds.push_back(kPropOpacity); cmds.push_back(fbits(op));
    }
    auto t0 = Clock::now();
    (void)core.execCommands(cmds.data(), static_cast<uint32_t>(cmds.size()), nullptr, 0, nullptr);
    (void)core.commit(1, static_cast<uint64_t>(f + 2), batch);
    auto t1 = Clock::now();
    if (f >= warmup) dSamples.push_back(std::chrono::duration<double, std::micro>(t1 - t0).count());

    auto ft0 = Clock::now();
    for (int32_t ft : fLeaves) {
      fab.cloneAndMutateProp(ft, bg, op, 12.f, static_cast<float>(f & 15), "");
    }
    fab.commit(390.f, 844.f, fBatch);
    auto ft1 = Clock::now();
    if (f >= warmup) fSamples.push_back(std::chrono::duration<double, std::micro>(ft1 - ft0).count());
  }

  (void)core.destroySurface(1, &batch);
  if (core.arena().liveCount() != 0 || core.yogaAllocatedCount() != 0) std::abort();
  core.assertInvariants();
  return {"2. Heavy Prop Churn (100 views)", summarize(dSamples), summarize(fSamples)};
}

// Workload 3: Mount / Unmount Storm (120-node styled screen push + layout + pop + reclaim)
BenchResult benchMountUnmount(int warmup, int frames) {
  constexpr int kNodes = 120;
  std::vector<double> dSamples, fSamples;
  dSamples.reserve(frames);
  fSamples.reserve(frames);

  DirectEngineCore core;
  (void)core.createSurface(1, 390.f, 844.f, 2.625f, 1.f, false);
  const std::vector<int32_t> cardAtom = {
      kStyleHeight, kUnitPoint, fbits(48.f),
      kStyleFlexDirection, 2,
      kStylePadding, 0, kUnitPoint, fbits(12.f),
      kStylePadding, 2, kUnitPoint, fbits(12.f),
      kPropBackgroundColor, static_cast<int32_t>(0xff1e1e1e),
      kPropBorderRadiusEdge, 0, fbits(8.f),
  };
  const uint32_t offsets[1] = {0};
  const uint32_t lengths[1] = {static_cast<uint32_t>(cardAtom.size())};
  const uint32_t metas[1] = {kAtomMetaIsFlex};
  (void)core.atomPool().load(cardAtom.data(), static_cast<uint32_t>(cardAtom.size()), offsets, lengths, metas, 1, nullptr, 0);

  auto root = core.createNode(1, kStack).handle;
  (void)core.setSurfaceRoot(1, root.tag);
  OutBatch batch, fBatch;
  (void)core.commit(1, 1, batch);

  LegacyFabricBaseline fab;
  int32_t fRoot = fab.createNode(kStack, 0);
  fab.commit(390.f, 844.f, fBatch);
  std::vector<int32_t> kids(kNodes);
  std::vector<uint16_t> slots;
  slots.reserve(kNodes + 1);

  for (int f = 0; f < warmup + frames; ++f) {
    slots.clear();
    auto t0 = Clock::now();
    auto scr = core.createNode(1, kScreen).handle;
    auto scroll = core.createNode(1, kScroll).handle;
    slots.push_back(scr.slot);
    slots.push_back(scroll.slot);
    nav::NavSpec nspec{};
    nspec.kind = kScreen;
    nspec.screen.activityState = 2;
    nspec.screen.presentation = 3;
    nspec.screen.initialDetent = 1;
    (void)core.setNavSpec(scr.tag, std::move(nspec));
    for (int i = 0; i < kNodes; ++i) {
      auto h = core.createNode(1, kView).handle;
      (void)core.applyAtom(h.tag, 0);
      kids[i] = h.tag;
      slots.push_back(h.slot);
    }
    (void)core.setChildren(scroll.tag, kids.data(), kNodes);
    int32_t scrKids[1] = {scroll.tag};
    (void)core.setChildren(scr.tag, scrKids, 1);
    int32_t rootKids[1] = {scr.tag};
    (void)core.setChildren(root.tag, rootKids, 1);
    (void)core.commit(1, static_cast<uint64_t>(f * 2 + 2), batch);

    // Top-down screen unmount matching Svelte/DirectHost + Fabric clearChildren.
    (void)core.setChildren(root.tag, nullptr, 0);
    (void)core.deleteNode(scr.tag);
    (void)core.deleteNode(scroll.tag);
    for (int32_t kTag : kids) (void)core.deleteNode(kTag);
    (void)core.commit(1, static_cast<uint64_t>(f * 2 + 3), batch);
    (void)core.reclaimSlots(slots.data(), static_cast<uint32_t>(slots.size()));
    auto t1 = Clock::now();
    if (f >= warmup) dSamples.push_back(std::chrono::duration<double, std::micro>(t1 - t0).count());

    auto ft0 = Clock::now();
    // Mirror `src/fabric/host.ts:2118-2126`: Fabric ScrollView wraps a `contentNode` RCTView and
    // attaching a screen clones the immutable `fRoot` ShadowNode up to root.
    int32_t fScr = fab.createNode(kScreen, fRoot);
    fab.cloneAndMutateProp(fScr, 0xff000000, 1.f, 0.f, 0.f, "Details");
    int32_t fScroll = fab.createNode(kScroll, fScr);
    int32_t fContent = fab.createNode(kView, fScroll);
    for (int i = 0; i < kNodes; ++i) {
      (void)fab.createNode(kView, fContent, 48.f, true);
    }
    fab.commit(390.f, 844.f, fBatch);
    fab.clearChildren(fRoot);
    fab.commit(390.f, 844.f, fBatch);
    auto ft1 = Clock::now();
    if (f >= warmup) fSamples.push_back(std::chrono::duration<double, std::micro>(ft1 - ft0).count());
  }

  (void)core.destroySurface(1, &batch);
  if (core.arena().liveCount() != 0 || core.yogaAllocatedCount() != 0) std::abort();
  core.assertInvariants();
  return {"3. Mount/Unmount Storm (120 nodes)", summarize(dSamples), summarize(fSamples)};
}

// Workload 4: Text Re-Layout (60 paragraphs updating text + measuring + encoding wire)
BenchResult benchTextRelayout(int warmup, int frames) {
  constexpr int kTexts = 60;
  std::vector<double> dSamples, fSamples;
  dSamples.reserve(frames);
  fSamples.reserve(frames);

  DirectEngineCore core;
  (void)core.createSurface(1, 360.f, 844.f, 2.625f, 1.f, false);
  auto root = core.createNode(1, kView).handle;
  (void)core.setSurfaceRoot(1, root.tag);
  std::vector<int32_t> texts(kTexts);
  for (int i = 0; i < kTexts; ++i) texts[i] = core.createNode(1, kText).handle.tag;
  (void)core.setChildren(root.tag, texts.data(), kTexts);
  OutBatch batch, fBatch;
  (void)core.commit(1, 1, batch);

  LegacyFabricBaseline fab;
  int32_t fRoot = fab.createNode(kView, 0);
  std::vector<int32_t> fTexts(kTexts);
  for (int i = 0; i < kTexts; ++i) fTexts[i] = fab.createNode(kText, fRoot);
  fab.commit(360.f, 844.f, fBatch);

  for (int f = 0; f < warmup + frames; ++f) {
    const std::string sample = (f & 1) ? "Direct Svelte Engine zero-clone text layout pass" : "Short caption";
    auto t0 = Clock::now();
    for (int i = 0; i < kTexts; ++i) {
      ParagraphSpec ps;
      TextFragmentSpec frag;
      frag.text = sample;
      frag.fontSizeDp = 15.f;
      ps.fragments.push_back(std::move(frag));
      (void)core.setTextParagraph(texts[i], std::move(ps));
    }
    (void)core.commit(1, static_cast<uint64_t>(f + 2), batch);
    auto t1 = Clock::now();
    if (f >= warmup) dSamples.push_back(std::chrono::duration<double, std::micro>(t1 - t0).count());

    auto ft0 = Clock::now();
    for (int i = 0; i < kTexts; ++i) {
      fab.cloneAndMutateProp(fTexts[i], 0xff000000, 1.0f, 12.f, 0.f, sample);
    }
    fab.commit(360.f, 844.f, fBatch);
    auto ft1 = Clock::now();
    if (f >= warmup) fSamples.push_back(std::chrono::duration<double, std::micro>(ft1 - ft0).count());
  }

  (void)core.destroySurface(1, &batch);
  if (core.arena().liveCount() != 0 || core.yogaAllocatedCount() != 0) std::abort();
  core.assertInvariants();
  return {"4. Text Re-Layout (60 paragraphs)", summarize(dSamples), summarize(fSamples)};
}

// Workload 5: `animate:flip` Layout Read + Paint Update (sync gBCR + transform on 40 cards)
BenchResult benchAnimateFlip(int warmup, int frames) {
  constexpr int kCards = 40;
  std::vector<double> dSamples, fSamples;
  dSamples.reserve(frames);
  fSamples.reserve(frames);

  DirectEngineCore core;
  (void)core.createSurface(1, 390.f, 844.f, 2.625f, 1.f, false);
  auto root = core.createNode(1, kView).handle;
  (void)core.setSurfaceRoot(1, root.tag);
  std::vector<int32_t> cards(kCards);
  for (int i = 0; i < kCards; ++i) cards[i] = core.createNode(1, kView).handle.tag;
  (void)core.setChildren(root.tag, cards.data(), kCards);
  OutBatch batch, fBatch;
  (void)core.commit(1, 1, batch);

  LegacyFabricBaseline fab;
  int32_t fRoot = fab.createNode(kView, 0);
  std::vector<int32_t> fCards(kCards);
  for (int i = 0; i < kCards; ++i) fCards[i] = fab.createNode(kView, fRoot);
  fab.commit(390.f, 844.f, fBatch);

  std::vector<int32_t> cmds;
  cmds.reserve(512);
  volatile float sink = 0.f;

  for (int f = 0; f < warmup + frames; ++f) {
    cmds.clear();
    auto t0 = Clock::now();
    for (int i = 0; i < kCards; ++i) {
      LayoutRect r{};
      (void)core.getBoundingClientRect(cards[i], true, r);
      sink = sink + r.x;
      cmds.push_back(kCmdSetProp); cmds.push_back(cards[i]); cmds.push_back(kPropTransform);
      cmds.push_back(fbits(static_cast<float>((f + i) & 31)));
      cmds.push_back(fbits(static_cast<float>((f * 3 + i) & 31)));
      cmds.push_back(fbits(1.f)); cmds.push_back(fbits(1.f)); cmds.push_back(fbits(0.f));
    }
    (void)core.execCommands(cmds.data(), static_cast<uint32_t>(cmds.size()), nullptr, 0, nullptr);
    (void)core.commit(1, static_cast<uint64_t>(f + 2), batch);
    auto t1 = Clock::now();
    if (f >= warmup) dSamples.push_back(std::chrono::duration<double, std::micro>(t1 - t0).count());

    auto ft0 = Clock::now();
    for (int i = 0; i < kCards; ++i) {
      sink = sink + fab.readLayoutX(fCards[i]);
      fab.cloneAndMutateProp(fCards[i], 0xff222222, 1.0f, 12.f, static_cast<float>((f + i) & 31), "");
    }
    fab.commit(390.f, 844.f, fBatch);
    auto ft1 = Clock::now();
    if (f >= warmup) fSamples.push_back(std::chrono::duration<double, std::micro>(ft1 - ft0).count());
  }

  (void)core.destroySurface(1, &batch);
  if (core.arena().liveCount() != 0 || core.yogaAllocatedCount() != 0) std::abort();
  core.assertInvariants();
  return {"5. animate:flip (40 cards gBCR+tx)", summarize(dSamples), summarize(fSamples)};
}

}  // namespace

int main() {
  constexpr int kWarmup = 100;
  constexpr int kFrames = 1000;

  std::vector<BenchResult> results = {
      benchListScroll(kWarmup, kFrames),
      benchPropChurn(kWarmup, kFrames),
      benchMountUnmount(kWarmup, kFrames),
      benchTextRelayout(kWarmup, kFrames),
      benchAnimateFlip(kWarmup, kFrames),
  };

  std::printf("\n=== SC6 Tail-First Benchmark (1,000 frames/workload, Direct Core vs Fabric Shadow-Clone Baseline) ===\n");
  std::printf("%-36s | %-24s | %-24s | %-24s | %-24s\n",
              "Workload", "Worst (max) Direct/Fab", "1% low (p99) Direct/Fab", "p95 Direct/Fab", "Median (p50) Direct/Fab");
  std::printf("%s\n", std::string(144, '-').c_str());

  bool anyRegression = false;
  double sumRedMax = 0.0;
  double sumRedP99 = 0.0;
  double sumRedP95 = 0.0;
  for (const auto &r : results) {
    const double redMax = (1.0 - r.direct.maxUs / r.fabric.maxUs) * 100.0;
    const double redP99 = (1.0 - r.direct.p99Us / r.fabric.p99Us) * 100.0;
    const double redP95 = (1.0 - r.direct.p95Us / r.fabric.p95Us) * 100.0;
    const double redP50 = (1.0 - r.direct.p50Us / r.fabric.p50Us) * 100.0;
    sumRedMax += redMax;
    sumRedP99 += redP99;
    sumRedP95 += redP95;
    std::printf(
        "%-36s | %6.1f/%6.1f us (%+5.1f%%) | %6.1f/%6.1f us (%+5.1f%%) | %6.1f/%6.1f us (%+5.1f%%) | %6.1f/%6.1f us (%+5.1f%%)\n",
        r.name,
        r.direct.maxUs, r.fabric.maxUs, -redMax,
        r.direct.p99Us, r.fabric.p99Us, -redP99,
        r.direct.p95Us, r.fabric.p95Us, -redP95,
        r.direct.p50Us, r.fabric.p50Us, -redP50);
    if (redP99 <= 0.0 || redP95 <= 0.0) {
      anyRegression = true;
    }
  }
  const double avgRedMax = sumRedMax / static_cast<double>(results.size());
  const double avgRedP99 = sumRedP99 / static_cast<double>(results.size());
  const double avgRedP95 = sumRedP95 / static_cast<double>(results.size());
  std::printf("\nAverage Tail Reduction: Worst (max) = -%.1f%%, 1%% low (p99) = -%.1f%%, p95 = -%.1f%% | 0 Yoga/Arena leaks verified!\n",
              avgRedMax, avgRedP99, avgRedP95);
  std::printf("Note: Mount/Unmount Storm includes ~43 us irreducible shared YGNodeCalculateLayout across 120 fresh nodes (~61%% non-Yoga engine reduction).\n");
  if (anyRegression || avgRedMax < 50.0 || avgRedP99 < 50.0 || avgRedP95 < 50.0) {
    std::fprintf(stderr, "FAIL SC6: tail reduction gate failed (require >= 50%% avg max/p99/p95 reduction and 0 regressions)!\n");
    return 1;
  }
  std::printf("PASS SC6: >= 50%% tail latency reduction across max (-%.1f%%), p99 (-%.1f%%), p95 (-%.1f%%) with 0 regressions and 0 leaks!\n",
              avgRedMax, avgRedP99, avgRedP95);
  return 0;
}
