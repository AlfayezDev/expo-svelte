/**
 * Flow-free stand-ins for the four React Native networking modules that `src/fetch/rn.ts` requires on demand:
 * `FormData`, `Blob`, `FileReader`, and `XMLHttpRequest` (React Native ships them as Flow `.js`, which Bun cannot parse directly).
 *
 * Registered once via `Bun.plugin` so both `bun test` (all files in one process, preserving `instanceof RnFormData`
 * identity between `tests/web-apis/fetch/` and `tests/dst/`) and standalone `bun tests/dst/cli.ts` share the exact same shims.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** React Native's FormData as it is in `Libraries/Network/FormData.js` (the class XHR recognises), without the Flow annotations. */
export class RnFormData {
  _parts: [string, unknown][] = [];

  append(key: string, value: unknown): void {
    this._parts.push([key, value]);
  }

  getAll(key: string): unknown[] {
    return this._parts.filter(([name]) => name === key).map(([, value]) => value);
  }

  getParts(): Record<string, unknown>[] {
    return this._parts.map(([name, value]) => {
      const headers: Record<string, string> = { "content-disposition": `form-data; name="${name}"` };
      if (typeof value === "object" && !Array.isArray(value) && value) {
        const file = value as { name?: unknown; type?: unknown };
        if (typeof file.name === "string") headers["content-disposition"] += `; filename="${encodeURIComponent(file.name.replace(/\//g, "_"))}"`;
        if (typeof file.type === "string") headers["content-type"] = file.type;
        return { ...value, headers, fieldName: name };
      }
      return { string: String(value), headers, fieldName: name };
    });
  }
}

/** React Native's Blob: `data.blobId` into a native store that only its FileReader reads. */
const rnStore = new Map<string, Uint8Array>();
let rnCount = 0;

export class RnBlob {
  data: { blobId: string; offset: number; size: number; type: string };
  constructor(blobId: string, size: number, type: string) {
    this.data = { blobId, offset: 0, size, type };
  }

  get size(): number {
    return this.data.size;
  }

  get type(): string {
    return this.data.type;
  }
}

export function makeRnBlob(bytes: Uint8Array, type = ""): RnBlob {
  const id = `rn-${++rnCount}`;
  rnStore.set(id, bytes);
  return new RnBlob(id, bytes.length, type);
}

/** The reads of React Native's FileReader that the interop made (what a check counts to say that the slow path was taken). */
export const rnReads: string[] = [];

export class RnFileReader extends EventTarget {
  result: ArrayBuffer | string | null = null;
  error: Error | null = null;

  readAsArrayBuffer(blob: RnBlob): void {
    rnReads.push(blob.data.blobId);
    queueMicrotask(() => {
      const bytes = rnStore.get(blob.data.blobId);
      if (bytes === undefined) {
        this.error = new Error("no such blob");
        this.dispatchEvent(new Event("error"));
        return;
      }
      this.result = bytes.slice(blob.data.offset, blob.data.offset + blob.data.size).buffer;
      this.dispatchEvent(new Event("load"));
    });
  }
}

/**
 * React Native's XMLHttpRequest as far as the library meets it: `send` converts the body as `convertRequestBody` does (its own Blob and FormData are recognised, anything else is
 * passed on as it is) and hands it to "networking", which here keeps it in `sent` and, for a `{ uri }` body, reads the file at that moment the way native code would. `finish()` ends
 * the request: `loadend`.
 */
export class RnXhr extends EventTarget {
  _headers: Record<string, string> = {};
  sent: { body: unknown; headers: Record<string, string>; file?: Uint8Array; parts?: unknown[] } | undefined;

  setRequestHeader(name: string, value: string): void {
    this._headers[name.toLowerCase()] = String(value);
  }

  /** Makes the next `send` throw, as React Native's does for a request that was not opened. */
  failNext = false;

  send(body: unknown): void {
    if (this.failNext) throw new Error("Request has not been opened");
    const data = typeof body === "string" ? { string: body } : body instanceof RnBlob ? { blob: body.data } : body instanceof RnFormData ? { formData: body.getParts() } : body;
    this.sent = { body: data, headers: { ...this._headers } };
    const uri = (data as { uri?: unknown } | null)?.uri;
    if (typeof uri === "string") this.sent.file = new Uint8Array(readFileSync(fileURLToPath(uri)));
    const parts = (data as { formData?: { uri?: string }[] } | null)?.formData;
    if (parts !== undefined) this.sent.parts = parts.map((part) => ({ ...part, file: part.uri === undefined ? undefined : new Uint8Array(readFileSync(fileURLToPath(part.uri))) }));
  }

  finish(): void {
    this.dispatchEvent(new Event("loadend"));
  }
}

let installed = false;

/** Idempotently registers the four Flow-free React Native networking shims in Bun's module loader. */
export function installRnNetworkShims(): void {
  if (installed) return;
  installed = true;
  if (typeof Bun === "undefined" || typeof Bun.plugin !== "function") return;
  const modules: Record<string, unknown> = {
    "react-native/Libraries/Network/XMLHttpRequest": RnXhr,
    "react-native/Libraries/Network/FormData": RnFormData,
    "react-native/Libraries/Blob/Blob": RnBlob,
    "react-native/Libraries/Blob/FileReader": RnFileReader,
  };
  Bun.plugin({
    name: "expo-svelte-rn-network-shims",
    setup(build) {
      for (const [specifier, value] of Object.entries(modules)) {
        build.module(specifier, () => ({
          exports: { default: value },
          loader: "object",
        }));
      }
    },
  });
}
