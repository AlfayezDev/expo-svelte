import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startNativeDevServer } from "../../src/vite-native/dev-server.ts";
import { buildNativeBundle } from "../../src/vite-native/hermes.ts";
import { loadUserViteNativeConfig, partitionNativePlugins } from "../../src/vite-native/options.ts";

const repoRoot = resolve(import.meta.dirname, "../../../..");
const pkgRoot = resolve(import.meta.dirname, "../..");

function createFixtureWithNativePlugin(): { root: string; companionFile: string; manifestFile: string } {
  const root = mkdtempSync(join(tmpdir(), "expo-svelte-native-plugins-"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "native-plugins-fixture", private: true, type: "module" }));
  mkdirSync(join(root, "node_modules"), { recursive: true });
  for (const pkg of [
    "react-native",
    "@react-native",
    "hermes-compiler",
    "svelte",
    "expo",
    "expo-modules-core",
    "vite",
    "ws",
  ]) {
    const src = resolve(repoRoot, "node_modules", pkg);
    try {
      symlinkSync(src, join(root, "node_modules", pkg));
    } catch { /* optional */ }
  }
  symlinkSync(pkgRoot, join(root, "node_modules", "expo-svelte"));

  mkdirSync(join(root, "src"), { recursive: true });
  const companionFile = join(root, "src", "schema.txt");
  const manifestFile = join(root, "src", "db.stdb");
  writeFileSync(companionFile, "SCHEMA_V1");
  writeFileSync(manifestFile, JSON.stringify({ source: "./schema.txt" }));
  writeFileSync(
    join(root, "src", "entry.ts"),
    `import { SCHEMA_TOKEN } from "./db.stdb";\nexport const result = SCHEMA_TOKEN;\nglobalThis.__NATIVE_PLUGIN_OUT = SCHEMA_TOKEN;\n`,
  );

  writeFileSync(
    join(root, "vite.config.ts"),
    `import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expoSvelte } from "expo-svelte/vite";

function stdbPlugin() {
  return {
    name: "fixture-stdb",
    enforce: "pre" as const,
    load(this: { addWatchFile(id: string): void }, id: string) {
      const clean = id.split("?")[0];
      if (!clean.endsWith(".stdb")) return null;
      const spec = JSON.parse(readFileSync(clean, "utf8")) as { source: string };
      const target = resolve(dirname(clean), spec.source);
      this.addWatchFile(target);
      const token = readFileSync(target, "utf8").trim();
      if (token === "BROKEN") throw new Error("Simulated stdb compile failure");
      return { code: \`export const SCHEMA_TOKEN = \${JSON.stringify(token)};\\n\`, map: null };
    },
  };
}

export default {
  plugins: [
    stdbPlugin(),
    expoSvelte({
      kit: false,
      nativePlugins: [stdbPlugin()],
    }),
  ],
};
`,
  );

  return { root, companionFile, manifestFile };
}

describe("expoSvelte({ nativePlugins }) forwarding", () => {
  test("partitionNativePlugins honors apply and enforce order", () => {
    const pre = { name: "p-pre", enforce: "pre" as const };
    const normal = { name: "p-normal" };
    const post = { name: "p-post", enforce: "post" as const };
    const serveOnly = { name: "p-serve", apply: "serve" as const };
    const buildOnly = { name: "p-build", apply: "build" as const };

    const dev = partitionNativePlugins([post, buildOnly, normal, serveOnly, pre], "serve");
    expect(dev.pre.map((p) => p.name)).toEqual(["p-pre"]);
    expect(dev.normal.map((p) => p.name)).toEqual(["p-normal", "p-serve"]);
    expect(dev.post.map((p) => p.name)).toEqual(["p-post"]);

    const prod = partitionNativePlugins([post, buildOnly, normal, serveOnly, pre], "build");
    expect(prod.pre.map((p) => p.name)).toEqual(["p-pre"]);
    expect(prod.normal.map((p) => p.name)).toEqual(["p-build", "p-normal"]);
    expect(prod.post.map((p) => p.name)).toEqual(["p-post"]);
  });

  test("forwards nativePlugins from vite.config.ts into Rolldown bundle and dev server with addWatchFile HMR", async () => {
    const { root, companionFile, manifestFile } = createFixtureWithNativePlugin();
    let srv: Awaited<ReturnType<typeof startNativeDevServer>> | undefined;
    try {
      const loaded = await loadUserViteNativeConfig(root, "build");
      expect(loaded.nativePlugins.map((p) => p.name)).toEqual(["fixture-stdb"]);

      const built = await buildNativeBundle({
        root,
        platform: "android",
        dev: false,
        bytecode: false,
        minify: false,
        entryFile: "src/entry.ts",
      });
      const builtJs = readFileSync(built.bundlePath, "utf8");
      expect(builtJs).toContain("SCHEMA_V1");

      srv = await startNativeDevServer({
        root,
        port: 0,
        platforms: ["android"],
        entryFile: "src/entry.ts",
        devMiddleware: false,
      });
      const res = await fetch(`${srv.url}/index.bundle?platform=android`);
      expect(res.status).toBe(200);
      const devJs = await res.text();
      expect(devJs).toContain("SCHEMA_V1");

      const bundler = srv.bundlerFor("android");
      writeFileSync(companionFile, "SCHEMA_V2");
      const patch = await bundler.handleFileChange(companionFile);
      expect(patch).not.toBeNull();
      expect(patch?.modules.some((m) => m.id === manifestFile && m.code.includes("SCHEMA_V2"))).toBe(true);

      // Failed recompile must preserve watchDeps so the subsequent recovery save still triggers HMR.
      writeFileSync(companionFile, "BROKEN");
      await expect(bundler.handleFileChange(companionFile)).rejects.toThrow("Simulated stdb compile failure");

      writeFileSync(companionFile, "SCHEMA_V3_RECOVERED");
      const recovery = await bundler.handleFileChange(companionFile);
      expect(recovery).not.toBeNull();
      expect(recovery?.modules.some((m) => m.id === manifestFile && m.code.includes("SCHEMA_V3_RECOVERED"))).toBe(true);
    } finally {
      await srv?.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});
