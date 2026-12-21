#pragma once

// Objective-C++ JSI entry points for iOS Direct Svelte Engine.
// Kept strictly in `project_header_files` (never exposed in `SvelteCore-umbrella.h`).

#include "DirectEngineCore.h"
#include "DirectEventRing.h"

#include <jsi/jsi.h>

#include <cstdint>
#include <string>

namespace expo::sveltecore::ios {

// Returns the process-global `DirectEngineCore` configured with `emitPixels = false` (iOS pt mode).
DirectEngineCore &directCoreSingleton() noexcept;

// Pushes a typed `DirectEventRecord` under L0 `gEventRingMutex` and invokes the wake callback OUTSIDE the lock.
void pushDirectEvent(const DirectEventRecord &ev, const std::string *strPayload = nullptr) noexcept;

}  // namespace expo::sveltecore::ios
