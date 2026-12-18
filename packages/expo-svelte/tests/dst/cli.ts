#!/usr/bin/env bun
/**
 * Expo Svelte Zero-Theatre 3-Layer DST / VOPR CLI (`pnpm --dir packages/expo-svelte dst`).
 *
 * Layers:
 * - Layer 1 (TS): Real `src/` production state machines (`fabric-host`, `router-portal`, `list-vsync`,
 *   `push-client`, `fetch-websocket`, `updates-client`, `storage-geo`).
 * - Layer 2 (Kotlin): Real `native/svelte-core/` `.kt` files compiled directly with `kotlinc` + JVM VOPR.
 * - Layer 3 (C++): Real `native/svelte-core/` Android & iOS C++20 headers compiled with ASan+UBSan.
 *
 * Examples:
 *   pnpm --dir packages/expo-svelte dst --all-layers --hunt              # Full 3-layer bug hunt
 *   pnpm --dir packages/expo-svelte dst --all-layers --regression        # Full 3-layer CI regression gate
 *   pnpm --dir packages/expo-svelte dst --domain router-portal --seed 0x1 --minimize --emit-test
 *   pnpm --dir packages/expo-svelte dst --repro tests/dst/repros/BUG-TS-06.json
 */

import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { installRnNetworkShims } from "../support/rn-network-shims.ts";

installRnNetworkShims();
if (typeof Bun !== "undefined" && typeof Bun.plugin === "function") {
  const req = createRequire(import.meta.url);
  const svelteDir = dirname(req.resolve("svelte/package.json"));
  Bun.plugin({
    name: "expo-svelte-dst-svelte-renderer",
    setup(build) {
      build.module("svelte/renderer", () => ({
        exports: req(join(svelteDir, "src/renderer/index.js")),
        loader: "object",
      }));
      build.module("svelte/internal/flags/custom-renderer", () => ({
        exports: req(join(svelteDir, "src/internal/flags/custom-renderer.js")),
        loader: "object",
      }));
    },
  });
}

const { DOMAINS, DOMAIN_NAMES, getDomain } = await import("./domains/registry.ts");
import {
  emitRegressionTest,
  readReproCapsule,
  runSeed,
  runSwarm,
  shrinkTrace,
  verifyDeterminism,
  writeReproCapsule,
  type FaultProfileName,
} from "./kernel/index.ts";
import { NATIVE_SUITES, runCppVopr, runKotlinVopr, runNativeDstSuites } from "./native-runner.ts";

const REPRO_DIR = resolve(import.meta.dirname, ".repros");

function printHelp(): void {
  console.log(`Usage: expo-svelte dst [options]

Layer 1 TS Domains (real src/ drivers):
  ${DOMAIN_NAMES.join(", ")}, all

Options:
  --domain <name|all>          TS domain to simulate (default: all)
  --swarm <N>                  Consecutive seeds per TS domain (default: 10)
  --ticks <T>                  Operations per seed (default: 50)
  --seed <u64>                 Single explicit 64-bit seed (decimal or 0x hex)
  --base-seed <u64>            Starting seed for --swarm (default: 1)
  --faults <calm|normal|chaos> NativeBus fault profile (default: chaos)
  --hunt                       Enable ALL real bug-hunting invariants (default)
  --regression                 Skip catalogued unfixed bugs (CI regression mode)
  --determinism                Verify 2x replay produces bit-exact stateDigest + traceDigest
  --minimize                   Delta-debug any TS failure to minimal op trace
  --repro <file>               Replay a saved JSON repro capsule
  --emit-test                  Print a standalone bun:test snippet for a failure / repro
  --kotlin                     Run Layer 2 real Kotlin JVM VOPR fuzzer
  --cpp                        Run Layer 3 real C++20 ASan+UBSan VOPR fuzzer
  --all-layers                 Run Layer 1 (TS) + Layer 2 (Kotlin) + Layer 3 (C++)
  --native-suite <name>        Filter Kotlin/C++ VOPR suite (or legacy --legacy-native)
  --probe <BUG-ID>             Target a specific Kotlin/C++ bug probe (e.g. BUG-CPP-04)
  --legacy-native              Run legacy native/svelte-core host shell scripts
  --json                       Emit machine-readable JSON summary
  --help                       Show this help`);
}

type CliArgs = {
  domain: string;
  swarm: number;
  ticks: number;
  seed?: string;
  baseSeed: string;
  faults: FaultProfileName;
  hunt: boolean;
  determinism: boolean;
  minimize: boolean;
  repro?: string;
  emitTest: boolean;
  kotlin: boolean;
  cpp: boolean;
  legacyNative: boolean;
  nativeSuite?: string;
  probe?: string;
  json: boolean;
  help: boolean;
};

function parseArgs(argv: readonly string[]): CliArgs {
  const out: CliArgs = {
    domain: "all",
    swarm: 10,
    ticks: 50,
    baseSeed: "1",
    faults: "chaos",
    hunt: true,
    determinism: false,
    minimize: false,
    emitTest: false,
    kotlin: false,
    cpp: false,
    legacyNative: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    switch (a) {
      case "--help":
      case "-h":
        out.help = true;
        break;
      case "--domain":
        out.domain = argv[++i] ?? "all";
        break;
      case "--swarm":
        out.swarm = Number(argv[++i] ?? 10);
        break;
      case "--ticks":
        out.ticks = Number(argv[++i] ?? 50);
        break;
      case "--seed":
        out.seed = argv[++i];
        break;
      case "--base-seed":
        out.baseSeed = argv[++i] ?? "1";
        break;
      case "--faults": {
        const f = argv[++i];
        if (f !== "calm" && f !== "normal" && f !== "chaos") throw new Error(`Invalid --faults "${f}"`);
        out.faults = f;
        break;
      }
      case "--hunt":
        out.hunt = true;
        break;
      case "--regression":
        out.hunt = false;
        break;
      case "--determinism":
        out.determinism = true;
        break;
      case "--minimize":
        out.minimize = true;
        break;
      case "--repro":
        out.repro = argv[++i];
        break;
      case "--emit-test":
        out.emitTest = true;
        break;
      case "--kotlin":
        out.kotlin = true;
        break;
      case "--cpp":
        out.cpp = true;
        break;
      case "--all-layers":
        out.kotlin = true;
        out.cpp = true;
        break;
      case "--legacy-native":
      case "--native":
        out.legacyNative = true;
        break;
      case "--native-suite":
        out.nativeSuite = argv[++i];
        break;
      case "--probe":
        out.probe = argv[++i];
        break;
      case "--json":
        out.json = true;
        break;
      default:
        throw new Error(`Unknown flag "${a}". Run with --help for usage.`);
    }
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  // 1. Replay a saved JSON repro capsule.
  if (args.repro) {
    const capsule = readReproCapsule(resolve(args.repro));
    const domain = getDomain(capsule.domain);
    const res = await runSeed(domain, {
      seed: capsule.seed,
      faults: capsule.faults,
      hunt: capsule.hunt ?? true,
      ticks: capsule.ops.length,
      ops: capsule.ops,
    });
    if (args.minimize && !res.ok) {
      const shrunk = await shrinkTrace(domain, {
        seed: capsule.seed,
        faults: capsule.faults,
        hunt: capsule.hunt ?? true,
        ops: capsule.ops,
      });
      const updated = { ...capsule, ops: shrunk.minimizedOps, failedTick: shrunk.minimizedOps.length, error: shrunk.error };
      const savedPath = writeReproCapsule(REPRO_DIR, updated);
      console.log(`Minimized ${capsule.domain} (${shrunk.originalLen} -> ${shrunk.minimizedOps.length} ops) -> ${savedPath}`);
      if (args.emitTest) console.log(`\n${emitRegressionTest(updated)}`);
    } else if (args.emitTest) {
      console.log(emitRegressionTest(capsule));
    }
    console.log(`[repro] ${capsule.domain} seed=${capsule.seed} ops=${capsule.ops.length} -> ${res.ok ? "PASS" : `FAIL: ${res.error}`}`);
    process.exit(res.ok ? 0 : 1);
  }

  const runTs = args.domain !== "none";
  const targets = runTs ? (args.domain === "all" ? DOMAINS : [getDomain(args.domain)]) : [];
  let allOk = true;
  const summary: Record<string, unknown>[] = [];

  for (const domain of targets) {
    const t0 = performance.now();
    if (args.determinism) {
      const det = await verifyDeterminism(domain, {
        seed: args.seed ?? args.baseSeed,
        ticks: args.ticks,
        faults: args.faults,
        hunt: args.hunt,
      });
      const ms = Math.round(performance.now() - t0);
      if (!det.ok) allOk = false;
      summary.push({ layer: "ts", domain: domain.name, mode: "determinism", ok: det.ok, digestA: det.digestA, digestB: det.digestB, ms });
      if (!args.json) {
        console.log(`${det.ok ? "PASS" : "FAIL"}  ts:${domain.name.padEnd(18)} determinism digest=${det.digestA} (${ms} ms)`);
      }
      continue;
    }

    if (args.seed !== undefined) {
      const res = await runSeed(domain, {
        seed: args.seed,
        ticks: args.ticks,
        faults: args.faults,
        hunt: args.hunt,
      });
      const ms = Math.round(performance.now() - t0);
      let reproPath: string | undefined;
      if (!res.ok) {
        allOk = false;
        let ops = res.ops;
        let error = res.error ?? "failed";
        if (args.minimize && ops.length > 1) {
          const shrunk = await shrinkTrace(domain, { seed: res.seed, faults: res.faults, hunt: args.hunt, ops });
          ops = shrunk.minimizedOps;
          error = shrunk.error;
        }
        const capsule = {
          schema: 1 as const,
          domain: domain.name,
          seed: res.seed,
          faults: res.faults,
          hunt: args.hunt,
          failedTick: ops.length,
          error,
          ops,
        };
        reproPath = writeReproCapsule(REPRO_DIR, capsule);
        if (args.emitTest && !args.json) console.log(emitRegressionTest(capsule));
      }
      summary.push({ layer: "ts", domain: domain.name, seed: res.seed, ok: res.ok, ticks: res.ticks, digest: res.finalDigest, error: res.error, reproPath, ms });
      if (!args.json) {
        console.log(`${res.ok ? "PASS" : "FAIL"}  ts:${domain.name.padEnd(18)} seed=${res.seed} ticks=${res.ticks} digest=${res.finalDigest} (${ms} ms)`);
        if (!res.ok) console.log(`      ${res.error}\n      repro: ${reproPath}`);
      }
      continue;
    }

    const swarm = await runSwarm(domain, {
      seeds: args.swarm,
      ticks: args.ticks,
      baseSeed: args.baseSeed,
      faults: args.faults,
      hunt: args.hunt,
      requireCoverage: !args.hunt,
    });
    const ms = Math.round(performance.now() - t0);
    let reproPath: string | undefined;
    if (!swarm.ok) {
      allOk = false;
      if (swarm.failure) {
        let ops = swarm.failure.ops;
        let error = swarm.failure.error ?? "failed";
        if (args.minimize && ops.length > 1) {
          const shrunk = await shrinkTrace(domain, { seed: swarm.failure.seed, faults: swarm.failure.faults, hunt: args.hunt, ops });
          ops = shrunk.minimizedOps;
          error = shrunk.error;
        }
        const capsule = {
          schema: 1 as const,
          domain: domain.name,
          seed: swarm.failure.seed,
          faults: swarm.failure.faults,
          hunt: args.hunt,
          failedTick: ops.length,
          error,
          ops,
        };
        reproPath = writeReproCapsule(REPRO_DIR, capsule);
        if (args.emitTest && !args.json) console.log(emitRegressionTest(capsule));
      }
    }
    const covCount = Object.values(swarm.coverage).filter((n) => n > 0).length;
    const reqCount = domain.requiredCoverage.length;
    summary.push({ layer: "ts", domain: domain.name, ok: swarm.ok, seeds: swarm.seedsRun, ticks: swarm.ticksPerSeed, coverage: `${covCount}/${reqCount}`, missingCoverage: swarm.missingCoverage, reproPath, error: swarm.failure?.error, ms });
    if (!args.json) {
      console.log(`${swarm.ok ? "PASS" : "FAIL"}  ts:${domain.name.padEnd(18)} ${swarm.seedsRun} seeds × ${swarm.ticksPerSeed} ticks  cov=${covCount}/${reqCount}  (${ms} ms)`);
      if (swarm.failure) console.log(`      seed=${swarm.failure.seed} tick=${swarm.failure.failedTick}: ${swarm.failure.error}\n      repro: ${reproPath}`);
      if (swarm.missingCoverage.length > 0) console.log(`      missing coverage: ${swarm.missingCoverage.join(", ")}`);
    }
  }

  // Layer 2: Real Kotlin JVM VOPR
  if (args.kotlin) {
    const kt = runKotlinVopr({
      seed: args.seed ?? args.baseSeed,
      steps: Math.max(50, args.ticks * 4),
      suite: args.nativeSuite ?? "all",
      hunt: args.hunt,
      probe: args.probe,
    });
    if (kt.status === "fail") allOk = false;
    summary.push({ layer: "kotlin", status: kt.status, durationMs: kt.durationMs });
    if (!args.json) {
      if (kt.stdout.trim()) process.stdout.write(kt.stdout);
      if (kt.status === "skip") console.log(`SKIP  kotlin-vopr          (${kt.stderr.trim()})`);
    }
  }

  // Layer 3: Real C++20 ASan+UBSan VOPR & 3-Way Differential
  if (args.cpp) {
    const cpp = runCppVopr({
      seed: args.seed ?? args.baseSeed,
      steps: Math.max(100, args.ticks * 6),
      suite: args.nativeSuite ?? "all",
      hunt: args.hunt,
      probe: args.probe,
    });
    if (cpp.status === "fail") allOk = false;
    summary.push({ layer: "cpp", status: cpp.status, durationMs: cpp.durationMs });
    if (!args.json) {
      if (cpp.stdout.trim()) process.stdout.write(cpp.stdout);
      if (cpp.status === "skip") console.log(`SKIP  cpp-vopr             (${cpp.stderr.trim()})`);
    }
  }

  // Optional legacy scripted native suites
  if (args.legacyNative) {
    const nativeRes = runNativeDstSuites(args.nativeSuite);
    if (!nativeRes.ok) allOk = false;
    summary.push({ layer: "legacy-native", suites: nativeRes.results, available: NATIVE_SUITES.length });
    if (!args.json) {
      for (const r of nativeRes.results) {
        const badge = r.status === "pass" ? "PASS" : r.status === "skip" ? "SKIP" : "FAIL";
        console.log(`${badge}  ${r.id.padEnd(20)} (${r.durationMs} ms)`);
        if (r.detail && r.status !== "pass") console.log(`      ${r.detail.split("\n").join("\n      ")}`);
      }
    }
  }

  if (args.json) console.log(JSON.stringify({ ok: allOk, results: summary }, null, 2));
  process.exit(allOk ? 0 : 1);
}

await main();
