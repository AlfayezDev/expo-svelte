import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { type FakeNode, type Module, all, host, load, settle } from "../support/html-harness.ts";
import { type GlobalSnapshot, snapshotGlobals } from "../support/globals.ts";
import { createProject } from "../support/project.ts";

/** The text styles that are drawn per fragment and not by the text's view: the ones of a nested text, and a text's shadow and font variant. */
let world: GlobalSnapshot;
beforeAll(() => { world = snapshotGlobals(); });
afterAll(() => world.restore());

let surface = 900;
let started: { m: Module; tag: number } | undefined;
afterEach(() => {
  if (started) started.m.stopSurface(started.tag);
  started = undefined;
});

async function mount(source: string) {
  const m = await (async () => {
    using project = createProject({ "Fixture.svelte": source }, "expo-svelte-text-styles-");
    return await load(project.path("Fixture.svelte"));
  })();
  host.roots = {};
  const tag = ++surface;
  m.startSurface(tag, m.Fixture, {});
  await settle(m);
  started = { m, tag };
  const byID = (testID: string): FakeNode => {
    const found = all(host.roots[tag] ?? []).find((node) => node.props.testID === testID);
    if (!found) throw new Error(`no node ${testID}`);
    return found;
  };
  /** The fragments of a text by their words, with only what is asked for. */
  const fragment = (testID: string, text: string) => {
    const found = byID(testID).fragments?.find((candidate) => candidate.text === text);
    if (!found) throw new Error(`no fragment ${JSON.stringify(text)} in ${testID}`);
    return found;
  };
  return { byID, fragment, settle: () => settle(m), api: (globalThis as unknown as { __api: Record<string, (value: unknown) => void> }).__api };
}

const HAS_BACKGROUND = 4;
const rgb = (hex: number) => hex | 0;

test("a nested text has a background and an opacity of its own, which the texts in it take too; the outer text's are its view's", async () => {
  const t = await mount(`<script>
    import { Text } from "expo-svelte";
  </script>
  <Text testID="t" style={{ backgroundColor: "#0000ff", opacity: 0.5 }}>plain<Text style={{ backgroundColor: "#ffff00", opacity: 0.5 }}>marked<Text style={{ opacity: 0.5 }}>inner</Text><Text style={{ backgroundColor: "#ff0000" }}>red</Text><Text style={{ backgroundColor: "transparent" }}>clear</Text></Text></Text>`);
  const plain = t.fragment("t", "plain");
  expect(plain.backgroundColor).toBeUndefined();
  expect(plain.opacity).toBeUndefined();
  expect(plain.flags & HAS_BACKGROUND).toBe(0);
  expect(t.byID("t").style).toMatchObject({ backgroundColor: "#0000ff", opacity: 0.5 });
  expect(t.fragment("t", "marked")).toMatchObject({ backgroundColor: rgb(0xffffff00), opacity: 0.5, flags: HAS_BACKGROUND });
  expect(t.fragment("t", "inner")).toMatchObject({ backgroundColor: rgb(0xffffff00), opacity: 0.25, flags: HAS_BACKGROUND });
  expect(t.fragment("t", "red")).toMatchObject({ backgroundColor: rgb(0xffff0000), opacity: 0.5, flags: HAS_BACKGROUND });
  expect(t.fragment("t", "clear").flags & HAS_BACKGROUND).toBe(0);
});

test("a mark, and a span with a background or an opacity, are drawn in a line of an HTML element", async () => {
  const t = await mount(`<p testID="p">a <mark>word</mark> and <span style="opacity: 0.5"><u>half</u></span></p><div testID="d">bare <mark>word</mark></div>`);
  expect(t.fragment("p", "word")).toMatchObject({ backgroundColor: rgb(0xffffff00), flags: HAS_BACKGROUND });
  expect(t.fragment("p", "half")).toMatchObject({ opacity: 0.5, flags: 1 });
  const run = t.byID("d").children[0]!;
  expect(run.fragments?.map((f) => [f.text, f.flags])).toEqual([["bare ", 0], ["word", HAS_BACKGROUND]]);
});

test("a text's shadow and font variant are its fragments', and a nested text inherits them", async () => {
  const t = await mount(`<script>
    import { Text } from "expo-svelte";
  </script>
  <Text testID="t" style={{ textShadowColor: "#ff0000", textShadowOffset: { width: 1, height: 2 }, textShadowRadius: 3, fontVariant: ["tabular-nums", "small-caps"] }}>one</Text>
  <Text testID="nested" style={{ textShadowColor: "#ff0000", textShadowOffset: { width: 1, height: 2 }, fontVariant: ["tabular-nums"] }}>outer<Text style={{ textShadowRadius: 4, fontVariant: ["oldstyle-nums", "stylistic-two", "contextual"] }}>inner</Text><Text style={{ textShadowOffset: { width: 0, height: 0 }, fontVariant: [] }}>none</Text></Text>
  <Text testID="default" style={{ textShadowRadius: 2 }}>default</Text>
  <Text testID="string" style={{ fontVariant: "lining-nums proportional-nums" }}>string</Text>
  <Text testID="plain" style={{ fontWeight: "700" }}>plain</Text>`);
  expect(t.fragment("t", "one")).toMatchObject({ shadowColor: rgb(0xffff0000), shadowDxDp: 1, shadowDyDp: 2, shadowRadiusDp: 3, fontVariant: (1 << 4) | (1 << 1) });
  expect(t.fragment("nested", "outer")).toMatchObject({ shadowDxDp: 1, shadowDyDp: 2, shadowRadiusDp: 0, fontVariant: 1 << 4 });
  expect(t.fragment("nested", "inner")).toMatchObject({ shadowColor: rgb(0xffff0000), shadowDxDp: 1, shadowDyDp: 2, shadowRadiusDp: 4, fontVariant: (1 << 2) | (1 << 7) });
  expect(t.fragment("nested", "none")).toMatchObject({ shadowDxDp: 0, shadowDyDp: 0, shadowRadiusDp: 0, fontVariant: 0 });
  // React Native's shadow colour on both platforms: a third of black.
  expect(t.fragment("default", "default")).toMatchObject({ shadowColor: 0x55000000, shadowRadiusDp: 2 });
  expect(t.fragment("string", "string")).toMatchObject({ fontVariant: (1 << 3) | (1 << 5) });
  expect(t.fragment("plain", "plain").fontVariant).toBeUndefined();
});

test("a change to a nested text's background, or to a shadow or a font variant that is inherited, is sent again", async () => {
  const t = await mount(`<script>
    import { Text } from "expo-svelte";
    let color = $state("#ffff00");
    let nums = $state("tabular-nums");
    globalThis.__api = { color: (value) => { color = value; }, nums: (value) => { nums = value; } };
  </script>
  <Text testID="t">a <Text style={{ backgroundColor: color }}>b</Text></Text>
  <div style={{ fontVariant: [nums] }}><p testID="p">1</p></div>`);
  expect(t.fragment("t", "b").backgroundColor).toBe(rgb(0xffffff00));
  expect(t.fragment("p", "1").fontVariant).toBe(1 << 4);
  t.api.color!("#ff0000");
  t.api.nums!("lining-nums");
  await t.settle();
  expect(t.fragment("t", "b").backgroundColor).toBe(rgb(0xffff0000));
  expect(t.fragment("p", "1").fontVariant).toBe(1 << 3);
  t.api.color!(undefined);
  await t.settle();
  expect(t.fragment("t", "b").backgroundColor).toBeUndefined();
});

test("text-align on an HTML element reaches the text below it, and a text's own wins", async () => {
  const t = await mount(`<script>
    import { Text } from "expo-svelte";
    let align = $state("center");
    globalThis.__api = { align: (value) => { align = value; } };
  </script>
  <div testID="d" style:text-align={align}>bare <b>text</b><section><p testID="p">p</p><p testID="own" style="text-align: right">own</p></section><Text testID="rn">rn</Text></div>
  <input testID="field" />`);
  const align = (node: FakeNode) => node.props.textAlign;
  const run = () => t.byID("d").children[0]!;
  expect([align(run()), align(t.byID("p")), align(t.byID("own")), align(t.byID("rn"))]).toEqual(["center", "center", "right", undefined]);
  t.api.align!("justify");
  await t.settle();
  expect([align(run()), align(t.byID("p")), align(t.byID("own")), align(t.byID("rn"))]).toEqual(["justify", "justify", "right", undefined]);
});
