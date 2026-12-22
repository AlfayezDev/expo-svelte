#pragma once

namespace expo::svelteengine {

// Registers JNI native methods for shared C++20 `core/rules/*.h` engines
// (`MotionGraphCoreJni`, and in Phase 3 `GestureArenaCoreJni`, `ListAnchorCoreJni`, `SwipeRowCoreJni`).
void registerRulesJniNatives();

} // namespace expo::svelteengine
