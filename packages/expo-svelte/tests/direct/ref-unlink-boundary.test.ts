import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Plugin } from "esbuild";
import { load, src, tests } from "../support/bundle.ts";
import { fakeHost } from "../support/fake-host.ts";

const host = fakeHost();

const BOUNDARY_FIXTURE = `<script lang="ts">
  let { onRefLog, onBoundaryError }: {
    onRefLog: (val: unknown) => void;
    onBoundaryError: (msg: string) => void;
  } = $props();

  let movingRef = $state<unknown>(null);
  let showBox = $state(false);
  let trip = $state(false);

  export function mountBoxAndCrashInSameFlush() {
    showBox = true;
    trip = true;
  }

  function maybeBoom(): string {
    if (trip) throw new Error("deliberate-sibling-boom");
    return "ok";
  }
</script>

<svelte:boundary onerror={(err) => { onBoundaryError(err instanceof Error ? err.message : String(err)); }}>
  {#if showBox}
    <native-view testID="box" ref={(h) => { movingRef = h; onRefLog(h); }} />
  {/if}
  {#if trip}
    <native-text>{maybeBoom()}</native-text>
  {/if}
  {#snippet failed(err)}
    <native-text testID="fallback">{err instanceof Error ? err.message : String(err)}</native-text>
  {/snippet}
</svelte:boundary>
`;

const TOGGLE_FIXTURE = `<script lang="ts">
  let { onRefLog }: {
    onRefLog: (val: unknown) => void;
  } = $props();

  let targetRef = $state<unknown>(null);
  let visible = $state(true);

  export function setVisible(next: boolean) {
    visible = next;
  }
</script>

{#if visible}
  <native-view testID="toggled" ref={(h) => { targetRef = h; onRefLog(h); }} />
{/if}
`;

type Mod = {
  BoundaryFixture: unknown;
  ToggleFixture: unknown;
  startSurface: (tag: number, component: unknown, props?: Record<string, unknown>) => Record<string, unknown>;
  stopSurface: (tag: number) => void;
  tick: () => Promise<void>;
  flushSync: (fn?: () => void) => void;
};

async function loadMod(): Promise<Mod> {
  const compileVirtual = async (source: string, filename: string) => {
    const { lowerPrimitives } = await import("../../src/lower.ts");
    const { compile } = await import("svelte/compiler");
    const { componentOptions } = await import("../../src/compile-options.ts");
    const lowered = lowerPrimitives(source, { filename, html: true, warn: () => {} });
    const out = compile(lowered, componentOptions(filename));
    return { contents: out.js.code, loader: "js" as const, resolveDir: tests };
  };

  const virtualPlugin: Plugin = {
    name: "ref-unlink-boundary-fixtures",
    setup(builder) {
      builder.onResolve({ filter: /^virtual:boundary-fixture\.svelte$/ }, () => ({
        path: resolve(tests, "direct/fixtures/boundary-virtual.svelte"),
      }));
      builder.onResolve({ filter: /^virtual:toggle-fixture\.svelte$/ }, () => ({
        path: resolve(tests, "direct/fixtures/toggle-virtual.svelte"),
      }));
      builder.onLoad({ filter: /boundary-virtual\.svelte$/ }, () =>
        compileVirtual(BOUNDARY_FIXTURE, "boundary-virtual.svelte"),
      );
      builder.onLoad({ filter: /toggle-virtual\.svelte$/ }, () =>
        compileVirtual(TOGGLE_FIXTURE, "toggle-virtual.svelte"),
      );
    },
  };

  return load<Mod>({
    plugins: [virtualPlugin],
    entry: `
      import BoundaryFixture from "virtual:boundary-fixture.svelte";
      import ToggleFixture from "virtual:toggle-fixture.svelte";
      import { startSurface, stopSurface } from ${JSON.stringify(src("runtime/host.ts"))};
      import { tick, flushSync } from "svelte";
      export { BoundaryFixture, ToggleFixture, startSurface, stopSurface, tick, flushSync };
    `,
  });
}

describe("DirectHost ref detach inside Svelte 5 BLOCK_EFFECT / <svelte:boundary>", () => {
  test("unlinking a pre-commit $state ref inside <svelte:boundary> teardown does not throw state_unsafe_mutation", async () => {
    const mod = await loadMod();
    const refLog: unknown[] = [];
    const boundaryErrors: string[] = [];

    const inst = mod.startSurface(911, mod.BoundaryFixture, {
      onRefLog: (val: unknown) => refLog.push(val),
      onBoundaryError: (msg: string) => boundaryErrors.push(msg),
    }) as { mountBoxAndCrashInSameFlush: () => void };

    try {
      await mod.tick();
      // Mount `box` (delivers earlyRef onto live surface before DirectHost flush) and throw in sibling inside the SAME Svelte flush:
      // `<svelte:boundary>` destroys `box` synchronously inside its BLOCK_EFFECT (`unlinkSink -> purgeUnmountedSubtree -> earlyFn(null)`).
      expect(() => {
        mod.flushSync(() => {
          inst.mountBoxAndCrashInSameFlush();
        });
      }).not.toThrow();

      await mod.tick();
      expect(boundaryErrors).toEqual(["deliberate-sibling-boom"]);
      expect(refLog.length).toBe(2);
      expect(refLog[0]).not.toBeNull();
      expect(refLog[1]).toBeNull();
      const fallback = host.nodes(911).find((n) => n.props.testID === "fallback");
      expect(fallback).toBeDefined();
    } finally {
      mod.stopSurface(911);
    }
  });

  test("unlinking a pre-commit $state ref via {#if} toggle and stopSurface never throws state_unsafe_mutation", async () => {
    const mod = await loadMod();
    const refLog: unknown[] = [];

    const inst = mod.startSurface(912, mod.ToggleFixture, {
      onRefLog: (val: unknown) => refLog.push(val),
    }) as { setVisible: (next: boolean) => void };
    try {
      await mod.tick();
      expect(refLog.length).toBe(1);
      expect(refLog[0]).not.toBeNull();

      // Hide and re-show and hide synchronously before DirectHost microtask flush so pre-commit earlyRef unlink fires inside BLOCK_EFFECT.
      expect(() => {
        mod.flushSync(() => inst.setVisible(false));
        mod.flushSync(() => inst.setVisible(true));
        mod.flushSync(() => inst.setVisible(false));
      }).not.toThrow();
      await mod.tick();

      // Verify clean attach/detach sequence ending in null.
      expect(refLog[refLog.length - 1]).toBeNull();
      expect(refLog.filter((v) => v !== null).length).toBeGreaterThanOrEqual(2);
      expect(refLog.filter((v) => v === null).length).toBeGreaterThanOrEqual(2);
    } finally {
      expect(() => mod.stopSurface(912)).not.toThrow();
    }
  });
});
