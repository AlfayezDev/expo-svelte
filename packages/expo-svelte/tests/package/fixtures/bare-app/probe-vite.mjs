// Run by plain `node` in an app that has neither `@sveltejs/kit` nor `vite` (tests/package/node-modules.test.ts): the native target of the plugin does not need either,
// default `expoSvelte()` without `@sveltejs/kit` auto-selects the native plugin with `_expoSvelteOptions`, and the explicit web target still says which package it needs.
import { expoSvelte } from "expo-svelte/vite";

const native = expoSvelte({ target: "native", css: "src/app.css" });
const auto = expoSvelte({ css: "src/auto.css", liveDirection: false });
let web;
try {
  await expoSvelte({ target: "web" });
  web = null;
} catch (error) {
  web = error instanceof Error ? error.message : String(error);
}
console.log(JSON.stringify({
  native: native.name,
  nativeCss: native._expoSvelteOptions?.css,
  auto: auto.name,
  autoCss: auto._expoSvelteOptions?.css,
  autoLiveDirection: auto._expoSvelteOptions?.liveDirection,
  web,
}));
