import { expect, test } from "bun:test";
import { load as loadBundle, src } from "../support/bundle.ts";
import { routerStubs } from "../support/router.ts";
import { nativeModules } from "./support/removed-entries.ts";

/**
 * The main entry and `/platform`, bundled together and evaluated (React Native's modules are stubs):
 * core exports primitives, BlurView, Direct motion/gestures, and image cache helpers without Reanimated/RNGH/SVG.
 */
type Entry = Record<string, unknown>;
const load = () => loadBundle<{ main: Entry; platform: Entry }>({
  entry: `import * as main from ${JSON.stringify(src("index.ts"))};
    import * as platform from ${JSON.stringify(src("platform.ts"))};
    export { main, platform };`,
  stubs: routerStubs,
  converters: false,
});

test("the main entry exports core primitives, BlurView, Direct motion/gestures, and `/platform` exports nativeModule & turboModule", async () => {
  const { main, platform } = await load();
  for (const name of ["View", "Text", "Image", "BlurView", "List", "SwipeRow", "Screen", "Stack", "Tabs", "createMotionValue", "attachPanGesture", "prefetchImage"]) {
    expect([name, name in main]).toEqual([name, true]);
  }
  expect(Object.keys(main)).not.toContain("default");
  for (const evicted of ["Svg", "Path", "AnimatedView", "withSpring", "withTiming", "Gesture", "GestureDetector"]) {
    expect([evicted, evicted in main]).toEqual([evicted, false]);
  }
  for (const name of nativeModules.values) expect([name, typeof platform[name]]).toEqual([name, "function"]);
}, 60_000);
