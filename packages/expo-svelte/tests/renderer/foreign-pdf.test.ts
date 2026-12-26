import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type * as ForeignPdf from "../../../expo-svelte-foreign/src/foreign/foreign-pdf.ts";
import { baseStubs, load } from "../support/bundle.ts";

type BlobUtilModule = ForeignPdf.BlobUtilModule;
const { openPdf, sha1 } = await load<typeof ForeignPdf>({
  entry: `export * from ${JSON.stringify(resolve(import.meta.dirname, "../../../expo-svelte-foreign/src/foreign/foreign-pdf.ts"))};`,
  stubs: { ...baseStubs(), "expo-svelte/bridge": "export const turboModule = () => null; export const parseColorRgba = () => null; export const flattenStyle = (style) => style; export const resolveAssetSource = (source) => source;" },
  converters: false,
});
const uri = "https://example.com/a.pdf";
const file = `/cache/${sha1(uri)}.pdf`;

/** `react-native-blob-util`'s native module over [files]: up to 0.25 its file functions take a callback, from 1.0 they return a promise. */
function blobUtil(version: "callbacks" | "promises", files: Map<string, string>, failure: unknown = null) {
  const canceled: string[] = [];
  const functions = {
    stat: (path: string) => ({ size: `${files.get(path)?.length ?? 0}`, lastModified: 0 }),
    unlink: (path: string) => void files.delete(path),
    cp: (from: string, to: string) => void files.set(to, files.get(from) ?? ""),
    cancelRequest: (task: string) => void canceled.push(task),
  };
  const module: Record<string, unknown> = {
    getConstants: () => ({ CacheDir: "/cache" }),
    writeFile: async (path: string, _encoding: string, data: string) => files.set(path, data).size,
    fetchBlob(options: { path: string; trusty: boolean }, _task: string, _method: string, _url: string, _headers: object, _body: string, done: (...values: unknown[]) => void) {
      // Android has no trust manager for this unless the app sets one.
      if (options.trusty) return done("Use of own trust manager but none defined", null, null, null);
      if (failure !== null) return done(failure, null, null, null);
      files.set(options.path, "12345");
      done(null, "path", options.path, { headers: { "Content-Length": "5" } });
    },
  };
  for (const [name, run] of Object.entries(functions) as [string, (...args: string[]) => unknown][]) {
    const native = version === "promises"
      ? async (...args: unknown[]) => {
          if (args.length !== run.length) throw new Error(`${name} takes ${run.length} arguments`);
          return run(...(args as string[]));
        }
      : (...args: unknown[]) => (args.pop() as (error: null, value: unknown) => void)(null, run(...(args as string[])));
    // A native function's `length` is its number of arguments.
    module[name] = Object.defineProperty(native, "length", { value: run.length + (version === "promises" ? 0 : 1) });
  }
  return { module: module as unknown as BlobUtilModule, canceled };
}

describe.each(["callbacks", "promises"] as const)("Pdf's file, with react-native-blob-util's %s", (version) => {
  const open = (source: object, files: Map<string, string>, failure?: unknown) => openPdf(source, { resolveAsset: () => null, module: blobUtil(version, files, failure).module }).path;

  test("a data URI is written to the cache", async () => {
    const files = new Map<string, string>();
    const path = await open({ uri: "data:application/pdf;base64,QUJD", cacheFileName: "b.pdf" }, files);
    expect([path, files.get(path)]).toEqual(["/cache/b.pdf", "QUJD"]);
  });

  test("a download is checked, moved into place, and read from the cache afterwards", async () => {
    const files = new Map<string, string>();
    expect(await open({ uri }, files)).toBe(file);
    expect([...files]).toEqual([[file, "12345"]]);
    files.set(file, "cached");
    expect(await open({ uri, cache: true }, files)).toBe(file);
    expect(files.get(file)).toBe("cached");
  });

  test("a failed download rejects with the module's message", async () => {
    await expect(open({ uri }, new Map(), version === "promises" ? { code: "ENOENT", message: "offline" } : "offline")).rejects.toThrow("offline");
  });

  test("a download can be canceled", async () => {
    const { module, canceled } = blobUtil(version, new Map());
    module.fetchBlob = () => undefined;
    const opened = openPdf({ uri }, { resolveAsset: () => null, module });
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    opened.cancel();
    expect(canceled).toHaveLength(1);
  });
});
