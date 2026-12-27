import { describe, expect, test } from "bun:test";
import type { PluginBuild } from "esbuild";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { bundle } from "../../support/bundle.ts";
import { createProject } from "../../support/project.ts";

const root = resolve(import.meta.dirname, "../../..");

const stubs: Record<string, string> = {
  "react-native/Libraries/AppState/AppState": "export default { addEventListener: () => ({ remove() {} }) };",
  "react-native/Libraries/Network/FormData": "export default class RnFormData { _parts = []; getParts() { return []; } };",
  "react-native/Libraries/Blob/Blob": "export default class RnBlob {};",
  "react-native/Libraries/Blob/FileReader": "export default class RnFileReader {};",
  "react-native/Libraries/Network/XMLHttpRequest": "export default class RnXhr { send() {} };",
  "expo-modules-core": "export const requireOptionalNativeModule = () => null;",
};

const bundledPolyfills = (): Promise<string> =>
  bundle({
    entry: `
      import ${JSON.stringify(join(root, "src/polyfills.ts"))};
      import { NativeBodySource, BodyState, Body, setBodyState, cloneBodyState } from ${JSON.stringify(join(root, "src/fetch/body.ts"))};
      import { Blob } from ${JSON.stringify(join(root, "src/fetch/blob.ts"))};
      import { defineLazyGlobal } from ${JSON.stringify(join(root, "src/lazy-global.ts"))};
      globalThis.__testExports = { NativeBodySource, BodyState, Body, setBodyState, cloneBodyState, Blob, defineLazyGlobal };
    `,
    resolveDir: root,
    converters: false,
    cacheKey: "readable-stream-polyfills-190",
    plugins: [
      {
        name: "stubs-190",
        setup(builder: PluginBuild) {
          builder.onResolve(
            {
              filter: /^(react-native\/Libraries\/|expo-modules-core$|expo\/src\/winter$|#vendor\/(?:hermes-intl|react-native-mmkv|react-native-quick-crypto)$)/,
            },
            (args) => ({ path: args.path, namespace: "stub" }),
          );
          builder.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: stubs[args.path] ?? "export {};",
            loader: "js",
          }));
          builder.onLoad({ filter: /src[\\/]fetch[\\/][^\\/]+\.ts$/ }, ({ path }) => ({
            contents: `${readFileSync(path, "utf8")}\nglobalThis.__fetchLoaded = [...(globalThis.__fetchLoaded ?? []), ${JSON.stringify(path.split("/").at(-1))}];`,
            loader: "ts",
          }));
        },
      },
    ],
  }).then((built) => built.code);

async function runProbe(prelude: string, body: string): Promise<Record<string, unknown>> {
  const code = await bundledPolyfills();
  const project = createProject({}, "svelte-rs-190-");
  try {
    const file = project.write("probe.mjs", `${prelude}\n${code}\n${body}`);
    const done = Bun.spawnSync([process.execPath, file], { stdout: "pipe", stderr: "pipe" });
    if (done.exitCode !== 0) {
      throw new Error(`probe failed (${done.exitCode}):\n${done.stderr.toString()}`);
    }
    const line = done.stdout
      .toString()
      .split("\n")
      .find((entry) => entry.startsWith("PROBE "));
    if (!line) throw new Error(`missing PROBE output:\n${done.stdout.toString()}\n${done.stderr.toString()}`);
    return JSON.parse(line.slice(6)) as Record<string, unknown>;
  } finally {
    project.remove();
  }
}

describe("#190: Hermes ReadableStream polyfill & lazy installation", () => {
  test("installs lazy getter when ReadableStream is absent OR predefined as undefined, with zero eager src/fetch/ loads", async () => {
    for (const mode of ["deleted", "own-undefined"] as const) {
      const prelude =
        mode === "deleted"
          ? "globalThis.window = globalThis; delete globalThis.ReadableStream;"
          : 'globalThis.window = globalThis; Object.defineProperty(globalThis, "ReadableStream", { value: undefined, writable: true, configurable: true, enumerable: false });';

      const seen = await runProbe(
        prelude,
        `
        (async () => {
          const desc = Object.getOwnPropertyDescriptor(globalThis, "ReadableStream");
          const loadedAtBoot = [...(globalThis.__fetchLoaded ?? [])].filter((f) => f !== "body.ts" && f !== "blob.ts");
          // Actually verify polyfills.ts itself didn't load readable-stream.ts before first read:
          const loadedBeforeRead = (globalThis.__fetchLoaded ?? []).includes("readable-stream.ts");
          const typeofAfterRead = typeof globalThis.ReadableStream;
          const loadedAfterRead = (globalThis.__fetchLoaded ?? []).includes("readable-stream.ts");
          const descAfter = Object.getOwnPropertyDescriptor(globalThis, "ReadableStream");

          const { NativeBodySource, BodyState, Body, setBodyState, cloneBodyState, defineLazyGlobal } = globalThis.__testExports;

          // 1. Reader + for-await + highWaterMark: 0 (no pre-pull until read)
          let pulls = 0;
          const s = new ReadableStream({
            async pull(ctrl) {
              pulls++;
              if (pulls === 1) ctrl.enqueue(new Uint8Array([10, 20]));
              else if (pulls === 2) ctrl.enqueue(new Uint8Array([30]));
              else ctrl.close();
            },
          }, { highWaterMark: 0 });
          const pullsBeforeRead = pulls;
          const chunks = [];
          for await (const c of s) chunks.push(Array.from(c));

          // 2. Response.clone() preserves usage.disturbed = false until branch read, and tee() forwards cancel reasons
          let upstreamPulls = 0;
          let canceledWith = null;
          const fakeReq = {
            read: async () => {
              upstreamPulls++;
              if (upstreamPulls === 1) return new Uint8Array([1, 2]).buffer;
              return null;
            },
            cancel: () => { canceledWith = "native-canceled"; },
            arrayBuffer: async () => new ArrayBuffer(0),
            text: async () => "",
            blob: async () => null,
          };
          const src = new NativeBodySource(fakeReq, () => {});
          const b1State = new BodyState(src);
          const b1 = new Body();
          setBodyState(b1, b1State);
          const b2State = cloneBodyState(b1State);
          const b2 = new Body();
          setBodyState(b2, b2State);
          const disturbedBeforeCloneRead = [b1.bodyUsed, b2.bodyUsed, upstreamPulls];
          const t1 = await b1.text();
          const t2 = await b2.text();

          let teeCancelReasons = null;
          const cancelable = new ReadableStream({
            pull() {},
            cancel(r) { teeCancelReasons = r; },
          }, { highWaterMark: 0 });
          const [tb1, tb2] = cancelable.tee();
          await Promise.all([tb1.cancel("r1"), tb2.cancel("r2")]);

          // 3. Rejected async pull() + sync start() controller.error() + mid-stream abort()
          const errPullStream = new NativeBodySource({
            read: async () => { throw new Error("socket reset"); },
            cancel: () => {},
            arrayBuffer: async () => new ArrayBuffer(0),
            text: async () => "",
            blob: async () => null,
          }, () => {}).stream({ disturbed: false });
          const errReader = errPullStream.getReader();
          let pullReadErr = null;
          let pullClosedErr = null;
          await errReader.read().catch((e) => { pullReadErr = e.message; });
          await errReader.closed.catch((e) => { pullClosedErr = e.message; });

          const abortedSrc = new NativeBodySource(fakeReq, () => {});
          abortedSrc.abort(new Error("aborted-before-start"));
          const syncErrReader = abortedSrc.stream({ disturbed: false }).getReader();
          let syncReadErr = null;
          await syncErrReader.read().catch((e) => { syncReadErr = e.message; });

          const midSrc = new NativeBodySource({
            read: () => new Promise(() => {}),
            cancel: () => {},
            arrayBuffer: async () => new ArrayBuffer(0),
            text: async () => "",
            blob: async () => null,
          }, () => {});
          const midReader = midSrc.stream({ disturbed: false }).getReader();
          const pendingRead = midReader.read();
          midSrc.abort(new Error("mid-abort"));
          let midErr = null;
          await pendingRead.catch((e) => { midErr = e.message; });

          // 4. Negative check: defineLazyGlobal's \`in\` trap leaves own-property \`undefined\` broken
          const probeScope = {};
          Object.defineProperty(probeScope, "ReadableStream", { value: undefined, writable: true, configurable: true });
          defineLazyGlobal(probeScope, "ReadableStream", () => globalThis.ReadableStream);

          console.log("PROBE " + JSON.stringify({
            hasGetterAtBoot: typeof desc?.get,
            loadedBeforeRead,
            typeofAfterRead,
            loadedAfterRead,
            settledGetter: typeof descAfter?.get,
            pullsBeforeRead,
            chunks,
            disturbedBeforeCloneRead,
            clonedBytes: [Array.from(new TextEncoder().encode(t1)), Array.from(new TextEncoder().encode(t2))],
            teeCancelReasons,
            pullReadErr,
            pullClosedErr,
            syncReadErr,
            midErr,
            lazyGlobalTrapRemainsUndefined: probeScope.ReadableStream === undefined,
          }));
        })();
        `,
      );

      expect(seen.hasGetterAtBoot).toBe("function");
      expect(seen.loadedBeforeRead).toBe(false);
      expect(seen.typeofAfterRead).toBe("function");
      expect(seen.loadedAfterRead).toBe(true);
      expect(seen.settledGetter).toBe("undefined");
      expect(seen.pullsBeforeRead).toBe(0);
      expect(seen.chunks).toEqual([[10, 20], [30]]);
      expect(seen.disturbedBeforeCloneRead).toEqual([false, false, 0]);
      expect(seen.clonedBytes).toEqual([[1, 2], [1, 2]]);
      expect(seen.teeCancelReasons).toEqual(["r1", "r2"]);
      expect(seen.pullReadErr).toContain("socket reset");
      expect(seen.pullClosedErr).toContain("socket reset");
      expect(seen.syncReadErr).toBe("aborted-before-start");
      expect(seen.midErr).toBe("mid-abort");
      expect(seen.lazyGlobalTrapRemainsUndefined).toBe(true);
    }
  });
});
