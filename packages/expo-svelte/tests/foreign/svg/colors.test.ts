import { resolve } from "node:path";
import { expect, spyOn, test } from "bun:test";
import { find, type FakeNode } from "../support/harness.ts";
import { svgHarness, type SvgLoaded } from "./support/harness.ts";
import type { AnimLog } from "../../support/reanimated-stubs.ts";
import { importWithReactNative, type Platform } from "../../support/rn-reference.ts";

/**
 * A colour in `animatedProps` (SPEC.md, "react-native-svg", Animation). Reanimated 4.7.1's `updateProps` runs `processColorsInProps` on animated props
 * (`updateProps.ts`), which turns a CSS string or an RGBA number into the platform's ARGB integer and throws "Invalid color value" for anything else, such as
 * the `{ type: 0, payload }` the library sends for a brush. The tests below run that function itself (not a stub) on the colour props of our elements. That the native
 * views of the library take such a number is pinned in `upstream/react-native-svg-colors.test.ts`.
 */
const anim = () => (globalThis as { __anim: AnimLog }).__anim;
type Shared<T> = { value: T; _isReanimatedSharedValue: true };
const shared = <T>(value: T): Shared<T> => ({ value, _isReanimatedSharedValue: true });

const colors = ["#00f", "red", "#ff8000", "rgba(0, 128, 255, 0.5)", "hsl(120, 100%, 25%)", "transparent", "rebeccapurple", "#11223344"];

async function mount(platform: Platform, root: number) {
  const fill = shared<string>("red");
  const flood = shared<string>("#00ff00");
  const harness = await svgHarness(platform, { colors: true });
  const loaded = await harness.load(resolve(import.meta.dirname, "fixtures/svg-colors-fixture.svelte")) as SvgLoaded;
  loaded.startSurface(root, loaded.Fixture, { fill, flood });
  // React Native's own `processColor`, which is what the library's `extractBrush` puts in `payload`.
  const { processColor } = await importWithReactNative<{ processColor(color: unknown): number }>(platform, `export { default as processColor } from "react-native/Libraries/StyleSheet/processColor";`);
  const tree = () => harness.roots()[root] ?? [];
  return { fill, flood, loaded, harness, processColor, node: (name: string) => find(tree(), name)[0] as FakeNode };
}

for (const platform of ["android", "ios"] as const) {
  test(`${platform}: the first values and every write carry the integer the library's own brush would (processColor's), not the string the worklet returned`, async () => {
    const { fill, flood, processColor, node } = await mount(platform, platform === "android" ? 160 : 161);
    // What the library sends for the same colour: `fill={{ type: 0, payload: processColor(c) }}` (extractBrush), whose `payload` is the integer the native view takes.
    const payloadOf = (color: string) => processColor(color);
    expect(node("RNSVGCircle").props.fill).toBe(payloadOf("red"));
    expect(node("RNSVGCircle").props.stroke).toBe(payloadOf("#0000ff"));
    expect(node("RNSVGFeFlood").props.floodColor).toBe(payloadOf("#00ff00"));
    expect(typeof node("RNSVGCircle").props.fill).toBe("number");

    const A = anim();
    const mapperOf = (index: number) => A.mappers.filter((entry) => !entry.stopped)[index];
    const circleMapper = A.mappers.filter((entry) => !entry.stopped).length - 2;
    for (const color of colors) {
      A.updates.length = 0;
      fill.value = color;
      flood.value = color;
      mapperOf(circleMapper)?.worklet();
      mapperOf(circleMapper + 1)?.worklet();
      expect(Object.assign({}, ...A.updates.map((update) => update.values)), color).toEqual({ fill: payloadOf(color), stroke: payloadOf("#0000ff"), r: 3, floodColor: payloadOf(color) });
      expect(A.updates.every((update) => update.animatedProps), color).toBe(true);
    }
    // The signed integer Android's `Dynamic.asInt()` reads; the unsigned one on iOS (`RNSVGColor:`).
    expect(payloadOf("red")).toBe(platform === "android" ? -65536 : 0xffff0000);
  });
}

test("the shape the docs used to give, { type: 0, payload }, is rejected by Reanimated's processColor and dropped by processColorsInProps; an ARGB number is not what it takes either (a number is RGBA)", async () => {
  const { loaded } = await mount("android", 162);
  const { processColor, processColorsInProps } = loaded.colors as unknown as {
    processColor(value: unknown): unknown;
    processColorsInProps(props: Record<string, unknown>): void;
  };
  const scope = globalThis as { __DEV__?: boolean };
  const hadDev = "__DEV__" in scope;
  const prevDev = scope.__DEV__;
  scope.__DEV__ = true;
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(() => processColor({ type: 0, payload: 0xffff0000 })).toThrow("Invalid color value");
    // Reanimated 4.8+ catches processor rejections in `processStylePropInPlace`, warns in __DEV__, and deletes the prop so invalid CSS declarations do not crash the UI runtime.
    const brush: Record<string, unknown> = { fill: { type: 0, payload: 0xffff0000 } };
    processColorsInProps(brush);
    expect(brush).toEqual({});
    expect(warn.mock.calls.some((args) => String(args[0]).includes("Invalid color value"))).toBe(true);
  } finally {
    warn.mockRestore();
    if (hadDev) scope.__DEV__ = prevDev;
    else delete scope.__DEV__;
  }
  // A number is read as 0xRRGGBBAA: opaque red is 0xff0000ff there, and 0xffff0000 (ARGB) is a transparent-ish yellow.
  const red: Record<string, unknown> = { fill: 0xff0000ff };
  processColorsInProps(red);
  expect(red.fill).toBe(-65536);
  const argb: Record<string, unknown> = { fill: 0xffff0000 };
  processColorsInProps(argb);
  expect(argb.fill).not.toBe(-65536);
  // Only the colour props are touched: the rest of the animated props go through as they are.
  const mixed: Record<string, unknown> = { r: 4, d: "M0 0", fill: "red", opacity: 0.5 };
  processColorsInProps(mixed);
  expect(mixed).toEqual({ r: 4, d: "M0 0", fill: -65536, opacity: 0.5 });
});
