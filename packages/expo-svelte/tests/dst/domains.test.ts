import { spawnSync } from "node:child_process";
import { describe, expect, test } from "bun:test";
import { DOMAINS } from "./domains/registry.ts";
import { runSwarm, verifyDeterminism } from "./kernel/index.ts";
import { runCppVopr, runKotlinVopr } from "./native-runner.ts";

const hasTool = (name: string): boolean => spawnSync("which", [name], { stdio: "ignore" }).status === 0;
const HAS_KOTLIN = hasTool("kotlinc") && hasTool("java");
const HAS_CPP = hasTool("g++");

function extractDigests(output: string): string[] {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("PASS "))
    .map((line) => {
      const match = /digest=(0x[0-9a-f]+)/i.exec(line);
      return `${line.split(/\s+/)[1]}:${match?.[1] ?? ""}`;
    });
}

/**
 * 3-Layer Full Adversarial & Determinism Gate (TS + Kotlin JVM + C++20 ASan/UBSan).
 *
 * Runs with `hunt: true` across ALL 3 layers now that all 53 originally discovered bugs have been
 * fixed and graduated to permanent passing regression tests in `tests/dst/discovered-bugs.test.ts`.
 */
describe("Expo Svelte Layer 1 DST — 7 real production TS domains (full adversarial chaos & determinism)", () => {
  for (const domain of DOMAINS) {
    describe(domain.name, () => {
      test("passes full adversarial chaos swarm with 100% required coverage ledger", async () => {
        const res = await runSwarm(domain, {
          seeds: 8,
          ticks: 45,
          baseSeed: 0x100n,
          faults: "chaos",
          requireCoverage: true,
          hunt: true,
        });
        expect(res.failure?.error ?? "", `seed ${res.failure?.seed ?? ""}`).toBe("");
        expect(res.missingCoverage).toEqual([]);
        expect(res.ok).toBe(true);
      });

      test("bit-exact stateDigest + traceDigest determinism across identical 64-bit seed replays", async () => {
        const det = await verifyDeterminism(domain, {
          seed: "0x7f4a_7c15_cafe_0001",
          ticks: 35,
          faults: "chaos",
          hunt: true,
        });
        expect(det.ok).toBe(true);
        expect(det.digestA).toBe(det.digestB);
        expect(det.traceA).toBe(det.traceB);
      });
    });
  }
});

describe.if(HAS_KOTLIN)("Expo Svelte Layer 2 DST — Real Kotlin JVM VOPR (8 native Android suites)", () => {
  test("passes all 8 production Kotlin suites in full hunt mode with bit-exact 2x replay determinism", () => {
    const runA = runKotlinVopr({ seed: "0x7f4a_7c15_cafe_0002", steps: 250, suite: "all", hunt: true });
    expect(runA.status, `${runA.stdout}\n${runA.stderr}`).toBe("pass");
    const runB = runKotlinVopr({ seed: "0x7f4a_7c15_cafe_0002", steps: 250, suite: "all", hunt: true });
    expect(runB.status, `${runB.stdout}\n${runB.stderr}`).toBe("pass");

    const digestsA = extractDigests(runA.stdout);
    const digestsB = extractDigests(runB.stdout);
    expect(digestsA.length).toBe(8);
    expect(digestsA).toEqual(digestsB);
  }, 120_000);
});

describe.if(HAS_CPP)("Expo Svelte Layer 3 DST — Real C++20 ASan+UBSan VOPR (4 native Android/iOS suites)", () => {
  test("passes all 4 production C++ suites in full hunt mode under ASan+UBSan with bit-exact 2x replay determinism", () => {
    const runA = runCppVopr({ seed: "0x7f4a_7c15_cafe_0003", steps: 500, suite: "all", hunt: true });
    expect(runA.status, `${runA.stdout}\n${runA.stderr}`).toBe("pass");
    const runB = runCppVopr({ seed: "0x7f4a_7c15_cafe_0003", steps: 500, suite: "all", hunt: true });
    expect(runB.status, `${runB.stdout}\n${runB.stderr}`).toBe("pass");

    const digestsA = extractDigests(runA.stdout);
    const digestsB = extractDigests(runB.stdout);
    expect(digestsA.length).toBe(4);
    expect(digestsA).toEqual(digestsB);
  }, 120_000);
});
