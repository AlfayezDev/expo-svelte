#pragma once

namespace expo::svelteengine {

// Direct Engine JNI event entry points (`ViewEvents` + `NavEvents`) routed strictly through `DirectEventRing`.
void registerViewEventNatives();
void registerNavEventNatives();

} // namespace expo::svelteengine
