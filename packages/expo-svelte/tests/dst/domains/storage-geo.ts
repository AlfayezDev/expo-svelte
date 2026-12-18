/**
 * Layer 1 Domain 7 — Real `src/indexed-db.ts` + `src/web-storage.ts` + `src/geolocation.ts` DST.
 *
 * ZERO hand-written mirrors: drives REAL production `createIndexedDB`, `createStorage`, and
 * `Geolocation` directly against transactional snapshot oracles and deterministic `SimClock`.
 */

import { Geolocation, type NativeLocationEvents, type NativeLocationModule } from "../../../src/geolocation.ts";
import { createIndexedDB, memoryIndexedDBBackend } from "../../../src/indexed-db.ts";
import { createStorage, memoryBackend } from "../../../src/web-storage.ts";
import {
  assertEq,
  assertInvariant,
  SimClock,
  type DstDomain,
} from "../kernel/index.ts";

type StorageGeoOp =
  | { kind: "storage-roundtrip"; key: string; value: string }
  | { kind: "idb-commit-and-read"; key: string; value: number }
  | { kind: "idb-abort-rollback"; key: string; value: number }
  | { kind: "idb-upgrade-throw-rollback" }
  | { kind: "idb-put-then-cursor"; key: string; value: number }
  | { kind: "geo-normal-position" }
  | { kind: "geo-watch-timeout-zero-with-cache" }
  | { kind: "geo-clearwatch-during-startwatch" };

function awaitIdbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IDBRequest failed"));
  });
}

function awaitIdbTx(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IDBTransaction error"));
  });
}

export const storageGeoDomain: DstDomain<StorageGeoOp> = {
  name: "storage-geo",
  description: "REAL src/indexed-db.ts (tx rollback, upgrade atomicity, cursor visibility), src/web-storage.ts & src/geolocation.ts",
  requiredCoverage: [
    "web-storage-parity",
    "idb-commit-verified",
    "geo-position-delivered",
  ],
  knownBugs: [
    "BUG-TS-23:idb-abort-no-rollback",
    "BUG-TS-24:idb-failed-upgrade-persists-version",
    "BUG-TS-25:idb-cursor-misses-queued-put",
    "BUG-TS-26:geo-watch-timeout-zero-spurious-timeout",
    "BUG-TS-27:geo-clearwatch-double-stop",
  ],

  async createSession({ rng, ledger, hunt }) {
    const clock = new SimClock({ refreshHz: 60 });
    const guard = clock.installGlobals(rng.fork("clock"));
    const opRng = rng.fork("ops");

    // 1. Real `createStorage` + ground-truth Map oracle.
    const webStorage = createStorage(memoryBackend());
    const storageOracle = new Map<string, string>();

    // 2. Real `createIndexedDB` + ground-truth Map oracle.
    const idb = createIndexedDB(memoryIndexedDBBackend());
    const idbOracle = new Map<string, number>();

    const openDb = async (name: string, version: number, onUpgrade?: (db: IDBDatabase) => void): Promise<IDBDatabase> => {
      const req = idb.open(name, version);
      if (onUpgrade) {
        req.onupgradeneeded = () => onUpgrade(req.result);
      }
      return awaitIdbReq(req);
    };

    const mainDb = await openDb("main", 1, (db) => {
      db.createObjectStore("kv");
    });

    // 3. Real `Geolocation` over deterministic native location module.
    const locListeners: { [K in keyof NativeLocationEvents]: Set<(e: NativeLocationEvents[K]) => void> } = {
      locationChanged: new Set(),
      locationError: new Set(),
    };
    let startWatchDelayMs = 0;
    const stopWatchCalls: number[] = [];
    let fixSeq = 1;

    const nativeLoc: NativeLocationModule = {
      enabled: true,
      permission: async () => ({ status: "granted", granted: true, canAskAgain: false }),
      requestPermission: async () => ({ status: "granted", granted: true, canAskAgain: false }),
      currentPosition: async () => ({
        coords: { latitude: 24.7 + fixSeq * 0.001, longitude: 46.6, accuracy: 5 },
        timestamp: clock.epochNow(),
      }),
      lastKnownPosition: async () => ({
        coords: { latitude: 24.7136, longitude: 46.6753, accuracy: 10 },
        timestamp: clock.epochNow(),
      }),
      startWatch: async () => {
        if (startWatchDelayMs > 0) {
          await new Promise<void>((r) => clock.setTimeout(r, startWatchDelayMs, "geo:startWatch"));
        }
      },
      stopWatch: async (watchId) => {
        stopWatchCalls.push(watchId);
      },
      addListener(event, listener) {
        const set = locListeners[event] as Set<(e: NativeLocationEvents[typeof event]) => void>;
        set.add(listener);
        return {
          remove() {
            set.delete(listener);
          },
        };
      },
    };
    const geo = new Geolocation(nativeLoc, () => {});

    let upgradeSeq = 1;

    return {
      nextOp(): StorageGeoOp {
        const kind = opRng.weighted<StorageGeoOp["kind"]>([
          ["storage-roundtrip", 18],
          ["idb-commit-and-read", 22],
          ["idb-abort-rollback", hunt ? 12 : 4],
          ["idb-upgrade-throw-rollback", hunt ? 10 : 4],
          ["idb-put-then-cursor", hunt ? 12 : 4],
          ["geo-normal-position", 18],
          ["geo-watch-timeout-zero-with-cache", hunt ? 12 : 4],
          ["geo-clearwatch-during-startwatch", hunt ? 12 : 4],
        ]);
        switch (kind) {
          case "storage-roundtrip":
            return { kind, key: `k-${opRng.int(1, 10)}`, value: `v-${opRng.int(1, 999)}` };
          case "idb-commit-and-read":
          case "idb-abort-rollback":
          case "idb-put-then-cursor":
            return { kind, key: `row-${opRng.int(1, 12)}`, value: opRng.int(1, 1000) };
          default:
            return { kind };
        }
      },

      async apply(op): Promise<void> {
        switch (op.kind) {
          case "storage-roundtrip": {
            webStorage.setItem(op.key, op.value);
            storageOracle.set(op.key, op.value);
            assertEq(webStorage.getItem(op.key), op.value, "webStorage.getItem mismatch");
            assertEq(webStorage.length, storageOracle.size, "webStorage.length mismatch");
            ledger.hit("web-storage-parity");
            break;
          }

          case "idb-commit-and-read": {
            const tx = mainDb.transaction("kv", "readwrite");
            tx.objectStore("kv").put(op.value, op.key);
            await awaitIdbTx(tx);
            idbOracle.set(op.key, op.value);

            const rtx = mainDb.transaction("kv", "readonly");
            const got = await awaitIdbReq(rtx.objectStore("kv").get(op.key));
            assertEq(got, op.value, "IndexedDB committed read mismatch");
            ledger.hit("idb-commit-verified");
            break;
          }

          case "idb-abort-rollback": {
            if (!hunt) break;
            // HUNT BUG-TS-23: `put()` writes to storeBackend, then inside its `onsuccess` callback `tx.abort()` fires ->
            // transaction aborts, yet earlier `put()` write MUST be rolled back!
            const prev = idbOracle.get(op.key);
            const tx = mainDb.transaction("kv", "readwrite");
            const done = awaitIdbTx(tx);
            const putReq = tx.objectStore("kv").put(op.value + 999_999, op.key);
            putReq.onsuccess = () => {
              tx.abort();
            };
            await done;

            const rtx = mainDb.transaction("kv", "readonly");
            const after = await awaitIdbReq(rtx.objectStore("kv").get(op.key));
            assertEq(
              after,
              prev,
              `[BUG-TS-23] IndexedDB tx.abort() did not roll back earlier put() for key="${op.key}"`,
              { prev, after },
            );
            break;
          }

          case "idb-upgrade-throw-rollback": {
            if (!hunt) break;
            // HUNT BUG-TS-24: throwing inside `onupgradeneeded` MUST abort the upgrade and NOT persist targetVersion=2!
            const dbName = `upg-fail-${upgradeSeq++}`;
            const db1 = await openDb(dbName, 1, (d) => d.createObjectStore("s1"));
            db1.close();
            let threw = false;
            try {
              await openDb(dbName, 2, () => {
                throw new Error("Simulated migration crash");
              });
            } catch {
              threw = true;
            }
            assertEq(threw, true, "Expected failed upgrade open() to reject");

            // Re-opening at version 2 MUST run `onupgradeneeded` again (version must still be 1, NOT 2)!
            let ranUpgradeOnRetry = false;
            const db2 = await openDb(dbName, 2, (d) => {
              ranUpgradeOnRetry = true;
              if (!d.objectStoreNames.contains("s2")) d.createObjectStore("s2");
            });
            db2.close();
            assertEq(
              ranUpgradeOnRetry,
              true,
              "[BUG-TS-24] Failed IndexedDB onupgradeneeded persisted bumped version=2, permanently skipping migration on retry",
            );
            break;
          }

          case "idb-put-then-cursor": {
            if (!hunt) break;
            // HUNT BUG-TS-25: `store.put(v, k)` followed immediately by `store.openCursor()` in the same tx
            // MUST see `k` (queued writes execute before cursor scans)!
            const uniqueKey = `cur-${op.key}-${upgradeSeq++}`;
            const tx = mainDb.transaction("kv", "readwrite");
            const txDone = awaitIdbTx(tx);
            const store = tx.objectStore("kv");
            store.put(op.value, uniqueKey);
            const seenKeys: unknown[] = [];
            const cursorReq = store.openCursor();
            await new Promise<void>((resolve, reject) => {
              cursorReq.onsuccess = () => {
                const c = cursorReq.result;
                if (!c) {
                  resolve();
                  return;
                }
                seenKeys.push(c.key);
                c.continue();
              };
              cursorReq.onerror = () => reject(cursorReq.error);
            });
            await txDone;
            idbOracle.set(uniqueKey, op.value);
            assertInvariant(
              seenKeys.includes(uniqueKey),
              `[BUG-TS-25] IndexedDB store.openCursor() missed key "${uniqueKey}" written earlier in the same transaction`,
              { seenKeysCount: seenKeys.length },
            );
            break;
          }

          case "geo-normal-position": {
            fixSeq++;
            const pos = await clock.advanceUntilSettled(
              new Promise<{ coords: { latitude: number } }>((resolve, reject) => {
                geo.getCurrentPosition(resolve, reject, { timeout: 5000, maximumAge: 0 });
              }),
            );
            assertInvariant(Number.isFinite(pos.coords.latitude), "Invalid latitude returned");
            ledger.hit("geo-position-delivered");
            break;
          }

          case "geo-watch-timeout-zero-with-cache": {
            if (!hunt) break;
            // HUNT BUG-TS-26: fresh cached fix exists (age=0 <= maximumAge=60_000), watchPosition({ timeout: 0, maximumAge: 60_000 })
            // delivers cached position, yet `#arm` STILL fires a spurious TIMEOUT error immediately!
            let successes = 0;
            const errors: number[] = [];
            // Populate app cache first via getCurrentPosition.
            await clock.advanceUntilSettled(
              new Promise<void>((resolve, reject) => {
                geo.getCurrentPosition(() => resolve(), reject, { timeout: 5000, maximumAge: 0 });
              }),
            );
            const wid = geo.watchPosition(
              () => {
                successes++;
              },
              (err) => {
                errors.push(err.code);
              },
              { timeout: 0, maximumAge: 60_000 },
            );
            await clock.advanceByAsync(50);
            geo.clearWatch(wid);
            assertInvariant(successes >= 1, "Cached watchPosition should have delivered cached fix");
            assertEq(
              errors.length,
              0,
              `[BUG-TS-26] Geolocation.watchPosition({ timeout: 0, maximumAge: 60000 }) fired spurious TIMEOUT (${errors.join(",")}) despite delivering fresh cached fix`,
            );
            break;
          }

          case "geo-clearwatch-during-startwatch": {
            if (!hunt) break;
            // HUNT BUG-TS-27: calling `clearWatch(id)` while `native.startWatch(id)` is still pending
            // calls `native.stopWatch(id)` TWICE (once in clearWatch, once after startWatch resolves)!
            stopWatchCalls.length = 0;
            startWatchDelayMs = 40;
            const wid = geo.watchPosition(() => {}, () => {}, { timeout: 5000, maximumAge: 0 });
            await clock.advanceByAsync(10);
            geo.clearWatch(wid);
            await clock.advanceByAsync(60);
            startWatchDelayMs = 0;
            const stopsForWid = stopWatchCalls.filter((id) => id === wid).length;
            assertEq(
              stopsForWid,
              1,
              `[BUG-TS-27] Geolocation.clearWatch(${wid}) during pending startWatch invoked native.stopWatch ${stopsForWid} times (expected 1)`,
            );
            break;
          }
        }
      },

      checkInvariants(): void {
        assertEq(webStorage.length, storageOracle.size, "webStorage size diverged from oracle");
      },

      snapshot() {
        return {
          storageLen: webStorage.length,
          idbKeys: [...idbOracle.keys()].sort(),
          fixSeq,
        };
      },

      dispose() {
        mainDb.close();
        guard.restore();
      },
    };
  },
};
