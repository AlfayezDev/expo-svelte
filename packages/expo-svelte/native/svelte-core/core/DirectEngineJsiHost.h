#pragma once

// Shared C++20 JSI HostObject (`DirectEngineJsiHostObject<Sink>`) unifying Android
// (`android/src/main/cpp/DirectEngineJsi.cpp`) and iOS (`ios/direct/DirectEngineJsi.mm`)
// onto one exact `globalThis.__svelteDirectEngine` JSI contract.
//
// Included ONLY by platform JSI bridges — NEVER by `DirectEngineCore.{h,cpp}` or
// headless Linux VOPR targets (keeps core 100% JSI-free).
//
// Lock Hierarchy Invariants:
//   - `sink.coreMutex()` (L1) is strictly JS-thread confined and ALWAYS released before
//     platform delivery (`deliverBatch`, `drainReclaimedSlots`) or event wakeups.
//   - `sink.eventRingMutex()` (L0) guards `DirectEventRing` only.
//   - `std::enable_shared_from_this` keeps the HostObject and its scratch buffers alive
//     even if JS caches a method reference past host property overwrite.

#include "DirectEngineCore.h"
#include "DirectEventRing.h"
#include "DirectJsiPayloads.h"

#include <jsi/jsi.h>

#include <cstdint>
#include <exception>
#include <memory>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

namespace expo::sveltecore::jsi_bridge {

template <typename Sink>
class DirectEngineJsiHostObject final
    : public facebook::jsi::HostObject,
      public std::enable_shared_from_this<DirectEngineJsiHostObject<Sink>> {
 public:
  explicit DirectEngineJsiHostObject(Sink sink) : sink_(std::move(sink)) {}

  facebook::jsi::Value get(
      facebook::jsi::Runtime &rt,
      const facebook::jsi::PropNameID &name) override {
    namespace jsi = facebook::jsi;
    const std::string prop = name.utf8(rt);

    if (prop == "loadStyleAtomPool") {
      auto self = this->shared_from_this();
      return jsi::Function::createFromHostFunction(
          rt, name, 5,
          [self](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (!self->sink_.isEpochValid()) {
              return jsi::Value(static_cast<int>(CoreStatus::SurfaceNotFound));
            }
            if (count < 5) return jsi::Value(static_cast<int>(CoreStatus::TruncatedCommand));
            try {
              std::vector<int32_t> ops;
              std::vector<uint32_t> offsets, lengths, metas;
              std::vector<std::string> strings;
              if (!readWordArray(runtime, args[0], ops) ||
                  !readWordArray(runtime, args[1], offsets) ||
                  !readWordArray(runtime, args[2], lengths) ||
                  !readWordArray(runtime, args[3], metas) ||
                  !readStringArray(runtime, args[4], strings)) {
                return jsi::Value(static_cast<int>(CoreStatus::TruncatedCommand));
              }
              if (offsets.size() != lengths.size() || offsets.size() != metas.size()) {
                return jsi::Value(static_cast<int>(CoreStatus::TruncatedCommand));
              }
              CoreStatus st;
              {
                std::lock_guard<std::mutex> lock(self->sink_.coreMutex());
                st = self->sink_.core().atomPool().load(
                    ops.data(), static_cast<uint32_t>(ops.size()),
                    offsets.data(), lengths.data(), metas.data(),
                    static_cast<uint32_t>(offsets.size()),
                    strings.data(), static_cast<uint32_t>(strings.size()));
              }
              return jsi::Value(static_cast<int>(st));
            } catch (const std::exception &ex) {
              self->sink_.logError("loadStyleAtomPool", ex.what());
              return jsi::Value(static_cast<int>(CoreStatus::LayoutException));
            }
          });
    }

    if (prop == "submitBatch") {
      auto self = this->shared_from_this();
      return jsi::Function::createFromHostFunction(
          rt, name, 2,
          [self](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            auto makeErr = [&](CoreStatus code) {
              auto obj = jsi::Object(runtime);
              obj.setProperty(runtime, "status", static_cast<int>(code));
              return obj;
            };
            if (!self->sink_.isEpochValid()) return makeErr(CoreStatus::SurfaceNotFound);
            if (count < 2) return makeErr(CoreStatus::TruncatedCommand);
            try {
              // Zero-copy pointer slice for aligned TypedArray/ArrayBuffer, falling back to `scratchCmds_`.
              const int32_t *cmdPtr = nullptr;
              uint32_t cmdCount = 0u;
              if (!tryBorrowInt32Slice(runtime, args[0], cmdPtr, cmdCount)) {
                if (!readWordArray(runtime, args[0], self->scratchCmds_)) {
                  return makeErr(CoreStatus::TruncatedCommand);
                }
                cmdPtr = self->scratchCmds_.data();
                cmdCount = static_cast<uint32_t>(self->scratchCmds_.size());
              }
              if (!readStringArray(runtime, args[1], self->scratchStrings_)) {
                return makeErr(CoreStatus::TruncatedCommand);
              }

              self->scratchOutBatch_.clear();
              CoreStatus st;
              size_t pendingReclaim = 0u;
              typename Sink::PreparedToken prepared{};
              {
                std::lock_guard<std::mutex> lock(self->sink_.coreMutex());
                self->sink_.beforeExecLocked();
                st = self->sink_.core().execCommands(
                    cmdPtr, cmdCount,
                    self->scratchStrings_.data(), static_cast<uint32_t>(self->scratchStrings_.size()),
                    &self->scratchOutBatch_);
                pendingReclaim = self->sink_.core().arena().pendingReclaimCount();
                prepared = self->sink_.afterExecLocked(st, self->scratchOutBatch_);
              }

              self->sink_.deliverBatch(st, self->scratchOutBatch_, std::move(prepared));

              // Drain platform-confirmed deleted/exited slots only when pending reclaims exist.
              std::vector<uint16_t> reclaimed;
              if (pendingReclaim > 0u) {
                self->scratchReclaimCandidates_.clear();
                self->sink_.drainReclaimedSlots(self->scratchReclaimCandidates_);
                if (!self->scratchReclaimCandidates_.empty()) {
                  std::lock_guard<std::mutex> lock(self->sink_.coreMutex());
                  self->sink_.core().reclaimSlotsFiltering(
                      self->scratchReclaimCandidates_.data(),
                      static_cast<uint32_t>(self->scratchReclaimCandidates_.size()),
                      reclaimed);
                }
              }

              auto result = jsi::Object(runtime);
              result.setProperty(runtime, "status", static_cast<int>(st));
              result.setProperty(runtime, "opCount", static_cast<int>(self->scratchOutBatch_.ops.size()));

              if (!reclaimed.empty()) {
                auto recArr = jsi::Array(runtime, reclaimed.size());
                for (size_t i = 0; i < reclaimed.size(); ++i) {
                  recArr.setValueAtIndex(runtime, i, static_cast<int>(reclaimed[i]));
                }
                result.setProperty(runtime, "reclaimedSlots", std::move(recArr));
              }

              if (!self->scratchOutBatch_.foreignFrames.empty()) {
                auto ffArr = jsi::Array(runtime, self->scratchOutBatch_.foreignFrames.size());
                for (size_t i = 0; i < self->scratchOutBatch_.foreignFrames.size(); ++i) {
                  const auto &ff = self->scratchOutBatch_.foreignFrames[i];
                  auto item = jsi::Object(runtime);
                  item.setProperty(runtime, "slotTag", ff.slotTag);
                  item.setProperty(runtime, "widthPx", ff.widthPx);
                  item.setProperty(runtime, "heightPx", ff.heightPx);
                  item.setProperty(runtime, "widthDp", static_cast<double>(ff.widthDp));
                  item.setProperty(runtime, "heightDp", static_cast<double>(ff.heightDp));
                  ffArr.setValueAtIndex(runtime, i, std::move(item));
                }
                result.setProperty(runtime, "foreignFrames", std::move(ffArr));
              }

              return result;
            } catch (const std::exception &ex) {
              self->sink_.onBatchException();
              self->sink_.logError("submitBatch", ex.what());
              return makeErr(CoreStatus::LayoutException);
            }
          });
    }

    if (prop == "getBoundingClientRect" || prop == "getLayoutFrame") {
      const bool frameOnly = (prop == "getLayoutFrame");
      auto self = this->shared_from_this();
      return jsi::Function::createFromHostFunction(
          rt, name, 2,
          [self, frameOnly](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (!self->sink_.isEpochValid()) return jsi::Value::null();
            if (count < 1 || !args[0].isNumber()) return jsi::Value::null();
            try {
              const int32_t tag = static_cast<int32_t>(args[0].asNumber());
              LayoutRect r{};
              bool ok = false;
              {
                std::lock_guard<std::mutex> lock(self->sink_.coreMutex());
                if (frameOnly) {
                  ok = self->sink_.core().getLayoutFrame(tag, r);
                } else {
                  const bool includeTransform = (count >= 2 && args[1].isBool()) ? args[1].getBool() : true;
                  ok = self->sink_.core().getBoundingClientRect(tag, includeTransform, r);
                }
              }
              if (!ok) return jsi::Value::null();
              auto obj = jsi::Object(runtime);
              obj.setProperty(runtime, "x", static_cast<double>(r.x));
              obj.setProperty(runtime, "y", static_cast<double>(r.y));
              obj.setProperty(runtime, "width", static_cast<double>(r.width));
              obj.setProperty(runtime, "height", static_cast<double>(r.height));
              return obj;
            } catch (const std::exception &ex) {
              self->sink_.logError("layout readback", ex.what());
              return jsi::Value::null();
            }
          });
    }

    if (prop == "drainEvents") {
      auto self = this->shared_from_this();
      return jsi::Function::createFromHostFunction(
          rt, name, 0,
          [self](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *, size_t) -> jsi::Value {
            if (!self->sink_.isEpochValid()) return jsi::Array(runtime, 0);
            self->scratchDrainedEvents_.clear();
            self->scratchDrainedStrings_.clear();
            {
              std::lock_guard<std::mutex> lock(self->sink_.eventRingMutex());
              self->sink_.eventRing().drain(self->scratchDrainedEvents_, self->scratchDrainedStrings_);
            }
            const size_t n = self->scratchDrainedEvents_.size();
            auto out = jsi::Array(runtime, n);
            for (size_t i = 0; i < n; ++i) {
              const auto &ev = self->scratchDrainedEvents_[i];
              auto item = jsi::Object(runtime);
              item.setProperty(runtime, "tag", ev.tag);
              item.setProperty(runtime, "name", jsi::String::createFromAscii(runtime, eventNameForKind(ev.kind)));
              item.setProperty(runtime, "payload", buildDirectPayloadJsi(runtime, ev, self->scratchDrainedStrings_));
              out.setValueAtIndex(runtime, i, std::move(item));
            }
            return out;
          });
    }

    if (prop == "motionBatch" || prop == "gestureBatch") {
      const bool isMotion = (prop == "motionBatch");
      auto self = this->shared_from_this();
      return jsi::Function::createFromHostFunction(
          rt, name, 2,
          [self, isMotion](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
            if (!self->sink_.isEpochValid() || count < 2) return jsi::Value(false);
            try {
              std::vector<int32_t> ints;
              std::vector<float> floats;
              if (!readWordArray<int32_t>(runtime, args[0], ints) ||
                  !readWordArray<float>(runtime, args[1], floats)) {
                return jsi::Value(false);
              }
              if (ints.empty()) return jsi::Value(true);
              return jsi::Value(self->sink_.submitRulesBatch(isMotion, ints, floats));
            } catch (const std::exception &ex) {
              self->sink_.logError(isMotion ? "motionBatch" : "gestureBatch", ex.what());
              return jsi::Value(false);
            }
          });
    }

    return jsi::Value::undefined();
  }

 private:
  Sink sink_;
  std::vector<int32_t> scratchCmds_;
  std::vector<std::string> scratchStrings_;
  OutBatch scratchOutBatch_;
  std::vector<uint16_t> scratchReclaimCandidates_;
  std::vector<DirectEventRecord> scratchDrainedEvents_;
  std::vector<std::string> scratchDrainedStrings_;
};

}  // namespace expo::sveltecore::jsi_bridge
