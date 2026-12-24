import { describe, expect, test } from "bun:test";
import { createDefaultDirectHostContext, DirectHost } from "../../src/direct/index.ts";
import { NativeNode } from "../../src/renderer.ts";
import { createDirectTestHost } from "../support/direct-host.ts";

describe("DirectHost Phase 0 zero-alloc hot paths (lazy hostState + zero-clone style defaults)", () => {
  test("does not eagerly construct hostState on reconcile and preserves style identity on fast paths", () => {
    const testHost = createDirectTestHost();
    const installed = testHost.install();
    try {
      const ctx = createDefaultDirectHostContext(testHost.jsi);
      const host = new DirectHost(ctx);
      let reads = 0;
      const origRead = host.readHostState.bind(host);
      host.readHostState = (n: NativeNode) => {
        reads++;
        return origRead(n);
      };

      const root = new NativeNode("fragment");
      root.surfaceRoot = true;

      const scrollStyle = { flex: 1, backgroundColor: "#112233" };
      const scroll = new NativeNode("element", "native-scroll");
      scroll.setProp("style", scrollStyle);

      const unstyledScroll = new NativeNode("element", "native-scroll");
      const unstyledScroll2 = new NativeNode("element", "native-scroll");
      const horizScroll = new NativeNode("element", "native-scroll");
      horizScroll.setProp("horizontal", true);
      const horizScroll2 = new NativeNode("element", "native-scroll");
      horizScroll2.setProp("horizontal", true);

      const inputStyle = { height: 44, paddingHorizontal: 12 };
      const input = new NativeNode("element", "native-input");
      input.setProp("style", inputStyle);
      input.setProp("secureTextEntry", true);

      const spinner = new NativeNode("element", "native-progress");
      const spinner2 = new NativeNode("element", "native-progress");
      const spinnerLarge = new NativeNode("element", "native-progress");
      spinnerLarge.setProp("size", "large");
      const spinnerLarge2 = new NativeNode("element", "native-progress");
      spinnerLarge2.setProp("size", "large");

      const appendChild = (parent: NativeNode, child: NativeNode) => {
        child.parent = parent;
        if (parent.lastChild) {
          parent.lastChild.nextSibling = child;
          child.previousSibling = parent.lastChild;
        } else {
          parent.firstChild = child;
        }
        parent.lastChild = child;
        parent.childrenChanged();
      };
      appendChild(root, scroll);
      appendChild(root, unstyledScroll);
      appendChild(root, unstyledScroll2);
      appendChild(root, horizScroll);
      appendChild(root, horizScroll2);
      appendChild(root, input);
      appendChild(root, spinner);
      appendChild(root, spinner2);
      appendChild(root, spinnerLarge);
      appendChild(root, spinnerLarge2);

      host.startSurface(1, root, { widthDp: 390, heightDp: 844, density: 3, fontScale: 1, rtl: false });
      host.flushAll();

      // Reconcile must NEVER eagerly build hostState inspection snapshots!
      expect(reads).toBe(0);

      // Reading hostState lazily constructs accurate snapshots AND preserves exact style references (zero clones).
      const scrollBuilt = scroll.hostState as { viewName: string; props: { style: unknown } };
      expect(reads).toBe(1);
      expect(scrollBuilt.viewName).toBe("RCTScrollView");
      expect(scrollBuilt.props.style).toBe(scrollStyle);

      const inputBuilt = input.hostState as { viewName: string; props: { secureTextEntry: unknown; style: unknown } };
      expect(inputBuilt.viewName).toBe("AndroidTextInput");
      expect(inputBuilt.props.secureTextEntry).toBe(true);
      expect(inputBuilt.props.style).toBe(inputStyle);

      // Unstyled Scroll/Progress share module-level FROZEN default styles by exact reference identity (zero per-node clones).
      const unstyledBuilt = unstyledScroll.hostState as { props: { style: Record<string, unknown> } };
      const unstyledBuilt2 = unstyledScroll2.hostState as { props: { style: Record<string, unknown> } };
      expect(unstyledBuilt.props.style).toEqual({ flexGrow: 1, flexShrink: 1 });
      expect(Object.isFrozen(unstyledBuilt.props.style)).toBe(true);
      expect(unstyledBuilt.props.style).toBe(unstyledBuilt2.props.style);

      const horizBuilt = horizScroll.hostState as { props: { style: Record<string, unknown> } };
      const horizBuilt2 = horizScroll2.hostState as { props: { style: Record<string, unknown> } };
      expect(horizBuilt.props.style).toEqual({ flexGrow: 1, flexShrink: 1, flexDirection: "row" });
      expect(Object.isFrozen(horizBuilt.props.style)).toBe(true);
      expect(horizBuilt.props.style).toBe(horizBuilt2.props.style);

      const spinnerBuilt = spinner.hostState as { props: { style: Record<string, unknown> } };
      const spinnerBuilt2 = spinner2.hostState as { props: { style: Record<string, unknown> } };
      expect(spinnerBuilt.props.style).toEqual({ width: 20, height: 20 });
      expect(Object.isFrozen(spinnerBuilt.props.style)).toBe(true);
      expect(spinnerBuilt.props.style).toBe(spinnerBuilt2.props.style);

      const spinnerLargeBuilt = spinnerLarge.hostState as { props: { style: Record<string, unknown> } };
      const spinnerLargeBuilt2 = spinnerLarge2.hostState as { props: { style: Record<string, unknown> } };
      expect(spinnerLargeBuilt.props.style).toEqual({ width: 36, height: 36 });
      expect(Object.isFrozen(spinnerLargeBuilt.props.style)).toBe(true);
      expect(spinnerLargeBuilt.props.style).toBe(spinnerLargeBuilt2.props.style);

      // Verify wire bytes emitted default flexGrow=1, flexShrink=1 on unstyled scroll (Mutant M30 invariant).
      const nodes = testHost.nodes(1);
      const unstyledWire = nodes.find((n) => n.tag === (unstyledScroll.hostState as { tag: number }).tag);
      expect(unstyledWire?.style.flexGrow).toBe(1);
      expect(unstyledWire?.style.flexShrink).toBe(1);

      host.stopSurface(1);
    } finally {
      installed.restore();
    }
  });
});
