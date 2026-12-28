import { expect, test } from "bun:test";
import { resolve } from "node:path";
import type { NativeNode } from "../../src/renderer.ts";
import { load as loadBundle, src } from "../support/bundle.ts";

type ListBundle = {
  root: NativeNode;
  start: (props: Record<string, unknown>) => Record<string, unknown>;
  tick: () => Promise<void>;
};

/** `<List>` mounted directly on the renderer (`<native-list>` single path): built once, evaluated afresh per test. */
const load = (fixture = "list-fixture.svelte") => loadBundle<ListBundle>({
  entry: `import Fixture from ${JSON.stringify(resolve(import.meta.dirname, "fixtures", fixture))};
    import renderer, {NativeNode} from ${JSON.stringify(src("renderer.ts"))};
    import {mount,tick} from 'svelte';
    export const root = new NativeNode('fragment');
    export const start = (props) => mount(Fixture, {target:root,renderer,props});
    export {tick};`,
  converters: false,
});

const nodes = (node: NativeNode): NativeNode[] => [node, ...node.getSnapshot().children.flatMap(nodes)];

function listHelpers(root: NativeNode) {
  const list = () => nodes(root).find((node) => node.name === "native-list") as NativeNode;
  const props = () => list().getSnapshot().props.nativeProps as Record<string, unknown> & {
    listConfig: {
      totalCount: number;
      estimatedItemDp: number;
      horizontal: boolean;
      alignToEnd: boolean;
      padStartDp: number;
      padEndDp: number;
      overscan: number;
      initialIndex: number;
    };
    onListRange: (event: unknown) => void;
    onLayout: (event: unknown) => void;
    ref: (handle: unknown) => void;
  };
  const ids = () => nodes(root).filter((node) => String(node.getSnapshot().props["data-id"] ?? "").startsWith("r")).map((node) => String(node.getSnapshot().props["data-id"]));
  const rowNode = (id: string) => nodes(root).find((node) => node.getSnapshot().props["data-id"] === id);
  const emitRange = (
    reqStart: number,
    reqEnd: number,
    firstVisible = reqStart,
    lastVisible = reqEnd,
    opts: { isAtEnd?: boolean; totalCount?: number; scrollOffset?: number; contentExtent?: number; viewport?: number } = {},
  ) => {
    const cfg = props().listConfig;
    const total = opts.totalCount ?? cfg.totalCount;
    const est = cfg.estimatedItemDp || 40;
    const viewport = opts.viewport ?? 400;
    const contentExtent = opts.contentExtent ?? total * est;
    const scrollOffset = opts.scrollOffset ?? firstVisible * est;
    props().onListRange({
      nativeEvent: {
        reqStart,
        reqEnd,
        firstVisible,
        lastVisible,
        isAtEnd: opts.isAtEnd ?? (lastVisible >= total - 1),
        totalCount: total,
        scrollOffset,
        contentExtent,
        viewport,
        velocity: 0,
      },
    });
  };
  return { list, props, ids, rowNode, emitRange };
}

test("native-list mounts initial window, updates on onListRange, preserves keyed rows, and fires onEndReached once per dataset", async () => {
  const result = await load();
  const root: NativeNode = result.root;
  const ends: number[] = [];
  const app = result.start({ count: 300, onEnd: () => ends.push(1) });
  await result.tick();
  const h = listHelpers(root);

  expect(h.list().name).toBe("native-list");
  expect(h.props().listConfig.totalCount).toBe(300);
  expect(h.props().listConfig.estimatedItemDp).toBe(40);
  expect(h.ids()).toHaveLength(16);

  const commands: unknown[] = [];
  h.props().ref({ dispatchCommand: (name: string, args: unknown[]) => commands.push([name, args]) });
  const r10 = h.rowNode("r10");

  h.emitRange(1, 18, 5, 14, { isAtEnd: false });
  await result.tick();
  expect(h.rowNode("r10")).toBe(r10);
  expect(h.ids()).toContain("r18");

  h.emitRange(96, 113, 100, 109, { isAtEnd: false });
  await result.tick();
  expect(h.ids()).toContain("r100");
  expect(h.ids()).not.toContain("r0");
  expect(ends).toHaveLength(0);

  h.emitRange(286, 299, 290, 299, { isAtEnd: true });
  await result.tick();
  expect(ends).toHaveLength(1);
  // Repeating at-end range for same items array does not double-fire onEndReached.
  h.emitRange(286, 299, 290, 299, { isAtEnd: true });
  expect(ends).toHaveLength(1);
  expect(h.ids()).toContain("r299");

  app.jump(50);
  app.jump(2);
  expect(commands).toEqual([["scrollToIndex", [50, 0, false]], ["scrollToIndex", [2, 0, false]]]);
});

test("rowHeights sets per-row axis dimension reactively and updates when height function changes (#93)", async () => {
  const result = await load();
  const app = result.start({ count: 12, rowHeight: null, growing: true });
  await result.tick();
  const h = listHelpers(result.root);

  const wrapperHeight = (id: string) =>
    ((h.rowNode(id)!.parent as NativeNode).getSnapshot().props.nativeStyle as { height?: number }).height;

  expect(wrapperHeight("r0")).toBe(40);
  expect(wrapperHeight("r1")).toBe(40);
  app.grow();
  await result.tick();
  expect(wrapperHeight("r0")).toBe(120);
  expect(wrapperHeight("r1")).toBe(40);

  app.setHeights((_item: unknown, index: number) => (index === 0 ? 60 : 45));
  await result.tick();
  expect(wrapperHeight("r0")).toBe(60);
  expect(wrapperHeight("r1")).toBe(45);
});

test("horizontal list sets listConfig.horizontal and applies width to row wrappers", async () => {
  const result = await load();
  const app = result.start({ count: 300, rowHeight: 40, horizontal: true });
  await result.tick();
  const h = listHelpers(result.root);

  expect(h.props().listConfig.horizontal).toBe(true);
  const wStyle = (h.rowNode("r5")!.parent as NativeNode).getSnapshot().props.nativeStyle as { width?: number };
  expect(wStyle.width).toBe(40);

  const commands: unknown[] = [];
  h.props().ref({ dispatchCommand: (name: string, args: unknown[]) => commands.push([name, args]) });
  app.jump(50);
  expect(commands).toEqual([["scrollToIndex", [50, 0, false]]]);
});

test("recycle mode reuses wrapper nodes in place across range updates with zero wrapper churn", async () => {
  const result = await load();
  result.start({ count: 200, rowHeight: 40, height: 400, recycle: true });
  await result.tick();
  const h = listHelpers(result.root);

  const wrappersBefore = h.list().getSnapshot().children;
  expect(wrappersBefore.length).toBeGreaterThanOrEqual(16);

  h.emitRange(80, 95, 84, 91, { isAtEnd: false });
  await result.tick();
  const wrappersAfter = h.list().getSnapshot().children;
  expect(wrappersAfter.length).toBe(wrappersBefore.length);
  for (let i = 0; i < wrappersBefore.length; i++) {
    expect(wrappersAfter[i]).toBe(wrappersBefore[i]);
  }
  expect(h.ids()).toContain("r80");
  expect(h.ids()).toContain("r95");
});

test("empty snippet mounts with role=3 when count is 0 and unmounts when rows arrive", async () => {
  const result = await load();
  const app = result.start({ count: 0 });
  await result.tick();
  const h = listHelpers(result.root);

  const emptyNode = h.rowNode("empty") ?? nodes(result.root).find((n) => n.getSnapshot().props["data-id"] === "empty");
  expect(emptyNode).toBeDefined();
  expect(((emptyNode!.parent as NativeNode).getSnapshot().props.listItem as { role: number }).role).toBe(3);

  app.setCount(10);
  await result.tick();
  expect(nodes(result.root).find((n) => n.getSnapshot().props["data-id"] === "empty")).toBeUndefined();
  expect(h.ids()).toHaveLength(10);
});

test("scrollToOffset and scrollToIndex queue before ref attaches and flush when ref binds, even from inside $derived", async () => {
  const result = await load("list-header-fixture.svelte");
  const app = result.start({ count: 30, initialScrollIndex: 8 });
  await result.tick();
  const h = listHelpers(result.root);

  // Calling scrollToOffset inside a $derived must not throw a state-mutation error.
  expect(() => app.askFromDerived()).not.toThrow();

  const commands: unknown[] = [];
  h.props().ref({ dispatchCommand: (name: string, args: unknown[]) => commands.push([name, args]) });
  expect(commands).toEqual([["scrollTo", [0, 200, false]]]);
});

test("onViewableItemsChanged reports entering and exiting visible rows from onListRange", async () => {
  const result = await load("list-header-fixture.svelte");
  const app = result.start({ count: 30, initialScrollIndex: 0 });
  await result.tick();
  const h = listHelpers(result.root);

  h.emitRange(0, 8, 0, 2, { isAtEnd: false });
  await result.tick();
  expect(app.viewedBatches().at(-1)).toEqual(["0", "1", "2"]);

  h.emitRange(4, 14, 6, 8, { isAtEnd: false });
  await result.tick();
  expect(app.viewedBatches().at(-1)).toEqual(["6", "7", "8"]);
});

test("stale pre-prepend onListRange with old totalCount is ignored", async () => {
  const result = await load();
  const app = result.start({ count: 100 });
  await result.tick();
  const h = listHelpers(result.root);

  h.emitRange(20, 35, 24, 31, { totalCount: 100 });
  await result.tick();
  expect(h.ids()).toContain("r20");

  app.prepend(10);
  await result.tick();
  // Stale event with totalCount=100 (before prepend -> 110) must be dropped.
  h.emitRange(0, 15, 0, 10, { totalCount: 100 });
  await result.tick();
  expect(h.ids()).not.toContain("r-10");
});

test("scrollToIndex uses viewport-aware window sizing without expanding recycle pool and ignores inner-subset shrink bounce (#182)", async () => {
  const result = await load();
  const app = result.start({ count: 1000, rowHeight: null, estimatedRowHeight: 184, height: 660, overscan: 5, recycle: true });
  await result.tick();
  const h = listHelpers(result.root);

  // Establish live viewport (660dp / 184dp = 4 visible rows + 1 = 5).
  const rowWrappers = () => h.list().getSnapshot().children.filter((c) => c.name === "native-view");
  h.emitRange(0, 12, 0, 3, { viewport: 660, totalCount: 1000 });
  await result.tick();
  const poolBefore = rowWrappers().length;

  // Jump to index 220 with viewPosition=0.1 (near top): should mount a tight ~16-row window, NOT 27 rows.
  (app.jump as (idx: number, vp?: number) => void)(220, 0.1);
  await result.tick();
  const poolAfterJump = rowWrappers().length;
  expect(poolAfterJump).toBeLessThanOrEqual(Math.max(poolBefore, 17));
  expect(h.ids()).toContain("r220");

  // Native pre-commit inner-subset onListRange ([216..225]) is strictly covered within slack: must NOT shrink/churn mounted slots.
  const idsBeforeSubset = h.ids();
  h.emitRange(216, 225, 220, 222, { viewport: 660, totalCount: 1000 });
  await result.tick();
  expect(h.ids()).toEqual(idsBeforeSubset);
});

test("initial native window scales with estimatedRowHeight and respects initialNumToRender without over-mounting 16 tall cards", async () => {
  const result = await load();
  // Tall feed cards (240dp) with flex:1 (no fixed height): must mount ~9 rows (not 16) so Frame 0 does not over-mount and immediately delete rows on first onListRange.
  result.start({ count: 30, rowHeight: null, estimatedRowHeight: 240, overscan: 4 });
  await result.tick();
  const h = listHelpers(result.root);
  const initialIds = h.ids();
  expect(initialIds.length).toBeLessThanOrEqual(10);
  expect(initialIds.length).toBeGreaterThanOrEqual(7);

  // First native range [0..6] (3 visible + 4 overscan) is covered within slack -> zero mount/unmount churn.
  h.emitRange(0, 6, 0, 2, { viewport: 760, totalCount: 30 });
  await result.tick();
  expect(h.ids()).toEqual(initialIds);
});
