import { expect, test } from "bun:test";
import { resolve } from "node:path";
import type * as Driver from "../../../expo-svelte-foreign/src/bridge/fabric-island-driver.ts";
import type { NativeNode as Node } from "../../src/renderer.ts";
import { baseStubs, load, src } from "../support/bundle.ts";

type Shadow = { tag: number; name: string; children: Shadow[] };

/** Svelte leaves a space between two tags; React Native counts any text as a child, which put the next view of an Android parent past its end. */
test("a library's view has its elements as children, without the text between them, and a Text in a Text is a span of it", async () => {
  const roots: Shadow[] = [];
  Object.assign(globalThis, {
    nativeFabricUIManager: {
      createNode: (tag: number, name: string): Shadow => ({ tag, name, children: [] }),
      cloneNodeWithNewProps: (node: Shadow) => ({ ...node }),
      cloneNodeWithNewChildren: (node: Shadow) => ({ ...node, children: [] }),
      cloneNodeWithNewChildrenAndProps: (node: Shadow) => ({ ...node, children: [] }),
      appendChild: (parent: Shadow, child: Shadow) => (parent.children.push(child), parent),
      createChildSet: () => [],
      appendChildToSet: (set: Shadow[], child: Shadow) => void set.push(child),
      completeRoot: (_surface: number, set: Shadow[]) => void roots.splice(0, roots.length, ...set),
      registerEventHandler: () => {},
    },
  });
  const m = await load<typeof Driver & { NativeNode: typeof Node }>({
    entry: `export * from ${JSON.stringify(resolve(import.meta.dirname, "../../../expo-svelte-foreign/src/bridge/fabric-island-driver.ts"))};
      export { NativeNode } from ${JSON.stringify(src("renderer.ts"))};`,
    stubs: baseStubs(),
    converters: false,
  });
  const node = (kind: "element" | "text", value: string, ...children: Node[]): Node => {
    const made = new m.NativeNode(kind, kind === "element" ? value : "");
    if (kind === "text") made.setText(value);
    for (const child of children) {
      child.parent = made;
      child.previousSibling = made.lastChild;
      if (made.lastChild) made.lastChild.nextSibling = child;
      else made.firstChild = child;
      made.lastChild = child;
    }
    return made;
  };
  const words = node("element", "native-text", node("text", "a"), node("text", " "), node("element", "native-text", node("text", "b")));
  const box = node("element", "native-foreign", node("element", "native-view"), node("text", " "), words, node("text", "stray"), node("element", "native-view"));

  const driver = m.createFabricIslandDriver()!;
  driver.startForeignSurface(1, 0x20000000, "RCTView", { width: 10, height: 10 }, { slotTag: 5, hostSurfaceId: 1, node: box });
  driver.flush();

  const view = roots[0]!.children[0]!;
  expect(view.children.map((child) => child.name)).toEqual(["RCTView", "RCTText", "RCTView"]);
  expect(view.children[1]!.children.map((child) => child.name)).toEqual(["RCTRawText", "RCTRawText", "RCTVirtualText"]);
});
