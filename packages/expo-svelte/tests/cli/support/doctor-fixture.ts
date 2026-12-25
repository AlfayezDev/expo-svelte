import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { peerVersion } from "../../support/versions.ts";

/**
 * A fake app for `expo-svelte doctor`: a directory with a package.json, Vite and Expo configs,
 * and a `node_modules` holding stubs of the library's peers.
 */
export const repository = resolve(import.meta.dirname, "../../../../..");

export const library = JSON.parse(readFileSync(join(repository, "packages/expo-svelte/package.json"), "utf8")) as {
  name: string;
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  peerDependenciesMeta: Record<string, { optional?: boolean }>;
};

export type FakeApp = {
  /** Packages left out of node_modules. */
  without?: readonly string[];
  /** Installed versions that differ from the peer's range. */
  versions?: Record<string, string>;
  /** Files written over the generated ones, by path from the app (a `null` removes a generated file). */
  files?: Record<string, string | null>;
  /** A Svelte before custom renderers (5.59.0): no ./renderer export. */
  oldSvelte?: boolean;
};

/** A version a peer's range names; for `*` (any version, as `@babel/core` is asked for) the one the repository has installed. */
const concreteVersion = (range: string) => (range === "*" ? "7.29.7" : range.replace(/^[~^]/, ""));

export function makeFakeApp(options: FakeApp = {}): string {
  const root = mkdtempSync(join(tmpdir(), "doctor-app-"));
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const without = new Set(options.without ?? []);
  const version = (name: string, wanted: string) => options.versions?.[name] ?? wanted;
  const stub = (name: string, wanted: string, extra: Record<string, unknown> = {}) => {
    if (!without.has(name)) put(`node_modules/${name}/package.json`, JSON.stringify({ name, version: version(name, wanted), ...extra }));
  };

  for (const [name, range] of Object.entries(library.peerDependencies)) {
    if (name === "svelte") continue;
    stub(name, concreteVersion(range));
  }
  // The runtime `polyfills.ts` imports from expo by path.
  if (!without.has("expo")) for (const file of ["index.ts", "runtime.native.ts"]) put(`node_modules/expo/src/winter/${file}`, "export {};\n");
  stub("svelte", peerVersion("svelte"), options.oldSvelte ? { exports: { ".": "./src/index.js" } } : { exports: { ".": "./src/index.js", "./renderer": { default: "./src/renderer/index.js" } } });
  put("node_modules/svelte/src/compiler/validate-options.js", options.oldSvelte ? "export const options = {};\n" : "export const options = { experimental: { customRenderer: true } };\n");
  if (!options.oldSvelte) put("node_modules/svelte/src/renderer/index.js", "export {};\n");

  put("package.json", JSON.stringify({ name: "fake-app", version: "1.0.0", dependencies: { [library.name]: "*" } }));
  put("vite.config.ts", `import { expoSvelte } from "${library.name}/vite";\nexport default { plugins: [expoSvelte()] };\n`);
  put("app.json", JSON.stringify({ expo: { name: "fake", plugins: [[library.name, {}]] } }));
  put("pnpm-workspace.yaml", "packages: []\n");
  for (const [path, text] of Object.entries(options.files ?? {})) {
    if (text === null) rmSync(join(root, path), { force: true });
    else put(path, text);
  }
  return root;
}
