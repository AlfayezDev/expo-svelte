/**
 * Boundary 4 — Crash-Consistent Storage & Atomic Filesystem (`SimStorage` + `SimFS`).
 *
 * Models:
 * - `SimStorage`: standard `Storage` / MMKV key-value boundary with optional quota / I/O fault injection.
 * - `SimFS`: crash-consistent POSIX-like filesystem distinguishing `durable` (fsynced) bytes from
 *   `unflushed` dirty writes, atomic `rename()`, power-loss `crash()` (discards un-fsynced writes),
 *   torn-file `corrupt(path)`, and `ENOSPC` injection — matching `UpdateStore`, `StartupChrome`,
 *   and `NavigationStore` on Android/iOS.
 */

export type StorageFaultMode = "ok" | "throw-write" | "throw-read" | "quota";

export class SimStorage implements Storage {
  private readonly map = new Map<string, string>();
  private mode: StorageFaultMode = "ok";
  private maxEntries: number;
  writeCount = 0;
  readCount = 0;

  constructor(maxEntries = 10_000) {
    this.maxEntries = maxEntries;
  }

  setFaultMode(mode: StorageFaultMode): void {
    this.mode = mode;
  }

  get length(): number {
    return this.map.size;
  }

  key(index: number): string | null {
    const keys = [...this.map.keys()].sort();
    return keys[index] ?? null;
  }

  getItem(key: string): string | null {
    this.readCount++;
    if (this.mode === "throw-read") throw new Error(`SimStorage injected read error on "${key}"`);
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.writeCount++;
    if (this.mode === "throw-write") throw new Error(`SimStorage injected write error on "${key}"`);
    if (this.mode === "quota" || (!this.map.has(key) && this.map.size >= this.maxEntries)) {
      const err = new Error(`SimStorage QuotaExceededError on "${key}"`);
      err.name = "QuotaExceededError";
      throw err;
    }
    this.map.set(key, String(value));
  }

  removeItem(key: string): void {
    this.writeCount++;
    if (this.mode === "throw-write") throw new Error(`SimStorage injected remove error on "${key}"`);
    this.map.delete(key);
  }

  clear(): void {
    this.writeCount++;
    this.map.clear();
  }

  /** Deterministic snapshot for `stateDigest()`. */
  snapshot(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const k of [...this.map.keys()].sort()) {
      out[k] = this.map.get(k)!;
    }
    return out;
  }
}

type FileRecord = {
  bytes: Uint8Array;
  fsynced: boolean;
};

/**
 * Crash-consistent filesystem simulator for `UpdateStore`, `StartupChrome`, and `NavigationStore`.
 *
 * Durability law:
 * - `writeFile(path, data, { fsync: false })` writes to the OS page cache (`dirty`); a `crash()`
 *   before `fsync(path)` or `atomicWrite()` reverts the file to its last `durable` image (or absent).
 * - `atomicWrite(path, data)` models `write(tmp) -> fsync(tmp) -> rename(tmp, path)` cleanly, or
 *   can be interrupted mid-flight when `injectCrashBeforeRename` is armed.
 */
export class SimFS {
  private durable = new Map<string, Uint8Array>();
  private live = new Map<string, FileRecord>();
  private enospc = false;
  crashCount = 0;
  corruptCount = 0;

  setFull(full: boolean): void {
    this.enospc = full;
  }

  exists(path: string): boolean {
    return this.live.has(path);
  }

  readBytes(path: string): Uint8Array | null {
    const rec = this.live.get(path);
    return rec ? rec.bytes.slice() : null;
  }

  readText(path: string): string | null {
    const bytes = this.readBytes(path);
    return bytes ? new TextDecoder().decode(bytes) : null;
  }

  writeBytes(path: string, data: Uint8Array, options: { fsync?: boolean } = {}): void {
    if (this.enospc) throw new Error(`ENOSPC: SimFS disk full writing ${path}`);
    const copy = data.slice();
    const fsynced = options.fsync === true;
    this.live.set(path, { bytes: copy, fsynced });
    if (fsynced) this.durable.set(path, copy.slice());
  }

  writeText(path: string, text: string, options: { fsync?: boolean } = {}): void {
    this.writeBytes(path, new TextEncoder().encode(text), options);
  }

  fsync(path: string): void {
    const rec = this.live.get(path);
    if (!rec) return;
    rec.fsynced = true;
    this.durable.set(path, rec.bytes.slice());
  }

  /** Atomic rename (`tmp -> dst`). If `tmp` was fsynced, `dst` becomes immediately durable. */
  rename(src: string, dst: string): void {
    const rec = this.live.get(src);
    if (!rec) throw new Error(`ENOENT: SimFS rename missing ${src}`);
    this.live.delete(src);
    this.live.set(dst, rec);
    if (rec.fsynced) {
      this.durable.delete(src);
      this.durable.set(dst, rec.bytes.slice());
    }
  }

  unlink(path: string, options: { fsyncDir?: boolean } = {}): void {
    this.live.delete(path);
    if (options.fsyncDir !== false) this.durable.delete(path);
  }

  /**
   * Models `write(tmp) -> fsync(tmp) -> rename(tmp, path)`.
   * When `crashBeforeRename` is true, simulates power loss right after writing `.tmp` and before `rename`:
   * the old `path` stays intact durably while `.tmp` is left as an orphan on disk.
   */
  atomicWriteText(path: string, text: string, crashBeforeRename = false): boolean {
    const tmp = `${path}.tmp`;
    this.writeText(tmp, text, { fsync: true });
    if (crashBeforeRename) {
      this.crash();
      return false;
    }
    this.rename(tmp, path);
    return true;
  }

  /** Injects bit/truncation corruption into an existing file (testing corrupt-index recovery). */
  corrupt(path: string, truncatedBytes?: Uint8Array): void {
    const rec = this.live.get(path);
    if (!rec) return;
    this.corruptCount++;
    const bad = truncatedBytes ?? rec.bytes.slice(0, Math.max(1, Math.floor(rec.bytes.length / 2)));
    this.live.set(path, { bytes: bad, fsynced: true });
    this.durable.set(path, bad.slice());
  }

  /** Simulates sudden process death / power loss: drops all non-fsynced page-cache writes. */
  crash(): void {
    this.crashCount++;
    this.live.clear();
    for (const [k, v] of this.durable) {
      this.live.set(k, { bytes: v.slice(), fsynced: true });
    }
  }

  listFiles(prefix = ""): string[] {
    const out: string[] = [];
    for (const key of this.live.keys()) {
      if (key.startsWith(prefix)) out.push(key);
    }
    return out.sort();
  }

  /** Deterministic snapshot of live files (UTF-8 decoded length + hex preview) for `stateDigest()`. */
  snapshot(): Record<string, { len: number; fsynced: boolean; text: string }> {
    const out: Record<string, { len: number; fsynced: boolean; text: string }> = {};
    for (const path of this.listFiles()) {
      const rec = this.live.get(path)!;
      out[path] = {
        len: rec.bytes.byteLength,
        fsynced: rec.fsynced,
        text: new TextDecoder().decode(rec.bytes),
      };
    }
    return out;
  }
}
