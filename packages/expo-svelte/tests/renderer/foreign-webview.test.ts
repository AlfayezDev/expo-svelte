import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { fakeHost } from "../support/fake-host.ts";
import { baseStubs, load, src } from "../support/bundle.ts";
import { settle } from "../support/host.ts";

fakeHost();
const webView = resolve(import.meta.dirname, "../../../expo-svelte-foreign/src/components/WebView.svelte");
type Handlers = Record<"onMessage" | "onShouldStartLoadWithRequest", (event: { nativeEvent: object }) => void>;

/** iOS sends messages and navigation requests as events of the view, and loads nothing until a request is answered. */
test("the WebView answers its events for messages and navigation requests", async () => {
  const seen: { answers: unknown[]; props?: Handlers } = { answers: [] };
  const messages: string[] = [];
  Object.assign(globalThis, { webViewTest: seen, RN$registerCallableModule: () => {} });
  const m = await load<{ startSurface(rootTag: number, App: unknown, props: Record<string, unknown>): unknown; tick(): Promise<void>; WebView: unknown }>({
    entry: `import WebView from ${JSON.stringify(webView)};
      import { startSurface } from ${JSON.stringify(src("runtime/host.ts"))};
      import { tick } from 'svelte';
      export { startSurface, tick, WebView };`,
    stubs: {
      ...baseStubs(),
      "expo-svelte/bridge": `
        export const createNativeProps = () => (props) => (globalThis.webViewTest.props = props);
        export const resolveAssetSource = (source) => source;
        export const flattenStyle = (style) => style;
        export const parseColorRgba = () => null;
        export const turboModule = () => ({ shouldStartLoadWithLockIdentifier: (...answer) => globalThis.webViewTest.answers.push(answer) });`,
    },
    converters: false,
  });
  m.startSurface(85, m.WebView, {
    source: { html: "<p>" },
    originWhitelist: ["*"],
    onMessage: (event: { nativeEvent: { data: string } }) => messages.push(event.nativeEvent.data),
    onShouldStartLoadWithRequest: ({ url }: { url: string }) => !url.startsWith("blocked"),
  });
  await settle(m);
  seen.props!.onMessage({ nativeEvent: { data: "hi" } });
  seen.props!.onShouldStartLoadWithRequest({ nativeEvent: { url: "about:blank", lockIdentifier: 1 } });
  seen.props!.onShouldStartLoadWithRequest({ nativeEvent: { url: "blocked://x", lockIdentifier: 2 } });
  expect(messages).toEqual(["hi"]);
  expect(seen.answers).toEqual([[true, 1], [false, 2]]);
});
