import { describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { WIRE_TARGET_PATHS, verifyWireParity } from "../../../scripts/gen-wire.ts";

const PKG_ROOT = resolve(import.meta.dirname, "../../..");

function makeTempWireCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), "expo-svelte-wire-m28-"));
  for (const rel of Object.values(WIRE_TARGET_PATHS)) {
    const src = resolve(PKG_ROOT, rel);
    const dst = resolve(dir, rel);
    cpSync(src, dst, { recursive: true });
    // Ensure parent dir exists (cpSync creates it, dirname imported for clarity)
    void dirname(dst);
  }
  return dir;
}

describe("Single-source wire codegen & 4-language parity gate (Mutant M28)", () => {
  test("live repo passes 100% parity across TS, C++20 (WireConstants.h + DirectEngineCore.h), Kotlin, and Swift", () => {
    const mismatches = verifyWireParity(PKG_ROOT);
    expect(mismatches).toEqual([]);
  });

  test("Mutant M28: mutating any single constant in TS, C++, Kotlin, or Swift fails verifyWireParity deterministically", () => {
    const mutations: ReadonlyArray<{ label: string; rel: string; from: string; to: string }> = [
      { label: "TS Kind.Blur drift", rel: WIRE_TARGET_PATHS.ts, from: "Blur: 22,", to: "Blur: 23," },
      { label: "C++ WireConstants kBlur drift", rel: WIRE_TARGET_PATHS.cppWire, from: "kBlur = 22,", to: "kBlur = 23," },
      { label: "C++ DirectEngineCore kStyleGap drift", rel: WIRE_TARGET_PATHS.cppCore, from: "kStyleGap = 1034,", to: "kStyleGap = 1035," },
      { label: "Kotlin DirectHandle KIND_BLUR drift", rel: WIRE_TARGET_PATHS.kt, from: "const val KIND_BLUR = 22", to: "const val KIND_BLUR = 23" },
      { label: "Swift DirectKind.blur drift", rel: WIRE_TARGET_PATHS.swift, from: "case blur = 22", to: "case blur = 23" },
      { label: "Swift DirectHandle.maxTag drift", rel: WIRE_TARGET_PATHS.swift, from: "0x5FFF_FFFE", to: "0x5FFF_FFFC" },
      { label: "Kotlin MotionGraphCoreJni PROP_WIDTH drift", rel: WIRE_TARGET_PATHS.ktMotion, from: "const val PROP_WIDTH = 12", to: "const val PROP_WIDTH = 14" },
      { label: "TS MOTION_PROP_CODES width drift", rel: WIRE_TARGET_PATHS.tsMotion, from: "width: 12,", to: "width: 14," },
      { label: "C++ MotionGraphCore kPropWidth drift", rel: WIRE_TARGET_PATHS.cppMotion, from: "kPropWidth = 12;", to: "kPropWidth = 14;" },
      { label: "Swift DirectMotionAndGestureHost width case drift", rel: WIRE_TARGET_PATHS.swiftMotion, from: "case 12: // width", to: "case 14: // width" },
    ];

    for (const mut of mutations) {
      const tmp = makeTempWireCopy();
      try {
        const target = resolve(tmp, mut.rel);
        const before = readFileSync(target, "utf8");
        expect(before).toContain(mut.from);
        writeFileSync(target, before.replace(mut.from, mut.to), "utf8");
        const mismatches = verifyWireParity(tmp);
        expect(mismatches.length).toBeGreaterThanOrEqual(1);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  });
});
