#!/usr/bin/env bun
/**
 * Expo Svelte VOPR / Deterministic Simulation Testing CLI (`pnpm --dir packages/expo-svelte dst`).
 *
 * Examples:
 *   bun tests/dst/cli.ts --domain all --swarm 25 --ticks 100
 *   bun tests/dst/cli.ts --domain fabric-visual --seed 0x1a2b --ticks 200 --faults chaos
 *   bun tests/dst/cli.ts --domain all --determinism --swarm 5 --ticks 80
 *   bun tests/dst/cli.ts --repro tests/dst/.repros/repro-router-nav-0x1.json --minimize --emit-test
 *   bun tests/dst/cli.ts --native --native-suite android:engine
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
import { NATIVE_SUITES, runNativeDstSuites } from "./native-runner.ts";

const REPRO_DIR = resolve(import.meta.dirname, ".repros");

function printHelp(): void {
  console.log(`Usage: expo-svelte dst [options]

Domains:
  ${DOMAIN_NAMES.join(", ")}, all

Options:
  --domain <name|all>       Domain to simulate (default: all)
  --swarm <N>               Number of consecutive seeds to run (default: 10)
  --ticks <T>               Operations per seed (default: 100)
  --seed <u64>              Run a single explicit 64-bit seed (decimal or 0x hex)
  --base-seed <u64>         Starting seed for --swarm (default: 1)
  --faults <calm|normal|chaos>  NativeBus fault profile (default: normal)
  --mutation <id>           Inject a named anti-theatre mutation (expects failure)
  --determinism             Verify 2x replay produces bit-exact stateDigest + traceDigest
  --minimize                Automatically delta-debug any failure to minimal op sequence
  --repro <file>            Replay a saved JSON repro capsule
  --emit-test               Emit a bun:test regression snippet for a failing/repro capsule
  --native                  Also run native Android Kotlin/C++ and iOS Swift host DST suites
  --native-suite <filter>   Narrow --native (e.g. android:engine, android, ios)
  --json                    Machine-readable JSON output
  -h, --help                Show this help

Native suites:
  ${NATIVE_SUITES.map((s) => s.id).join(", ")}
`);
}

function parseArgs(argv: readonly string[]) {
  const opts: {
    domain: string;
    swarm: number;
    ticks: number;
    seed?: string;
    baseSeed: string;
    faults: FaultProfileName;
    mutation?: string;
    determinism: boolean;
    minimize: boolean;
    repro?: string;
    emitTest: boolean;
    native: boolean;
    nativeSuite?: string;
    json: boolean;
    help: boolean;
  } = {
    domain: "all",
    swarm: 10,
    ticks: 100,
    baseSeed: "1",
    faults: "normal",
    determinism: false,
    minimize: false,
    emitTest: false,
    native: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = () => {
      const val = argv[++i];
      if (val === undefined) throw new Error(`Missing value for ${arg}`);
      return val;
    };
    switch (arg) {
      case "-h":
      case "--help":
        opts.help = true;
        break;
      case "--domain":
        opts.domain = next();
        break;
      case "--swarm":
        opts.swarm = Number(next());
        break;
      case "--ticks":
        opts.ticks = Number(next());
        break;
      case "--seed":
        opts.seed = next();
        break;
      case "--base-seed":
        opts.baseSeed = next();
        break;
      case "--faults": {
        const f = next();
        if (f !== "calm" && f !== "normal" && f !== "chaos") throw new Error(`Invalid --faults "${f}"`);
        opts.faults = f;
        break;
      }
      case "--mutation":
        opts.mutation = next();
        break;
      case "--determinism":
        opts.determinism = true;
        break;
      case "--minimize":
        opts.minimize = true;
        break;
      case "--repro":
        opts.repro = next();
        break;
      case "--emit-test":
        opts.emitTest = true;
        break;
      case "--native":
        opts.native = true;
        break;
      case "--native-suite":
        opts.native = true;
        opts.nativeSuite = next();
        break;
      case "--json":
        opts.json = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  // 1. Repro capsule replay mode (`--repro`).
  if (opts.repro) {
    const capsule = readReproCapsule(opts.repro);
    const domain = getDomain(capsule.domain);
    const replay = await runSeed(domain, {
      seed: capsule.seed,
      faults: capsule.faults,
      mutation: opts.mutation ?? capsule.mutation,
      ticks: capsule.ops.length,
      ops: capsule.ops,
    });
    let outputCapsule = capsule;
    if (!replay.ok && opts.minimize) {
      const shrunk = await shrinkTrace(domain, {
        seed: capsule.seed,
        faults: capsule.faults,
        mutation: opts.mutation ?? capsule.mutation,
        ops: capsule.ops,
      });
      outputCapsule = { ...capsule, ops: shrunk.minimizedOps, failedTick: shrunk.minimizedOps.length, error: shrunk.error };
      writeReproCapsule(REPRO_DIR, outputCapsule);
    }
    if (opts.emitTest) {
      console.log(emitRegressionTest(outputCapsule));
    } else if (opts.json) {
      console.log(JSON.stringify({ replay, minimizedOps: outputCapsule.ops.length }, null, 2));
    } else {
      console.log(
        `[repro] ${capsule.domain} seed=${capsule.seed} ops=${outputCapsule.ops.length} -> ${replay.ok ? "PASS" : `FAIL: ${replay.error}`}`,
      );
    }
    process.exit(replay.ok ? 0 : 1);
  }

  const targets = opts.domain === "all" ? DOMAINS : [getDomain(opts.domain)];
  const summary: Record<string, unknown>[] = [];
  let failed = false;

  // 2. Single explicit seed or swarm execution.
  for (const domain of targets) {
    const t0 = performance.now();
    if (opts.determinism) {
      const check = await verifyDeterminism(domain, {
        seed: opts.seed ?? opts.baseSeed,
        ticks: opts.ticks,
        faults: opts.faults,
      });
      if (!check.ok) failed = true;
      summary.push({ domain: domain.name, mode: "determinism", ...check, ms: Math.round(performance.now() - t0) });
      if (!opts.json) {
        console.log(
          `${check.ok ? "PASS" : "FAIL"}  ${domain.name.padEnd(20)} determinism digest=${check.digestA} (${Math.round(performance.now() - t0)} ms)`,
        );
      }
      continue;
    }

    if (opts.seed !== undefined) {
      const res = await runSeed(domain, {
        seed: opts.seed,
        ticks: opts.ticks,
        faults: opts.faults,
        mutation: opts.mutation,
      });
      let reproPath: string | undefined;
      if (!res.ok) {
        failed = true;
        let ops = res.ops;
        let error = res.error ?? "failed";
        if (opts.minimize) {
          const shrunk = await shrinkTrace(domain, { seed: res.seed, faults: res.faults, mutation: opts.mutation, ops });
          ops = shrunk.minimizedOps;
          error = shrunk.error;
        }
        const capsule = {
          schema: 1 as const,
          domain: domain.name,
          seed: res.seed,
          faults: res.faults,
          mutation: opts.mutation,
          failedTick: res.failedTick ?? ops.length,
          error,
          ops,
        };
        reproPath = writeReproCapsule(REPRO_DIR, capsule);
        if (opts.emitTest) console.log(emitRegressionTest(capsule));
      }
      summary.push({
        domain: domain.name,
        seed: res.seed,
        ok: res.ok,
        ticks: res.ticks,
        finalDigest: res.finalDigest,
        error: res.error,
        reproPath,
        ms: Math.round(performance.now() - t0),
      });
      if (!opts.json) {
        console.log(
          `${res.ok ? "PASS" : "FAIL"}  ${domain.name.padEnd(20)} seed=${res.seed} ticks=${res.ticks} digest=${res.finalDigest} (${Math.round(performance.now() - t0)} ms)${res.error ? `\n      ${res.error}` : ""}${reproPath ? `\n      repro: ${reproPath}` : ""}`,
        );
      }
      continue;
    }

    const swarm = await runSwarm(domain, {
      seeds: opts.swarm,
      ticks: opts.ticks,
      baseSeed: opts.baseSeed,
      faults: opts.faults,
      mutation: opts.mutation,
    });
    let reproPath: string | undefined;
    if (!swarm.ok) {
      failed = true;
      if (swarm.failure) {
        let ops = swarm.failure.ops;
        let error = swarm.failure.error ?? "failed";
        if (opts.minimize) {
          const shrunk = await shrinkTrace(domain, {
            seed: swarm.failure.seed,
            faults: swarm.failure.faults,
            mutation: opts.mutation,
            ops,
          });
          ops = shrunk.minimizedOps;
          error = shrunk.error;
        }
        const capsule = {
          schema: 1 as const,
          domain: domain.name,
          seed: swarm.failure.seed,
          faults: swarm.failure.faults,
          mutation: opts.mutation,
          failedTick: swarm.failure.failedTick ?? ops.length,
          error,
          ops,
        };
        reproPath = writeReproCapsule(REPRO_DIR, capsule);
        if (opts.emitTest) console.log(emitRegressionTest(capsule));
      }
    }
    const covHit = domain.requiredCoverage.length - swarm.missingCoverage.length;
    summary.push({
      domain: domain.name,
      ok: swarm.ok,
      seedsRun: swarm.seedsRun,
      ticksPerSeed: swarm.ticksPerSeed,
      coverage: `${covHit}/${domain.requiredCoverage.length}`,
      missingCoverage: swarm.missingCoverage,
      error: swarm.failure?.error,
      reproPath,
      ms: Math.round(performance.now() - t0),
    });
    if (!opts.json) {
      console.log(
        `${swarm.ok ? "PASS" : "FAIL"}  ${domain.name.padEnd(20)} ${swarm.seedsRun} seeds × ${swarm.ticksPerSeed} ticks  cov=${covHit}/${domain.requiredCoverage.length}  (${Math.round(performance.now() - t0)} ms)${swarm.missingCoverage.length ? `  missing=[${swarm.missingCoverage.join(", ")}]` : ""}${swarm.failure?.error ? `\n      seed=${swarm.failure.seed}: ${swarm.failure.error}` : ""}${reproPath ? `\n      repro: ${reproPath}` : ""}`,
      );
    }
  }

  // 3. Optional native Kotlin / C++ / Swift DST bridge.
  let nativeReport: ReturnType<typeof runNativeDstSuites> | undefined;
  if (opts.native) {
    nativeReport = runNativeDstSuites(opts.nativeSuite);
    if (!nativeReport.ok) failed = true;
    if (!opts.json) {
      for (const r of nativeReport.results) {
        console.log(
          `${r.status.toUpperCase().padEnd(4)}  ${r.id.padEnd(20)} (${r.durationMs} ms)${r.detail ? `\n      ${r.detail}` : ""}`,
        );
      }
    }
  }

  if (opts.json) {
    console.log(JSON.stringify({ ok: !failed, domains: summary, native: nativeReport }, null, 2));
  }
  process.exit(failed ? 1 : 0);
}

await main();
