import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Plugin } from "esbuild";
import { ResizeObserver as WebResizeObserver } from "../../src/resize-observer.web.ts";
import { load, src, tests } from "../support/bundle.ts";
import { fakeHost } from "../support/fake-host.ts";
import { flatten } from "../support/host.ts";

const host = fakeHost();

const FIXTURE = `<script lang="ts">
  let { onHandle }: { onHandle: (h: unknown) => void } = $props();
</script>
<native-view testID="box" ref={onHandle}></native-view>`;

type Mod = {
  Fixture: unknown;
  startSurface: (tag: number, component: unknown, props?: Record<string, unknown>) => void;
  stopSurface: (tag: number) => void;
  ExpoResizeObserver: typeof import("../../src/resize-observer.ts").ExpoResizeObserver;
  tick: () => Promise<void>;
};

async function loadMod(): Promise<Mod> {
  const virtualPlugin: Plugin = {
    name: "ro-fixture",
    setup(builder) {
      builder.onResolve({ filter: /^virtual:ro-fixture\.svelte$/ }, () => ({ path: resolve(tests, "renderer/fixtures/ro-virtual.svelte") }));
      builder.onLoad({ filter: /ro-virtual\.svelte$/ }, async () => {
        const { lowerPrimitives } = await import("../../src/lower.ts");
        const { compile } = await import("svelte/compiler");
        const { componentOptions } = await import("../../src/compile-options.ts");
        const lowered = lowerPrimitives(FIXTURE, { filename: "ro-virtual.svelte", html: true, warn: () => {} });
        const out = compile(lowered, componentOptions("ro-virtual.svelte"));
        return { contents: out.js.code, loader: "js", resolveDir: tests };
      });
    },
  };
  return load<Mod>({
    plugins: [virtualPlugin],
    entry: `
      import Fixture from "virtual:ro-fixture.svelte";
      import { startSurface, stopSurface } from ${JSON.stringify(src("fabric/host.ts"))};
      import { ExpoResizeObserver } from ${JSON.stringify(src("resize-observer.ts"))};
      import { tick } from "svelte";
      export { Fixture, startSurface, stopSurface, ExpoResizeObserver, tick };
    `,
  });
}

describe("ResizeObserver native HostHandle adapter & SSR web shim (#170)", () => {
  test("notifies microtask-batched layout updates on a HostHandle and cleans up on disconnect", async () => {
    const mod = await loadMod();
    let handle: unknown;
    mod.startSurface(170, mod.Fixture, { onHandle: (h: unknown) => { handle = h; } });
    try {
      expect(handle).toBeDefined();
      const box = flatten(host.roots[170]).find((n) => (n.props as { testID?: string }).testID === "box");
      expect(box).toBeDefined();

      const seen: { width: number; height: number }[] = [];
      const observer = new mod.ExpoResizeObserver((entries) => {
        for (const e of entries) seen.push({ width: e.contentRect.width, height: e.contentRect.height });
      });
      observer.observe(handle);
      await mod.tick();

      // Native onLayout updates reach observer cleanly.
      host.emit(box!.target, "topLayout", { layout: { x: 0, y: 0, width: 320, height: 180 } });
      await Promise.resolve();
      expect(seen).toEqual([{ width: 320, height: 180 }]);

      // Duplicate identical size is deduplicated.
      host.emit(box!.target, "topLayout", { layout: { x: 0, y: 0, width: 320, height: 180 } });
      await Promise.resolve();
      expect(seen).toHaveLength(1);

      // Changed size fires again.
      host.emit(box!.target, "topLayout", { layout: { x: 0, y: 0, width: 412, height: 220 } });
      await Promise.resolve();
      expect(seen).toEqual([{ width: 320, height: 180 }, { width: 412, height: 220 }]);

      // Disconnected observer ignores subsequent layouts.
      observer.disconnect();
      host.emit(box!.target, "topLayout", { layout: { x: 0, y: 0, width: 500, height: 300 } });
      await Promise.resolve();
      expect(seen).toHaveLength(2);
    } finally {
      mod.stopSurface(170);
    }
  });

  test("web ResizeObserver shim is SSR-safe when browser global is absent", () => {
    const obs = new WebResizeObserver(() => {});
    expect(() => {
      obs.observe({} as never);
      obs.unobserve({} as never);
      obs.disconnect();
    }).not.toThrow();
  });
});
