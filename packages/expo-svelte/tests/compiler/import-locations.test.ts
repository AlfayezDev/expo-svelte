// Remapping AST locs back through esbuild/Svelte source maps must also remap Metro's `unstable_importDeclarationLocs`
// so ESM `import` and `export ... from` statements keep `isESMImport: true` (matching `"import"` in package `exports`
// instead of falling back to `"require"` and splitting dual CJS/ESM packages across `.svelte`, `.svelte.ts`, and `.ts`).
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

type Outcome = { filename: string; deps: Record<string, boolean> };

const root = "/work/apps/example";
const cases = {
  svelte: {
    filename: `${root}/src/routes/+layout.mobile.svelte`,
    src: `<script lang="ts">\n  import type { Snippet } from "svelte";\n  import { View } from "expo-svelte";\n  import { createProvider } from "dual-pkg/svelte";\n  let { children }: { children?: Snippet } = $props();\n  createProvider();\n</script>\n<View>{@render children?.()}</View>\n`,
  },
  svelteModule: {
    filename: `${root}/src/lib/data.svelte.ts`,
    src: `import type { Table } from "dual-pkg/types";\nexport interface Wrapper { id: number }\nimport { useTable } from "dual-pkg/svelte";\nexport const state = $state<Wrapper>({ id: 1 });\nexport function read(t: Table) { return useTable(t); }\n`,
  },
  typescript: {
    filename: `${root}/src/lib/client.ts`,
    src: `import type { Config } from "dual-pkg/types";\nexport interface Opts { cfg: Config }\nimport { connect } from "dual-pkg/svelte";\nexport { helper } from "dual-pkg/reexport";\nconst legacy = require("cjs-only-pkg");\nexport function boot(opts: Opts) { return [connect(opts.cfg), legacy]; }\n`,
  },
} as const;

const run = spawnSync(
  "node",
  [join(import.meta.dirname, "fixtures/import-locations-probe.ts"), JSON.stringify(Object.values(cases).map((entry) => ({ ...entry, root })))],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 120_000, env: { ...process.env, EXPO_SVELTE_RUNES: "" } },
);
if (run.status !== 0) throw new Error(`import-locations probe failed:\n${run.stderr.slice(-2000)}`);
const [svelteOut, svelteModuleOut, tsOut] = JSON.parse(run.stdout.trim().split("\n").at(-1) as string) as [Outcome, Outcome, Outcome];

test("ESM imports in .svelte, .svelte.ts, and .ts preserve isESMImport: true while require() stays false", () => {
  expect(svelteOut.deps["dual-pkg/svelte"]).toBe(true);
  expect(svelteOut.deps["expo-svelte"]).toBe(true);
  expect(svelteModuleOut.deps["dual-pkg/svelte"]).toBe(true);
  expect(tsOut.deps["dual-pkg/svelte"]).toBe(true);
  expect(tsOut.deps["dual-pkg/reexport"]).toBe(true);
  expect(tsOut.deps["cjs-only-pkg"]).toBe(false);
});
