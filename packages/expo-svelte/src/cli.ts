#!/usr/bin/env node
import { watch } from "node:fs";
import { resolve } from "node:path";
import { exportNative, runExpo, syncNative } from "./build.ts";
import { variantName } from "./variant.ts";

const [command = "dev", ...args] = process.argv.slice(2);
const root = process.cwd();
if (command === "help" || command === "--help" || command === "-h") {
  console.log(`Usage: expo-svelte <command>

  init       turn a SvelteKit project (npx sv create) into an Expo Svelte app; \`init --help\` lists its options
  doctor     check the app's setup (peer versions, patches, Metro and Expo wiring, push); \`doctor --server\` checks the push server's credentials instead
  push       \`push send\` sends one push message to one device with the server's credentials; \`push --help\` and \`push send --help\` list the options
  android    sync, prebuild if android/ is missing, build and run on a device or emulator (arguments go to expo run:android)
  ios        the same for iOS (a Mac with Xcode)
  dev        regenerate .expo-svelte/ when a route file changes and start the dev server (Vite 8 when metro.config is absent, or --bundler vite|metro)
  build      export the Hermes bytecode of a platform (--platform android|ios [--bundler vite|metro] [--report]) without building the host
  bundle     React Native Gradle / Xcode release bundle hook powered by Vite 8 / Rolldown + hermesc
  sync       only regenerate .expo-svelte/
  css <file> compile the app's CSS file (Tailwind 4) into the class table of \`class\` (.expo-svelte/classes.<variant>.ts); --variant <name> picks the variant, --json prints the result as JSON`);
  process.exit(0);
}
if (command === "init") {
  // Before the sync, like the doctor: the project is not set up yet (its Svelte is still the registry's), and init is what sets it up.
  const { runInit } = await import("./init-app.ts");
  process.exit(runInit(root, args));
}
/** Exits once what was written is out: a pipe takes output in pieces, and `process.exit` would cut off what is still on its way. */
async function exitAfterFlush(status: number): Promise<never> {
  for (const stream of [process.stdout, process.stderr]) await new Promise<void>((flushed) => stream.write("", () => flushed()));
  process.exit(status);
}
if (command === "doctor") {
  // Before the sync: the doctor is for an app that may not be set up yet, and it must not write anything. (`--server` makes requests, so it is a promise.)
  const { runDoctor } = await import("./doctor/index.ts");
  await exitAfterFlush(await runDoctor(root, args));
}
if (command === "push") {
  // Before the sync, like the doctor: it needs no routes, and it must not write `.expo-svelte/`. It is the server's side of push: no app is needed to send.
  const { runPush } = await import("./push/cli.ts");
  await exitAfterFlush(await runPush(root, args));
}
if (command === "android-autolinking") {
  // Not a command for people: settings.gradle runs it around React Native's autolinking config command (`autolinking.ts`). Before the sync: it needs no routes.
  const { runAndroidAutolinking } = await import("./autolinking.ts");
  const status = runAndroidAutolinking(args);
  // A pipe takes the JSON in pieces: exit once all of it is written.
  await new Promise<void>((flushed) => process.stdout.write("", () => flushed()));
  process.exit(status);
}
if (command === "ios-autolinking") {
  // Not a command for people either: the Podfile runs it around React Native's autolinking config command, as settings.gradle runs the Android one. Before the sync: it needs no routes.
  const { runIosAutolinking } = await import("./autolinking.ts");
  await exitAfterFlush(runIosAutolinking(args));
}
if (command === "css") {
  // What the Metro integration runs in a process of its own (`buildClassesSync`), and a way to see what a CSS file compiles to. Before the sync: it needs no routes.
  const { buildClasses } = await import("./css/build.ts");
  const variantIndex = args.indexOf("--variant");
  const file = args.find((arg, index) => !arg.startsWith("--") && (variantIndex < 0 || index !== variantIndex + 1));
  if (file === undefined) throw new Error("Usage: expo-svelte css <css file> [--variant <name>] [--json]");
  try {
    const result = await buildClasses({ root, css: file, variant: variantIndex < 0 ? variantName() : (args[variantIndex + 1] ?? variantName()) });
    if (args.includes("--json")) await new Promise<void>((flushed) => process.stdout.write(JSON.stringify(result), () => flushed()));
    else {
      console.log(`expo-svelte: ${result.changed ? "wrote" : "kept"} ${result.file}`);
      for (const { className, property, reason } of result.unsupported) console.log(`  ${className}: ${property}: ${reason}`);
      for (const line of result.skipped) console.log(`  ${line}: ignored (plugins and JS config do not apply on native)`);
    }
    process.exit(0);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
if (command === "bundle") {
  const { runBundleCli } = await import("./vite-native/bundle-cli.ts");
  await exitAfterFlush(await runBundleCli(root, args));
}
await syncNative(root);
const { detectBundler } = await import("./vite-native/detect-bundler.ts");
const flagValue = (name: string): string | undefined => {
  const idx = args.indexOf(name);
  if (idx >= 0) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : undefined;
};
const stripBundlerFlags = (rawArgs: readonly string[]): string[] => {
  const out: string[] = [];
  for (let i = 0; i < rawArgs.length; i++) {
    const a = rawArgs[i]!;
    if (a === "--bundler" || a === "--css" || a === "--variant") { i++; continue; }
    if (a.startsWith("--bundler=") || a.startsWith("--css=") || a.startsWith("--variant=")) continue;
    out.push(a);
  }
  return out;
};
if (command === "build") {
  const platform = flagValue("--platform") ?? "android";
  if (platform !== "ios" && platform !== "android") throw new Error("Choose --platform android or ios");
  const bundler = detectBundler(root, flagValue("--bundler"));
  const css = flagValue("--css");
  const variant = flagValue("--variant");
  await exportNative(root, platform, {
    bundler,
    css,
    variant,
    report: args.includes("--report"),
    keepJs: args.includes("--keep-js"),
    resetCache: args.includes("--reset-cache"),
  });
} else if (command === "android" || command === "ios") {
  const bundler = detectBundler(root, flagValue("--bundler"));
  const passthrough = stripBundlerFlags(args);
  let viteServer: { close(): Promise<void> } | undefined;
  if (bundler === "vite" && !passthrough.includes("--no-bundler")) {
    const { startNativeDevServer } = await import("./vite-native/dev-server.ts");
    const rawPort = flagValue("--port") ?? flagValue("-p");
    const port = rawPort ? Number(rawPort) : 8081;
    const srv = await startNativeDevServer({ root, port, host: true, css: flagValue("--css"), variant: flagValue("--variant"), resetCache: args.includes("--reset-cache") });
    viteServer = srv;
    console.log(`expo-svelte: Vite 8 native dev server listening on ${srv.url}`);
    passthrough.push("--no-bundler");
  }
  const child = runExpo(root, [`run:${command}`, ...passthrough]);
  const stop = () => { child.kill("SIGINT"); void viteServer?.close(); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", () => { child.kill("SIGTERM"); void viteServer?.close(); });
  child.once("error", (error) => { console.error(error); void viteServer?.close(); process.exitCode = 1; });
  child.once("exit", (code) => {
    process.exitCode = code ?? 1;
    if (code !== 0) void viteServer?.close();
  });
} else if (command === "dev") {
  await syncNative(root);
  const bundler = detectBundler(root, flagValue("--bundler"));
  let syncing = Promise.resolve();
  const watcher = watch(resolve(root, "src/routes"), { recursive: true }, (_event, file) => {
    if (file && /\+(?:mobile|layout\.mobile)\.svelte$/.test(file)) {
      syncing = syncing.then(() => syncNative(root)).catch((error: unknown) => { console.error(error); });
    }
  });
  if (bundler === "vite") {
    const { startNativeDevServer } = await import("./vite-native/dev-server.ts");
    const rawPort = flagValue("--port") ?? flagValue("-p");
    const port = rawPort ? Number(rawPort) : 8081;
    const srv = await startNativeDevServer({
      root,
      port,
      host: true,
      css: flagValue("--css"),
      variant: flagValue("--variant"),
      resetCache: args.includes("--reset-cache"),
    });
    console.log(`expo-svelte dev (Vite 8 · Rolldown + Hermes)\n  ready on ${srv.url} (android & ios · press r to reload, q to quit)`);
    const stop = async () => {
      watcher.close();
      await srv.close();
      process.exit(0);
    };
    process.once("SIGINT", () => { void stop(); });
    process.once("SIGTERM", () => { void stop(); });
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (key: string) => {
        if (key === "\u0003" || key === "q") void stop();
        else if (key === "r") { console.log("  [expo-svelte] reloading connected devices..."); srv.reloadAll(); }
        else if (key === "c") console.clear();
      });
    }
    await new Promise(() => {});
  } else {
    const child = runExpo(root, ["start", ...stripBundlerFlags(args)]);
    const stop = () => { watcher.close(); child.kill("SIGTERM"); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    child.once("error", (error) => { watcher.close(); console.error(error); process.exitCode = 1; });
    child.once("exit", (code) => { watcher.close(); process.exitCode = code ?? 1; });
  }
} else if (command !== "sync") {
  throw new Error(`Unknown command: ${command}. Use init, dev, android, ios, build, bundle, sync, css, doctor or push.`);
}
