// A worklet runs on the UI runtime, where Svelte does not exist. A variable Svelte compiles into reactive state is read through Svelte's runtime (`$.get(count)`), so a
// worklet that reads one captures `$`, the namespace of `svelte/internal/client`, and the UI runtime rejects every function of it as a remote function ("Tried to
// synchronously call a Remote Function. Called "anonymous""): the screen throws when it mounts. The showcase's animateable-text screen did, 9 Nov 2026. Outside runes mode
// a variable that the markup mutates is state, and `count.value = ...` in a handler is such a mutation; the transformer fails the build and says why.
import { expect, test } from "bun:test";
import { resolveNativeOptions } from "../../src/vite-native/options.ts";
import { createNativeTransformPlugins } from "../../src/vite-native/transform.ts";

type Outcome = { filename: string; closures?: string[][]; error?: string };
type Case = { filename: string; src: string };

function extractClosures(code: string): string[][] {
  const closures: string[][] = [];
  for (const m of code.matchAll(/\.__closure\s*=\s*\[([^\]]*)\]/g)) {
    const body = (m[1] ?? "").trim();
    closures.push(body ? body.split(",").map((s) => s.trim()).filter(Boolean) : []);
  }
  return closures;
}

/**
 * Runs a table of Svelte cases through `createNativeTransformPlugins` (Svelte compile + vendored Worklets plugin
 * + reactive-state worklet guard) and caches each case's outcome by name.
 */
function batch<Name extends string>(cases: Record<Name, Case>, runes?: boolean): () => Promise<Record<Name, Outcome>> {
  let promise: Promise<Record<Name, Outcome>> | undefined;
  return () => {
    if (!promise) {
      promise = (async () => {
        const root = "/work/apps/example";
        const plugins = createNativeTransformPlugins(
          resolveNativeOptions({ root, platform: "android", dev: true, runes, resetCache: true }),
        ).plugins;
        const out: Record<string, Outcome> = {};
        for (const [name, item] of Object.entries(cases) as Array<[Name, Case]>) {
          try {
            let code = item.src;
            for (const plugin of plugins) {
              const hook = typeof plugin.transform === "function" ? plugin.transform : plugin.transform?.handler;
              if (!hook) continue;
              const res = await (hook as (code: string, id: string) => unknown)(code, item.filename);
              if (typeof res === "string") code = res;
              else if (res && typeof res === "object" && "code" in res && typeof (res as { code?: unknown }).code === "string") {
                code = (res as { code: string }).code;
              }
            }
            out[name] = { filename: item.filename, closures: extractClosures(code) };
          } catch (error) {
            out[name] = { filename: item.filename, error: error instanceof Error ? error.message : String(error) };
          }
        }
        return out as Record<Name, Outcome>;
      })();
    }
    return promise;
  };
}

const script = `<script lang="ts">
  import { createSharedValue, withTiming } from "expo-svelte";
  const count = createSharedValue(0);
  const countText = () => { "worklet"; return { text: String(Math.round(count.value)) }; };
</script>`;
const markup = `<native-view data={countText} onpress={() => { count.value = withTiming(1000, { duration: 3000 }); }}></native-view>`;
const rune = `<script lang="ts">
  import { createSharedValue } from "expo-svelte";
  const shown = createSharedValue(0);
  let n = $state(1);
  const text = () => { "worklet"; return { text: String(shown.value + n) }; };
</script>
<native-view data={text} onpress={() => { n++; }}></native-view>`;

const page = "/work/apps/example/src/routes/counter/+mobile.svelte";
const component = `${script}\n${markup}\n`;
const asRunes = `<svelte:options runes />\n${component}`;

/** The app's default (runes mode). */
const byDefault = batch({
  optedOut: { filename: page, src: `<svelte:options runes={false} />\n${component}` },
  noOptOut: { filename: page, src: component },
  explicit: { filename: page, src: asRunes },
  library: { filename: "/work/apps/example/node_modules/some-svelte-lib/Counter.svelte", src: component },
  neverMutated: { filename: page, src: `<svelte:options runes={false} />\n${script}\n<native-view data={countText}></native-view>\n` },
  state: { filename: page, src: `${rune}\n` },
  gesture: {
    filename: "/work/apps/example/src/routes/drag/+mobile.svelte",
    src: `<svelte:options runes />
<script lang="ts">
  import { Gesture } from "expo-svelte";
  let n = $state(1);
  const pan = Gesture.Pan().runOnJS(true).onUpdate((event) => { console.log(n, event.translationX); });
</script>
<native-view gesture={pan} onpress={() => { n++; }}></native-view>
`,
  },
});

/** The app turned runes off (`runes: false`). */
const inferred = batch({ noOptOut: { filename: page, src: component }, explicit: { filename: page, src: asRunes } }, false);

test("a component that opts out of runes mode, and mutates the shared value its worklet reads, is reactive state: the build says so instead of the device throwing at mount", async () => {
  const { optedOut } = await byDefault();
  expect(optedOut.closures).toBeUndefined();
  expect(optedOut.error).toContain("+mobile.svelte");
  expect(optedOut.error).toContain("`count`");
  expect(optedOut.error).toContain("<svelte:options runes />");
  expect(optedOut.error).toContain("runes={false}");
});

test("the same component without the opt-out is in runes mode, the default: the shared value stays a plain constant and the worklet captures nothing of Svelte", async () => {
  const { noOptOut, explicit } = await byDefault();
  for (const runes of [noOptOut, explicit]) {
    expect(runes.error).toBeUndefined();
    expect(runes.closures).toEqual([["count"]]);
  }
});

test("with the app's `runes: false` Svelte infers each file's mode again: the component with no rune in it is legacy, and the build refuses the worklet", async () => {
  const { noOptOut, explicit } = await inferred();
  expect(noOptOut.error).toContain("`count`");
  expect(noOptOut.error).toContain("`runes: false`");
  // A file that asks for runes mode keeps it.
  expect(explicit.error).toBeUndefined();
});

test("a Svelte library below node_modules keeps Svelte's own default, so a component with no rune in it is legacy there even though the app's components are not", async () => {
  const { library, noOptOut } = await byDefault();
  expect(library.error).toContain("`count`");
  expect(noOptOut.error).toBeUndefined();
});

test("a worklet in a component that never mutates the shared value from its markup is not state either way", async () => {
  const { neverMutated } = await byDefault();
  expect(neverMutated.error).toBeUndefined();
  expect(neverMutated.closures).toEqual([["count"]]);
});

test("a worklet that reads $state in a runes component is refused too, with the advice for runes mode", async () => {
  const { state } = await byDefault();
  expect(state.closures).toBeUndefined();
  expect(state.error).toContain("`n`");
  expect(state.error).toContain("shared value");
  expect(state.error).not.toContain("<svelte:options runes />");
});

test("a gesture callback is workletized without the directive and may run on the JavaScript thread, so the build leaves it to the gestures' own check", async () => {
  const { gesture } = await byDefault();
  expect(gesture.error).toBeUndefined();
  expect(gesture.closures?.[0]).toContain("n");
});
