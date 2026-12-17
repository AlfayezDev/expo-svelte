// Conformance Layers 2 & 3 (Transforms & Worklets Differential Oracle):
// Verifies Svelte 5 compilation, lowerWithMap error locations, Flow enum/keyof/readonly stripping,
// Hermes async-generator lowering, Worklets pre-filter 0-false-negative parity against Metro,
// and reactive-state-in-worklet guards.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { transformSync as babelTransformSync } from "@babel/core";
import { resolveNativeOptions } from "../../src/vite-native/options.ts";
import { createNativeTransformPlugins, isFlowFile, needsWorkletsTransform } from "../../src/vite-native/transform.ts";
import { vendoredRoot } from "../../src/vendored.ts";

const qaRoot = resolve(import.meta.dirname, "../../../../apps/qa");
const workletsPluginPath = join(vendoredRoot("react-native-worklets"), "plugin/index.js");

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

describe("Vite native transform conformance (Flow, Svelte 5, Worklets, Async Generators)", () => {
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

    // Anti-theatre: plain JS with Flow keywords only inside comments must NOT trigger Flow Babel.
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

  test("workletizes explicit worklets, Gesture builder callbacks, withTiming callbacks, and layout animation callbacks identically to Babel", () => {
    const opts = resolveNativeOptions({ root: qaRoot, platform: "android", dev: false, resetCache: true });
    const { plugins } = createNativeTransformPlugins(opts);

    const fixture = `
import { Gesture, withTiming, FadeIn } from "expo-svelte";
const offset = { value: 0 };
export const style = () => {
  "worklet";
  return { opacity: offset.value };
};
export const pan = Gesture.Pan().onUpdate((e) => {
  offset.value = e.translationX;
});
export const animate = () => withTiming(1, { duration: 120 }, (finished) => {
  if (finished) offset.value = 1;
});
export const enter = FadeIn.duration(200).withCallback((finished) => {
  if (finished) offset.value = 2;
});
`;
    expect(needsWorkletsTransform(fixture)).toBe(true);
    const viteOut = runPluginChain(plugins, join(qaRoot, "src/anim.ts"), fixture);
    const directBabel = babelTransformSync(fixture, {
      filename: join(qaRoot, "src/anim.ts"),
      babelrc: false,
      configFile: false,
      plugins: [[workletsPluginPath, { disableInlineStylesWarning: true }]],
    })!.code!;

    // Extract all `__workletHash` values from both outputs — must match 1:1!
    const hashes = (code: string) => [...code.matchAll(/__workletHash\s*=\s*(\d+)/g)].map((m) => m[1]);
    const viteHashes = hashes(viteOut);
    const babelHashes = hashes(directBabel);
    expect(viteHashes.length).toBeGreaterThanOrEqual(4);
    expect(viteHashes).toEqual(babelHashes);
  });

  test("anti-theatre mutation: Svelte worklet reading reactive $state fails loudly at transform time", () => {
    const opts = resolveNativeOptions({ root: qaRoot, platform: "android", dev: false, resetCache: true });
    const { plugins } = createNativeTransformPlugins(opts);
    const badSvelte = `<script lang="ts">
  import { View } from "expo-svelte";
  let count = $state(0);
  const bump = () => { count += 1; };
  const bad = () => {
    "worklet";
    return { opacity: count };
  };
</script>
<View animatedStyle={bad} onTouchEnd={bump} />
`;
    expect(() => runPluginChain(plugins, join(qaRoot, "src/BadWorklet.svelte"), badSvelte)).toThrow(/a worklet reads/);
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

  test("0-false-negative pre-filter audit on real expo-svelte animation/gesture modules", () => {
    const realFiles = [
      resolve(import.meta.dirname, "../../src/fabric/animation.ts"),
      resolve(import.meta.dirname, "../../src/gestures/index.ts"),
    ];
    for (const file of realFiles) {
      const code = readFileSync(file, "utf8");
      const babelOut = babelTransformSync(code, {
        filename: file,
        babelrc: false,
        configFile: false,
        parserOpts: { plugins: ["typescript", "jsx"] },
        plugins: [[workletsPluginPath, { disableInlineStylesWarning: true }]],
      })?.code ?? "";
      const hasWorkletOutput = babelOut.includes("__workletHash");
      if (hasWorkletOutput) {
        expect(needsWorkletsTransform(code), `pre-filter missed worklet file ${file}`).toBe(true);
      }
    }
  });

  test("HMR re-transform of an edited .ts file with worklet + loop closure still strips TypeScript cleanly", () => {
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
