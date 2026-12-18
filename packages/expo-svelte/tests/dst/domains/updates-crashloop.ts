/**
 * DST Domain 6 — OTA Updates Crash-Loop, Atomic `index.json` Durability, Asset SHA-256 Verification,
 * `rollBackToEmbedded`, Single-Flight Fetch, and Healthy-Window Launch Confirmation.
 *
 * Drives real production `createUpdates` (`src/updates/client.ts`) and `nativeFetch` (`src/updates/native.ts`)
 * against a crash-consistent `SimFS`-backed mirror of native `UpdateStore.kt` / `UpdateStore.swift`.
 */

import { createHash } from "node:crypto";
import { createUpdates } from "../../../src/updates/client.ts";
import { nativeFetch, type AssetDownload, type CommittedUpdate, type StoreSnapshot, type SvelteUpdatesNative } from "../../../src/updates/native.ts";
import {
  assertEq,
  assertInvariant,
  SimClock,
  SimFS,
  type DstDomain,
} from "../kernel/index.ts";

const HEALTHY_WINDOW_MS = 3000;
const INDEX_PATH = "/updates/index.json";
const RUNTIME_VERSION = "1.0.0";
const EMBEDDED_CREATED_AT = 1_767_225_600_000;

type StoredUpdateEntry = {
  id: string;
  createdAt: number;
  runtimeVersion: string;
  status: "ready" | "failed";
  metadata: Record<string, unknown>;
  launchAssetKey: string;
  assets: { key: string; extension: string }[];
};

type DiskIndex = {
  embeddedCreatedAt: number;
  pendingLaunchId: string | null;
  unconfirmedCounts: Record<string, number>;
  updates: Record<string, StoredUpdateEntry>;
  failedIds: string[];
  metadata: {
    serverDefinedHeaders: Record<string, string | number | boolean> | null;
    manifestFilters: Record<string, string | number | boolean> | null;
  };
};

type UpdateOp =
  | { kind: "publish-update"; corruptHash: boolean; fatalAtMs: number | null }
  | { kind: "check-and-fetch"; crashBeforeRename: boolean }
  | { kind: "reboot-and-confirm"; stayHealthyMs: number; forceKill: boolean }
  | { kind: "publish-rollback" }
  | { kind: "corrupt-index-and-reboot" }
  | { kind: "concurrent-double-fetch" };

function sha256Base64Url(text: string): string {
  return createHash("sha256").update(text).digest("base64url");
}

function defaultIndex(): DiskIndex {
  return {
    embeddedCreatedAt: EMBEDDED_CREATED_AT,
    pendingLaunchId: null,
    unconfirmedCounts: {},
    updates: {},
    failedIds: [],
    metadata: { serverDefinedHeaders: null, manifestFilters: null },
  };
}

export const updatesCrashloopDomain: DstDomain<UpdateOp> = {
  name: "updates-crashloop",
  description: "Production createUpdates() + crash-consistent SimFS UpdateStore atomic index, SHA-256 verification, 2x unconfirmed/fatal blacklist & rollback",
  requiredCoverage: [
    "update-downloaded-and-committed",
    "bad-hash-rejected",
    "launch-confirmed-healthy",
    "single-kill-forgiven",
    "double-kill-blacklisted",
    "fatal-crash-blacklisted",
    "rollback-to-embedded",
    "corrupt-index-recovered",
    "crash-before-rename-survived",
    "concurrent-fetch-coalesced",
  ],
  mutations: ["confirm-immediately", "skip-hash-verify", "non-atomic-index-write"],

  createSession({ rng, ledger, mutation }) {
    const clock = new SimClock({ epochMs: EMBEDDED_CREATED_AT + 10_000 });
    const guard = clock.installGlobals(rng.fork("clock"));
    const fs = new SimFS();
    const opRng = rng.fork("ops");

    // Server state: either a published manifest or a rollback directive.
    let releaseSeq = 1;
    let serverBehavior:
      | { kind: "none" }
      | { kind: "update"; id: string; createdAt: number; payload: string; sentHash: string; actualHash: string; fatalAtMs: number | null }
      | { kind: "rollback"; commitTime: number } = { kind: "none" };

    // Ground-truth oracle tracking which update IDs are poisoned (bad hash or known fatal).
    const badHashIds = new Set<string>();
    const fatalBehaviourById = new Map<string, number | null>();
    const blacklistedEver = new Set<string>();

    let launchedUpdateId: string | null = null;
    let launchedCreatedAt = EMBEDDED_CREATED_AT;
    let lastConfirmedId: string | null = null;
    let bootCount = 0;

    function loadIndex(): DiskIndex {
      const raw = fs.readText(INDEX_PATH);
      if (!raw) return defaultIndex();
      try {
        const parsed = JSON.parse(raw) as DiskIndex;
        if (parsed && typeof parsed === "object" && parsed.updates && Array.isArray(parsed.failedIds)) {
          return parsed;
        }
      } catch {
        // Corrupt index.json -> archive and fall back cleanly to embedded!
        fs.rename(INDEX_PATH, `${INDEX_PATH}.corrupt`);
        ledger.hit("corrupt-index-recovered");
      }
      return defaultIndex();
    }

    function saveIndex(idx: DiskIndex, crashBeforeRename = false): boolean {
      const text = JSON.stringify(idx);
      if (mutation === "non-atomic-index-write") {
        // BUG mutation: non-fsynced direct overwrite loses index on crashBeforeRename!
        fs.writeText(INDEX_PATH, text, { fsync: false });
        if (crashBeforeRename) {
          fs.crash();
          return false;
        }
        return true;
      }
      return fs.atomicWriteText(INDEX_PATH, text, crashBeforeRename);
    }

    /** Exact mirror of native `UpdateStore.selectLaunch()` at process boot. */
    function bootProcess(prevFatalId?: string): void {
      bootCount++;
      const idx = loadIndex();

      // Handle previous unconfirmed launch or fatal crash recorded before reboot.
      const prevPending = prevFatalId ?? idx.pendingLaunchId;
      if (prevPending !== null) {
        if (prevFatalId) {
          if (!idx.failedIds.includes(prevFatalId)) idx.failedIds.push(prevFatalId);
          if (idx.updates[prevFatalId]) idx.updates[prevFatalId]!.status = "failed";
          delete idx.unconfirmedCounts[prevFatalId];
          blacklistedEver.add(prevFatalId);
          ledger.hit("fatal-crash-blacklisted");
        } else {
          const nextCount = (idx.unconfirmedCounts[prevPending] ?? 0) + 1;
          if (nextCount >= 2) {
            if (!idx.failedIds.includes(prevPending)) idx.failedIds.push(prevPending);
            if (idx.updates[prevPending]) idx.updates[prevPending]!.status = "failed";
            delete idx.unconfirmedCounts[prevPending];
            blacklistedEver.add(prevPending);
            ledger.hit("double-kill-blacklisted");
          } else {
            idx.unconfirmedCounts[prevPending] = nextCount;
            ledger.hit("single-kill-forgiven");
          }
        }
        idx.pendingLaunchId = null;
      }

      // Select newest ready update with createdAt > embeddedCreatedAt and not in failedIds.
      let winner: StoredUpdateEntry | null = null;
      for (const u of Object.values(idx.updates)) {
        if (u.status !== "ready") continue;
        if (u.runtimeVersion !== RUNTIME_VERSION) continue;
        if (idx.failedIds.includes(u.id)) continue;
        if (u.createdAt <= idx.embeddedCreatedAt) continue;
        if (!winner || u.createdAt > winner.createdAt) winner = u;
      }

      if (winner) {
        launchedUpdateId = winner.id;
        launchedCreatedAt = winner.createdAt;
        idx.pendingLaunchId = winner.id;
      } else {
        launchedUpdateId = null;
        launchedCreatedAt = idx.embeddedCreatedAt;
        idx.pendingLaunchId = null;
      }
      saveIndex(idx);
    }

    let crashBeforeRenameArmed = false;

    function buildClient() {
      const native: SvelteUpdatesNative = {
        isEnabled: true,
        platform: "android",
        get updateId() {
          return launchedUpdateId;
        },
        runtimeVersion: RUNTIME_VERSION,
        updateUrl: "https://updates.example.test/manifest",
        requestHeaders: { "expo-channel-name": "production" },
        checkOnLaunch: "ALWAYS",
        launchWaitMs: 0,
        hasEmbeddedUpdate: true,
        get isEmbeddedLaunch() {
          return launchedUpdateId === null;
        },
        get createdAt() {
          return launchedCreatedAt;
        },
        localAssets: {},
        clientId: "sim-client-1",
        async request() {
          if (serverBehavior.kind === "none") {
            return {
              status: 200,
              headers: { "expo-protocol-version": "1", "content-type": "application/json" },
              body: JSON.stringify({ type: "noUpdateAvailable" }),
            };
          }
          if (serverBehavior.kind === "rollback") {
            const boundary = "sim-boundary";
            const directive = JSON.stringify({
              type: "rollBackToEmbedded",
              parameters: { commitTime: new Date(serverBehavior.commitTime).toISOString() },
            });
            const body = `--${boundary}\r\nContent-Disposition: form-data; name="directive"\r\nContent-Type: application/json\r\n\r\n${directive}\r\n--${boundary}--\r\n`;
            return {
              status: 200,
              headers: { "expo-protocol-version": "1", "content-type": `multipart/mixed; boundary=${boundary}` },
              body,
            };
          }
          const m = {
            id: serverBehavior.id,
            createdAt: new Date(serverBehavior.createdAt).toISOString(),
            runtimeVersion: RUNTIME_VERSION,
            launchAsset: {
              key: `bundle-${serverBehavior.id}`,
              url: `https://updates.example.test/assets/${serverBehavior.id}.hbc`,
              contentType: "application/javascript",
              hash: serverBehavior.sentHash,
              fileExtension: ".hbc",
            },
            assets: [],
            metadata: {},
            extra: {},
          };
          return {
            status: 200,
            headers: { "expo-protocol-version": "1", "content-type": "application/json" },
            body: JSON.stringify(m),
          };
        },
        async downloadAsset(dl: AssetDownload) {
          if (serverBehavior.kind !== "update" || serverBehavior.id !== dl.updateId) {
            throw new Error("Asset not found on server");
          }
          fs.writeText(`/updates/assets/${dl.key}${dl.extension}`, serverBehavior.payload, { fsync: true });
          const computed = mutation === "skip-hash-verify" ? dl.hash : serverBehavior.actualHash;
          return { key: dl.key, hash: computed };
        },
        async commitUpdate(updateJson: string) {
          const committed = JSON.parse(updateJson) as CommittedUpdate;
          const idx = loadIndex();
          idx.updates[committed.id] = {
            id: committed.id,
            createdAt: committed.createdAt,
            runtimeVersion: committed.runtimeVersion,
            status: "ready",
            metadata: committed.metadata,
            launchAssetKey: committed.launchAssetKey,
            assets: committed.assets,
          };
          const ok = saveIndex(idx, crashBeforeRenameArmed);
          crashBeforeRenameArmed = false;
          if (!ok) {
            ledger.hit("crash-before-rename-survived");
            throw new Error("Simulated power loss before rename");
          }
        },
        async saveMetadata(metadataJson: string) {
          const incoming = JSON.parse(metadataJson) as DiskIndex["metadata"];
          const idx = loadIndex();
          if (incoming.serverDefinedHeaders !== null) idx.metadata.serverDefinedHeaders = incoming.serverDefinedHeaders;
          if (incoming.manifestFilters !== null) idx.metadata.manifestFilters = incoming.manifestFilters;
          saveIndex(idx);
        },
        async readStore() {
          const idx = loadIndex();
          const snap: StoreSnapshot = {
            embeddedCreatedAt: idx.embeddedCreatedAt,
            updates: Object.fromEntries(
              Object.entries(idx.updates).map(([k, v]) => [
                k,
                { id: v.id, createdAt: v.createdAt, runtimeVersion: v.runtimeVersion, status: v.status, metadata: v.metadata },
              ]),
            ),
            failedIds: idx.failedIds,
            metadata: idx.metadata,
          };
          return JSON.stringify(snap);
        },
        async rollBackToEmbedded(commitTime: number) {
          const idx = loadIndex();
          idx.embeddedCreatedAt = Math.max(idx.embeddedCreatedAt, commitTime);
          saveIndex(idx);
          ledger.hit("rollback-to-embedded");
        },
        async markLaunched() {
          const idx = loadIndex();
          if (idx.pendingLaunchId) {
            delete idx.unconfirmedCounts[idx.pendingLaunchId];
            lastConfirmedId = idx.pendingLaunchId;
            idx.pendingLaunchId = null;
            saveIndex(idx);
            ledger.hit("launch-confirmed-healthy");
          }
        },
        async reload() {
          bootProcess();
        },
      };
      return { native, client: createUpdates({ native, fetch: nativeFetch(native) }) };
    }

    saveIndex(defaultIndex());
    bootProcess();

    return {
      nextOp(): UpdateOp {
        const kind = opRng.weighted<UpdateOp["kind"]>([
          ["publish-update", 20],
          ["check-and-fetch", 26],
          ["reboot-and-confirm", 26],
          ["publish-rollback", 10],
          ["corrupt-index-and-reboot", 8],
          ["concurrent-double-fetch", 10],
        ]);
        switch (kind) {
          case "publish-update":
            return {
              kind: "publish-update",
              corruptHash: opRng.bool(0.28),
              fatalAtMs: opRng.bool(0.3) ? opRng.pick([50, 500, 1500]) : null,
            };
          case "check-and-fetch":
            return { kind: "check-and-fetch", crashBeforeRename: opRng.bool(0.22) };
          case "reboot-and-confirm":
            return {
              kind: "reboot-and-confirm",
              stayHealthyMs: opRng.pick([200, 1200, HEALTHY_WINDOW_MS + 200]),
              forceKill: opRng.bool(0.4),
            };
          case "publish-rollback":
            return { kind: "publish-rollback" };
          case "corrupt-index-and-reboot":
            return { kind: "corrupt-index-and-reboot" };
          case "concurrent-double-fetch":
            return { kind: "concurrent-double-fetch" };
        }
      },

      async apply(op): Promise<void> {
        switch (op.kind) {
          case "publish-update": {
            clock.advanceBy(1000);
            const id = `00000000-0000-4000-8000-${String(releaseSeq++).padStart(12, "0")}`;
            const payload = `bundle-code-${id}`;
            const actualHash = sha256Base64Url(payload);
            const sentHash = op.corruptHash ? sha256Base64Url(`${payload}-tampered`) : actualHash;
            if (op.corruptHash) badHashIds.add(id);
            fatalBehaviourById.set(id, op.fatalAtMs);
            serverBehavior = {
              kind: "update",
              id,
              createdAt: clock.epochNow(),
              payload,
              sentHash,
              actualHash,
              fatalAtMs: op.fatalAtMs,
            };
            break;
          }

          case "check-and-fetch": {
            const { client } = buildClient();
            crashBeforeRenameArmed = op.crashBeforeRename;
            try {
              const res = await client.fetchUpdateAsync();
              if (res.isNew) ledger.hit("update-downloaded-and-committed");
            } catch {
              if (serverBehavior.kind === "update" && badHashIds.has(serverBehavior.id)) {
                ledger.hit("bad-hash-rejected");
              }
            } finally {
              crashBeforeRenameArmed = false;
            }
            break;
          }

          case "reboot-and-confirm": {
            bootProcess();
            const { native } = buildClient();
            if (launchedUpdateId === null) break;
            const currentId = launchedUpdateId;
            const fatalAt = fatalBehaviourById.get(currentId) ?? null;

            if (mutation === "confirm-immediately") {
              // BUG mutation: confirms before healthy window even if fatal fires right after!
              await native.markLaunched();
              if (fatalAt !== null) {
                clock.advanceBy(fatalAt);
                bootProcess();
              }
              break;
            }

            if (fatalAt !== null && fatalAt < HEALTHY_WINDOW_MS) {
              clock.advanceBy(fatalAt);
              // Fatal error happens before HEALTHY_WINDOW_MS -> never markLaunched(), reboot with fatal!
              bootProcess(currentId);
              break;
            }

            if (op.forceKill && op.stayHealthyMs < HEALTHY_WINDOW_MS) {
              // Killed before healthy window -> leave pendingLaunchId set so next boot counts unconfirmed!
              clock.advanceBy(op.stayHealthyMs);
              break;
            }

            clock.advanceBy(Math.max(op.stayHealthyMs, HEALTHY_WINDOW_MS));
            await native.markLaunched();
            break;
          }

          case "publish-rollback": {
            clock.advanceBy(1000);
            serverBehavior = { kind: "rollback", commitTime: clock.epochNow() };
            const { client } = buildClient();
            await client.fetchUpdateAsync();
            bootProcess();
            break;
          }

          case "corrupt-index-and-reboot": {
            fs.corrupt(INDEX_PATH, new TextEncoder().encode("{broken-json"));
            bootProcess();
            break;
          }

          case "concurrent-double-fetch": {
            const { client } = buildClient();
            const [a, b] = await Promise.all([
              client.fetchUpdateAsync().catch(() => null),
              client.fetchUpdateAsync().catch(() => null),
            ]);
            if (a && b) {
              assertEq(a.isNew, b.isNew, "Single-flight concurrent fetchUpdateAsync diverged");
              ledger.hit("concurrent-fetch-coalesced");
            }
            break;
          }
        }
      },

      checkInvariants(tick): void {
        // 1. Live `index.json` must ALWAYS be valid parseable JSON (unless a corrupt-index step just ran & recovered).
        const raw = fs.readText(INDEX_PATH);
        assertInvariant(raw !== null, "UpdateStore index.json disappeared", { tick });
        const idx = JSON.parse(raw) as DiskIndex;

        // 2. No bad-hash update may EVER be committed as ready or launched!
        for (const badId of badHashIds) {
          assertInvariant(idx.updates[badId]?.status !== "ready", `Corrupted SHA-256 update "${badId}" was committed!`, { tick });
          assertInvariant(launchedUpdateId !== badId, `Corrupted SHA-256 update "${badId}" launched!`, { tick });
        }

        // 3. No blacklisted update may EVER be launched again!
        if (launchedUpdateId !== null) {
          assertInvariant(!idx.failedIds.includes(launchedUpdateId), `Blacklisted update "${launchedUpdateId}" relaunched!`, { tick });
          assertInvariant(!blacklistedEver.has(launchedUpdateId), `Previously blacklisted update "${launchedUpdateId}" resurfaced!`, { tick });
        }

        // 4. A known-fatal update (< HEALTHY_WINDOW_MS) must NEVER become `lastConfirmedId`!
        if (lastConfirmedId !== null) {
          const fatalAt = fatalBehaviourById.get(lastConfirmedId) ?? null;
          assertInvariant(fatalAt === null || fatalAt >= HEALTHY_WINDOW_MS, `Fatal update "${lastConfirmedId}" was confirmed healthy!`, {
            tick,
            fatalAt,
          });
        }
      },

      snapshot() {
        return {
          now: clock.now(),
          bootCount,
          launchedUpdateId,
          lastConfirmedId,
          fs: fs.snapshot(),
        };
      },

      dispose() {
        guard.restore();
      },
    };
  },
};
