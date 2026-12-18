import { describe, expect, test } from "bun:test";
import { DOMAINS } from "./domains/registry.ts";
import { runSwarm, shrinkTrace, verifyDeterminism } from "./kernel/index.ts";

/**
 * Full 7-Domain VOPR Verification Suite:
 * 1. Swarm simulation under `"chaos"` fault injection with TigerBeetle `CoverageLedger` enforcement.
 * 2. Bit-exact 2× replay `stateDigest` determinism proof.
 * 3. Anti-theatre mutation proofs: EVERY declared mutation MUST fail deterministically offline,
 *    proving the domain's oracle catches real protocol violations.
 */
describe("Expo Svelte VOPR — all 7 stateful subsystem domains", () => {
  for (const domain of DOMAINS) {
    describe(domain.name, () => {
      test("passes seeded chaos swarm with 100% required coverage ledger", async () => {
        const res = await runSwarm(domain, {
          seeds: 12,
          ticks: 90,
          baseSeed: 0x100n,
          faults: "chaos",
          requireCoverage: true,
        });
        expect(res.failure?.error ?? "", `seed ${res.failure?.seed ?? ""}`).toBe("");
        expect(res.missingCoverage).toEqual([]);
        expect(res.ok).toBe(true);
      });

      test("bit-exact stateDigest + traceDigest determinism across identical 64-bit seed replays", async () => {
        const det = await verifyDeterminism(domain, {
          seed: "0x7f4a_7c15_cafe_0001",
          ticks: 80,
          faults: "chaos",
        });
        expect(det.ok).toBe(true);
        expect(det.digestA).toBe(det.digestB);
        expect(det.traceA).toBe(det.traceB);
      });

      test(`anti-theatre mutation proofs catch all ${domain.mutations.length} real faults deterministically`, async () => {
        expect(domain.mutations.length).toBeGreaterThanOrEqual(3);
        let verifiedShrink = false;
        for (const mutation of domain.mutations) {
          const res = await runSwarm(domain, {
            seeds: 20,
            ticks: 100,
            baseSeed: 1n,
            faults: "chaos",
            requireCoverage: false,
            mutation,
          });
          expect(res.ok, `Mutation "${mutation}" in ${domain.name} was NOT caught by DST invariants!`).toBe(false);
          expect(res.failure).toBeDefined();

          // Prove trace minimizer shrinks the first mutation failure cleanly without losing reproduction.
          if (!verifiedShrink && res.failure) {
            const shrunk = await shrinkTrace(domain, {
              seed: res.failure.seed,
              faults: res.failure.faults,
              mutation,
              ops: res.failure.ops,
            });
            expect(shrunk.minimizedOps.length).toBeGreaterThan(0);
            expect(shrunk.minimizedOps.length).toBeLessThanOrEqual(res.failure.ops.length);
            verifiedShrink = true;
          }
        }
      });
    });
  }
});
