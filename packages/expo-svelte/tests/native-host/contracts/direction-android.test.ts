import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

// `setDirection` writes React Native's `I18nUtil`, not the configuration, whose direction is the language's alone. An engine that read it turned an app in Arabic on a
// phone in English left to right at the next configuration change (the system's dark mode, the display size): only `Direction.kt` answers, and it asks `I18nUtil`.
const root = resolve(import.meta.dirname, "../../../native/svelte-core/android/src/main/java/expo/modules/svelteengine");
const sources = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".kt"));

test("the engine takes the layout direction from the app, never from the configuration", () => {
  const readers = sources.filter((file) => /onfig(uration)?\.layoutDirection/.test(readFileSync(resolve(root, file), "utf8")));
  expect(readers).toEqual([]);
  expect(readFileSync(resolve(root, "views/Direction.kt"), "utf8")).toContain("fun isRtlApp(context: Context): Boolean = I18nUtil.instance.isRTL(context)");
});

test("both reports of the surface's configuration carry that direction", () => {
  for (const file of ["MountingManager.kt", "views/EngineRoot.kt"]) {
    expect(readFileSync(resolve(root, file), "utf8"), relative(root, file)).toMatch(/val rtl = isRtl(App\(appContext\)|Layout\(\))/);
  }
});

test("cold start unconditionally resets stale I18nUtil allowRTL/forceRTL before app/OS locale resolution (#195)", () => {
  const modulesRoot = resolve(root, "..");
  const appearance = readFileSync(resolve(modulesRoot, "svelteappearance/SvelteAppearancePackage.kt"), "utf8");
  const engineMod = readFileSync(resolve(root, "SvelteEngineModule.kt"), "utf8");
  expect(appearance).toContain("I18nUtil.instance.allowRTL(application, true)");
  expect(appearance).toContain("I18nUtil.instance.forceRTL(application, false)");
  expect(engineMod).toContain("I18nUtil.instance.allowRTL(reactContext, true)");
  expect(engineMod).toContain("I18nUtil.instance.forceRTL(reactContext, false)");
  expect(engineMod).not.toMatch(/if\s*\([^)]*LabSwitches\.allowed[^)]*\)\s*\{[^}]*allowRTL\(reactContext,\s*true\)/);
});
