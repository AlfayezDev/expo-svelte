// Persistent C++20 ASan+UBSan+LSan IPC worker for unified single-seed E2E DST (`direct_core_worker.cpp`).
// Runs the REAL `DirectEngineCore` + standalone Yoga and streams real `OutBatch` (`OP_CREATE..OP_END`)
// to the single-seed orchestrator, which feeds them verbatim into the real Kotlin `MountingManagerCore`.

#include "DirectEngineCore.h"

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

using namespace expo::sveltecore;

namespace {

std::string hexEncode(const std::string &s) {
  static constexpr char kHex[] = "0123456789abcdef";
  std::string out;
  out.reserve(s.size() * 2);
  for (unsigned char c : s) {
    out.push_back(kHex[c >> 4]);
    out.push_back(kHex[c & 0x0F]);
  }
  return out;
}

std::string hexDecode(const std::string &h) {
  auto nibble = [](char c) -> int {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return 0;
  };
  std::string out;
  out.reserve(h.size() / 2);
  for (size_t i = 0; i + 1 < h.size(); i += 2) {
    out.push_back(static_cast<char>((nibble(h[i]) << 4) | nibble(h[i + 1])));
  }
  return out;
}

void printBatchResponse(const DirectEngineCore &core, CoreStatus st, const OutBatch &batch) {
  std::printf(
      "OK %u %016llx %u %u %zu",
      static_cast<unsigned>(st),
      static_cast<unsigned long long>(core.stateDigest64()),
      core.arena().liveCount(),
      core.yogaAllocatedCount(),
      batch.ops.size());
  for (int32_t v : batch.ops) std::printf(" %d", v);
  std::printf(" %zu", batch.strings.size());
  for (const auto &s : batch.strings) {
    const std::string hx = hexEncode(s);
    std::printf(" %s", hx.empty() ? "-" : hx.c_str());
  }
  std::printf("\n");
  std::fflush(stdout);
}

}  // namespace

int main() {
  std::ios::sync_with_stdio(false);
  std::cin.tie(nullptr);

  std::unique_ptr<DirectEngineCore> core = std::make_unique<DirectEngineCore>();
  OutBatch batch;
  std::string line;

  while (std::getline(std::cin, line)) {
    if (line.empty()) continue;
    std::istringstream iss(line);
    std::string cmd;
    iss >> cmd;

    if (cmd == "RESET") {
      core = std::make_unique<DirectEngineCore>();
      batch.clear();
      std::printf("OK 0 %016llx 0 0\n", static_cast<unsigned long long>(core->stateDigest64()));
      std::fflush(stdout);
    } else if (cmd == "MUTANT") {
      uint32_t m = 0;
      iss >> m;
      core->setDstMutant(m);
      std::printf("OK 0\n");
      std::fflush(stdout);
    } else if (cmd == "CREATE_SURF") {
      int32_t sid = 0, rtl = 0;
      float w = 0.f, h = 0.f, d = 1.f, fs = 1.f;
      iss >> sid >> w >> h >> d >> fs >> rtl;
      const CoreStatus st = core->createSurface(sid, w, h, d, fs, rtl != 0);
      std::printf("OK %u\n", static_cast<unsigned>(st));
      std::fflush(stdout);
    } else if (cmd == "CONFIG_SURF") {
      int32_t sid = 0, rtl = 0;
      float w = 0.f, h = 0.f, d = 1.f, fs = 1.f;
      iss >> sid >> w >> h >> d >> fs >> rtl;
      const CoreStatus st = core->setSurfaceConfig(sid, w, h, d, fs, rtl != 0);
      std::printf("OK %u\n", static_cast<unsigned>(st));
      std::fflush(stdout);
    } else if (cmd == "DESTROY_SURF") {
      int32_t sid = 0;
      iss >> sid;
      const CoreStatus st = core->destroySurface(sid, &batch);
      printBatchResponse(*core, st, batch);
    } else if (cmd == "ALLOC") {
      int32_t sid = 0, kind = 1;
      iss >> sid >> kind;
      const AllocResult res = core->createNode(sid, static_cast<Kind>(kind));
      std::printf(
          "OK %u %d %u %u\n",
          static_cast<unsigned>(res.status),
          res.handle.tag,
          static_cast<unsigned>(res.handle.slot),
          res.handle.gen);
      std::fflush(stdout);
    } else if (cmd == "LOAD_ATOMS") {
      size_t nOps = 0, nAtoms = 0, nStrs = 0;
      iss >> nOps;
      std::vector<int32_t> ops(nOps);
      for (size_t i = 0; i < nOps; ++i) iss >> ops[i];
      iss >> nAtoms;
      std::vector<uint32_t> offsets(nAtoms), lengths(nAtoms), metas(nAtoms);
      for (size_t i = 0; i < nAtoms; ++i) iss >> offsets[i];
      for (size_t i = 0; i < nAtoms; ++i) iss >> lengths[i];
      for (size_t i = 0; i < nAtoms; ++i) iss >> metas[i];
      iss >> nStrs;
      std::vector<std::string> strs(nStrs);
      for (size_t i = 0; i < nStrs; ++i) {
        std::string tok;
        iss >> tok;
        strs[i] = tok == "-" ? std::string() : hexDecode(tok);
      }
      const CoreStatus st = core->atomPool().load(
          ops.data(), static_cast<uint32_t>(ops.size()),
          offsets.data(), lengths.data(), metas.data(), static_cast<uint32_t>(nAtoms),
          strs.data(), static_cast<uint32_t>(strs.size()));
      std::printf("OK %u\n", static_cast<unsigned>(st));
      std::fflush(stdout);
    } else if (cmd == "SUBMIT_BATCH") {
      size_t nCmds = 0;
      iss >> nCmds;
      std::vector<int32_t> cmds(nCmds);
      for (size_t i = 0; i < nCmds; ++i) iss >> cmds[i];
      size_t nStrs = 0;
      iss >> nStrs;
      std::vector<std::string> strs(nStrs);
      for (size_t i = 0; i < nStrs; ++i) {
        std::string tok;
        iss >> tok;
        strs[i] = tok == "-" ? std::string() : hexDecode(tok);
      }
      batch.clear();
      const CoreStatus st = core->execCommands(
          cmds.data(), static_cast<uint32_t>(cmds.size()), strs.data(), static_cast<uint32_t>(strs.size()), &batch);
      printBatchResponse(*core, st, batch);
    } else if (cmd == "EXEC") {
      size_t nCmds = 0;
      iss >> nCmds;
      std::vector<int32_t> cmds(nCmds);
      for (size_t i = 0; i < nCmds; ++i) iss >> cmds[i];
      size_t nStrs = 0;
      iss >> nStrs;
      std::vector<std::string> strs(nStrs);
      for (size_t i = 0; i < nStrs; ++i) {
        std::string tok;
        iss >> tok;
        strs[i] = tok == "-" ? std::string() : hexDecode(tok);
      }
      const CoreStatus st = core->execCommands(
          cmds.data(), static_cast<uint32_t>(cmds.size()), strs.data(), static_cast<uint32_t>(strs.size()), &batch);
      std::printf("OK %u\n", static_cast<unsigned>(st));
      std::fflush(stdout);
    } else if (cmd == "COMMIT") {
      int32_t sid = 0;
      uint64_t txSeq = 0;
      iss >> sid >> txSeq;
      const CoreStatus st = core->commit(sid, txSeq, batch);
      printBatchResponse(*core, st, batch);
    } else if (cmd == "RECLAIM") {
      size_t n = 0;
      iss >> n;
      std::vector<uint16_t> slots(n);
      for (size_t i = 0; i < n; ++i) {
        uint32_t s = 0;
        iss >> s;
        slots[i] = static_cast<uint16_t>(s);
      }
      const CoreStatus st = core->reclaimSlots(slots.data(), static_cast<uint32_t>(slots.size()));
      std::printf("OK %u\n", static_cast<unsigned>(st));
      std::fflush(stdout);
    } else if (cmd == "GBCR") {
      int32_t tag = 0, inc = 0;
      iss >> tag >> inc;
      LayoutRect r{};
      const bool ok = core->getBoundingClientRect(tag, inc != 0, r);
      std::printf("OK %d %.6f %.6f %.6f %.6f\n", ok ? 1 : 0, r.x, r.y, r.width, r.height);
      std::fflush(stdout);
    } else if (cmd == "ASSERT") {
      core->assertInvariants();
      std::printf(
          "OK %016llx %u %u\n",
          static_cast<unsigned long long>(core->stateDigest64()),
          core->arena().liveCount(),
          core->yogaAllocatedCount());
      std::fflush(stdout);
    } else if (cmd == "QUIT") {
      break;
    } else {
      std::printf("ERR unknown_cmd %s\n", cmd.c_str());
      std::fflush(stdout);
    }
  }
  return 0;
}
