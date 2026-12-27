#!/usr/bin/env node
import {
  exportNative,
  runExpo,
  syncNative
} from "./chunks/chunk-DIG3XE6G.js";
import "./chunks/chunk-RAGXMI4K.js";
import "./chunks/chunk-VV3FTVYI.js";
import {
  variantName
} from "./chunks/chunk-N4LYWA6A.js";

// src/cli.ts
import { watch } from "node:fs";
import { resolve } from "node:path";
var [command = "dev", ...args] = process.argv.slice(2);
var root = process.cwd();
if (command === "help" || command === "--help" || command === "-h") {
  console.log(`Usage: expo-svelte <command>

  init       turn a SvelteKit project (npx sv create) into an Expo Svelte app; \`init --help\` lists its options
  doctor     check the app's setup (peer versions, Vite and Expo wiring, push); \`doctor --server\` checks the push server's credentials instead
  push       \`push send\` sends one push message to one device with the server's credentials; \`push --help\` and \`push send --help\` list the options
  android    sync, prebuild if android/ is missing, build and run on a device or emulator (arguments go to expo run:android)
  ios        the same for iOS (a Mac with Xcode)
  dev        regenerate .expo-svelte/ when a route file changes and start the Vite 8 native dev server
  build      export the Hermes bytecode of a platform (--platform android|ios [--report]) without building the host
  bundle     React Native Gradle / Xcode release bundle hook powered by Vite 8 / Rolldown + hermesc
  export     export Hermes bytecode bundles, assets, and metadata.json for EAS Update (\`eas update --skip-bundler\`)
  sync       only regenerate .expo-svelte/
  css <file> compile the app's CSS file (Tailwind 4) into the class table of \`class\` (.expo-svelte/classes.<variant>.ts); --variant <name> picks the variant, --json prints the result as JSON`);
  process.exit(0);
}
if (command === "init") {
  const { runInit } = await import("./chunks/init-app-D3IJF4C3.js");
  process.exit(runInit(root, args));
}
async function exitAfterFlush(status) {
  for (const stream of [process.stdout, process.stderr]) await new Promise((flushed) => stream.write("", () => flushed()));
  process.exit(status);
}
if (command === "doctor") {
  const { runDoctor } = await import("./chunks/doctor-QRHMYSXQ.js");
  await exitAfterFlush(await runDoctor(root, args));
}
if (command === "push") {
  const { runPush } = await import("./chunks/cli-GN7HQKOW.js");
  await exitAfterFlush(await runPush(root, args));
}
if (command === "android-autolinking") {
  const { runAndroidAutolinking } = await import("./chunks/autolinking-G4YU5IPZ.js");
  await exitAfterFlush(runAndroidAutolinking(args));
}
if (command === "css") {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: expo-svelte css <css file> [--variant <name>] [--json]");
    await exitAfterFlush(0);
  }
  const { buildClasses } = await import("./chunks/build-NJ7G32MF.js");
  const variantIndex = args.indexOf("--variant");
  const file = args.find((arg, index) => !arg.startsWith("--") && (variantIndex < 0 || index !== variantIndex + 1));
  if (file === void 0) throw new Error("Usage: expo-svelte css <css file> [--variant <name>] [--json]");
  try {
    const result = await buildClasses({ root, css: file, variant: variantIndex < 0 ? variantName() : args[variantIndex + 1] ?? variantName() });
    if (args.includes("--json")) await new Promise((flushed) => process.stdout.write(JSON.stringify(result), () => flushed()));
    else {
      console.log(`expo-svelte: ${result.changed ? "wrote" : "kept"} ${result.file}`);
      for (const { className, property, reason } of result.unsupported) console.log(`  ${className}: ${property}: ${reason}`);
      for (const line of result.skipped) console.log(`  ${line}: ignored (plugins and JS config do not apply on native)`);
    }
    process.exit(0);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
if (command === "bundle") {
  const { runBundleCli } = await import("./chunks/bundle-cli-GVW3SF3M.js");
  await exitAfterFlush(await runBundleCli(root, args));
}
if (command === "export") {
  const { runExportCli } = await import("./chunks/export-BCPAUNVR.js");
  await exitAfterFlush(await runExportCli(root, args));
}
if (command !== "build" && command !== "android" && command !== "ios" && command !== "dev" && command !== "sync") {
  throw new Error(`Unknown command: ${command}. Use init, dev, android, ios, build, bundle, export, sync, css, doctor or push.`);
}
if (args.includes("--help") || args.includes("-h")) {
  if (command === "build") {
    console.log(`Usage: expo-svelte build [--platform android|ios] [--css <file>] [--variant <name>] [--report] [--keep-js] [--reset-cache]

  Export the Hermes bytecode bundle of a platform without building the native host.`);
  } else if (command === "dev") {
    console.log(`Usage: expo-svelte dev [--port <n>] [--css <file>] [--variant <name>] [--reset-cache]

  Regenerate .expo-svelte/ when a route file changes and start the Vite 8 native dev server.`);
  } else if (command === "android" || command === "ios") {
    console.log(`Usage: expo-svelte ${command} [--port <n>] [--css <file>] [--variant <name>] [--reset-cache] [--no-bundler] [...expo-args]

  Sync .expo-svelte/, prebuild if the native directory is missing, and run on a device or emulator.`);
  } else if (command === "sync") {
    console.log(`Usage: expo-svelte sync

  Regenerate .expo-svelte/ route tables without starting a bundler or build.`);
  }
  await exitAfterFlush(0);
}
await syncNative(root);
var flagValue = (name) => {
  const idx = args.indexOf(name);
  if (idx >= 0) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : void 0;
};
var stripCliFlags = (rawArgs) => {
  const out = [];
  for (let i = 0; i < rawArgs.length; i++) {
    const a = rawArgs[i];
    if (a === "--css" || a === "--variant") {
      i++;
      continue;
    }
    if (a.startsWith("--css=") || a.startsWith("--variant=")) continue;
    out.push(a);
  }
  return out;
};
if (command === "build") {
  const platform = flagValue("--platform") ?? "android";
  if (platform !== "ios" && platform !== "android") throw new Error("Choose --platform android or ios");
  const css = flagValue("--css");
  const variant = flagValue("--variant");
  await exportNative(root, platform, {
    css,
    variant,
    report: args.includes("--report"),
    keepJs: args.includes("--keep-js"),
    resetCache: args.includes("--reset-cache")
  });
} else if (command === "android" || command === "ios") {
  const passthrough = stripCliFlags(args);
  let viteServer;
  if (!passthrough.includes("--no-bundler")) {
    const { startNativeDevServer } = await import("./chunks/bundler-BLCZG2RZ.js");
    const rawPort = flagValue("--port") ?? flagValue("-p");
    const port = rawPort ? Number(rawPort) : 8081;
    const srv = await startNativeDevServer({ root, port, host: true, css: flagValue("--css"), variant: flagValue("--variant"), resetCache: args.includes("--reset-cache") });
    viteServer = srv;
    console.log(`expo-svelte: Vite 8 native dev server listening on ${srv.url}`);
    passthrough.push("--no-bundler");
  }
  const child = runExpo(root, [`run:${command}`, ...passthrough]);
  const stop = () => {
    child.kill("SIGINT");
    void viteServer?.close();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", () => {
    child.kill("SIGTERM");
    void viteServer?.close();
  });
  child.once("error", (error) => {
    console.error(error);
    void viteServer?.close();
    process.exitCode = 1;
  });
  child.once("exit", (code) => {
    process.exitCode = code ?? 1;
    if (code !== 0) void viteServer?.close();
  });
} else if (command === "dev") {
  let syncing = Promise.resolve();
  const watcher = watch(resolve(root, "src/routes"), { recursive: true }, (_event, file) => {
    if (file && /(?:^|[/\\])\+?(?:mobile|layout\.mobile)\.svelte$/.test(file)) {
      syncing = syncing.then(() => syncNative(root)).catch((error) => {
        if (!(error instanceof Error && error.name === "CompileError")) console.error(error);
      });
    }
  });
  const { startNativeDevServer } = await import("./chunks/bundler-BLCZG2RZ.js");
  const rawPort = flagValue("--port") ?? flagValue("-p");
  const port = rawPort ? Number(rawPort) : 8081;
  const srv = await startNativeDevServer({
    root,
    port,
    host: true,
    css: flagValue("--css"),
    variant: flagValue("--variant"),
    resetCache: args.includes("--reset-cache")
  });
  console.log(`expo-svelte dev (Vite 8 · Rolldown + Hermes)
  ready on ${srv.url} (android & ios · press r to reload, q to quit)`);
  const stop = async () => {
    watcher.close();
    await srv.close();
    process.exit(0);
  };
  process.once("SIGINT", () => {
    void stop();
  });
  process.once("SIGTERM", () => {
    void stop();
  });
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (key) => {
      if (key === "" || key === "q") void stop();
      else if (key === "r") {
        console.log("  [expo-svelte] reloading connected devices...");
        srv.reloadAll();
      } else if (key === "c") console.clear();
    });
  }
  await new Promise(() => {
  });
}
