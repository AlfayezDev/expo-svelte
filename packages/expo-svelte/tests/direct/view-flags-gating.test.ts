import { describe, expect, test } from "bun:test";
import { createDefaultDirectHostContext, DirectHost } from "../../src/direct/index.ts";
import { NativeNode } from "../../src/renderer.ts";
import { createDirectTestHost } from "../support/direct-host.ts";

function appendChild(parent: NativeNode, child: NativeNode) {
  child.parent = parent;
  if (parent.lastChild) {
    parent.lastChild.nextSibling = child;
    child.previousSibling = parent.lastChild;
  } else {
    parent.firstChild = child;
  }
  parent.lastChild = child;
  parent.childrenChanged();
}

describe("DirectHost listener-gated ViewFlags bits (image=8, scroll=16)", () => {
  test("encodes bit 3 for image load listeners and bit 4 for list/scroll listeners and clears on removal", () => {
    const testHost = createDirectTestHost();
    const installed = testHost.install();
    try {
      const ctx = createDefaultDirectHostContext(testHost.jsi);
      const host = new DirectHost(ctx);
      const root = new NativeNode("fragment");
      root.surfaceRoot = true;

      const plainImg = new NativeNode("element", "native-image");
      plainImg.setProp("source", { uri: "https://example.com/a.jpg" });

      const listenedImg = new NativeNode("element", "native-image");
      listenedImg.setProp("source", { uri: "https://example.com/b.jpg" });
      listenedImg.setProp("onLoad", () => {});

      const plainList = new NativeNode("element", "native-list");
      plainList.setProp("listConfig", { totalCount: 10, estimatedItemDp: 80 });

      const listenedList = new NativeNode("element", "native-list");
      listenedList.setProp("listConfig", { totalCount: 10, estimatedItemDp: 80 });
      listenedList.setProp("onScroll", () => {});

      const listenedScroll = new NativeNode("element", "native-scroll");
      listenedScroll.setProp("onMomentumScrollEnd", () => {});

      for (const n of [plainImg, listenedImg, plainList, listenedList, listenedScroll]) {
        appendChild(root, n);
      }

      host.startSurface(1, root, { widthDp: 390, heightDp: 844, density: 3, fontScale: 1, rtl: false });
      host.flushAll();

      const viewFlagsOf = (node: NativeNode): number => {
        const tag = (node.hostState as { tag: number }).tag;
        const found = testHost.nodes(1).find((n) => n.tag === tag);
        return typeof found?.props._viewFlags === "number" ? found.props._viewFlags : 0;
      };

      expect(viewFlagsOf(plainImg) & 8).toBe(0);
      expect(viewFlagsOf(listenedImg) & 8).toBe(8);
      expect(viewFlagsOf(plainList) & 16).toBe(0);
      expect(viewFlagsOf(listenedList) & 16).toBe(16);
      expect(viewFlagsOf(listenedScroll) & 16).toBe(16);

      // Removing listeners dynamically must clear the bit so native stops waking JS.
      listenedImg.setProp("onLoad", undefined);
      listenedList.setProp("onScroll", undefined);
      host.onInvalidate(listenedImg, "props");
      host.onInvalidate(listenedList, "props");
      host.flushAll();

      expect(viewFlagsOf(listenedImg) & 8).toBe(0);
      expect(viewFlagsOf(listenedList) & 16).toBe(0);

      // Adding onError / onScrollBeginDrag re-enables the respective bits.
      plainImg.setProp("onError", () => {});
      plainList.setProp("onScrollBeginDrag", () => {});
      host.onInvalidate(plainImg, "props");
      host.onInvalidate(plainList, "props");
      host.flushAll();

      expect(viewFlagsOf(plainImg) & 8).toBe(8);
      expect(viewFlagsOf(plainList) & 16).toBe(16);

      host.stopSurface(1);
    } finally {
      installed.restore();
    }
  });
});
