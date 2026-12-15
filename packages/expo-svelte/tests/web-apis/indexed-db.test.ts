import { describe, expect, test } from "bun:test";
import {
  compareKeys,
  createIndexedDB,
  memoryIndexedDBBackend,
  PolyfillIDBKeyRange,
} from "../../src/indexed-db.ts";

function openDb(
  idb: IDBFactory,
  name: string,
  version?: number,
  onUpgrade?: (db: IDBDatabase, ev: { oldVersion: number; newVersion: number }, tx: IDBTransaction | null) => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(name, version);
    req.onupgradeneeded = (ev) => {
      onUpgrade?.(req.result, ev as unknown as { oldVersion: number; newVersion: number }, req.transaction);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function runTx<T>(
  db: IDBDatabase,
  stores: string | string[],
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => IDBRequest<T> | void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const req = work(tx);
    tx.oncomplete = () => resolve((req ? req.result : undefined) as T);
    tx.onabort = () => reject(tx.error ?? new Error("aborted"));
    tx.onerror = () => reject(tx.error ?? new Error("error"));
  });
}

describe("IDBKeyRange & compareKeys", () => {
  test("orders keys across IndexedDB types: number < Date < string < binary < array", () => {
    expect(compareKeys(1, 2)).toBe(-1);
    expect(compareKeys(10, new Date(0))).toBe(-1);
    expect(compareKeys(new Date(1000), "a")).toBe(-1);
    expect(compareKeys("z", new Uint8Array([0]))).toBe(-1);
    expect(compareKeys(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(-1);
    expect(compareKeys(new Uint8Array([255]), [1])).toBe(-1);
    expect(compareKeys(["a", 1], ["a", 2])).toBe(-1);
  });

  test("only, lowerBound, upperBound, bound and includes enforce open/closed endpoints", () => {
    expect(PolyfillIDBKeyRange.only("x").includes("x")).toBe(true);
    expect(PolyfillIDBKeyRange.only("x").includes("y")).toBe(false);

    const lower = PolyfillIDBKeyRange.lowerBound("b", true);
    expect(lower.includes("b")).toBe(false);
    expect(lower.includes("c")).toBe(true);

    const upper = PolyfillIDBKeyRange.upperBound("b", false);
    expect(upper.includes("b")).toBe(true);
    expect(upper.includes("c")).toBe(false);

    const prefix = PolyfillIDBKeyRange.bound("r:inbox:", "r:inbox:\uffff");
    expect(prefix.includes("r:inbox:1")).toBe(true);
    expect(prefix.includes("r:inbox:zzz")).toBe(true);
    expect(prefix.includes("r:other:1")).toBe(false);

    expect(() => PolyfillIDBKeyRange.bound("z", "a")).toThrow();
    expect(() => PolyfillIDBKeyRange.bound("a", "a", true, false)).toThrow();
  });
});

describe("IndexedDB over binary backend", () => {
  test("handles upgrades, version checks, objectStoreNames, and seeding inside onupgradeneeded", async () => {
    const backend = memoryIndexedDBBackend();
    const idb = createIndexedDB(backend);

    const db1 = await openDb(idb, "app", 1, (db, ev) => {
      expect(ev.oldVersion).toBe(0);
      expect(ev.newVersion).toBe(1);
      const store = db.createObjectStore("kv");
      store.put(new Uint8Array([1, 2, 3]), "seed");
    });

    expect(db1.objectStoreNames.contains("kv")).toBe(true);
    expect(db1.objectStoreNames.length).toBe(1);
    expect([...db1.objectStoreNames]).toEqual(["kv"]);

    const seeded = await runTx(db1, "kv", "readonly", (tx) => tx.objectStore("kv").get("seed"));
    expect(seeded).toEqual(new Uint8Array([1, 2, 3]));
    db1.close();

    // Downgrading version fails with VersionError.
    await expect(openDb(idb, "app", 0)).rejects.toThrow();

    const db2 = await openDb(idb, "app", 2, (db, ev) => {
      expect(ev.oldVersion).toBe(1);
      expect(ev.newVersion).toBe(2);
      db.createObjectStore("entries");
    });
    expect(db2.version).toBe(2);
    expect([...db2.objectStoreNames]).toEqual(["entries", "kv"]);

    await expect(openDb(idb, "app", 1)).rejects.toThrow(/VersionError|less than/);
    db2.close();
  });

  test("round-trips Uint8Array, ArrayBuffer, Date, JSON objects, and undefined without base64", async () => {
    const idb = createIndexedDB(memoryIndexedDBBackend());
    const db = await openDb(idb, "types", 1, (d) => { d.createObjectStore("s"); });

    const rawBytes = new Uint8Array([0, 1, 127, 128, 254, 255]);
    const rawBuf = new Uint8Array([9, 8, 7]).buffer;
    const now = new Date("2026-06-01T12:34:56.789Z");
    const obj = { ok: true, count: 42, nested: ["a", null] };

    await runTx(db, "s", "readwrite", (tx) => {
      const store = tx.objectStore("s");
      store.put(rawBytes, "bytes");
      store.put(rawBuf, "buf");
      store.put(now, "date");
      store.put(obj, "obj");
      store.put(undefined, "undef");
    });

    const gotBytes = await runTx(db, "s", "readonly", (tx) => tx.objectStore("s").get("bytes"));
    const gotBuf = await runTx(db, "s", "readonly", (tx) => tx.objectStore("s").get("buf"));
    const gotDate = await runTx(db, "s", "readonly", (tx) => tx.objectStore("s").get("date"));
    const gotObj = await runTx(db, "s", "readonly", (tx) => tx.objectStore("s").get("obj"));
    const gotUndef = await runTx(db, "s", "readonly", (tx) => tx.objectStore("s").get("undef"));

    expect(gotBytes).toBeInstanceOf(Uint8Array);
    expect([...(gotBytes as Uint8Array)]).toEqual([...rawBytes]);
    expect(gotBuf).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(gotBuf as ArrayBuffer)]).toEqual([9, 8, 7]);
    expect(gotDate).toBeInstanceOf(Date);
    expect((gotDate as Date).toISOString()).toBe(now.toISOString());
    expect(gotObj).toEqual(obj);
    expect(gotUndef).toBeUndefined();
    db.close();
  });

  test("supports Rasheed snapshot-storage incremental readEntries / writeEntries / range delete", async () => {
    const idb = createIndexedDB(memoryIndexedDBBackend());
    const db = await openDb(idb, "rasheed-read-snapshots", 2, (d) => {
      if (!d.objectStoreNames.contains("snapshots")) d.createObjectStore("snapshots");
      if (!d.objectStoreNames.contains("entries")) d.createObjectStore("entries");
    });

    // Write whole snapshot + incremental entries across two realms/scopes.
    await runTx(db, "snapshots", "readwrite", (tx) => tx.objectStore("snapshots").put(new Uint8Array([42, 99]), "prod"));
    await runTx(db, "entries", "readwrite", (tx) => {
      const store = tx.objectStore("entries");
      store.put(new Uint8Array([1]), "prod:threads:t1");
      store.put(new Uint8Array([2]), "prod:threads:t2");
      store.put(new Uint8Array([3]), "prod:contacts:c1");
      store.put(new Uint8Array([4]), "staging:threads:t1");
    });

    // Prefix range query (`getAllKeys` + `getAll` in one readonly tx).
    const prefix = "prod:threads:";
    const range = PolyfillIDBKeyRange.bound(prefix, `${prefix}\uffff`) as unknown as IDBKeyRange;
    const entries = await new Promise<Map<string, Uint8Array>>((resolve, reject) => {
      const tx = db.transaction("entries", "readonly");
      const store = tx.objectStore("entries");
      const keysReq = store.getAllKeys(range);
      const valsReq = store.getAll(range);
      tx.oncomplete = () => {
        const out = new Map<string, Uint8Array>();
        for (let i = 0; i < keysReq.result.length; i++) {
          out.set((keysReq.result[i] as string).slice(prefix.length), valsReq.result[i] as Uint8Array);
        }
        resolve(out);
      };
      tx.onerror = () => reject(tx.error);
    });
    expect([...entries.keys()]).toEqual(["t1", "t2"]);
    expect([...(entries.get("t2") ?? [])]).toEqual([2]);

    // Multi-store realm removal (`delete(realm)` + `delete(range)`).
    const realmRange = PolyfillIDBKeyRange.bound("prod:", "prod:\uffff") as unknown as IDBKeyRange;
    await runTx(db, ["snapshots", "entries"], "readwrite", (tx) => {
      tx.objectStore("snapshots").delete("prod");
      tx.objectStore("entries").delete(realmRange);
    });

    const prodSnap = await runTx(db, "snapshots", "readonly", (tx) => tx.objectStore("snapshots").get("prod"));
    const remainingKeys = await runTx(db, "entries", "readonly", (tx) => tx.objectStore("entries").getAllKeys());
    expect(prodSnap).toBeUndefined();
    expect(remainingKeys).toEqual(["staging:threads:t1"]);
    db.close();
  });

  test("supports keyPath, autoIncrement, add ConstraintError, cursors, count, clear, and deleteDatabase", async () => {
    const idb = createIndexedDB(memoryIndexedDBBackend());
    const db = await openDb(idb, "items", 1, (d) => {
      d.createObjectStore("notes", { keyPath: "id", autoIncrement: true });
    });

    const id1 = await runTx(db, "notes", "readwrite", (tx) => tx.objectStore("notes").add({ title: "first" }));
    const id2 = await runTx(db, "notes", "readwrite", (tx) => tx.objectStore("notes").add({ title: "second" }));
    expect([id1, id2]).toEqual([1, 2]);

    // Duplicate key on add fails with ConstraintError.
    await expect(
      runTx(db, "notes", "readwrite", (tx) => tx.objectStore("notes").add({ id: 1, title: "dup" })),
    ).rejects.toThrow();

    // Reverse cursor walks entries in descending key order.
    const titles: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("notes", "readonly");
      const req = tx.objectStore("notes").openCursor(null, "prev");
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        titles.push((cursor.value as { title: string }).title);
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    expect(titles).toEqual(["second", "first"]);

    expect(await runTx(db, "notes", "readonly", (tx) => tx.objectStore("notes").count())).toBe(2);
    await runTx(db, "notes", "readwrite", (tx) => tx.objectStore("notes").clear());
    expect(await runTx(db, "notes", "readonly", (tx) => tx.objectStore("notes").count())).toBe(0);
    db.close();

    expect(await idb.databases()).toEqual([{ name: "items", version: 1 }]);
    await new Promise<void>((resolve, reject) => {
      const del = idb.deleteDatabase("items");
      del.onsuccess = () => resolve();
      del.onerror = () => reject(del.error);
    });
    expect(await idb.databases()).toEqual([]);
  });
});
