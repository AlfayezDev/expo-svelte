import { resolve } from "node:path";
import { expect, test } from "bun:test";
import { baseStubs, load, src } from "../support/bundle.ts";
import { fakeHost } from "../support/fake-host.ts";
import { settle } from "../support/host.ts";

/**
 * `ref` follows React's contract (SPEC.md, "Refs"): the handle when the element is built, `ref(null)` when it is destroyed, and when the
 * attribute changes the old callback hears null before the new one gets the handle. Svelte does not tell the host about a node that is
 * destroyed (a removal and a move are both an unlink), so the host finds the dead ones itself.
 */
fakeHost();

type App = { set(values: { show?: boolean; which?: number; order?: string[]; shotWhich?: number; shotShown?: boolean }): void; events(): unknown[][]; clear(): void };
type Loaded = {
  startSurface: typeof import("../../src/runtime/host.ts").startSurface;
  stopSurface: typeof import("../../src/runtime/host.ts").stopSurface;
  tick: () => Promise<void>;
  Fixture: never;
};

async function mount(root: number) {
  const loaded = await load<Loaded>({
    entry: `import Fixture from ${JSON.stringify(resolve(import.meta.dirname, "fixtures/refs-fixture.svelte"))};
      import { startSurface, stopSurface } from ${JSON.stringify(src("runtime/host.ts"))};
      import { tick } from 'svelte';
      export { startSurface, stopSurface, tick, Fixture };`,
    stubs: baseStubs("android"),
  });
  const app = loaded.startSurface(root, loaded.Fixture, {}) as App;
  return { app, loaded };
}
const sorted = (events: unknown[][]) => events.map((event) => event.map(String).join(":")).sort();

test("a ref hears null when its element is destroyed, once, with the subtree's refs", async () => {
  const { app, loaded } = await mount(150);
  expect(sorted(app.events())).toEqual(["a:handle", "child:handle", "w1:function", "x:handle", "y:handle", "z:handle"]);
  app.clear();
  app.set({ show: false });
  await settle(loaded);
  // The element and its child go together (the parent first, as React detaches).
  expect(app.events()).toEqual([["a", null], ["child", null]]);
  app.set({ show: true });
  await settle(loaded);
  app.clear();
  app.set({ show: false });
  await settle(loaded);
  await settle(loaded);
  expect(app.events()).toEqual([["a", null], ["child", null]]);
});

test("a changed ref: the old callback hears null, then the new one gets the handle; a removed ref hears null", async () => {
  const { app, loaded } = await mount(151);
  app.clear();
  app.set({ which: 1 });
  await settle(loaded);
  expect(app.events()).toEqual([["a", null], ["b", "handle"]]);
  app.clear();
  app.set({ which: 2 });
  await settle(loaded);
  expect(app.events()).toEqual([["b", null]]);
  app.clear();
  app.set({ which: 0 });
  await settle(loaded);
  expect(app.events()).toEqual([["a", "handle"]]);
});

test("moving an element is not destroying it, and removing one of a list nulls only that one", async () => {
  const { app, loaded } = await mount(152);
  app.clear();
  app.set({ order: ["z", "x", "y"] });
  await settle(loaded);
  expect(app.events()).toEqual([]);
  app.set({ order: ["z", "y"] });
  await settle(loaded);
  expect(app.events()).toEqual([["x", null]]);
});

test("stopping the surface nulls the refs that are left, once", async () => {
  const { app, loaded } = await mount(153);
  app.clear();
  loaded.stopSurface(153);
  await settle(loaded);
  await settle(loaded);
  expect(sorted(app.events())).toEqual(["a:null", "child:null", "w1:null", "x:null", "y:null", "z:null"]);
});

test("a component that wraps its ref: a new `ref` prop is called as the host calls any ref, and the callback that got the handle hears null at the end", async () => {
  const { app, loaded } = await mount(154);
  app.clear();
  app.set({ shotWhich: 1 });
  await settle(loaded);
  expect(app.events()).toEqual([["w1", null], ["w2", "function"]]);
  app.clear();
  app.set({ shotShown: false });
  await settle(loaded);
  await settle(loaded);
  expect(app.events()).toEqual([["w2", null]]);
});
