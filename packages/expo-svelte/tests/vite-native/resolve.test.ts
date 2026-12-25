/** Which files the imports of an app mean: the policy of the adapter, and the values that end up in a real bundle. */
import { afterAll, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { sourceFile } from "../../src/package-root.ts";
import { resolveSvelteOptions, type SvelteNativeOptions } from "../../src/vite-native/options.ts";
import { createSvelteResolver, LITE_REACT_NATIVE, VIRTUAL_ENV_PUBLIC, VIRTUAL_EXPO_CRYPTO, VIRTUAL_ROUTES } from "../../src/vite-native/resolve.ts";
import { nativeApp } from "../support/native-app.ts";

const apps = resolve(import.meta.dirname, "../../../../apps");
const qa = join(apps, "qa");
const example = join(apps, "example");
const android = { platform: "android" } as const;
const resolver = (root: string, options: SvelteNativeOptions = {}) => createSvelteResolver(resolveSvelteOptions({ ...options, root }));
const reactNative = (file: string) => resolve(apps, "../node_modules/react-native/Libraries", file);

describe("policy", () => {
  const { resolveId, resolveFile } = resolver(qa);
  const page = join(qa, "src/a.ts");

  test("SvelteKit, Svelte and the library's own modules", () => {
    const expected: Record<string, string> = {
      "esm-env": "environment.ts",
      "svelte/reactivity/window": "reactivity-window.ts",
      "$app/navigation": "kit/navigation.ts",
      "$app/state": "kit/state.ts",
      "$app/env": "kit/env.ts",
      "$app/paths": "kit/paths.ts",
      [LITE_REACT_NATIVE]: "runtime/react-native-lite.ts",
    };
    for (const [source, file] of Object.entries(expected)) expect(resolveId(source, page, android)).toBe(sourceFile(file));
    expect(resolveId("$env/static/public", page, android)).toBe(VIRTUAL_ENV_PUBLIC);
    expect(resolveId("expo-svelte/routes", page, android)).toBe(VIRTUAL_ROUTES);
    expect(resolveId("svelte", page, android)).toContain("index-client");
  });

  test("`react-native` is the small one in Expo's packages, and React Native in the app", () => {
    expect(resolveId("react-native", "/app/node_modules/expo-file-system/build/index.js", android)).toBe(sourceFile("runtime/react-native-lite.ts"));
    expect(resolveId("react-native", page, android)).toBeNull();
  });

  test("the parts of React Native that start React", () => {
    expect(resolveFile(reactNative("ReactNative/AppRegistry.js"), page, android)).toBe(sourceFile("runtime/app-registry.ts"));
    expect(resolveFile(reactNative("Core/InitializeCore.js"), page, android)).toBe(sourceFile("init.ts"));
  });

  test("server-only modules are refused", () => {
    for (const source of ["$app/server", "$env/static/private"]) expect(() => resolveId(source, page, android)).toThrow(/Server-only import/);
    expect(() => resolveFile(join(qa, "src/secret.server.ts"), page, android)).toThrow(/Server-only file/);
  });

  test("crypto comes from `react-native-quick-crypto`, unless the app has `expo-crypto`", () => {
    expect(resolveId("node:crypto", page, android)).toContain("react-native-quick-crypto");
    expect(resolver(example).resolveId("expo-crypto", join(example, "src/a.ts"), android)).toBe(VIRTUAL_EXPO_CRYPTO);
    expect(resolver(example, { expoCrypto: false }).resolveId("expo-crypto", join(example, "src/a.ts"), android)).toBeNull();
  });

  test("the live direction shims, also when the app does not list their package", () => {
    const i18n = reactNative("ReactNative/I18nManager.js");
    const shim = resolver(example).resolveFile(i18n, join(example, "src/a.ts"), android);
    expect(shim).toEndWith("src/shims/I18nManager.js");
    expect(resolver(example).resolveFile(i18n, shim!, android)).toBeNull();
    expect(resolver(example, { liveDirection: false }).resolveFile(i18n, join(example, "src/a.ts"), android)).toBeNull();
  });
});

describe("bundles", () => {
  const value = (text: string) => `export const value = ${JSON.stringify(text)};\n`;
  const app = nativeApp({
    "src/entry.ts": `
import { value as extensionless } from "./tag";
import { value as explicit } from "./tag.ts";
import { value as onlyVariants } from "./only.ts";
import { value as scriptBesideRunes } from "./push";
import { value as runesBesideScript } from "./push.svelte";
import { value as runesVariant } from "./store.svelte";
import { value as runesVariantExplicit } from "./store.svelte.ts";
import { value as besideComponent } from "./text";
import { value as split } from "split-package";
import { value as npmExplicit } from "explicit-package";
import { value as mapped } from "mapped-package";
import { API } from "$env/static/public";
globalThis.RESULT = { extensionless, explicit, onlyVariants, scriptBesideRunes, runesBesideScript, runesVariant, runesVariantExplicit, besideComponent, split, npmExplicit, mapped, API };
`,
    "src/tag.ts": value("base"),
    "src/tag.native.ts": value("native"),
    // A variant that imports the file it stands for gets the next one: `.native`, then the file itself.
    "src/tag.android.ts": `import { value as base } from "./tag.ts";\nexport const value = "android over " + base;\n`,
    "src/only.android.ts": value("android"),
    "src/only.ios.ts": value("ios"),
    "src/push.ts": value("script"),
    "src/push.svelte.ts": value("runes"),
    "src/store.svelte.ts": value("base"),
    "src/store.native.svelte.ts": `import { value as base } from "./store.svelte";\nexport const value = "native over " + base;\n`,
    "src/text.ts": value("script"),
    "src/Text.svelte": `<script>import { value } from "./text";</script>`,
    "node_modules/split-package/package.json": JSON.stringify({ name: "split-package", main: "./build/index" }),
    "node_modules/split-package/build/index.android.js": value("android"),
    "node_modules/split-package/build/index.ios.js": value("ios"),
    // As in Metro, an import with an extension means that file.
    "node_modules/explicit-package/package.json": JSON.stringify({ name: "explicit-package", main: "./index.js" }),
    "node_modules/explicit-package/index.js": value("base"),
    "node_modules/explicit-package/index.android.js": value("android"),
    "node_modules/mapped-package/package.json": JSON.stringify({
      name: "mapped-package",
      main: "./index.js",
      browser: { "./transport.js": "./browser.js" },
      "react-native": { "./transport.js": "./native.js" },
    }),
    "node_modules/mapped-package/index.js": `export * from "./transport.js";\n`,
    "node_modules/mapped-package/transport.js": value("node"),
    "node_modules/mapped-package/browser.js": value("browser"),
    "node_modules/mapped-package/native.js": value("native"),
  });
  afterAll(app.remove);

  const shared = {
    scriptBesideRunes: "script",
    runesBesideScript: "runes",
    runesVariant: "native over base",
    runesVariantExplicit: "native over base",
    besideComponent: "script",
    npmExplicit: "base",
    mapped: "native",
    API: "https://api.example.test",
  };
  const env = { API: shared.API };

  test("Android", async () => {
    const tag = "android over native";
    expect(await app.run("android", { env })).toEqual({ ...shared, extensionless: tag, explicit: tag, onlyVariants: "android", split: "android" });
  });

  test("iOS", async () => {
    expect(await app.run("ios", { env })).toEqual({ ...shared, extensionless: "native", explicit: "native", onlyVariants: "ios", split: "ios" });
  });
});
