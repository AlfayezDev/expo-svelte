// The Vite native transform pipeline on the files remote functions involve: the server module of a remote function
// is replaced by client stubs before the bundler reads its imports, and SvelteKit's client files get their globals.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { kitRoot } from "../../src/remote/transform.ts";
import { resolveNativeOptions } from "../../src/vite-native/options.ts";
import { createNativeTransformPlugins } from "../../src/vite-native/transform.ts";

function collectImports(code: string): string[] {
  const out = new Set<string>();
  for (const m of code.matchAll(/(?:\bfrom\s+|\bimport\s+)(["'])([^"']+)\1/g)) {
    if (m[2]) out.add(m[2]);
  }
  return [...out];
}

async function run(cases: { filename: string; src?: string; root: string }[]): Promise<{ filename: string; dependencies: string[] }[]> {
  const out: { filename: string; dependencies: string[] }[] = [];
  for (const item of cases) {
    const plugins = createNativeTransformPlugins(
      resolveNativeOptions({ root: item.root, platform: "android", dev: false, resetCache: true }),
    ).plugins;
    let code = item.src ?? readFileSync(item.filename, "utf8");
    for (const plugin of plugins) {
      const hook = typeof plugin.transform === "function" ? plugin.transform : plugin.transform?.handler;
      if (!hook) continue;
      const res = await (hook as (code: string, id: string) => unknown)(code, item.filename);
      if (typeof res === "string") code = res;
      else if (res && typeof res === "object" && "code" in res && typeof (res as { code?: unknown }).code === "string") {
        code = (res as { code: string }).code;
      }
    }
    out.push({ filename: item.filename, dependencies: collectImports(code) });
  }
  return out;
}

test("a remote module's imports are the runtime's alone: $app/server and the server code never reach the bundle", async () => {
  const root = "/work/apps/qa";
  const server = `import { query, command } from "$app/server";\nimport { db } from "$lib/server/db";\nimport * as v from "valibot";\nexport const list = query(async () => db.all());\nexport const add = command(v.string(), async (name) => db.add(name));\n`;
  const [remote, ordinary] = await run([
    { filename: `${root}/src/lib/data.remote.ts`, src: server, root },
    { filename: `${root}/src/lib/data.ts`, src: `import { db } from "$lib/server/db";\nexport const x = db;\n`, root },
  ]);
  expect(remote!.dependencies.filter((dependency) => !dependency.startsWith("@babel/runtime"))).toEqual(["expo-svelte/remote/runtime"]);
  // Only remote modules are replaced.
  expect(ordinary!.dependencies).toContain("$lib/server/db");
  // The same module under another name is not one.
  expect((await run([{ filename: `${root}/src/lib/data.remotes.ts`, src: server, root }]))[0]!.dependencies).toContain("$app/server");
});

test("SvelteKit's client files import their globals from the package, and files outside the list are untouched", async () => {
  const kit = kitRoot();
  const root = "/work/apps/qa";
  const [shared, iterator, formUtils, transport] = await run([
    { filename: join(kit, "src/runtime/client/remote-functions/shared.svelte.js"), root },
    { filename: join(kit, "src/runtime/client/remote-functions/query-live/iterator.js"), root },
    { filename: join(kit, "src/runtime/form-utils.js"), root },
    { filename: join(kit, "src/runtime/app/internal/transport.js"), root },
  ]);
  for (const file of [shared!, iterator!]) expect(file.dependencies).toContain("expo-svelte/remote/globals");
  expect(formUtils!.dependencies).toContain("expo-svelte/remote/globals");
  expect(transport!.dependencies).not.toContain("expo-svelte/remote/globals");
  // The relative imports are still SvelteKit's (the resolver redirects the ones that are shims).
  expect(shared!.dependencies).toContain("../client.js");
  expect(shared!.dependencies).toContain("#app/state/client");
});

test("a .svelte.ts module of a package under node_modules is compiled by Svelte as JavaScript: the library's own router.svelte.ts is one, in every app that installs it", async () => {
  const root = "/work/app";
  // The types are stripped before Svelte's module compiler, which reads JavaScript, sees the file; the path under node_modules makes no difference to it.
  const source = "let count: number = $state(0);\nexport function bump(by: number = 1): number {\n  count += by;\n  return count;\n}\n";
  const [installed, own] = await run([
    { filename: `${root}/node_modules/expo-svelte/src/counter.svelte.ts`, src: source, root },
    { filename: `${root}/src/lib/counter.svelte.ts`, src: source, root },
  ]);
  expect(installed!.dependencies).toContain("svelte/internal/client");
  expect(installed!.dependencies).toEqual(own!.dependencies);
  // The real files, at the path an install puts them at.
  const sources = ["router.svelte.ts", "insets.svelte.ts"].map((name) => ({ filename: `${root}/node_modules/expo-svelte/src/${name}`, src: readFileSync(join(import.meta.dirname, "../../src", name), "utf8"), root }));
  for (const result of await run(sources)) expect(result.dependencies).toContain("svelte/internal/client");
});
