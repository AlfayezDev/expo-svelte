# Preserve Direct Engine view class names in QA/smoke release builds so `SvelteEngine.inspect`
# reports `expo.modules.svelteengine.views.EngineBlur` and `EngineView` rather than R8-minified
# symbols (`nf0`, `ii0`). Excluded from the production build together with `svelte-qa-android`.
-keepnames class expo.modules.svelteengine.views.**
