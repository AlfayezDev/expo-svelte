import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type * as Driver from "../../../expo-svelte-foreign/src/bridge/fabric-island-driver.ts";
import { baseStubs, load } from "../support/bundle.ts";

const foreignRoot = resolve(import.meta.dirname, "../../../expo-svelte-foreign");

type ShadowNode = {
  tag: number;
  name: string;
  props: Record<string, unknown>;
  children: ShadowNode[];
};

describe("#205 items 7 & 8: @expo-svelte/foreign types exports and VideoView player:null unmount flush", () => {
  test("exports map includes 'types' pointing to existing TypeScript sources for '.', './svg', and './react'", () => {
    const manifest = JSON.parse(readFileSync(join(foreignRoot, "package.json"), "utf8")) as {
      exports: Record<string, string | Record<string, string>>;
    };
    for (const [subpath, expectedTypes] of [
      [".", "./src/index.ts"],
      ["./svg", "./src/svg.ts"],
      ["./react", "./src/react/index.ts"],
    ] as const) {
      const target = manifest.exports[subpath];
      expect(typeof target).toBe("object");
      if (typeof target === "object" && target !== null) {
        expect(target.types).toBe(expectedTypes);
        expect(existsSync(join(foreignRoot, target.types))).toBe(true);
      }
    }
  });

  test("stopForeignSurface flushes { player: null } onto ExpoVideo before prepareForeignUnmount and island teardown", async () => {
    const commits: Array<{ surfaceId: number; nodes: ShadowNode[] }> = [];
    const prepCalls: number[] = [];

    Object.assign(globalThis, {
      expo: {
        getViewConfig: (mod: string, view?: string) =>
          mod === "ExpoVideo" && view === "SurfaceVideoView"
            ? { validAttributes: { player: true, contentFit: true, nativeControls: true } }
            : null,
      },
      nativeFabricUIManager: {
        createNode: (tag: number, name: string, _surface: number, payload: Record<string, unknown> | null): ShadowNode => ({
          tag,
          name,
          props: { ...(payload ?? {}) },
          children: [],
        }),
        cloneNodeWithNewProps: (node: ShadowNode, payload: Record<string, unknown>): ShadowNode => ({
          ...node,
          props: { ...node.props, ...payload },
          children: [...node.children],
        }),
        cloneNodeWithNewChildren: (node: ShadowNode): ShadowNode => ({
          ...node,
          props: { ...node.props },
          children: [],
        }),
        cloneNodeWithNewChildrenAndProps: (node: ShadowNode, payload: Record<string, unknown>): ShadowNode => ({
          ...node,
          props: { ...node.props, ...payload },
          children: [],
        }),
        appendChild: (parent: ShadowNode, child: ShadowNode) => {
          parent.children.push(child);
        },
        createChildSet: () => [] as ShadowNode[],
        appendChildToSet: (set: ShadowNode[], child: ShadowNode) => {
          set.push(child);
        },
        completeRoot: (surfaceId: number, set: ShadowNode[]) => {
          commits.push({
            surfaceId,
            nodes: set.map((n) => ({ ...n, props: { ...n.props }, children: n.children.map((c) => ({ ...c, props: { ...c.props } })) })),
          });
        },
        registerEventHandler: () => {},
      },
    });

    const mod = await load<typeof Driver & { expoViewName: (m: string, v?: string) => string }>({
      entry: `export * from ${JSON.stringify(join(foreignRoot, "src/bridge/fabric-island-driver.ts"))};
        export { expoViewName } from ${JSON.stringify(join(foreignRoot, "src/foreign/foreign.ts"))};`,
      stubs: baseStubs(),
      converters: false,
    });

    const viewName = mod.expoViewName("ExpoVideo", "SurfaceVideoView");
    const driver = mod.createFabricIslandDriver({
      bindForeignSlot: () => true,
      prepareForeignUnmount: (slotTag) => {
        // Assert player: null commit already reached Fabric BEFORE prepareForeignUnmount runs!
        const lastVideo = commits.at(-1)?.nodes[0]?.children[0];
        expect(lastVideo?.props.player).toBeNull();
        prepCalls.push(slotTag);
        return true;
      },
    })!;

    driver.startForeignSurface(1, 0x20000000, viewName, { player: 77, contentFit: "cover" }, { slotTag: 5, hostSurfaceId: 1 });
    driver.flush();
    expect(commits.length).toBe(1);
    expect(commits[0]!.nodes[0]!.children[0]!.props.player).toBe(77);

    driver.stopForeignSurface(1, 0x20000000);
    expect(prepCalls).toEqual([5]);
    // Second commit (inside stopForeignSurface) flushed player: null before prepareForeignUnmount; final flush clears the island.
    expect(commits.length).toBe(2);
    expect(commits[1]!.nodes[0]!.children[0]!.props.player).toBeNull();

    driver.flush();
    expect(commits.length).toBe(3);
    expect(commits[2]!.nodes).toEqual([]);

    // Negative control: non-ExpoVideo views or already-null players do not emit an extra pre-teardown commit.
    const commitsBeforeNull = commits.length;
    driver.startForeignSurface(1, 0x20000002, viewName, { player: null }, { slotTag: 6, hostSurfaceId: 1 });
    driver.flush();
    expect(commits.length).toBe(commitsBeforeNull + 1);
    driver.stopForeignSurface(1, 0x20000002);
    expect(commits.length).toBe(commitsBeforeNull + 1);
  });
});
