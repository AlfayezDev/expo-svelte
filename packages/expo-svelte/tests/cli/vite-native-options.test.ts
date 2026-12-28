import { afterEach, describe, expect, test } from "bun:test";
import { expoSvelte } from "../../src/vite.ts";
import { loadUserConfig } from "../../src/vite-native/options.ts";
import { createProject, type Project } from "../support/project.ts";

const projects: Project[] = [];
afterEach(() => {
  for (const project of projects.splice(0)) project.remove();
});

describe("#189: expoSvelte({ target: 'native' }) exposes _expoSvelteOptions to loadUserConfig()", () => {
  test("extracts css, lowerPackages, liveDirection, and nativePlugins from native-target vite.config.ts", async () => {
    const project = createProject(
      {
        "src/global.css": "@import 'tailwindcss';\n",
        "vite.config.ts": `
          import { expoSvelte } from ${JSON.stringify(new URL("../../src/vite.ts", import.meta.url).pathname)};
          const customNativePlugin = { name: "custom-native-plugin" };
          export default {
            plugins: [
              expoSvelte({
                target: "native",
                css: "src/global.css",
                lowerPackages: ["@lucide/svelte"],
                liveDirection: false,
                nativePlugins: [customNativePlugin],
              }),
            ],
          };
        `,
      },
      "vite-native-opts-",
    );
    projects.push(project);

    const directPlugin = expoSvelte({
      target: "native",
      css: "src/global.css",
      lowerPackages: ["@lucide/svelte"],
      liveDirection: false,
    }) as { name: string; _expoSvelteOptions?: Record<string, unknown> };
    expect(directPlugin.name).toBe("expo-svelte");
    expect(directPlugin._expoSvelteOptions).toEqual({
      target: "native",
      css: "src/global.css",
      lowerPackages: ["@lucide/svelte"],
      liveDirection: false,
    });

    const userConfig = await loadUserConfig(project.directory, "build");
    expect(userConfig.css).toBe("src/global.css");
    expect(userConfig.lowerPackages).toEqual(["@lucide/svelte"]);
    expect(userConfig.liveDirection).toBe(false);
    expect(userConfig.nativePlugins.map((p) => p.name)).toEqual(["custom-native-plugin"]);
  });

  test("negative/mutation check: omitting _expoSvelteOptions drops css, lowerPackages, liveDirection, and nativePlugins", async () => {
    const project = createProject(
      {
        "vite.config.ts": `
          export default {
            plugins: [{ name: "expo-svelte" }],
          };
        `,
      },
      "vite-native-opts-mutant-",
    );
    projects.push(project);

    const brokenConfig = await loadUserConfig(project.directory, "build");
    expect(brokenConfig.css).toBeUndefined();
    expect(brokenConfig.lowerPackages).toBeUndefined();
    expect(brokenConfig.liveDirection).toBeUndefined();
    expect(brokenConfig.nativePlugins).toEqual([]);
  });
});
