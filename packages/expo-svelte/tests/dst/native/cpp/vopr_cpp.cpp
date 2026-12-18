// Layer 3 — Real C++20 ASan + UBSan VOPR & Android↔iOS Differential Fuzzer.
//
// Directly `#include`s production headers (`ForeignSplit.h`, `AnimatedBridge.h`,
// `PropsEncoderNavRecords.h`, `ios/screens/Core/SvelteScreensCore.h`, `ios/screens/Core/ExpoSvelteID.h`)
// and links `ExpoSvelteID.cpp` — ZERO copies, ZERO mirrors, compiled with `-fsanitize=address,undefined`.

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <limits>
#include <sstream>
#include <string>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "AnimatedBridge.h"
#include "ForeignSplit.h"
#include "PropsEncoderNavRecords.h"
#include "ExpoSvelteID.h"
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

// Runs a crash/ASan/stack-overflow probe in an isolated forked child process so sibling suites survive.
template <typename Fn>
bool crashesInSubprocess(Fn &&fn, int &exitInfo, bool capStack = false) {
  std::fflush(stdout);
  std::fflush(stderr);
  pid_t pid = fork();
  if (pid < 0) return false;
  if (pid == 0) {
    if (capStack) {
      struct rlimit rl{512 * 1024, 512 * 1024};
      setrlimit(RLIMIT_STACK, &rl);
    }
    // Suppress noisy ASan stderr banner in child probe.
    freopen("/dev/null", "w", stderr);
    fn();
    _exit(0);
  }
  int status = 0;
  waitpid(pid, &status, 0);
  exitInfo = status;
  if (WIFSIGNALED(status)) return true;
  if (WIFEXITED(status) && WEXITSTATUS(status) != 0) return true;
  return false;
}

bool wantProbe(bool hunt, const std::string &probe, const char *bugId) {
  if (!probe.empty()) return probe == bugId;
  return hunt;
}

// ============================================================================
// Suite 1: `foreign` — REAL `ForeignSplit.h` (`Ownership`)
// ============================================================================
Report runForeign(SimRng rng, int steps, bool hunt, const std::string &probe) {
  using namespace expo::svelteengine::foreign;
  Report rep{"foreign", true, steps, 0xcbf29ce484222325ULL, ""};

  // Multi-transaction oracle fuzzing (acyclic tree mutations).
  Ownership own;
  std::unordered_map<Tag, Tag> parentOracle;
  std::unordered_set<Tag> foreignNamed;
  std::vector<Tag> liveTags;
  Tag nextTag = 10;

  auto oracleOwner = [&](Tag t) -> Owner {
    Tag cur = t;
    bool sawForeignAncestor = false;
    int depth = 0;
    while (parentOracle.count(cur) && depth++ < 64) {
      Tag p = parentOracle[cur];
      if (foreignNamed.count(p)) {
        sawForeignAncestor = true;
        break;
      }
      cur = p;
    }
    if (sawForeignAncestor) return Owner::Descendant;
    return foreignNamed.count(t) ? Owner::Root : Owner::Engine;
  };

  for (int step = 0; step < steps; ++step) {
    std::vector<Item> tx;
    int ops = rng.rangeInt(1, 5);
    for (int k = 0; k < ops; ++k) {
      if (liveTags.empty() || rng.chance(60)) {
        Tag t = nextTag++;
        bool isForeign = rng.chance(30);
        Tag parent = 0;
        if (!liveTags.empty() && rng.chance(70)) {
          parent = liveTags[static_cast<size_t>(rng.rangeInt(0, static_cast<int>(liveTags.size()) - 1))];
        }
        // Only insert non-foreign-roots under foreign parents in clean regression mode (reparenting probe is BUG-CPP-01).
        if (parent != 0 && !isForeign) {
          tx.push_back(Item{Type::Create, t, 0, false});
          tx.push_back(Item{Type::Insert, t, parent, false});
          parentOracle[t] = parent;
        } else {
          tx.push_back(Item{Type::Create, t, 0, isForeign});
          if (isForeign) foreignNamed.insert(t);
          if (parent != 0) {
            tx.push_back(Item{Type::Insert, t, parent, isForeign});
            parentOracle[t] = parent;
          }
        }
        liveTags.push_back(t);
      } else {
        size_t idx = static_cast<size_t>(rng.rangeInt(0, static_cast<int>(liveTags.size()) - 1));
        Tag t = liveTags[idx];
        tx.push_back(Item{Type::Update, t, 0, foreignNamed.count(t) != 0});
      }
    }
    std::vector<Owner> owners(tx.size());
    own.classify(tx.data(), tx.size(), owners.data());
    for (size_t i = 0; i < tx.size(); ++i) {
      Owner exp = oracleOwner(tx[i].tag);
      if (owners[i] != exp) {
        rep.ok = false;
        rep.error = "ForeignSplit Ownership diverged from tree oracle on tag=" + std::to_string(tx[i].tag);
        return rep;
      }
      rep.digest = fnvMix(rep.digest, static_cast<uint64_t>(owners[i]) + static_cast<uint64_t>(tx[i].tag));
    }
  }

  // HUNT BUG-CPP-01: Reparenting an already-created foreign Root (tag=20) under another foreign Root (tag=10)!
  // `ForeignSplit.h:74` returns `Owner::Root` immediately because `roots_.count(20)` is checked BEFORE `parentOf`!
  if (wantProbe(hunt, probe, "BUG-CPP-01")) {
    Ownership o;
    Item tx1[] = {
        {Type::Create, 10, 0, true},
        {Type::Create, 20, 0, true},
    };
    Owner out1[2];
    o.classify(tx1, 2, out1);
    Item tx2[] = {
        {Type::Insert, 20, 10, true},
    };
    Owner out2[1];
    o.classify(tx2, 1, out2);
    if (out2[0] != Owner::Descendant) {
      rep.ok = false;
      rep.error = "[BUG-CPP-01] ForeignSplit::Ownership misclassified reparented foreign root tag=20 under foreign tag=10 as Root instead of Descendant";
      return rep;
    }
  }

  // HUNT BUG-CPP-02: 2-node insert cycle (A->B->A) overflows stack in `Ownership::resolve()`!
  if (wantProbe(hunt, probe, "BUG-CPP-02")) {
    int status = 0;
    bool crashed = crashesInSubprocess(
        []() {
          Ownership o;
          Item cyc[] = {
              {Type::Insert, 100, 200, false},
              {Type::Insert, 200, 100, false},
          };
          Owner out[2];
          o.classify(cyc, 2, out);
        },
        status,
        true);
    if (crashed) {
      rep.ok = false;
      rep.error = "[BUG-CPP-02] ForeignSplit::Ownership::resolve stack-overflowed on 2-node parent cycle (100<->200) (child status=" + std::to_string(status) + ")";
      return rep;
    }
  }

  return rep;
}

// ============================================================================
// Suite 2: `animated` — REAL `AnimatedBridge.h` (`split` + `decompose`)
// ============================================================================
Report runAnimated(SimRng rng, int steps, bool hunt, const std::string &probe) {
  using namespace expo::svelteengine::animated;
  Report rep{"animated", true, steps, 0xcbf29ce484222325ULL, ""};

  Staging staging;
  for (int step = 0; step < steps; ++step) {
    // Fuzz random/truncated command streams: must NEVER crash ASan/UBSan or overflow rest buffers!
    size_t intLen = static_cast<size_t>(rng.rangeInt(0, 24));
    size_t dblLen = static_cast<size_t>(rng.rangeInt(0, 12));
    std::vector<int32_t> ints(intLen);
    std::vector<double> dbls(dblLen);
    for (auto &v : ints) v = rng.rangeInt(-4, 24);
    for (auto &d : dbls) d = static_cast<double>(rng.rangeInt(-50, 50)) * 0.25;

    std::vector<int32_t> restInts(intLen + 1);
    std::vector<double> restDbls(dblLen + 1);
    size_t restDblCount = 0;
    size_t restIntCount = split(
        ints.data(),
        ints.size(),
        dbls.data(),
        dbls.size(),
        restInts.data(),
        restDbls.data(),
        &restDblCount,
        staging,
        [](const int32_t *, size_t, std::vector<int32_t> &) {});
    if (restIntCount > intLen || restDblCount > dblLen) {
      rep.ok = false;
      rep.error = "AnimatedBridge::split returned out-of-bounds rest count";
      return rep;
    }
    rep.digest = fnvMix(rep.digest, restIntCount ^ (restDblCount << 16));
  }

  // HUNT BUG-CPP-03: Typed View 0 (tag=10, opacity=0.5) followed by non-typed View 1 (tag=10, unknown prop).
  // When flush rejects View 0, `AnimatedBridge.h:449` appends View 0 AFTER View 1 -> permutes same-tag order!
  if (wantProbe(hunt, probe, "BUG-CPP-03")) {
    // View 0: StartOfView(1), tag=10, kOpacity(3), doubleIdx=0, kEndOfView(2)
    // View 1: StartOfView(1), tag=10, unknownProp=999, ... (fails readView -> passThrough immediately!)
    // Actually use an unsupported transform/prop that sets `update.ok = false` cleanly while remaining readable:
    // kStartOfView, tag=10, kOpacity(double 0.5), kEndOfView; then kStartOfView, tag=10, kOpacity(double 0.9), kBackgroundColor(invalid) or unknown prop.
    // Let's build exact valid stream with View 0 = typed opacity (tag=10), View 1 = non-typed (tag=10, skewX -> update.ok=false, readable=true!).
    std::vector<int32_t> ints = {
        stream::kStartOfView, 10, stream::kOpacity, stream::kEndOfView,
        stream::kStartOfView, 10, stream::kStartOfTransform, stream::kSkewX, stream::kUnitDeg, stream::kEndOfTransform, stream::kEndOfView,
    };
    std::vector<double> dbls = {0.5, 15.0};
    std::vector<int32_t> restInts(ints.size());
    std::vector<double> restDbls(dbls.size());
    size_t restD = 0;
    size_t restI = split(
        ints.data(),
        ints.size(),
        dbls.data(),
        dbls.size(),
        restInts.data(),
        restDbls.data(),
        &restD,
        staging,
        [](const int32_t *, size_t, std::vector<int32_t> &rejected) {
          rejected.push_back(0); // Reject View 0!
        });
    // Both View 0 and View 1 end up in restInts, so View 0 (opacity=0.5) MUST appear BEFORE View 1 (skewX)!
    if (restI == ints.size() && restInts[2] != stream::kOpacity) {
      rep.ok = false;
      rep.error = "[BUG-CPP-03] AnimatedBridge::split reordered rejected View 0 (opacity) AFTER non-typed View 1 (skewX) for the same tag=10";
      return rep;
    }
  }

  // HUNT BUG-CPP-04: Duplicate rejected ordinal {0, 0} overflows caller's `restInts` buffer (ASan heap-buffer-overflow)!
  if (wantProbe(hunt, probe, "BUG-CPP-04")) {
    int status = 0;
    bool crashed = crashesInSubprocess(
        []() {
          Staging st;
          std::vector<int32_t> ints = {stream::kStartOfView, 10, stream::kOpacity, stream::kEndOfView};
          std::vector<double> dbls = {0.5};
          // Exact input size as documented by `split()` header comment ("sized like the input")!
          std::vector<int32_t> restInts(ints.size());
          std::vector<double> restDbls(dbls.size());
          size_t restD = 0;
          split(
              ints.data(),
              ints.size(),
              dbls.data(),
              dbls.size(),
              restInts.data(),
              restDbls.data(),
              &restD,
              st,
              [](const int32_t *, size_t, std::vector<int32_t> &rejected) {
                rejected.push_back(0);
                rejected.push_back(0); // Duplicate ordinal!
              });
        },
        status);
    if (crashed) {
      rep.ok = false;
      rep.error = "[BUG-CPP-04] AnimatedBridge::split suffered ASan heap-buffer-overflow on duplicate rejected ordinal (child status=" + std::to_string(status) + ")";
      return rep;
    }
  }

  return rep;
}

// ============================================================================
// Suite 3: `nav-diff` — REAL Android `PropsEncoderNavRecords.h` ↔ iOS `ExpoSvelteID.cpp`
// ============================================================================
struct NavSink {
  std::vector<int32_t> ints;
  std::vector<float> floats;
  std::vector<std::string> strings;
  void putInt(int32_t v) { ints.push_back(v); }
  void putFloat(float v) { floats.push_back(v); }
  int32_t addString(const std::string &s) {
    strings.push_back(s);
    return static_cast<int32_t>(strings.size() - 1);
  }
};

Report runNavDiff(SimRng rng, int steps, bool hunt, const std::string &probe) {
  Report rep{"nav-diff", true, steps, 0xcbf29ce484222325ULL, ""};

  // 1. Differential parity fuzz across clean seeded `svelte:header` and `svelte:screen` IDs!
  const char *colors[] = {"ffffffff", "111827ff", "2563ebff", "ef4444cc"};
  for (int step = 0; step < steps; ++step) {
    std::string title = "Tab%20" + std::to_string(step);
    std::string col = colors[rng.rangeInt(0, 3)];
    std::string hdrId = "svelte:header;l=" + std::to_string(rng.rangeInt(0, 1)) + ";t=" + title + ";bg=" + col;

    NavSink aSink;
    expo::svelteengine::nav::encodeRecords(aSink, hdrId);
    svelte::HeaderSpec iosHdr = svelte::parseHeader(hdrId);

    // Compare Android title string vs iOS title string!
    std::string expectedTitle = "Tab " + std::to_string(step);
    if (!iosHdr.title || *iosHdr.title != expectedTitle) {
      rep.ok = false;
      rep.error = "iOS parseHeader title mismatch on " + hdrId;
      return rep;
    }
    if (aSink.strings.empty() || aSink.strings[0] != expectedTitle) {
      rep.ok = false;
      rep.error = "Android encodeRecords title mismatch on " + hdrId;
      return rep;
    }
    if (!iosHdr.background.set) {
      rep.ok = false;
      rep.error = "iOS parseHeader failed to parse lowercase hex color " + col;
      return rep;
    }
    rep.digest = fnvMix(rep.digest, iosHdr.background.argb ^ static_cast<uint64_t>(aSink.ints.size()));
  }

  // HUNT BUG-CPP-05: Duplicate key `t=first;t=second` -> Android takes FIRST ("first"), iOS takes LAST ("second")!
  if (wantProbe(hunt, probe, "BUG-CPP-05")) {
    const std::string dup = "svelte:header;t=first;t=second";
    NavSink aSink;
    expo::svelteengine::nav::encodeRecords(aSink, dup);
    svelte::HeaderSpec iosHdr = svelte::parseHeader(dup);
    std::string aTitle = aSink.strings.empty() ? "" : aSink.strings[0];
    std::string iTitle = iosHdr.title.value_or("");
    if (aTitle != iTitle) {
      rep.ok = false;
      rep.error = "[BUG-CPP-05] Android vs iOS nav-ID duplicate key divergence on '" + dup + "': Android='" + aTitle + "', iOS='" + iTitle + "'";
      return rep;
    }
  }

  // HUNT BUG-CPP-06: Uppercase hex color `bg=FF00AAFF` -> Android accepts, iOS rejects (`set=false`)!
  if (wantProbe(hunt, probe, "BUG-CPP-06")) {
    const std::string upper = "svelte:header;bg=FF00AAFF";
    NavSink aSink;
    expo::svelteengine::nav::encodeRecords(aSink, upper);
    // In header record 120: [id=120, flags, tIdx, stIdx, btIdx, tcHas, tcArgb, bgHas, bgArgb, ...]
    bool androidHasBg = aSink.ints.size() >= 8 && aSink.ints[7] == 1;
    svelte::HeaderSpec iosHdr = svelte::parseHeader(upper);
    if (androidHasBg != iosHdr.background.set) {
      rep.ok = false;
      rep.error = "[BUG-CPP-06] Android vs iOS uppercase hex color divergence on '" + upper + "': Android.set=" + std::to_string(androidHasBg) + ", iOS.set=" + std::to_string(iosHdr.background.set);
      return rep;
    }
  }

  // HUNT BUG-CPP-07: Empty `dt=` on sheet -> Android falls back to 2 detents {0.5, 1.0} with initialDetent=0; iOS leaves detents empty and initialDetent=-1!
  if (wantProbe(hunt, probe, "BUG-CPP-07")) {
    const std::string emptyDt = "svelte:screen;p=sheet;dt=;di=0";
    NavSink aSink;
    expo::svelteengine::nav::encodeRecords(aSink, emptyDt);
    // Record 110 takes 6 ints (id + 5), then Record 122 starts at index 6: [id=122, count, ...floats..., initialDetent, ...]
    int32_t androidCount = aSink.ints.size() >= 8 ? aSink.ints[7] : -1;
    svelte::ScreenSpec iosScr = svelte::parseScreen(emptyDt);
    if (static_cast<size_t>(androidCount) != iosScr.detents.size() || iosScr.initialDetent < 0) {
      rep.ok = false;
      rep.error = "[BUG-CPP-07] Android vs iOS empty 'dt=' divergence on '" + emptyDt + "': Android.detents=" + std::to_string(androidCount) + ", iOS.detents=" + std::to_string(iosScr.detents.size()) + ", iOS.initialDetent=" + std::to_string(iosScr.initialDetent);
      return rep;
    }
  }

  // HUNT BUG-CPP-08: Negative `di=-3` accepted without clamping to 0 on BOTH Android and iOS!
  if (wantProbe(hunt, probe, "BUG-CPP-08")) {
    const std::string negDi = "svelte:screen;p=sheet;dt=0.5,1;di=-3";
    svelte::ScreenSpec iosScr = svelte::parseScreen(negDi);
    if (iosScr.initialDetent < 0) {
      rep.ok = false;
      rep.error = "[BUG-CPP-08] Negative sheet initialDetent (di=-3) accepted unclamped: initialDetent=" + std::to_string(iosScr.initialDetent);
      return rep;
    }
  }

  return rep;
}

// ============================================================================
// Suite 4: `screens` — REAL `ios/screens/Core/SvelteScreensCore.h`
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
  if (suite == "all") suites = {"foreign", "animated", "nav-diff", "screens"};
  else suites = {suite};

  bool allOk = true;
  for (const auto &name : suites) {
    Report r;
    if (name == "foreign") r = runForeign(SimRng(seed ^ 0x1111ULL), steps, hunt, probe);
    else if (name == "animated") r = runAnimated(SimRng(seed ^ 0x2222ULL), steps, hunt, probe);
    else if (name == "nav-diff") r = runNavDiff(SimRng(seed ^ 0x3333ULL), steps, hunt, probe);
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
