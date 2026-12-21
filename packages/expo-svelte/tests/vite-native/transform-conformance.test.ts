// Conformance Layers 2 & 3 (Transforms):
// Verifies Svelte 5 compilation, lowerWithMap error locations, Flow enum/keyof/readonly stripping,
// Hermes async-generator lowering, and HMR TS stripping (Worklets Babel pass evicted to `@expo-svelte/foreign`).
import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { resolveNativeOptions } from "../../src/vite-native/options.ts";
import { createNativeTransformPlugins, isFlowFile } from "../../src/vite-native/transform.ts";

const qaRoot = resolve(import.meta.dirname, "../../../../apps/qa");

function runPluginChain(
  plugins: ReturnType<typeof createNativeTransformPlugins>["plugins"],
  id: string,
  src: string,
): string {
  let code = src;
  for (const plugin of plugins) {
    const t = plugin.transform;
    if (!t) continue;
    const handler = typeof t === "function" ? t : t.handler;
    const filter = typeof t === "function" ? undefined : t.filter;
    if (filter?.id) {
      const idObj = filter.id as { include?: RegExp; exclude?: RegExp[] };
      if (idObj.include && !idObj.include.test(id)) continue;
      if (idObj.exclude?.some((re) => re.test(id))) continue;
    }
    if (filter?.code) {
      const codeObj = filter.code as { include?: RegExp };
      if (codeObj.include && !codeObj.include.test(code)) continue;
    }
    const out = (handler as (code: string, id: string) => { code?: string } | null | undefined).call({}, code, id);
    if (out && typeof out === "object" && typeof out.code === "string") code = out.code;
  }
  return code;
}

describe("Vite native transform conformance (Flow, Svelte 5, Async Generators, HMR)", () => {
  test("strips modern RN 0.89 Flow syntax (keyof, readonly interface, Flow enum)", () => {
    const opts = resolveNativeOptions({ root: qaRoot, platform: "android", dev: false, resetCache: true });
    const { plugins } = createNativeTransformPlugins(opts);
    const flowSrc = `/** @flow strict-local */
export enum Mode { Visible = 0, Hidden = 1 }
export interface Spec { readonly enabled?: boolean; }
export type Keys = keyof { a: number };
export function check(m: Mode): boolean { return m === Mode.Visible; }
`;
    const id = join(qaRoot, "node_modules/react-native/Libraries/TestFlow.js");
    expect(isFlowFile(id, flowSrc)).toBe(true);
    const out = runPluginChain(plugins, id, flowSrc);
    expect(out).not.toContain("interface Spec");
    expect(out).not.toContain("keyof");
    expect(out).toContain("Mode");
    expect(out).toContain("function check(m)");
  });

  test("strips Flow syntax from third-party npm .js files even when @flow pragma is omitted, without false-positiving on plain comments", () => {
    const opts = resolveNativeOptions({ root: qaRoot, platform: "android", dev: false, resetCache: true });
    const { plugins } = createNativeTransformPlugins(opts);
    const thirdPartyFlow = `import type { StyleProp } from "react-native";\nexport opaque type Token = string;\nexport function tag(x: Token): string { return x; }\n`;
    const thirdPartyId = join(qaRoot, "node_modules/some-rn-pkg/src/Token.js");
    expect(isFlowFile(thirdPartyId, thirdPartyFlow)).toBe(true);
    const out = runPluginChain(plugins, thirdPartyId, thirdPartyFlow);
    expect(out).not.toContain("opaque type");
    expect(out).toContain("function tag(x)");

    const plainJs = `// import type Foo from "bar"\nexport const ok = 1;\n`;
    expect(isFlowFile(thirdPartyId, plainJs)).toBe(false);
  });

  test("lowers ES2018 async generators for Hermes compatibility", () => {
    const opts = resolveNativeOptions({ root: qaRoot, platform: "android", dev: false, resetCache: true });
    const { plugins } = createNativeTransformPlugins(opts);
    const src = `export async function* stream(xs: number[]) { for (const x of xs) yield await Promise.resolve(x); }\n`;
    const out = runPluginChain(plugins, join(qaRoot, "src/stream.ts"), src);
    expect(out).not.toMatch(/async\s+function\s*\*/);
  });

  test("anti-theatre mutation: Svelte compile error reports exact original file, line, column, and code frame", () => {
    const opts = resolveNativeOptions({ root: qaRoot, platform: "android", dev: false, resetCache: true });
    const { plugins } = createNativeTransformPlugins(opts);
    const badMarkup = `<script lang="ts">\n  import { View } from "expo-svelte";\n</script>\n\n<View>\n  {@const x = 1}\n  {x}\n</View>\n`;
    let caught: (Error & { loc?: { line: number; column: number }; frame?: string }) | undefined;
    try {
      runPluginChain(plugins, join(qaRoot, "src/BadConst.svelte"), badMarkup);
    } catch (error) {
      caught = error as Error & { loc?: { line: number; column: number }; frame?: string };
    }
    expect(caught).toBeDefined();
    expect(caught?.message).toContain("{@const}");
    expect(caught?.loc?.line).toBe(6);
    expect(caught?.loc?.column).toBe(2);
    expect(caught?.frame).toContain("> 6 |   {@const x = 1}");
  });

  test("HMR re-transform of an edited .ts file with loop closure still strips TypeScript cleanly", () => {
    const opts = resolveNativeOptions({ root: qaRoot, platform: "android", dev: true, resetCache: true });
    const { plugins } = createNativeTransformPlugins(opts);
    const id = join(qaRoot, "src/hmr-edit-check.ts");
    const v1 = `export const run = (items: number[]): Array<() => number> => {
  const fns: Array<() => number> = [];
  for (let i: number = 0; i < items.length; i++) {
    fns.push(() => items[i]!);
  }
  return fns;
};\n`;
    const v2 = `export const run = (items: string[]): Array<() => string> => {
  const fns: Array<() => string> = [];
  for (let idx: number = 0; idx < items.length; idx++) {
    fns.push(() => items[idx]!);
  }
  return fns;
};\n`;
    const out1 = runPluginChain(plugins, id, v1);
    const out2 = runPluginChain(plugins, id, v2);
    expect(out1).not.toContain(": number");
    expect(out2).not.toContain(": string");
    expect(out2).toContain("idx");
  });
});
