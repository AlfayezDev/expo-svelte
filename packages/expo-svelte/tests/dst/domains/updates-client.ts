/**
 * Layer 1 Domain 6 — Real `src/updates/client.ts` + `src/updates/protocol.ts` + `src/updates/native.ts` DST.
 *
 * ZERO mock-sabotage mutations and ZERO Kotlin UpdateStore mirroring (real `UpdateStore.kt` is fuzzed
 * directly in Layer 2 Kotlin JVM VOPR!). Here we fuzz REAL JS `createUpdates()` state transitions,
 * manifest filter persistence, `pending` monotonicity, case-insensitive UUID matching, asset verification,
 * single-flight coalescing, and rollback directives.
 */

import { createHash } from "node:crypto";
import { createUpdates } from "../../../src/updates/client.ts";
import { nativeFetch, type AssetDownload, type CommittedUpdate, type StoreSnapshot, type SvelteUpdatesNative } from "../../../src/updates/native.ts";
import {
  assertEq,
  assertInvariant,
  SimClock,
  type DstDomain,
} from "../kernel/index.ts";

const RUNTIME_VERSION = "1.0.0";
const EMBEDDED_CREATED_AT = 1_767_225_600_000;

function sha256Base64Url(text: string): string {
  return createHash("sha256").update(text).digest("base64url");
}

function makeUuid(seq: number): string {
  return `deadbeef-cafe-4000-8000-${seq.toString(16).padStart(12, "0")}`;
}

type UpdatesClientOp =
  | { kind: "fetch-good-update" }
  | { kind: "fetch-bad-hash" }
  | { kind: "check-preserves-pending" }
  | { kind: "persisted-manifest-filters" }
  | { kind: "uppercase-ios-update-id" }
  | { kind: "rollback-directive" }
  | { kind: "concurrent-single-flight" };

export const updatesClientDomain: DstDomain<UpdatesClientOp> = {
  name: "updates-client",
  description: "REAL src/updates/client.ts + protocol.ts under filter persistence, pending monotonicity, iOS UUID casing & hash faults",
  requiredCoverage: [
    "update-committed",
    "bad-hash-rejected",
    "rollback-applied",
    "single-flight-coalesced",
  ],
  knownBugs: [
    "BUG-TS-20:updates-evaluate-ignores-persisted-manifest-filters",
    "BUG-TS-21:updates-check-clobbers-pending-to-false",
    "BUG-TS-22:updates-uppercase-ios-id-misses-metadata",
  ],

  createSession({ rng, ledger, hunt }) {
    const clock = new SimClock({ epochMs: EMBEDDED_CREATED_AT + 10_000 });
    const guard = clock.installGlobals(rng.fork("clock"));
    const opRng = rng.fork("ops");

    let seq = 1;
    let activeUpdateId: string | null = null;
    let activeCreatedAt = EMBEDDED_CREATED_AT;
    let downloadCalls = 0;

    const store: StoreSnapshot = {
      embeddedCreatedAt: EMBEDDED_CREATED_AT,
      updates: {},
      failedIds: [],
      metadata: { serverDefinedHeaders: null, manifestFilters: null },
    };

    type ServerPlan =
      | { kind: "none"; headers?: Record<string, string> }
      | {
          kind: "manifest";
          id: string;
          createdAt: number;
          payload: string;
          sentHash: string;
          actualHash: string;
          metadata: Record<string, unknown>;
          extraHeaders?: Record<string, string>;
        }
      | { kind: "rollback"; commitTime: number };

    let server: ServerPlan = { kind: "none" };

    const makeNative = (): SvelteUpdatesNative => ({
      isEnabled: true,
      platform: "ios",
      get updateId() {
        return activeUpdateId;
      },
      runtimeVersion: RUNTIME_VERSION,
      updateUrl: "https://updates.example.test/manifest",
      requestHeaders: { "expo-channel-name": "production" },
      checkOnLaunch: "ALWAYS",
      launchWaitMs: 0,
      hasEmbeddedUpdate: true,
      get isEmbeddedLaunch() {
        return activeUpdateId === null;
      },
      get createdAt() {
        return activeCreatedAt;
      },
      localAssets: {},
      clientId: "sim-client",
      async request() {
        if (server.kind === "none") {
          return {
            status: 204,
            headers: { "expo-protocol-version": "1", ...(server.headers ?? {}) },
            body: "",
          };
        }
        if (server.kind === "rollback") {
          const b = "dst-boundary";
          const directive = JSON.stringify({
            type: "rollBackToEmbedded",
            parameters: { commitTime: new Date(server.commitTime).toISOString() },
          });
          return {
            status: 200,
            headers: { "expo-protocol-version": "1", "content-type": `multipart/mixed; boundary=${b}` },
            body: `--${b}\r\nContent-Disposition: form-data; name="directive"\r\nContent-Type: application/json\r\n\r\n${directive}\r\n--${b}--\r\n`,
          };
        }
        const m = {
          id: server.id,
          createdAt: new Date(server.createdAt).toISOString(),
          runtimeVersion: RUNTIME_VERSION,
          launchAsset: {
            key: `bundle-${server.id}`,
            url: `https://updates.example.test/assets/${server.id}.hbc`,
            contentType: "application/javascript",
            hash: server.sentHash,
            fileExtension: ".hbc",
          },
          assets: [],
          metadata: server.metadata,
          extra: {},
        };
        return {
          status: 200,
          headers: { "expo-protocol-version": "1", "content-type": "application/json", ...(server.extraHeaders ?? {}) },
          body: JSON.stringify(m),
        };
      },
      async downloadAsset(dl: AssetDownload) {
        downloadCalls++;
        if (server.kind !== "manifest" || server.id !== dl.updateId) throw new Error("Missing asset");
        return { key: dl.key, hash: server.actualHash };
      },
      async commitUpdate(json: string) {
        const c = JSON.parse(json) as CommittedUpdate;
        store.updates[c.id] = {
          id: c.id,
          createdAt: c.createdAt,
          runtimeVersion: c.runtimeVersion,
          status: "ready",
          metadata: c.metadata,
        };
      },
      async saveMetadata(json: string) {
        const incoming = JSON.parse(json) as StoreSnapshot["metadata"];
        if (incoming.serverDefinedHeaders !== null) store.metadata.serverDefinedHeaders = incoming.serverDefinedHeaders;
        if (incoming.manifestFilters !== null) store.metadata.manifestFilters = incoming.manifestFilters;
      },
      async readStore() {
        return JSON.stringify(store);
      },
      async rollBackToEmbedded(commitTime: number) {
        store.embeddedCreatedAt = Math.max(store.embeddedCreatedAt, commitTime);
      },
      async markLaunched() {},
      async reload() {},
    });

    const native = makeNative();
    const client = createUpdates({ native, fetch: nativeFetch(native) });

    return {
      nextOp(): UpdatesClientOp {
        const kind = opRng.weighted<UpdatesClientOp["kind"]>([
          ["fetch-good-update", 24],
          ["fetch-bad-hash", 16],
          ["check-preserves-pending", hunt ? 15 : 4],
          ["persisted-manifest-filters", hunt ? 15 : 4],
          ["uppercase-ios-update-id", hunt ? 14 : 4],
          ["rollback-directive", 14],
          ["concurrent-single-flight", 14],
        ]);
        return { kind };
      },

      async apply(op): Promise<void> {
        switch (op.kind) {
          case "fetch-good-update": {
            clock.advanceBy(2000);
            const id = makeUuid(seq++);
            const payload = `code-${id}`;
            const hash = sha256Base64Url(payload);
            server = { kind: "manifest", id, createdAt: clock.epochNow(), payload, sentHash: hash, actualHash: hash, metadata: { branch: "prod" } };
            const res = await client.fetchUpdateAsync();
            assertEq(res.isNew, true, "Valid newer update was not committed");
            assertEq(client.pending, true, "Committed update must set client.pending=true");
            assertInvariant(id in store.updates, "Committed update missing from store");
            ledger.hit("update-committed");
            break;
          }

          case "fetch-bad-hash": {
            clock.advanceBy(2000);
            const id = makeUuid(seq++);
            const payload = `tampered-${id}`;
            server = {
              kind: "manifest",
              id,
              createdAt: clock.epochNow(),
              payload,
              sentHash: sha256Base64Url(`${payload}-expected`),
              actualHash: sha256Base64Url(payload),
              metadata: {},
            };
            let failed = false;
            try {
              await client.fetchUpdateAsync();
            } catch {
              failed = true;
            }
            assertEq(failed, true, "SHA-256 mismatch MUST reject fetchUpdateAsync()");
            assertInvariant(!(id in store.updates), "Tampered update was committed to store");
            ledger.hit("bad-hash-rejected");
            break;
          }

          case "check-preserves-pending": {
            if (!hunt) break;
            // HUNT BUG-TS-21: fetchUpdateAsync commits U1 (pending=true). Later checkForUpdateAsync gets noUpdateAvailable
            // -> `client.ts:106` clobbers `pending` back to `false` even though U1 is still staged for next launch!
            clock.advanceBy(2000);
            const id = makeUuid(seq++);
            const payload = `staged-${id}`;
            const hash = sha256Base64Url(payload);
            server = { kind: "manifest", id, createdAt: clock.epochNow(), payload, sentHash: hash, actualHash: hash, metadata: {} };
            await client.fetchUpdateAsync();
            assertEq(client.pending, true, "Expected pending=true after committing U1");

            server = { kind: "none" };
            await client.checkForUpdateAsync();
            assertEq(
              client.pending,
              true,
              "[BUG-TS-21] checkForUpdateAsync() with noUpdateAvailable clobbered client.pending from true back to false while U1 is still staged",
            );
            break;
          }

          case "persisted-manifest-filters": {
            if (!hunt) break;
            // HUNT BUG-TS-20: Response 1 persists `expo-manifest-filters: branch="prod"` in store.metadata.
            // Response 2 omits `expo-manifest-filters` header and serves an update with metadata `{ branch: "staging" }`:
            // protocol.ts:41 says stored filters apply until replaced, but `client.ts:90` uses `response.headers.manifestFilters` (null) and accepts "staging"!
            clock.advanceBy(2000);
            const id1 = makeUuid(seq++);
            const p1 = `prod-${id1}`;
            const h1 = sha256Base64Url(p1);
            server = {
              kind: "manifest",
              id: id1,
              createdAt: clock.epochNow(),
              payload: p1,
              sentHash: h1,
              actualHash: h1,
              metadata: { branch: "prod" },
              extraHeaders: { "expo-manifest-filters": 'branch="prod"' },
            };
            await client.fetchUpdateAsync();
            assertEq(store.metadata.manifestFilters?.branch, "prod", "Expected manifestFilters persisted in store");

            clock.advanceBy(2000);
            const id2 = makeUuid(seq++);
            const p2 = `staging-${id2}`;
            const h2 = sha256Base64Url(p2);
            server = {
              kind: "manifest",
              id: id2,
              createdAt: clock.epochNow(),
              payload: p2,
              sentHash: h2,
              actualHash: h2,
              metadata: { branch: "staging" },
              // No expo-manifest-filters header on response 2!
            };
            const check = await client.checkForUpdateAsync();
            assertEq(
              check.isAvailable,
              false,
              "[BUG-TS-20] updates/client.ts evaluate() ignored persisted store.metadata.manifestFilters when response omitted header and accepted mismatched branch='staging'",
            );
            break;
          }

          case "uppercase-ios-update-id": {
            if (!hunt) break;
            // HUNT BUG-TS-22: Store keys are lowercased (`protocol.ts:181`), but iOS `UUID().uuidString`
            // exposes uppercase `native.updateId`. `client.ts:83` indexes `store.updates[active.updateId]` without lowercasing,
            // losing `launched.metadata` (`{ branch: "staging" }` becomes `{}` which vacuously passes `branch="prod"`).
            // When server switches client back to an older `branch="prod"` build via `expo-manifest-filters: branch="prod"`,
            // `shouldLoadNewUpdate` falsely rejects the rollback (`check.isAvailable === false` instead of `true`)!
            clock.advanceBy(4000);
            const stagingLowerId = makeUuid(seq++);
            const stagingUpperId = stagingLowerId.toUpperCase();
            const stagingCreated = clock.epochNow();
            store.updates[stagingLowerId] = {
              id: stagingLowerId,
              createdAt: stagingCreated,
              runtimeVersion: RUNTIME_VERSION,
              status: "ready",
              metadata: { branch: "staging" },
            };
            activeUpdateId = stagingUpperId;
            activeCreatedAt = stagingCreated;

            const prodId = makeUuid(seq++);
            const prodCreated = stagingCreated - 1000;
            const p = `prod-rollback-${prodId}`;
            const h = sha256Base64Url(p);
            server = {
              kind: "manifest",
              id: prodId,
              createdAt: prodCreated,
              payload: p,
              sentHash: h,
              actualHash: h,
              metadata: { branch: "prod" },
              extraHeaders: { "expo-manifest-filters": 'branch="prod"' },
            };
            const check = await client.checkForUpdateAsync();
            activeUpdateId = null;
            activeCreatedAt = EMBEDDED_CREATED_AT;
            assertEq(
              check.isAvailable,
              true,
              "[BUG-TS-22] Uppercase iOS native.updateId missed lowercased store.updates lookup, losing launched.metadata={branch:'staging'} and refusing filter-triggered switch to older prod update",
            );
            break;
          }

          case "rollback-directive": {
            clock.advanceBy(2000);
            const commitTime = clock.epochNow();
            server = { kind: "rollback", commitTime };
            const res = await client.fetchUpdateAsync();
            assertEq(res.isRollBackToEmbedded, true, "Expected rollBackToEmbedded result");
            assertInvariant(store.embeddedCreatedAt >= commitTime, "embeddedCreatedAt did not advance on rollback");
            ledger.hit("rollback-applied");
            break;
          }

          case "concurrent-single-flight": {
            clock.advanceBy(2000);
            const id = makeUuid(seq++);
            const payload = `sf-${id}`;
            const hash = sha256Base64Url(payload);
            server = { kind: "manifest", id, createdAt: clock.epochNow(), payload, sentHash: hash, actualHash: hash, metadata: {} };
            const beforeDl = downloadCalls;
            const [a, b] = await Promise.all([client.fetchUpdateAsync(), client.fetchUpdateAsync()]);
            assertEq(a.isNew, true, "Single-flight fetch A must report isNew=true");
            assertEq(b.isNew, true, "Single-flight fetch B must share result");
            assertEq(downloadCalls, beforeDl + 1, "Concurrent fetchUpdateAsync downloaded the same asset twice!");
            ledger.hit("single-flight-coalesced");
            break;
          }
        }
      },

      checkInvariants(): void {
        assertInvariant(downloadCalls >= 0, "Download count non-negative");
      },

      snapshot() {
        return {
          updatesCount: Object.keys(store.updates).length,
          embeddedCreatedAt: store.embeddedCreatedAt,
          pending: client.pending,
          downloadCalls,
        };
      },

      dispose() {
        guard.restore();
      },
    };
  },
};
