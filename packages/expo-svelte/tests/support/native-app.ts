import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import vm from "node:vm";
import { buildNativeBundle } from "../../src/vite-native/bundler.ts";
import type { SvelteNativeOptions } from "../../src/vite-native/options.ts";
import { tailwindDirectory } from "./css-project.ts";

const modules = resolve(import.meta.dirname, "../../../../node_modules");
const PACKAGES = ["@react-native", "expo", "expo-asset", "expo-constants", "expo-font", "expo-modules-core", "expo-updates", "hermes-compiler", "react-native", "svelte", "vite"];

/** A temporary app that shares the packages of this repository. */
export function nativeApp(files: Record<string, string | Buffer>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "expo-svelte-app-")));
  const write = (name: string, content: string | Buffer) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  };
  write("package.json", JSON.stringify({ name: "fixture", private: true, type: "module" }));
  mkdirSync(join(root, "node_modules"));
  for (const name of PACKAGES) symlinkSync(join(modules, name), join(root, "node_modules", name));
  symlinkSync(tailwindDirectory, join(root, "node_modules/tailwindcss"));
  for (const [name, content] of Object.entries(files)) write(name, content);

  /** What `src/entry.ts` leaves in `globalThis.RESULT` in a release build. */
  const run = async (platform: "android" | "ios", options: SvelteNativeOptions = {}): Promise<unknown> => {
    const { bundlePath } = await buildNativeBundle({
      root, platform, dev: false, bytecode: false, minify: false, entryFile: "src/entry.ts", loadViteConfig: false, ...options,
    });
    const sandbox: Record<string, unknown> = { console };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(readFileSync(bundlePath, "utf8"), sandbox);
    return JSON.parse(JSON.stringify(sandbox.RESULT ?? null));
  };
  return { root, write, run, remove: () => rmSync(root, { recursive: true, force: true }) };
}
