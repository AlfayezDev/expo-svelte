import { describe, expect, test } from "bun:test";
import { CommandWriter, Kind } from "../../src/direct/index.ts";
import { snapshotGlobals } from "./globals.ts";
import { createHost } from "./host.ts";
import { fakeHost } from "./fake-host.ts";

/** Every string-keyed own property of the global object with the parts of its descriptor a test can see change. */
const globalsOf = () => Object.fromEntries(Reflect.ownKeys(globalThis).filter((key): key is string => typeof key === "string").map((key) => {
  const { value, get, set, writable, enumerable, configurable } = Object.getOwnPropertyDescriptor(globalThis, key) as PropertyDescriptor;
  return [key, { value, get, set, writable, enumerable, configurable }];
}));
const scope = globalThis as Record<string, unknown>;
const initial = globalsOf();

describe("restore() returns the global object to how it was", () => {
  test("every global the Direct test host, the test and the bundle set is gone, and what they replaced or deleted is back", () => {
    scope.__kept = "as found";
    scope.__replaced = { was: true };
    scope.__deleted = 1;
    const before = globalsOf();
    const installed = createHost().install({ expo: {}, __DEV__: true, __harness: {}, global: "not the global object" });
    scope.__madeByABundle = 1;
    scope.__replaced = "something else";
    delete scope.__deleted;
    Object.defineProperty(globalThis, "__kept", { value: "frozen", writable: false, configurable: true });
    expect(scope.__svelteDirectEngine).toBeDefined();
    expect(globalsOf()).not.toEqual(before);

    installed.restore();
    expect(globalsOf()).toEqual(before);
    expect(scope.__replaced).toEqual({ was: true });
    expect(scope.__deleted).toBe(1);
    delete scope.__kept; delete scope.__replaced; delete scope.__deleted;
  });

  test("restoring twice, or after nothing was set, changes nothing", () => {
    const before = globalsOf();
    const installed = createHost().install();
    installed.restore();
    installed.restore();
    snapshotGlobals().restore();
    expect(globalsOf()).toEqual(before);
  });

  test("a host installed over another one gives it back, and the first restores what was there before both", () => {
    const before = globalsOf();
    const first = createHost();
    const second = createHost();
    const outer = first.install({ __marker: "first" });
    const inner = second.install({ __marker: "second" });
    expect(scope.__svelteDirectEngine).toBe(second.jsi);
    inner.restore();
    expect(scope.__svelteDirectEngine).toBe(first.jsi);
    expect(scope.__marker).toBe("first");
    outer.restore();
    expect(globalsOf()).toEqual(before);
  });
});

describe("fakeHost installs the Direct test host around each test of a file", () => {
  const host = fakeHost({ globals: { __probe: "set by the host" } });

  test("the Direct JSI host is on the global object while the test runs, with what the file asked for", () => {
    expect(scope.__svelteDirectEngine).toBe(host.jsi);
    expect(scope.__probe).toBe("set by the host");
    host.calls.push("left by the test");
    host.roots[1] = [];
    scope.__leak = "a test's own global";
  });

  test("the next test starts with the log and the surfaces empty and the leak gone", () => {
    expect(host.calls).toEqual([]);
    expect(host.roots).toEqual({});
    expect("__leak" in globalThis).toBe(false);
  });
});

// The file is loaded after the tests of the one before it ended, so `initial` is what the hosts of this file must leave behind.
test("nothing the block above or the tests before it set is left on the global object after them", () => {
  expect(globalsOf()).toEqual(initial);
});

describe("the Direct test host binding", () => {
  const mount = (host: ReturnType<typeof createHost>, root = 1) => {
    const w = new CommandWriter();
    w.createSurface(root, 360, 640, 2, 1, false);
    w.createNode(root, 0x40020000, 1, Kind.View);
    w.createNode(root, 0x40020002, 1, Kind.View);
    w.createNode(root, 0x40020004, 1, Kind.Text);
    w.setChildren(0x40020002, [0x40020004]);
    w.setChildren(0x40020000, [0x40020002]);
    w.setChildren(root, [0x40020000]);
    w.commit(root, 1);
    const snap = w.snapshot();
    host.jsi.submitBatch(snap.cmds, snap.cmdCount, snap.strings);
    return { view: host.roots[root]![0]!, text: host.roots[root]![0]!.children[0]! };
  };

  test("submits packed command batches and materializes the committed tree per surface", () => {
    const host = createHost();
    const { view } = mount(host);
    expect(host.roots[1]).toHaveLength(1);
    expect(host.roots[1]![0]!.tag).toBe(view.tag);
    expect(host.nodes(1).map((node) => node.name)).toEqual(["RCTView", "RCTText"]);
    expect(host.commits).toHaveLength(1);
    expect(host.calls).toEqual(["createSurface 1", "create RCTView", "create RCTView", "create RCTText", "completeRoot"]);
  });

  test("dispatches commands, logs setNativeProps, tracks layout rects, and drains emitted events", () => {
    const host = createHost();
    const { view } = mount(host);
    host.calls.length = 0;

    const commands: string[] = [];
    const origDispatch = host.fake.dispatchCommand;
    host.fake.dispatchCommand = (_node, command) => { commands.push(command); };
    (host.engineModule.dispatchCommand as (tag: number, cmd: string, args: unknown[]) => void)(view.tag, "focus", [1]);
    host.fake.dispatchCommand = origDispatch;
    expect(commands).toEqual(["focus"]);

    (host.engineModule.setNativeProps as (tag: number, props: Record<string, unknown>) => void)(view.tag, { a: 1 });
    expect(host.calls).toEqual([`setNativeProps ${view.tag} {"a":1}`]);

    let woke = 0;
    (host.engineModule.addListener as (e: string, fn: () => void) => { remove(): void })("directWake", () => { woke++; });
    host.emit(view.target, "topLayout", { layout: { x: 4, y: 8, width: 120, height: 48 } });
    expect(woke).toBe(1);
    expect(host.jsi.getBoundingClientRect(view.tag)).toEqual({ x: 4, y: 8, width: 120, height: 48 });
    expect(host.jsi.drainEvents()).toEqual([{ tag: view.tag, name: "layout", payload: { layout: { x: 4, y: 8, width: 120, height: 48 } } }]);
  });

  test("reset() clears shared calls, commits, rects, and surfaces", () => {
    const shared = ["engine told first"];
    const host = createHost({ calls: shared });
    mount(host);
    expect(host.calls).toBe(shared);
    host.reset();
    expect(shared).toEqual([]);
    expect(host.roots).toEqual({});
    expect(host.commits).toEqual([]);
  });
});
