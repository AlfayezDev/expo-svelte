/**
 * Pragmatic Web `IndexedDB` (`indexedDB`, `IDBKeyRange`) over a key-value binary backend (MMKV on the device, in-memory in tests).
 *
 * Designed for offline caches, binary snapshot stores (`Uint8Array` stored directly as raw bytes without base64 overhead), and standard
 * IDB helpers (`idb`, `idb-keyval`). Loaded lazily on the first read of `globalThis.indexedDB` (`loadIndexedDB`), so an app that never
 * opens a database pays zero boot cost and never loads MMKV.
 */
import type { MMKV } from "react-native-mmkv";

/** Raw binary key-value backend for one logical store (MMKV instance on native, `Map` in tests). */
export interface IndexedDBStoreBackend {
  get(key: string): Uint8Array | undefined;
  set(key: string, value: Uint8Array): void;
  remove(key: string): void;
  clear(): void;
  keys(): string[];
}

/** Factory opening isolated binary stores by id, plus a metadata store. */
export interface IndexedDBBackend {
  openStore(id: string): IndexedDBStoreBackend;
}

const META_STORE_ID = "expo-svelte.idb.meta";
const STORE_PREFIX = "expo-svelte.idb.s.";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Value encoding tags stored as byte 0 of every persisted record. */
const TAG_UNDEFINED = 0x00;
const TAG_UINT8ARRAY = 0x01;
const TAG_JSON = 0x02;
const TAG_ARRAYBUFFER = 0x03;
const TAG_DATE = 0x04;

function domException(message: string, name: string): Error {
  return typeof DOMException === "function" ? new DOMException(message, name) : Object.assign(new Error(message), { name });
}

function encodeValue(value: unknown): Uint8Array {
  if (value === undefined) return new Uint8Array([TAG_UNDEFINED]);
  if (value instanceof Uint8Array && value.constructor === Uint8Array) {
    const out = new Uint8Array(1 + value.byteLength);
    out[0] = TAG_UINT8ARRAY;
    out.set(value, 1);
    return out;
  }
  if (value instanceof ArrayBuffer) {
    const bytes = new Uint8Array(value);
    const out = new Uint8Array(1 + bytes.byteLength);
    out[0] = TAG_ARRAYBUFFER;
    out.set(bytes, 1);
    return out;
  }
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    const out = new Uint8Array(1 + bytes.byteLength);
    out[0] = TAG_UINT8ARRAY;
    out.set(bytes, 1);
    return out;
  }
  if (value instanceof Date) {
    const out = new Uint8Array(9);
    out[0] = TAG_DATE;
    new DataView(out.buffer).setFloat64(1, value.getTime(), false);
    return out;
  }
  const json = encoder.encode(JSON.stringify(value));
  const out = new Uint8Array(1 + json.byteLength);
  out[0] = TAG_JSON;
  out.set(json, 1);
  return out;
}

function decodeValue(bytes: Uint8Array): unknown {
  if (bytes.byteLength === 0) return undefined;
  const tag = bytes[0];
  if (tag === TAG_UNDEFINED) return undefined;
  if (tag === TAG_UINT8ARRAY) return bytes.slice(1);
  if (tag === TAG_ARRAYBUFFER) return bytes.slice(1).buffer;
  if (tag === TAG_DATE && bytes.byteLength >= 9) {
    return new Date(new DataView(bytes.buffer, bytes.byteOffset + 1, 8).getFloat64(0, false));
  }
  if (tag === TAG_JSON) return JSON.parse(decoder.decode(bytes.subarray(1))) as unknown;
  return undefined;
}

/** Spec-ordered IDB key type rank: number < Date < string < binary < array. */
function keyRank(key: IDBValidKey): number {
  if (typeof key === "number") return 0;
  if (key instanceof Date) return 1;
  if (typeof key === "string") return 2;
  if (key instanceof ArrayBuffer || ArrayBuffer.isView(key)) return 3;
  if (Array.isArray(key)) return 4;
  throw domException("The parameter is not a valid key.", "DataError");
}

function toBytes(input: ArrayBuffer | ArrayBufferView): Uint8Array {
  return input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
}

/** IndexedDB spec `cmp(a, b)`: returns `-1`, `0`, or `1`. */
export function compareKeys(a: IDBValidKey, b: IDBValidKey): number {
  const rankA = keyRank(a);
  const rankB = keyRank(b);
  if (rankA !== rankB) return rankA < rankB ? -1 : 1;
  if (rankA === 0) {
    const na = a as number;
    const nb = b as number;
    if (Number.isNaN(na) || Number.isNaN(nb)) throw domException("NaN is not a valid key.", "DataError");
    return na < nb ? -1 : na > nb ? 1 : 0;
  }
  if (rankA === 1) {
    const da = (a as Date).getTime();
    const db = (b as Date).getTime();
    if (Number.isNaN(da) || Number.isNaN(db)) throw domException("Invalid Date is not a valid key.", "DataError");
    return da < db ? -1 : da > db ? 1 : 0;
  }
  if (rankA === 2) {
    const sa = a as string;
    const sb = b as string;
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  }
  if (rankA === 3) {
    const ba = toBytes(a as ArrayBuffer | ArrayBufferView);
    const bb = toBytes(b as ArrayBuffer | ArrayBufferView);
    const len = Math.min(ba.byteLength, bb.byteLength);
    for (let i = 0; i < len; i++) {
      if (ba[i] !== bb[i]) return (ba[i] ?? 0) < (bb[i] ?? 0) ? -1 : 1;
    }
    return ba.byteLength < bb.byteLength ? -1 : ba.byteLength > bb.byteLength ? 1 : 0;
  }
  const aa = a as IDBValidKey[];
  const ab = b as IDBValidKey[];
  const len = Math.min(aa.length, ab.length);
  for (let i = 0; i < len; i++) {
    const diff = compareKeys(aa[i] as IDBValidKey, ab[i] as IDBValidKey);
    if (diff !== 0) return diff;
  }
  return aa.length < ab.length ? -1 : aa.length > ab.length ? 1 : 0;
}

/** Encodes an `IDBValidKey` into a non-empty MMKV storage key string and decodes it back losslessly. */
function encodeKey(key: IDBValidKey): string {
  const rank = keyRank(key);
  if (rank === 2) return `s:${key as string}`;
  if (rank === 0) {
    if (Number.isNaN(key as number)) throw domException("NaN is not a valid key.", "DataError");
    return `n:${String(key)}`;
  }
  if (rank === 1) {
    const t = (key as Date).getTime();
    if (Number.isNaN(t)) throw domException("Invalid Date is not a valid key.", "DataError");
    return `d:${String(t)}`;
  }
  if (rank === 3) {
    const bytes = toBytes(key as ArrayBuffer | ArrayBufferView);
    let hex = "";
    for (let i = 0; i < bytes.byteLength; i++) hex += (bytes[i] ?? 0).toString(16).padStart(2, "0");
    return `b:${hex}`;
  }
  return `a:${JSON.stringify((key as IDBValidKey[]).map(encodeKey))}`;
}

function decodeKey(encoded: string): IDBValidKey {
  const tag = encoded.slice(0, 2);
  const body = encoded.slice(2);
  if (tag === "s:") return body;
  if (tag === "n:") return Number(body);
  if (tag === "d:") return new Date(Number(body));
  if (tag === "b:") {
    const out = new Uint8Array(body.length / 2);
    for (let i = 0; i < out.byteLength; i++) out[i] = parseInt(body.slice(i * 2, i * 2 + 2), 16);
    return out.buffer;
  }
  if (tag === "a:") return (JSON.parse(body) as string[]).map(decodeKey);
  return encoded;
}

/** Standard `IDBKeyRange` implementation for `only`, `lowerBound`, `upperBound`, `bound`, and `includes`. */
export class PolyfillIDBKeyRange {
  readonly lower: IDBValidKey | undefined;
  readonly upper: IDBValidKey | undefined;
  readonly lowerOpen: boolean;
  readonly upperOpen: boolean;

  constructor(lower: IDBValidKey | undefined, upper: IDBValidKey | undefined, lowerOpen: boolean, upperOpen: boolean) {
    this.lower = lower;
    this.upper = upper;
    this.lowerOpen = lowerOpen;
    this.upperOpen = upperOpen;
  }

  static only(value: IDBValidKey): PolyfillIDBKeyRange {
    keyRank(value);
    return new PolyfillIDBKeyRange(value, value, false, false);
  }

  static lowerBound(lower: IDBValidKey, open = false): PolyfillIDBKeyRange {
    keyRank(lower);
    return new PolyfillIDBKeyRange(lower, undefined, Boolean(open), true);
  }

  static upperBound(upper: IDBValidKey, open = false): PolyfillIDBKeyRange {
    keyRank(upper);
    return new PolyfillIDBKeyRange(undefined, upper, true, Boolean(open));
  }

  static bound(lower: IDBValidKey, upper: IDBValidKey, lowerOpen = false, upperOpen = false): PolyfillIDBKeyRange {
    const cmp = compareKeys(lower, upper);
    if (cmp > 0 || (cmp === 0 && (lowerOpen || upperOpen))) {
      throw domException("The lower key is greater than the upper key.", "DataError");
    }
    return new PolyfillIDBKeyRange(lower, upper, Boolean(lowerOpen), Boolean(upperOpen));
  }

  includes(key: IDBValidKey): boolean {
    keyRank(key);
    if (this.lower !== undefined) {
      const cmp = compareKeys(key, this.lower);
      if (cmp < 0 || (cmp === 0 && this.lowerOpen)) return false;
    }
    if (this.upper !== undefined) {
      const cmp = compareKeys(key, this.upper);
      if (cmp > 0 || (cmp === 0 && this.upperOpen)) return false;
    }
    return true;
  }
}

function isKeyRange(value: unknown): value is PolyfillIDBKeyRange {
  return (
    value instanceof PolyfillIDBKeyRange ||
    (value !== null && typeof value === "object" && "lowerOpen" in value && "upperOpen" in value && typeof (value as { includes?: unknown }).includes === "function")
  );
}

type EventHandler = ((event: unknown) => void) | null;
type EventRecord = { type: string; target: unknown; currentTarget: unknown };

class MiniEventTarget {
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  addEventListener(type: string, listener: ((event: unknown) => void) | { handleEvent(event: unknown): void } | null): void {
    if (!listener) return;
    const fn = typeof listener === "function" ? listener : (ev: unknown) => listener.handleEvent(ev);
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, listener: ((event: unknown) => void) | null): void {
    if (!listener) return;
    this.listeners.get(type)?.delete(listener);
  }

  protected emit(type: string, extra?: Record<string, unknown>): void {
    const event: EventRecord & Record<string, unknown> = { type, target: this, currentTarget: this, ...extra };
    const prop = (this as unknown as Record<string, EventHandler>)[`on${type}`];
    if (typeof prop === "function") prop.call(this, event);
    const set = this.listeners.get(type);
    if (set) for (const fn of [...set]) fn.call(this, event);
  }
}

function createDOMStringList(getNames: () => string[]): DOMStringList {
  const list = {
    get length() { return getNames().length; },
    contains(name: string) { return getNames().includes(name); },
    item(index: number) { return getNames()[index] ?? null; },
    [Symbol.iterator]() { return getNames()[Symbol.iterator](); },
  };
  return new Proxy(list, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) return getNames()[Number(prop)];
      return Reflect.get(target, prop, receiver);
    },
  }) as unknown as DOMStringList;
}

class PolyfillIDBRequest<T = unknown> extends MiniEventTarget {
  result: T = undefined as T;
  error: Error | null = null;
  readyState: "pending" | "done" = "pending";
  source: unknown = null;
  transaction: PolyfillIDBTransaction | null = null;
  onsuccess: EventHandler = null;
  onerror: EventHandler = null;

  _succeed(value: T): void {
    this.result = value;
    this.readyState = "done";
    this.emit("success");
  }

  _fail(error: Error): void {
    this.error = error;
    this.readyState = "done";
    this.emit("error");
  }
}

class PolyfillIDBOpenDBRequest extends PolyfillIDBRequest<PolyfillIDBDatabase> {
  onupgradeneeded: EventHandler = null;
  onblocked: EventHandler = null;

  _upgrade(db: PolyfillIDBDatabase, oldVersion: number, newVersion: number, tx: PolyfillIDBTransaction): void {
    this.result = db;
    this.transaction = tx;
    this.emit("upgradeneeded", { oldVersion, newVersion });
  }
}

type StoreMeta = {
  keyPath?: string | string[] | null;
  autoIncrement?: boolean;
  nextKey?: number;
};

type DbMeta = {
  version: number;
  stores: Record<string, StoreMeta>;
};

const scheduleTask = (fn: () => void): void => {
  if (typeof queueMicrotask === "function") queueMicrotask(fn);
  else void Promise.resolve().then(fn);
};

function sanitizeId(value: string): string {
  // MMKV instance IDs become filenames on Android/iOS; hex-encode non-ASCII/path chars deterministically.
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value[i] ?? "";
    if (/^[a-zA-Z0-9._-]$/.test(ch)) out += ch;
    else out += `_${value.charCodeAt(i).toString(16)}_`;
  }
  return out;
}

function storeStorageId(dbName: string, storeName: string): string {
  return `${STORE_PREFIX}${sanitizeId(dbName)}__${sanitizeId(storeName)}`;
}

function readKeyPath(value: unknown, keyPath: string | string[]): IDBValidKey | undefined {
  if (Array.isArray(keyPath)) {
    const out: IDBValidKey[] = [];
    for (const part of keyPath) {
      const v = readKeyPath(value, part);
      if (v === undefined) return undefined;
      out.push(v);
    }
    return out;
  }
  let cur: unknown = value;
  for (const part of keyPath.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur as IDBValidKey | undefined;
}

function writeKeyPath(value: unknown, keyPath: string, key: IDBValidKey): void {
  if (value === null || typeof value !== "object") return;
  const parts = keyPath.split(".");
  let cur = value as Record<string, unknown>;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i] as string;
    if (cur[part] === null || typeof cur[part] !== "object") cur[part] = {};
    cur = cur[part] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1] as string] = key;
}

class PolyfillIDBObjectStore {
  readonly name: string;
  readonly keyPath: string | string[] | null;
  readonly autoIncrement: boolean;
  readonly transaction: PolyfillIDBTransaction;
  private readonly storeBackend: IndexedDBStoreBackend;
  private readonly meta: StoreMeta;
  private readonly saveMeta: () => void;

  constructor(
    name: string,
    meta: StoreMeta,
    storeBackend: IndexedDBStoreBackend,
    transaction: PolyfillIDBTransaction,
    saveMeta: () => void,
  ) {
    this.name = name;
    this.keyPath = meta.keyPath ?? null;
    this.autoIncrement = Boolean(meta.autoIncrement);
    this.meta = meta;
    this.storeBackend = storeBackend;
    this.transaction = transaction;
    this.saveMeta = saveMeta;
  }

  private assertWritable(): void {
    if (this.transaction.mode === "readonly") {
      throw domException("The transaction is read-only.", "ReadOnlyError");
    }
  }

  private resolveWriteKey(value: unknown, explicitKey?: IDBValidKey): IDBValidKey {
    if (this.keyPath !== null) {
      if (explicitKey !== undefined) {
        throw domException("The object store uses in-line keys and the key parameter was provided.", "DataError");
      }
      const existing = readKeyPath(value, this.keyPath);
      if (existing !== undefined) {
        keyRank(existing);
        return existing;
      }
      if (this.autoIncrement && typeof this.keyPath === "string") {
        const next = (this.meta.nextKey ?? 0) + 1;
        this.meta.nextKey = next;
        writeKeyPath(value, this.keyPath, next);
        this.saveMeta();
        return next;
      }
      throw domException("Evaluating the object store's key path did not yield a value.", "DataError");
    }
    if (explicitKey !== undefined) {
      keyRank(explicitKey);
      if (this.autoIncrement && typeof explicitKey === "number" && explicitKey >= (this.meta.nextKey ?? 0)) {
        this.meta.nextKey = Math.floor(explicitKey);
        this.saveMeta();
      }
      return explicitKey;
    }
    if (this.autoIncrement) {
      const next = (this.meta.nextKey ?? 0) + 1;
      this.meta.nextKey = next;
      this.saveMeta();
      return next;
    }
    throw domException("The object store uses out-of-line keys and has no key generator and the key parameter was not provided.", "DataError");
  }

  private matchedEntries(query?: IDBValidKey | PolyfillIDBKeyRange | null): Array<{ rawKey: string; key: IDBValidKey }> {
    const entries: Array<{ rawKey: string; key: IDBValidKey }> = [];
    for (const rawKey of this.storeBackend.keys()) {
      const key = decodeKey(rawKey);
      if (query === undefined || query === null) {
        entries.push({ rawKey, key });
      } else if (isKeyRange(query)) {
        if (query.includes(key)) entries.push({ rawKey, key });
      } else if (compareKeys(key, query) === 0) {
        entries.push({ rawKey, key });
      }
    }
    entries.sort((a, b) => compareKeys(a.key, b.key));
    return entries;
  }

  put(value: unknown, key?: IDBValidKey): PolyfillIDBRequest<IDBValidKey> {
    this.assertWritable();
    const resolvedKey = this.resolveWriteKey(value, key);
    const encodedKey = encodeKey(resolvedKey);
    const encodedVal = encodeValue(value);
    return this.transaction._enqueue(this, () => {
      const prev = this.storeBackend.get(encodedKey);
      this.transaction._recordUndo(() => {
        if (prev === undefined) this.storeBackend.remove(encodedKey);
        else this.storeBackend.set(encodedKey, prev);
      });
      this.storeBackend.set(encodedKey, encodedVal);
      return resolvedKey;
    });
  }

  add(value: unknown, key?: IDBValidKey): PolyfillIDBRequest<IDBValidKey> {
    this.assertWritable();
    const resolvedKey = this.resolveWriteKey(value, key);
    const encodedKey = encodeKey(resolvedKey);
    const encodedVal = encodeValue(value);
    return this.transaction._enqueue(this, () => {
      if (this.storeBackend.get(encodedKey) !== undefined) {
        throw domException("Key already exists in the object store.", "ConstraintError");
      }
      this.transaction._recordUndo(() => {
        this.storeBackend.remove(encodedKey);
      });
      this.storeBackend.set(encodedKey, encodedVal);
      return resolvedKey;
    });
  }

  get(query: IDBValidKey | PolyfillIDBKeyRange): PolyfillIDBRequest<unknown> {
    return this.transaction._enqueue(this, () => {
      if (!isKeyRange(query)) {
        const raw = this.storeBackend.get(encodeKey(query));
        return raw === undefined ? undefined : decodeValue(raw);
      }
      const first = this.matchedEntries(query)[0];
      if (!first) return undefined;
      const raw = this.storeBackend.get(first.rawKey);
      return raw === undefined ? undefined : decodeValue(raw);
    });
  }

  getKey(query: IDBValidKey | PolyfillIDBKeyRange): PolyfillIDBRequest<IDBValidKey | undefined> {
    return this.transaction._enqueue(this, () => {
      if (!isKeyRange(query)) {
        return this.storeBackend.get(encodeKey(query)) !== undefined ? query : undefined;
      }
      return this.matchedEntries(query)[0]?.key;
    });
  }

  getAll(query?: IDBValidKey | PolyfillIDBKeyRange | null, count?: number): PolyfillIDBRequest<unknown[]> {
    return this.transaction._enqueue(this, () => {
      const matched = this.matchedEntries(query);
      const limit = count !== undefined && count > 0 ? Math.min(count, matched.length) : matched.length;
      const out: unknown[] = [];
      for (let i = 0; i < limit; i++) {
        const raw = this.storeBackend.get(matched[i]!.rawKey);
        if (raw !== undefined) out.push(decodeValue(raw));
      }
      return out;
    });
  }

  getAllKeys(query?: IDBValidKey | PolyfillIDBKeyRange | null, count?: number): PolyfillIDBRequest<IDBValidKey[]> {
    return this.transaction._enqueue(this, () => {
      const matched = this.matchedEntries(query);
      const limit = count !== undefined && count > 0 ? Math.min(count, matched.length) : matched.length;
      const out: IDBValidKey[] = [];
      for (let i = 0; i < limit; i++) out.push(matched[i]!.key);
      return out;
    });
  }

  count(query?: IDBValidKey | PolyfillIDBKeyRange | null): PolyfillIDBRequest<number> {
    return this.transaction._enqueue(this, () => this.matchedEntries(query).length);
  }

  delete(query: IDBValidKey | PolyfillIDBKeyRange): PolyfillIDBRequest<undefined> {
    this.assertWritable();
    return this.transaction._enqueue(this, () => {
      if (!isKeyRange(query)) {
        const rawKey = encodeKey(query);
        const prev = this.storeBackend.get(rawKey);
        if (prev !== undefined) {
          this.transaction._recordUndo(() => {
            this.storeBackend.set(rawKey, prev);
          });
        }
        this.storeBackend.remove(rawKey);
        return undefined;
      }
      for (const entry of this.matchedEntries(query)) {
        const prev = this.storeBackend.get(entry.rawKey);
        if (prev !== undefined) {
          this.transaction._recordUndo(() => {
            this.storeBackend.set(entry.rawKey, prev);
          });
        }
        this.storeBackend.remove(entry.rawKey);
      }
      return undefined;
    });
  }

  clear(): PolyfillIDBRequest<undefined> {
    this.assertWritable();
    return this.transaction._enqueue(this, () => {
      const snapshot: Array<[string, Uint8Array]> = [];
      for (const rawKey of this.storeBackend.keys()) {
        const prev = this.storeBackend.get(rawKey);
        if (prev !== undefined) snapshot.push([rawKey, prev]);
      }
      if (snapshot.length > 0) {
        this.transaction._recordUndo(() => {
          for (const [rawKey, prev] of snapshot) this.storeBackend.set(rawKey, prev);
        });
      }
      this.storeBackend.clear();
      return undefined;
    });
  }

  openCursor(query?: IDBValidKey | PolyfillIDBKeyRange | null, direction: IDBCursorDirection = "next"): PolyfillIDBRequest<unknown> {
    const req = new PolyfillIDBRequest<unknown>();
    req.source = this;
    req.transaction = this.transaction;
    let entries: Array<{ rawKey: string; key: IDBValidKey }> | null = null;
    let index = 0;
    const step = () => {
      if (entries === null) {
        entries = this.matchedEntries(query);
        if (direction === "prev" || direction === "prevunique") entries.reverse();
      }
      if (index >= entries.length) {
        req._succeed(null);
        return;
      }
      const entry = entries[index]!;
      const raw = this.storeBackend.get(entry.rawKey);
      const value = raw === undefined ? undefined : decodeValue(raw);
      const cursor = {
        source: this,
        direction,
        key: entry.key,
        primaryKey: entry.key,
        value,
        continue: () => {
          index++;
          this.transaction._scheduleStep(step);
        },
        advance: (count: number) => {
          index += Math.max(1, Math.trunc(count));
          this.transaction._scheduleStep(step);
        },
        update: (nextValue: unknown) => this.put(nextValue, this.keyPath === null ? entry.key : undefined),
        delete: () => this.delete(entry.key),
      };
      req._succeed(cursor);
    };
    this.transaction._scheduleStep(step);
    return req;
  }
}

class PolyfillIDBTransaction extends MiniEventTarget {
  readonly db: PolyfillIDBDatabase;
  readonly mode: IDBTransactionMode;
  readonly objectStoreNames: DOMStringList;
  error: Error | null = null;
  oncomplete: EventHandler = null;
  onabort: EventHandler = null;
  onerror: EventHandler = null;

  private readonly scopeNames: string[];
  private readonly storeCache = new Map<string, PolyfillIDBObjectStore>();
  private readonly queue: Array<() => void> = [];
  private readonly undoLog: Array<() => void> = [];
  private aborted = false;
  private finished = false;
  private drainScheduled = false;

  constructor(db: PolyfillIDBDatabase, storeNames: string[], mode: IDBTransactionMode) {
    super();
    this.db = db;
    this.scopeNames = [...storeNames];
    this.mode = mode;
    this.objectStoreNames = createDOMStringList(() => this.scopeNames);
    this.scheduleDrain();
  }

  _addScope(name: string): void {
    if (!this.scopeNames.includes(name)) this.scopeNames.push(name);
  }

  _recordUndo(undo: () => void): void {
    if (this.mode !== "readonly") this.undoLog.push(undo);
  }

  private rollback(): void {
    for (let i = this.undoLog.length - 1; i >= 0; i--) {
      this.undoLog[i]!();
    }
    this.undoLog.length = 0;
  }

  objectStore(name: string): PolyfillIDBObjectStore {
    if (!this.scopeNames.includes(name)) {
      throw domException(`Object store '${name}' is not in this transaction's scope.`, "NotFoundError");
    }
    let cached = this.storeCache.get(name);
    if (!cached) {
      cached = this.db._makeObjectStore(name, this);
      this.storeCache.set(name, cached);
    }
    return cached;
  }

  abort(): void {
    if (this.finished) return;
    this.aborted = true;
    this.finished = true;
    this.queue.length = 0;
    this.rollback();
    scheduleTask(() => { this.emit("abort"); });
  }

  commit(): void {
    this.scheduleDrain();
  }

  _enqueue<T>(source: PolyfillIDBObjectStore, work: () => T): PolyfillIDBRequest<T> {
    if (this.finished) {
      throw domException("The transaction has finished.", "TransactionInactiveError");
    }
    const req = new PolyfillIDBRequest<T>();
    req.source = source;
    req.transaction = this;
    this.queue.push(() => {
      if (this.aborted) return;
      try {
        const result = work();
        req._succeed(result);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        this.error = error;
        req._fail(error);
        this.emit("error");
        this.aborted = true;
        this.rollback();
      }
    });
    this.scheduleDrain();
    return req;
  }

  _scheduleStep(step: () => void): void {
    if (this.finished) return;
    this.queue.push(() => {
      if (!this.aborted) step();
    });
    this.scheduleDrain();
  }

  private scheduleDrain(): void {
    if (this.drainScheduled || this.finished) return;
    this.drainScheduled = true;
    scheduleTask(() => {
      this.drainScheduled = false;
      if (this.finished) return;
      while (this.queue.length > 0 && !this.aborted) {
        const task = this.queue.shift();
        task?.();
      }
      if (this.queue.length > 0 && !this.aborted) {
        this.scheduleDrain();
        return;
      }
      this.finished = true;
      if (this.aborted) {
        this.rollback();
        this.emit("abort");
      } else {
        this.undoLog.length = 0;
        this.emit("complete");
      }
    });
  }
}

class PolyfillIDBDatabase extends MiniEventTarget {
  readonly name: string;
  version: number;
  readonly objectStoreNames: DOMStringList;
  onversionchange: EventHandler = null;
  onclose: EventHandler = null;
  onabort: EventHandler = null;
  onerror: EventHandler = null;

  private readonly backend: IndexedDBBackend;
  private readonly meta: DbMeta;
  private readonly saveMeta: () => void;
  private activeUpgradeTx: PolyfillIDBTransaction | null = null;
  private closed = false;

  constructor(name: string, meta: DbMeta, backend: IndexedDBBackend, saveMeta: () => void) {
    super();
    this.name = name;
    this.version = meta.version;
    this.meta = meta;
    this.backend = backend;
    this.saveMeta = saveMeta;
    this.objectStoreNames = createDOMStringList(() => Object.keys(this.meta.stores).sort());
  }

  _setUpgradeTx(tx: PolyfillIDBTransaction | null): void {
    this.activeUpgradeTx = tx;
  }

  createObjectStore(name: string, options?: { keyPath?: string | string[] | null; autoIncrement?: boolean }): PolyfillIDBObjectStore {
    if (Object.hasOwn(this.meta.stores, name)) {
      throw domException(`An object store with the name '${name}' already exists.`, "ConstraintError");
    }
    const storeMeta: StoreMeta = {
      keyPath: options?.keyPath ?? null,
      autoIncrement: Boolean(options?.autoIncrement),
      nextKey: 0,
    };
    this.meta.stores[name] = storeMeta;
    this.saveMeta();
    const upgradeTx = this.activeUpgradeTx ?? new PolyfillIDBTransaction(this, [name], "versionchange");
    upgradeTx._addScope(name);
    return upgradeTx.objectStore(name);
  }

  deleteObjectStore(name: string): void {
    if (!Object.hasOwn(this.meta.stores, name)) {
      throw domException(`No object store named '${name}' exists.`, "NotFoundError");
    }
    this.backend.openStore(storeStorageId(this.name, name)).clear();
    delete this.meta.stores[name];
    this.saveMeta();
  }

  transaction(storeNames: string | Iterable<string>, mode: IDBTransactionMode = "readonly"): PolyfillIDBTransaction {
    if (this.closed) throw domException("The database connection is closing.", "InvalidStateError");
    const names = typeof storeNames === "string" ? [storeNames] : [...storeNames];
    if (names.length === 0) throw domException("The storeNames parameter was empty.", "InvalidAccessError");
    for (const name of names) {
      if (!Object.hasOwn(this.meta.stores, name)) {
        throw domException(`One of the specified object stores ('${name}') was not found.`, "NotFoundError");
      }
    }
    return new PolyfillIDBTransaction(this, names, mode);
  }

  close(): void {
    this.closed = true;
  }

  _makeObjectStore(name: string, tx: PolyfillIDBTransaction): PolyfillIDBObjectStore {
    const storeMeta = this.meta.stores[name]!;
    const storeBackend = this.backend.openStore(storeStorageId(this.name, name));
    return new PolyfillIDBObjectStore(name, storeMeta, storeBackend, tx, this.saveMeta);
  }
}

/** In-memory backend for unit tests (zero native dependencies). */
export function memoryIndexedDBBackend(): IndexedDBBackend {
  const stores = new Map<string, Map<string, Uint8Array>>();
  return {
    openStore(id: string): IndexedDBStoreBackend {
      let map = stores.get(id);
      if (!map) {
        map = new Map();
        stores.set(id, map);
      }
      return {
        get: (key) => map.get(key),
        set: (key, value) => { map.set(key, value); },
        remove: (key) => { map.delete(key); },
        clear: () => { map.clear(); },
        keys: () => [...map.keys()],
      };
    },
  };
}

/** MMKV-backed binary store for native iOS/Android: raw `Uint8Array` bytes without base64 overhead. */
export function mmkvIndexedDBBackend(): IndexedDBBackend {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy on first indexedDB access
  const { createMMKV } = require("react-native-mmkv") as typeof import("react-native-mmkv");
  const instances = new Map<string, MMKV>();
  const getInstance = (id: string): MMKV => {
    let inst = instances.get(id);
    if (!inst) {
      inst = createMMKV({ id });
      instances.set(id, inst);
    }
    return inst;
  };
  return {
    openStore(id: string): IndexedDBStoreBackend {
      return {
        get(key) {
          const buf = getInstance(id).getBuffer(key);
          if (!buf) return undefined;
          return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
        },
        set(key, value) {
          const exact = value.byteOffset === 0 && value.byteLength === value.buffer.byteLength
            ? value
            : value.slice();
          getInstance(id).set(key, exact.buffer as ArrayBuffer);
        },
        remove(key) {
          getInstance(id).remove(key);
        },
        clear() {
          getInstance(id).clearAll();
        },
        keys() {
          return getInstance(id).getAllKeys();
        },
      };
    },
  };
}

/** Creates a browser-compatible `IDBFactory` (`indexedDB`) over the given binary store backend. */
export function createIndexedDB(backend: IndexedDBBackend): IDBFactory {
  const metaStore = backend.openStore(META_STORE_ID);
  const openConnections = new Map<string, Set<PolyfillIDBDatabase>>();

  const readMeta = (name: string): DbMeta | undefined => {
    const raw = metaStore.get(`db:${name}`);
    if (!raw) return undefined;
    return decodeValue(raw) as DbMeta;
  };

  const writeMeta = (name: string, meta: DbMeta): void => {
    metaStore.set(`db:${name}`, encodeValue(meta));
  };

  return {
    open(name: string, version?: number): IDBOpenDBRequest {
      if (version !== undefined && (!Number.isInteger(version) || version < 1)) {
        throw new TypeError("Failed to execute 'open' on 'IDBFactory': version must be a positive integer.");
      }
      const req = new PolyfillIDBOpenDBRequest();
      scheduleTask(() => {
        try {
          const existing = readMeta(name);
          const oldVersion = existing?.version ?? 0;
          const targetVersion = version ?? (existing ? existing.version : 1);
          if (existing && version !== undefined && version < existing.version) {
            req._fail(domException(`The requested version (${version}) is less than the existing version (${existing.version}).`, "VersionError"));
            return;
          }
          const meta: DbMeta = existing
            ? { version: targetVersion, stores: { ...existing.stores } }
            : { version: targetVersion, stores: {} };
          const saveMeta = () => writeMeta(name, meta);
          const db = new PolyfillIDBDatabase(name, meta, backend, saveMeta);

          const finishOpen = () => {
            let set = openConnections.get(name);
            if (!set) {
              set = new Set();
              openConnections.set(name, set);
            }
            set.add(db);
            req.transaction = null;
            req._succeed(db);
          };

          if (targetVersion > oldVersion) {
            const live = openConnections.get(name);
            if (live) {
              for (const conn of [...live]) {
                conn.onversionchange?.({ type: "versionchange", oldVersion, newVersion: targetVersion, target: conn });
              }
            }
            const prevMeta: DbMeta | undefined = existing
              ? {
                  version: existing.version,
                  stores: Object.fromEntries(Object.entries(existing.stores).map(([k, v]) => [k, { ...v }])),
                }
              : undefined;
            const rollbackMeta = () => {
              // Remove any stores newly created during the aborted upgrade and restore previous schema metadata.
              for (const storeName of Object.keys(meta.stores)) {
                if (!prevMeta || !Object.hasOwn(prevMeta.stores, storeName)) {
                  backend.openStore(storeStorageId(name, storeName)).clear();
                }
              }
              if (prevMeta) writeMeta(name, prevMeta);
              else metaStore.remove(`db:${name}`);
            };
            const upgradeTx = new PolyfillIDBTransaction(db, Object.keys(meta.stores), "versionchange");
            db._setUpgradeTx(upgradeTx);
            try {
              req._upgrade(db, oldVersion, targetVersion, upgradeTx);
            } catch (err) {
              db._setUpgradeTx(null);
              upgradeTx.abort();
              rollbackMeta();
              req.transaction = null;
              req._fail(err instanceof Error ? err : new Error(String(err)));
              return;
            }
            db._setUpgradeTx(null);
            upgradeTx.addEventListener("complete", () => {
              saveMeta();
              finishOpen();
            });
            upgradeTx.addEventListener("abort", () => {
              rollbackMeta();
              req.transaction = null;
              req._fail(upgradeTx.error ?? domException("The upgrade transaction was aborted.", "AbortError"));
            });
            return;
          }

          finishOpen();
        } catch (err) {
          req._fail(err instanceof Error ? err : new Error(String(err)));
        }
      });
      return req as unknown as IDBOpenDBRequest;
    },

    deleteDatabase(name: string): IDBOpenDBRequest {
      const req = new PolyfillIDBOpenDBRequest();
      scheduleTask(() => {
        try {
          const existing = readMeta(name);
          if (existing) {
            for (const storeName of Object.keys(existing.stores)) {
              backend.openStore(storeStorageId(name, storeName)).clear();
            }
            metaStore.remove(`db:${name}`);
          }
          openConnections.delete(name);
          req._succeed(undefined as unknown as PolyfillIDBDatabase);
        } catch (err) {
          req._fail(err instanceof Error ? err : new Error(String(err)));
        }
      });
      return req as unknown as IDBOpenDBRequest;
    },

    cmp: compareKeys,

    async databases(): Promise<IDBDatabaseInfo[]> {
      const out: IDBDatabaseInfo[] = [];
      for (const rawKey of metaStore.keys()) {
        if (!rawKey.startsWith("db:")) continue;
        const name = rawKey.slice(3);
        const meta = readMeta(name);
        if (meta) out.push({ name, version: meta.version });
      }
      return out;
    },
  } as IDBFactory;
}

/**
 * Lazy factory for `globalThis.indexedDB`: verifies `react-native-mmkv` is present without opening any
 * MMKV file or calling `getAllKeys()` synchronously during boot. Actual MMKV instances are created
 * lazily inside async `open()` / `deleteDatabase()` / `databases()` tasks.
 */
export function loadIndexedDB(): IDBFactory {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy probe on first indexedDB access
  const mod = require("react-native-mmkv") as { createMMKV?: unknown };
  if (typeof mod?.createMMKV !== "function") {
    throw new Error("react-native-mmkv is not available for indexedDB");
  }
  return createIndexedDB(mmkvIndexedDBBackend());
}
