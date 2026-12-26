import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { fakeHost } from "../support/fake-host.ts";
import { baseStubs, load, src } from "../support/bundle.ts";
import { settle } from "../support/host.ts";

const host = fakeHost();

/** Svelte turns a `style` attribute of an element into text, so every way to write one must reach the host as the object it is. */
test("a style object reaches the host however it is written", async () => {
  const m = await load<{ startSurface(rootTag: number, App: unknown, props: Record<string, unknown>): unknown; tick(): Promise<void>; Fixture: unknown }>({
    entry: `import Fixture from ${JSON.stringify(resolve(import.meta.dirname, "fixtures/style-forms-fixture.svelte"))};
      import { startSurface } from ${JSON.stringify(src("runtime/host.ts"))};
      import { tick } from 'svelte';
      export { startSurface, tick, Fixture };`,
    stubs: { ...baseStubs(), "expo-svelte": "export const View = null;" },
    converters: false,
    lower: { html: true },
  });
  m.startSurface(83, m.Fixture, { style: { height: 80 }, rest: { style: { height: 80 } } });
  await settle(m);
  const heights = Object.fromEntries(host.nodes(83).filter((node) => node.props.testID).map((node) => [node.props.testID, (node.props.style as { height?: number } | undefined)?.height]));
  expect(heights).toEqual({
    "named": 80, "shorthand": 80, "named-spread": 80, "shorthand-spread": 80, "in-spread": 80,
    "spread-loses": 1, "spread-wins": 80, "html-shorthand": 80, "html-in-spread": 80,
  });
});
