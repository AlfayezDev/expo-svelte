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

}  // namespace expo::sveltecore::ios
