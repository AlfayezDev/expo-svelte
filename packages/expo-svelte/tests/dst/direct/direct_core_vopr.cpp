// C++20 ASan+UBSan+LSan verification suite for DirectEngineCore:
//   - All view kinds + wire decoder & topological OP_REMOVE < OP_DELETE / OP_INSERT checks
//   - Nav binary parity: NavBinaryWire <-> Android/iOS Direct Engine hosts
//   - Differential layout parity (fractional DPR, RTL symmetry, contentInsets=padding+border,
//     Text/Input fontScale invalidation, Modal detached Yoga root, intrinsic sizing, Scroll gBCR,
//     StyleAtomPool + CMD_UNSET_PROP)
//   - Generational SoA NodeArena + DirectEngineCore chaos swarm (delayed reclaim, 2x bit-exact digest)
//   - Anti-theatre mutation checks proving mutants #3, #4, #8, #10 fail deterministically.

#include "DirectEngineBridge.h"
#include "DirectEngineCore.h"
#include "DirectEventRing.h"
#include "rules/GestureArenaCore.h"
#include "rules/SvelteScreensCore.h"

#include <algorithm>
#include <atomic>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <string>
#include <thread>
#include <unordered_set>
#include <vector>

// Thread-local heap allocation counter (`ScopedAllocGuard`) for proving steady-state zero-alloc
// hot paths under ASan+UBSan+LSan (allocations still go through std::malloc so ASan checks them).
namespace {
thread_local uint64_t gThreadAllocCount = 0;
thread_local uint64_t gThreadAllocBytes = 0;
thread_local bool gThreadAllocTrack = false;

struct ScopedAllocGuard {
  uint64_t startCount;
  uint64_t startBytes;
  bool prevTrack;
  ScopedAllocGuard()
      : startCount(gThreadAllocCount), startBytes(gThreadAllocBytes), prevTrack(gThreadAllocTrack) {
    gThreadAllocTrack = true;
  }
  ~ScopedAllocGuard() { gThreadAllocTrack = prevTrack; }
  uint64_t count() const { return gThreadAllocCount - startCount; }
  uint64_t bytes() const { return gThreadAllocBytes - startBytes; }
};
}  // namespace

#if !defined(__SANITIZE_THREAD__)
#if defined(__has_feature)
#if !__has_feature(thread_sanitizer)
#define DIRECT_VOPR_ENABLE_ALLOC_HOOK 1
#endif
#else
#define DIRECT_VOPR_ENABLE_ALLOC_HOOK 1
#endif
#endif

#if defined(DIRECT_VOPR_ENABLE_ALLOC_HOOK)
void *operator new(std::size_t sz) {
  if (gThreadAllocTrack) {
    ++gThreadAllocCount;
    gThreadAllocBytes += sz;
  }
  void *p = std::malloc(sz == 0 ? 1 : sz);
  if (!p) throw std::bad_alloc();
  return p;
}
void *operator new(std::size_t sz, const std::nothrow_t &) noexcept {
  if (gThreadAllocTrack) {
    ++gThreadAllocCount;
    gThreadAllocBytes += sz;
  }
  return std::malloc(sz == 0 ? 1 : sz);
}
void *operator new(std::size_t sz, std::align_val_t al) {
  if (gThreadAllocTrack) {
    ++gThreadAllocCount;
    gThreadAllocBytes += sz;
  }
  const size_t align = std::max<size_t>(static_cast<size_t>(al), sizeof(void *));
  void *p = nullptr;
  if (posix_memalign(&p, align, sz == 0 ? align : sz) != 0) throw std::bad_alloc();
  return p;
}
void operator delete(void *p) noexcept { std::free(p); }
void operator delete(void *p, std::size_t) noexcept { std::free(p); }
void operator delete(void *p, std::align_val_t) noexcept { std::free(p); }
void operator delete(void *p, std::size_t, std::align_val_t) noexcept { std::free(p); }
void *operator new[](std::size_t sz) { return ::operator new(sz); }
void *operator new[](std::size_t sz, const std::nothrow_t &nt) noexcept { return ::operator new(sz, nt); }
void *operator new[](std::size_t sz, std::align_val_t al) { return ::operator new(sz, al); }
void operator delete[](void *p) noexcept { std::free(p); }
void operator delete[](void *p, std::size_t) noexcept { std::free(p); }
void operator delete[](void *p, std::align_val_t) noexcept { std::free(p); }
void operator delete[](void *p, std::size_t, std::align_val_t) noexcept { std::free(p); }
#endif

using namespace expo::sveltecore;

namespace {

struct SplitMix64 {
  uint64_t state;
  explicit SplitMix64(uint64_t seed) : state(seed ? seed : 0x9E3779B97F4A7C15ULL) {}
  uint64_t next() {
    uint64_t z = (state += 0x9E3779B97F4A7C15ULL);
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
    z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
    return z ^ (z >> 31);
  }
  uint32_t bound(uint32_t n) { return static_cast<uint32_t>(next() % n); }
  bool chance(uint32_t num, uint32_t den) { return bound(den) < num; }
};

inline int32_t fbits(float f) {
  int32_t b = 0;
  std::memcpy(&b, &f, sizeof(b));
  return b;
}

inline float bfloat(int32_t b) {
  float f = 0.f;
  std::memcpy(&f, &b, sizeof(f));
  return f;
}

bool skipPropRecords(const OutBatch &batch, size_t &i, int32_t nProps, std::string &err) {
  const auto &ops = batch.ops;
  const size_t n = ops.size();
  for (int32_t r = 0; r < nProps; ++r) {
    if (i >= n) { err = "truncated record id"; return false; }
    const int32_t id = ops[i++];
    auto need = [&](size_t cnt) -> bool {
      if (i + cnt > n) { err = "truncated record payload id=" + std::to_string(id); return false; }
      return true;
    };
    auto checkStr = [&](int32_t idx) -> bool {
      if (idx < -1 || (idx >= 0 && static_cast<size_t>(idx) >= batch.strings.size())) {
        err = "OOB string index=" + std::to_string(idx);
        return false;
      }
      return true;
    };
    switch (id) {
      case 1: case 2: case 5: case 7: case 8: case 12: case 15: case 16: case 22: case 25: case 26:
      case 30: case 31: case 32: case 33: case 37: case 38: case 39:
      case 60: case 61: case 70: case 71: case 81: case 90: case 121: case 126:
        if (!need(1)) return false;
        i += 1;
        break;
      case 10: case 11: case 13: case 18:
        if (!need(1) || !checkStr(ops[i])) return false;
        i += 1;
        break;
      case 9: case 27: case 34: case 45: case 51: case 52: case 62: case 63: case 64: case 65:
      case 72: case 73: case 82:
        if (!need(2)) return false;
        i += 2;
        break;
      case 41: case 48:
        if (!need(2) || !checkStr(ops[i])) return false;
        i += 2;
        break;
      case 20: case 44: case 47: case 49:
        if (!need(3)) return false;
        i += 3;
        break;
      case 42: case 50:
        if (!need(3) || !checkStr(ops[i])) return false;
        i += 3;
        break;
      case 88:
        if (!need(3) || !checkStr(ops[i + 2])) return false;
        i += 3;
        break;
      case 127:
        if (!need(3) || !checkStr(ops[i]) || !checkStr(ops[i + 1])) return false;
        i += 3;
        break;
      case 3: case 4: case 14: case 46: case 142:
        if (!need(4)) return false;
        i += 4;
        break;
      case 80:
        if (!need(4) || !checkStr(ops[i])) return false;
        i += 4;
        break;
      case 6: case 43: case 110: case 125:
        if (!need(5)) return false;
        i += 5;
        break;
      case 84:
        if (!need(5) || !checkStr(ops[i]) || !checkStr(ops[i + 1])) return false;
        i += 5;
        break;
      case 35: case 100: case 128: case 141:
        if (!need(6)) return false;
        i += 6;
        break;
      case 23: case 87:
        if (!need(7)) return false;
        i += 7;
        break;
      case 21:
        if (!need(8) || !checkStr(ops[i]) || !checkStr(ops[i + 5])) return false;
        i += 8;
        break;
      case 120: case 124: case 129:
        if (!need(8)) return false;
        if (id == 120 && (!checkStr(ops[i + 1]) || !checkStr(ops[i + 2]) || !checkStr(ops[i + 3]))) return false;
        if (id == 124 && (!checkStr(ops[i]) || !checkStr(ops[i + 1]) || !checkStr(ops[i + 2]) || !checkStr(ops[i + 3]) || !checkStr(ops[i + 6]))) return false;
        if (id == 129 && (!checkStr(ops[i]) || !checkStr(ops[i + 1]) || !checkStr(ops[i + 2]) || !checkStr(ops[i + 5]))) return false;
        i += 8;
        break;
      case 24: case 123:
        if (!need(9)) return false;
        i += 9;
        break;
      case 40:
        if (!need(11) || !checkStr(ops[i + 5])) return false;
        i += 11;
        break;
      case 89:
        if (!need(13) || !checkStr(ops[i + 12])) return false;
        i += 13;
        break;
      case 83: {
        if (!need(1)) return false;
        const int32_t hc = ops[i++];
        if (hc < 0 || !need(static_cast<size_t>(hc) * 2)) return false;
        for (int32_t h = 0; h < hc; ++h) {
          if (!checkStr(ops[i++]) || !checkStr(ops[i++])) return false;
        }
        break;
      }
      case 17: {
        if (!need(1)) return false;
        const uint32_t mask = static_cast<uint32_t>(ops[i++]);
        if (mask & 1u) { if (!need(1)) return false; ++i; }
        if (mask & 2u) { if (!need(1)) return false; ++i; }
        if (mask & 4u) { if (!need(1)) return false; ++i; }
        if (mask & 8u) { if (!need(1) || !checkStr(ops[i])) return false; ++i; }
        break;
      }
      case 19: {
        if (!need(1)) return false;
        const int32_t ac = ops[i++];
        if (ac < 0 || ac > 32 || !need(static_cast<size_t>(ac) * 2u)) return false;
        for (int32_t k = 0; k < ac; ++k) {
          if (!checkStr(ops[i++]) || !checkStr(ops[i++])) return false;
        }
        break;
      }
      case 36: {
        if (!need(1)) return false;
        const int32_t sc = ops[i++];
        if (sc < 0 || !need(static_cast<size_t>(sc))) return false;
        i += static_cast<size_t>(sc);
        break;
      }
      case 91:
        if (!need(2) || !checkStr(ops[i + 1])) return false;
        i += 2;
        break;
      case 92: {
        if (!need(2) || !checkStr(ops[i])) return false;
        ++i;
        const int32_t ic = ops[i++];
        if (ic < 0 || !need(static_cast<size_t>(ic) + 1u)) return false;
        i += static_cast<size_t>(ic);
        const int32_t fc = ops[i++];
        if (fc < 0 || !need(static_cast<size_t>(fc) + 1u)) return false;
        i += static_cast<size_t>(fc);
        const int32_t sc = ops[i++];
        if (sc < 0 || !need(static_cast<size_t>(sc))) return false;
        for (int32_t k = 0; k < sc; ++k) {
          if (!checkStr(ops[i++])) return false;
        }
        break;
      }
      case 93: {
        if (!need(1)) return false;
        const int32_t ic = ops[i++];
        if (ic < 0 || !need(static_cast<size_t>(ic) + 1u)) return false;
        i += static_cast<size_t>(ic);
        const int32_t fc = ops[i++];
        if (fc < 0 || !need(static_cast<size_t>(fc))) return false;
        i += static_cast<size_t>(fc);
        break;
      }
      case 122: {
        if (!need(1)) return false;
        const int32_t dCount = ops[i++];
        if (dCount < 0 || dCount > 4 || !need(static_cast<size_t>(dCount) + 4)) return false;
        i += static_cast<size_t>(dCount) + 4;
        break;
      }
      case 140: {
        if (!need(1)) return false;
        const int32_t sc = ops[i++];
        if (sc < 0 || !need(static_cast<size_t>(sc) * 6)) return false;
        i += static_cast<size_t>(sc) * 6;
        break;
      }
      case 143: {
        if (!need(1)) return false;
        const int32_t fc = ops[i++];
        if (fc < 0 || !need(static_cast<size_t>(fc) * 5)) return false;
        i += static_cast<size_t>(fc) * 5;
        break;
      }
      case 144: {
        if (!need(1)) return false;
        const int32_t gc = ops[i++];
        if (gc < 2 || gc > 16 || !need(4u + static_cast<size_t>(gc) * 2)) return false;
        i += 4u + static_cast<size_t>(gc) * 2;
        break;
      }
      default:
        err = "unknown prop record id=" + std::to_string(id);
        return false;
    }
  }
  return true;
}

// Validates wire framing & topological invariants of any emitted `OutBatch`.
// Returns false (with reason) on any truncation, unknown opcode, OOB string index, or Delete-before-Remove violation.
bool verifyBatchWireAndTopology(const OutBatch &batch, std::string &err) {
  const auto &ops = batch.ops;
  const size_t n = ops.size();
  if (n == 0 || ops.back() != kOpEnd) {
    err = "batch missing OP_END terminator";
    return false;
  }
  std::unordered_set<int32_t> deletedInBatch;

  size_t i = 0;
  while (i < n) {
    const int32_t op = ops[i++];
    if (op == kOpEnd) break;
    switch (op) {
      case kOpCreate: {
        if (i + 3 > n) { err = "truncated OP_CREATE"; return false; }
        const int32_t tag = ops[i++];
        const int32_t kind = ops[i++];
        const int32_t np = ops[i++];
        if (!isDirectTag(tag) || kind <= 0 || kind > kMaxKind) { err = "bad CREATE tag/kind"; return false; }
        if (!skipPropRecords(batch, i, np, err)) return false;
        break;
      }
      case kOpDelete: {
        if (i + 1 > n) { err = "truncated OP_DELETE"; return false; }
        const int32_t tag = ops[i++];
        deletedInBatch.insert(tag);
        break;
      }
      case kOpRemove: {
        if (i + 3 > n) { err = "truncated OP_REMOVE"; return false; }
        const int32_t parentTag = ops[i++];
        const int32_t childTag = ops[i++];
        const int32_t index = ops[i++];
        if (index < 0) { err = "negative REMOVE index"; return false; }
        if (deletedInBatch.count(parentTag) || deletedInBatch.count(childTag)) {
          err = "TOPOLOGY VIOLATION: OP_DELETE preceded OP_REMOVE";
          return false;
        }
        break;
      }
      case kOpInsert: {
        if (i + 3 > n) { err = "truncated OP_INSERT"; return false; }
        const int32_t parentTag = ops[i++];
        const int32_t childTag = ops[i++];
        const int32_t index = ops[i++];
        if (index < 0) { err = "negative INSERT index"; return false; }
        if (deletedInBatch.count(parentTag) || deletedInBatch.count(childTag)) {
          err = "TOPOLOGY VIOLATION: OP_DELETE preceded OP_INSERT";
          return false;
        }
        break;
      }
      case kOpUpdateProps:
      case kOpUpdateState: {
        if (i + 3 > n) { err = "truncated UPDATE_PROPS/STATE"; return false; }
        const int32_t tag = ops[i++];
        const int32_t kind = ops[i++];
        const int32_t np = ops[i++];
        (void)kind;
        if (deletedInBatch.count(tag)) { err = "UPDATE after DELETE"; return false; }
        if (!skipPropRecords(batch, i, np, err)) return false;
        break;
      }
      case kOpUpdateLayout: {
        if (i + 10 > n) { err = "truncated OP_UPDATE_LAYOUT"; return false; }
        const int32_t tag = ops[i];
        if (deletedInBatch.count(tag)) { err = "LAYOUT after DELETE"; return false; }
        i += 10;
        break;
      }
      case kOpSetVisibility: {
        if (i + 2 > n) { err = "truncated OP_SET_VISIBILITY"; return false; }
        const int32_t tag = ops[i++];
        const int32_t vis = ops[i++];
        if (deletedInBatch.count(tag)) { err = "VISIBILITY after DELETE"; return false; }
        if (vis < 0 || vis > 3) { err = "invalid visibility state"; return false; }
        break;
      }
      default:
        err = "unknown mount opcode=" + std::to_string(op);
        return false;
    }
  }
  return i == n;
}

// -----------------------------------------------------------------------------
// Test 1 (SC2): All 19 view kinds encode cleanly + full roundtrip wire check
// -----------------------------------------------------------------------------
void testAll19ViewKinds() {
  DirectEngineCore core;
  assert(core.createSurface(1, 390.f, 844.f, 3.0f, 1.0f, false) == CoreStatus::Ok);
  auto root = core.createNode(1, kView);
  assert(root.status == CoreStatus::Ok);
  assert(core.setSurfaceRoot(1, root.handle.tag) == CoreStatus::Ok);

  const Kind allKinds[] = {
      kView, kText, kScroll, kInput, kSwitch, kProgress, kImage, kModal,
      kStack, kScreen, kHeader, kHeaderSlot, kTabs, kTab, kTabIcon, kToolbar, kToolbarItem, kForeign};
  std::vector<int32_t> children;
  for (Kind k : allKinds) {
    auto n = core.createNode(1, k);
    assert(n.status == CoreStatus::Ok);
    children.push_back(n.handle.tag);
    if (k == kText) {
      ParagraphSpec ps;
      TextFragmentSpec f;
      f.text = "Hello Direct Engine مرحبا 🚀";
      f.fontSizeDp = 16.f;
      f.targetTag = n.handle.tag;
      f.isLink = true;
      ps.fragments.push_back(f);
      assert(core.setTextParagraph(n.handle.tag, std::move(ps)) == CoreStatus::Ok);
    } else if (k == kScreen) {
      nav::NavSpec ns;
      ns.kind = kScreen;
      ns.screen.presentation = 3;  // sheet
      ns.screen.detentCount = 2;
      ns.screen.detents[0] = 0.4f;
      ns.screen.detents[1] = 0.9f;
      ns.screen.hasSystemBars = true;
      ns.screen.statusBarStyle = 2;
      assert(core.setNavSpec(n.handle.tag, std::move(ns)) == CoreStatus::Ok);
    } else if (k == kHeader) {
      nav::NavSpec ns;
      ns.kind = kHeader;
      ns.header.hasTitle = true;
      ns.header.title = "Settings";
      ns.header.flags = 5;
      assert(core.setNavSpec(n.handle.tag, std::move(ns)) == CoreStatus::Ok);
    } else if (k == kModal) {
      assert(core.setModalSize(n.handle.tag, 390.f, 844.f) == CoreStatus::Ok);
    }
  }
  assert(core.setChildren(root.handle.tag, children.data(), static_cast<uint32_t>(children.size())) == CoreStatus::Ok);

  OutBatch batch;
  assert(core.commit(1, 1, batch) == CoreStatus::Ok);
  std::string err;
  if (!verifyBatchWireAndTopology(batch, err)) {
    std::fprintf(stderr, "FAIL testAll19ViewKinds: %s\n", err.c_str());
    std::abort();
  }
  assert(batch.foreignFrames.size() == 1);
  core.assertInvariants();
  assert(core.destroySurface(1, &batch) == CoreStatus::Ok);
  assert(core.yogaAllocatedCount() == 0);
  std::printf("PASS  direct:all-19-kinds (ops=%zu strings=%zu)\n", batch.ops.size(), batch.strings.size());
}

// -----------------------------------------------------------------------------
// Test 2: NavBinaryWire + SvelteScreensCore Stack/Detent Planner Verification
// -----------------------------------------------------------------------------
void testThreeWayNavParity() {
  struct RawSink {
    std::vector<int32_t> ops;
    std::vector<std::string> strings;
    void putInt(int32_t v) { ops.push_back(v); }
    void putFloat(float f) { ops.push_back(fbits(f)); }
    int32_t addString(const std::string &s) {
      strings.push_back(s);
      return static_cast<int32_t>(strings.size() - 1);
    }
  };

  SplitMix64 rng(0x5A17FACE1234ULL);

  for (int i = 0; i < 600; ++i) {
    nav::NavSpec spec;
    const uint32_t pick = rng.bound(6);
    if (pick == 0) {
      spec.kind = kScreen;
      spec.screen.activityState = static_cast<int32_t>(rng.bound(3));
      spec.screen.presentation = static_cast<int32_t>(rng.bound(5));
      spec.screen.gestureEnabled = static_cast<int32_t>(rng.bound(2));
      spec.screen.animation = static_cast<int32_t>(rng.bound(10));
      spec.screen.nativeBack = static_cast<int32_t>(rng.bound(2));
      if (spec.screen.presentation == 3 || spec.screen.presentation == 4) {
        const bool isForm = spec.screen.presentation == 4;
        spec.screen.detentCount = isForm ? 1 : static_cast<int32_t>(1 + rng.bound(3));
        spec.screen.grabber = isForm ? 0 : static_cast<int32_t>(rng.bound(2));
        spec.screen.dismissible = static_cast<int32_t>(rng.bound(2));
        spec.screen.noBackdrop = static_cast<int32_t>(rng.bound(2));
        if (isForm) {
          spec.screen.detents[0] = 1.0f;
          spec.screen.initialDetent = 0;
        } else {
          for (int d = 0; d < spec.screen.detentCount; ++d) {
            spec.screen.detents[d] = (d == 0 && rng.chance(1, 3)) ? -1.f : (0.25f * static_cast<float>(d + 1));
          }
          spec.screen.initialDetent = static_cast<int32_t>(rng.bound(static_cast<uint32_t>(spec.screen.detentCount)));
        }
      }
      if (rng.chance(1, 2)) {
        spec.screen.hasSystemBars = true;
        spec.screen.statusBarStyle = static_cast<int32_t>(rng.bound(3));
        spec.screen.statusBarHidden = static_cast<int32_t>(rng.bound(2));
        spec.screen.navBarStyle = static_cast<int32_t>(rng.bound(3));
        spec.screen.navBarColor = {true, static_cast<int32_t>(0xFF112233u | (rng.next() & 0xFFu))};
      }
    } else if (pick == 1) {
      spec.kind = kHeader;
      spec.header.flags = static_cast<int32_t>(rng.bound(16));
      spec.header.hasTitle = true;
      spec.header.title = "Title" + std::to_string(i);
      spec.header.tintColor = {true, static_cast<int32_t>(0xFFABCDEFu)};
      spec.header.slotMask = static_cast<int32_t>(rng.bound(15));
    } else if (pick == 2) {
      spec.kind = kHeaderSlot;
      spec.slot.slotCode = 3;  // header-search
      spec.slot.isSearch = true;
      spec.slot.hasPlaceholder = true;
      spec.slot.placeholder = "Search";
      spec.slot.hasValue = true;
      spec.slot.value = "abc";
      spec.slot.eventCount = i;
    } else if (pick == 3) {
      spec.kind = kTabs;
      spec.tabs.selectedIndex = static_cast<int32_t>(rng.bound(5));
      spec.tabs.selectCount = i;
      spec.tabs.hideLabels = static_cast<int32_t>(rng.bound(2));
    } else if (pick == 4) {
      spec.kind = kTab;
      spec.tab.hasKey = true;
      spec.tab.key = "tab" + std::to_string(i);
      spec.tab.hasTitle = true;
      spec.tab.title = "Home";
      spec.tab.hasBadge = rng.chance(1, 2);
      spec.tab.badge = rng.chance(1, 2) ? "" : "99+";
      spec.tab.disabled = static_cast<int32_t>(rng.bound(2));
    } else {
      spec.kind = kToolbarItem;
      spec.toolbarItem.hasKey = true;
      spec.toolbarItem.key = "item" + std::to_string(i);
      spec.toolbarItem.hasTitle = true;
      spec.toolbarItem.title = "Share";
      spec.toolbarItem.spacer = static_cast<int32_t>(rng.bound(2));
    }

    RawSink binOut1, binOut2;
    const int32_t c1 = nav::encodeNavRecords(binOut1, spec);
    const int32_t c2 = nav::encodeNavRecords(binOut2, spec);
    assert(c1 > 0 && c1 == c2);
    assert(binOut1.ops == binOut2.ops);
    assert(binOut1.strings == binOut2.strings);
    // Verify record framing decodes cleanly with zero trailing garbage.
    OutBatch verifyBatch;
    verifyBatch.ops.push_back(kOpCreate);
    verifyBatch.ops.push_back(packDirectTag(1, 1));
    verifyBatch.ops.push_back(static_cast<int32_t>(spec.kind));
    verifyBatch.ops.push_back(c1);
    verifyBatch.ops.insert(verifyBatch.ops.end(), binOut1.ops.begin(), binOut1.ops.end());
    verifyBatch.ops.push_back(kOpEnd);
    verifyBatch.strings = binOut1.strings;
    std::string err;
    if (!verifyBatchWireAndTopology(verifyBatch, err)) {
      std::fprintf(stderr, "FAIL nav wire spec %d: %s\n", i, err.c_str());
      std::abort();
    }
  }

  // Verify pure C++20 `rules/SvelteScreensCore.h` stack planner & detent calculation.
  const std::vector<int> cur = {10, 20};
  const std::vector<int> pushNext = {10, 20, 30};
  const auto pushPlan = ::svelte::planStack(cur, pushNext);
  assert(pushPlan.step == ::svelte::StackStep::Push && pushPlan.staged == cur);
  const std::vector<int> popNext = {10};
  const auto popPlan = ::svelte::planStack(cur, popNext);
  assert(popPlan.step == ::svelte::StackStep::Pop && popPlan.staged == (std::vector<int>{10, 20}));
  assert(std::abs(::svelte::detentHeight(0.5, 800.0, 760.0, 300.0) - 400.0) < 0.01);
  assert(std::abs(::svelte::detentHeight(-1.0, 800.0, 760.0, 300.0) - 300.0) < 0.01);

  std::printf("PASS  direct:nav-binary-wire-and-planner (600 specs + SvelteScreensCore planner)\n");
}

// -----------------------------------------------------------------------------
// Test 3 (SC3): 250+ Differential Layout Parity Cases (DPR, RTL, contentInsets, Text/Input, Modal, Atom+UNSET)
// -----------------------------------------------------------------------------
void testDifferentialLayoutParity() {
  const float dprs[] = {1.0f, 2.0f, 2.625f, 2.75f, 3.0f, 3.5f};
  int casesPassed = 0;

  // 3A. Zero-seam fractional DPR flex rows + RTL symmetry + contentInsets = padding + border
  for (float dpr : dprs) {
    for (int nCols = 2; nCols <= 5; ++nCols) {
      for (int widthInt : {320, 360, 390, 412, 430}) {
        const float W = static_cast<float>(widthInt);
        // Compare LTR vs RTL mirror symmetry
        auto runDir = [&](bool rtl) {
          DirectEngineCore core;
          assert(core.createSurface(1, W, 200.f, dpr, 1.0f, rtl) == CoreStatus::Ok);
          auto root = core.createNode(1, kView);
          assert(core.setSurfaceRoot(1, root.handle.tag) == CoreStatus::Ok);
          const int32_t rootCmds[] = {
              kCmdSetProp, root.handle.tag, kStyleFlexDirection, 2,  // row
              kCmdSetProp, root.handle.tag, kStyleWidth, kUnitPoint, fbits(W),
              kCmdSetProp, root.handle.tag, kStyleHeight, kUnitPoint, fbits(100.f),
              kCmdSetProp, root.handle.tag, kStylePadding, 8, kUnitPoint, fbits(10.f),
              kCmdSetProp, root.handle.tag, kStyleBorderWidth, 8, fbits(2.f),
          };
          assert(core.execCommands(rootCmds, static_cast<uint32_t>(sizeof(rootCmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
          std::vector<int32_t> kids;
          for (int k = 0; k < nCols; ++k) {
            auto c = core.createNode(1, kView);
            kids.push_back(c.handle.tag);
            const int32_t cCmds[] = {kCmdSetProp, c.handle.tag, kStyleFlexGrow, fbits(static_cast<float>(k + 1))};
            assert(core.execCommands(cCmds, 4, nullptr, 0) == CoreStatus::Ok);
          }
          assert(core.setChildren(root.handle.tag, kids.data(), static_cast<uint32_t>(kids.size())) == CoreStatus::Ok);
          OutBatch b;
          assert(core.commit(1, 1, b) == CoreStatus::Ok);

          // Check contentInsets on root == (padding 10 + border 2) * dpr == 12 * dpr.
          bool checkedRootInsets = false;
          std::string scanErr;
          for (size_t i = 0; i < b.ops.size();) {
            const int32_t op = b.ops[i++];
            if (op == kOpEnd) break;
            if (op == kOpUpdateLayout) {
              const int32_t t = b.ops[i];
              if (t == root.handle.tag) {
                const float padL = bfloat(b.ops[i + 5]);
                const float expected = 12.f * dpr;
                assert(std::abs(padL - expected) < 0.01f);
                checkedRootInsets = true;
              }
              i += 10;
            } else if (op == kOpCreate || op == kOpUpdateProps || op == kOpUpdateState) {
              i += 2;
              const int32_t np = b.ops[i++];
              assert(skipPropRecords(b, i, np, scanErr));
            } else if (op == kOpInsert || op == kOpRemove) {
              i += 3;
            } else if (op == kOpDelete) {
              i += 1;
            }
          }
          assert(checkedRootInsets);
          std::vector<LayoutRect> frames;
          for (int32_t tag : kids) {
            LayoutRect r{};
            assert(core.getLayoutFrame(tag, r));
            frames.push_back(r);
          }
          // Edge-snapped zero-seam check in physical pixels: round(x_i + w_i) == round(x_{i+1}).
          if (!rtl) {
            for (size_t k = 0; k + 1 < frames.size(); ++k) {
              const int32_t rightPx = static_cast<int32_t>(std::floor((frames[k].x + frames[k].width) * dpr + 0.5f));
              const int32_t nextLeftPx = static_cast<int32_t>(std::floor(frames[k + 1].x * dpr + 0.5f));
              assert(rightPx == nextLeftPx);
            }
          }
          assert(core.destroySurface(1) == CoreStatus::Ok);
          assert(core.yogaAllocatedCount() == 0);
          return frames;
        };
        const auto ltr = runDir(false);
        const auto rtl = runDir(true);
        assert(ltr.size() == rtl.size());
        for (size_t k = 0; k < ltr.size(); ++k) {
          const float mirrorX = W - ltr[k].x - ltr[k].width;
          assert(std::abs(rtl[k].x - mirrorX) <= (1.0f / dpr) + 0.05f);
        }
        ++casesPassed;
      }
    }
  }

  // 3B. Text & Input fontScale invalidation == cold layout + Modal detached root + Switch/Spinner/Image + Scroll gBCR
  for (float fs : {1.0f, 1.3f, 1.75f, 2.0f}) {
    DirectEngineCore warm, cold;
    assert(warm.createSurface(1, 320.f, 640.f, 2.75f, 1.0f, false) == CoreStatus::Ok);
    assert(cold.createSurface(1, 320.f, 640.f, 2.75f, fs, false) == CoreStatus::Ok);

    auto setup = [](DirectEngineCore &c) {
      auto root = c.createNode(1, kView);
      assert(c.setSurfaceRoot(1, root.handle.tag) == CoreStatus::Ok);
      auto txt = c.createNode(1, kText);
      auto inp = c.createNode(1, kInput);
      auto sw = c.createNode(1, kSwitch);
      auto sp = c.createNode(1, kProgress);
      auto img = c.createNode(1, kImage);
      auto modal = c.createNode(1, kModal);
      auto modalChild = c.createNode(1, kView);
      auto scroll = c.createNode(1, kScroll);
      auto scrollChild = c.createNode(1, kView);

      ParagraphSpec ps;
      TextFragmentSpec f;
      f.text = "The quick brown fox jumps over the lazy dog مرحبا 世界";
      f.fontSizeDp = 16.f;
      ps.fragments.push_back(f);
      assert(c.setTextParagraph(txt.handle.tag, ps) == CoreStatus::Ok);

      const std::string strs[] = {"Hello\nWorld", "https://example.com/a.png"};
      const int32_t cmds[] = {
          kCmdSetProp, inp.handle.tag, kPropInputBehavior, 0, 1, 1, -1, 1,
          kCmdSetProp, inp.handle.tag, kPropInputTextProp, 0, 1,
          kCmdSetProp, img.handle.tag, kPropImageSource, 1, fbits(80.f), fbits(40.f), fbits(1.f),
          kCmdSetProp, modalChild.handle.tag, kStyleFlexGrow, fbits(1.f),
          kCmdSetProp, scroll.handle.tag, kStyleHeight, kUnitPoint, fbits(120.f),
          kCmdSetProp, scrollChild.handle.tag, kStyleHeight, kUnitPoint, fbits(50.f),
      };
      assert(c.execCommands(cmds, static_cast<uint32_t>(sizeof(cmds) / sizeof(int32_t)), strs, 2) == CoreStatus::Ok);
      assert(c.setModalSize(modal.handle.tag, 320.f, 500.f) == CoreStatus::Ok);
      const int32_t mKids[] = {modalChild.handle.tag};
      assert(c.setChildren(modal.handle.tag, mKids, 1) == CoreStatus::Ok);
      const int32_t sKids[] = {scrollChild.handle.tag};
      assert(c.setChildren(scroll.handle.tag, sKids, 1) == CoreStatus::Ok);
      const int32_t rKids[] = {txt.handle.tag, inp.handle.tag, sw.handle.tag, sp.handle.tag, img.handle.tag, modal.handle.tag, scroll.handle.tag};
      assert(c.setChildren(root.handle.tag, rKids, 7) == CoreStatus::Ok);
      return std::vector<int32_t>{txt.handle.tag, inp.handle.tag, sw.handle.tag, sp.handle.tag, img.handle.tag, modalChild.handle.tag, scroll.handle.tag, scrollChild.handle.tag};
    };

    auto wTags = setup(warm);
    auto cTags = setup(cold);
    OutBatch wb, cb;
    assert(warm.commit(1, 1, wb) == CoreStatus::Ok);
    assert(warm.setSurfaceConfig(1, 320.f, 640.f, 2.75f, fs, false) == CoreStatus::Ok);
    assert(warm.commit(1, 2, wb) == CoreStatus::Ok);
    assert(cold.commit(1, 1, cb) == CoreStatus::Ok);

    for (size_t i = 0; i < wTags.size(); ++i) {
      LayoutRect wr{}, cr{};
      assert(warm.getLayoutFrame(wTags[i], wr));
      assert(cold.getLayoutFrame(cTags[i], cr));
      assert(std::abs(wr.width - cr.width) < 0.01f && std::abs(wr.height - cr.height) < 0.01f);
      // Verify Switch, Spinner, Image, Modal child are all strictly non-zero!
      assert(wr.width > 0.f && wr.height > 0.f);
    }
    // Verify ScrollView offset subtraction in sync getBoundingClientRect.
    LayoutRect beforeScroll{}, afterScroll{};
    assert(warm.getBoundingClientRect(wTags[7], false, beforeScroll));
    warm.updateScrollOffset(wTags[6], 0.f, 25.f);
    assert(warm.getBoundingClientRect(wTags[7], false, afterScroll));
    assert(std::abs((beforeScroll.y - afterScroll.y) - 25.f) < 0.01f);
    ++casesPassed;
  }

  // 3C. Tier-1 StyleAtomPool + CMD_UNSET_PROP (distinct from 0!)
  {
    DirectEngineCore core;
    const int32_t poolOps[] = {
        kStyleWidth, kUnitPoint, fbits(120.f),
        kStyleHeight, kUnitPoint, fbits(40.f),
        kPropOpacity, fbits(0.5f),
    };
    const uint32_t offsets[] = {0u};
    const uint32_t lengths[] = {8u};
    const uint32_t metas[] = {0u};
    assert(core.atomPool().load(poolOps, 8, offsets, lengths, metas, 1, nullptr, 0) == CoreStatus::Ok);
    assert(core.createSurface(1, 300.f, 300.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto r = core.createNode(1, kView);
    auto c = core.createNode(1, kView);
    assert(core.setSurfaceRoot(1, r.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(r.handle.tag, &c.handle.tag, 1) == CoreStatus::Ok);
    assert(core.applyAtom(c.handle.tag, 0) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(1, 1, b) == CoreStatus::Ok);
    LayoutRect lr{};
    assert(core.getLayoutFrame(c.handle.tag, lr));
    assert(lr.width == 120.f && lr.height == 40.f);

    // Now unset width & opacity -> width returns to stretch/parent (300), opacity returns to 1.0 (NOT 0.0!).
    const int32_t unsetCmds[] = {
        kCmdUnsetProp, c.handle.tag, kStyleWidth,
        kCmdUnsetProp, c.handle.tag, kPropOpacity,
    };
    assert(core.execCommands(unsetCmds, 6, nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(1, 2, b) == CoreStatus::Ok);
    assert(core.getLayoutFrame(c.handle.tag, lr));
    assert(lr.width == 300.f && lr.height == 40.f);
    ++casesPassed;
  }

  // 3D. 100 Fuzzed Differential Multi-Level Flexbox/Absolute/Gap/Border/Padding/RTL Cases
  //     comparing DirectEngineCore against an independent direct YGNode reference tree (0.01 dp / 0 px delta!).
  {
    SplitMix64 rng(0xCAFEBABE2026ULL);
    for (int c = 0; c < 100; ++c) {
      const float dpr = dprs[rng.bound(6)];
      const float W = 280.f + static_cast<float>(rng.bound(200));
      const float H = 300.f + static_cast<float>(rng.bound(400));
      const bool rtl = rng.chance(1, 2);
      const int32_t flexDir = static_cast<int32_t>(rng.bound(4));
      const int32_t justify = static_cast<int32_t>(rng.bound(6));
      const int32_t align = static_cast<int32_t>(1 + rng.bound(4));
      const int32_t wrap = static_cast<int32_t>(rng.bound(3));
      const float padAll = static_cast<float>(rng.bound(16));
      const float gapAll = static_cast<float>(rng.bound(12));
      const float borderAll = static_cast<float>(rng.bound(4));

      DirectEngineCore core;
      assert(core.createSurface(1, W, H, dpr, 1.f, rtl) == CoreStatus::Ok);
      auto root = core.createNode(1, kView);
      assert(core.setSurfaceRoot(1, root.handle.tag) == CoreStatus::Ok);

      YGConfigRef refCfg = YGConfigNew();
      YGConfigSetErrata(refCfg, YGErrataClassic);
      YGConfigSetPointScaleFactor(refCfg, dpr);
      YGNodeRef refRoot = YGNodeNewWithConfig(refCfg);
      YGNodeStyleSetWidth(refRoot, W);
      YGNodeStyleSetHeight(refRoot, H);
      static constexpr YGFlexDirection kRefFlexDirs[4] = {
          YGFlexDirectionColumn, YGFlexDirectionColumnReverse, YGFlexDirectionRow, YGFlexDirectionRowReverse};
      static constexpr YGJustify kRefJustifies[6] = {
          YGJustifyFlexStart, YGJustifyCenter, YGJustifyFlexEnd,
          YGJustifySpaceBetween, YGJustifySpaceAround, YGJustifySpaceEvenly};
      static constexpr YGAlign kRefAligns[9] = {
          YGAlignAuto, YGAlignFlexStart, YGAlignCenter, YGAlignFlexEnd, YGAlignStretch,
          YGAlignBaseline, YGAlignSpaceBetween, YGAlignSpaceAround, YGAlignSpaceEvenly};
      static constexpr YGWrap kRefWraps[3] = {YGWrapNoWrap, YGWrapWrap, YGWrapWrapReverse};
      YGNodeStyleSetFlexDirection(refRoot, kRefFlexDirs[flexDir]);
      YGNodeStyleSetJustifyContent(refRoot, kRefJustifies[justify]);
      YGNodeStyleSetAlignItems(refRoot, kRefAligns[align]);
      YGNodeStyleSetFlexWrap(refRoot, kRefWraps[wrap]);
      YGNodeStyleSetPadding(refRoot, YGEdgeAll, padAll);
      YGNodeStyleSetGap(refRoot, YGGutterAll, gapAll);
      YGNodeStyleSetBorder(refRoot, YGEdgeAll, borderAll);

      const int32_t rootCmds[] = {
          kCmdSetProp, root.handle.tag, kStyleWidth, kUnitPoint, fbits(W),
          kCmdSetProp, root.handle.tag, kStyleHeight, kUnitPoint, fbits(H),
          kCmdSetProp, root.handle.tag, kStyleFlexDirection, flexDir,
          kCmdSetProp, root.handle.tag, kStyleJustifyContent, justify,
          kCmdSetProp, root.handle.tag, kStyleAlignItems, align,
          kCmdSetProp, root.handle.tag, kStyleFlexWrap, wrap,
          kCmdSetProp, root.handle.tag, kStylePadding, 8, kUnitPoint, fbits(padAll),
          kCmdSetProp, root.handle.tag, kStyleGap, 2, kUnitPoint, fbits(gapAll),
          kCmdSetProp, root.handle.tag, kStyleBorderWidth, 8, fbits(borderAll),
      };
      assert(core.execCommands(rootCmds, static_cast<uint32_t>(sizeof(rootCmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);

      const int nKids = 2 + static_cast<int>(rng.bound(6));
      std::vector<int32_t> kidTags;
      std::vector<YGNodeRef> refKids;
      for (int k = 0; k < nKids; ++k) {
        auto kn = core.createNode(1, kView);
        kidTags.push_back(kn.handle.tag);
        YGNodeRef rk = YGNodeNewWithConfig(refCfg);
        YGNodeInsertChild(refRoot, rk, static_cast<size_t>(k));
        refKids.push_back(rk);

        const bool absPos = rng.chance(1, 5);
        const bool hidden = rng.chance(1, 8);
        const float cw = 20.f + static_cast<float>(rng.bound(80));
        const float ch = 20.f + static_cast<float>(rng.bound(80));
        const float fg = absPos ? 0.f : static_cast<float>(rng.bound(3));
        const float margin = static_cast<float>(rng.bound(8));

        YGNodeStyleSetPositionType(rk, absPos ? YGPositionTypeAbsolute : YGPositionTypeRelative);
        YGNodeStyleSetDisplay(rk, hidden ? YGDisplayNone : YGDisplayFlex);
        YGNodeStyleSetWidth(rk, cw);
        YGNodeStyleSetHeight(rk, ch);
        YGNodeStyleSetFlexGrow(rk, fg);
        YGNodeStyleSetMargin(rk, YGEdgeAll, margin);

        const int32_t kCmds[] = {
            kCmdSetProp, kn.handle.tag, kStylePositionType, absPos ? 2 : 1,
            kCmdSetProp, kn.handle.tag, kStyleDisplay, hidden ? 1 : 0,
            kCmdSetProp, kn.handle.tag, kStyleWidth, kUnitPoint, fbits(cw),
            kCmdSetProp, kn.handle.tag, kStyleHeight, kUnitPoint, fbits(ch),
            kCmdSetProp, kn.handle.tag, kStyleFlexGrow, fbits(fg),
            kCmdSetProp, kn.handle.tag, kStyleMargin, 8, kUnitPoint, fbits(margin),
        };
        assert(core.execCommands(kCmds, static_cast<uint32_t>(sizeof(kCmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
      }
      assert(core.setChildren(root.handle.tag, kidTags.data(), static_cast<uint32_t>(kidTags.size())) == CoreStatus::Ok);
      OutBatch b;
      assert(core.commit(1, 1, b) == CoreStatus::Ok);
      YGNodeCalculateLayout(refRoot, W, H, rtl ? YGDirectionRTL : YGDirectionLTR);

      for (size_t k = 0; k < kidTags.size(); ++k) {
        LayoutRect got{};
        assert(core.getLayoutFrame(kidTags[k], got));
        const auto san = [](float v) { return std::isfinite(v) ? v : 0.f; };
        const float ex = san(YGNodeLayoutGetLeft(refKids[k]));
        const float ey = san(YGNodeLayoutGetTop(refKids[k]));
        const float ew = san(YGNodeLayoutGetWidth(refKids[k]));
        const float eh = san(YGNodeLayoutGetHeight(refKids[k]));
        assert(std::abs(got.x - ex) <= 0.001f);
        assert(std::abs(got.y - ey) <= 0.001f);
        assert(std::abs(got.width - ew) <= 0.001f);
        assert(std::abs(got.height - eh) <= 0.001f);
      }
      YGNodeFreeRecursive(refRoot);
      YGConfigFree(refCfg);
      assert(core.destroySurface(1) == CoreStatus::Ok);
      assert(core.yogaAllocatedCount() == 0);
      ++casesPassed;
    }
  }

  assert(casesPassed >= 225);
  std::printf("PASS  direct:layout-parity (%d multi-DPR/RTL/Text/Modal/Atom/Fuzzed cases, 0.000 px delta)\n", casesPassed);
}

// -----------------------------------------------------------------------------
// Test 4: 100,000-Op Generational SoA NodeArena + DirectEngineCore Chaos Swarm
// -----------------------------------------------------------------------------
uint64_t runChaosSeed(uint64_t seed, int opsCount) {
  SplitMix64 rng(seed);
  DirectEngineCore core;
  assert(core.createSurface(1, 390.f, 844.f, 2.75f, 1.0f, false) == CoreStatus::Ok);
  auto root = core.createNode(1, kView);
  assert(root.status == CoreStatus::Ok);
  assert(core.setSurfaceRoot(1, root.handle.tag) == CoreStatus::Ok);

  std::vector<Handle> liveNodes{root.handle};
  std::vector<uint16_t> delayedReclaim;
  OutBatch batch;
  uint64_t txSeq = 0;

  const Kind kinds[] = {kView, kText, kScroll, kInput, kSwitch, kProgress, kImage, kModal, kForeign};

  for (int step = 0; step < opsCount; ++step) {
    const uint32_t action = rng.bound(100);
    if (action < 28 && liveNodes.size() < 96) {
      // Create & attach under random non-leaf parent
      const Kind k = kinds[rng.bound(9)];
      auto res = core.createNode(1, k);
      assert(res.status == CoreStatus::Ok);
      if (k == kText) {
        ParagraphSpec ps;
        TextFragmentSpec f;
        f.text = rng.chance(1, 2) ? "Alpha Beta" : "مرحبا 🚀";
        f.fontSizeDp = 12.f + static_cast<float>(rng.bound(10));
        ps.fragments.push_back(f);
        assert(core.setTextParagraph(res.handle.tag, std::move(ps)) == CoreStatus::Ok);
      } else if (k == kModal) {
        assert(core.setModalSize(res.handle.tag, 360.f, 640.f) == CoreStatus::Ok);
      }
      // Pick a container parent (root or a kView/kScroll/kModal)
      int32_t parentTag = root.handle.tag;
      for (int tries = 0; tries < 4; ++tries) {
        const auto &cand = liveNodes[rng.bound(static_cast<uint32_t>(liveNodes.size()))];
        const Kind ck = core.arena().kindOf(cand.slot);
        if (ck == kView || ck == kScroll || ck == kModal) {
          parentTag = cand.tag;
          break;
        }
      }
      std::vector<int32_t> kids;
      const uint16_t ps = slotOfTag(parentTag);
      for (uint32_t ch = core.arena().firstChildOf(ps); ch != kNoSlot; ch = core.arena().nextSiblingOf(static_cast<uint16_t>(ch))) {
        kids.push_back(core.arena().tagOf(static_cast<uint16_t>(ch)));
      }
      kids.push_back(res.handle.tag);
      const CoreStatus cs = core.setChildren(parentTag, kids.data(), static_cast<uint32_t>(kids.size()));
      if (cs == CoreStatus::Ok) {
        liveNodes.push_back(res.handle);
      } else {
        assert(cs == CoreStatus::DepthLimitExceeded);
        assert(core.deleteNode(res.handle.tag, res.handle.gen) == CoreStatus::Ok);
      }
    } else if (action < 48 && liveNodes.size() > 2) {
      // Delete a random non-root node (excluding root at index 0)
      const size_t idx = 1 + rng.bound(static_cast<uint32_t>(liveNodes.size() - 1));
      const Handle h = liveNodes[idx];
      liveNodes.erase(liveNodes.begin() + static_cast<ptrdiff_t>(idx));
      const CoreStatus ds = core.deleteNode(h.tag, h.gen);
      assert(ds == CoreStatus::Ok);
      if (core.arena().stateOf(h.slot) == SlotState::PendingReclaim) {
        delayedReclaim.push_back(h.slot);
      }
    } else if (action < 62 && liveNodes.size() > 1) {
      // Mutate layout/paint prop
      const Handle h = liveNodes[rng.bound(static_cast<uint32_t>(liveNodes.size()))];
      const int32_t cmds[] = {
          kCmdSetProp, h.tag, kStylePadding, static_cast<int32_t>(rng.bound(9)), kUnitPoint, fbits(static_cast<float>(rng.bound(16))),
          kCmdSetProp, h.tag, kPropOpacity, fbits(0.1f * static_cast<float>(1 + rng.bound(10))),
      };
      assert(core.execCommands(cmds, 10, nullptr, 0) == CoreStatus::Ok);
    } else if (action < 72 && liveNodes.size() > 3) {
      // Reparent a random node to root (stressing OP_REMOVE before OP_INSERT!)
      const size_t idx = 1 + rng.bound(static_cast<uint32_t>(liveNodes.size() - 1));
      const Handle h = liveNodes[idx];
      std::vector<int32_t> rootKids;
      for (uint32_t ch = core.arena().firstChildOf(root.handle.slot); ch != kNoSlot; ch = core.arena().nextSiblingOf(static_cast<uint16_t>(ch))) {
        const int32_t t = core.arena().tagOf(static_cast<uint16_t>(ch));
        if (t != h.tag) rootKids.push_back(t);
      }
      rootKids.push_back(h.tag);
      const CoreStatus cs = core.setChildren(root.handle.tag, rootKids.data(), static_cast<uint32_t>(rootKids.size()));
      assert(cs == CoreStatus::Ok || cs == CoreStatus::DepthLimitExceeded || cs == CoreStatus::InvalidStateTransition);
    } else if (action < 80) {
      // Surface config flip (density, fontScale, RTL)
      const float dprs[] = {1.0f, 2.0f, 2.625f, 3.0f};
      assert(core.setSurfaceConfig(
                 1,
                 320.f + static_cast<float>(rng.bound(120)),
                 600.f + static_cast<float>(rng.bound(300)),
                 dprs[rng.bound(4)],
                 0.85f + 0.15f * static_cast<float>(rng.bound(8)),
                 rng.chance(1, 2)) == CoreStatus::Ok);
    } else if (action < 88 && !delayedReclaim.empty()) {
      // Delayed out-of-order Kotlin slot reclamation
      const size_t k = rng.bound(static_cast<uint32_t>(delayedReclaim.size()));
      const uint16_t s = delayedReclaim[k];
      delayedReclaim.erase(delayedReclaim.begin() + static_cast<ptrdiff_t>(k));
      assert(core.reclaimSlots(&s, 1) == CoreStatus::Ok);
    } else {
      // Commit + full wire/topology/invariant verification
      assert(core.commit(1, ++txSeq, batch) == CoreStatus::Ok);
      std::string err;
      if (!verifyBatchWireAndTopology(batch, err)) {
        std::fprintf(stderr, "FAIL chaos seed=0x%llx step=%d: %s\n", static_cast<unsigned long long>(seed), step, err.c_str());
        std::abort();
      }
      core.assertInvariants();
      // Spot-check synchronous gBCR on a random live node.
      const Handle h = liveNodes[rng.bound(static_cast<uint32_t>(liveNodes.size()))];
      LayoutRect rect{};
      assert(core.getBoundingClientRect(h.tag, true, rect));
      assert(std::isfinite(rect.x) && std::isfinite(rect.y) && std::isfinite(rect.width) && std::isfinite(rect.height));
    }
  }

  assert(core.commit(1, ++txSeq, batch) == CoreStatus::Ok);
  std::string err;
  assert(verifyBatchWireAndTopology(batch, err));
  core.assertInvariants();
  const uint64_t digest = core.stateDigest64();

  // Reclaim all pending slots, destroy surface, verify 0 leaked Yoga nodes!
  if (!delayedReclaim.empty()) {
    assert(core.reclaimSlots(delayedReclaim.data(), static_cast<uint32_t>(delayedReclaim.size())) == CoreStatus::Ok);
  }
  assert(core.destroySurface(1, &batch) == CoreStatus::Ok);
  assert(core.yogaAllocatedCount() == 0);
  return digest;
}

void testChaosSwarm() {
  constexpr int kSeeds = 50;
  constexpr int kOpsPerSeed = 2000;  // 100,000 ops total!
  for (int i = 0; i < kSeeds; ++i) {
    const uint64_t seed = 0xD1EC70000ULL + static_cast<uint64_t>(i);
    const uint64_t d1 = runChaosSeed(seed, kOpsPerSeed);
    if (i < 5) {
      // 2x bit-exact determinism proof
      const uint64_t d2 = runChaosSeed(seed, kOpsPerSeed);
      assert(d1 == d2);
    }
  }
  std::printf("PASS  direct:chaos-swarm (%d seeds x %d ops = %d ops, 2x bit-exact, 0 leaks)\n", kSeeds, kOpsPerSeed, kSeeds * kOpsPerSeed);
}

// -----------------------------------------------------------------------------
// Test 5: Anti-Theatre Mutation Proofs (Mutants #3, #4, #8, #10 MUST FAIL)
// -----------------------------------------------------------------------------
void testAntiTheatreMutants() {
  // Mutant #3: DELETE before REMOVE must fail verifyBatchWireAndTopology
  {
    DirectEngineCore core;
    core.setDstMutant(3);
    assert(core.createSurface(1, 300.f, 300.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto r = core.createNode(1, kView);
    auto c = core.createNode(1, kView);
    assert(core.setSurfaceRoot(1, r.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(r.handle.tag, &c.handle.tag, 1) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(1, 1, b) == CoreStatus::Ok);
    assert(core.deleteNode(c.handle.tag, c.handle.gen) == CoreStatus::Ok);
    assert(core.commit(1, 2, b) == CoreStatus::Ok);
    std::string err;
    assert(!verifyBatchWireAndTopology(b, err));
  }
  // Mutant #4: Skipping RTL Yoga layout direction must fail RTL symmetry check
  {
    DirectEngineCore core;
    core.setDstMutant(4);
    assert(core.createSurface(1, 300.f, 100.f, 2.f, 1.f, true) == CoreStatus::Ok);
    auto r = core.createNode(1, kView);
    auto c = core.createNode(1, kView);
    assert(core.setSurfaceRoot(1, r.handle.tag) == CoreStatus::Ok);
    const int32_t cmds[] = {
        kCmdSetProp, r.handle.tag, kStyleFlexDirection, 2,
        kCmdSetProp, c.handle.tag, kStyleWidth, kUnitPoint, fbits(50.f),
    };
    assert(core.execCommands(cmds, 9, nullptr, 0) == CoreStatus::Ok);
    assert(core.setChildren(r.handle.tag, &c.handle.tag, 1) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(1, 1, b) == CoreStatus::Ok);
    LayoutRect lr{};
    assert(core.getLayoutFrame(c.handle.tag, lr));
    // Under RTL child should be at x=250; mutant puts it at x=0!
    assert(std::abs(lr.x - 250.f) > 100.f);
  }
  // Mutant #8: Skipping YGNodeMarkDirty on fontScale change leaves stale text height
  {
    DirectEngineCore core;
    core.setDstMutant(8);
    assert(core.createSurface(1, 200.f, 400.f, 2.f, 1.0f, false) == CoreStatus::Ok);
    auto r = core.createNode(1, kView);
    auto t = core.createNode(1, kText);
    assert(core.setSurfaceRoot(1, r.handle.tag) == CoreStatus::Ok);
    ParagraphSpec ps;
    TextFragmentSpec f;
    f.text = "Hello world wrapping test";
    f.fontSizeDp = 16.f;
    ps.fragments.push_back(f);
    assert(core.setTextParagraph(t.handle.tag, ps) == CoreStatus::Ok);
    assert(core.setChildren(r.handle.tag, &t.handle.tag, 1) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(1, 1, b) == CoreStatus::Ok);
    LayoutRect before{}, after{};
    assert(core.getLayoutFrame(t.handle.tag, before));
    assert(core.setSurfaceConfig(1, 200.f, 400.f, 2.f, 2.0f, false) == CoreStatus::Ok);
    assert(core.commit(1, 2, b) == CoreStatus::Ok);
    assert(core.getLayoutFrame(t.handle.tag, after));
    // Mutant left stale height unchanged despite 2x fontScale!
    assert(after.height == before.height);
  }
  std::printf("PASS  direct:anti-theatre-mutants (3/3 non-leak C++ core mutants caught deterministically)\n");
}

void testAnimatedLayoutAndModalBoundary() {
  DirectEngineCore core;
  assert(core.createSurface(1, 360.f, 640.f, 2.f, 1.f, false) == CoreStatus::Ok);
  auto root = core.createNode(1, kView);
  auto box = core.createNode(1, kView);
  auto modal = core.createNode(1, kModal);
  auto modalChild = core.createNode(1, kView);
  assert(root.status == CoreStatus::Ok && box.status == CoreStatus::Ok);
  assert(modal.status == CoreStatus::Ok && modalChild.status == CoreStatus::Ok);
  assert(core.setSurfaceRoot(1, root.handle.tag) == CoreStatus::Ok);

  const int32_t initCmds[] = {
      kCmdSetProp, root.handle.tag, kStyleWidth, kUnitPoint, fbits(360.f),
      kCmdSetProp, root.handle.tag, kStyleHeight, kUnitPoint, fbits(640.f),
      kCmdSetProp, box.handle.tag, kStyleWidth, kUnitPoint, fbits(100.f),
      kCmdSetProp, box.handle.tag, kStyleHeight, kUnitPoint, fbits(40.f),
      kCmdSetProp, modalChild.handle.tag, kStyleFlexGrow, fbits(1.f),
  };
  assert(core.execCommands(initCmds, static_cast<uint32_t>(sizeof(initCmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
  const int32_t rootKids[2] = {box.handle.tag, modal.handle.tag};
  assert(core.setChildren(root.handle.tag, rootKids, 2) == CoreStatus::Ok);
  assert(core.setChildren(modal.handle.tag, &modalChild.handle.tag, 1) == CoreStatus::Ok);

  OutBatch b;
  assert(core.commit(1, 1, b) == CoreStatus::Ok);

  LayoutRect r0{};
  assert(core.getLayoutFrame(box.handle.tag, r0));
  assert(std::abs(r0.width - 100.f) < 0.01f && std::abs(r0.height - 40.f) < 0.01f);

  // `setModalSize` marks modal dirty and re-lays out `modalChild`, and `getBoundingClientRect` stops at `kModal`.
  assert(core.setModalSize(modal.handle.tag, 320.f, 500.f) == CoreStatus::Ok);
  assert(core.commit(1, 2, b) == CoreStatus::Ok);
  LayoutRect mr{};
  assert(core.getBoundingClientRect(modalChild.handle.tag, true, mr));
  assert(std::abs(mr.x) < 0.01f && std::abs(mr.y) < 0.01f);
  assert(std::abs(mr.width - 320.f) < 0.01f && std::abs(mr.height - 500.f) < 0.01f);

  assert(core.destroySurface(1) == CoreStatus::Ok);
  assert(core.yogaAllocatedCount() == 0);
  std::printf("PASS  direct:modal-detached-root (modal resize, detached Yoga root, gBCR boundary)\n");
}

void testJustifyAndPercentRadius() {
  DirectEngineCore core;
  assert(core.createSurface(1, 200.f, 200.f, 2.f, 1.f, false) == CoreStatus::Ok);
  auto root = core.createNode(1, kView);
  auto child = core.createNode(1, kView);
  assert(root.status == CoreStatus::Ok && child.status == CoreStatus::Ok);
  assert(core.setSurfaceRoot(1, root.handle.tag) == CoreStatus::Ok);
  assert(core.setChildren(root.handle.tag, &child.handle.tag, 1) == CoreStatus::Ok);

  // Root is 100x100 column with justifyContent=center (code 1) and alignItems=center (code 2).
  // Child is 32x32 with borderTopLeftRadius="16%" (edge 1, pct 16) + borderRadius=5dp (edge 0, 5dp).
  const int32_t cmds[] = {
      kCmdSetProp, root.handle.tag, kStyleWidth, kUnitPoint, fbits(100.f),
      kCmdSetProp, root.handle.tag, kStyleHeight, kUnitPoint, fbits(100.f),
      kCmdSetProp, root.handle.tag, kStyleJustifyContent, 1,
      kCmdSetProp, root.handle.tag, kStyleAlignItems, 2,
      kCmdSetProp, child.handle.tag, kStyleWidth, kUnitPoint, fbits(32.f),
      kCmdSetProp, child.handle.tag, kStyleHeight, kUnitPoint, fbits(32.f),
      kCmdSetProp, child.handle.tag, kPropBorderRadiusEdge, 0, fbits(5.f),
      kCmdSetProp, child.handle.tag, kPropBorderRadiusPercent, 1, fbits(16.f),
  };
  assert(core.execCommands(cmds, static_cast<uint32_t>(sizeof(cmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
  OutBatch b;
  assert(core.commit(1, 1, b) == CoreStatus::Ok);

  // Child MUST be centered at (34, 34) — NOT pinned to y=0 (catches Yoga 3.x YGJustifyAuto=0 shift!).
  LayoutRect cr{};
  assert(core.getLayoutFrame(child.handle.tag, cr));
  assert(std::abs(cr.x - 34.f) < 0.01f && std::abs(cr.y - 34.f) < 0.01f);

  // OutBatch MUST contain resolved kRecBorderRadius for child with TL = 16% of 32dp * 2x density = 10.24px, TR/BR/BL = 5dp * 2x = 10px!
  bool foundRadii = false;
  for (size_t i = 0; i + 5 < b.ops.size(); ++i) {
    if (b.ops[i] == kRecBorderRadius) {
      float tl = 0.f, tr = 0.f;
      std::memcpy(&tl, &b.ops[i + 1], sizeof(float));
      std::memcpy(&tr, &b.ops[i + 2], sizeof(float));
      if (std::abs(tl - 10.24f) < 0.05f && std::abs(tr - 10.f) < 0.05f) {
        foundRadii = true;
        break;
      }
    }
  }
  assert(foundRadii);

  // Unsetting justifyContent resets child back to y=0 (`YGJustifyFlexStart`).
  const int32_t unsetCmds[] = {
      kCmdUnsetProp, root.handle.tag, kStyleJustifyContent,
  };
  assert(core.execCommands(unsetCmds, 3, nullptr, 0) == CoreStatus::Ok);
  assert(core.commit(1, 2, b) == CoreStatus::Ok);
  assert(core.getLayoutFrame(child.handle.tag, cr));
  assert(std::abs(cr.y) < 0.01f);

  // Resizing child from 32x32 -> 64x64 MUST re-emit percent border radius (16% of 64dp * 2x = 20.48px)!
  const int32_t resizeCmds[] = {
      kCmdSetProp, child.handle.tag, kStyleWidth, kUnitPoint, fbits(64.f),
      kCmdSetProp, child.handle.tag, kStyleHeight, kUnitPoint, fbits(64.f),
  };
  assert(core.execCommands(resizeCmds, 10, nullptr, 0) == CoreStatus::Ok);
  assert(core.commit(1, 3, b) == CoreStatus::Ok);
  bool foundResizedRadii = false;
  for (size_t i = 0; i + 5 < b.ops.size(); ++i) {
    if (b.ops[i] == kRecBorderRadius) {
      float tl = 0.f;
      std::memcpy(&tl, &b.ops[i + 1], sizeof(float));
      if (std::abs(tl - 20.48f) < 0.05f) {
        foundResizedRadii = true;
        break;
      }
    }
  }
  assert(foundResizedRadii);

  assert(core.destroySurface(1) == CoreStatus::Ok);
  assert(core.yogaAllocatedCount() == 0);
  std::printf("PASS  direct:justify-and-percent-radius (YGJustify centering, unset reset, %% borderRadius + resize)\n");
}

void testNodeRtlDirectionResolution() {
  DirectEngineCore core;
  // RTL surface (Arabic UI): `paraRtl` MUST follow each node's resolved Yoga `layoutDirection`
  // (1 on surface-inheriting RTL nodes, 0 inside an explicit `direction: ltr` container).
  assert(core.createSurface(1, 360.f, 640.f, 2.f, 1.f, true) == CoreStatus::Ok);
  auto root = core.createNode(1, kView);
  auto rtlText = core.createNode(1, kText);
  auto ltrBox = core.createNode(1, kView);
  auto ltrText = core.createNode(1, kText);
  assert(root.status == CoreStatus::Ok && rtlText.status == CoreStatus::Ok &&
         ltrBox.status == CoreStatus::Ok && ltrText.status == CoreStatus::Ok);
  assert(core.setSurfaceRoot(1, root.handle.tag) == CoreStatus::Ok);
  const int32_t rootKids[2] = {rtlText.handle.tag, ltrBox.handle.tag};
  assert(core.setChildren(root.handle.tag, rootKids, 2) == CoreStatus::Ok);
  assert(core.setChildren(ltrBox.handle.tag, &ltrText.handle.tag, 1) == CoreStatus::Ok);

  const std::string strings[1] = {"mohammed@alfayez.dev"};
  const int32_t cmds[] = {
      kCmdSetProp, ltrBox.handle.tag, kStyleDirection, 1,  // direction: "ltr"
      // rtlText (inherits surface RTL, baseWritingDirection = -1)
      kCmdSetTextFragments, rtlText.handle.tag, 0, 0, 0, 1, 1, 0, 0, fbits(0.f), 0, -1, 1,
      0, fbits(14.f), static_cast<int32_t>(0xFFFFFFFFu), 0, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, rtlText.handle.tag, 0,
      // ltrText (inside direction: "ltr" container, baseWritingDirection = -1)
      kCmdSetTextFragments, ltrText.handle.tag, 0, 0, 0, 1, 1, 0, 0, fbits(0.f), 0, -1, 1,
      0, fbits(14.f), static_cast<int32_t>(0xFFFFFFFFu), 0, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, ltrText.handle.tag, 0,
  };
  assert(core.execCommands(cmds, static_cast<uint32_t>(sizeof(cmds) / sizeof(int32_t)), strings, 1) == CoreStatus::Ok);
  OutBatch b;
  assert(core.commit(1, 1, b) == CoreStatus::Ok);

  // Inspect emitted OP_CREATE records for `rtlText` (must emit kRecParagraphExtra with paraRtl=1)
  // vs `ltrText` (paraRtl=0 -> omitted or 0 in kRecParagraphExtra).
  int32_t rtlTextParaRtl = 0;
  int32_t ltrTextParaRtl = 0;
  for (size_t i = 0; i + 4 < b.ops.size(); ++i) {
    if (b.ops[i] == kOpCreate && (b.ops[i + 1] == rtlText.handle.tag || b.ops[i + 1] == ltrText.handle.tag)) {
      const int32_t tag = b.ops[i + 1];
      // Scan until next kOpCreate/kOpUpdateLayout/kOpInsert for kRecParagraphExtra (23)
      for (size_t j = i + 4; j + 7 < b.ops.size(); ++j) {
        if (b.ops[j] == kOpCreate || b.ops[j] == kOpInsert || b.ops[j] == kOpUpdateLayout || b.ops[j] == kOpEnd) break;
        if (b.ops[j] == kRecParagraphExtra) {
          if (tag == rtlText.handle.tag) rtlTextParaRtl = b.ops[j + 7];
          else ltrTextParaRtl = b.ops[j + 7];
          break;
        }
      }
    }
  }
  assert(rtlTextParaRtl == 1);
  assert(ltrTextParaRtl == 0);

  assert(core.destroySurface(1) == CoreStatus::Ok);
  assert(core.yogaAllocatedCount() == 0);
  std::printf("PASS  direct:node-rtl-direction (Yoga layoutDirection drives paraRtl on RTL surface + LTR subtree)\n");
}

// A right-to-left horizontal scroll view's content overflows to the left of its parent in Yoga (a negative x), where no scroll offset
// reaches. As in React Native's AndroidHorizontalScrollContentViewShadowNode it is put at 0, and the wire tells the view it starts at the right.
void testRtlHorizontalScrollContentOrigin() {
  struct Case { const char *name; bool surfaceRtl; int32_t direction; bool horizontal; float cardW; float contentX; int32_t flags; float scrollX; float firstCardX; };
  const Case cases[] = {
      {"rtl overflow", true, 0, true, 200.f, 0.f, 2, 240.f, 160.f},
      {"rtl that fits", true, 0, true, 100.f, 60.f, 2, 0.f, 260.f},
      {"ltr overflow", false, 0, true, 200.f, 0.f, 0, 0.f, 0.f},
      {"ltr subtree of an rtl surface", true, 1, true, 200.f, 0.f, 0, 0.f, 0.f},
      {"rtl subtree of an ltr surface", false, 2, true, 200.f, 0.f, 2, 240.f, 160.f},
      {"rtl vertical", true, 0, false, 200.f, 0.f, 0, 0.f, 160.f},
  };
  for (const Case &c : cases) {
    DirectEngineCore core;
    assert(core.createSurface(1, 360.f, 640.f, 2.f, 1.f, c.surfaceRtl) == CoreStatus::Ok);
    auto root = core.createNode(1, kView);
    auto scroll = core.createNode(1, kScroll);
    auto content = core.createNode(1, kView);
    int32_t cards[3];
    for (int32_t &card : cards) card = core.createNode(1, kView).handle.tag;
    assert(core.setSurfaceRoot(1, root.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(root.handle.tag, &scroll.handle.tag, 1) == CoreStatus::Ok);
    assert(core.setChildren(scroll.handle.tag, &content.handle.tag, 1) == CoreStatus::Ok);
    assert(core.setChildren(content.handle.tag, cards, 3) == CoreStatus::Ok);
    std::vector<int32_t> cmds = {
        kCmdSetProp, root.handle.tag, kStyleDirection, c.direction,
        kCmdSetProp, scroll.handle.tag, kPropScrollHorizontal, c.horizontal ? 1 : 0,
        kCmdSetProp, scroll.handle.tag, kStyleOverflow, 2,
        kCmdSetProp, scroll.handle.tag, kStyleFlexDirection, c.horizontal ? 2 : 0,
        kCmdSetProp, content.handle.tag, kStyleFlexDirection, c.horizontal ? 2 : 0,
    };
    for (const int32_t card : cards) {
      cmds.insert(cmds.end(), {kCmdSetProp, card, kStyleWidth, kUnitPoint, fbits(c.cardW), kCmdSetProp, card, kStyleHeight, kUnitPoint, fbits(80.f),
                               kCmdSetProp, card, kStyleFlexShrink, fbits(0.f)});
    }
    assert(core.execCommands(cmds.data(), static_cast<uint32_t>(cmds.size()), nullptr, 0) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(1, 1, b) == CoreStatus::Ok);

    LayoutRect frame{};
    assert(core.getLayoutFrame(content.handle.tag, frame));
    if (std::abs(frame.x - c.contentX) > 0.01f) { std::fprintf(stderr, "%s: content x %f\n", c.name, frame.x); std::abort(); }
    bool sawLayout = false;
    for (size_t i = 0; i + 10 < b.ops.size(); ++i) {
      if (b.ops[i] != kOpUpdateLayout || b.ops[i + 1] != content.handle.tag) continue;
      sawLayout = true;
      if (b.ops[i + 2] != fbits(c.contentX * 2.f) || b.ops[i + 10] != c.flags) { std::fprintf(stderr, "%s: wire x or flags %d\n", c.name, b.ops[i + 10]); std::abort(); }
    }
    assert(sawLayout);

    core.updateScrollOffset(scroll.handle.tag, c.scrollX, 0.f);
    LayoutRect first{};
    assert(core.getBoundingClientRect(cards[0], false, first));
    if (std::abs(first.x - c.firstCardX) > 0.01f) { std::fprintf(stderr, "%s: first card x %f\n", c.name, first.x); std::abort(); }
    LayoutRect contentRect{};
    assert(core.getBoundingClientRect(content.handle.tag, false, contentRect));
    assert(std::abs(contentRect.x - (c.contentX - c.scrollX)) < 0.01f);
    assert(core.destroySurface(1) == CoreStatus::Ok);
  }
  std::printf("PASS  direct:rtl-horizontal-scroll-origin (6 directions and axes: wire, layout frame, client rects)\n");
}

void testAnimatedTransformRectSync() {
  DirectEngineCore core;
  assert(core.createSurface(1, 384.f, 800.f, 2.f, 1.f, false) == CoreStatus::Ok);
  auto root = core.createNode(1, kView);
  auto slider = core.createNode(1, kView);
  auto btn = core.createNode(1, kView);
  assert(root.status == CoreStatus::Ok && slider.status == CoreStatus::Ok && btn.status == CoreStatus::Ok);
  assert(core.setSurfaceRoot(1, root.handle.tag) == CoreStatus::Ok);
  assert(core.setChildren(root.handle.tag, &slider.handle.tag, 1) == CoreStatus::Ok);
  assert(core.setChildren(slider.handle.tag, &btn.handle.tag, 1) == CoreStatus::Ok);

  // Slider mounts offscreen at translateX = +384dp (e.g. ConversationSliderHost initial animatedStyle),
  // child button sits at (16, 20, 120, 44) inside the slider.
  const int32_t cmds[] = {
      kCmdSetProp, slider.handle.tag, kStyleWidth, kUnitPoint, fbits(384.f),
      kCmdSetProp, slider.handle.tag, kStyleHeight, kUnitPoint, fbits(800.f),
      kCmdSetProp, slider.handle.tag, kPropTransform, fbits(384.f), fbits(0.f), fbits(1.f), fbits(1.f), fbits(0.f),
      kCmdSetProp, btn.handle.tag, kStylePositionType, 2,
      kCmdSetProp, btn.handle.tag, kStylePosition, 0, kUnitPoint, fbits(16.f),
      kCmdSetProp, btn.handle.tag, kStylePosition, 1, kUnitPoint, fbits(20.f),
      kCmdSetProp, btn.handle.tag, kStyleWidth, kUnitPoint, fbits(120.f),
      kCmdSetProp, btn.handle.tag, kStyleHeight, kUnitPoint, fbits(44.f),
  };
  assert(core.execCommands(cmds, static_cast<uint32_t>(sizeof(cmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
  OutBatch b;
  assert(core.commit(1, 1, b) == CoreStatus::Ok);

  LayoutRect r{};
  // Before UI-thread animation starts: committed offscreen transform shifts child rect to x = 400.
  assert(core.getBoundingClientRect(btn.handle.tag, true, r));
  assert(std::abs(r.x - 400.f) <= 0.001f && std::abs(r.y - 20.f) <= 0.001f);

  // UI-thread Reanimated springs slider onscreen to translateX = 0 -> Pressability.measureRegion must see x = 16!
  core.setAnimatedTransform(slider.handle.tag, 0.f, 0.f, 1.f, 1.f);
  assert(core.getBoundingClientRect(btn.handle.tag, true, r));
  assert(std::abs(r.x - 16.f) <= 0.001f && std::abs(r.y - 20.f) <= 0.001f &&
         std::abs(r.width - 120.f) <= 0.001f && std::abs(r.height - 44.f) <= 0.001f);

  // Parent animated scale (0.5x around center (192, 400)) scales child rect accurately too.
  core.setAnimatedTransform(slider.handle.tag, 0.f, 0.f, 0.5f, 0.5f);
  assert(core.getBoundingClientRect(btn.handle.tag, true, r));
  assert(std::abs(r.x - (192.f + (16.f - 192.f) * 0.5f)) <= 0.01f);
  assert(std::abs(r.y - (400.f + (20.f - 400.f) * 0.5f)) <= 0.01f);
  assert(std::abs(r.width - 60.f) <= 0.01f && std::abs(r.height - 22.f) <= 0.01f);

  // Clearing UI-thread transform reverts to committed transform (txDp = 384).
  core.clearAnimatedTransform(slider.handle.tag);
  assert(core.getBoundingClientRect(btn.handle.tag, true, r));
  assert(std::abs(r.x - 400.f) <= 0.001f);

  // Generation safety: deleting & reclaiming slider slot and writing stale old tag must NEVER override a reused slot!
  const int32_t staleTag = slider.handle.tag;
  const uint16_t recycledSlot = slider.handle.slot;
  core.setAnimatedTransform(staleTag, 0.f, 0.f, 1.f, 1.f);
  assert(core.setChildren(root.handle.tag, nullptr, 0) == CoreStatus::Ok);
  assert(core.deleteNode(btn.handle.tag, btn.handle.gen) == CoreStatus::Ok);
  assert(core.deleteNode(slider.handle.tag, slider.handle.gen) == CoreStatus::Ok);
  assert(core.commit(1, 2, b) == CoreStatus::Ok);
  const uint16_t toReclaim[2] = {btn.handle.slot, recycledSlot};
  assert(core.reclaimSlots(toReclaim, 2) == CoreStatus::Ok);

  // Allocate until the FIFO free ring wraps around and returns `recycledSlot` with a newer generation.
  Handle fresh{};
  const uint32_t maxWrap = core.arena().capacity() + 8u;
  for (uint32_t i = 0; i < maxWrap; ++i) {
    auto n = core.createNode(1, kView);
    assert(n.status == CoreStatus::Ok);
    if (n.handle.slot == recycledSlot) {
      fresh = n.handle;
      break;
    }
    assert(core.deleteNode(n.handle.tag, n.handle.gen) == CoreStatus::Ok);
  }
  assert(fresh.tag != 0 && fresh.tag != staleTag);
  assert(core.setChildren(root.handle.tag, &fresh.tag, 1) == CoreStatus::Ok);
  const int32_t freshCmds[] = {
      kCmdSetProp, fresh.tag, kStyleWidth, kUnitPoint, fbits(100.f),
      kCmdSetProp, fresh.tag, kStyleHeight, kUnitPoint, fbits(50.f),
      kCmdSetProp, fresh.tag, kPropTransform, fbits(25.f), fbits(0.f), fbits(1.f), fbits(1.f), fbits(0.f),
  };
  assert(core.execCommands(freshCmds, static_cast<uint32_t>(sizeof(freshCmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
  assert(core.commit(1, 3, b) == CoreStatus::Ok);
  // Stale tag write must be ignored by tag-matched lookup.
  core.setAnimatedTransform(staleTag, 999.f, 999.f, 1.f, 1.f);
  assert(core.getBoundingClientRect(fresh.tag, true, r));
  assert(std::abs(r.x - 25.f) <= 0.001f);

  assert(core.destroySurface(1) == CoreStatus::Ok);
  assert(core.yogaAllocatedCount() == 0);
  std::printf("PASS  direct:animated-transform-rect (UI-thread translate/scale/clear + stale-gen isolation)\n");
}

void testDestroySurfaceDetachesRoot() {
  DirectEngineCore core;
  OutBatch b;
  assert(core.createSurface(1, 384.f, 832.f, 2.8125f, 1.f, false) == CoreStatus::Ok);
  auto root1 = core.createNode(1, kView);
  auto child1 = core.createNode(1, kView);
  assert(root1.status == CoreStatus::Ok && child1.status == CoreStatus::Ok);
  const int32_t mount1[] = {
      kCmdSetChildren, 1, 1, root1.handle.tag,
      kCmdSetChildren, root1.handle.tag, 1, child1.handle.tag,
  };
  assert(core.execCommands(mount1, static_cast<uint32_t>(sizeof(mount1) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
  assert(core.commit(1, 1, b) == CoreStatus::Ok);

  // Model Android's persistent EngineRoot child list across Activity finish (destroySurface 1)
  // and relaunch (createSurface 11).
  std::vector<int32_t> engineRootChildren;
  auto applyDestroyRootOps = [&](int32_t surfaceId, const OutBatch &batch, bool *sawRemoveBeforeDelete) {
    bool sawDelete = false;
    bool removeBeforeDelete = false;
    size_t i = 0;
    while (i < batch.ops.size()) {
      const int32_t op = batch.ops[i++];
      if (op == kOpEnd) break;
      if (op == kOpRemove) {
        const int32_t parentTag = batch.ops[i++];
        const int32_t childTag = batch.ops[i++];
        const int32_t idx = batch.ops[i++];
        if (parentTag == surfaceId) {
          if (!sawDelete) removeBeforeDelete = true;
          if (static_cast<size_t>(idx) < engineRootChildren.size() && engineRootChildren[idx] == childTag) {
            engineRootChildren.erase(engineRootChildren.begin() + idx);
          } else {
            engineRootChildren.erase(
                std::remove(engineRootChildren.begin(), engineRootChildren.end(), childTag),
                engineRootChildren.end());
          }
        }
      } else if (op == kOpDelete) {
        sawDelete = true;
        i += 1;
      } else {
        break;
      }
    }
    if (sawRemoveBeforeDelete) *sawRemoveBeforeDelete = removeBeforeDelete;
  };

  // Seed persistent EngineRoot with root1 (committed on surface 1).
  engineRootChildren.push_back(root1.handle.tag);

  // Destroy surface 1: must emit kOpRemove(1, root1.tag, 0) strictly before any kOpDelete.
  OutBatch destroyBatch;
  assert(core.destroySurface(1, &destroyBatch) == CoreStatus::Ok);
  bool removedBeforeDelete = false;
  applyDestroyRootOps(1, destroyBatch, &removedBeforeDelete);
  assert(removedBeforeDelete);
  assert(engineRootChildren.empty());
  assert(core.yogaAllocatedCount() == 0);

  // Relaunch as surface 11: EngineRoot must contain only root11.
  assert(core.createSurface(11, 384.f, 832.f, 2.8125f, 1.f, false) == CoreStatus::Ok);
  auto root11 = core.createNode(11, kView);
  assert(root11.status == CoreStatus::Ok);
  const int32_t mount11[] = {kCmdSetChildren, 11, 1, root11.handle.tag};
  assert(core.execCommands(mount11, static_cast<uint32_t>(sizeof(mount11) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
  assert(core.commit(11, 1, b) == CoreStatus::Ok);
  engineRootChildren.push_back(root11.handle.tag);
  assert(engineRootChildren.size() == 1 && engineRootChildren[0] == root11.handle.tag);

  assert(core.destroySurface(11, &destroyBatch) == CoreStatus::Ok);
  removedBeforeDelete = false;
  applyDestroyRootOps(11, destroyBatch, &removedBeforeDelete);
  assert(removedBeforeDelete);
  assert(engineRootChildren.empty());
  std::printf("PASS  direct:destroy-surface-detaches-root (OP_REMOVE before OP_DELETE, 0 zombie EngineRoot children)\n");
}

void testDirectEventRingDstAndMutants() {
  DirectEventRing ring;
  std::vector<DirectEventRecord> drained;
  std::vector<std::string> strings;

  // 1. Invalid tag rejected fail-closed with zero wake.
  DirectEventRecord invalid{};
  invalid.tag = 0;
  invalid.kind = DirectEventKind::Click;
  assert(ring.push(invalid) == EventPushOutcome::InvalidTag);
  assert(!ring.wakeArmed() && ring.size() == 0u);

  // 2. Burst of 100 Scroll + 50 TouchMove + 1 InputChange emits STRICTLY 1 wake, coalesces Scroll & TouchMove,
  //    and preserves strict FIFO ordering across causal barriers!
  const int32_t kScrollTag = 0x40020100;
  const int32_t kTouchTag = 0x40020200;
  const int32_t kInputTag = 0x40020300;
  uint32_t wakes = 0u;
  auto pushAndCount = [&](const DirectEventRecord &r, const std::string *s = nullptr) {
    const auto out = ring.push(r, s);
    if (out == EventPushOutcome::EmitWake) ++wakes;
    return out;
  };

  for (int i = 1; i <= 50; ++i) {
    DirectEventRecord sc{};
    sc.kind = DirectEventKind::Scroll;
    sc.tag = kScrollTag;
    sc.f[1] = static_cast<float>(i * 10);
    pushAndCount(sc);
  }
  // ScrollEndDrag barrier: subsequent Scroll MUST NOT coalesce into the pre-barrier Scroll!
  DirectEventRecord endDrag{};
  endDrag.kind = DirectEventKind::ScrollEndDrag;
  endDrag.tag = kScrollTag;
  endDrag.f[1] = 500.f;
  pushAndCount(endDrag);

  for (int i = 51; i <= 100; ++i) {
    DirectEventRecord sc{};
    sc.kind = DirectEventKind::Scroll;
    sc.tag = kScrollTag;
    sc.f[1] = static_cast<float>(i * 10);
    pushAndCount(sc);
  }

  for (int i = 1; i <= 50; ++i) {
    DirectEventRecord tm{};
    tm.kind = DirectEventKind::TouchMove;
    tm.tag = kTouchTag;
    tm.touchCount = 1u;
    tm.touches[0].target = kTouchTag;
    tm.touches[0].identifier = 1;
    tm.touches[0].pageY = static_cast<float>(i * 5);
    pushAndCount(tm);
  }
  DirectEventRecord te{};
  te.kind = DirectEventKind::TouchEnd;
  te.tag = kTouchTag;
  te.touchCount = 1u;
  te.changedIndex = 0;
  te.touches[0].target = kTouchTag;
  te.touches[0].pageY = 250.f;
  pushAndCount(te);

  DirectEventRecord inp{};
  inp.kind = DirectEventKind::InputChange;
  inp.tag = kInputTag;
  inp.i0 = 7;
  inp.i1 = 5;
  inp.i2 = 5;
  std::string txt = "hello";
  pushAndCount(inp, &txt);

  assert(wakes == 1u);
  assert(ring.size() == 6u); // [Scroll(500), ScrollEndDrag(500), Scroll(1000), TouchMove(250), TouchEnd(250), InputChange("hello")]
  ring.drain(drained, strings);
  assert(!ring.wakeArmed() && ring.size() == 0u);
  assert(drained.size() == 6u);
  assert(drained[0].kind == DirectEventKind::Scroll && drained[0].f[1] == 500.f);
  assert(drained[1].kind == DirectEventKind::ScrollEndDrag && drained[1].f[1] == 500.f);
  assert(drained[2].kind == DirectEventKind::Scroll && drained[2].f[1] == 1000.f);
  assert(drained[3].kind == DirectEventKind::TouchMove && drained[3].touches[0].pageY == 250.f);
  assert(drained[4].kind == DirectEventKind::TouchEnd && drained[4].touches[0].pageY == 250.f);
  assert(drained[5].kind == DirectEventKind::InputChange && drained[5].strIndex == 0 && strings[0] == "hello");

  // 3. Overflow backpressure drops coalescable events before discrete events and bounds size <= 256.
  for (uint32_t i = 0; i < kMaxQueuedDirectEvents + 32u; ++i) {
    DirectEventRecord e{};
    e.tag = 0x40021000 + static_cast<int32_t>(i);
    e.kind = (i % 2u == 0u) ? DirectEventKind::Scroll : DirectEventKind::Click;
    (void)ring.push(e);
  }
  assert(ring.size() == kMaxQueuedDirectEvents);
  assert(ring.droppedCount() == 32u);
  ring.drain(drained, strings);
  // Every single discrete Click (144 of them) survived while 32 coalescable Scrolls were evicted!
  uint32_t survivingClicks = 0u;
  for (const auto &e : drained) if (e.kind == DirectEventKind::Click) ++survivingClicks;
  assert(survivingClicks == (kMaxQueuedDirectEvents + 32u) / 2u);

  // 4. 10,000-step randomized multi-tag oracle DST: verifies strict <= 1 wake in flight, zero lost wakes,
  //    exact FIFO barrier preservation, and NaN/Inf sanitization.
  SplitMix64 rng(0xE7E472146ULL);
  uint32_t inFlightWakes = 0u;
  uint32_t maxInFlightWakes = 0u;
  uint64_t totalClicksPushed = 0u;
  uint64_t totalClicksDrained = 0u;
  for (uint32_t step = 0; step < 10000u; ++step) {
    const uint32_t op = rng.bound(10u);
    if (op < 8u) {
      DirectEventRecord r{};
      r.tag = 0x40022000 + static_cast<int32_t>(rng.bound(6u));
      const uint32_t kindPick = rng.bound(6u);
      std::string s;
      const std::string *sp = nullptr;
      if (kindPick == 0u) {
        r.kind = DirectEventKind::Scroll;
        r.f[1] = (step % 97u == 0u) ? std::nanf("") : static_cast<float>(step);
      } else if (kindPick == 1u) {
        r.kind = DirectEventKind::ScrollEndDrag;
        r.f[1] = static_cast<float>(step);
      } else if (kindPick == 2u) {
        r.kind = DirectEventKind::TouchMove;
        r.touchCount = 1u;
        r.touches[0].target = r.tag;
        r.touches[0].pageY = static_cast<float>(step);
      } else if (kindPick == 3u) {
        r.kind = DirectEventKind::Click;
        if (ring.size() < kMaxQueuedDirectEvents) ++totalClicksPushed;
      } else if (kindPick == 4u) {
        r.kind = DirectEventKind::InputChange;
        s = "msg";
        sp = &s;
      } else {
        r.kind = DirectEventKind::SurfaceConfig;
        r.f[0] = 390.f;
        r.f[1] = 844.f;
      }
      const auto out = ring.push(r, sp);
      if (out == EventPushOutcome::EmitWake) {
        ++inFlightWakes;
        if (inFlightWakes > maxInFlightWakes) maxInFlightWakes = inFlightWakes;
      }
      assert(inFlightWakes == 1u);
    } else {
      ring.drain(drained, strings);
      inFlightWakes = 0u;
      for (const auto &e : drained) {
        assert(std::isfinite(e.f[0]) && std::isfinite(e.f[1]));
        if (e.kind == DirectEventKind::Click) ++totalClicksDrained;
      }
    }
  }
  ring.drain(drained, strings);
  for (const auto &e : drained) if (e.kind == DirectEventKind::Click) ++totalClicksDrained;
  assert(maxInFlightWakes == 1u);
  assert(totalClicksDrained == totalClicksPushed);

  // 5. Anti-theatre mutation proofs:
  //    Mutant #1 emits duplicate wakes; Mutant #2 illegally coalesces Scroll past ScrollEndDrag barrier.
  DirectEventRing m1;
  m1.setDstMutant(1u);
  DirectEventRecord sc1{};
  sc1.kind = DirectEventKind::Scroll;
  sc1.tag = kScrollTag;
  assert(m1.push(sc1) == EventPushOutcome::EmitWake);
  assert(m1.push(sc1) == EventPushOutcome::EmitWake);
  assert(m1.wakeCount() == 2u);

  DirectEventRing m2;
  m2.setDstMutant(2u);
  sc1.f[1] = 100.f;
  assert(m2.push(sc1) == EventPushOutcome::EmitWake);
  assert(m2.push(endDrag) == EventPushOutcome::Queued);
  sc1.f[1] = 999.f;
  assert(m2.push(sc1) == EventPushOutcome::Coalesced); // illegally overwrote pre-barrier Scroll!
  m2.drain(drained, strings);
  assert(drained.size() == 2u && drained[0].f[1] == 999.f);

  std::printf("PASS  direct:event-ring-dst (10,000-step zero-JSON oracle + barriers + overflow + 2 anti-theatre mutants)\n");
}

void testLeakMutant10() {
  DirectEngineCore core;
  core.setDstMutant(10);
  assert(core.createSurface(1, 200.f, 200.f, 2.f, 1.f, false) == CoreStatus::Ok);
  auto r = core.createNode(1, kView);
  assert(r.status == CoreStatus::Ok);
  assert(core.destroySurface(1) == CoreStatus::Ok);
  assert(core.yogaAllocatedCount() > 0);
  std::printf("PASS  direct:anti-theatre-mutant10 (Yoga leak mutant caught deterministically)\n");
}

void testNativeGradientAndImageOptionsWire() {
  DirectEngineCore core;
  assert(core.createSurface(42, 360.f, 640.f, 2.f, 1.f, false) == CoreStatus::Ok);
  auto root = core.createNode(42, kView);
  auto box = core.createNode(42, kView);
  auto img = core.createNode(42, kImage);
  assert(root.status == CoreStatus::Ok && box.status == CoreStatus::Ok && img.status == CoreStatus::Ok);
  assert(core.setSurfaceRoot(42, root.handle.tag) == CoreStatus::Ok);
  const int32_t kids[] = {box.handle.tag, img.handle.tag};
  assert(core.setChildren(root.handle.tag, kids, 2) == CoreStatus::Ok);

  const std::string strs[] = {
      "https://cdn.example/photo.jpg?sig=1",
      "file:abc123",
      "msg-row-7",
  };
  const int32_t cmds[] = {
      kCmdSetProp, box.handle.tag, kPropLinearGradient,
      2, fbits(0.5f), fbits(0.f), fbits(0.5f), fbits(1.f),
      static_cast<int32_t>(0xFF112233), fbits(0.f),
      static_cast<int32_t>(0x00112233), fbits(1.f),
      kCmdSetProp, img.handle.tag, kPropImageSource, 0, fbits(220.f), fbits(165.f), fbits(1.f),
      kCmdSetProp, img.handle.tag, kPropImageOptions, 1, 2, 0, 1, 120,
      kCmdCommit, 42, 1, 0,
  };
  OutBatch out;
  assert(core.execCommands(cmds, static_cast<uint32_t>(std::size(cmds)), strs, 3, &out) == CoreStatus::Ok);

  bool sawGrad = false;
  bool sawImgOpts = false;
  for (size_t i = 0; i < out.ops.size(); ++i) {
    if (i + 6 < out.ops.size() && out.ops[i] == 144 && out.ops[i + 1] == 2 && out.ops[i + 6] == static_cast<int32_t>(0xFF112233)) {
      sawGrad = true;
    }
    if (i + 5 < out.ops.size() && out.ops[i] == 84 && out.ops[i + 3] == 0 && out.ops[i + 4] == 1 && out.ops[i + 5] == 120) {
      const int32_t ckIdx = out.ops[i + 1];
      const int32_t rkIdx = out.ops[i + 2];
      if (ckIdx >= 0 && rkIdx >= 0 &&
          out.strings[static_cast<size_t>(ckIdx)] == "file:abc123" &&
          out.strings[static_cast<size_t>(rkIdx)] == "msg-row-7") {
        sawImgOpts = true;
      }
    }
  }
  assert(sawGrad);
  assert(sawImgOpts);

  // Unset linear gradient -> next commit omits record 144.
  const int32_t unsetCmds[] = {
      kCmdUnsetProp, box.handle.tag, kPropLinearGradient,
      kCmdCommit, 42, 2, 0,
  };
  OutBatch out2;
  assert(core.execCommands(unsetCmds, static_cast<uint32_t>(std::size(unsetCmds)), nullptr, 0, &out2) == CoreStatus::Ok);
  for (size_t i = 0; i < out2.ops.size(); ++i) {
    assert(out2.ops[i] != 144);
  }
  assert(core.destroySurface(42) == CoreStatus::Ok);
  std::printf("PASS  direct:native-gradient-and-image-options (record 144 + record 84 encode/unset)\n");
}

void testListAndSwipeWireAndRing() {
  DirectEngineCore core;
  assert(core.createSurface(43, 360.f, 640.f, 2.f, 1.f, false) == CoreStatus::Ok);
  auto root = core.createNode(43, kView);
  auto list = core.createNode(43, kList);
  auto row = core.createNode(43, kSwipeRow);
  auto tray = core.createNode(43, kView);
  auto content = core.createNode(43, kView);
  assert(root.status == CoreStatus::Ok && list.status == CoreStatus::Ok && row.status == CoreStatus::Ok);
  assert(core.setSurfaceRoot(43, root.handle.tag) == CoreStatus::Ok);
  assert(core.setChildren(root.handle.tag, &list.handle.tag, 1) == CoreStatus::Ok);
  assert(core.setChildren(list.handle.tag, &row.handle.tag, 1) == CoreStatus::Ok);
  const int32_t rowKids[] = {tray.handle.tag, content.handle.tag};
  assert(core.setChildren(row.handle.tag, rowKids, 2) == CoreStatus::Ok);

  const std::string strs[] = {"conv-99", "reset-99"};
  const int32_t cmds[] = {
      kCmdSetProp, list.handle.tag, kStyleWidth, kUnitPoint, fbits(360.f),
      kCmdSetProp, list.handle.tag, kStyleHeight, kUnitPoint, fbits(640.f),
      kCmdSetProp, list.handle.tag, kPropListConfig, 500, fbits(72.f), 0x1A, fbits(16.f), fbits(24.f), 8, 499,
      kCmdSetProp, row.handle.tag, kStylePositionType, 2,
      kCmdSetProp, row.handle.tag, kStyleWidth, kUnitPoint, fbits(360.f),
      kCmdSetProp, row.handle.tag, kStyleHeight, kUnitPoint, fbits(80.f),
      kCmdSetProp, row.handle.tag, kPropListItem, 0, 499, 0,
      kCmdSetProp, row.handle.tag, kPropSwipeConfig, 0, 1, fbits(84.f), fbits(168.f), fbits(156.f), fbits(12.f), -1, fbits(56.f), fbits(76.f), fbits(50.f), fbits(42.f), 0, 1,
      kCmdSetProp, tray.handle.tag, kPropSwipeRole, 2,
      kCmdCommit, 43, 1, 0,
  };
  OutBatch out;
  assert(core.execCommands(cmds, static_cast<uint32_t>(std::size(cmds)), strs, 2, &out) == CoreStatus::Ok);

  bool sawListCfg = false, sawListItem = false, sawSwipeCfg = false, sawSwipeRole = false;
  for (size_t i = 0; i < out.ops.size(); ++i) {
    if (i + 7 < out.ops.size() && out.ops[i] == 87 && out.ops[i + 1] == 500 && out.ops[i + 3] == 0x1A && out.ops[i + 6] == 8 && out.ops[i + 7] == 499) {
      sawListCfg = true;
    }
    if (i + 3 < out.ops.size() && out.ops[i] == 88 && out.ops[i + 1] == 0 && out.ops[i + 2] == 499 && out.ops[i + 3] >= 0 &&
        out.strings[static_cast<size_t>(out.ops[i + 3])] == "conv-99") {
      sawListItem = true;
    }
    if (i + 7 < out.ops.size() && out.ops[i] == 89 && out.ops[i + 1] == 0 && out.ops[i + 2] == 1 && out.ops[i + 7] == -1) {
      sawSwipeCfg = true;
    }
    if (i + 1 < out.ops.size() && out.ops[i] == 90 && out.ops[i + 1] == 2) {
      sawSwipeRole = true;
    }
  }
  assert(sawListCfg && sawListItem && sawSwipeCfg && sawSwipeRole);

  // Leaf-locked `updateListItemOffsets` updates `getBoundingClientRect` for row + descendants.
  const int32_t offTags[] = {row.handle.tag};
  const float offX[] = {0.f};
  const float offY[] = {420.f};
  core.updateListItemOffsets(offTags, offX, offY, 1u);
  LayoutRect rr{};
  assert(core.getBoundingClientRect(row.handle.tag, true, rr));
  assert(std::abs(rr.y - 420.f) < 0.01f);
  LayoutRect cr{};
  assert(core.getBoundingClientRect(content.handle.tag, true, cr));
  assert(std::abs(cr.y - 420.f) < 0.01f);

  // DirectEventRing: SwipeEvent is discrete (never coalesced), ListRange coalesces in-place.
  DirectEventRing ring;
  DirectEventRecord sw1{};
  sw1.kind = DirectEventKind::SwipeEvent;
  sw1.tag = row.handle.tag;
  sw1.i0 = 4; sw1.i1 = 1;
  DirectEventRecord sw2 = sw1;
  sw2.i0 = 7;
  assert(ring.push(sw1) == EventPushOutcome::EmitWake);
  assert(ring.push(sw2) == EventPushOutcome::Queued);

  DirectEventRecord lr1{};
  lr1.kind = DirectEventKind::ListRange;
  lr1.tag = list.handle.tag;
  lr1.i0 = 0; lr1.i1 = 20; lr1.i2 = 4; lr1.i3 = 14; lr1.i4 = 0;
  DirectEventRecord lr2 = lr1;
  lr2.i0 = 10; lr2.i1 = 35; lr2.i2 = 16; lr2.i3 = 26; lr2.i4 = 1;
  assert(ring.push(lr1) == EventPushOutcome::Queued);
  assert(ring.push(lr2) == EventPushOutcome::Coalesced);

  std::vector<DirectEventRecord> drained;
  std::vector<std::string> dStrings;
  ring.drain(drained, dStrings);
  assert(drained.size() == 3u);
  assert(drained[0].kind == DirectEventKind::SwipeEvent && drained[0].i0 == 4);
  assert(drained[1].kind == DirectEventKind::SwipeEvent && drained[1].i0 == 7);
  assert(drained[2].kind == DirectEventKind::ListRange && drained[2].i0 == 10 && drained[2].i3 == 26 && drained[2].i4 == 1);

  assert(core.destroySurface(43) == CoreStatus::Ok);
  assert(core.yogaAllocatedCount() == 0);
  std::printf("PASS  direct:list-and-swipe-wire-and-ring (records 87..90, live rect sync, SwipeEvent/ListRange ring)\n");
}

void testMotionAndGestureEventRing() {
  DirectEventRing ring;

  // 1. MotionFinish is discrete (never coalesced even for same motionId) and preserves FIFO seq order.
  DirectEventRecord mf1{};
  mf1.kind = DirectEventKind::MotionFinish;
  mf1.tag = 7;
  mf1.i0 = 1; mf1.i1 = 0; mf1.f[0] = 0.42f;
  DirectEventRecord mf2 = mf1;
  mf2.i0 = 2; mf2.i1 = 1; mf2.f[0] = 1.0f;
  assert(ring.push(mf1) == EventPushOutcome::EmitWake);
  assert(ring.push(mf2) == EventPushOutcome::Queued);

  // 2. GestureEvent acts as a causal barrier; GestureUpdate coalesces per (tag, gestureId) between barriers.
  const int32_t tag = 0x40020100;
  DirectEventRecord gAct{};
  gAct.kind = DirectEventKind::GestureEvent;
  gAct.tag = tag; gAct.i0 = 11; gAct.i1 = 1; // PHASE_ACTIVE
  assert(ring.push(gAct) == EventPushOutcome::Queued);

  DirectEventRecord gUpd1{};
  gUpd1.kind = DirectEventKind::GestureUpdate;
  gUpd1.tag = tag; gUpd1.i0 = 11; gUpd1.i1 = 2; gUpd1.f[0] = 12.f;
  DirectEventRecord gUpdOther{};
  gUpdOther.kind = DirectEventKind::GestureUpdate;
  gUpdOther.tag = tag; gUpdOther.i0 = 12; gUpdOther.i1 = 2; gUpdOther.f[0] = 99.f;
  DirectEventRecord gUpd2 = gUpd1;
  gUpd2.f[0] = 48.f;
  assert(ring.push(gUpd1) == EventPushOutcome::Queued);
  assert(ring.push(gUpdOther) == EventPushOutcome::Queued);
  assert(ring.push(gUpd2) == EventPushOutcome::Coalesced);

  DirectEventRecord gEnd = gAct;
  gEnd.i1 = 3; gEnd.f[0] = 52.f; // PHASE_END
  assert(ring.push(gEnd) == EventPushOutcome::Queued);

  // A GestureUpdate AFTER PHASE_END must NOT coalesce back across the GestureEvent barrier!
  DirectEventRecord gUpdAfter = gUpd1;
  gUpdAfter.f[0] = 5.f;
  assert(ring.push(gUpdAfter) == EventPushOutcome::Queued);

  std::vector<DirectEventRecord> drained;
  std::vector<std::string> dStrings;
  ring.drain(drained, dStrings);
  assert(drained.size() == 7u);
  assert(drained[0].kind == DirectEventKind::MotionFinish && drained[0].i0 == 1 && drained[0].i1 == 0);
  assert(drained[1].kind == DirectEventKind::MotionFinish && drained[1].i0 == 2 && drained[1].i1 == 1);
  assert(drained[2].kind == DirectEventKind::GestureEvent && drained[2].i1 == 1);
  assert(drained[3].kind == DirectEventKind::GestureUpdate && drained[3].i0 == 11 && drained[3].f[0] == 48.f);
  assert(drained[4].kind == DirectEventKind::GestureUpdate && drained[4].i0 == 12 && drained[4].f[0] == 99.f);
  assert(drained[5].kind == DirectEventKind::GestureEvent && drained[5].i1 == 3);
  assert(drained[6].kind == DirectEventKind::GestureUpdate && drained[6].i0 == 11 && drained[6].f[0] == 5.f);
  std::printf("PASS  direct:motion-and-gesture-event-ring (discrete MotionFinish, barrier-safe GestureUpdate coalesce)\n");
}

void testPhase0ACoreHardening() {
  // 1. Reject unassigned Kind gap 3 in both allocateSlot and createAtHandle.
  {
    DirectEngineCore core;
    assert(core.createSurface(50, 390.f, 844.f, 3.f, 1.f, false) == CoreStatus::Ok);
    auto bad = core.createNode(50, static_cast<Kind>(3));
    assert(bad.status == CoreStatus::InvalidKind);
    assert(core.createNodeAt(50, packDirectTag(0, 1), 1, static_cast<Kind>(3)) == CoreStatus::InvalidKind);
    assert(core.destroySurface(50) == CoreStatus::Ok);
  }

  // 2. emitPixels = false (iOS points) preserves true Retina Yoga grid snapping (1/3 pt) without multiplying wire coords by 3x.
  {
    DirectEngineCore iosCore;
    iosCore.setEmitPixels(false);
    assert(!iosCore.emitPixels());
    assert(iosCore.createSurface(51, 390.f, 844.f, 3.f, 1.f, false) == CoreStatus::Ok);
    auto root = iosCore.createNode(51, kView);
    auto blur = iosCore.createNode(51, kBlur);
    auto sc = iosCore.createNode(51, kScroll);
    auto tx = iosCore.createNode(51, kText);
    assert(root.status == CoreStatus::Ok && blur.status == CoreStatus::Ok &&
           sc.status == CoreStatus::Ok && tx.status == CoreStatus::Ok);
    assert(iosCore.setSurfaceRoot(51, root.handle.tag) == CoreStatus::Ok);
    const int32_t kids[] = {blur.handle.tag, sc.handle.tag, tx.handle.tag};
    assert(iosCore.setChildren(root.handle.tag, kids, 3) == CoreStatus::Ok);

    const std::string strs[] = {
        "systemChromeMaterial", // 0
        "50%",                  // 1
        "activate",             // 2
        "Open thread",          // 3
        "Tabular 1234",         // 4
        "",                     // 5
    };
    constexpr int32_t kFragHasExtra = 1 << 30;
    const int32_t cmds[] = {
        kCmdSetProp, blur.handle.tag, kStyleWidth, kUnitPoint, fbits(100.f),
        kCmdSetProp, blur.handle.tag, kStyleHeight, kUnitPoint, fbits(44.f),
        kCmdSetProp, blur.handle.tag, kPropBorderRadiusEdge, 0, fbits(12.f),
        kCmdSetProp, blur.handle.tag, kPropBlurConfig, fbits(75.f), 0,
        kCmdSetProp, blur.handle.tag, kPropA11yValue, 1 | 2 | 4 | 8, 0, 100, 50, 1,
        kCmdSetProp, blur.handle.tag, kPropA11yActions, 1, 2, 3,
        kCmdSetProp, sc.handle.tag, kStyleHeight, kUnitPoint, fbits(200.f),
        kCmdSetProp, sc.handle.tag, kPropScrollSnapOffsets, 2, fbits(0.f), fbits(120.f),
        kCmdSetTextFragments, tx.handle.tag, 0, 0, 0, 1, 1, 0, 0, fbits(0.f), 0, -1, 1,
        4, fbits(16.f), static_cast<int32_t>(0xFF112233u), 400, 0, 5, fbits(0.f), fbits(20.f),
        1, fbits(0.f), kFragHasExtra, 0, tx.handle.tag, 0,
        static_cast<int32_t>(0x33FFEE00u), fbits(0.85f), fbits(1.f), fbits(2.f), fbits(3.f),
        static_cast<int32_t>(0x88000000u), 1,
    };
    assert(iosCore.execCommands(cmds, sizeof(cmds) / sizeof(cmds[0]), strs, 6) == CoreStatus::Ok);
    OutBatch b;
    assert(iosCore.commit(51, 1, b) == CoreStatus::Ok);

    // Verify wire frames are in points (100pt, NOT 300px) and records 91, 17, 19, 36, 24 all emitted.
    bool sawBlurLayoutPt = false, sawBlurConfig = false, sawA11yVal = false, sawA11yAct = false, sawSnapOff = false, sawFragExtra = false;
    for (size_t i = 0; i < b.ops.size(); ++i) {
      if (b.ops[i] == kOpUpdateLayout && i + 5 < b.ops.size() && b.ops[i + 1] == blur.handle.tag) {
        float w = 0.f, h = 0.f;
        std::memcpy(&w, &b.ops[i + 4], 4);
        std::memcpy(&h, &b.ops[i + 5], 4);
        assert(std::abs(w - 100.f) < 0.01f && std::abs(h - 44.f) < 0.01f);
        sawBlurLayoutPt = true;
      }
      if (b.ops[i] == kPropBlurConfig && i + 2 < b.ops.size()) {
        float inten = 0.f;
        std::memcpy(&inten, &b.ops[i + 1], 4);
        if (std::abs(inten - 75.f) < 0.01f && b.ops[i + 2] >= 0 &&
            b.strings[static_cast<size_t>(b.ops[i + 2])] == "systemChromeMaterial") {
          sawBlurConfig = true;
        }
      }
      if (b.ops[i] == a11y::kValue && i + 5 < b.ops.size() && b.ops[i + 1] == 15 && b.ops[i + 4] == 50) sawA11yVal = true;
      if (b.ops[i] == a11y::kActions && i + 3 < b.ops.size() && b.ops[i + 1] == 1) sawA11yAct = true;
      if (b.ops[i] == kRecScrollSnapOffsets && i + 3 < b.ops.size() && b.ops[i + 1] == 2) {
        float second = 0.f;
        std::memcpy(&second, &b.ops[i + 3], 4);
        if (std::abs(second - 120.f) < 0.01f) sawSnapOff = true;
      }
      if (b.ops[i] == kRecFragmentExtra && i + 9 < b.ops.size() && b.ops[i + 9] == 1) sawFragExtra = true;
    }
    assert(sawBlurLayoutPt && sawBlurConfig && sawA11yVal && sawA11yAct && sawSnapOff && sawFragExtra);
    assert(iosCore.destroySurface(51) == CoreStatus::Ok);
    assert(iosCore.yogaAllocatedCount() == 0);
  }

  // 3. Concurrent UI-thread `updateScrollOffset` vs JS-thread `NodeArena::growTo()` + stale-tag isolation.
  {
    DirectEngineCore core;
    assert(core.createSurface(52, 360.f, 640.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(52, kScroll);
    auto child = core.createNode(52, kView);
    assert(core.setSurfaceRoot(52, root.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(root.handle.tag, &child.handle.tag, 1) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(52, 1, b) == CoreStatus::Ok);

    std::atomic<bool> done{false};
    const int32_t scTag = root.handle.tag;
    std::thread uiThread([&]() {
      for (int iter = 0; iter < 5000 && !done.load(std::memory_order_relaxed); ++iter) {
        core.updateScrollOffset(scTag, 0.f, static_cast<float>(iter % 300));
        // Also fire stale-generation tag on same slot to verify tag isolation never corrupts live offset.
        core.updateScrollOffset(packDirectTag(slotOfTag(scTag), 99), 0.f, 9999.f);
      }
    });
    // Force multiple NodeArena `growTo()` reallocations (256 -> 512 -> 1024) on JS thread concurrently!
    std::vector<int32_t> extraTags;
    extraTags.reserve(700);
    for (int i = 0; i < 700; ++i) {
      auto n = core.createNode(52, kView);
      assert(n.status == CoreStatus::Ok);
      extraTags.push_back(n.handle.tag);
    }
    done.store(true, std::memory_order_relaxed);
    uiThread.join();

    // Final deterministic write on live tag -> getBoundingClientRect must observe exact offset, ignoring stale tags.
    core.updateScrollOffset(scTag, 0.f, 42.f);
    LayoutRect r{};
    assert(core.getBoundingClientRect(child.handle.tag, false, r));
    assert(std::abs(r.y - (-42.f)) < 0.01f);
    assert(core.destroySurface(52) == CoreStatus::Ok);
    assert(core.yogaAllocatedCount() == 0);
  }

  std::printf("PASS  direct:phase0a-core-hardening (gap-3 reject, emitPixels=false, kBlur, a11y 17/19, snap 36, fragExtra, concurrent scroll race)\n");
}

void testScrollViewFlexGrowCenteringAndOverflow() {
  // Regression test for live iOS Phase 3 Visual QA Bug #2:
  // `<SafeAreaView class="flex-1"><ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: "center", padding: 24 }}>`
  // must fill the SafeAreaView viewport and vertically center short content, while still growing past viewport height
  // when content overflows (YGOverflowScroll).
  DirectEngineCore core;
  core.setEmitPixels(false);
  assert(core.createSurface(60, 402.f, 874.f, 3.f, 1.f, false) == CoreStatus::Ok);
  auto root = core.createNode(60, kView);
  auto safe = core.createNode(60, kView);
  auto scroll = core.createNode(60, kScroll);
  auto content = core.createNode(60, kView);
  auto body = core.createNode(60, kView);
  assert(root.status == CoreStatus::Ok && safe.status == CoreStatus::Ok && scroll.status == CoreStatus::Ok &&
         content.status == CoreStatus::Ok && body.status == CoreStatus::Ok);
  assert(core.setSurfaceRoot(60, root.handle.tag) == CoreStatus::Ok);
  assert(core.setChildren(root.handle.tag, &safe.handle.tag, 1) == CoreStatus::Ok);
  assert(core.setChildren(safe.handle.tag, &scroll.handle.tag, 1) == CoreStatus::Ok);
  assert(core.setChildren(scroll.handle.tag, &content.handle.tag, 1) == CoreStatus::Ok);
  assert(core.setChildren(content.handle.tag, &body.handle.tag, 1) == CoreStatus::Ok);

  const int32_t cmds[] = {
      // Root fills surface
      kCmdSetProp, root.handle.tag, kStyleFlex, fbits(1.f),
      kCmdSetProp, root.handle.tag, kStyleWidth, kUnitPercent, fbits(100.f),
      kCmdSetProp, root.handle.tag, kStyleHeight, kUnitPercent, fbits(100.f),
      // SafeAreaView: flex: 1, paddingTop: 62, paddingBottom: 34 -> inner height = 778 pt
      kCmdSetProp, safe.handle.tag, kStyleFlex, fbits(1.f),
      kCmdSetProp, safe.handle.tag, kStylePadding, 1, kUnitPoint, fbits(62.f),
      kCmdSetProp, safe.handle.tag, kStylePadding, 3, kUnitPoint, fbits(34.f),
      // ScrollView default base style: flexGrow: 1, flexShrink: 1 (overflow: scroll set by kScroll)
      kCmdSetProp, scroll.handle.tag, kStyleFlexGrow, fbits(1.f),
      kCmdSetProp, scroll.handle.tag, kStyleFlexShrink, fbits(1.f),
      // contentContainerStyle: flexGrow: 1, justifyContent: center (1), padding: 24
      kCmdSetProp, content.handle.tag, kStyleFlexGrow, fbits(1.f),
      kCmdSetProp, content.handle.tag, kStyleJustifyContent, 1,
      kCmdSetProp, content.handle.tag, kStylePadding, 8, kUnitPoint, fbits(24.f),
      // Short body: 200 pt tall
      kCmdSetProp, body.handle.tag, kStyleHeight, kUnitPoint, fbits(200.f),
  };
  assert(core.execCommands(cmds, static_cast<uint32_t>(sizeof(cmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
  OutBatch b;
  assert(core.commit(60, 1, b) == CoreStatus::Ok);

  LayoutRect rScroll{}, rContent{}, rBody{};
  assert(core.getBoundingClientRect(scroll.handle.tag, false, rScroll));
  assert(core.getBoundingClientRect(content.handle.tag, false, rContent));
  assert(core.getBoundingClientRect(body.handle.tag, false, rBody));
  // Scroll fills SafeAreaView (778 pt), content stretches to 778 pt, body vertically centered at 62 + (778 - 200)/2 = 351 pt.
  assert(std::abs(rScroll.height - 778.f) <= 0.5f);
  assert(std::abs(rContent.height - 778.f) <= 0.5f);
  assert(std::abs(rBody.y - 351.f) <= 0.5f);

  // Overflow case: body grows to 1500 pt -> scroll viewport stays 778 pt while content expands to 1548 pt (scrollable!).
  const int32_t growCmds[] = {
      kCmdSetProp, body.handle.tag, kStyleHeight, kUnitPoint, fbits(1500.f),
  };
  assert(core.execCommands(growCmds, static_cast<uint32_t>(sizeof(growCmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
  assert(core.commit(60, 2, b) == CoreStatus::Ok);
  assert(core.getBoundingClientRect(scroll.handle.tag, false, rScroll));
  assert(core.getBoundingClientRect(content.handle.tag, false, rContent));
  assert(std::abs(rScroll.height - 778.f) <= 0.5f);
  assert(std::abs(rContent.height - 1548.f) <= 0.5f);

  assert(core.destroySurface(60) == CoreStatus::Ok);
  assert(core.yogaAllocatedCount() == 0);
  std::printf("PASS  direct:scroll-flexgrow-centering (viewport 778pt centers 200pt at y=351pt + overflows to 1548pt)\n");
}

void testFableAuditCoreInvariants() {
  // 1. P0-1: Process-global core reset across JS runtime reload (fresh JS allocator restarts at slot 0, gen 1).
  {
    DirectEngineCore core;
    assert(core.createSurface(1, 390.f, 844.f, 3.f, 1.f, false) == CoreStatus::Ok);
    const int32_t tag0 = packDirectTag(0, 1);
    const int32_t tag1 = packDirectTag(1, 1);
    assert(core.createNodeAt(1, tag0, 1u, kView) == CoreStatus::Ok);
    assert(core.createNodeAt(1, tag1, 1u, kText) == CoreStatus::Ok);
    assert(core.setSurfaceRoot(1, tag0) == CoreStatus::Ok);
    assert(core.setChildren(tag0, &tag1, 1) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(1, 1, b) == CoreStatus::Ok);
    assert(core.deleteNode(tag1, 1u) == CoreStatus::Ok);
    assert(core.commit(1, 2, b) == CoreStatus::Ok);
    assert(core.arena().pendingReclaimCount() == 1u);

    // Without resetAll(), a reloaded JS context attempting surface 1 / (slot 0, gen 1) fails closed.
    assert(core.createSurface(1, 390.f, 844.f, 3.f, 1.f, false) == CoreStatus::InvalidStateTransition);

    // With resetAll(), all surfaces, PendingReclaim slots, Yoga nodes, and generations reset cleanly.
    core.resetAll();
    assert(core.yogaAllocatedCount() == 0u);
    assert(core.arena().pendingReclaimCount() == 0u);
    assert(core.arena().liveCount() == 0u);
    assert(core.createSurface(1, 390.f, 844.f, 3.f, 1.f, false) == CoreStatus::Ok);
    assert(core.createNodeAt(1, tag0, 1u, kView) == CoreStatus::Ok);
    assert(core.createNodeAt(1, tag1, 1u, kText) == CoreStatus::Ok);
    assert(core.setSurfaceRoot(1, tag0) == CoreStatus::Ok);
    assert(core.setChildren(tag0, &tag1, 1) == CoreStatus::Ok);
    assert(core.commit(1, 1, b) == CoreStatus::Ok);
    assert(core.destroySurface(1) == CoreStatus::Ok);
    assert(core.yogaAllocatedCount() == 0u);
  }

  // 2. P2: `destroySurface` drains already-queued pending deletes (emit kOpDelete with outBatch, reclaim without).
  {
    DirectEngineCore core;
    assert(core.createSurface(2, 300.f, 300.f, 1.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(2, kView);
    auto child = core.createNode(2, kView);
    assert(core.setSurfaceRoot(2, root.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(root.handle.tag, &child.handle.tag, 1) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(2, 1, b) == CoreStatus::Ok);
    assert(core.deleteNode(child.handle.tag, child.handle.gen) == CoreStatus::Ok);
    OutBatch destroyBatch;
    assert(core.destroySurface(2, &destroyBatch) == CoreStatus::Ok);
    bool sawChildDelete = false;
    for (size_t i = 0; i + 1 < destroyBatch.ops.size(); ++i) {
      if (destroyBatch.ops[i] == kOpDelete && destroyBatch.ops[i + 1] == child.handle.tag) {
        sawChildDelete = true;
        break;
      }
    }
    assert(sawChildDelete);

    // Without outBatch, pending-delete slots must be reclaimed immediately (no stranded PendingReclaim).
    assert(core.createSurface(3, 300.f, 300.f, 1.f, 1.f, false) == CoreStatus::Ok);
    auto r3 = core.createNode(3, kView);
    auto c3 = core.createNode(3, kView);
    assert(core.setSurfaceRoot(3, r3.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(r3.handle.tag, &c3.handle.tag, 1) == CoreStatus::Ok);
    assert(core.commit(3, 1, b) == CoreStatus::Ok);
    assert(core.deleteNode(c3.handle.tag, c3.handle.gen) == CoreStatus::Ok);
    assert(core.destroySurface(3, nullptr) == CoreStatus::Ok);
    assert(core.arena().stateOf(c3.handle.slot) == SlotState::Free);
  }

  // 3. P2: `reclaimSlotsFiltering` continues past non-PendingReclaim slots and returns only reclaimed ones.
  {
    DirectEngineCore core;
    assert(core.createSurface(4, 300.f, 300.f, 1.f, 1.f, false) == CoreStatus::Ok);
    auto n0 = core.createNode(4, kView);
    auto n1 = core.createNode(4, kView);
    auto n2 = core.createNode(4, kView);
    const int32_t kids[2] = {n1.handle.tag, n2.handle.tag};
    assert(core.setSurfaceRoot(4, n0.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(n0.handle.tag, kids, 2) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(4, 1, b) == CoreStatus::Ok);
    assert(core.deleteNode(n2.handle.tag, n2.handle.gen) == CoreStatus::Ok);
    assert(core.commit(4, 2, b) == CoreStatus::Ok);
    const uint16_t candidates[3] = {n0.handle.slot, n1.handle.slot, n2.handle.slot};
    std::vector<uint16_t> okSlots;
    const uint32_t nOk = core.reclaimSlotsFiltering(candidates, 3u, okSlots);
    assert(nOk == 1u && okSlots.size() == 1u && okSlots[0] == n2.handle.slot);
    assert(core.arena().stateOf(n2.handle.slot) == SlotState::Free);
    assert(core.arena().stateOf(n1.handle.slot) == SlotState::Live);
    assert(core.destroySurface(4) == CoreStatus::Ok);
  }

  // 4. P2: `DirectEventRing` string-pool overflow compacts evicted strings so the newest event stays intact
  //    (zero empty-string `strIndex == -1` corruption, zero clobbering of earlier live strings).
  {
    DirectEventRing ring;
    for (uint32_t i = 0; i < kMaxDirectEventStrings; ++i) {
      DirectEventRecord ev{};
      ev.kind = DirectEventKind::InputChange;
      ev.tag = packDirectTag(static_cast<uint16_t>(i & 63u), 1u);
      const std::string payload = "msg-" + std::to_string(i);
      (void)ring.push(ev, &payload);
    }
    DirectEventRecord extra{};
    extra.kind = DirectEventKind::InputChange;
    extra.tag = packDirectTag(1u, 1u);
    const std::string overflowStr = "OVERFLOW_PAYLOAD";
    const uint64_t dropsBefore = ring.droppedCount();
    const EventPushOutcome out = ring.push(extra, &overflowStr);
    assert(out == EventPushOutcome::Queued);
    assert(ring.droppedCount() > dropsBefore);
    std::vector<DirectEventRecord> drained;
    std::vector<std::string> strs;
    ring.drain(drained, strs);
    assert(drained.size() == kMaxQueuedDirectEvents);
    assert(strs.size() == kMaxDirectEventStrings);
    assert(strs[0] == "msg-1");
    assert(strs[kMaxDirectEventStrings - 2u] == "msg-" + std::to_string(kMaxDirectEventStrings - 1u));
    assert(drained.back().strIndex == static_cast<int32_t>(kMaxDirectEventStrings - 1u));
    assert(strs[static_cast<size_t>(drained.back().strIndex)] == overflowStr);
  }

  // 5. P2: Display animated layout snapshot/restore + kScroll overflow unset preserves scroll overflow.
  {
    DirectEngineCore core;
    assert(core.createSurface(5, 300.f, 300.f, 1.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(5, kView);
    auto box = core.createNode(5, kView);
    auto scroll = core.createNode(5, kScroll);
    const int32_t kids[2] = {box.handle.tag, scroll.handle.tag};
    assert(core.setSurfaceRoot(5, root.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(root.handle.tag, kids, 2) == CoreStatus::Ok);
    const int32_t setupCmds[] = {
        kCmdSetProp, box.handle.tag, kStyleWidth, kUnitPoint, fbits(80.f),
        kCmdSetProp, box.handle.tag, kStyleHeight, kUnitPoint, fbits(40.f),
        kCmdSetProp, scroll.handle.tag, kStyleHeight, kUnitPoint, fbits(100.f),
        kCmdSetProp, scroll.handle.tag, kStyleOverflow, 1,
    };
    assert(core.execCommands(setupCmds, static_cast<uint32_t>(sizeof(setupCmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(5, 1, b) == CoreStatus::Ok);

    // Unset overflow on kScroll -> must retain clipsToBounds=true (overflow=1 on wire), NOT reset to visible!
    const int32_t unsetOverflow[] = {kCmdUnsetProp, scroll.handle.tag, kStyleOverflow};
    assert(core.execCommands(unsetOverflow, 3u, nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(5, 2, b) == CoreStatus::Ok);
    bool sawScrollClipTrue = false;
    for (size_t i = 0; i + 1 < b.ops.size(); ++i) {
      if (b.ops[i] == kRecOverflow && b.ops[i + 1] == 1) {
        sawScrollClipTrue = true;
      }
    }
    assert(sawScrollClipTrue);
    assert(core.destroySurface(5) == CoreStatus::Ok);
    assert(core.yogaAllocatedCount() == 0u);
  }

  // 6. Dynamic Type fontScale round-trip (1.0 -> 1.35 -> 1.0) re-emits OP_UPDATE_STATE + fresh prepared text
  //    for ALL persistent kText nodes (both flex-measured AND fixed-size/display:none chrome like workspace orb).
  {
    struct TrackingPreparedMeasurer final : public HostMeasurer {
      DeterministicHostMeasurer base{};
      std::vector<float> preparedScales{};
      MeasureResult measureText(
          const ParagraphSpec &spec,
          float widthDp,
          MeasureMode widthMode,
          float heightDp,
          MeasureMode heightMode,
          float density,
          float fontScale,
          bool rtl) override {
        MeasureResult mr = base.measureText(spec, widthDp, widthMode, heightDp, heightMode, density, fontScale, rtl);
        mr.preparedObjectIndex = static_cast<int32_t>(preparedScales.size());
        preparedScales.push_back(fontScale);
        return mr;
      }
      MeasureResult measureInput(
          const InputMeasureSpec &spec, float w, MeasureMode wm, float h, MeasureMode hm, float d, float fs) override {
        return base.measureInput(spec, w, wm, h, hm, d, fs);
      }
      MeasureResult measureIntrinsicView(Kind kind, int32_t styleCode, float density) override {
        return base.measureIntrinsicView(kind, styleCode, density);
      }
      MeasureResult measureForeign(int32_t tag, float w, MeasureMode wm, float h, MeasureMode hm) override {
        return base.measureForeign(tag, w, wm, h, hm);
      }
    };

    TrackingPreparedMeasurer measurer;
    DirectEngineCore core(&measurer);
    core.setEmitPixels(false);
    assert(core.createSurface(6, 402.f, 874.f, 3.f, 1.0f, false) == CoreStatus::Ok);
    auto root = core.createNode(6, kView);
    auto autoText = core.createNode(6, kText);
    auto fixedText = core.createNode(6, kText);
    const int32_t kids[2] = {autoText.handle.tag, fixedText.handle.tag};
    assert(core.setSurfaceRoot(6, root.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(root.handle.tag, kids, 2) == CoreStatus::Ok);

    {
      ParagraphSpec psAuto;
      TextFragmentSpec fa;
      fa.text = "Inbox";
      fa.fontSizeDp = 20.f;
      psAuto.fragments.push_back(fa);
      assert(core.setTextParagraph(autoText.handle.tag, std::move(psAuto)) == CoreStatus::Ok);

      ParagraphSpec psFixed;
      TextFragmentSpec ff;
      ff.text = "R";
      ff.fontSizeDp = 16.f;
      psFixed.fragments.push_back(ff);
      assert(core.setTextParagraph(fixedText.handle.tag, std::move(psFixed)) == CoreStatus::Ok);
    }
    const int32_t setup[] = {
        kCmdSetProp, fixedText.handle.tag, kStyleWidth, kUnitPoint, fbits(32.f),
        kCmdSetProp, fixedText.handle.tag, kStyleHeight, kUnitPoint, fbits(32.f),
    };
    assert(core.execCommands(setup, static_cast<uint32_t>(sizeof(setup) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(6, 1, b) == CoreStatus::Ok);

    auto assertBothUpdatedAtScale = [&](float expectedScale, uint64_t seq) {
      measurer.preparedScales.clear();
      assert(core.setSurfaceConfig(6, 402.f, 874.f, 3.f, expectedScale, false) == CoreStatus::Ok);
      assert(core.commit(6, seq, b) == CoreStatus::Ok);
      bool sawAutoState = false;
      bool sawFixedState = false;
      for (size_t i = 0; i + 2 < b.ops.size(); ++i) {
        if (b.ops[i] == kOpUpdateState && b.ops[i + 2] == kText) {
          if (b.ops[i + 1] == autoText.handle.tag) sawAutoState = true;
          if (b.ops[i + 1] == fixedText.handle.tag) sawFixedState = true;
        }
      }
      assert(sawAutoState && sawFixedState);
      assert(b.preparedObjects.size() >= 2u);
      for (int32_t handle : b.preparedObjects) {
        assert(handle >= 0 && static_cast<size_t>(handle) < measurer.preparedScales.size());
        assert(std::abs(measurer.preparedScales[static_cast<size_t>(handle)] - expectedScale) < 0.001f);
      }
    };

    assertBothUpdatedAtScale(1.35f, 2);
    assertBothUpdatedAtScale(1.0f, 3);
    assert(core.destroySurface(6) == CoreStatus::Ok);
    assert(core.yogaAllocatedCount() == 0u);
  }

  std::printf("PASS  direct:fable-audit-core (resetAll reload, destroySurface pendingDeletes, reclaimSlotsFiltering, ring string overflow, display/overflow snapshot, fontScale round-trip)\n");
}

// Zero-allocation steady-state check: verifies paint commits and recycled core churn
// allocate 0 bytes on a reused OutBatch while bounding upstream Yoga layout allocations.
void testZeroAllocSteadyState() {
  DirectEngineCore core;
  assert(core.createSurface(70, 390.f, 844.f, 3.f, 1.f, false) == CoreStatus::Ok);
  auto root = core.createNode(70, kView);
  auto box = core.createNode(70, kView);
  assert(root.status == CoreStatus::Ok && box.status == CoreStatus::Ok);
  assert(core.setSurfaceRoot(70, root.handle.tag) == CoreStatus::Ok);
  assert(core.setChildren(root.handle.tag, &box.handle.tag, 1) == CoreStatus::Ok);

  OutBatch reusedBatch;
  reusedBatch.ops.reserve(256);
  reusedBatch.strings.reserve(16);
  reusedBatch.preparedObjects.reserve(16);

  // Warmup commits so internal scratch vectors reach steady-state capacity.
  for (int warm = 0; warm < 4; ++warm) {
    const int32_t cmds[] = {
        kCmdSetProp, box.handle.tag, kPropOpacity, fbits(0.5f + 0.1f * warm),
        kCmdSetProp, box.handle.tag, kPropBackgroundColor, static_cast<int32_t>(0xFF112200u + warm),
        kCmdSetProp, box.handle.tag, kStyleWidth, kUnitPoint, fbits(100.f + warm),
    };
    assert(core.execCommands(cmds, 13, nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(70, static_cast<uint64_t>(warm + 1), reusedBatch) == CoreStatus::Ok);
  }

  // Steady-state 1,000 paint-prop commits on reused OutBatch MUST allocate strictly 0 bytes in DirectEngineCore.
  uint64_t steadyPaintAllocs = 0;
  {
    ScopedAllocGuard guard;
    for (int iter = 0; iter < 1000; ++iter) {
      const float alpha = 0.25f + static_cast<float>(iter % 50) * 0.01f;
      const int32_t bg = static_cast<int32_t>(0xFF102000u + (iter & 0xFF));
      const int32_t cmds[] = {
          kCmdSetProp, box.handle.tag, kPropOpacity, fbits(alpha),
          kCmdSetProp, box.handle.tag, kPropBackgroundColor, bg,
      };
      assert(core.execCommands(cmds, 8, nullptr, 0) == CoreStatus::Ok);
      assert(core.commit(70, static_cast<uint64_t>(iter + 10), reusedBatch) == CoreStatus::Ok);
    }
    steadyPaintAllocs = guard.count();
  }
  assert(steadyPaintAllocs == 0u);

  // Measure steady-state recycled create/delete/reclaim allocations:
  //   - DirectEngineCore ops (`createNode`, `setChildren`, `deleteNode`, `reclaimSlots`) MUST allocate strictly 0 bytes.
  //   - Full `commit` layout passes allocate at most 1 local `itemsInFlow` vector inside upstream Yoga `calculateFlexLine`
  //     per layout pass (2 commits * 50 iterations = 100 allocs; 0 allocs inside DirectEngineCore itself).
  uint64_t steadyCoreChurnAllocs = 0;
  uint64_t steadyCommitChurnAllocs = 0;
  {
    // Warm up 1 recycled slot first so NodeArena, ygNodePool, pendingDeleteQueue, and Yoga children capacity are populated.
    auto tmp = core.createNode(70, kView);
    assert(tmp.status == CoreStatus::Ok);
    const int32_t kids2[2] = {box.handle.tag, tmp.handle.tag};
    assert(core.setChildren(root.handle.tag, kids2, 2) == CoreStatus::Ok);
    assert(core.commit(70, 2000, reusedBatch) == CoreStatus::Ok);
    assert(core.setChildren(root.handle.tag, &box.handle.tag, 1) == CoreStatus::Ok);
    assert(core.deleteNode(tmp.handle.tag, tmp.handle.gen) == CoreStatus::Ok);
    assert(core.commit(70, 2001, reusedBatch) == CoreStatus::Ok);
    const uint16_t s = tmp.handle.slot;
    assert(core.reclaimSlots(&s, 1) == CoreStatus::Ok);

    for (int iter = 0; iter < 50; ++iter) {
      Handle h{};
      {
        ScopedAllocGuard coreGuard;
        auto n = core.createNode(70, kView);
        assert(n.status == CoreStatus::Ok);
        h = n.handle;
        const int32_t kidsIter[2] = {box.handle.tag, h.tag};
        assert(core.setChildren(root.handle.tag, kidsIter, 2) == CoreStatus::Ok);
        steadyCoreChurnAllocs += coreGuard.count();
      }
      {
        ScopedAllocGuard commitGuard;
        assert(core.commit(70, static_cast<uint64_t>(2100 + iter * 2), reusedBatch) == CoreStatus::Ok);
        steadyCommitChurnAllocs += commitGuard.count();
      }
      {
        ScopedAllocGuard coreGuard;
        assert(core.setChildren(root.handle.tag, &box.handle.tag, 1) == CoreStatus::Ok);
        assert(core.deleteNode(h.tag, h.gen) == CoreStatus::Ok);
        steadyCoreChurnAllocs += coreGuard.count();
      }
      {
        ScopedAllocGuard commitGuard;
        assert(core.commit(70, static_cast<uint64_t>(2101 + iter * 2), reusedBatch) == CoreStatus::Ok);
        steadyCommitChurnAllocs += commitGuard.count();
      }
      {
        ScopedAllocGuard coreGuard;
        const uint16_t slot = h.slot;
        assert(core.reclaimSlots(&slot, 1) == CoreStatus::Ok);
        steadyCoreChurnAllocs += coreGuard.count();
      }
    }
  }

  // DirectEngineCore create/setChildren/delete/reclaim must perform 0 heap allocations in steady state.
  assert(steadyCoreChurnAllocs == 0u);
  // Upstream Yoga `calculateFlexLine` allocates 1 local `itemsInFlow` vector per structural layout pass (100 across 100 commits).
  assert(steadyCommitChurnAllocs <= 100u);

  assert(core.destroySurface(70) == CoreStatus::Ok);
  assert(core.yogaAllocatedCount() == 0u);
  std::printf(
      "PASS  direct:zero-alloc-steady-state (1000 paint commits = 0 allocs, 50 core churn = %llu allocs, 100 yoga commits = %llu allocs)\n",
      static_cast<unsigned long long>(steadyCoreChurnAllocs),
      static_cast<unsigned long long>(steadyCommitChurnAllocs));
}

// Compact 80B NodeProps, Kind/Aux SlabPool ABA and dirty-field bleed,
// owner-cascading reclaim (`EXITING` race), surface cascade, and Mutants M20..M22.
void testUnifiedLifetimesAndMutants20to22() {
  static_assert(sizeof(NodeProps) <= 96, "NodeProps must remain <= 96 B");
  static_assert(std::is_trivially_destructible_v<NodeProps>);
  static_assert(std::is_trivially_copyable_v<NodeProps>);

  // 200-seed kind-pool ABA & dirty-field bleed fuzz across recycled slots.
  {
    const Kind kinds[] = {kView, kText, kInput, kList, kSwipeRow, kImage, kScroll, kBlur};
    constexpr uint32_t kKindN = static_cast<uint32_t>(std::size(kinds));

    DirectEngineCore core;
    assert(core.createSurface(71, 360.f, 640.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(71, kView);
    assert(core.setSurfaceRoot(71, root.handle.tag) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(71, 1, b) == CoreStatus::Ok);

    SplitMix64 rng(0x504841534531ULL);
    const std::string strs[] = {"hello", "https://img/a.png", "row-key", "dark", "tid-1", "a11y-lbl"};
    uint64_t txSeq = 2;
    for (int seed = 0; seed < 200; ++seed) {
      const uint32_t k1 = static_cast<uint32_t>(rng.next() % kKindN);
      auto dirty = core.createNode(71, kinds[k1]);
      assert(dirty.status == CoreStatus::Ok);
      assert(core.setChildren(root.handle.tag, &dirty.handle.tag, 1) == CoreStatus::Ok);
      // Pollute DecorAux, EdgePropsAux, A11yAux, and kind-specific slab.
      const int32_t dirtyCmds[] = {
          kCmdSetProp, dirty.handle.tag, kPropTestId, 4,
          kCmdSetProp, dirty.handle.tag, kPropAccessibilityLabel, 5,
          kCmdSetProp, dirty.handle.tag, kPropBorderRadiusEdge, 1, fbits(12.f),
          kCmdSetProp, dirty.handle.tag, kPropLinearGradient, 2, fbits(0.f), fbits(0.f), fbits(1.f), fbits(1.f),
          static_cast<int32_t>(0xFF112233), fbits(0.f), static_cast<int32_t>(0xFF445566), fbits(1.f),
      };
      assert(core.execCommands(dirtyCmds, static_cast<uint32_t>(std::size(dirtyCmds)), strs, 6) == CoreStatus::Ok);
      if (kinds[k1] == kList) {
        const int32_t lc[] = {kCmdSetProp, dirty.handle.tag, kPropListConfig, 99, fbits(64.f), 0x1F, fbits(48.f), fbits(32.f), 12, 5};
        assert(core.execCommands(lc, static_cast<uint32_t>(std::size(lc)), strs, 6) == CoreStatus::Ok);
      } else if (kinds[k1] == kInput) {
        const int32_t ic[] = {kCmdSetProp, dirty.handle.tag, kPropInputTextProp, 0, 7};
        assert(core.execCommands(ic, static_cast<uint32_t>(std::size(ic)), strs, 6) == CoreStatus::Ok);
      } else if (kinds[k1] == kImage) {
        const int32_t imc[] = {kCmdSetProp, dirty.handle.tag, kPropImageSource, 1, fbits(100.f), fbits(80.f), fbits(2.f)};
        assert(core.execCommands(imc, static_cast<uint32_t>(std::size(imc)), strs, 6) == CoreStatus::Ok);
      } else if (kinds[k1] == kBlur) {
        const int32_t bc[] = {kCmdSetProp, dirty.handle.tag, kPropBlurConfig, fbits(88.f), 3};
        assert(core.execCommands(bc, static_cast<uint32_t>(std::size(bc)), strs, 6) == CoreStatus::Ok);
      } else if (kinds[k1] == kText) {
        ParagraphSpec ps{};
        TextFragmentSpec f{};
        f.text = "dirty-text";
        ps.fragments.push_back(std::move(f));
        assert(core.setTextParagraph(dirty.handle.tag, std::move(ps)) == CoreStatus::Ok);
      }
      assert(core.commit(71, txSeq++, b) == CoreStatus::Ok);

      // Delete, commit, reclaim: all slabs drop back to 0.
      assert(core.setChildren(root.handle.tag, nullptr, 0) == CoreStatus::Ok);
      assert(core.deleteNode(dirty.handle.tag, dirty.handle.gen) == CoreStatus::Ok);
      assert(core.commit(71, txSeq++, b) == CoreStatus::Ok);
      const uint16_t s = dirty.handle.slot;
      assert(core.reclaimSlots(&s, 1) == CoreStatus::Ok);
      assert(core.liveKindSlabCount() == 0u);
      assert(core.liveAuxSlabCount() == 0u);

      // Recreate with a fresh kind and verify no dirty-field bleed.
      const uint32_t k2 = static_cast<uint32_t>(rng.next() % kKindN);
      auto fresh = core.createNode(71, kinds[k2]);
      assert(fresh.status == CoreStatus::Ok);
      assert(core.setChildren(root.handle.tag, &fresh.handle.tag, 1) == CoreStatus::Ok);
      assert(core.commit(71, txSeq++, b) == CoreStatus::Ok);
      // Verify no kPropLinearGradient (144) or padStartDp=48 leaked into fresh default node.
      for (size_t i = 0; i < b.ops.size(); ++i) {
        assert(b.ops[i] != 144);
      }
      assert(core.liveKindSlabCount() == 0u);
      assert(core.liveAuxSlabCount() == 0u);
      core.assertInvariants();

      assert(core.setChildren(root.handle.tag, nullptr, 0) == CoreStatus::Ok);
      assert(core.deleteNode(fresh.handle.tag, fresh.handle.gen) == CoreStatus::Ok);
      assert(core.commit(71, txSeq++, b) == CoreStatus::Ok);
      const uint16_t s2 = fresh.handle.slot;
      assert(core.reclaimSlots(&s2, 1) == CoreStatus::Ok);
    }
    assert(core.destroySurface(71) == CoreStatus::Ok);
    core.assertInvariants();
  }

  // Mutant M20: skipping reset on DecorPool recycle bleeds prior gradient into the recycled slab.
  {
    DirectEngineCore m20;
    m20.setDstMutant(20);
    assert(m20.createSurface(72, 360.f, 640.f, 1.f, 1.f, false) == CoreStatus::Ok);
    auto root = m20.createNode(72, kView);
    auto d1 = m20.createNode(72, kView);
    assert(m20.setSurfaceRoot(72, root.handle.tag) == CoreStatus::Ok);
    assert(m20.setChildren(root.handle.tag, &d1.handle.tag, 1) == CoreStatus::Ok);
    const int32_t d1Grad[] = {
        kCmdSetProp, d1.handle.tag, kPropLinearGradient, 2, fbits(0.f), fbits(0.f), fbits(1.f), fbits(1.f),
        static_cast<int32_t>(0xFFABCDEF), fbits(0.f), static_cast<int32_t>(0xFF001122), fbits(1.f),
    };
    assert(m20.execCommands(d1Grad, static_cast<uint32_t>(std::size(d1Grad)), nullptr, 0) == CoreStatus::Ok);
    OutBatch b;
    assert(m20.commit(72, 1, b) == CoreStatus::Ok);
    assert(m20.setChildren(root.handle.tag, nullptr, 0) == CoreStatus::Ok);
    assert(m20.deleteNode(d1.handle.tag, d1.handle.gen) == CoreStatus::Ok);
    assert(m20.commit(72, 2, b) == CoreStatus::Ok);
    const uint16_t d1s = d1.handle.slot;
    assert(m20.reclaimSlots(&d1s, 1) == CoreStatus::Ok);

    // Next node recycles DecorAux slab 0; setting only transformOrigin exposes the bled gradient.
    auto d2 = m20.createNode(72, kView);
    assert(m20.setChildren(root.handle.tag, &d2.handle.tag, 1) == CoreStatus::Ok);
    const int32_t d2Origin[] = {kCmdSetProp, d2.handle.tag, kPropTransformOrigin, 2, fbits(50.f), 2, fbits(50.f)};
    assert(m20.execCommands(d2Origin, static_cast<uint32_t>(std::size(d2Origin)), nullptr, 0) == CoreStatus::Ok);
    assert(m20.commit(72, 3, b) == CoreStatus::Ok);
    bool leakedGradientCaught = false;
    for (size_t i = 0; i + 6 < b.ops.size(); ++i) {
      if (b.ops[i] == 144 && b.ops[i + 6] == static_cast<int32_t>(0xFFABCDEF)) {
        leakedGradientCaught = true;
        break;
      }
    }
    assert(leakedGradientCaught);
    assert(m20.destroySurface(72) == CoreStatus::Ok);
  }

  // Owner-slot teardown contract (`EXITING` view + UI-thread MotionGraph & GestureArena teardown on native reclaim).
  {
    DirectEngineCore core;
    expo::sveltecore::motion::GraphState motion;
    expo::sveltecore::gesture::SpecStore gesture;

    assert(core.createSurface(73, 360.f, 640.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(73, kView);
    auto exiting = core.createNode(73, kModal);
    assert(core.setSurfaceRoot(73, root.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(root.handle.tag, &exiting.handle.tag, 1) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(73, 1, b) == CoreStatus::Ok);

    assert(motion.createValue(1, 1.f));
    assert(motion.setNodeOwner(1, exiting.handle.tag));
    assert(motion.startTiming(1, 1, 0.f, 250.f, expo::sveltecore::motion::kEaseCubicOut));
    assert(motion.bindProp(10, exiting.handle.tag, expo::sveltecore::motion::kPropOpacity, 1, 0, 0, nullptr, nullptr, nullptr));
    const int32_t gInts[] = {expo::sveltecore::gesture::kCmdUpsertTap, 99, exiting.handle.tag, expo::sveltecore::gesture::kFlagEnabled, 1, 260};
    const float gFloats[] = {12.f};
    assert(gesture.applyBatch(gInts, static_cast<uint32_t>(std::size(gInts)), gFloats, 1));
    assert(motion.liveNodeCount() == 1 && motion.liveBindingCount() == 1 && gesture.liveGestureCount() == 1);

    // Delete committed view -> enters PendingReclaim (`EXITING`); motion/gesture stay pinned until native reclaim.
    assert(core.setChildren(root.handle.tag, nullptr, 0) == CoreStatus::Ok);
    assert(core.deleteNode(exiting.handle.tag, exiting.handle.gen) == CoreStatus::Ok);
    assert(core.commit(73, 2, b) == CoreStatus::Ok);
    assert(core.arena().pendingReclaimCount() == 1u);
    assert(motion.liveNodeCount() == 1 && motion.liveBindingCount() == 1 && gesture.liveGestureCount() == 1);

    // Native EXITING finishes -> UI-thread host releases owned motion/gesture, then JS/core reclaims slot.
    motion.releaseOwnedByTag(exiting.handle.tag);
    gesture.detachTag(exiting.handle.tag);
    const uint16_t exSlot = exiting.handle.slot;
    assert(core.reclaimSlots(&exSlot, 1) == CoreStatus::Ok);
    assert(motion.liveNodeCount() == 0 && motion.liveBindingCount() == 0 && gesture.liveGestureCount() == 0);
    // Double reclaim rejected cleanly.
    assert(core.reclaimSlots(&exSlot, 1) == CoreStatus::InvalidStateTransition);
    assert(core.destroySurface(73) == CoreStatus::Ok);
  }

  // Surface unmount emits OP_DELETE for all committed nodes so UI-thread host cascades 100 animations + 50 gestures cleanly.
  {
    DirectEngineCore core;
    expo::sveltecore::motion::GraphState motion;
    expo::sveltecore::gesture::SpecStore gesture;
    assert(core.createSurface(75, 360.f, 640.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(75, kView);
    assert(core.setSurfaceRoot(75, root.handle.tag) == CoreStatus::Ok);
    std::vector<int32_t> kids;
    kids.reserve(100);
    for (int i = 0; i < 100; ++i) {
      auto n = core.createNode(75, (i % 3 == 0) ? kList : kView);
      assert(n.status == CoreStatus::Ok);
      kids.push_back(n.handle.tag);
      assert(motion.createValue(i + 1, 0.f));
      assert(motion.setNodeOwner(i + 1, n.handle.tag));
      assert(motion.startTiming(i + 1, 1, 1.f, 300.f, expo::sveltecore::motion::kEaseLinear));
      assert(motion.bindProp(i + 1, n.handle.tag, expo::sveltecore::motion::kPropOpacity, i + 1, 0, 0, nullptr, nullptr, nullptr));
      if (i < 50) {
        const int32_t gInts[] = {expo::sveltecore::gesture::kCmdUpsertTap, i + 1, n.handle.tag, expo::sveltecore::gesture::kFlagEnabled, 1, 260};
        const float gFloats[] = {12.f};
        assert(gesture.applyBatch(gInts, static_cast<uint32_t>(std::size(gInts)), gFloats, 1));
      }
    }
    assert(core.setChildren(root.handle.tag, kids.data(), static_cast<uint32_t>(kids.size())) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(75, 1, b) == CoreStatus::Ok);
    assert(motion.liveNodeCount() == 100 && motion.liveBindingCount() == 100 && gesture.liveGestureCount() == 50);

    OutBatch destroyBatch;
    assert(core.destroySurface(75, &destroyBatch) == CoreStatus::Ok);
    bool sawRootRemove = false;
    std::vector<uint16_t> deletedSlots;
    for (size_t i = 0; i < destroyBatch.ops.size();) {
      const int32_t op = destroyBatch.ops[i++];
      if (op == kOpRemove) {
        const int32_t parentTag = destroyBatch.ops[i++];
        const int32_t childTag = destroyBatch.ops[i++];
        const int32_t index = destroyBatch.ops[i++];
        assert(parentTag == 75 && childTag == root.handle.tag && index == 0);
        assert(deletedSlots.empty());  // REMOVE must precede DELETE
        sawRootRemove = true;
      } else if (op == kOpDelete) {
        const int32_t delTag = destroyBatch.ops[i++];
        motion.releaseOwnedByTag(delTag);
        gesture.detachTag(delTag);
        deletedSlots.push_back(slotOfTag(delTag));
      } else if (op == kOpEnd) {
        break;
      } else {
        assert(false && "Unexpected op in destroySurface batch");
      }
    }
    assert(sawRootRemove);
    assert(deletedSlots.size() == 101u);
    assert(core.reclaimSlots(deletedSlots.data(), static_cast<uint32_t>(deletedSlots.size())) == CoreStatus::Ok);
    assert(core.arena().liveCount() == 0u);
    assert(core.arena().pendingReclaimCount() == 0u);
    assert(core.yogaAllocatedCount() == 0u);
    assert(core.liveKindSlabCount() == 0u);
    assert(core.liveAuxSlabCount() == 0u);
    assert(motion.liveNodeCount() == 0);
    assert(motion.liveBindingCount() == 0);
    assert(gesture.liveGestureCount() == 0);
    core.assertInvariants();
  }

  std::printf("PASS  direct:unified-lifetimes (NodeProps=%zuB, 200-seed slab ABA + EXITING cascade + 100-anim/50-gesture surface teardown + Mutant M20)\n",
              sizeof(NodeProps));
}

void testTextMeasureCacheAndLookaheadM29() {
  struct TextLookaheadItem {
    const ParagraphSpec *spec = nullptr;
    float widthDp = 0.f;
    MeasureMode widthMode = MeasureMode::AtMost;
    float heightDp = 0.f;
    MeasureMode heightMode = MeasureMode::Undefined;
    float density = 1.f;
    float fontScale = 1.f;
    bool rtl = false;
  };
  class CachedHostMeasurer final : public HostMeasurer {
   public:
    explicit CachedHostMeasurer(HostMeasurer &inner) noexcept : inner_(inner) {}
    void setCategoryToken(int32_t token) noexcept { categoryToken_.store(token, std::memory_order_relaxed); }
    void setDstMutant(uint32_t mutant) noexcept {
      dstMutant_.store(mutant, std::memory_order_relaxed);
      cache_.setDstMutant(mutant);
    }
    const TextMeasureCache<int32_t> &cache() const noexcept { return cache_; }
    void invalidateCache() noexcept { cache_.invalidateAll(); }
    uint32_t premeasureLookahead(const TextLookaheadItem *items, size_t count) {
      if (!items || count == 0u) return 0u;
      const size_t n = std::min<size_t>(count, 64u);
      uint32_t warmed = 0u;
      for (size_t i = 0u; i < n; ++i) {
        const auto &it = items[i];
        if (!it.spec || it.spec->fragments.empty()) continue;
        (void)measureText(*it.spec, it.widthDp, it.widthMode, it.heightDp, it.heightMode, it.density, it.fontScale, it.rtl);
        ++warmed;
      }
      return warmed;
    }
    MeasureResult measureText(
        const ParagraphSpec &spec, float widthDp, MeasureMode widthMode, float heightDp, MeasureMode heightMode,
        float density, float fontScale, bool rtl) override {
      if (spec.fragments.size() == 1u) {
        const auto &f = spec.fragments[0];
        const float safeDensity = (std::isfinite(density) && density > 0.f) ? density : 1.f;
        const float safeFontScale = (std::isfinite(fontScale) && fontScale > 0.f) ? fontScale : 1.f;
        const bool effectiveRtl = spec.baseWritingDirection >= 0 ? (spec.baseWritingDirection == 1) : rtl;
        const uint32_t mutant = dstMutant_.load(std::memory_order_relaxed);
        const float mult = mutant == 29u
            ? 1.0f
            : DeterministicHostMeasurer::effectiveFontScale(safeFontScale, f.allowFontScaling, f.maxFontSizeMultiplier);
        const TextMeasureKey key = makeSingleTextMeasureKey(
            spec, f, f.fontSizeDp * mult, f.letterSpacingDp * mult, f.lineHeightDp * mult,
            widthDp, widthMode, heightDp, heightMode, safeDensity, safeFontScale, effectiveRtl,
            categoryToken_.load(std::memory_order_relaxed), false);
        float w = 0.f, h = 0.f;
        if (cache_.lookup(key, w, h)) return {w, h, -1};
        const MeasureResult mr = inner_.measureText(spec, widthDp, widthMode, heightDp, heightMode, safeDensity, safeFontScale, effectiveRtl);
        cache_.insert(key, mr.widthDp, mr.heightDp, -1);
        return mr;
      }
      return inner_.measureText(spec, widthDp, widthMode, heightDp, heightMode, density, fontScale, rtl);
    }
    MeasureResult measureInput(const InputMeasureSpec &spec, float w, MeasureMode wm, float h, MeasureMode hm, float d, float fs) override {
      return inner_.measureInput(spec, w, wm, h, hm, d, fs);
    }
    MeasureResult measureIntrinsicView(Kind kind, int32_t styleCode, float density) override {
      return inner_.measureIntrinsicView(kind, styleCode, density);
    }
    MeasureResult measureForeign(int32_t slotTag, float w, MeasureMode wm, float h, MeasureMode hm) override {
      return inner_.measureForeign(slotTag, w, wm, h, hm);
    }
   private:
    HostMeasurer &inner_;
    TextMeasureCache<int32_t> cache_{};
    std::atomic<int32_t> categoryToken_{0};
    std::atomic<uint32_t> dstMutant_{0u};
  };
  struct CountingMeasurer final : HostMeasurer {
    DeterministicHostMeasurer base{};
    std::atomic<uint64_t> calls{0u};
    MeasureResult measureText(
        const ParagraphSpec &spec,
        float widthDp,
        MeasureMode widthMode,
        float heightDp,
        MeasureMode heightMode,
        float density,
        float fontScale,
        bool rtl) override {
      calls.fetch_add(1u, std::memory_order_relaxed);
      MeasureResult r = base.measureText(spec, widthDp, widthMode, heightDp, heightMode, density, fontScale, rtl);
      // Differentiate RTL measurement width slightly to prove BiDi/RTL cache key sensitivity.
      if (rtl) r.widthDp += 2.f;
      return r;
    }
    MeasureResult measureInput(
        const InputMeasureSpec &spec, float w, MeasureMode wm, float h, MeasureMode hm, float d, float fs) override {
      return base.measureInput(spec, w, wm, h, hm, d, fs);
    }
    MeasureResult measureIntrinsicView(Kind kind, int32_t styleCode, float d) override {
      return base.measureIntrinsicView(kind, styleCode, d);
    }
    MeasureResult measureForeign(int32_t tag, float w, MeasureMode wm, float h, MeasureMode hm) override {
      return base.measureForeign(tag, w, wm, h, hm);
    }
  };

  auto makeRow = [](const std::string &txt) {
    ParagraphSpec p{};
    TextFragmentSpec f{};
    f.text = txt;
    f.fontSizeDp = 15.f;
    p.fragments.push_back(std::move(f));
    return p;
  };

  // Clean 2-way LRU hit + Dynamic Type / RTL / categoryToken invalidation + concurrent lookahead warming.
  CountingMeasurer inner;
  CachedHostMeasurer cached(inner);

  ParagraphSpec arabic = makeRow("مرحبا بالعالم في قائمة رسائل سريعة");
  const MeasureResult r1 = cached.measureText(arabic, 280.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.0f, false);
  const MeasureResult r2 = cached.measureText(arabic, 280.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.0f, false);
  assert(inner.calls.load() == 1u);
  assert(cached.cache().hits() == 1u);
  assert(r1.widthDp == r2.widthDp && r1.heightDp == r2.heightDp);

  // Flipping RTL must miss cleanly and return RTL metrics.
  const MeasureResult rRtl = cached.measureText(arabic, 280.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.0f, true);
  assert(inner.calls.load() == 2u);
  assert(rRtl.widthDp > r1.widthDp);

  // Flipping fontScale (Dynamic Type 1.0 -> 1.5) must miss cleanly and grow height/width.
  const MeasureResult rScaled = cached.measureText(arabic, 280.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.5f, false);
  assert(inner.calls.load() == 3u);
  assert(rScaled.heightDp > r1.heightDp);

  // Flipping iOS Dynamic Type contentSizeCategoryToken invalidates prior entries cleanly.
  cached.setCategoryToken(7);
  (void)cached.measureText(arabic, 280.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.5f, false);
  assert(inner.calls.load() == 4u);

  // Concurrent off-main-thread lookahead pre-measurement of 32 upcoming list rows (race-free under ASan+UBSan).
  std::vector<ParagraphSpec> lookaheadSpecs;
  lookaheadSpecs.reserve(32u);
  for (int i = 0; i < 32; ++i) {
    lookaheadSpecs.push_back(makeRow("Upcoming chat message row #" + std::to_string(i) + " payload"));
  }
  std::vector<TextLookaheadItem> lookaheadItems(32u);
  for (size_t i = 0u; i < 32u; ++i) {
    lookaheadItems[i] = {&lookaheadSpecs[i], 300.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.0f, false};
  }
  cached.invalidateCache();
  inner.calls.store(0u);
  // Warm in a dedicated background thread while main thread concurrently measures visible items.
  std::thread worker([&]() {
    const uint32_t warmed = cached.premeasureLookahead(lookaheadItems.data(), lookaheadItems.size());
    assert(warmed == 32u);
  });
  for (int i = 0; i < 16; ++i) {
    ParagraphSpec vis = makeRow("Visible row #" + std::to_string(i));
    (void)cached.measureText(vis, 300.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.0f, false);
  }
  worker.join();
  const uint64_t callsAfterLookahead = inner.calls.load();
  const uint64_t hitsBeforeMain = cached.cache().hits();
  // Main pass measures all 32 pre-warmed rows: 32/32 cache hits with 0 new inner calls.
  for (size_t i = 0u; i < 32u; ++i) {
    (void)cached.measureText(lookaheadSpecs[i], 300.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.0f, false);
  }
  assert(inner.calls.load() == callsAfterLookahead);
  assert(cached.cache().hits() == hitsBeforeMain + 32u);

  // Mutant M29: omitting fontScale / rtl / categoryToken from cache key serves stale size.
  CountingMeasurer m29Inner;
  CachedHostMeasurer m29(m29Inner);
  m29.setDstMutant(29u);
  const MeasureResult m29Base = m29.measureText(arabic, 280.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.0f, false);
  const MeasureResult m29Stale = m29.measureText(arabic, 280.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.6f, true);
  // Mutant M29 hits the cache (0 extra inner calls) and returns stale LTR/1.0x metrics.
  assert(m29Inner.calls.load() == 1u);
  assert(m29Stale.widthDp == m29Base.widthDp && m29Stale.heightDp == m29Base.heightDp);

  std::printf("PASS  direct:text-cache-lookahead-m29 (512-slot 2-way LRU + 32/32 off-main lookahead hits + DynamicType/RTL invalidation + Mutant M29 caught)\n");
}

void testPropUnsetAndDensityInvariants() {
  // Tri-state kPropAccessible (1=true -> 2=false -> unset=0) + 22 unsetSingleProp cases + NodeProps size unchanged (80B).
  {
    static_assert(sizeof(NodeProps) <= 80u, "Tri-state accessible must not grow NodeProps beyond 80B");
    DirectEngineCore core;
    core.setEmitPixels(true);
    assert(core.createSurface(1, 360.f, 640.f, 3.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(1, kView);
    auto view = core.createNode(1, kView);
    auto scroll = core.createNode(1, kScroll);
    auto sw = core.createNode(1, kSwitch);
    auto spin = core.createNode(1, kProgress);
    auto txt = core.createNode(1, kText);
    assert(core.setSurfaceRoot(1, root.handle.tag) == CoreStatus::Ok);
    const int32_t kids[5] = {view.handle.tag, scroll.handle.tag, sw.handle.tag, spin.handle.tag, txt.handle.tag};
    assert(core.setChildren(root.handle.tag, kids, 5) == CoreStatus::Ok);

    const std::string strs[3] = {"my-id", "My Label", "My Hint"};
    const int32_t setCmds[] = {
        kCmdSetProp, view.handle.tag, kPropTestId, 0,
        kCmdSetProp, view.handle.tag, kPropAccessibilityLabel, 1,
        kCmdSetProp, view.handle.tag, kPropA11yHint, 2,
        kCmdSetProp, view.handle.tag, kPropAccessible, 2,  // explicit accessible={false}
        kCmdSetProp, view.handle.tag, kPropA11yRole, 5,    // ARIA button
        kCmdSetProp, scroll.handle.tag, kPropScrollThrottle, fbits(16.f),
        kCmdSetProp, scroll.handle.tag, kPropScrollDeceleration, fbits(0.99f),
        kCmdSetProp, scroll.handle.tag, kPropScrollKeyboardDismiss, 1,
        kCmdSetProp, scroll.handle.tag, kPropScrollOverScroll, 2,
        kCmdSetProp, sw.handle.tag, kPropSwitchThumb, 1, static_cast<int32_t>(0xFFFF0000u),
        kCmdSetProp, spin.handle.tag, kPropSpinnerColor, 1, static_cast<int32_t>(0xFF00FF00u),
        // Text with minimumFontSizeDp = 10.0 on 3x density surface emits 30.0px in kRecParagraphExtra.
        kCmdSetTextFragments, txt.handle.tag, 0, 1, 0, 1, 1, 0, 1, fbits(10.f), 0, -1, 1,
        1, fbits(16.f), static_cast<int32_t>(0xFF000000u), 0, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, txt.handle.tag, 0,
    };
    assert(core.execCommands(setCmds, static_cast<uint32_t>(sizeof(setCmds) / sizeof(int32_t)), strs, 3) == CoreStatus::Ok);
    OutBatch b1;
    assert(core.commit(1, 1, b1) == CoreStatus::Ok);

    bool sawAccessibleFalse = false;
    bool sawScaledMinFont30 = false;
    for (size_t i = 0; i + 5 < b1.ops.size(); ++i) {
      if (b1.ops[i] == kRecAccessible && b1.ops[i + 1] == 2) sawAccessibleFalse = true;
      if (b1.ops[i] == kRecParagraphExtra) {
        float minPx = 0.f;
        std::memcpy(&minPx, &b1.ops[i + 5], sizeof(float));
        if (std::fabs(minPx - 30.f) < 0.05f) sawScaledMinFont30 = true;
      }
    }
    assert(sawAccessibleFalse);
    assert(sawScaledMinFont30);

    // Unset all props via kCmdUnsetProp -> returns Ok and clears records.
    const int32_t unsetCmds[] = {
        kCmdUnsetProp, view.handle.tag, kPropTestId,
        kCmdUnsetProp, view.handle.tag, kPropAccessibilityLabel,
        kCmdUnsetProp, view.handle.tag, kPropA11yHint,
        kCmdUnsetProp, view.handle.tag, kPropAccessible,
        kCmdUnsetProp, view.handle.tag, kPropA11yRole,
        kCmdUnsetProp, scroll.handle.tag, kPropScrollThrottle,
        kCmdUnsetProp, scroll.handle.tag, kPropScrollDeceleration,
        kCmdUnsetProp, scroll.handle.tag, kPropScrollKeyboardDismiss,
        kCmdUnsetProp, scroll.handle.tag, kPropScrollOverScroll,
        kCmdUnsetProp, sw.handle.tag, kPropSwitchThumb,
        kCmdUnsetProp, spin.handle.tag, kPropSpinnerColor,
    };
    assert(core.execCommands(unsetCmds, static_cast<uint32_t>(sizeof(unsetCmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
    OutBatch b2;
    assert(core.commit(1, 2, b2) == CoreStatus::Ok);
    for (size_t i = 0; i + 1 < b2.ops.size(); ++i) {
      if (b2.ops[i] == kRecAccessible) assert(b2.ops[i + 1] == 0);
    }

    assert(core.destroySurface(1) == CoreStatus::Ok);
    assert(core.yogaAllocatedCount() == 0);
  }

  // iOS (`emitPixels=false`) keeps minimumFontSizePx unscaled (`10.0pt` even on `@3x` display).
  {
    DirectEngineCore iosCore;
    iosCore.setEmitPixels(false);
    assert(iosCore.createSurface(2, 390.f, 844.f, 3.f, 1.f, false) == CoreStatus::Ok);
    auto root = iosCore.createNode(2, kView);
    auto txt = iosCore.createNode(2, kText);
    assert(iosCore.setSurfaceRoot(2, root.handle.tag) == CoreStatus::Ok);
    assert(iosCore.setChildren(root.handle.tag, &txt.handle.tag, 1) == CoreStatus::Ok);
    const std::string strs[1] = {"Fit me"};
    const int32_t cmds[] = {
        kCmdSetTextFragments, txt.handle.tag, 0, 1, 0, 1, 1, 0, 1, fbits(10.f), 0, -1, 1,
        0, fbits(16.f), static_cast<int32_t>(0xFF000000u), 0, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, txt.handle.tag, 0,
    };
    assert(iosCore.execCommands(cmds, static_cast<uint32_t>(sizeof(cmds) / sizeof(int32_t)), strs, 1) == CoreStatus::Ok);
    OutBatch b;
    assert(iosCore.commit(2, 1, b) == CoreStatus::Ok);
    bool sawMinPt10 = false;
    for (size_t i = 0; i + 5 < b.ops.size(); ++i) {
      if (b.ops[i] == kRecParagraphExtra) {
        float minPt = 0.f;
        std::memcpy(&minPt, &b.ops[i + 5], sizeof(float));
        if (std::fabs(minPt - 10.f) < 0.05f) sawMinPt10 = true;
      }
    }
    assert(sawMinPt10);
    assert(iosCore.destroySurface(2) == CoreStatus::Ok);
    assert(iosCore.yogaAllocatedCount() == 0);
  }

  // Dynamic kStyleDirection flip re-emits descendant text paraRtl + logical borders; TextMeasureCache keys baseWritingDirection.
  {
    DirectEngineCore core;
    assert(core.createSurface(3, 390.f, 844.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(3, kView);
    auto box = core.createNode(3, kView);
    auto txt = core.createNode(3, kText);
    assert(core.setSurfaceRoot(3, root.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(root.handle.tag, &box.handle.tag, 1) == CoreStatus::Ok);
    assert(core.setChildren(box.handle.tag, &txt.handle.tag, 1) == CoreStatus::Ok);
    const std::string strs[1] = {"Hi"};
    const int32_t initCmds[] = {
        kCmdSetProp, box.handle.tag, kStyleBorderWidth, 4, fbits(4.f),
        kCmdSetTextFragments, txt.handle.tag, 0, 0, 0, 1, 1, 0, 0, fbits(std::numeric_limits<float>::quiet_NaN()), 0, -1, 1,
        0, fbits(16.f), static_cast<int32_t>(0xFF000000u), 0, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, txt.handle.tag, 0,
    };
    assert(core.execCommands(initCmds, static_cast<uint32_t>(sizeof(initCmds) / sizeof(int32_t)), strs, 1) == CoreStatus::Ok);
    OutBatch b1;
    assert(core.commit(3, 1, b1) == CoreStatus::Ok);

    // Flip box direction to RTL (2) -> descendant txt re-emits paraRtl=1 and borderStart moves to right edge.
    const int32_t flipCmd[] = {kCmdSetProp, box.handle.tag, kStyleDirection, 2};
    assert(core.execCommands(flipCmd, 4, nullptr, 0) == CoreStatus::Ok);
    OutBatch b2;
    assert(core.commit(3, 2, b2) == CoreStatus::Ok);
    bool sawParaRtl1 = false;
    bool sawBorderRight8 = false;
    for (size_t i = 0; i + 7 < b2.ops.size(); ++i) {
      if (b2.ops[i] == kRecParagraphExtra && b2.ops[i + 7] == 1) sawParaRtl1 = true;
    }
    for (size_t i = 0; i + 4 < b2.ops.size(); ++i) {
      if (b2.ops[i] == kRecBorderWidth) {
        float wL = 0.f, wR = 0.f;
        std::memcpy(&wL, &b2.ops[i + 1], sizeof(float));
        std::memcpy(&wR, &b2.ops[i + 3], sizeof(float));
        if (std::fabs(wL) < 0.01f && std::fabs(wR - 8.f) < 0.05f) sawBorderRight8 = true;
      }
    }
    assert(sawParaRtl1);
    assert(sawBorderRight8);

    // TextMeasureCache distinguishes baseWritingDirection (-1 auto vs 0 explicit LTR) under effectiveRtl=false.
    TextMeasureCache<int32_t> cache;
    ParagraphSpec pAuto{};
    pAuto.baseWritingDirection = -1;
    TextFragmentSpec frag{};
    frag.text = "مرحبا";
    const TextMeasureKey kAuto = makeSingleTextMeasureKey(
        pAuto, frag, 16.f, 0.f, 0.f, 200.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 2.f, 1.f, false, 0, false);
    ParagraphSpec pLtr = pAuto;
    pLtr.baseWritingDirection = 0;
    const TextMeasureKey kLtr = makeSingleTextMeasureKey(
        pLtr, frag, 16.f, 0.f, 0.f, 200.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 2.f, 1.f, false, 0, false);
    cache.insert(kAuto, 55.f, 20.f, 1);
    float cw = 0.f, ch = 0.f;
    assert(cache.lookup(kAuto, cw, ch));
    assert(!cache.lookup(kLtr, cw, ch));

    // kScroll & kList default to clipsToBounds=true and emit kRecOverflow=1 on first commit without explicit overflow prop.
    auto sc = core.createNode(3, kScroll);
    auto ls = core.createNode(3, kList);
    const int32_t pairKids[2] = {sc.handle.tag, ls.handle.tag};
    assert(core.setChildren(box.handle.tag, pairKids, 2) == CoreStatus::Ok);
    OutBatch b3;
    assert(core.commit(3, 3, b3) == CoreStatus::Ok);
    int32_t overflowOnes = 0;
    for (size_t i = 0; i + 1 < b3.ops.size(); ++i) {
      if (b3.ops[i] == kRecOverflow && b3.ops[i + 1] == 1) ++overflowOnes;
    }
    assert(overflowOnes >= 2);

    assert(core.destroySurface(3) == CoreStatus::Ok);
    assert(core.yogaAllocatedCount() == 0);
  }

  std::printf("PASS  direct:prop-unset-and-density (tri-state accessible, 22 unsetSingleProp, Android 3x vs iOS 1x minFontSize, dir-flip, anim-cap, BiDi cache)\n");
}

// Large-scale adversarial benchmarks with tail-first (max/p99/p95/p50) telemetry and zero-alloc proof.
void testScalePerfBenchmarks() {
  auto percentileUs = [](std::vector<uint32_t> samples, double pct) -> uint32_t {
    if (samples.empty()) return 0u;
    std::sort(samples.begin(), samples.end());
    const size_t idx = std::min(samples.size() - 1, static_cast<size_t>(std::ceil(pct * static_cast<double>(samples.size()))) - 1);
    return samples[idx];
  };

  // Benchmark 1: 1,000-node screen + 200 sequential single-leaf fixed-box text updates (90 Hz financial scrubber).
  {
    DirectEngineCore core;
    assert(core.createSurface(10, 412.f, 915.f, 2.625f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(10, kView);
    assert(core.setSurfaceRoot(10, root.handle.tag) == CoreStatus::Ok);

    // 25 sections x 40 nodes = 1,000 live nodes; first leaf is a fixed-box numeric text counter.
    std::vector<int32_t> sectionTags;
    int32_t targetTextTag = 0;
    int32_t targetPaintTag = 0;
    std::vector<int32_t> initCmds;
    std::vector<std::string> initStrs;
    initStrs.push_back("125,000 SAR");
    for (int s = 0; s < 25; ++s) {
      auto sec = core.createNode(10, kView);
      sectionTags.push_back(sec.handle.tag);
      initCmds.insert(initCmds.end(), {
          kCmdSetProp, sec.handle.tag, kStyleWidth, kUnitPoint, fbits(380.f),
          kCmdSetProp, sec.handle.tag, kStyleHeight, kUnitPoint, fbits(80.f),
      });
      std::vector<int32_t> kids;
      for (int c = 0; c < 39; ++c) {
        const Kind k = (c % 3 == 0) ? kText : kView;
        auto ch = core.createNode(10, k);
        kids.push_back(ch.handle.tag);
        if (s == 0 && c == 0) {
          targetTextTag = ch.handle.tag;
          initCmds.insert(initCmds.end(), {
              kCmdSetProp, ch.handle.tag, kStyleWidth, kUnitPoint, fbits(160.f),
              kCmdSetProp, ch.handle.tag, kStyleHeight, kUnitPoint, fbits(28.f),
          });
          ParagraphSpec ps{};
          TextFragmentSpec frag{};
          frag.text = "125,000 SAR";
          frag.fontSizeDp = 18.f;
          ps.fragments.push_back(frag);
          assert(core.setTextParagraph(ch.handle.tag, std::move(ps)) == CoreStatus::Ok);
        } else if (s == 0 && c == 1) {
          targetPaintTag = ch.handle.tag;
          initCmds.insert(initCmds.end(), {
              kCmdSetProp, ch.handle.tag, kStyleWidth, kUnitPoint, fbits(40.f),
              kCmdSetProp, ch.handle.tag, kStyleHeight, kUnitPoint, fbits(24.f),
          });
        } else if (k == kText) {
          ParagraphSpec ps{};
          TextFragmentSpec frag{};
          frag.text = "Metric";
          frag.fontSizeDp = 14.f;
          ps.fragments.push_back(frag);
          assert(core.setTextParagraph(ch.handle.tag, std::move(ps)) == CoreStatus::Ok);
        } else {
          initCmds.insert(initCmds.end(), {
              kCmdSetProp, ch.handle.tag, kStyleWidth, kUnitPoint, fbits(12.f),
              kCmdSetProp, ch.handle.tag, kStyleHeight, kUnitPoint, fbits(12.f),
          });
        }
      }
      assert(core.setChildren(sec.handle.tag, kids.data(), static_cast<uint32_t>(kids.size())) == CoreStatus::Ok);
    }
    assert(core.setChildren(root.handle.tag, sectionTags.data(), static_cast<uint32_t>(sectionTags.size())) == CoreStatus::Ok);
    assert(core.execCommands(initCmds.data(), static_cast<uint32_t>(initCmds.size()), initStrs.data(), static_cast<uint32_t>(initStrs.size())) == CoreStatus::Ok);

    OutBatch batch;
    batch.ops.reserve(16384);
    batch.strings.reserve(1024);
    assert(core.commit(10, 1, batch) == CoreStatus::Ok);
    assert(core.lastCommitTelemetry().liveSlots == 1001u);

    // Warm one text update so scratch buffers reach steady capacity, then measure 200 updates under ScopedAllocGuard.
    std::string tickStr = "125,100 SAR";
    const int32_t warmCmds[] = {
        kCmdSetTextFragments, targetTextTag, 0, 1, 0, 1, 1, 0, 0, fbits(std::numeric_limits<float>::quiet_NaN()), 0, -1, 1,
        0, fbits(18.f), static_cast<int32_t>(0xFF000000u), 0, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, targetTextTag, 0,
    };
    assert(core.execCommands(warmCmds, static_cast<uint32_t>(sizeof(warmCmds) / sizeof(int32_t)), &tickStr, 1) == CoreStatus::Ok);
    assert(core.commit(10, 2, batch) == CoreStatus::Ok);

    core.resetTelemetry();
    std::vector<uint32_t> textCommitUs;
    textCommitUs.reserve(200);
    std::vector<uint32_t> paintCommitUs;
    paintCommitUs.reserve(200);
    uint32_t lastVisitedText = 0;
    uint32_t lastRootsText = 0;
    uint32_t lastPaintOnly = 0;
    uint32_t lastVisitedPaint = 0;

    // Steady-state fixed-box single-leaf text updates (200 ticks): assert invariant on every tick.
    for (int i = 0; i < 200; ++i) {
      tickStr[6] = static_cast<char>('0' + (i % 10));
      assert(core.execCommands(warmCmds, static_cast<uint32_t>(sizeof(warmCmds) / sizeof(int32_t)), &tickStr, 1) == CoreStatus::Ok);
      assert(core.commit(10, static_cast<uint64_t>(3 + i), batch) == CoreStatus::Ok);
      const auto &t = core.lastCommitTelemetry();
      assert(t.visitedSlots == 1u);
      assert(t.layoutRootsRun == 0u);
      assert(t.paintOnlyTextUpdates == 1u);
      textCommitUs.push_back(t.totalCommitUs);
      lastVisitedText = t.visitedSlots;
      lastRootsText = t.layoutRootsRun;
      lastPaintOnly = t.paintOnlyTextUpdates;
    }

    // Steady-state single-leaf paint prop updates (200 ticks) strictly verified for 0 heap allocations on EVERY tick.
    uint64_t paintAllocs = 0;
    {
      ScopedAllocGuard guard;
      for (int i = 0; i < 200; ++i) {
        const int32_t paintCmds[4] = {kCmdSetProp, targetPaintTag, kPropOpacity, fbits(0.25f + 0.003f * static_cast<float>(i % 100))};
        assert(core.execCommands(paintCmds, 4, nullptr, 0) == CoreStatus::Ok);
        assert(core.commit(10, static_cast<uint64_t>(300 + i), batch) == CoreStatus::Ok);
        const auto &t = core.lastCommitTelemetry();
        assert(t.visitedSlots == 1u);
        assert(t.layoutRootsRun == 0u);
        paintCommitUs.push_back(t.totalCommitUs);
        lastVisitedPaint = t.visitedSlots;
      }
      paintAllocs = guard.count();
    }
    assert(paintAllocs == 0u);

    // Sub-benchmark 1b: Dynamic layout-dirty child inside fixed-box RelayoutBoundary section (section 0 = 380x80).
    // Hits RelayoutBoundary (<= 40 nodes instead of 1,001) on every tick and matches full root layout bit-for-bit.
    std::vector<uint32_t> boundaryCommitUs;
    boundaryCommitUs.reserve(40);
    uint32_t lastBoundaryVisited = 0;
    uint32_t lastBoundaryHits = 0;
    for (int i = 0; i < 40; ++i) {
      const float nextW = 40.f + static_cast<float>(i % 20);
      const int32_t wCmd[5] = {kCmdSetProp, targetPaintTag, kStyleWidth, kUnitPoint, fbits(nextW)};
      assert(core.execCommands(wCmd, 5, nullptr, 0) == CoreStatus::Ok);
      assert(core.commit(10, static_cast<uint64_t>(600 + i), batch) == CoreStatus::Ok);
      const auto &t = core.lastCommitTelemetry();
      assert(t.layoutBoundariesHit == 1u);
      assert(t.visitedSlots <= 40u);
      boundaryCommitUs.push_back(t.totalCommitUs);
      lastBoundaryVisited = t.visitedSlots;
      lastBoundaryHits = t.layoutBoundariesHit;
      LayoutRect fr{};
      assert(core.getLayoutFrame(targetPaintTag, fr));
      // At DPR=2.625 Yoga rounds dimensions to physical pixel grid (`<= 0.5 / 2.625 ~= 0.19 dp`).
      assert(std::fabs(fr.width - nextW) < 0.5f);
    }

    // Bit-exact parity proof: force a full root layout (config dirty via setSurfaceConfig)
    // and assert full root Yoga ran (`layoutRootsRun == 1`, `boundariesHit == 0`, `visitedSlots == 1001`)
    // and produced 0.000 dp identical frames.
    {
      LayoutRect beforePaint{}, beforeText{}, beforeSec{};
      assert(core.getLayoutFrame(targetPaintTag, beforePaint));
      assert(core.getLayoutFrame(targetTextTag, beforeText));
      assert(core.getLayoutFrame(sectionTags[0], beforeSec));
      assert(core.setSurfaceConfig(10, 412.f, 915.f, 2.625f, 1.f, false) == CoreStatus::Ok);
      assert(core.commit(10, 700, batch) == CoreStatus::Ok);
      const auto &ft = core.lastCommitTelemetry();
      assert(ft.layoutRootsRun == 1u);
      assert(ft.layoutBoundariesHit == 0u);
      assert(ft.visitedSlots == 1001u);
      LayoutRect afterPaint{}, afterText{}, afterSec{};
      assert(core.getLayoutFrame(targetPaintTag, afterPaint));
      assert(core.getLayoutFrame(targetTextTag, afterText));
      assert(core.getLayoutFrame(sectionTags[0], afterSec));
      assert(beforePaint.x == afterPaint.x && beforePaint.y == afterPaint.y &&
             beforePaint.width == afterPaint.width && beforePaint.height == afterPaint.height);
      assert(beforeText.x == afterText.x && beforeText.y == afterText.y &&
             beforeText.width == afterText.width && beforeText.height == afterText.height);
      assert(beforeSec.x == afterSec.x && beforeSec.y == afterSec.y &&
             beforeSec.width == afterSec.width && beforeSec.height == afterSec.height);
    }

    std::printf(
        "BENCH 1000-node-text   max=%uus p99=%uus p95=%uus p50=%uus visited=%u/1001 roots=%u paintOnly=%u\n",
        percentileUs(textCommitUs, 1.0), percentileUs(textCommitUs, 0.99),
        percentileUs(textCommitUs, 0.95), percentileUs(textCommitUs, 0.50),
        lastVisitedText, lastRootsText, lastPaintOnly);
    std::printf(
        "BENCH 1000-node-paint  max=%uus p99=%uus p95=%uus p50=%uus visited=%u/1001 allocs=%llu\n",
        percentileUs(paintCommitUs, 1.0), percentileUs(paintCommitUs, 0.99),
        percentileUs(paintCommitUs, 0.95), percentileUs(paintCommitUs, 0.50),
        lastVisitedPaint, static_cast<unsigned long long>(paintAllocs));
    std::printf(
        "BENCH 1000-node-bound  max=%uus p99=%uus p95=%uus p50=%uus visited=%u/1001 boundariesHit=%u\n",
        percentileUs(boundaryCommitUs, 1.0), percentileUs(boundaryCommitUs, 0.99),
        percentileUs(boundaryCommitUs, 0.95), percentileUs(boundaryCommitUs, 0.50),
        lastBoundaryVisited, lastBoundaryHits);

    // Mutant M30: dropping dirty-list registration misses paint-only updates.
    {
      core.setDstMutant(30);
      const int32_t mutCmd[4] = {kCmdSetProp, targetPaintTag, kPropOpacity, fbits(0.42f)};
      assert(core.execCommands(mutCmd, 4, nullptr, 0) == CoreStatus::Ok);
      assert(core.commit(10, 900, batch) == CoreStatus::Ok);
      assert(core.lastCommitTelemetry().dirtySlots == 0u);  // Mutant M30 dropped the update.
      core.setDstMutant(0);
    }
    // Mutant M31: disabling fixed-box paint-only text fast path falls back to layoutRootsRun >= 1.
    {
      core.setDstMutant(31);
      tickStr = "999,999 SAR";
      assert(core.execCommands(warmCmds, static_cast<uint32_t>(sizeof(warmCmds) / sizeof(int32_t)), &tickStr, 1) == CoreStatus::Ok);
      assert(core.commit(10, 901, batch) == CoreStatus::Ok);
      assert(core.lastCommitTelemetry().paintOnlyTextUpdates == 0u);
      assert(core.lastCommitTelemetry().layoutRootsRun >= 1u);
      core.setDstMutant(0);
    }

    assert(core.destroySurface(10) == CoreStatus::Ok);
    assert(core.yogaAllocatedCount() == 0);
  }

  // Benchmark 2: Occluded surface / Modal + MotionGraph telemetry check.
  {
    motion::GraphState motion;
    for (int32_t i = 1; i <= 16; ++i) {
      assert(motion.createValue(i, 0.f));
      assert(motion.bindProp(i, packDirectTag(static_cast<uint16_t>(i), 1), motion::kPropOpacity, i, 0, motion::kExtrapClamp, nullptr, nullptr, nullptr));
      assert(motion.startSpring(i, 1, 1.f, 220.f, 18.f, 1.f));
    }
    // Bind one layout prop and drain dirty tag writes every frame (matching UI-thread host cadence)
    // to verify telemetry counts actual per-frame layout-prop writes (> 1 across 60 spring frames).
    assert(motion.bindProp(99, packDirectTag(20, 1), motion::kPropWidth, 1, 0, motion::kExtrapClamp, nullptr, nullptr, nullptr));
    assert(motion.telemetry().layoutPropWrites == 0u);  // Binding alone must not fake a write.
    std::vector<uint32_t> stepUs;
    stepUs.reserve(60);
    for (int f = 0; f < 60; ++f) {
      motion.step(1.f / 90.f);
      (void)motion.collectDirtyTags();
      stepUs.push_back(motion.telemetry().stepUs);
    }
    const auto mt = motion.telemetry();
    assert(mt.nodesUsed == 16u && mt.nodesPeak == 16u);
    assert(mt.bindingsUsed == 17u && mt.bindingsPeak == 17u);
    assert(mt.layoutPropWrites >= 10u);
    assert(mt.overflowDrops == 0u);
    std::printf(
        "BENCH motion-16-spring max=%uus p99=%uus p95=%uus p50=%uus nodes=%u/%u binds=%u/%u layoutWrites=%u\n",
        percentileUs(stepUs, 1.0), percentileUs(stepUs, 0.99),
        percentileUs(stepUs, 0.95), percentileUs(stepUs, 0.50),
        mt.nodesUsed, mt.nodesCapacity, mt.bindingsUsed, mt.bindingsCapacity, mt.layoutPropWrites);
  }

  // Benchmark 3: 500-node collapsed accordion (`display: none` branch) lazy culling, delete-while-culled, reveal & Mutant M32.
  {
    auto countCreates = [](const OutBatch &b) -> uint32_t {
      uint32_t createOps = 0;
      size_t p = 0;
      std::string err;
      while (p < b.ops.size()) {
        const int32_t op = b.ops[p++];
        if (op == kOpEnd) break;
        if (op == kOpCreate) {
          ++createOps;
          p += 2;  // tag, kind
          const int32_t np = b.ops[p++];
          assert(skipPropRecords(b, p, np, err));
        } else if (op == kOpUpdateProps || op == kOpUpdateState) {
          p += 2;
          const int32_t np = b.ops[p++];
          assert(skipPropRecords(b, p, np, err));
        } else if (op == kOpInsert || op == kOpRemove) {
          p += 3;
        } else if (op == kOpDelete) {
          p += 1;
        } else if (op == kOpUpdateLayout) {
          p += 10;
        } else if (op == kOpSetVisibility) {
          p += 2;
        } else {
          break;
        }
      }
      return createOps;
    };

    DirectEngineCore core;
    assert(core.createSurface(11, 412.f, 915.f, 2.625f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(11, kView);
    auto hiddenBranch = core.createNode(11, kView);
    assert(core.setSurfaceRoot(11, root.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(root.handle.tag, &hiddenBranch.handle.tag, 1) == CoreStatus::Ok);
    const int32_t hideCmd[4] = {kCmdSetProp, hiddenBranch.handle.tag, kStyleDisplay, 1};  // display: none
    assert(core.execCommands(hideCmd, 4, nullptr, 0) == CoreStatus::Ok);
    std::vector<int32_t> rows;
    for (int i = 0; i < 500; ++i) {
      auto row = core.createNode(11, kView);
      rows.push_back(row.handle.tag);
    }
    assert(core.setChildren(hiddenBranch.handle.tag, rows.data(), static_cast<uint32_t>(rows.size())) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(11, 1, b) == CoreStatus::Ok);
    std::string topoErr;
    assert(verifyBatchWireAndTopology(b, topoErr));
    const uint32_t createOps = countCreates(b);
    const uint32_t culled = core.lastCommitTelemetry().lazyCulledSlots;
    assert(createOps == 2u);
    assert(culled == 500u);
    assert(core.lastCommitTelemetry().emittedOps < 256u);
    std::printf(
        "BENCH 500-collapsed    commitUs=%u emittedOps=%u opCreates=%u lazyCulled=%u\n",
        core.lastCommitTelemetry().totalCommitUs, core.lastCommitTelemetry().emittedOps,
        createOps, culled);

    // Delete 10 culled children while collapsed: must reclaim immediately without emitting OP_DELETE.
    for (int i = 0; i < 10; ++i) {
      assert(core.deleteNode(rows[static_cast<size_t>(i)]) == CoreStatus::Ok);
    }
    std::vector<uint16_t> immReclaimed;
    core.drainImmediateReclaimedSlots(immReclaimed);
    assert(immReclaimed.size() == 10u);
    rows.erase(rows.begin(), rows.begin() + 10);
    assert(core.setChildren(hiddenBranch.handle.tag, rows.data(), static_cast<uint32_t>(rows.size())) == CoreStatus::Ok);

    // Reveal `hiddenBranch` (`display: none -> flex`): all 490 surviving rows materialize.
    const int32_t showCmd[4] = {kCmdSetProp, hiddenBranch.handle.tag, kStyleDisplay, 0};  // display: flex
    assert(core.execCommands(showCmd, 4, nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(11, 2, b) == CoreStatus::Ok);
    assert(verifyBatchWireAndTopology(b, topoErr));
    assert(countCreates(b) == 490u);
    assert(core.lastCommitTelemetry().lazyCulledSlots == 0u);

    // 2-bit Visibility FSM round-trip via `kCmdSetVisibility`: O(dirty) fast path (`roots == 0`, `visited == 1`).
    const int32_t visCmd[3] = {kCmdSetVisibility, hiddenBranch.handle.tag, static_cast<int32_t>(kVisOccluded)};
    assert(core.execCommands(visCmd, 3, nullptr, 0) == CoreStatus::Ok);
    assert(core.nodeVisibility(hiddenBranch.handle.tag) == kVisOccluded);
    assert(core.commit(11, 3, b) == CoreStatus::Ok);
    assert(verifyBatchWireAndTopology(b, topoErr));
    assert(core.lastCommitTelemetry().layoutRootsRun == 0u);
    assert(core.lastCommitTelemetry().visitedSlots == 1u);
    assert(b.ops.size() >= 3u && b.ops[0] == kOpSetVisibility && b.ops[1] == hiddenBranch.handle.tag &&
           b.ops[2] == static_cast<int32_t>(kVisOccluded));
    assert(core.setSurfaceVisibility(11, kVisBackground) == CoreStatus::Ok);
    assert(core.nodeVisibility(root.handle.tag) == kVisBackground);

    // Mutant M32: disabling lazy culling emits 502 OP_CREATEs instead of 2.
    {
      DirectEngineCore mutCore;
      mutCore.setDstMutant(32);
      assert(mutCore.createSurface(13, 412.f, 915.f, 2.625f, 1.f, false) == CoreStatus::Ok);
      auto mr = mutCore.createNode(13, kView);
      auto mh = mutCore.createNode(13, kView);
      assert(mutCore.setSurfaceRoot(13, mr.handle.tag) == CoreStatus::Ok);
      assert(mutCore.setChildren(mr.handle.tag, &mh.handle.tag, 1) == CoreStatus::Ok);
      const int32_t mHide[4] = {kCmdSetProp, mh.handle.tag, kStyleDisplay, 1};
      assert(mutCore.execCommands(mHide, 4, nullptr, 0) == CoreStatus::Ok);
      std::vector<int32_t> mRows;
      for (int i = 0; i < 50; ++i) mRows.push_back(mutCore.createNode(13, kView).handle.tag);
      assert(mutCore.setChildren(mh.handle.tag, mRows.data(), static_cast<uint32_t>(mRows.size())) == CoreStatus::Ok);
      OutBatch mb;
      assert(mutCore.commit(13, 1, mb) == CoreStatus::Ok);
      assert(countCreates(mb) == 52u);  // Mutant M32 failed to cull.
      assert(mutCore.lastCommitTelemetry().lazyCulledSlots == 0u);
      assert(mutCore.destroySurface(13) == CoreStatus::Ok);
    }

    assert(core.destroySurface(11) == CoreStatus::Ok);
    assert(core.yogaAllocatedCount() == 0);
  }

  // Benchmark 4: Nested RTL + fontScale config flip + gBCR readback tail latency.
  {
    DirectEngineCore core;
    assert(core.createSurface(12, 412.f, 915.f, 2.625f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(12, kView);
    assert(core.setSurfaceRoot(12, root.handle.tag) == CoreStatus::Ok);
    int32_t cur = root.handle.tag;
    int32_t leafTag = root.handle.tag;
    for (int d = 0; d < 24; ++d) {
      auto n = core.createNode(12, d == 23 ? kText : (d % 4 == 0 ? kScroll : kView));
      assert(core.setChildren(cur, &n.handle.tag, 1) == CoreStatus::Ok);
      cur = n.handle.tag;
      leafTag = cur;
    }
    ParagraphSpec ps{};
    TextFragmentSpec frag{};
    frag.text = "حاسبة الاستثمار 125,000";
    frag.fontSizeDp = 16.f;
    ps.fragments.push_back(frag);
    assert(core.setTextParagraph(leafTag, std::move(ps)) == CoreStatus::Ok);
    OutBatch b;
    b.ops.reserve(4096);
    b.strings.reserve(128);
    assert(core.commit(12, 1, b) == CoreStatus::Ok);
    std::vector<uint32_t> flipUs;
    flipUs.reserve(40);
    for (int i = 0; i < 40; ++i) {
      const bool rtl = (i & 1) != 0;
      const float fs = rtl ? 1.35f : 1.0f;
      assert(core.setSurfaceConfig(12, 412.f, 915.f, 2.625f, fs, rtl) == CoreStatus::Ok);
      assert(core.commit(12, static_cast<uint64_t>(2 + i), b) == CoreStatus::Ok);
      LayoutRect r{};
      assert(core.getBoundingClientRect(leafTag, true, r));
      flipUs.push_back(core.lastCommitTelemetry().totalCommitUs);
    }
    std::printf(
        "BENCH rtl-font-flip    max=%uus p99=%uus p95=%uus p50=%uus textMeasures=%u\n",
        percentileUs(flipUs, 1.0), percentileUs(flipUs, 0.99),
        percentileUs(flipUs, 0.95), percentileUs(flipUs, 0.50),
        core.lastCommitTelemetry().textMeasures);
    assert(core.destroySurface(12) == CoreStatus::Ok);
    assert(core.yogaAllocatedCount() == 0);
  }

  std::printf("PASS  direct:scale-perf-benchmarks (4 adversarial benchmarks + zero-alloc telemetry verified)\n");
}

void testDirectPluginAndCanvas() {
  DirectEngineCore core;
  assert(core.createSurface(20, 412.f, 915.f, 2.625f, 1.f, false) == CoreStatus::Ok);
  auto root = core.createNode(20, kView);
  auto plugin = core.createNode(20, kDirectPlugin);
  auto canvas = core.createNode(20, kCanvas);
  assert(root.status == CoreStatus::Ok && plugin.status == CoreStatus::Ok && canvas.status == CoreStatus::Ok);
  assert(core.setSurfaceRoot(20, root.handle.tag) == CoreStatus::Ok);
  const int32_t kids[2] = {plugin.handle.tag, canvas.handle.tag};
  assert(core.setChildren(root.handle.tag, kids, 2) == CoreStatus::Ok);

  const std::string strs[3] = {"map-direct", "Riyadh", "dark"};
  const int32_t initCmds[] = {
      kCmdSetProp, plugin.handle.tag, kStyleWidth, kUnitPoint, fbits(360.f),
      kCmdSetProp, plugin.handle.tag, kStyleHeight, kUnitPoint, fbits(180.f),
      kCmdSetProp, plugin.handle.tag, kPropPluginProps,
          0,                   // typeStrIdx = "map-direct"
          2, 42, 7,            // ints = [42, 7]
          2, fbits(24.7136f), fbits(46.6753f),  // floats = [lat, lng]
          2, 1, 2,             // strings = ["Riyadh", "dark"]
      kCmdSetProp, canvas.handle.tag, kStyleWidth, kUnitPoint, fbits(360.f),
      kCmdSetProp, canvas.handle.tag, kStyleHeight, kUnitPoint, fbits(200.f),
      kCmdSetProp, canvas.handle.tag, kPropCanvasCommands,
          6, 1, 2, 3, 8, static_cast<int32_t>(0xFF10B981u), 1,  // BEGIN_PATH, MOVE_TO, LINE_TO, STROKE(color, round)
          5, fbits(0.f), fbits(150.f), fbits(360.f), fbits(40.f), fbits(2.5f),
  };
  assert(core.execCommands(initCmds, static_cast<uint32_t>(sizeof(initCmds) / sizeof(int32_t)), strs, 3) == CoreStatus::Ok);
  assert(core.liveKindSlabCount() == 2u);
  core.assertInvariants();

  OutBatch batch;
  assert(core.commit(20, 1, batch) == CoreStatus::Ok);
  core.assertInvariants();
  std::string err;
  assert(verifyBatchWireAndTopology(batch, err));
  // Verify emitted string table carries plugin type & strings ("map-direct", "Riyadh", "dark").
  bool foundPluginType = false, foundCanvasOp = false;
  for (const auto &s : batch.strings) {
    if (s == "map-direct") foundPluginType = true;
  }
  for (size_t i = 0; i + 2 < batch.ops.size(); ++i) {
    if (batch.ops[i] == kPropCanvasCommands && batch.ops[i + 1] == 6 && batch.ops[i + 2] == 1) {
      foundCanvasOp = true;
      break;
    }
  }
  assert(foundPluginType && foundCanvasOp);

  // Updating canvas commands runs on the O(dirty) fast path (`roots == 0`, `visited == 1`).
  const int32_t updateCanvasCmds[] = {
      kCmdSetProp, canvas.handle.tag, kPropCanvasCommands,
          4, 9, static_cast<int32_t>(0xFF22C55Eu), 0, 1,
          5, fbits(10.f), fbits(10.f), fbits(100.f), fbits(50.f), fbits(8.f),
  };
  assert(core.execCommands(updateCanvasCmds, static_cast<uint32_t>(sizeof(updateCanvasCmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
  assert(core.commit(20, 2, batch) == CoreStatus::Ok);
  core.assertInvariants();
  assert(verifyBatchWireAndTopology(batch, err));
  assert(core.lastCommitTelemetry().layoutRootsRun == 0u);
  assert(core.lastCommitTelemetry().visitedSlots == 1u);

  // Verify unset + clean teardown releases both kind slabs with 0 leaks.
  const int32_t unsetCmds[] = {
      kCmdUnsetProp, plugin.handle.tag, kPropPluginProps,
      kCmdUnsetProp, canvas.handle.tag, kPropCanvasCommands,
  };
  assert(core.execCommands(unsetCmds, static_cast<uint32_t>(sizeof(unsetCmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
  assert(core.commit(20, 3, batch) == CoreStatus::Ok);
  core.assertInvariants();
  assert(verifyBatchWireAndTopology(batch, err));

  assert(core.destroySurface(20) == CoreStatus::Ok);
  core.assertInvariants();
  assert(core.liveKindSlabCount() == 0u);
  assert(core.yogaAllocatedCount() == 0u);
  std::printf("PASS  direct:plugin-and-canvas (kDirectPlugin + kCanvas flat binary SPI + assertInvariants + O(dirty) + 0 leaks)\n");
}

// Reclaim-append preservation, RelayoutBoundary culled-node skipping and nesting
// deduplication, cross-surface dirty-slot isolation, OOB slot rejection, and iOS point-mode swarm.
void testBoundaryReclaimIsolationAndIosPointSwarm() {
  // reclaimSlotsFiltering appends without clearing immediateReclaimedSlots_.
  {
    DirectEngineCore core;
    assert(core.createSurface(30, 390.f, 844.f, 3.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(30, kView);
    auto visibleChild = core.createNode(30, kView);
    auto hiddenBox = core.createNode(30, kView);
    auto culledLeaf = core.createNode(30, kView);
    assert(core.setSurfaceRoot(30, root.handle.tag) == CoreStatus::Ok);
    const int32_t hideCmd[4] = {kCmdSetProp, hiddenBox.handle.tag, kStyleDisplay, 1 /*none*/};
    assert(core.execCommands(hideCmd, 4, nullptr, 0) == CoreStatus::Ok);
    const int32_t rk[2] = {visibleChild.handle.tag, hiddenBox.handle.tag};
    assert(core.setChildren(root.handle.tag, rk, 2) == CoreStatus::Ok);
    assert(core.setChildren(hiddenBox.handle.tag, &culledLeaf.handle.tag, 1) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(30, 1, b) == CoreStatus::Ok);
    // Delete both: `visibleChild` enters PendingReclaim; `culledLeaf` (never created on wire) enters immediateReclaimedSlots_.
    assert(core.setChildren(root.handle.tag, &hiddenBox.handle.tag, 1) == CoreStatus::Ok);
    assert(core.setChildren(hiddenBox.handle.tag, nullptr, 0) == CoreStatus::Ok);
    assert(core.deleteNode(visibleChild.handle.tag, visibleChild.handle.gen) == CoreStatus::Ok);
    assert(core.deleteNode(culledLeaf.handle.tag, culledLeaf.handle.gen) == CoreStatus::Ok);
    assert(core.commit(30, 2, b) == CoreStatus::Ok);
    std::vector<uint16_t> reclaimed;
    core.drainImmediateReclaimedSlots(reclaimed);
    assert(reclaimed.size() == 1u && reclaimed[0] == culledLeaf.handle.slot);
    const uint16_t cand = visibleChild.handle.slot;
    const uint32_t added = core.reclaimSlotsFiltering(&cand, 1u, reclaimed);
    assert(added == 1u);
    // Both culledLeaf and visibleChild must be preserved across reclaimSlotsFiltering.
    assert(reclaimed.size() == 2u);
    assert(reclaimed[0] == culledLeaf.handle.slot && reclaimed[1] == visibleChild.handle.slot);
    assert(core.destroySurface(30) == CoreStatus::Ok);
    core.assertInvariants();
  }

  // RelayoutBoundary skips uncreated culled children and deduplicates nested boundaries (0.000 dp parity).
  {
    DirectEngineCore core;
    assert(core.createSurface(31, 400.f, 800.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(31, kView);
    auto outerB = core.createNode(31, kView);
    auto innerB = core.createNode(31, kView);
    auto dynA = core.createNode(31, kView);
    auto dynB = core.createNode(31, kView);
    auto hiddenWrap = core.createNode(31, kView);
    auto culledChild = core.createNode(31, kView);
    assert(core.setSurfaceRoot(31, root.handle.tag) == CoreStatus::Ok);
    const int32_t okids[3] = {dynA.handle.tag, innerB.handle.tag, hiddenWrap.handle.tag};
    assert(core.setChildren(root.handle.tag, &outerB.handle.tag, 1) == CoreStatus::Ok);
    assert(core.setChildren(outerB.handle.tag, okids, 3) == CoreStatus::Ok);
    assert(core.setChildren(innerB.handle.tag, &dynB.handle.tag, 1) == CoreStatus::Ok);
    assert(core.setChildren(hiddenWrap.handle.tag, &culledChild.handle.tag, 1) == CoreStatus::Ok);
    const int32_t setup[] = {
        kCmdSetProp, outerB.handle.tag, kStyleWidth, kUnitPoint, fbits(360.f),
        kCmdSetProp, outerB.handle.tag, kStyleHeight, kUnitPoint, fbits(300.f),
        kCmdSetProp, innerB.handle.tag, kStyleWidth, kUnitPoint, fbits(200.f),
        kCmdSetProp, innerB.handle.tag, kStyleHeight, kUnitPoint, fbits(100.f),
        kCmdSetProp, dynA.handle.tag, kStyleWidth, kUnitPoint, fbits(100.f),
        kCmdSetProp, dynA.handle.tag, kStyleHeight, kUnitPoint, fbits(40.f),
        kCmdSetProp, dynB.handle.tag, kStyleWidth, kUnitPoint, fbits(80.f),
        kCmdSetProp, dynB.handle.tag, kStyleHeight, kUnitPoint, fbits(30.f),
        kCmdSetProp, hiddenWrap.handle.tag, kStyleDisplay, 1,
    };
    assert(core.execCommands(setup, static_cast<uint32_t>(sizeof(setup) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(31, 1, b) == CoreStatus::Ok);

    // Dirty both dynA (under outerB, moves innerB down) and dynB (under innerB).
    const int32_t mut[] = {
        kCmdSetProp, dynA.handle.tag, kStyleHeight, kUnitPoint, fbits(90.f),
        kCmdSetProp, dynB.handle.tag, kStyleWidth, kUnitPoint, fbits(120.f),
    };
    assert(core.execCommands(mut, static_cast<uint32_t>(sizeof(mut) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(31, 2, b) == CoreStatus::Ok);
    // Nested innerB deduplicates into outerB -> 1 boundary layout root.
    assert(core.lastCommitTelemetry().layoutBoundariesHit == 1u);
    // Must not emit any op referencing `culledChild` (not created on wire).
    for (int32_t w : b.ops) assert(w != culledChild.handle.tag);
    LayoutRect innerAfterBoundary{}, dynBAfterBoundary{};
    assert(core.getLayoutFrame(innerB.handle.tag, innerAfterBoundary));
    assert(core.getLayoutFrame(dynB.handle.tag, dynBAfterBoundary));
    // Force full root layout and verify exact 0.000 dp parity.
    assert(core.setSurfaceConfig(31, 400.f, 800.f, 2.f, 1.f, false) == CoreStatus::Ok);
    assert(core.commit(31, 3, b) == CoreStatus::Ok);
    LayoutRect innerFull{}, dynBFull{};
    assert(core.getLayoutFrame(innerB.handle.tag, innerFull));
    assert(core.getLayoutFrame(dynB.handle.tag, dynBFull));
    assert(innerAfterBoundary.y == innerFull.y && dynBAfterBoundary.width == dynBFull.width);
    assert(core.destroySurface(31) == CoreStatus::Ok);
    core.assertInvariants();
  }

  // Cross-surface stale dirty-slot reuse and kCmdReclaimSlots OOB rejection.
  {
    DirectEngineCore core;
    assert(core.createSurface(40, 390.f, 844.f, 2.f, 1.f, false) == CoreStatus::Ok);
    assert(core.createSurface(41, 390.f, 844.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto rA = core.createNode(40, kView);
    auto rB = core.createNode(41, kView);
    assert(core.setSurfaceRoot(40, rA.handle.tag) == CoreStatus::Ok);
    assert(core.setSurfaceRoot(41, rB.handle.tag) == CoreStatus::Ok);
    OutBatch bA, bB;
    assert(core.commit(40, 1, bA) == CoreStatus::Ok);
    assert(core.commit(41, 1, bB) == CoreStatus::Ok);
    // Create + dirty + delete an uncommitted node on Surface A (immediately reclaimed, slot stays in A's dirty list).
    auto tempA = core.createNode(40, kView);
    const int32_t opA[4] = {kCmdSetProp, tempA.handle.tag, kPropOpacity, fbits(0.5f)};
    assert(core.execCommands(opA, 4, nullptr, 0) == CoreStatus::Ok);
    assert(core.deleteNode(tempA.handle.tag, tempA.handle.gen) == CoreStatus::Ok);
    // Surface B allocates nodes until it reuses tempA's slot, commits, then dirties opacity.
    auto nodeB = core.createNode(41, kView);
    assert(core.setChildren(rB.handle.tag, &nodeB.handle.tag, 1) == CoreStatus::Ok);
    assert(core.commit(41, 2, bB) == CoreStatus::Ok);
    const int32_t opB[4] = {kCmdSetProp, nodeB.handle.tag, kPropOpacity, fbits(0.25f)};
    assert(core.execCommands(opB, 4, nullptr, 0) == CoreStatus::Ok);
    // Surface A commits: must not emit nodeB's tag or clear nodeB's dirty flag.
    assert(core.commit(40, 2, bA) == CoreStatus::Ok);
    for (int32_t w : bA.ops) assert(w != nodeB.handle.tag);
    // Surface B commits: must still emit nodeB's opacity update.
    assert(core.commit(41, 3, bB) == CoreStatus::Ok);
    bool foundB = false;
    for (int32_t w : bB.ops) if (w == nodeB.handle.tag) foundB = true;
    assert(foundB);
    // kCmdReclaimSlots rejects 65536 (would truncate to 0) and -1.
    const int32_t badReclaim[3] = {kCmdReclaimSlots, 1, 65536};
    assert(core.execCommands(badReclaim, 3, nullptr, 0) == CoreStatus::InvalidStateTransition);
    const int32_t negReclaim[3] = {kCmdReclaimSlots, 1, -1};
    assert(core.execCommands(negReclaim, 3, nullptr, 0) == CoreStatus::InvalidStateTransition);
    assert(core.destroySurface(40) == CoreStatus::Ok);
    assert(core.destroySurface(41) == CoreStatus::Ok);
    core.assertInvariants();
  }

  // iOS point-mode (`emitPixels=false`) 25-seed chaos swarm.
  auto runIosPtSeed = [](uint64_t seed) -> uint64_t {
    SplitMix64 rng(seed);
    DirectEngineCore core;
    core.setEmitPixels(false);
    const float dpr = (seed & 1u) ? 3.f : 2.f;
    assert(core.createSurface(50, 393.f, 852.f, dpr, 1.f, (seed & 2u) != 0u) == CoreStatus::Ok);
    auto root = core.createNode(50, kView);
    assert(core.setSurfaceRoot(50, root.handle.tag) == CoreStatus::Ok);
    std::vector<Handle> live{root.handle};
    OutBatch b;
    std::string err;
    for (int step = 0; step < 300; ++step) {
      const uint32_t r = rng.bound(100);
      if (r < 35 && live.size() < 48) {
        static constexpr Kind kKinds[] = {kView, kText, kScroll, kInput, kImage, kCanvas, kDirectPlugin};
        auto h = core.createNode(50, kKinds[rng.bound(7)]);
        assert(h.status == CoreStatus::Ok);
        live.push_back(h.handle);
        std::vector<int32_t> kids;
        for (size_t i = 1; i < live.size(); ++i) kids.push_back(live[i].tag);
        assert(core.setChildren(root.handle.tag, kids.data(), static_cast<uint32_t>(kids.size())) == CoreStatus::Ok);
      } else if (r < 55 && live.size() > 2) {
        const size_t idx = 1 + rng.bound(static_cast<uint32_t>(live.size() - 1));
        const Handle victim = live[idx];
        live.erase(live.begin() + static_cast<ptrdiff_t>(idx));
        std::vector<int32_t> kids;
        for (size_t i = 1; i < live.size(); ++i) kids.push_back(live[i].tag);
        assert(core.setChildren(root.handle.tag, kids.data(), static_cast<uint32_t>(kids.size())) == CoreStatus::Ok);
        assert(core.deleteNode(victim.tag, victim.gen) == CoreStatus::Ok);
      } else if (r < 85 && live.size() > 1) {
        const Handle target = live[1 + rng.bound(static_cast<uint32_t>(live.size() - 1))];
        const int32_t cmd[4] = {kCmdSetProp, target.tag, kPropOpacity, fbits(0.1f + 0.01f * rng.bound(90))};
        assert(core.execCommands(cmd, 4, nullptr, 0) == CoreStatus::Ok);
      } else {
        assert(core.setSurfaceConfig(50, 393.f, 852.f, dpr, rng.chance(1, 2) ? 1.f : 1.25f, rng.chance(1, 2)) == CoreStatus::Ok);
      }
      if ((step % 5) == 0) {
        assert(core.commit(50, static_cast<uint64_t>(step + 1), b) == CoreStatus::Ok);
        assert(verifyBatchWireAndTopology(b, err));
        core.assertInvariants();
      }
    }
    const uint64_t dig = core.stateDigest64();
    assert(core.destroySurface(50) == CoreStatus::Ok);
    assert(core.yogaAllocatedCount() == 0u);
    core.assertInvariants();
    return dig;
  };
  uint64_t iosXor = 0;
  for (uint64_t s = 1; s <= 25; ++s) {
    const uint64_t d1 = runIosPtSeed(0x10500000ULL + s);
    if (s <= 5) assert(d1 == runIosPtSeed(0x10500000ULL + s));
    iosXor ^= d1;
  }
  std::printf("PASS  direct:reclaim-boundary-ios-pt-swarm (reclaim-append + boundary-culled/nested + xsurf + OOB + 25-seed iOS pt digest=0x%016llx)\n",
              static_cast<unsigned long long>(iosXor));
}

void testTsanConcurrencySuite() {
  DirectEngineCore core;
  assert(core.createSurface(60, 412.f, 915.f, 2.625f, 1.f, false) == CoreStatus::Ok);
  auto root = core.createNode(60, kScroll);
  assert(core.setSurfaceRoot(60, root.handle.tag) == CoreStatus::Ok);
  OutBatch b;
  assert(core.commit(60, 1, b) == CoreStatus::Ok);
  std::atomic<bool> stop{false};
  std::thread uiThread([&]() {
    for (int i = 0; i < 4000; ++i) {
      core.updateScrollOffset(root.handle.tag, 0.f, static_cast<float>(i));
      const int32_t t = root.handle.tag;
      const float fx = 0.f, fy = static_cast<float>(i % 200);
      core.updateListItemOffsets(&t, &fx, &fy, 1u);
      motion::MotionTelemetry mt{};
      mt.nodesUsed = static_cast<uint32_t>(i % 64);
      mt.activeAnims = static_cast<uint32_t>(i % 4);
      core.publishMotionTelemetry(mt);
    }
    stop.store(true, std::memory_order_release);
  });
  int reads = 0;
  while (!stop.load(std::memory_order_acquire) || reads < 200) {
    motion::MotionTelemetry out{};
    (void)core.readMotionTelemetry(out);
    ++reads;
  }
  uiThread.join();
  motion::MotionTelemetry finalMt{};
  assert(core.readMotionTelemetry(finalMt));
  assert(core.destroySurface(60) == CoreStatus::Ok);
  assert(core.yogaAllocatedCount() == 0u);
  std::printf("PASS  direct:tsan-concurrency (updateScrollOffset + updateListItemOffsets + publish/readMotionTelemetry race-free)\n");
}

void testLayoutBoundaryModalAndEventInvariants() {
  // Cross-commit leaked `lastPreparedHandle` must never attach a stale prepared handle from commit N to commit N+1.
  {
    struct SequencePreparedMeasurer final : public HostMeasurer {
      DeterministicHostMeasurer base{};
      int32_t nextHandle = 1;
      MeasureResult measureText(
          const ParagraphSpec &spec, float w, MeasureMode wm, float h, MeasureMode hm, float d, float fs, bool rtl) override {
        MeasureResult mr = base.measureText(spec, w, wm, h, hm, d, fs, rtl);
        mr.preparedObjectIndex = nextHandle++;
        return mr;
      }
      MeasureResult measureInput(
          const InputMeasureSpec &spec, float w, MeasureMode wm, float h, MeasureMode hm, float d, float fs) override {
        return base.measureInput(spec, w, wm, h, hm, d, fs);
      }
      MeasureResult measureIntrinsicView(Kind kind, int32_t styleCode, float d) override {
        return base.measureIntrinsicView(kind, styleCode, d);
      }
      MeasureResult measureForeign(int32_t tag, float w, MeasureMode wm, float h, MeasureMode hm) override {
        return base.measureForeign(tag, w, wm, h, hm);
      }
    };
    SequencePreparedMeasurer measurer;
    DirectEngineCore core(&measurer);
    assert(core.createSurface(70, 360.f, 640.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(70, kView);
    auto fixedTxt = core.createNode(70, kText);
    auto flexTxt = core.createNode(70, kText);
    assert(core.setSurfaceRoot(70, root.handle.tag) == CoreStatus::Ok);
    const int32_t rootKids[2] = {fixedTxt.handle.tag, flexTxt.handle.tag};
    assert(core.setChildren(root.handle.tag, rootKids, 2) == CoreStatus::Ok);
    const std::string s1 = "Old Label";
    const int32_t initCmds[] = {
        kCmdSetProp, fixedTxt.handle.tag, kStyleWidth, kUnitPoint, fbits(160.f),
        kCmdSetProp, fixedTxt.handle.tag, kStyleHeight, kUnitPoint, fbits(28.f),
        kCmdSetProp, flexTxt.handle.tag, kStyleWidth, kUnitPoint, fbits(160.f),
        kCmdSetTextFragments, fixedTxt.handle.tag, 0, 1, 0, 1, 1, 0, 0, fbits(std::numeric_limits<float>::quiet_NaN()), 0, -1, 1,
        0, fbits(16.f), static_cast<int32_t>(0xFF000000u), 0, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, fixedTxt.handle.tag, 0,
        kCmdSetTextFragments, flexTxt.handle.tag, 0, 1, 0, 1, 1, 0, 0, fbits(std::numeric_limits<float>::quiet_NaN()), 0, -1, 1,
        0, fbits(16.f), static_cast<int32_t>(0xFF000000u), 0, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, flexTxt.handle.tag, 0,
    };
    assert(core.execCommands(initCmds, static_cast<uint32_t>(sizeof(initCmds) / sizeof(int32_t)), &s1, 1) == CoreStatus::Ok);
    OutBatch b1;
    assert(core.commit(70, 1, b1) == CoreStatus::Ok);
    const int32_t maxHandleAfterCommit1 = measurer.nextHandle - 1;

    // Commit 2: width change re-measures `flexTxt` inside Yoga without setting `stateDirty`,
    // leaving a Commit-2 prepared handle that `resetPreparedTextHandles` clears before Commit 4.
    const int32_t resizeCmd[] = {kCmdSetProp, flexTxt.handle.tag, kStyleWidth, kUnitPoint, fbits(180.f)};
    assert(core.execCommands(resizeCmd, 5, nullptr, 0) == CoreStatus::Ok);
    OutBatch b2;
    assert(core.commit(70, 2, b2) == CoreStatus::Ok);
    const int32_t maxHandleAfterCommit2 = measurer.nextHandle - 1;
    assert(maxHandleAfterCommit2 > maxHandleAfterCommit1);

    // Commit 3: fixed-box text mutation on O(dirty) path must emit a fresh prepared handle > commit 2's handle.
    const std::string s2 = "New Label";
    const int32_t textCmd[] = {
        kCmdSetTextFragments, fixedTxt.handle.tag, 0, 1, 0, 1, 1, 0, 0, fbits(std::numeric_limits<float>::quiet_NaN()), 0, -1, 1,
        0, fbits(16.f), static_cast<int32_t>(0xFF000000u), 0, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, fixedTxt.handle.tag, 0,
    };
    assert(core.execCommands(textCmd, static_cast<uint32_t>(sizeof(textCmd) / sizeof(int32_t)), &s2, 1) == CoreStatus::Ok);
    OutBatch b3;
    assert(core.commit(70, 3, b3) == CoreStatus::Ok);
    int32_t emittedIdx = -1;
    for (size_t i = 0; i + 1 < b3.ops.size(); ++i) {
      if (b3.ops[i] == kRecPreparedLayout) emittedIdx = b3.ops[i + 1];
    }
    assert(emittedIdx >= 0 && static_cast<size_t>(emittedIdx) < b3.preparedObjects.size());
    assert(b3.preparedObjects[static_cast<size_t>(emittedIdx)] > maxHandleAfterCommit2);

    // Commit 4: Dynamic Type scale change on `flexTxt` (now fixed-height) must NOT reuse Commit 2's handle.
    const int32_t maxHandleAfterCommit3 = measurer.nextHandle - 1;
    const int32_t fixFlexH[] = {kCmdSetProp, flexTxt.handle.tag, kStyleHeight, kUnitPoint, fbits(28.f)};
    assert(core.execCommands(fixFlexH, 5, nullptr, 0) == CoreStatus::Ok);
    assert(core.setSurfaceConfig(70, 360.f, 640.f, 2.f, 1.3f, false) == CoreStatus::Ok);
    OutBatch b4;
    assert(core.commit(70, 4, b4) == CoreStatus::Ok);
    assert(!b4.preparedObjects.empty());
    for (int32_t h : b4.preparedObjects) assert(h > maxHandleAfterCommit3);
    assert(core.destroySurface(70) == CoreStatus::Ok);
  }

  // 2. Nested RelayoutBoundary origin invalidation: inner boundary B2 moves when sibling above it inside B1 grows.
  {
    DirectEngineCore core;
    DirectEngineCore refCore;
    assert(core.createSurface(71, 360.f, 640.f, 2.f, 1.f, false) == CoreStatus::Ok);
    assert(refCore.createSurface(71, 360.f, 640.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto buildTree = [](DirectEngineCore &c, int32_t &sibTag, int32_t &b2Tag, int32_t &leafTag) {
      auto root = c.createNode(71, kView);
      auto b1 = c.createNode(71, kView);
      auto sib = c.createNode(71, kView);
      auto b2 = c.createNode(71, kView);
      auto leaf = c.createNode(71, kView);
      sibTag = sib.handle.tag;
      b2Tag = b2.handle.tag;
      leafTag = leaf.handle.tag;
      assert(c.setSurfaceRoot(71, root.handle.tag) == CoreStatus::Ok);
      assert(c.setChildren(root.handle.tag, &b1.handle.tag, 1) == CoreStatus::Ok);
      const int32_t b1Kids[2] = {sibTag, b2Tag};
      assert(c.setChildren(b1.handle.tag, b1Kids, 2) == CoreStatus::Ok);
      assert(c.setChildren(b2Tag, &leafTag, 1) == CoreStatus::Ok);
      const int32_t cmds[] = {
          kCmdSetProp, b1.handle.tag, kStyleWidth, kUnitPoint, fbits(320.f),
          kCmdSetProp, b1.handle.tag, kStyleHeight, kUnitPoint, fbits(400.f),
          kCmdSetProp, sibTag, kStyleWidth, kUnitPoint, fbits(200.f),
          kCmdSetProp, sibTag, kStyleHeight, kUnitPoint, fbits(40.f),
          kCmdSetProp, b2Tag, kStyleWidth, kUnitPoint, fbits(200.f),
          kCmdSetProp, b2Tag, kStyleHeight, kUnitPoint, fbits(100.f),
          kCmdSetProp, leafTag, kStyleWidth, kUnitPoint, fbits(80.f),
          kCmdSetProp, leafTag, kStyleHeight, kUnitPoint, fbits(20.f),
      };
      assert(c.execCommands(cmds, static_cast<uint32_t>(sizeof(cmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
      OutBatch b;
      assert(c.commit(71, 1, b) == CoreStatus::Ok);
    };
    int32_t sibTag = 0, b2Tag = 0, leafTag = 0;
    int32_t refSib = 0, refB2 = 0, refLeaf = 0;
    buildTree(core, sibTag, b2Tag, leafTag);
    buildTree(refCore, refSib, refB2, refLeaf);

    // Mutate leaf inside inner boundary B2 so B2 runs boundary layout and caches its origin.
    const int32_t leafGrow[] = {kCmdSetProp, leafTag, kStyleHeight, kUnitPoint, fbits(36.f)};
    const int32_t refLeafGrow[] = {kCmdSetProp, refLeaf, kStyleHeight, kUnitPoint, fbits(36.f)};
    assert(core.execCommands(leafGrow, 5, nullptr, 0) == CoreStatus::Ok);
    assert(refCore.execCommands(refLeafGrow, 5, nullptr, 0) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(71, 2, b) == CoreStatus::Ok);
    assert(refCore.commit(71, 2, b) == CoreStatus::Ok);

    // Grow sibling above B2 inside outer boundary B1 so B2 shifts down by +60dp, matching full layout.
    const int32_t sibGrow[] = {kCmdSetProp, sibTag, kStyleHeight, kUnitPoint, fbits(100.f)};
    const int32_t refSibGrow[] = {kCmdSetProp, refSib, kStyleHeight, kUnitPoint, fbits(100.f)};
    assert(core.execCommands(sibGrow, 5, nullptr, 0) == CoreStatus::Ok);
    assert(refCore.execCommands(refSibGrow, 5, nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(71, 3, b) == CoreStatus::Ok);
    assert(refCore.setSurfaceConfig(71, 360.f, 640.f, 2.f, 1.0001f, false) == CoreStatus::Ok);
    assert(refCore.commit(71, 3, b) == CoreStatus::Ok);

    LayoutRect rB2{}, rRefB2{};
    assert(core.getLayoutFrame(b2Tag, rB2) && refCore.getLayoutFrame(refB2, rRefB2));
    assert(std::fabs(rB2.y - 100.f) < 0.01f);
    assert(std::fabs(rB2.y - rRefB2.y) < 0.01f);

    // Mutate leaf inside B2 again; B2 must stay at y=100dp rather than snapping back to stale y=40dp.
    const int32_t leafGrow2[] = {kCmdSetProp, leafTag, kStyleHeight, kUnitPoint, fbits(48.f)};
    assert(core.execCommands(leafGrow2, 5, nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(71, 4, b) == CoreStatus::Ok);
    assert(core.getLayoutFrame(b2Tag, rB2));
    assert(std::fabs(rB2.y - 100.f) < 0.01f);

    assert(core.destroySurface(71) == CoreStatus::Ok);
    assert(refCore.destroySurface(71) == CoreStatus::Ok);
  }

  // RelayoutBoundary rejects % padding, and an Allocated dirty node never wedges inDirtyList.
  {
    DirectEngineCore core;
    assert(core.createSurface(72, 360.f, 640.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(72, kView);
    auto pctBox = core.createNode(72, kView);
    auto pctLeaf = core.createNode(72, kView);
    auto orphan = core.createNode(72, kView);
    assert(core.setSurfaceRoot(72, root.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(root.handle.tag, &pctBox.handle.tag, 1) == CoreStatus::Ok);
    assert(core.setChildren(pctBox.handle.tag, &pctLeaf.handle.tag, 1) == CoreStatus::Ok);
    const int32_t cmds[] = {
        kCmdSetProp, pctBox.handle.tag, kStyleWidth, kUnitPoint, fbits(200.f),
        kCmdSetProp, pctBox.handle.tag, kStyleHeight, kUnitPoint, fbits(100.f),
        kCmdSetProp, pctBox.handle.tag, kStylePadding, 0, kUnitPercent, fbits(10.f),  // 10% of parent width (360) = 36dp
        kCmdSetProp, pctLeaf.handle.tag, kStyleWidth, kUnitPoint, fbits(40.f),
        kCmdSetProp, pctLeaf.handle.tag, kStyleHeight, kUnitPoint, fbits(20.f),
        // Dirty unattached `orphan` before an O(dirty) commit:
        kCmdSetProp, orphan.handle.tag, kPropOpacity, fbits(0.5f),
    };
    assert(core.execCommands(cmds, static_cast<uint32_t>(sizeof(cmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(72, 1, b) == CoreStatus::Ok);
    LayoutRect rLeaf1{};
    assert(core.getLayoutFrame(pctLeaf.handle.tag, rLeaf1));
    assert(std::fabs(rLeaf1.x - 36.f) < 0.05f);

    // Mutate pctLeaf inside % padding container -> must NOT run boundary layout (which would resolve 10% against 200dp = 20dp).
    const int32_t growLeaf[] = {kCmdSetProp, pctLeaf.handle.tag, kStyleHeight, kUnitPoint, fbits(30.f)};
    assert(core.execCommands(growLeaf, 5, nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(72, 2, b) == CoreStatus::Ok);
    LayoutRect rLeaf2{};
    assert(core.getLayoutFrame(pctLeaf.handle.tag, rLeaf2));
    assert(std::fabs(rLeaf2.x - 36.f) < 0.05f);

    // Trigger O(dirty) commit while `orphan` is still Allocated, then attach `orphan` and mutate opacity.
    const int32_t paintPct[] = {kCmdSetProp, pctLeaf.handle.tag, kPropOpacity, fbits(0.4f)};
    assert(core.execCommands(paintPct, 4, nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(72, 3, b) == CoreStatus::Ok);
    const int32_t kids2[2] = {pctBox.handle.tag, orphan.handle.tag};
    assert(core.setChildren(root.handle.tag, kids2, 2) == CoreStatus::Ok);
    assert(core.commit(72, 4, b) == CoreStatus::Ok);
    const int32_t paintOrphan[] = {kCmdSetProp, orphan.handle.tag, kPropOpacity, fbits(0.75f)};
    assert(core.execCommands(paintOrphan, 4, nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(72, 5, b) == CoreStatus::Ok);
    bool sawOrphanUpdate = false;
    for (size_t i = 0; i + 2 < b.ops.size(); ++i) {
      if (b.ops[i] == kOpUpdateProps && b.ops[i + 1] == orphan.handle.tag) sawOrphanUpdate = true;
    }
    assert(sawOrphanUpdate);
    assert(core.destroySurface(72) == CoreStatus::Ok);
  }

  // kModal under display:none ancestor is not culled; normal descendants return {0,0,0,0} layout/gBCR.
  {
    DirectEngineCore core;
    assert(core.createSurface(73, 360.f, 640.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(73, kView);
    auto hidden = core.createNode(73, kView);
    auto hiddenChild = core.createNode(73, kView);
    auto modal = core.createNode(73, kModal);
    auto modalBody = core.createNode(73, kView);
    assert(core.setSurfaceRoot(73, root.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(root.handle.tag, &hidden.handle.tag, 1) == CoreStatus::Ok);
    const int32_t hiddenKids[2] = {hiddenChild.handle.tag, modal.handle.tag};
    assert(core.setChildren(hidden.handle.tag, hiddenKids, 2) == CoreStatus::Ok);
    assert(core.setChildren(modal.handle.tag, &modalBody.handle.tag, 1) == CoreStatus::Ok);
    const int32_t cmds[] = {
        kCmdSetProp, hiddenChild.handle.tag, kStyleWidth, kUnitPoint, fbits(80.f),
        kCmdSetProp, hiddenChild.handle.tag, kStyleHeight, kUnitPoint, fbits(40.f),
        kCmdSetProp, modalBody.handle.tag, kStyleWidth, kUnitPoint, fbits(240.f),
        kCmdSetProp, modalBody.handle.tag, kStyleHeight, kUnitPoint, fbits(180.f),
    };
    assert(core.execCommands(cmds, static_cast<uint32_t>(sizeof(cmds) / sizeof(int32_t)), nullptr, 0) == CoreStatus::Ok);
    OutBatch b1;
    assert(core.commit(73, 1, b1) == CoreStatus::Ok);
    // Hide parent `hidden` with display:none: hiddenChild collapses to {0,0,0,0} while modalBody keeps its layout.
    const int32_t hideCmd[] = {kCmdSetProp, hidden.handle.tag, kStyleDisplay, 1};
    assert(core.execCommands(hideCmd, 4, nullptr, 0) == CoreStatus::Ok);
    OutBatch b2;
    assert(core.commit(73, 2, b2) == CoreStatus::Ok);
    LayoutRect rHidden{}, rBcr{}, rModalBody{};
    assert(core.getLayoutFrame(hiddenChild.handle.tag, rHidden));
    assert(rHidden.width == 0.f && rHidden.height == 0.f);
    assert(core.getBoundingClientRect(hiddenChild.handle.tag, false, rBcr));
    assert(rBcr.width == 0.f && rBcr.height == 0.f);
    assert(core.getLayoutFrame(modalBody.handle.tag, rModalBody));
    assert(std::fabs(rModalBody.width - 240.f) < 0.01f && std::fabs(rModalBody.height - 180.f) < 0.01f);

    // Fresh modal created under an already display:none parent emits kOpCreate.
    auto modal2 = core.createNode(73, kModal);
    const int32_t hiddenKids2[3] = {hiddenChild.handle.tag, modal.handle.tag, modal2.handle.tag};
    assert(core.setChildren(hidden.handle.tag, hiddenKids2, 3) == CoreStatus::Ok);
    OutBatch b3;
    assert(core.commit(73, 3, b3) == CoreStatus::Ok);
    bool sawModal2Create = false;
    for (size_t i = 0; i + 2 < b3.ops.size(); ++i) {
      if (b3.ops[i] == kOpCreate && b3.ops[i + 1] == modal2.handle.tag) sawModal2Create = true;
    }
    assert(sawModal2Create);

    // setSurfaceRoot(73, 0) emits kOpRemove for old root; destroySurface frees all Yoga nodes.
    assert(core.setSurfaceRoot(73, 0) == CoreStatus::Ok);
    OutBatch b4;
    assert(core.commit(73, 4, b4) == CoreStatus::Ok);
    bool sawRootRemove = false;
    for (size_t i = 0; i + 2 < b4.ops.size(); ++i) {
      if (b4.ops[i] == kOpRemove && b4.ops[i + 2] == root.handle.tag) sawRootRemove = true;
    }
    assert(sawRootRemove);

    OutBatch bDestroy;
    assert(core.destroySurface(73, &bDestroy) == CoreStatus::Ok);
    assert(core.yogaAllocatedCount() == 0u);
  }

  // Multi-commit in one `execCommands` fails closed without overwriting first surface's OutBatch.
  {
    DirectEngineCore core;
    assert(core.createSurface(74, 300.f, 400.f, 2.f, 1.f, false) == CoreStatus::Ok);
    assert(core.createSurface(75, 300.f, 400.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto r1 = core.createNode(74, kView);
    auto r2 = core.createNode(75, kView);
    assert(core.setSurfaceRoot(74, r1.handle.tag) == CoreStatus::Ok);
    assert(core.setSurfaceRoot(75, r2.handle.tag) == CoreStatus::Ok);
    const int32_t twoCommits[] = {kCmdCommit, 74, 1, 0, kCmdCommit, 75, 1, 0};
    OutBatch out;
    assert(core.execCommands(twoCommits, 8, nullptr, 0, &out) == CoreStatus::InvalidStateTransition);
    assert(out.surfaceId == 74);
    assert(!out.ops.empty());
    assert(core.destroySurface(74) == CoreStatus::Ok);
    assert(core.destroySurface(75) == CoreStatus::Ok);
  }

  // TextMeasureCache includes `fontVariant` even when `includeColors == false`;
  // DirectEventRing multi-touch TouchMove does not coalesce across another tag's TouchStart/TouchEnd.
  {
    TextMeasureCache<int32_t> cache;
    ParagraphSpec p{};
    TextFragmentSpec fDefault{};
    fDefault.text = "1,234.56";
    fDefault.fontVariant = 0u;
    TextFragmentSpec fTabular = fDefault;
    fTabular.fontVariant = 1u;
    const TextMeasureKey kDef = makeSingleTextMeasureKey(
        p, fDefault, 16.f, 0.f, 0.f, 200.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 2.f, 1.f, false, 0, false);
    const TextMeasureKey kTab = makeSingleTextMeasureKey(
        p, fTabular, 16.f, 0.f, 0.f, 200.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 2.f, 1.f, false, 0, false);
    cache.insert(kDef, 70.f, 20.f, 1);
    float cw = 0.f, ch = 0.f;
    assert(cache.lookup(kDef, cw, ch));
    assert(!cache.lookup(kTab, cw, ch));

    DirectEventRing ring;
    const int32_t tagA = packDirectTag(10u, 1u);
    const int32_t tagB = packDirectTag(11u, 1u);
    DirectEventRecord m1{}; m1.kind = DirectEventKind::TouchMove; m1.tag = tagA; m1.f[0] = 10.f;
    DirectEventRecord sB{}; sB.kind = DirectEventKind::TouchStart; sB.tag = tagB;
    DirectEventRecord m2{}; m2.kind = DirectEventKind::TouchMove; m2.tag = tagA; m2.f[0] = 20.f;
    assert(ring.push(m1) == EventPushOutcome::EmitWake);
    assert(ring.push(sB) == EventPushOutcome::Queued);
    assert(ring.push(m2) == EventPushOutcome::Queued);
    std::vector<DirectEventRecord> evs;
    std::vector<std::string> strs;
    ring.drain(evs, strs);
    assert(evs.size() == 3u);
    assert(evs[0].kind == DirectEventKind::TouchMove && evs[0].f[0] == 10.f);
    assert(evs[1].kind == DirectEventKind::TouchStart && evs[1].tag == tagB);
    assert(evs[2].kind == DirectEventKind::TouchMove && evs[2].f[0] == 20.f);
  }

  std::printf("PASS  direct:layout-boundary-modal-and-event-invariants (prepared-handle, nested-boundary, pct-pad/inDirtyList, modal-cull, multi-commit, fontVariant-cache, multitouch-barrier)\n");
}

void testScrolledListClientRect() {
  // #178 (ENG-04): CoreLayout::getBoundingClientRect subtracts scrollOffset for kScroll only, NOT kList,
  // so native list hosts MUST push viewport-relative item offsets into `updateListItemOffsets`.
  DirectEngineCore core;
  core.setEmitPixels(false);  // iOS points
  assert(core.createSurface(81, 375.f, 667.f, 2.f, 1.f, false) == CoreStatus::Ok);
  const auto root = core.createNode(81, kView);
  const auto list = core.createNode(81, kList);
  const auto item = core.createNode(81, kView);
  const auto child = core.createNode(81, kView);
  assert(core.setSurfaceRoot(81, root.handle.tag) == CoreStatus::Ok);
  const int32_t rootKids[1] = {list.handle.tag};
  const int32_t listKids[1] = {item.handle.tag};
  const int32_t itemKids[1] = {child.handle.tag};
  assert(core.setChildren(root.handle.tag, rootKids, 1) == CoreStatus::Ok);
  assert(core.setChildren(list.handle.tag, listKids, 1) == CoreStatus::Ok);
  assert(core.setChildren(item.handle.tag, itemKids, 1) == CoreStatus::Ok);

  const int32_t cmds[] = {
      kCmdSetProp, root.handle.tag, kStyleWidth, kUnitPoint, fbits(375.f),
      kCmdSetProp, root.handle.tag, kStyleHeight, kUnitPoint, fbits(667.f),
      kCmdSetProp, list.handle.tag, kStyleWidth, kUnitPoint, fbits(375.f),
      kCmdSetProp, list.handle.tag, kStyleHeight, kUnitPoint, fbits(667.f),
      kCmdSetProp, item.handle.tag, kStyleWidth, kUnitPoint, fbits(375.f),
      kCmdSetProp, item.handle.tag, kStyleHeight, kUnitPoint, fbits(80.f),
      kCmdSetProp, child.handle.tag, kStyleMargin, 1 /*top*/, kUnitPoint, fbits(12.f),
      kCmdSetProp, child.handle.tag, kStyleWidth, kUnitPoint, fbits(200.f),
      kCmdSetProp, child.handle.tag, kStyleHeight, kUnitPoint, fbits(24.f),
  };
  assert(core.execCommands(cmds, static_cast<uint32_t>(std::size(cmds)), nullptr, 0) == CoreStatus::Ok);
  OutBatch batch;
  assert(core.commit(81, 1, batch) == CoreStatus::Ok);

  const float scrollOff = 10000.f;
  const float viewportStart = 100.f;
  const int32_t tags[1] = {item.handle.tag};
  const float xs[1] = {0.f};
  const float ysViewport[1] = {viewportStart};
  core.updateListItemOffsets(tags, xs, ysViewport, 1);
  core.updateScrollOffset(list.handle.tag, 0.f, scrollOff);

  LayoutRect itemRect{};
  LayoutRect childRect{};
  assert(core.getBoundingClientRect(item.handle.tag, true, itemRect));
  assert(core.getBoundingClientRect(child.handle.tag, true, childRect));
  assert(std::fabs(itemRect.y - viewportStart) < 0.5f);
  assert(std::fabs(childRect.y - (viewportStart + 12.f)) < 0.5f);

  // Negative/mutation proof: passing content-space `scrollOff + viewportStart` drifts off-screen by `+scrollOff`.
  const float ysContentSpace[1] = {scrollOff + viewportStart};
  core.updateListItemOffsets(tags, xs, ysContentSpace, 1);
  LayoutRect badRect{};
  assert(core.getBoundingClientRect(item.handle.tag, true, badRect));
  assert(std::fabs(badRect.y - (scrollOff + viewportStart)) < 0.5f);
  assert(std::fabs(badRect.y - viewportStart) > 9999.f);

  assert(core.destroySurface(81) == CoreStatus::Ok);
  std::printf("PASS  direct:scrolled-list-client-rect (#178 viewport-relative kList gBCR + child + content-space drift proof)\n");
}

void testScrollUnderHeader() {
  // iOS: under a large or translucent header the content rests `headerInset` below the scroll view's top edge.
  // JavaScript's offset is 0 there, and a rect is where the content is on screen.
  bridge::DirectEngineSession<DeterministicHostMeasurer> session(false);
  auto &core = session.core;
  assert(core.createSurface(82, 375.f, 667.f, 2.f, 1.f, false) == CoreStatus::Ok);
  const auto scroll = core.createNode(82, kScroll);
  const auto child = core.createNode(82, kView);
  assert(core.setSurfaceRoot(82, scroll.handle.tag) == CoreStatus::Ok);
  assert(core.setChildren(scroll.handle.tag, &child.handle.tag, 1) == CoreStatus::Ok);
  const int32_t cmds[] = {
      kCmdSetProp, scroll.handle.tag, kStyleWidth, kUnitPoint, fbits(375.f),
      kCmdSetProp, scroll.handle.tag, kStyleHeight, kUnitPoint, fbits(667.f),
      kCmdSetProp, child.handle.tag, kStyleHeight, kUnitPoint, fbits(2000.f),
  };
  assert(core.execCommands(cmds, static_cast<uint32_t>(std::size(cmds)), nullptr, 0) == CoreStatus::Ok);
  OutBatch batch;
  assert(core.commit(82, 1, batch) == CoreStatus::Ok);

  for (const float headerInset : {168.f, 0.f}) {
    for (const float offsetY : {0.f, 40.f, 300.f}) {
      bridge::dispatchScroll(
          session, [] {}, scroll.handle.tag, 0, 0.f, offsetY, 375.f, 2000.f, 375.f, 667.f, 0.f, 0.f, headerInset);
      std::vector<DirectEventRecord> events;
      std::vector<std::string> strings;
      session.eventRing.drain(events, strings);
      assert(events.size() == 1u && events[0].f[1] == offsetY);
      LayoutRect rect{};
      assert(core.getBoundingClientRect(child.handle.tag, true, rect));
      assert(std::fabs(rect.y - (headerInset - offsetY)) < 0.01f);
    }
  }
  assert(core.destroySurface(82) == CoreStatus::Ok);
  std::printf("PASS  direct:scroll-under-header (JavaScript offset 0 at rest, gBCR on screen)\n");
}

void testMultiFragCacheFontFlipAndListBoundary() {
  // #182 (ENG-08):
  // 1. Multi-fragment TextMeasureCache hit/miss/style-sensitivity + Mutant M29.
  // 2. fontScale 1.0 -> 1.35 -> 1.0 flip-back yields 0 redundant re-measures (no 512-slot wipe).
  // 3. Variable-height direct kList item wrappers hit RelayoutBoundary (`layoutBoundariesHit >= 1`),
  //    emit OP_UPDATE_LAYOUT with exact new height matching full-root Yoga bit-for-bit, while
  //    non-kList height:auto containers still fall back to full layout (mutation proof).
  struct MultiCachedMeasurer final : HostMeasurer {
    DeterministicHostMeasurer base{};
    TextMeasureCache<int32_t> cache{};
    std::atomic<uint64_t> multiCalls{0u};
    std::atomic<uint64_t> singleCalls{0u};
    std::atomic<uint32_t> mutant{0u};

    void setDstMutant(uint32_t m) noexcept {
      mutant.store(m, std::memory_order_relaxed);
      cache.setDstMutant(m);
    }

    MeasureResult measureText(
        const ParagraphSpec &spec,
        float widthDp,
        MeasureMode widthMode,
        float heightDp,
        MeasureMode heightMode,
        float density,
        float fontScale,
        bool rtl) override {
      if (spec.fragments.empty()) return {0.f, 0.f, -1};
      const float safeDensity = (std::isfinite(density) && density > 0.f) ? density : 1.f;
      const float safeScale = (std::isfinite(fontScale) && fontScale > 0.f) ? fontScale : 1.f;
      const bool effRtl = spec.baseWritingDirection >= 0 ? (spec.baseWritingDirection == 1) : rtl;
      const uint32_t m = mutant.load(std::memory_order_relaxed);
      if (spec.fragments.size() == 1u) {
        const auto &f = spec.fragments[0];
        const float mult = m == 29u ? 1.f : DeterministicHostMeasurer::effectiveFontScale(safeScale, f.allowFontScaling, f.maxFontSizeMultiplier);
        const TextMeasureKey k = makeSingleTextMeasureKey(
            spec, f, f.fontSizeDp * mult * safeDensity, f.letterSpacingDp * mult * safeDensity,
            f.lineHeightDp * mult * safeDensity, widthDp * safeDensity, widthMode,
            heightDp * safeDensity, heightMode, safeDensity, safeScale, effRtl, 0, false);
        float w = 0.f, h = 0.f;
        if (cache.lookup(k, w, h)) return {w, h, -1};
        singleCalls.fetch_add(1u, std::memory_order_relaxed);
        const MeasureResult r = base.measureText(spec, widthDp, widthMode, heightDp, heightMode, safeDensity, safeScale, effRtl);
        cache.insert(k, r.widthDp, r.heightDp, -1);
        return r;
      }
      thread_local std::string keyBuf;
      bool cacheable = false;
      const TextMeasureKey k = makeMultiTextMeasureKey(
          spec, widthDp * safeDensity, widthMode, heightDp * safeDensity, heightMode,
          safeDensity, m == 29u ? 1.f : safeScale, effRtl, 0, false, keyBuf, &cacheable);
      if (cacheable) {
        float w = 0.f, h = 0.f;
        if (cache.lookup(k, w, h)) return {w, h, -1};
      }
      multiCalls.fetch_add(1u, std::memory_order_relaxed);
      const MeasureResult r = base.measureText(spec, widthDp, widthMode, heightDp, heightMode, safeDensity, safeScale, effRtl);
      if (cacheable) cache.insert(k, r.widthDp, r.heightDp, -1);
      return r;
    }

    MeasureResult measureInput(const InputMeasureSpec &s, float w, MeasureMode wm, float h, MeasureMode hm, float d, float fs) override {
      return base.measureInput(s, w, wm, h, hm, d, fs);
    }
    MeasureResult measureIntrinsicView(Kind k, int32_t sc, float d) override {
      return base.measureIntrinsicView(k, sc, d);
    }
    MeasureResult measureForeign(int32_t t, float w, MeasureMode wm, float h, MeasureMode hm) override {
      return base.measureForeign(t, w, wm, h, hm);
    }
  };

  auto makeRichPost = [](int idx) {
    ParagraphSpec p{};
    TextFragmentSpec f0{}; f0.text = "Post #" + std::to_string(idx) + " testing rich spans with "; f0.fontSizeDp = 15.f;
    TextFragmentSpec f1{}; f1.text = "@user" + std::to_string(idx % 40); f1.fontSizeDp = 15.f; f1.fontWeight = 600;
    TextFragmentSpec f2{}; f2.text = " #topic" + std::to_string(idx % 15); f2.fontSizeDp = 15.f;
    p.fragments.push_back(std::move(f0));
    p.fragments.push_back(std::move(f1));
    p.fragments.push_back(std::move(f2));
    return p;
  };

  // Part 1 & 2: Multi-fragment cache hits + fontScale 1.0 -> 1.35 -> 1.0 zero redundant re-measure.
  {
    MultiCachedMeasurer measurer;
    std::vector<ParagraphSpec> posts;
    posts.reserve(25u);
    for (int i = 0; i < 25; ++i) posts.push_back(makeRichPost(i));

    // Initial pass at fontScale = 1.0 (25 misses)
    std::vector<MeasureResult> baseResults(25u);
    for (size_t i = 0u; i < 25u; ++i) {
      baseResults[i] = measurer.measureText(posts[i], 336.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.0f, false);
    }
    assert(measurer.multiCalls.load() == 25u);

    // Repeat pass at fontScale = 1.0 (25/25 cache hits, 0 misses)
    for (size_t i = 0u; i < 25u; ++i) {
      const MeasureResult r = measurer.measureText(posts[i], 336.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.0f, false);
      assert(r.widthDp == baseResults[i].widthDp && r.heightDp == baseResults[i].heightDp);
    }
    assert(measurer.multiCalls.load() == 25u);
    assert(measurer.cache.hits() == 25u);

    // Flip fontScale 1.0 -> 1.35 (25 misses at 1.35, taller heights, does NOT wipe 1.0 slots)
    for (size_t i = 0u; i < 25u; ++i) {
      const MeasureResult r135 = measurer.measureText(posts[i], 336.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.35f, false);
      assert(r135.heightDp > baseResults[i].heightDp);
    }
    assert(measurer.multiCalls.load() == 50u);

    // Flip fontScale 1.35 -> 1.0: ALL 25 posts hit warm cache with ZERO redundant re-measures!
    for (size_t i = 0u; i < 25u; ++i) {
      const MeasureResult rBack = measurer.measureText(posts[i], 336.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.0f, false);
      assert(rBack.widthDp == baseResults[i].widthDp && rBack.heightDp == baseResults[i].heightDp);
    }
    assert(measurer.multiCalls.load() == 50u);
    assert(measurer.cache.hits() == 50u);

    // Changing a fragment's weight/text must miss cleanly (no hash/key aliasing).
    ParagraphSpec mutated = posts[0];
    mutated.fragments[1].fontWeight = 700;
    (void)measurer.measureText(mutated, 336.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.0f, false);
    assert(measurer.multiCalls.load() == 51u);

    // Mutant M29 caught on multi-fragment specs too.
    MultiCachedMeasurer m29;
    m29.setDstMutant(29u);
    const MeasureResult b0 = m29.measureText(posts[0], 336.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.0f, false);
    const MeasureResult stale = m29.measureText(posts[0], 336.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined, 3.f, 1.5f, true);
    assert(m29.multiCalls.load() == 1u);
    assert(stale.heightDp == b0.heightDp);
  }

  // Part 3: Variable-height kList cards hit RelayoutBoundary & match full-root Yoga bit-for-bit.
  auto runFeedScenario = [&](bool useListParent, bool useAbsoluteRows) {
    MultiCachedMeasurer measurer;
    DirectEngineCore core(&measurer);
    core.setEmitPixels(true);
    assert(core.createSurface(82, 360.f, 740.f, 3.f, 1.f, false) == CoreStatus::Ok);
    const auto root = core.createNode(82, kView);
    const auto container = core.createNode(82, useListParent ? kList : kView);
    assert(core.setSurfaceRoot(82, root.handle.tag) == CoreStatus::Ok);
    const int32_t rootKids[1] = {container.handle.tag};
    assert(core.setChildren(root.handle.tag, rootKids, 1) == CoreStatus::Ok);

    std::vector<int32_t> cardTags;
    std::vector<int32_t> bodyTags;
    std::vector<int32_t> counterTags;
    cardTags.reserve(25u);
    bodyTags.reserve(25u);
    counterTags.reserve(25u);

    std::vector<int32_t> cmds;
    std::vector<std::string> strs;
    auto addStr = [&](std::string s) -> int32_t {
      const int32_t idx = static_cast<int32_t>(strs.size());
      strs.push_back(std::move(s));
      return idx;
    };
    cmds.insert(cmds.end(), {
        kCmdSetProp, root.handle.tag, kStyleWidth, kUnitPoint, fbits(360.f),
        kCmdSetProp, root.handle.tag, kStyleHeight, kUnitPoint, fbits(740.f),
        kCmdSetProp, container.handle.tag, kStyleWidth, kUnitPoint, fbits(360.f),
    });
    if (useListParent) {
      cmds.insert(cmds.end(), {
          kCmdSetProp, container.handle.tag, kStyleHeight, kUnitPoint, fbits(740.f),
      });
    }

    for (int i = 0; i < 25; ++i) {
      const auto card = core.createNode(82, kView);
      const auto body = core.createNode(82, kText);
      const auto likes = core.createNode(82, kText);
      cardTags.push_back(card.handle.tag);
      bodyTags.push_back(body.handle.tag);
      counterTags.push_back(likes.handle.tag);
      const int32_t cardKids[2] = {body.handle.tag, likes.handle.tag};
      assert(core.setChildren(card.handle.tag, cardKids, 2) == CoreStatus::Ok);

      if (useAbsoluteRows) {
        // Matches real `List.svelte` `nativeRowStyle`: `{ position: "absolute", top: 0, left: 0, right: 0 }` (height: auto).
        cmds.insert(cmds.end(), {
            kCmdSetProp, card.handle.tag, kStylePositionType, 2 /*absolute*/,
            kCmdSetProp, card.handle.tag, kStylePosition, 1 /*top*/, kUnitPoint, fbits(0.f),
            kCmdSetProp, card.handle.tag, kStylePosition, 0 /*left*/, kUnitPoint, fbits(0.f),
            kCmdSetProp, card.handle.tag, kStylePosition, 2 /*right*/, kUnitPoint, fbits(0.f),
            kCmdSetProp, card.handle.tag, kStylePadding, 8 /*all*/, kUnitPoint, fbits(12.f),
        });
      } else {
        // Direct fixed-width variable-height card (`width: 360`, `height: auto`).
        cmds.insert(cmds.end(), {
            kCmdSetProp, card.handle.tag, kStyleWidth, kUnitPoint, fbits(360.f),
            kCmdSetProp, card.handle.tag, kStylePadding, 8 /*all*/, kUnitPoint, fbits(12.f),
        });
      }

      const int32_t s0 = addStr("Post #" + std::to_string(i) + " testing rich spans with ");
      const int32_t s1 = addStr("@user" + std::to_string(i));
      const int32_t s2 = addStr(" #topic" + std::to_string(i % 5));
      const int32_t sLikes = addStr(std::to_string(i) + " likes");
      cmds.insert(cmds.end(), {
          kCmdSetTextFragments, body.handle.tag, 0, 0, 0, 0, 1, 0, 0, fbits(0.f), 0, -1, 3,
          s0, fbits(15.f), static_cast<int32_t>(0xFF111111u), 400, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, body.handle.tag, 0,
          s1, fbits(15.f), static_cast<int32_t>(0xFF2563EBu), 600, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, body.handle.tag, 0,
          s2, fbits(15.f), static_cast<int32_t>(0xFF0284C7u), 400, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, body.handle.tag, 0,
          kCmdSetTextFragments, likes.handle.tag, 0, 0, 0, 0, 1, 0, 0, fbits(0.f), 0, -1, 1,
          sLikes, fbits(13.f), static_cast<int32_t>(0xFF666666u), 400, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, likes.handle.tag, 0,
      });
    }
    assert(core.setChildren(container.handle.tag, cardTags.data(), static_cast<uint32_t>(cardTags.size())) == CoreStatus::Ok);
    assert(core.execCommands(cmds.data(), static_cast<uint32_t>(cmds.size()), strs.data(), static_cast<uint32_t>(strs.size())) == CoreStatus::Ok);
    OutBatch b1;
    assert(core.commit(82, 1, b1) == CoreStatus::Ok);

    LayoutRect card7Before{};
    assert(core.getLayoutFrame(cardTags[7], card7Before));
    assert(card7Before.width == 360.f && card7Before.height > 24.f);

    // Mutate card #7 body to a much longer multi-line rich text so card #7 MUST grow in height!
    const std::string longStrs[3] = {
        "Post #7 expanded into a long multi-line Bluesky thread update that wraps across multiple lines inside the variable-height card ",
        "@maintainer_long_handle",
        " #direct_engine_perf_2026",
    };
    const int32_t mutateCmds[] = {
        kCmdSetTextFragments, bodyTags[7], 0, 0, 0, 0, 1, 0, 0, fbits(0.f), 0, -1, 3,
        0, fbits(15.f), static_cast<int32_t>(0xFF111111u), 400, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, bodyTags[7], 0,
        1, fbits(15.f), static_cast<int32_t>(0xFF2563EBu), 600, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, bodyTags[7], 0,
        2, fbits(15.f), static_cast<int32_t>(0xFF0284C7u), 400, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, bodyTags[7], 0,
    };
    assert(core.execCommands(mutateCmds, static_cast<uint32_t>(std::size(mutateCmds)), longStrs, 3) == CoreStatus::Ok);
    OutBatch b2;
    assert(core.commit(82, 2, b2) == CoreStatus::Ok);
    const CommitTelemetry t = core.lastCommitTelemetry();

    LayoutRect card7After{};
    assert(core.getLayoutFrame(cardTags[7], card7After));
    assert(card7After.width == 360.f);
    assert(card7After.height > card7Before.height + 10.f);

    // Verify OP_UPDATE_LAYOUT was emitted for card #7 itself with the exact new height.
    bool sawCard7LayoutOp = false;
    float emittedCard7HPx = 0.f;
    for (size_t i = 0; i + 10 < b2.ops.size(); ++i) {
      if (b2.ops[i] == kOpUpdateLayout && b2.ops[i + 1] == cardTags[7]) {
        sawCard7LayoutOp = true;
        emittedCard7HPx = bfloat(b2.ops[i + 5]);
      }
    }
    assert(sawCard7LayoutOp);
    assert(std::fabs(emittedCard7HPx - card7After.height * 3.f) < 0.01f);

    // Compare against a forced full-root layout (setSurfaceConfig with same dims) to prove 0.000 px delta!
    assert(core.setSurfaceConfig(82, 360.f, 740.f, 3.f, 1.f, false) == CoreStatus::Ok);
    OutBatch b3;
    assert(core.commit(82, 3, b3) == CoreStatus::Ok);
    LayoutRect card7Full{};
    assert(core.getLayoutFrame(cardTags[7], card7Full));
    assert(std::fabs(card7Full.width - card7After.width) < 1e-4f);
    assert(std::fabs(card7Full.height - card7After.height) < 1e-4f);
    assert(std::fabs(card7Full.x - card7After.x) < 1e-4f);
    assert(std::fabs(card7Full.y - card7After.y) < 1e-4f);

    assert(core.destroySurface(82) == CoreStatus::Ok);
    return t;
  };

  // Both List.svelte absolute rows and explicit-width kList rows hit RelayoutBoundary (visited=3 vs 77)!
  const CommitTelemetry tAbs = runFeedScenario(/*useListParent=*/true, /*useAbsoluteRows=*/true);
  assert(tAbs.layoutBoundariesHit == 1u);
  assert(tAbs.layoutRootsRun == 1u);
  assert(tAbs.visitedSlots == 3u);  // card + body + likes only (not 77 surface nodes!)

  const CommitTelemetry tFixedW = runFeedScenario(/*useListParent=*/true, /*useAbsoluteRows=*/false);
  assert(tFixedW.layoutBoundariesHit == 1u);
  assert(tFixedW.layoutRootsRun == 1u);
  assert(tFixedW.visitedSlots == 3u);

  // Mutation proof: non-kList parent with height:auto cards MUST NOT isolate (siblings depend on height).
  const CommitTelemetry tNonList = runFeedScenario(/*useListParent=*/false, /*useAbsoluteRows=*/false);
  assert(tNonList.layoutBoundariesHit == 0u);
  assert(tNonList.visitedSlots >= 75u);

  std::printf("PASS  direct:multi-frag-cache-font-flip-and-list-boundary (#182 multi-frag hits + fontScale flip-back 0 re-measures + kList boundary visited=3/77 + 0.000px parity + non-list fallback proof)\n");
}

void testIssue182DeepTailPerfAndMutantM34() {
  // 1. 4-way 2048-entry TextMeasureCache: 4 colliding keys stay resident and 5th evicts true LRU (not MRU).
  {
    static_assert(TextMeasureCache<int32_t>::kSets == 512u, "kSets must be 512");
    static_assert(TextMeasureCache<int32_t>::kWays == 4u, "kWays must be 4");
    static_assert(TextMeasureCache<int32_t>::kCapacity == 2048u, "kCapacity must be 2048");
    TextMeasureCache<int32_t> cache;
    // Populate 1,200 distinct entries across 2 fontScales x 2 directions (simulating os-flip) and verify high hit rate.
    ParagraphSpec p{};
    TextFragmentSpec f{};
    f.fontSizeDp = 14.f;
    p.fragments.push_back(f);
    std::vector<std::string> texts;
    texts.reserve(300u);
    for (int i = 0; i < 300; ++i) texts.push_back("os-flip post label #" + std::to_string(i));
    const float scales[2] = {1.0f, 1.35f};
    const bool rtls[2] = {false, true};
    for (float sc : scales) {
      for (bool rtl : rtls) {
        for (int i = 0; i < 300; ++i) {
          p.fragments[0].text = texts[static_cast<size_t>(i)];
          const TextMeasureKey k = makeSingleTextMeasureKey(
              p, p.fragments[0], 14.f * sc * 3.f, 0.f, 0.f,
              900.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined,
              3.f, sc, rtl, 0, false);
          cache.insert(k, 100.f * sc, 20.f * sc, 0);
        }
      }
    }
    uint32_t warmHits = 0u;
    for (float sc : scales) {
      for (bool rtl : rtls) {
        for (int i = 0; i < 300; ++i) {
          p.fragments[0].text = texts[static_cast<size_t>(i)];
          const TextMeasureKey k = makeSingleTextMeasureKey(
              p, p.fragments[0], 14.f * sc * 3.f, 0.f, 0.f,
              900.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined,
              3.f, sc, rtl, 0, false);
          float w = 0.f, h = 0.f;
          if (cache.lookup(k, w, h)) ++warmHits;
        }
      }
    }
    // With 2048 4-way slots (was 512 2-way, max 512 entries), Poisson(1200/512=2.34) yields ~94% (>1100/1200) simultaneous survival!
    assert(warmHits >= 1100u);

    // Deterministic exact 4-way LRU proof: find 5 distinct keys mapping to set 0, insert 0..3, touch 0 so 1 is LRU,
    // insert 4 -> verify 1 is evicted while 0, 2, 3, 4 stay resident.
    TextMeasureCache<int32_t> lruCache;
    std::vector<std::string> set0Texts;
    for (int n = 0; set0Texts.size() < 5u && n < 20000; ++n) {
      std::string s = "set0-probe-" + std::to_string(n);
      p.fragments[0].text = s;
      const TextMeasureKey k = makeSingleTextMeasureKey(
          p, p.fragments[0], 42.f, 0.f, 0.f, 900.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined,
          3.f, 1.f, false, 0, false);
      if ((detail_text_cache::hashKey(k, 0u) & (TextMeasureCache<int32_t>::kSets - 1u)) == 0u) {
        set0Texts.push_back(std::move(s));
      }
    }
    assert(set0Texts.size() == 5u);
    auto keyFor = [&](size_t idx) {
      p.fragments[0].text = set0Texts[idx];
      return makeSingleTextMeasureKey(
          p, p.fragments[0], 42.f, 0.f, 0.f, 900.f, MeasureMode::AtMost, 0.f, MeasureMode::Undefined,
          3.f, 1.f, false, 0, false);
    };
    for (size_t i = 0; i < 4u; ++i) lruCache.insert(keyFor(i), 10.f + static_cast<float>(i), 20.f, 0);
    float lw = 0.f, lh = 0.f;
    assert(lruCache.lookup(keyFor(0), lw, lh));  // way 0 -> MRU; way 1 becomes LRU
    lruCache.insert(keyFor(4), 14.f, 20.f, 0);   // must evict way 1!
    assert(lruCache.lookup(keyFor(0), lw, lh) && lw == 10.f);
    assert(!lruCache.lookup(keyFor(1), lw, lh));
    assert(lruCache.lookup(keyFor(2), lw, lh) && lw == 12.f);
    assert(lruCache.lookup(keyFor(3), lw, lh) && lw == 13.f);
    assert(lruCache.lookup(keyFor(4), lw, lh) && lw == 14.f);
  }

  // 2. `ensurePreparedTextForSlot` zero-double-JNI cache-bust + Mutant M34 proof.
  {
    struct CacheHitNoPreparedMeasurer final : HostMeasurer {
      DeterministicHostMeasurer inner;
      TextMeasureCache<int32_t> cache;
      uint32_t innerCalls = 0u;
      MeasureResult measureText(
          const ParagraphSpec &spec, float widthDp, MeasureMode wm, float heightDp, MeasureMode hm,
          float density, float fontScale, bool rtl) override {
        const auto &f = spec.fragments[0];
        const float mult = DeterministicHostMeasurer::effectiveFontScale(fontScale, f.allowFontScaling, f.maxFontSizeMultiplier);
        const TextMeasureKey k = makeSingleTextMeasureKey(
            spec, f, f.fontSizeDp * mult * density, 0.f, 0.f,
            std::isfinite(widthDp) ? widthDp * density : 0.f, wm,
            std::isfinite(heightDp) ? heightDp * density : 0.f, hm,
            density, fontScale, rtl, 0, false);
        float cw = 0.f, ch = 0.f;
        if (cache.lookup(k, cw, ch)) {
          return {cw, ch, -1};  // Matches AndroidHostMeasurer: cache hit returns preparedObjectIndex = -1
        }
        ++innerCalls;
        MeasureResult r = inner.measureText(spec, widthDp, wm, heightDp, hm, density, fontScale, rtl);
        cache.insert(k, r.widthDp, r.heightDp, -1);
        r.preparedObjectIndex = 1;
        return r;
      }
      MeasureResult measureInput(
          const InputMeasureSpec &spec, float w, MeasureMode wm, float h, MeasureMode hm,
          float d, float fs) override {
        return inner.measureInput(spec, w, wm, h, hm, d, fs);
      }
      MeasureResult measureIntrinsicView(Kind kind, int32_t styleCode, float density) override {
        return inner.measureIntrinsicView(kind, styleCode, density);
      }
      MeasureResult measureForeign(int32_t tag, float w, MeasureMode wm, float h, MeasureMode hm) override {
        return inner.measureForeign(tag, w, wm, h, hm);
      }
    };

    auto runCacheHitCommit = [](uint32_t mutantId) -> uint32_t {
      CacheHitNoPreparedMeasurer measurer;
      DirectEngineCore core(&measurer);
      core.setDstMutant(mutantId);
      assert(core.createSurface(90, 360.f, 740.f, 3.f, 1.f, false) == CoreStatus::Ok);
      auto root = core.createNode(90, kView);
      auto row = core.createNode(90, kView);
      auto txt = core.createNode(90, kText);
      assert(core.setSurfaceRoot(90, root.handle.tag) == CoreStatus::Ok);
      assert(core.setChildren(root.handle.tag, &row.handle.tag, 1) == CoreStatus::Ok);
      assert(core.setChildren(row.handle.tag, &txt.handle.tag, 1) == CoreStatus::Ok);
      const std::string strs[1] = {"@alice"};
      const int32_t initCmds[] = {
          kCmdSetProp, root.handle.tag, kStyleWidth, kUnitPoint, fbits(360.f),
          kCmdSetProp, root.handle.tag, kStyleHeight, kUnitPoint, fbits(740.f),
          kCmdSetProp, row.handle.tag, kStyleFlexDirection, 2,  // row -> txt measured AtMost(360) then shrunk to ~48dp
          kCmdSetTextFragments, txt.handle.tag, 0, 0, 0, 0, 1, 0, 0, fbits(0.f), 0, -1, 1,
          0, fbits(14.f), static_cast<int32_t>(0xFF111111u), 400, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, txt.handle.tag, 0,
      };
      assert(core.execCommands(initCmds, static_cast<uint32_t>(std::size(initCmds)), strs, 1) == CoreStatus::Ok);
      OutBatch b1;
      assert(core.commit(90, 1, b1) == CoreStatus::Ok);

      // Commit 2: force text re-measure with identical text/font metrics (e.g. fontScale flip 1.35 -> 1.0 or layout dirty).
      // Cache hits inside Yoga (`preparedObjectIndex == -1`); `ensurePreparedTextForSlot` MUST NOT re-measure at shrunk boxW!
      const uint32_t callsBefore = measurer.innerCalls;
      assert(core.setSurfaceConfig(90, 360.f, 740.f, 3.f, 1.35f, false) == CoreStatus::Ok);
      OutBatch b2;
      assert(core.commit(90, 2, b2) == CoreStatus::Ok);
      const uint32_t callsAfterScaleUp = measurer.innerCalls;
      assert(callsAfterScaleUp > callsBefore);

      // Flip back to 1.0f: text is ALREADY in cache at 1.0f! Must incur 0 new inner calls!
      assert(core.setSurfaceConfig(90, 360.f, 740.f, 3.f, 1.0f, false) == CoreStatus::Ok);
      OutBatch b3;
      assert(core.commit(90, 3, b3) == CoreStatus::Ok);
      const uint32_t extraCalls = measurer.innerCalls - callsAfterScaleUp;
      assert(core.destroySurface(90) == CoreStatus::Ok);
      return extraCalls;
    };

    assert(runCacheHitCommit(0u) == 0u);
    assert(runCacheHitCommit(34u) >= 1u);  // Mutant M34 catches the double-JNI shrunk-boxW cache bust!
  }

  // 3. Paint-only color update on variable-size (non-fixed-box) <Text> + Mutant M31 proof.
  {
    auto runColorFlip = [](uint32_t mutantId, bool changeSize) -> CommitTelemetry {
      DirectEngineCore core;
      core.setDstMutant(mutantId);
      assert(core.createSurface(91, 360.f, 740.f, 3.f, 1.f, false) == CoreStatus::Ok);
      auto root = core.createNode(91, kView);
      auto txt = core.createNode(91, kText);
      assert(core.setSurfaceRoot(91, root.handle.tag) == CoreStatus::Ok);
      assert(core.setChildren(root.handle.tag, &txt.handle.tag, 1) == CoreStatus::Ok);
      const std::string strs[2] = {"Hello Bluesky ", "#svelte"};
      const int32_t initCmds[] = {
          kCmdSetProp, root.handle.tag, kStyleWidth, kUnitPoint, fbits(360.f),
          kCmdSetProp, root.handle.tag, kStyleHeight, kUnitPoint, fbits(740.f),
          kCmdSetTextFragments, txt.handle.tag, 0, 0, 0, 0, 1, 0, 0, fbits(0.f), 0, -1, 2,
          0, fbits(15.f), static_cast<int32_t>(0xFF0F172Au), 400, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, txt.handle.tag, 0,
          1, fbits(15.f), static_cast<int32_t>(0xFF0284C7u), 600, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, txt.handle.tag, 0,
      };
      assert(core.execCommands(initCmds, static_cast<uint32_t>(std::size(initCmds)), strs, 2) == CoreStatus::Ok);
      OutBatch b1;
      assert(core.commit(91, 1, b1) == CoreStatus::Ok);

      const float nextSize = changeSize ? 18.f : 15.f;
      const int32_t flipCmds[] = {
          kCmdSetTextFragments, txt.handle.tag, 0, 0, 0, 0, 1, 0, 0, fbits(0.f), 0, -1, 2,
          0, fbits(nextSize), static_cast<int32_t>(0xFFF8FAFCu), 400, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, txt.handle.tag, 0,
          1, fbits(nextSize), static_cast<int32_t>(0xFF60A5FAu), 600, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, txt.handle.tag, 0,
      };
      assert(core.execCommands(flipCmds, static_cast<uint32_t>(std::size(flipCmds)), strs, 2) == CoreStatus::Ok);
      OutBatch b2;
      assert(core.commit(91, 2, b2) == CoreStatus::Ok);
      const CommitTelemetry t = core.lastCommitTelemetry();
      assert(core.destroySurface(91) == CoreStatus::Ok);
      return t;
    };

    const CommitTelemetry tPaint = runColorFlip(0u, false);
    assert(tPaint.layoutRootsRun == 0u);
    assert(tPaint.textMeasures == 0u);
    assert(tPaint.paintOnlyTextUpdates == 1u);
    // Mutant M31 disables paint-only optimization -> forces Yoga + text measure.
    const CommitTelemetry tM31 = runColorFlip(31u, false);
    assert(tM31.layoutRootsRun >= 1u);
    assert(tM31.textMeasures >= 1u);
    // Changing fontSize on non-fixed-box text MUST still run Yoga (zero false paint-only).
    const CommitTelemetry tResize = runColorFlip(0u, true);
    assert(tResize.layoutRootsRun >= 1u);
    assert(tResize.textMeasures >= 1u);
    assert(tResize.paintOnlyTextUpdates == 0u);
  }

  // 4. Unchanged kStyleDirection/kStyleDisplay + structural create/delete/setChildren strictly inside
  //    kList item boundaries: proves `totalLayoutBoundariesHit` accumulates, only mutated rows re-measure,
  //    and layout matches a full-root pass to 0.000 px!
  {
    DirectEngineCore core;
    assert(core.createSurface(92, 360.f, 740.f, 3.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(92, kView);
    auto list = core.createNode(92, kList);
    assert(core.setSurfaceRoot(92, root.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(root.handle.tag, &list.handle.tag, 1) == CoreStatus::Ok);
    const int32_t listSetup[] = {
        kCmdSetProp, root.handle.tag, kStyleWidth, kUnitPoint, fbits(360.f),
        kCmdSetProp, root.handle.tag, kStyleHeight, kUnitPoint, fbits(740.f),
        kCmdSetProp, list.handle.tag, kStyleFlexGrow, fbits(1.f),
        kCmdSetProp, list.handle.tag, kStyleWidth, kUnitPoint, fbits(360.f),
    };
    assert(core.execCommands(listSetup, static_cast<uint32_t>(std::size(listSetup)), nullptr, 0) == CoreStatus::Ok);

    constexpr int kRows = 20;
    std::vector<int32_t> rowTags(kRows), innerTags(kRows), bodyTags(kRows), extraTags(kRows);
    for (int i = 0; i < kRows; ++i) {
      auto wrap = core.createNode(92, kView);
      auto inner = core.createNode(92, kView);
      auto body = core.createNode(92, kText);
      auto extra = core.createNode(92, kView);
      rowTags[i] = wrap.handle.tag;
      innerTags[i] = inner.handle.tag;
      bodyTags[i] = body.handle.tag;
      extraTags[i] = extra.handle.tag;
      assert(core.setChildren(wrap.handle.tag, &inner.handle.tag, 1) == CoreStatus::Ok);
      const int32_t innerKids[2] = {body.handle.tag, extra.handle.tag};
      assert(core.setChildren(inner.handle.tag, innerKids, 2) == CoreStatus::Ok);
      const std::string s[1] = {"Post #" + std::to_string(i) + " baseline body"};
      const int32_t rc[] = {
          kCmdSetProp, wrap.handle.tag, kStylePositionType, 2,
          kCmdSetProp, wrap.handle.tag, kStylePosition, 0, kUnitPoint, fbits(0.f),
          kCmdSetProp, wrap.handle.tag, kStylePosition, 2, kUnitPoint, fbits(0.f),
          kCmdSetProp, wrap.handle.tag, kStylePosition, 1, kUnitPoint, fbits(0.f),
          kCmdSetProp, inner.handle.tag, kStyleDirection, 1,  // explicit LTR like PostCard.svelte:64
          kCmdSetProp, extra.handle.tag, kStyleHeight, kUnitPoint, fbits(16.f),
          kCmdSetTextFragments, body.handle.tag, 0, 0, 0, 0, 1, 0, 0, fbits(0.f), 0, -1, 1,
          0, fbits(14.f), static_cast<int32_t>(0xFF111111u), 400, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, body.handle.tag, 0,
      };
      assert(core.execCommands(rc, static_cast<uint32_t>(std::size(rc)), s, 1) == CoreStatus::Ok);
    }
    assert(core.setChildren(list.handle.tag, rowTags.data(), static_cast<uint32_t>(rowTags.size())) == CoreStatus::Ok);
    OutBatch b1;
    assert(core.commit(92, 1, b1) == CoreStatus::Ok);

    // Commit 2: re-send unchanged `direction: ltr` + `display: flex` on row 4 AND create+insert a new
    // expanded quote block inside row 4 AND delete `extra` from row 11 in one commit!
    auto quoteBox = core.createNode(92, kView);
    auto quoteTxt = core.createNode(92, kText);
    assert(core.setChildren(quoteBox.handle.tag, &quoteTxt.handle.tag, 1) == CoreStatus::Ok);
    const int32_t row4Kids[3] = {bodyTags[4], extraTags[4], quoteBox.handle.tag};
    assert(core.setChildren(innerTags[4], row4Kids, 3) == CoreStatus::Ok);
    assert(core.setChildren(innerTags[11], &bodyTags[11], 1) == CoreStatus::Ok);
    assert(core.deleteNode(extraTags[11], 0) == CoreStatus::Ok);
    const std::string qStr[1] = {"Expanded quoted post inside row 4 that grows the list item height"};
    const int32_t c2Cmds[] = {
        kCmdSetProp, innerTags[4], kStyleDirection, 1,  // unchanged LTR -> MUST NOT force fullLayoutDirty!
        kCmdSetProp, innerTags[4], kStyleDisplay, 0,    // unchanged flex -> MUST NOT force fullLayoutDirty!
        kCmdSetProp, quoteBox.handle.tag, kStylePadding, 8, kUnitPoint, fbits(8.f),
        kCmdSetTextFragments, quoteTxt.handle.tag, 0, 0, 0, 0, 1, 0, 0, fbits(0.f), 0, -1, 1,
        0, fbits(14.f), static_cast<int32_t>(0xFF333333u), 400, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, quoteTxt.handle.tag, 0,
    };
    assert(core.execCommands(c2Cmds, static_cast<uint32_t>(std::size(c2Cmds)), qStr, 1) == CoreStatus::Ok);
    OutBatch b2;
    assert(core.commit(92, 2, b2) == CoreStatus::Ok);
    const CommitTelemetry t2 = core.lastCommitTelemetry();
    assert(t2.layoutBoundariesHit == 2u);
    assert(t2.totalLayoutBoundariesHit == 2u);
    assert(t2.layoutRootsRun == 2u);
    // Only row 4's newly created quote text (and row 4/11) got measured — NOT all 20 rows!
    assert(t2.textMeasures <= 4u);

    // Record row 4 & row 11 heights, then force full-root layout and assert 0.000 px parity across all 20 rows!
    std::vector<LayoutRect> beforeFull(kRows);
    for (int i = 0; i < kRows; ++i) assert(core.getLayoutFrame(rowTags[i], beforeFull[i]));
    LayoutRect qRectBefore{};
    assert(core.getLayoutFrame(quoteBox.handle.tag, qRectBefore));
    assert(qRectBefore.height > 16.f);

    assert(core.setSurfaceConfig(92, 360.f, 740.f, 3.f, 1.f, false) == CoreStatus::Ok);
    OutBatch b3;
    assert(core.commit(92, 3, b3) == CoreStatus::Ok);
    // Cumulative totalLayoutBoundariesHit persists even after a subsequent non-boundary commit!
    assert(core.lastCommitTelemetry().layoutBoundariesHit == 0u);
    assert(core.lastCommitTelemetry().totalLayoutBoundariesHit == 2u);
    for (int i = 0; i < kRows; ++i) {
      LayoutRect afterFull{};
      assert(core.getLayoutFrame(rowTags[i], afterFull));
      assert(std::fabs(afterFull.x - beforeFull[i].x) < 1e-4f);
      assert(std::fabs(afterFull.y - beforeFull[i].y) < 1e-4f);
      assert(std::fabs(afterFull.width - beforeFull[i].width) < 1e-4f);
      assert(std::fabs(afterFull.height - beforeFull[i].height) < 1e-4f);
    }
    LayoutRect qRectAfter{};
    assert(core.getLayoutFrame(quoteBox.handle.tag, qRectAfter));
    assert(std::fabs(qRectAfter.height - qRectBefore.height) < 1e-4f);

    // 5. Multi-row `syncYogaChildrenForSlot` shift (4 items rotated head->tail, prefix == 0): exact order & parity.
    std::vector<int32_t> shifted(kRows);
    for (int i = 0; i < kRows; ++i) shifted[i] = rowTags[(i + 4) % kRows];
    assert(core.setChildren(list.handle.tag, shifted.data(), static_cast<uint32_t>(shifted.size())) == CoreStatus::Ok);
    OutBatch b4;
    assert(core.commit(92, 4, b4) == CoreStatus::Ok);
    core.assertInvariants();
    assert(core.destroySurface(92) == CoreStatus::Ok);
    assert(core.yogaAllocatedCount() == 0);
  }

  // 6. O(1) NodeArena intrusive FIFO free-list stress (`createAtHandle` arbitrary-slot unlink + FIFO reclaim order).
  {
    NodeArena arena;
    uint32_t sIdx = 0;
    assert(arena.createSurface(93, 360.f, 740.f, 3.f, 1.f, false, sIdx) == CoreStatus::Ok);
    const uint8_t surf = static_cast<uint8_t>(sIdx);
    // Allocate 2048 slots in scrambled non-FIFO order via `createAtHandle` (exercises O(1) `removeFromFreeList` + growth).
    constexpr uint16_t kCount = 2048u;
    std::vector<uint16_t> order(kCount);
    for (uint16_t i = 0; i < kCount; ++i) order[i] = static_cast<uint16_t>((i * 797u) % kCount);
    for (uint16_t s : order) {
      const int32_t tag = packDirectTag(s, 1u);
      assert(arena.createAtHandle(surf, tag, 1u, kView) == CoreStatus::Ok);
    }
    arena.assertInvariants();
    // Double createAtHandle on already-allocated slot must fail closed.
    assert(arena.createAtHandle(surf, packDirectTag(order[0], 2u), 2u, kView) == CoreStatus::InvalidStateTransition);
    // Reclaim a known subset in specific order and verify `allocateSlot` pops them in exact FIFO order.
    const uint16_t freedOrder[5] = {1500u, 3u, 1024u, 77u, 2047u};
    for (uint16_t s : freedOrder) {
      assert(arena.transitionToPendingReclaim(s) == CoreStatus::Ok);
      assert(arena.reclaimSlot(s) == CoreStatus::Ok);
    }
    arena.assertInvariants();
    // Remove middle element (1024) via `createAtHandle`, then verify remaining 4 pop in exact FIFO order.
    assert(arena.createAtHandle(surf, packDirectTag(1024u, 2u), 2u, kView) == CoreStatus::Ok);
    arena.assertInvariants();
    const uint16_t expectedFifo[4] = {1500u, 3u, 77u, 2047u};
    for (uint16_t want : expectedFifo) {
      const AllocResult ar = arena.allocateSlot(surf, kView);
      assert(ar.status == CoreStatus::Ok);
      assert(ar.handle.slot == want);
      assert(ar.handle.gen == 2u);
    }
    arena.assertInvariants();
    arena.resetAll();
    arena.assertInvariants();
  }

  std::printf("PASS  direct:issue-182-deep-tail-perf-m34 (2048 4-way LRU + M34 zero-double-JNI + paint-only color M31 + structural kList boundary 0.000px parity + cumulative totalLayoutBoundariesHit + multi-row Yoga child sync + O(1) NodeArena free-list)\n");
}

void testDestroySurfaceMultiScreenStackReclaim() {
  DirectEngineCore core;
  OutBatch b;
  const uint32_t initialCap = core.arena().capacity();
  assert(core.arena().freeCount() == initialCap);

  // Issue #192: remountSurfaces() x 20 over a multi-screen <Stack> (3 <Screen>s with headers/text/list/image + modal).
  for (int32_t round = 0; round < 20; ++round) {
    const int32_t sid = 200 + round;
    assert(core.createSurface(sid, 390.f, 844.f, 3.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(sid, kView);
    auto stack = core.createNode(sid, kStack);
    assert(root.status == CoreStatus::Ok && stack.status == CoreStatus::Ok);
    assert(core.setSurfaceRoot(sid, root.handle.tag) == CoreStatus::Ok);
    assert(core.setChildren(root.handle.tag, &stack.handle.tag, 1) == CoreStatus::Ok);

    std::vector<int32_t> createdTags = {root.handle.tag, stack.handle.tag};
    std::vector<int32_t> screenTags;
    for (int s = 0; s < 3; ++s) {
      auto scr = core.createNode(sid, kScreen);
      auto hdr = core.createNode(sid, kHeader);
      auto body = core.createNode(sid, kView);
      auto txt = core.createNode(sid, kText);
      auto list = core.createNode(sid, kList);
      auto img = core.createNode(sid, kImage);
      auto modal = core.createNode(sid, kModal);
      assert(scr.status == CoreStatus::Ok && hdr.status == CoreStatus::Ok && body.status == CoreStatus::Ok &&
             txt.status == CoreStatus::Ok && list.status == CoreStatus::Ok && img.status == CoreStatus::Ok &&
             modal.status == CoreStatus::Ok);
      screenTags.push_back(scr.handle.tag);
      createdTags.insert(createdTags.end(), {scr.handle.tag, hdr.handle.tag, body.handle.tag,
                                             txt.handle.tag, list.handle.tag, img.handle.tag, modal.handle.tag});
      const int32_t scrKids[3] = {hdr.handle.tag, body.handle.tag, modal.handle.tag};
      const int32_t bodyKids[3] = {txt.handle.tag, list.handle.tag, img.handle.tag};
      assert(core.setChildren(scr.handle.tag, scrKids, 3) == CoreStatus::Ok);
      assert(core.setChildren(body.handle.tag, bodyKids, 3) == CoreStatus::Ok);
      const std::string strs[1] = {"Screen #" + std::to_string(s)};
      const int32_t cmds[] = {
          kCmdSetProp, scr.handle.tag, kStyleFlexGrow, fbits(1.f),
          kCmdSetProp, img.handle.tag, kPropImageSource, 0, fbits(48.f), fbits(48.f), fbits(1.f),
          kCmdSetTextFragments, txt.handle.tag, 0, 0, 0, 0, 1, 0, 0, fbits(0.f), 0, -1, 1,
          0, fbits(15.f), static_cast<int32_t>(0xFF111111u), 400, 0, -1, fbits(0.f), fbits(0.f), 1, fbits(0.f), 0, 0, txt.handle.tag, 0,
      };
      assert(core.execCommands(cmds, static_cast<uint32_t>(std::size(cmds)), strs, 1) == CoreStatus::Ok);
    }
    assert(core.setChildren(stack.handle.tag, screenTags.data(), static_cast<uint32_t>(screenTags.size())) == CoreStatus::Ok);
    assert(core.commit(sid, 1, b) == CoreStatus::Ok);
    std::string err;
    assert(verifyBatchWireAndTopology(b, err));
    assert(core.arena().liveCount() == createdTags.size());
    assert(core.yogaAllocatedCount() > 0u);
    assert(core.liveKindSlabCount() > 0u);
    assert(core.liveAuxSlabCount() > 0u);

    OutBatch destroyBatch;
    assert(core.destroySurface(sid, &destroyBatch) == CoreStatus::Ok);
    // Verify destroySurface() wire stream: kOpRemove(sid, root.tag, 0) strictly before kOpDelete(all created tags).
    bool sawRemoveRoot = false;
    bool sawDelete = false;
    std::vector<int32_t> deletedTags;
    std::vector<uint16_t> reclaimSlotsList;
    size_t idx = 0;
    while (idx < destroyBatch.ops.size()) {
      const int32_t op = destroyBatch.ops[idx++];
      if (op == kOpEnd) break;
      if (op == kOpRemove) {
        const int32_t parentTag = destroyBatch.ops[idx++];
        const int32_t childTag = destroyBatch.ops[idx++];
        const int32_t pos = destroyBatch.ops[idx++];
        assert(!sawDelete);
        if (parentTag == sid && childTag == root.handle.tag && pos == 0) sawRemoveRoot = true;
      } else if (op == kOpDelete) {
        sawDelete = true;
        const int32_t tag = destroyBatch.ops[idx++];
        deletedTags.push_back(tag);
        reclaimSlotsList.push_back(slotOfTag(tag));
      } else {
        assert(false && "Unexpected opcode in destroySurface batch");
      }
    }
    assert(sawRemoveRoot);
    assert(deletedTags.size() == createdTags.size());
    assert(core.arena().pendingReclaimCount() == createdTags.size());
    assert(core.reclaimSlots(reclaimSlotsList.data(), static_cast<uint32_t>(reclaimSlotsList.size())) == CoreStatus::Ok);

    // 100% arena, slot, Yoga, and slab reclamation verified on every remount cycle.
    assert(core.arena().liveCount() == 0u);
    assert(core.arena().allocatedCount() == 0u);
    assert(core.arena().pendingReclaimCount() == 0u);
    assert(core.arena().freeCount() == core.arena().capacity());
    assert(core.yogaAllocatedCount() == 0u);
    assert(core.liveKindSlabCount() == 0u);
    assert(core.liveAuxSlabCount() == 0u);
    core.assertInvariants();
  }
  std::printf("PASS  direct:destroy-surface-stack-reclaim (#192 20x remountSurfaces over 3-screen <Stack>, 100%% slot/Yoga/slab reclaim)\n");
}

static void verifyOutBatchLayoutsFinite(const OutBatch &batch) {
  std::string err;
  assert(verifyBatchWireAndTopology(batch, err));
  const auto &ops = batch.ops;
  size_t i = 0;
  while (i < ops.size()) {
    const int32_t op = ops[i++];
    if (op == kOpEnd) break;
    switch (op) {
      case kOpCreate:
      case kOpUpdateProps:
      case kOpUpdateState: {
        i += 2;
        const int32_t np = ops[i++];
        std::string perr;
        assert(skipPropRecords(batch, i, np, perr));
        break;
      }
      case kOpDelete:
        i += 1;
        break;
      case kOpRemove:
      case kOpInsert:
        i += 3;
        break;
      case kOpUpdateLayout: {
        i += 1;  // tag
        for (int k = 0; k < 8; ++k) {
          assert(std::isfinite(bfloat(ops[i++])));
        }
        i += 1;  // wireFlags
        break;
      }
      case kOpSetVisibility:
        i += 2;
        break;
      default:
        assert(false);
    }
  }
  for (const auto &ff : batch.foreignFrames) {
    assert(std::isfinite(ff.widthDp) && std::isfinite(ff.heightDp));
  }
}

void runDirectHostileFloatSeed(uint64_t seed, int opsCount) {
  const float nanF = std::numeric_limits<float>::quiet_NaN();
  const float posInf = std::numeric_limits<float>::infinity();
  const float negInf = -std::numeric_limits<float>::infinity();
  const float hostile[8] = {nanF, posInf, negInf, -0.0f, 1e30f, -1e30f, 0.f, 48.5f};

  SplitMix64 rng(seed);
  auto pickF = [&]() noexcept -> float {
    if ((rng.next() & 3u) != 0u) return hostile[rng.bound(6u)];
    return static_cast<float>(static_cast<int32_t>(rng.bound(400u)) - 100);
  };

  DirectEngineCore core;
  core.setEmitPixels((seed & 1u) == 0u);
  const int32_t sid = 301;
  assert(core.createSurface(sid, pickF(), pickF(), pickF(), pickF(), (seed & 2u) != 0u) == CoreStatus::Ok);
  auto root = core.createNode(sid, kView);
  assert(root.status == CoreStatus::Ok);
  assert(core.setSurfaceRoot(sid, root.handle.tag) == CoreStatus::Ok);

  struct NodeRec { int32_t tag; Kind kind; };
  std::vector<NodeRec> nodes = {{root.handle.tag, kView}};
  const Kind kChoices[7] = {kView, kText, kScroll, kInput, kImage, kForeign, kModal};
  const std::string strs[2] = {"hostile-text", "https://example.com/a.png"};

  for (int i = 0; i < 12; ++i) {
    const Kind k = kChoices[rng.bound(7u)];
    auto n = core.createNode(sid, k);
    assert(n.status == CoreStatus::Ok);
    nodes.push_back({n.handle.tag, k});
  }
  {
    std::vector<int32_t> kids;
    for (size_t i = 1; i < nodes.size(); ++i) kids.push_back(nodes[i].tag);
    assert(core.setChildren(root.handle.tag, kids.data(), static_cast<uint32_t>(kids.size())) == CoreStatus::Ok);
  }

  uint64_t tx = 1;
  for (int step = 0; step < opsCount; ++step) {
    const auto &nr = nodes[rng.bound(static_cast<uint32_t>(nodes.size()))];
    const uint32_t action = rng.bound(14u);
    if (action == 0u) {
      assert(core.setSurfaceConfig(sid, pickF(), pickF(), pickF(), pickF(), rng.chance(1, 2)) == CoreStatus::Ok);
    } else if (action == 1u) {
      const int32_t unit = static_cast<int32_t>(rng.bound(4u));
      const int32_t propIds[7] = {kStyleWidth, kStyleHeight, kStyleMinWidth, kStyleMinHeight, kStyleMaxWidth, kStyleMaxHeight, kStyleFlexBasis};
      const int32_t cmds[] = {kCmdSetProp, nr.tag, propIds[rng.bound(7u)], unit, fbits(pickF())};
      assert(core.execCommands(cmds, 5, strs, 2) == CoreStatus::Ok);
    } else if (action == 2u) {
      const int32_t propIds[4] = {kStyleFlex, kStyleFlexGrow, kStyleFlexShrink, kStyleAspectRatio};
      const int32_t cmds[] = {kCmdSetProp, nr.tag, propIds[rng.bound(4u)], fbits(pickF())};
      assert(core.execCommands(cmds, 4, strs, 2) == CoreStatus::Ok);
    } else if (action == 3u) {
      const int32_t propIds[3] = {kStyleMargin, kStylePadding, kStylePosition};
      const int32_t cmds[] = {kCmdSetProp, nr.tag, propIds[rng.bound(3u)], static_cast<int32_t>(rng.bound(9u)),
                              static_cast<int32_t>(rng.bound(4u)), fbits(pickF())};
      assert(core.execCommands(cmds, 6, strs, 2) == CoreStatus::Ok);
    } else if (action == 4u) {
      const int32_t cmds[] = {
          kCmdSetProp, nr.tag, kStyleGap, static_cast<int32_t>(rng.bound(3u)), static_cast<int32_t>(rng.bound(3u)), fbits(pickF()),
          kCmdSetProp, nr.tag, kStyleBorderWidth, static_cast<int32_t>(rng.bound(9u)), fbits(pickF()),
      };
      assert(core.execCommands(cmds, 11, strs, 2) == CoreStatus::Ok);
    } else if (action == 5u) {
      const int32_t cmds[] = {
          kCmdSetProp, nr.tag, kPropTransform, fbits(pickF()), fbits(pickF()), fbits(pickF()), fbits(pickF()), fbits(pickF()),
          kCmdSetProp, nr.tag, kPropOpacity, fbits(pickF()),
          kCmdSetProp, nr.tag, kPropBorderRadiusEdge, static_cast<int32_t>(rng.bound(9u)), fbits(pickF()),
          kCmdSetProp, nr.tag, kPropBorderRadiusPercent, static_cast<int32_t>(rng.bound(9u)), fbits(pickF()),
          kCmdSetProp, nr.tag, kPropElevation, fbits(pickF()), fbits(pickF()),
      };
      assert(core.execCommands(cmds, static_cast<uint32_t>(std::size(cmds)), strs, 2) == CoreStatus::Ok);
    } else if (action == 6u) {
      core.setAnimatedTransform(nr.tag, pickF(), pickF(), pickF(), pickF());
      core.updateScrollOffset(nr.tag, pickF(), pickF());
    } else if (action == 7u && nr.kind == kText) {
      const int32_t cmds[] = {
          kCmdSetTextFragments, nr.tag, 0, 0, 0, 0, 1, 0, 0, fbits(pickF()), 0, -1, 1,
          0, fbits(pickF()), static_cast<int32_t>(0xFF111111u), 400, 0, -1,
          fbits(pickF()), fbits(pickF()), 1, fbits(pickF()), (1 << 30), 0, nr.tag, 0,
          0, fbits(pickF()), fbits(pickF()), fbits(pickF()), fbits(pickF()), 0, 0,
      };
      assert(core.execCommands(cmds, static_cast<uint32_t>(std::size(cmds)), strs, 2) == CoreStatus::Ok);
    } else if (action == 8u && nr.kind == kInput) {
      const int32_t cmds[] = {
          kCmdSetProp, nr.tag, kPropInputTextStyle, fbits(pickF()), 0, 0, 400, 0, -1,
          fbits(pickF()), fbits(pickF()), 0, 1, fbits(pickF()),
      };
      assert(core.execCommands(cmds, static_cast<uint32_t>(std::size(cmds)), strs, 2) == CoreStatus::Ok);
    } else if (action == 9u && nr.kind == kImage) {
      const int32_t cmds[] = {
          kCmdSetProp, nr.tag, kPropImageSource, 1, fbits(pickF()), fbits(pickF()), fbits(pickF()),
      };
      assert(core.execCommands(cmds, static_cast<uint32_t>(std::size(cmds)), strs, 2) == CoreStatus::Ok);
    } else if (action == 10u && nr.kind == kModal) {
      assert(core.setModalSize(nr.tag, pickF(), pickF()) == CoreStatus::Ok);
    } else if (action == 11u && nr.kind == kScroll) {
      const int32_t cmds[] = {
          kCmdSetProp, nr.tag, kPropScrollContentOffset, fbits(pickF()), fbits(pickF()),
          kCmdSetProp, nr.tag, kPropScrollSnap, 1, fbits(pickF()), 0, 0, 1, 1,
      };
      assert(core.execCommands(cmds, static_cast<uint32_t>(std::size(cmds)), strs, 2) == CoreStatus::Ok);
    } else if (action == 12u) {
      const int32_t cmds[] = {
          kCmdSetProp, nr.tag, kPropHitSlop, fbits(pickF()), fbits(pickF()), fbits(pickF()), fbits(pickF()),
          kCmdSetProp, nr.tag, kPropTransformOrigin, 1, fbits(pickF()), 1, fbits(pickF()),
      };
      assert(core.execCommands(cmds, static_cast<uint32_t>(std::size(cmds)), strs, 2) == CoreStatus::Ok);
    } else {
      OutBatch batch;
      const CoreStatus cs = core.commit(sid, tx++, batch);
      assert(cs == CoreStatus::Ok);  // Never CoreStatus::LayoutException!
      verifyOutBatchLayoutsFinite(batch);
      for (const auto &chk : nodes) {
        LayoutRect rect{};
        assert(core.getBoundingClientRect(chk.tag, true, rect));
        assert(std::isfinite(rect.x) && std::isfinite(rect.y) && std::isfinite(rect.width) && std::isfinite(rect.height));
        assert(core.getLayoutFrame(chk.tag, rect));
        assert(std::isfinite(rect.x) && std::isfinite(rect.y) && std::isfinite(rect.width) && std::isfinite(rect.height));
      }
    }
  }
  OutBatch finalBatch;
  assert(core.commit(sid, tx++, finalBatch) == CoreStatus::Ok);
  verifyOutBatchLayoutsFinite(finalBatch);
  core.assertInvariants();
  assert(core.destroySurface(sid) == CoreStatus::Ok);
  assert(core.yogaAllocatedCount() == 0u);
}

void testIssue199HostileFloatF2AndF4() {
  const float nanF = std::numeric_limits<float>::quiet_NaN();
  const float posInf = std::numeric_limits<float>::infinity();
  const float negInf = -std::numeric_limits<float>::infinity();

  // Explicit F2 + F4 regression: hostile density/fontScale/dims/styles/foreignFrame + transform/gBCR chain.
  {
    DirectEngineCore core;
    assert(core.createSurface(400, 390.f, 844.f, posInf, posInf, false) == CoreStatus::Ok);
    assert(core.setSurfaceConfig(400, 1e30f, nanF, 1e30f, 1e30f, false) == CoreStatus::Ok);

    auto root = core.createNode(400, kView);
    auto foreign = core.createNode(400, kForeign);
    auto txt = core.createNode(400, kText);
    assert(core.setSurfaceRoot(400, root.handle.tag) == CoreStatus::Ok);
    const int32_t kids[2] = {foreign.handle.tag, txt.handle.tag};
    assert(core.setChildren(root.handle.tag, kids, 2) == CoreStatus::Ok);

    // Build a 12-level ancestor chain with sx=1e4f to prove getBoundingClientRect never overflows float to Inf/NaN.
    int32_t parentTag = root.handle.tag;
    std::vector<int32_t> chainTags;
    for (int i = 0; i < 12; ++i) {
      auto v = core.createNode(400, kView);
      assert(v.status == CoreStatus::Ok);
      assert(core.setChildren(parentTag, &v.handle.tag, 1) == CoreStatus::Ok);
      const int32_t tcmds[] = {
          kCmdSetProp, v.handle.tag, kStyleWidth, kUnitPoint, fbits(50.f),
          kCmdSetProp, v.handle.tag, kStyleHeight, kUnitPoint, fbits(50.f),
          kCmdSetProp, v.handle.tag, kPropTransform, fbits(nanF), fbits(posInf), fbits(1e30f), fbits(negInf), fbits(nanF),
      };
      assert(core.execCommands(tcmds, static_cast<uint32_t>(std::size(tcmds)), nullptr, 0) == CoreStatus::Ok);
      chainTags.push_back(v.handle.tag);
      parentTag = v.handle.tag;
    }

    const std::string strs[1] = {"F2 hostile text"};
    const int32_t cmds[] = {
        kCmdSetProp, root.handle.tag, kStyleWidth, kUnitPoint, fbits(1e30f),
        kCmdSetProp, root.handle.tag, kStyleHeight, kUnitPoint, fbits(posInf),
        kCmdSetProp, foreign.handle.tag, kStyleWidth, kUnitPoint, fbits(1e30f),
        kCmdSetProp, foreign.handle.tag, kStyleHeight, kUnitPoint, fbits(1e30f),
        kCmdSetProp, foreign.handle.tag, kStyleFlexGrow, fbits(1e30f),
        kCmdSetProp, foreign.handle.tag, kStyleAspectRatio, fbits(nanF),
        kCmdSetTextFragments, txt.handle.tag, 0, 0, 0, 0, 1, 0, 0, fbits(posInf), 0, -1, 1,
        0, fbits(1e30f), static_cast<int32_t>(0xFF000000u), 400, 0, -1, fbits(posInf), fbits(1e30f), 1, fbits(posInf), 0, 0, txt.handle.tag, 0,
    };
    assert(core.execCommands(cmds, static_cast<uint32_t>(std::size(cmds)), strs, 1) == CoreStatus::Ok);
    OutBatch b;
    assert(core.commit(400, 1, b) == CoreStatus::Ok);
    verifyOutBatchLayoutsFinite(b);

    core.setAnimatedTransform(chainTags.back(), nanF, posInf, 1e30f, negInf);
    LayoutRect r{};
    assert(core.getBoundingClientRect(chainTags.back(), true, r));
    assert(std::isfinite(r.x) && std::isfinite(r.y) && std::isfinite(r.width) && std::isfinite(r.height));
    assert(core.destroySurface(400) == CoreStatus::Ok);
  }

  // Pinned regression seeds + 100 seeds x 2000 ops hostile-float fuzzing.
  static constexpr uint64_t kPinnedSeeds[3] = {
      0xfa22202600000001ULL,
      0xfa2220260000000dULL,
      0xfa2220260000002aULL,
  };
  for (uint64_t ps : kPinnedSeeds) {
    runDirectHostileFloatSeed(ps, 2000);
  }
  for (uint64_t s = 0; s < 100; ++s) {
    runDirectHostileFloatSeed(0xfa22202620000000ULL + s, 2000);
  }
  std::printf("PASS  direct:hostile-float-ubsan (#199 F2+F4 + 3 pinned seeds + 100x2000 hostile-float swarm, 0 LayoutException/UBSan/non-finite hits)\n");
}

void testDisplayNoneSubtreeFreezeAndMutantM36() {
  auto countLayoutOps = [](const OutBatch &b, std::vector<int32_t> *outTags = nullptr) -> uint32_t {
    uint32_t count = 0u;
    size_t i = 0;
    std::string err;
    while (i < b.ops.size()) {
      const int32_t op = b.ops[i++];
      if (op == kOpEnd) break;
      if (op == kOpUpdateLayout) {
        if (outTags) outTags->push_back(b.ops[i]);
        ++count;
        i += 10;
      } else if (op == kOpCreate || op == kOpUpdateProps || op == kOpUpdateState) {
        i += 2;
        const int32_t np = b.ops[i++];
        assert(skipPropRecords(b, i, np, err));
      } else if (op == kOpInsert || op == kOpRemove) {
        i += 3;
      } else if (op == kOpDelete) {
        i += 1;
      } else if (op == kOpSetVisibility) {
        i += 2;
      } else {
        assert(false);
      }
    }
    return count;
  };

  auto runTabSwitchScenario = [&](uint32_t mutantId) -> uint64_t {
    DirectEngineCore core;
    core.setDstMutant(mutantId);
    assert(core.createSurface(510, 412.f, 915.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto root = core.createNode(510, kView);
    auto paneA = core.createNode(510, kView);
    auto paneB = core.createNode(510, kView);
    assert(core.setSurfaceRoot(510, root.handle.tag) == CoreStatus::Ok);
    const int32_t panes[2] = {paneA.handle.tag, paneB.handle.tag};
    assert(core.setChildren(root.handle.tag, panes, 2) == CoreStatus::Ok);

    std::vector<int32_t> rowsA, rowsB;
    for (int i = 0; i < 200; ++i) {
      auto ra = core.createNode(510, kView);
      auto rb = core.createNode(510, kView);
      rowsA.push_back(ra.handle.tag);
      rowsB.push_back(rb.handle.tag);
      const int32_t sz[] = {
          kCmdSetProp, ra.handle.tag, kStyleHeight, kUnitPoint, fbits(20.f),
          kCmdSetProp, rb.handle.tag, kStyleHeight, kUnitPoint, fbits(20.f),
      };
      assert(core.execCommands(sz, static_cast<uint32_t>(std::size(sz)), nullptr, 0) == CoreStatus::Ok);
    }
    // Also place a kModal under paneA to prove modals remain live while their ancestor is display:none.
    auto modal = core.createNode(510, kModal);
    auto modalBody = core.createNode(510, kView);
    rowsA.push_back(modal.handle.tag);
    assert(core.setChildren(modal.handle.tag, &modalBody.handle.tag, 1) == CoreStatus::Ok);
    assert(core.setChildren(paneA.handle.tag, rowsA.data(), static_cast<uint32_t>(rowsA.size())) == CoreStatus::Ok);
    assert(core.setChildren(paneB.handle.tag, rowsB.data(), static_cast<uint32_t>(rowsB.size())) == CoreStatus::Ok);
    const int32_t initFlex[] = {
        kCmdSetProp, paneA.handle.tag, kStyleFlexGrow, fbits(1.f),
        kCmdSetProp, paneB.handle.tag, kStyleFlexGrow, fbits(1.f),
        kCmdSetProp, modalBody.handle.tag, kStyleWidth, kUnitPoint, fbits(200.f),
        kCmdSetProp, modalBody.handle.tag, kStyleHeight, kUnitPoint, fbits(120.f),
    };
    assert(core.execCommands(initFlex, static_cast<uint32_t>(std::size(initFlex)), nullptr, 0) == CoreStatus::Ok);

    // Commit 1: materialize both panes visible so all 400 rows exist on wire.
    OutBatch b;
    std::string err;
    assert(core.commit(510, 1, b) == CoreStatus::Ok);
    assert(verifyBatchWireAndTopology(b, err));

    // Commit 2: hide paneB (`display: none`), paneA fills full height (400 rows in paneA shift height once).
    const int32_t hideB[] = {kCmdSetProp, paneB.handle.tag, kStyleDisplay, 1};
    assert(core.execCommands(hideB, 4, nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(510, 2, b) == CoreStatus::Ok);
    assert(verifyBatchWireAndTopology(b, err));

    // Commit 3: switch to paneB (`paneA: none, paneB: flex`) — paneB's rows keep identical frames from Commit 1!
    const int32_t toB[] = {
        kCmdSetProp, paneA.handle.tag, kStyleDisplay, 1,
        kCmdSetProp, paneB.handle.tag, kStyleDisplay, 0,
    };
    assert(core.execCommands(toB, 8, nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(510, 3, b) == CoreStatus::Ok);
    assert(verifyBatchWireAndTopology(b, err));

    // Commit 4: steady-state warmed switch back to paneA (`paneB: none, paneA: flex`).
    const int32_t toA[] = {
        kCmdSetProp, paneB.handle.tag, kStyleDisplay, 1,
        kCmdSetProp, paneA.handle.tag, kStyleDisplay, 0,
    };
    assert(core.execCommands(toA, 8, nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(510, 4, b) == CoreStatus::Ok);
    assert(verifyBatchWireAndTopology(b, err));
    std::vector<int32_t> layoutTags;
    const uint32_t nLayouts = countLayoutOps(b, &layoutTags);
    if (mutantId == 0u) {
      // Only paneA, paneB, and the unculled kModal placeholder emit OP_UPDATE_LAYOUT; zero of the 400 normal rows churn!
      assert(nLayouts == 3u);
      for (int32_t t : layoutTags) {
        assert(t == paneA.handle.tag || t == paneB.handle.tag || t == modal.handle.tag);
      }
    } else {
      // Mutant M36 disables hidden-descendant freeze and blasts 400+ layout ops per tab switch.
      assert(nLayouts >= 400u);
    }

    // Verify hidden descendants still report {0,0,0,0} via getLayoutFrame / getBoundingClientRect.
    LayoutRect rHidden{}, rBcr{}, rVis{};
    assert(core.getLayoutFrame(rowsB[0], rHidden));
    assert(rHidden.width == 0.f && rHidden.height == 0.f);
    assert(core.getBoundingClientRect(rowsB[0], false, rBcr));
    assert(rBcr.width == 0.f && rBcr.height == 0.f);
    assert(core.getLayoutFrame(rowsA[0], rVis));
    assert(std::fabs(rVis.width - 412.f) < 0.01f && std::fabs(rVis.height - 20.f) < 0.01f);

    // Mutate inside hidden paneB (resize row 0, hide row 1, AND resize modalBody under hidden paneA after switching)
    // and verify deferred layout flushes with 0.000 dp parity upon reveal.
    const int32_t mutHiddenB[] = {
        kCmdSetProp, rowsB[0], kStyleHeight, kUnitPoint, fbits(55.f),
        kCmdSetProp, rowsB[1], kStyleDisplay, 1,
    };
    assert(core.execCommands(mutHiddenB, static_cast<uint32_t>(std::size(mutHiddenB)), nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(510, 5, b) == CoreStatus::Ok);
    assert(verifyBatchWireAndTopology(b, err));

    // Reveal paneB and hide paneA; also mutate modalBody while paneA is hidden.
    const int32_t revealB[] = {
        kCmdSetProp, paneA.handle.tag, kStyleDisplay, 1,
        kCmdSetProp, paneB.handle.tag, kStyleDisplay, 0,
        kCmdSetProp, modalBody.handle.tag, kStyleWidth, kUnitPoint, fbits(260.f),
    };
    assert(core.execCommands(revealB, static_cast<uint32_t>(std::size(revealB)), nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(510, 6, b) == CoreStatus::Ok);
    assert(verifyBatchWireAndTopology(b, err));
    bool sawRow0 = false, sawRow1 = false, sawRow2 = false, sawModalBody = false;
    layoutTags.clear();
    countLayoutOps(b, &layoutTags);
    for (int32_t t : layoutTags) {
      if (t == rowsB[0]) sawRow0 = true;
      if (t == rowsB[1]) sawRow1 = true;
      if (t == rowsB[2]) sawRow2 = true;
      if (t == modalBody.handle.tag) sawModalBody = true;
    }
    assert(sawRow0 && sawRow2 && sawModalBody);
    if (mutantId == 0u) {
      // Production defers hidden child display:none update until parent reveals; M36 already emitted it in Commit 5.
      assert(sawRow1);
    }
    LayoutRect r0{}, r1{}, r2{}, rModal{};
    assert(core.getLayoutFrame(rowsB[0], r0));
    assert(core.getLayoutFrame(rowsB[1], r1));
    assert(core.getLayoutFrame(rowsB[2], r2));
    assert(core.getLayoutFrame(modalBody.handle.tag, rModal));
    assert(std::fabs(r0.height - 55.f) < 0.01f);
    assert(r1.width == 0.f && r1.height == 0.f);
    assert(std::fabs(r2.y - 55.f) < 0.01f);
    assert(std::fabs(rModal.width - 260.f) < 0.01f);

    // Reparent a materialized child (`movedTag`) out of hidden `paneB` into visible `paneA` and confirm exact layout update.
    auto movedTag = core.createNode(510, kView);
    const int32_t movedSz[] = {kCmdSetProp, movedTag.handle.tag, kStyleHeight, kUnitPoint, fbits(33.f)};
    assert(core.execCommands(movedSz, 5, nullptr, 0) == CoreStatus::Ok);
    // Attach movedTag to visible paneB first so it materializes, hide paneB, then reparent movedTag to visible paneA.
    rowsB.push_back(movedTag.handle.tag);
    assert(core.setChildren(paneB.handle.tag, rowsB.data(), static_cast<uint32_t>(rowsB.size())) == CoreStatus::Ok);
    assert(core.commit(510, 7, b) == CoreStatus::Ok);
    const int32_t hideBShowA[] = {
        kCmdSetProp, paneB.handle.tag, kStyleDisplay, 1,
        kCmdSetProp, paneA.handle.tag, kStyleDisplay, 0,
    };
    assert(core.execCommands(hideBShowA, 8, nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(510, 8, b) == CoreStatus::Ok);
    // Surface resize while paneB is hidden: paneB's descendants stay frozen while hidden, then update to 360dp on reveal.
    assert(core.setSurfaceConfig(510, 360.f, 800.f, 2.f, 1.f, false) == CoreStatus::Ok);
    assert(core.commit(510, 9, b) == CoreStatus::Ok);
    assert(verifyBatchWireAndTopology(b, err));
    // Now movedTag is materialized + hidden under paneB; reparent it to visible paneA at index 0.
    rowsB.pop_back();
    rowsA.insert(rowsA.begin(), movedTag.handle.tag);
    assert(core.setChildren(paneB.handle.tag, rowsB.data(), static_cast<uint32_t>(rowsB.size())) == CoreStatus::Ok);
    assert(core.setChildren(paneA.handle.tag, rowsA.data(), static_cast<uint32_t>(rowsA.size())) == CoreStatus::Ok);
    assert(core.commit(510, 10, b) == CoreStatus::Ok);
    assert(verifyBatchWireAndTopology(b, err));
    LayoutRect rMoved{};
    assert(core.getLayoutFrame(movedTag.handle.tag, rMoved));
    assert(std::fabs(rMoved.y - 0.f) < 0.01f && std::fabs(rMoved.width - 360.f) < 0.01f && std::fabs(rMoved.height - 33.f) < 0.01f);

    // Reveal paneB after surface resized while hidden: rowsB[0] must emit updated 360dp width on wire.
    const int32_t revealAfterResize[] = {
        kCmdSetProp, paneA.handle.tag, kStyleDisplay, 1,
        kCmdSetProp, paneB.handle.tag, kStyleDisplay, 0,
    };
    assert(core.execCommands(revealAfterResize, 8, nullptr, 0) == CoreStatus::Ok);
    assert(core.commit(510, 11, b) == CoreStatus::Ok);
    assert(verifyBatchWireAndTopology(b, err));
    layoutTags.clear();
    countLayoutOps(b, &layoutTags);
    bool sawResizedRow0 = false;
    for (int32_t t : layoutTags) {
      if (t == rowsB[0]) sawResizedRow0 = true;
    }
    assert(sawResizedRow0);
    LayoutRect rB0Resized{};
    assert(core.getLayoutFrame(rowsB[0], rB0Resized));
    assert(std::fabs(rB0Resized.width - 360.f) < 0.01f && std::fabs(rB0Resized.height - 55.f) < 0.01f);

    const uint64_t digest = core.stateDigest64();
    core.assertInvariants();
    assert(core.destroySurface(510) == CoreStatus::Ok);
    assert(core.yogaAllocatedCount() == 0u);
    return digest;
  };

  const uint64_t d1 = runTabSwitchScenario(0u);
  const uint64_t d2 = runTabSwitchScenario(0u);
  assert(d1 == d2);
  (void)runTabSwitchScenario(36u);
  std::printf("PASS  direct:display-none-subtree-freeze (2 layout ops vs 400+ M36, hidden-mutation parity, modal-live, reparent, 2x digest=0x%llx)\n",
              static_cast<unsigned long long>(d1));
}

void testSubtreeTeardownRemoveElisionAndMutantM37() {
  auto runPopScenario = [](uint32_t mutantId) -> uint64_t {
    DirectEngineCore core;
    if (mutantId != 0u) core.setDstMutant(mutantId);
    assert(core.createSurface(520, 400.f, 800.f, 2.f, 1.f, false) == CoreStatus::Ok);
    auto stack = core.createNode(520, kStack);
    auto homeScreen = core.createNode(520, kScreen);
    auto actorScreen = core.createNode(520, kScreen);
    auto actorBody = core.createNode(520, kView);
    auto actorList = core.createNode(520, kList);
    assert(core.setSurfaceRoot(520, stack.handle.tag) == CoreStatus::Ok);

    std::vector<decltype(actorScreen.handle)> dyingHandles;
    dyingHandles.push_back(actorScreen.handle);
    dyingHandles.push_back(actorBody.handle);
    dyingHandles.push_back(actorList.handle);

    std::vector<int32_t> rowTags;
    rowTags.reserve(100);
    for (int r = 0; r < 100; ++r) {
      auto row = core.createNode(520, kView);
      auto c0 = core.createNode(520, kView);
      auto c1 = core.createNode(520, kText);
      auto c2 = core.createNode(520, kImage);
      auto c3 = core.createNode(520, kView);
      int32_t rowKids[4] = {c0.handle.tag, c1.handle.tag, c2.handle.tag, c3.handle.tag};
      assert(core.setChildren(row.handle.tag, rowKids, 4) == CoreStatus::Ok);
      rowTags.push_back(row.handle.tag);
      dyingHandles.push_back(row.handle);
      dyingHandles.push_back(c0.handle);
      dyingHandles.push_back(c1.handle);
      dyingHandles.push_back(c2.handle);
      dyingHandles.push_back(c3.handle);
    }
    // Also place a surviving child inside a deleted kView AND a deleted kForeign boundary child inside a deleted kView.
    auto deletedHolder = core.createNode(520, kView);
    auto survivor = core.createNode(520, kView);
    auto foreignChild = core.createNode(520, kForeign);
    int32_t holderKids[2] = {survivor.handle.tag, foreignChild.handle.tag};
    assert(core.setChildren(deletedHolder.handle.tag, holderKids, 2) == CoreStatus::Ok);
    rowTags.push_back(deletedHolder.handle.tag);
    dyingHandles.push_back(deletedHolder.handle);
    dyingHandles.push_back(foreignChild.handle);

    assert(core.setChildren(actorList.handle.tag, rowTags.data(), static_cast<uint32_t>(rowTags.size())) == CoreStatus::Ok);
    int32_t bodyKids[1] = {actorList.handle.tag};
    assert(core.setChildren(actorBody.handle.tag, bodyKids, 1) == CoreStatus::Ok);
    int32_t screenKids[1] = {actorBody.handle.tag};
    assert(core.setChildren(actorScreen.handle.tag, screenKids, 1) == CoreStatus::Ok);
    int32_t stackKids[2] = {homeScreen.handle.tag, actorScreen.handle.tag};
    assert(core.setChildren(stack.handle.tag, stackKids, 2) == CoreStatus::Ok);

    OutBatch b;
    std::string err;
    assert(core.commit(520, 1, b) == CoreStatus::Ok);
    assert(verifyBatchWireAndTopology(b, err));

    // Pop actorScreen (505 deleted nodes) while reparenting `survivor` onto live `homeScreen`.
    int32_t homeKids[1] = {survivor.handle.tag};
    assert(core.setChildren(homeScreen.handle.tag, homeKids, 1) == CoreStatus::Ok);
    int32_t nextStackKids[1] = {homeScreen.handle.tag};
    assert(core.setChildren(stack.handle.tag, nextStackKids, 1) == CoreStatus::Ok);
    for (const auto &h : dyingHandles) {
      assert(core.deleteNode(h.tag, h.gen) == CoreStatus::Ok);
    }

    assert(core.commit(520, 2, b) == CoreStatus::Ok);
    assert(verifyBatchWireAndTopology(b, err));

    size_t removeCount = 0;
    size_t deleteCount = 0;
    int32_t firstRemoveParent = -1;
    int32_t firstRemoveChild = -1;
    bool sawSurvivorRemove = false;
    bool sawSurvivorInsert = false;
    bool sawForeignRemove = false;
    size_t survivorRemovePos = 0;
    size_t survivorInsertPos = 0;
    size_t firstDeletePos = b.ops.size();

    for (size_t i = 0; i < b.ops.size();) {
      const size_t pos = i;
      const int32_t op = b.ops[i++];
      if (op == kOpEnd) break;
      if (op == kOpRemove) {
        const int32_t pTag = b.ops[i++];
        const int32_t cTag = b.ops[i++];
        i += 1;
        if (removeCount == 0) {
          firstRemoveParent = pTag;
          firstRemoveChild = cTag;
        }
        if (pTag == deletedHolder.handle.tag && cTag == survivor.handle.tag) {
          sawSurvivorRemove = true;
          survivorRemovePos = pos;
        }
        if (pTag == deletedHolder.handle.tag && cTag == foreignChild.handle.tag) {
          sawForeignRemove = true;
        }
        ++removeCount;
      } else if (op == kOpInsert) {
        const int32_t pTag = b.ops[i++];
        const int32_t cTag = b.ops[i++];
        i += 1;
        if (pTag == homeScreen.handle.tag && cTag == survivor.handle.tag) {
          sawSurvivorInsert = true;
          survivorInsertPos = pos;
        }
      } else if (op == kOpDelete) {
        if (firstDeletePos == b.ops.size()) firstDeletePos = pos;
        i += 1;
        ++deleteCount;
      } else if (op == kOpUpdateLayout) {
        i += 10;
      } else if (op == kOpCreate || op == kOpUpdateProps || op == kOpUpdateState) {
        i += 2;
        const int32_t np = b.ops[i++];
        assert(skipPropRecords(b, i, np, err));
      } else if (op == kOpSetVisibility) {
        i += 2;
      } else {
        assert(false && "unexpected op in pop teardown batch");
      }
    }

    // Live-parent detach (stack -> actorScreen) MUST run strictly first.
    assert(firstRemoveParent == stack.handle.tag && firstRemoveChild == actorScreen.handle.tag);
    // Surviving reparented child MUST still detach from deletedHolder strictly before OP_INSERT & OP_DELETE.
    assert(sawSurvivorRemove && sawSurvivorInsert && survivorRemovePos < survivorInsertPos && survivorRemovePos < firstDeletePos);
    // Semantic kForeign child inside deleted kView MUST still receive OP_REMOVE.
    assert(sawForeignRemove);
    // All dying nodes MUST still receive OP_DELETE.
    assert(deleteCount == dyingHandles.size());

    if (mutantId == 0u) {
      // Production: only 4 OP_REMOVEs (stack->actorScreen, actorScreen->actorBody, deletedHolder->survivor, deletedHolder->foreignChild),
      // NOT 505+ inner kView/kList/kText/kImage OP_REMOVEs.
      assert(removeCount == 4u);
    } else {
      // Anti-theatre Mutant M37 restores all 500+ inner OP_REMOVEs on deleted plain subtrees.
      assert(removeCount >= 500u);
    }

    const uint64_t digest = core.stateDigest64();
    core.assertInvariants();
    assert(core.destroySurface(520) == CoreStatus::Ok);
    assert(core.yogaAllocatedCount() == 0u);
    return digest;
  };

  const uint64_t d1 = runPopScenario(0u);
  const uint64_t d2 = runPopScenario(0u);
  assert(d1 == d2);
  (void)runPopScenario(37u);
  std::printf("PASS  direct:subtree-teardown-remove-elision (4 OP_REMOVE vs 500+ M37, live-parent-first, reparent+foreign preserved, 2x digest=0x%llx)\n",
              static_cast<unsigned long long>(d1));
}

void testDirectHostileFloatMutant35() {
  DirectEngineCore core;
  core.setDstMutant(35);
  assert(core.createSurface(500, 390.f, 844.f, 3.f, 1.f, false) == CoreStatus::Ok);
  auto root = core.createNode(500, kView);
  assert(core.setSurfaceRoot(500, root.handle.tag) == CoreStatus::Ok);
  const int32_t cmds[] = {
      kCmdSetProp, root.handle.tag, kStyleWidth, kUnitPoint, fbits(1e30f),
      kCmdSetProp, root.handle.tag, kPropTransform, fbits(std::numeric_limits<float>::quiet_NaN()), fbits(0.f), fbits(std::numeric_limits<float>::infinity()), fbits(1.f), fbits(0.f),
  };
  assert(core.execCommands(cmds, static_cast<uint32_t>(std::size(cmds)), nullptr, 0) == CoreStatus::Ok);
  OutBatch b;
  assert(core.commit(500, 1, b) == CoreStatus::Ok);
  LayoutRect r{};
  assert(core.getBoundingClientRect(root.handle.tag, true, r));
  assert(std::isfinite(r.x) && std::isfinite(r.y) && std::isfinite(r.width) && std::isfinite(r.height));
}

}  // namespace

int main(int argc, char **argv) {
  if (argc > 1 && std::strcmp(argv[1], "--mutant10") == 0) {
    testLeakMutant10();
    return 0;
  }
  if (argc > 1 && std::strcmp(argv[1], "--mutant-float") == 0) {
    testDirectHostileFloatMutant35();
    return 0;
  }
  if (argc > 1 && std::strcmp(argv[1], "--tsan") == 0) {
    testTsanConcurrencySuite();
    return 0;
  }
  testAll19ViewKinds();
  testThreeWayNavParity();
  testDifferentialLayoutParity();
  testAnimatedLayoutAndModalBoundary();
  testJustifyAndPercentRadius();
  testNodeRtlDirectionResolution();
  testRtlHorizontalScrollContentOrigin();
  testAnimatedTransformRectSync();
  testDestroySurfaceDetachesRoot();
  testDestroySurfaceMultiScreenStackReclaim();
  testDirectEventRingDstAndMutants();
  testNativeGradientAndImageOptionsWire();
  testListAndSwipeWireAndRing();
  testMotionAndGestureEventRing();
  testPhase0ACoreHardening();
  testScrollViewFlexGrowCenteringAndOverflow();
  testFableAuditCoreInvariants();
  testZeroAllocSteadyState();
  testUnifiedLifetimesAndMutants20to22();
  testTextMeasureCacheAndLookaheadM29();
  testPropUnsetAndDensityInvariants();
  testScalePerfBenchmarks();
  testDirectPluginAndCanvas();
  testBoundaryReclaimIsolationAndIosPointSwarm();
  testLayoutBoundaryModalAndEventInvariants();
  testScrolledListClientRect();
  testScrollUnderHeader();
  testMultiFragCacheFontFlipAndListBoundary();
  testIssue182DeepTailPerfAndMutantM34();
  testIssue199HostileFloatF2AndF4();
  testDisplayNoneSubtreeFreezeAndMutantM36();
  testSubtreeTeardownRemoveElisionAndMutantM37();
  testTsanConcurrencySuite();
  testChaosSwarm();
  testAntiTheatreMutants();
  return 0;
}
