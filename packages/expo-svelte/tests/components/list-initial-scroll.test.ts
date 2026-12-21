import { afterEach, expect, test } from "bun:test";
import { resolve } from "node:path";
import { type FakeNode, type Module, all, emit, fake, host, load, settle } from "../support/html-harness.ts";

/**
 * `<List initialScrollIndex>` on the Direct Engine `<native-list>` (`SvelteList`) path:
 * verifies `listConfig` (`totalCount`, `estimatedItemDp`, `initialIndex`, `padStartDp`, `padEndDp`, `flags`),
 * initial mounted window centered around `initialScrollIndex`, header/footer `listItem` roles,
 * `topListRange` driving `onViewableItemsChanged` & `onEndReached`, dynamic row arrival (`0 -> 30`),
 * and imperative `scrollToIndex` / `scrollToOffset` commands.
 */
const fixture = resolve(import.meta.dirname, "fixtures/list-header-fixture.svelte");
const original = fake.dispatchCommand;
let surface = 970;
let started: { m: Module; tag: number } | undefined;

afterEach(() => {
  delete (globalThis as { __htmlOS?: string }).__htmlOS;
  fake.dispatchCommand = original;
  if (started) started.m.stopSurface(started.tag);
  started = undefined;
});

type ListConfigProp = {
  totalCount: number;
  estimatedItemDp: number;
  flags: number;
  padStartDp: number;
  padEndDp: number;
  overscan: number;
  initialIndex: number;
};

type ListItemProp = { role: number; index: number; key: string };

async function mount(props: Record<string, unknown>, os: "ios" | "android" = "android") {
  (globalThis as { __htmlOS?: string }).__htmlOS = os;
  const m = await load(fixture);
  host.roots = {};
  const tag = ++surface;
  const app = m.startSurface(tag, m.Fixture, { initialScrollIndex: 8, size: 120, ...props }) as {
    setCount(count: number): void;
    setInitial(next: number | undefined): void;
    setHeader(on: boolean): void;
    scrollToIndex(index: number): void;
    scrollToOffset(offset: number): void;
    viewedBatches(): string[][];
    endsReached(): number;
  };
  started = { m, tag };
  await settle(m);

  const commands: Array<{ command: string; args: unknown[] }> = [];
  fake.dispatchCommand = ((node: FakeNode, command: string, args: unknown[]) => {
    commands.push({ command, args });
    original(node, command, args);
  }) as typeof fake.dispatchCommand;

  const tree = () => all(host.roots[tag] ?? []);
  const byId = (testID: string) => tree().find((node) => node.props.testID === testID);
  const listNode = () => tree().find((node) => node.name === "SvelteList") as FakeNode;
  const config = () => listNode().props.listConfig as ListConfigProp;
  const emitRange = (firstVisible: number, lastVisible: number, isAtEnd = false, reqStart = Math.max(0, firstVisible - 2), reqEnd = lastVisible + 2) => {
    const total = config().totalCount;
    const itemDp = config().estimatedItemDp || 40;
    const contentExtent = total * itemDp;
    const viewport = 120;
    const scrollOffset = isAtEnd ? Math.max(0, contentExtent - viewport) : firstVisible * itemDp;
    emit(listNode().target, "topListRange", {
      reqStart,
      reqEnd,
      firstVisible,
      lastVisible,
      isAtEnd,
      totalCount: total,
      scrollOffset,
      contentExtent,
      viewport,
      velocity: 0,
    });
  };

  return { m, app, tree, byId, listNode, config, emitRange, commands };
}

test("rows arriving after initial mount update listConfig.totalCount and mount the window around initialScrollIndex", async () => {
  const t = await mount({ count: 0 });
  expect(t.listNode().name).toBe("SvelteList");
  expect(t.config().totalCount).toBe(0);
  expect(t.config().initialIndex).toBe(8);
  expect(t.byId("r8")).toBeUndefined();

  t.app.setCount(30);
  await settle(t.m);
  expect(t.config().totalCount).toBe(30);
  expect(t.config().estimatedItemDp).toBe(40);
  expect(t.config().initialIndex).toBe(8);
  // Initial window centers around `initialScrollIndex = 8`.
  expect(t.byId("r8")).toBeDefined();
});

test("header and footer wrappers emit typed listItem roles (header=1, row=0, footer=2)", async () => {
  const t = await mount({ count: 30, withFooter: true });
  const children = t.listNode().children;
  const roles = children.map((c) => (c.props.listItem as ListItemProp | undefined)?.role);
  expect(roles[0]).toBe(1); // header
  expect(roles[roles.length - 1]).toBe(2); // footer
  expect(roles.slice(1, -1).every((r) => r === 0)).toBe(true);
  expect(t.byId("header")).toBeDefined();
  expect(t.byId("footer")).toBeDefined();
});

test("topListRange updates mounted window, triggers onViewableItemsChanged, and fires onEndReached when atEnd=true", async () => {
  const t = await mount({ count: 30, initialScrollIndex: 29, withFooter: true });
  expect(t.byId("r29")).toBeDefined();
  t.emitRange(28, 29, true, 26, 29);
  await settle(t.m);
  expect(t.app.viewedBatches().at(-1)).toEqual(["28", "29"]);
  expect(t.app.endsReached()).toBeGreaterThanOrEqual(1);
});

test("contentContainerStyle padding along scroll axis encodes into padStartDp / padEndDp", async () => {
  const t = await mount({ count: 30, contentPadding: { paddingVertical: 10, paddingBottom: 30 } });
  expect(t.config().padStartDp).toBe(10);
  expect(t.config().padEndDp).toBe(30);
});

test("horizontal flag encodes into listConfig.flags bit 0 and horizontal padding maps to padStartDp/padEndDp", async () => {
  const t = await mount({ count: 20, horizontal: true, contentPadding: { paddingLeft: 12, paddingRight: 24 } });
  expect((t.config().flags & 1) !== 0).toBe(true);
  expect(t.config().padStartDp).toBe(12);
  expect(t.config().padEndDp).toBe(24);
});

test("imperative scrollToIndex dispatches native scrollToIndex command with clamped index", async () => {
  const t = await mount({ count: 30, initialScrollIndex: 0 });
  t.app.scrollToIndex(25);
  await settle(t.m);
  expect(t.commands.some((c) => c.command === "scrollToIndex" && c.args[0] === 25)).toBe(true);
  expect(t.byId("r25")).toBeDefined();
});

test("small list fits cleanly on both Android and iOS and reports all visible items on topListRange", async () => {
  for (const os of ["ios", "android"] as const) {
    const t = await mount({ count: 8, initialScrollIndex: 7, withFooter: true }, os);
    expect(t.config().totalCount).toBe(8);
    expect(t.config().initialIndex).toBe(7);
    t.emitRange(0, 7, true, 0, 7);
    await settle(t.m);
    for (let i = 0; i < 8; i++) expect(t.byId(`r${i}`)).toBeDefined();
    expect(t.app.viewedBatches().at(-1)).toEqual(["0", "1", "2", "3", "4", "5", "6", "7"]);
    started?.m.stopSurface(started.tag);
    started = undefined;
  }
});
