/**
 * Single-source wire constant verifier & generator (`scripts/gen-wire.ts`).
 *
 * Usage:
 *   node scripts/gen-wire.ts --check     # fail non-zero if ANY constant drifts across TS / C++ / Kotlin / Swift
 *   node scripts/gen-wire.ts --write     # regenerate wire constant blocks from `scripts/wire-schema.ts`
 *
 * Also exported as a pure function `verifyWireParity(pkgRoot)` for DST Mutant M28 testing.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  WIRE_CMD_OPS,
  WIRE_CORE_STATUS,
  WIRE_HANDLE_CONSTANTS,
  WIRE_KINDS,
  WIRE_MOTION_PROPS,
  WIRE_MOUNT_OPS,
  WIRE_SLOT_STATES,
  WIRE_STYLE_PROPS,
  WIRE_VALUE_UNITS,
  type WireEntry,
} from "./wire-schema.ts";

export interface WireMismatch {
  readonly file: string;
  readonly section: string;
  readonly symbol: string;
  readonly expected: number;
  readonly actual: number | null;
}

export const WIRE_TARGET_PATHS = {
  ts: "src/direct/wire-constants.ts",
  tsMotion: "src/direct/motion.ts",
  cppWire: "native/svelte-core/core/WireConstants.h",
  cppCore: "native/svelte-core/core/DirectEngineCore.h",
  cppMotion: "native/svelte-core/core/rules/MotionGraphCore.h",
  kt: "native/svelte-core/android/src/main/java/expo/modules/svelteengine/core/DirectHandle.kt",
  ktMotion: "native/svelte-core/android/src/main/java/expo/modules/svelteengine/MotionGraphCoreJni.kt",
  swift: "native/svelte-core/ios/direct/DirectWireConstants.swift",
  swiftMotion: "native/svelte-core/ios/direct/DirectMotionAndGestureHost.swift",
} as const;

function parseNumericLiteral(raw: string): number | null {
  const cleaned = raw.trim().replace(/_/g, "").replace(/[uUlL]+$/g, "").replace(/\.toInt\(\)$/, "");
  const shiftMatch = cleaned.match(/^(\d+)[uUlL]*\s*(?:<<|shl)\s*(\d+)[uUlL]*$/);
  if (shiftMatch) {
    return (Number.parseInt(shiftMatch[1]!, 10) << Number.parseInt(shiftMatch[2]!, 10)) >>> 0;
  }
  if (/^0x[0-9a-fA-F]+$/.test(cleaned)) {
    return Number.parseInt(cleaned.slice(2), 16) >>> 0;
  }
  if (/^-?\d+$/.test(cleaned)) {
    return Number.parseInt(cleaned, 10);
  }
  return null;
}

function extractBlock(src: string, startRegex: RegExp): string | null {
  const m = startRegex.exec(src);
  if (!m) return null;
  let depth = 0;
  let startIdx = -1;
  for (let i = m.index; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") {
      if (depth === 0) startIdx = i + 1;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && startIdx >= 0) {
        return src.slice(startIdx, i);
      }
    }
  }
  return null;
}

function parseTsObjectMap(src: string, constName: string): Map<string, number> {
  const out = new Map<string, number>();
  const block = extractBlock(src, new RegExp(`export\\s+const\\s+${constName}\\s*=\\s*\\{`));
  if (!block) return out;
  for (const line of block.split("\n")) {
    const stripped = line.replace(/\/\/.*$/, "").trim();
    const m = stripped.match(/^([A-Za-z0-9_]+)\s*:\s*([^,}]+)\s*,?$/);
    if (!m) continue;
    const v = parseNumericLiteral(m[2]!);
    if (v !== null) out.set(m[1]!, v);
  }
  return out;
}

function parseTsTopConsts(src: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of src.split("\n")) {
    const stripped = line.replace(/\/\/.*$/, "").trim();
    const m = stripped.match(/^(?:export\s+)?const\s+([A-Z0-9_]+)\s*=\s*([^;]+);$/);
    if (!m) continue;
    const v = parseNumericLiteral(m[2]!);
    if (v !== null) out.set(m[1]!, v);
  }
  return out;
}

function parseCppEnumMap(src: string, enumName: string): Map<string, number> {
  const out = new Map<string, number>();
  const block = extractBlock(
    src,
    new RegExp(`enum\\s+(?:class\\s+)?(?:\\[\\[nodiscard\\]\\]\\s+)?${enumName}\\s*(?::\\s*[A-Za-z0-9_]+\\s*)?\\{`),
  );
  if (!block) return out;
  for (const line of block.split("\n")) {
    const stripped = line.replace(/\/\/.*$/, "").trim();
    const m = stripped.match(/^([A-Za-z0-9_]+)\s*=\s*([^,}]+)\s*,?$/);
    if (!m) continue;
    const v = parseNumericLiteral(m[2]!);
    if (v !== null) out.set(m[1]!, v);
  }
  return out;
}

function parseCppConstexprs(src: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of src.split("\n")) {
    const stripped = line.replace(/\/\/.*$/, "").trim();
    const m = stripped.match(/^constexpr\s+(?:u?int32_t|int)\s+(k[A-Za-z0-9_]+)\s*=\s*([^;]+);$/);
    if (!m) continue;
    const v = parseNumericLiteral(m[2]!);
    if (v !== null) out.set(m[1]!, v);
  }
  return out;
}

function parseKtConsts(src: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of src.split("\n")) {
    const stripped = line.replace(/\/\/.*$/, "").trim();
    const m = stripped.match(/^const\s+val\s+([A-Z0-9_]+)(?:\s*:\s*[A-Za-z]+)?\s*=\s*(.+)$/);
    if (!m) continue;
    const v = parseNumericLiteral(m[2]!);
    if (v !== null) out.set(m[1]!, v);
  }
  return out;
}

function parseSwiftEnumMap(src: string, enumName: string): Map<string, number> {
  const out = new Map<string, number>();
  const block = extractBlock(src, new RegExp(`public\\s+enum\\s+${enumName}\\s*(?::\\s*[A-Za-z0-9_]+\\s*)?\\{`));
  if (!block) return out;
  for (const line of block.split("\n")) {
    const stripped = line.replace(/\/\/.*$/, "").trim();
    const caseMatch = stripped.match(/^case\s+([A-Za-z0-9_]+)\s*=\s*(.+)$/);
    if (caseMatch) {
      const v = parseNumericLiteral(caseMatch[2]!);
      if (v !== null) out.set(caseMatch[1]!, v);
      continue;
    }
    const letMatch = stripped.match(/^public\s+static\s+let\s+([A-Za-z0-9_]+)\s*:\s*Int32\s*=\s*(.+)$/);
    if (letMatch) {
      const v = parseNumericLiteral(letMatch[2]!);
      if (v !== null) out.set(letMatch[1]!, v);
    }
  }
  return out;
}

function parseSwiftMotionPropSwitch(src: string): Map<string, number> {
  const out = new Map<string, number>();
  const block = extractBlock(src, /switch\s+w\.propCode\s*\{/);
  if (!block) return out;
  for (const line of block.split("\n")) {
    const m = line.trim().match(/^case\s+(\d+)\s*:\s*\/\/\s*([A-Za-z0-9_]+)/);
    if (!m) continue;
    const v = Number.parseInt(m[1]!, 10);
    if (Number.isFinite(v)) out.set(m[2]!, v);
  }
  return out;
}

function checkEntries(
  mismatches: WireMismatch[],
  file: string,
  section: string,
  parsed: Map<string, number>,
  entries: readonly WireEntry[],
  nameKey: "name" | "cppName" | "ktName" | "swiftName",
  checkExtra = true,
): void {
  const expectedNames = new Set<string>();
  for (const entry of entries) {
    const sym = entry[nameKey];
    if (!sym) continue;
    expectedNames.add(sym);
    const actual = parsed.has(sym) ? parsed.get(sym)! : null;
    if (actual !== entry.value) {
      mismatches.push({ file, section, symbol: sym, expected: entry.value, actual });
    }
  }
  if (checkExtra) {
    for (const [sym, actual] of parsed) {
      if (!expectedNames.has(sym)) {
        mismatches.push({ file, section, symbol: `${sym} (unexpected extra)`, expected: -1, actual });
      }
    }
  }
}

function checkConst(
  mismatches: WireMismatch[],
  file: string,
  section: string,
  parsed: Map<string, number>,
  symbol: string,
  expected: number,
): void {
  const actual = parsed.has(symbol) ? parsed.get(symbol)! : null;
  if (actual !== expected) {
    mismatches.push({ file, section, symbol, expected, actual });
  }
}

export function verifyWireParity(pkgRoot: string): WireMismatch[] {
  const mismatches: WireMismatch[] = [];

  const tsSrc = readFileSync(resolve(pkgRoot, WIRE_TARGET_PATHS.ts), "utf8");
  const tsMotionSrc = readFileSync(resolve(pkgRoot, WIRE_TARGET_PATHS.tsMotion), "utf8");
  const cppWireSrc = readFileSync(resolve(pkgRoot, WIRE_TARGET_PATHS.cppWire), "utf8");
  const cppCoreSrc = readFileSync(resolve(pkgRoot, WIRE_TARGET_PATHS.cppCore), "utf8");
  const cppMotionSrc = readFileSync(resolve(pkgRoot, WIRE_TARGET_PATHS.cppMotion), "utf8");
  const ktSrc = readFileSync(resolve(pkgRoot, WIRE_TARGET_PATHS.kt), "utf8");
  const ktMotionSrc = readFileSync(resolve(pkgRoot, WIRE_TARGET_PATHS.ktMotion), "utf8");
  const swiftSrc = readFileSync(resolve(pkgRoot, WIRE_TARGET_PATHS.swift), "utf8");
  const swiftMotionSrc = readFileSync(resolve(pkgRoot, WIRE_TARGET_PATHS.swiftMotion), "utf8");

  // 1. TypeScript `src/direct/wire-constants.ts`
  checkEntries(mismatches, WIRE_TARGET_PATHS.ts, "Kind", parseTsObjectMap(tsSrc, "Kind"), WIRE_KINDS, "name");
  checkEntries(mismatches, WIRE_TARGET_PATHS.ts, "CmdOp", parseTsObjectMap(tsSrc, "CmdOp"), WIRE_CMD_OPS, "name");
  checkEntries(mismatches, WIRE_TARGET_PATHS.ts, "StylePropId", parseTsObjectMap(tsSrc, "StylePropId"), WIRE_STYLE_PROPS, "name");
  checkEntries(mismatches, WIRE_TARGET_PATHS.ts, "ValueUnit", parseTsObjectMap(tsSrc, "ValueUnit"), WIRE_VALUE_UNITS, "name");
  checkEntries(mismatches, WIRE_TARGET_PATHS.ts, "SlotState", parseTsObjectMap(tsSrc, "SlotState"), WIRE_SLOT_STATES, "name");
  checkEntries(mismatches, WIRE_TARGET_PATHS.ts, "CoreStatus", parseTsObjectMap(tsSrc, "CoreStatus"), WIRE_CORE_STATUS, "name");
  const tsConsts = parseTsTopConsts(tsSrc);
  for (const key of [
    "DIRECT_TAG_PREFIX",
    "DIRECT_TAG_PREFIX_MASK",
    "SLOT_SHIFT",
    "SLOT_MASK",
    "GEN_LOW_SHIFT",
    "GEN_LOW_MASK",
    "GEN_LOW_MODULUS",
    "INITIAL_SLOT_CAPACITY",
    "MAX_SLOTS",
    "MAX_COMMAND_INTS_PER_BATCH",
    "MAX_STRINGS_PER_BATCH",
    "MAX_ATOMS_IN_POOL",
    "MAX_TEXT_FRAGMENTS_PER_NODE",
  ] as const) {
    checkConst(mismatches, WIRE_TARGET_PATHS.ts, "HandleConstants", tsConsts, key, WIRE_HANDLE_CONSTANTS[key]);
  }

  // 2. C++20 `native/svelte-core/core/WireConstants.h`
  checkEntries(mismatches, WIRE_TARGET_PATHS.cppWire, "Kind", parseCppEnumMap(cppWireSrc, "Kind"), WIRE_KINDS, "cppName");
  checkEntries(mismatches, WIRE_TARGET_PATHS.cppWire, "MountOp", parseCppEnumMap(cppWireSrc, "MountOp"), WIRE_MOUNT_OPS, "cppName");
  checkEntries(mismatches, WIRE_TARGET_PATHS.cppWire, "CmdOp", parseCppEnumMap(cppWireSrc, "CmdOp"), WIRE_CMD_OPS, "cppName");
  checkEntries(mismatches, WIRE_TARGET_PATHS.cppWire, "SlotState", parseCppEnumMap(cppWireSrc, "SlotState"), WIRE_SLOT_STATES, "cppName");
  checkEntries(mismatches, WIRE_TARGET_PATHS.cppWire, "CoreStatus", parseCppEnumMap(cppWireSrc, "CoreStatus"), WIRE_CORE_STATUS, "cppName");
  const cppConsts = parseCppConstexprs(cppWireSrc);
  checkConst(mismatches, WIRE_TARGET_PATHS.cppWire, "HandleConstants", cppConsts, "kDirectTagPrefix", WIRE_HANDLE_CONSTANTS.DIRECT_TAG_PREFIX);
  checkConst(mismatches, WIRE_TARGET_PATHS.cppWire, "HandleConstants", cppConsts, "kDirectTagPrefixMask", WIRE_HANDLE_CONSTANTS.DIRECT_TAG_PREFIX_MASK);
  checkConst(mismatches, WIRE_TARGET_PATHS.cppWire, "HandleConstants", cppConsts, "kSlotShift", WIRE_HANDLE_CONSTANTS.SLOT_SHIFT);
  checkConst(mismatches, WIRE_TARGET_PATHS.cppWire, "HandleConstants", cppConsts, "kSlotMask", WIRE_HANDLE_CONSTANTS.SLOT_MASK);
  checkConst(mismatches, WIRE_TARGET_PATHS.cppWire, "HandleConstants", cppConsts, "kGenLowShift", WIRE_HANDLE_CONSTANTS.GEN_LOW_SHIFT);
  checkConst(mismatches, WIRE_TARGET_PATHS.cppWire, "HandleConstants", cppConsts, "kGenLowMask", WIRE_HANDLE_CONSTANTS.GEN_LOW_MASK);
  checkConst(mismatches, WIRE_TARGET_PATHS.cppWire, "HandleConstants", cppConsts, "kGenLowModulus", WIRE_HANDLE_CONSTANTS.GEN_LOW_MODULUS);
  checkConst(mismatches, WIRE_TARGET_PATHS.cppWire, "HandleConstants", cppConsts, "kInitialSlotCapacity", WIRE_HANDLE_CONSTANTS.INITIAL_SLOT_CAPACITY);
  checkConst(mismatches, WIRE_TARGET_PATHS.cppWire, "HandleConstants", cppConsts, "kMaxSlots", WIRE_HANDLE_CONSTANTS.MAX_SLOTS);
  checkConst(mismatches, WIRE_TARGET_PATHS.cppWire, "HandleConstants", cppConsts, "kMaxCommandIntsPerBatch", WIRE_HANDLE_CONSTANTS.MAX_COMMAND_INTS_PER_BATCH);
  checkConst(mismatches, WIRE_TARGET_PATHS.cppWire, "HandleConstants", cppConsts, "kMaxStringsPerBatch", WIRE_HANDLE_CONSTANTS.MAX_STRINGS_PER_BATCH);
  checkConst(mismatches, WIRE_TARGET_PATHS.cppWire, "HandleConstants", cppConsts, "kMaxAtomsInPool", WIRE_HANDLE_CONSTANTS.MAX_ATOMS_IN_POOL);
  checkConst(mismatches, WIRE_TARGET_PATHS.cppWire, "HandleConstants", cppConsts, "kMaxTextFragmentsPerNode", WIRE_HANDLE_CONSTANTS.MAX_TEXT_FRAGMENTS_PER_NODE);

  // 3. C++20 `native/svelte-core/core/DirectEngineCore.h`
  checkEntries(mismatches, WIRE_TARGET_PATHS.cppCore, "StylePropId", parseCppEnumMap(cppCoreSrc, "StylePropId"), WIRE_STYLE_PROPS, "cppName");
  checkEntries(mismatches, WIRE_TARGET_PATHS.cppCore, "ValueUnit", parseCppEnumMap(cppCoreSrc, "ValueUnit"), WIRE_VALUE_UNITS, "cppName");

  // 4. Kotlin `DirectHandle.kt`
  const ktConsts = parseKtConsts(ktSrc);
  checkEntries(mismatches, WIRE_TARGET_PATHS.kt, "Kind", ktConsts, WIRE_KINDS, "ktName", false);
  checkEntries(mismatches, WIRE_TARGET_PATHS.kt, "MountOp", ktConsts, WIRE_MOUNT_OPS, "ktName", false);
  checkEntries(mismatches, WIRE_TARGET_PATHS.kt, "SlotState", ktConsts, WIRE_SLOT_STATES, "ktName", false);
  checkConst(mismatches, WIRE_TARGET_PATHS.kt, "HandleConstants", ktConsts, "DIRECT_TAG_PREFIX", WIRE_HANDLE_CONSTANTS.DIRECT_TAG_PREFIX);
  checkConst(mismatches, WIRE_TARGET_PATHS.kt, "HandleConstants", ktConsts, "DIRECT_TAG_PREFIX_MASK", WIRE_HANDLE_CONSTANTS.DIRECT_TAG_PREFIX_MASK);
  checkConst(mismatches, WIRE_TARGET_PATHS.kt, "HandleConstants", ktConsts, "SLOT_SHIFT", WIRE_HANDLE_CONSTANTS.SLOT_SHIFT);
  checkConst(mismatches, WIRE_TARGET_PATHS.kt, "HandleConstants", ktConsts, "SLOT_MASK", WIRE_HANDLE_CONSTANTS.SLOT_MASK);
  checkConst(mismatches, WIRE_TARGET_PATHS.kt, "HandleConstants", ktConsts, "GEN_LOW_SHIFT", WIRE_HANDLE_CONSTANTS.GEN_LOW_SHIFT);
  checkConst(mismatches, WIRE_TARGET_PATHS.kt, "HandleConstants", ktConsts, "GEN_LOW_MASK", WIRE_HANDLE_CONSTANTS.GEN_LOW_MASK);
  checkConst(mismatches, WIRE_TARGET_PATHS.kt, "HandleConstants", ktConsts, "INITIAL_SLOT_CAPACITY", WIRE_HANDLE_CONSTANTS.INITIAL_SLOT_CAPACITY);
  checkConst(mismatches, WIRE_TARGET_PATHS.kt, "HandleConstants", ktConsts, "MAX_SLOTS", WIRE_HANDLE_CONSTANTS.MAX_SLOTS);

  // 5. Swift `DirectWireConstants.swift`
  checkEntries(mismatches, WIRE_TARGET_PATHS.swift, "DirectKind", parseSwiftEnumMap(swiftSrc, "DirectKind"), WIRE_KINDS, "swiftName");
  checkEntries(mismatches, WIRE_TARGET_PATHS.swift, "DirectMountOp", parseSwiftEnumMap(swiftSrc, "DirectMountOp"), WIRE_MOUNT_OPS, "swiftName");
  const swiftHandle = parseSwiftEnumMap(swiftSrc, "DirectHandle");
  checkConst(mismatches, WIRE_TARGET_PATHS.swift, "DirectHandle", swiftHandle, "minTag", WIRE_HANDLE_CONSTANTS.DIRECT_TAG_MIN);
  checkConst(mismatches, WIRE_TARGET_PATHS.swift, "DirectHandle", swiftHandle, "maxTag", WIRE_HANDLE_CONSTANTS.DIRECT_TAG_MAX);

  // 6. MotionGraph property codes across TS / C++20 / Kotlin / Swift
  checkEntries(mismatches, WIRE_TARGET_PATHS.tsMotion, "MOTION_PROP_CODES", parseTsObjectMap(tsMotionSrc, "MOTION_PROP_CODES"), WIRE_MOTION_PROPS, "name");
  checkEntries(mismatches, WIRE_TARGET_PATHS.cppMotion, "MotionProps", parseCppConstexprs(cppMotionSrc), WIRE_MOTION_PROPS, "cppName", false);
  checkEntries(mismatches, WIRE_TARGET_PATHS.ktMotion, "MotionProps", parseKtConsts(ktMotionSrc), WIRE_MOTION_PROPS, "ktName");
  checkEntries(mismatches, WIRE_TARGET_PATHS.swiftMotion, "MotionProps", parseSwiftMotionPropSwitch(swiftMotionSrc), WIRE_MOTION_PROPS, "swiftName");

  return mismatches;
}

/**
 * Generates canonical `DirectHandle.kt` and `src/direct/wire-constants.ts` sections
 * for `--write` synchronization from `scripts/wire-schema.ts`.
 */
export function renderTsWireConstants(): string {
  const fmtBlock = (name: string, entries: readonly WireEntry[]) =>
    `export const ${name} = {\n${entries.map((e) => `  ${e.name}: ${e.value},`).join("\n")}\n} as const;`;
  return [
    "/**",
    " * Canonical Direct Svelte Engine wire, handle, state-machine, and capacity constants.",
    " * Mirrors `native/svelte-core/core/WireConstants.h` and `DirectEngineCore.h` bit-for-bit.",
    " * Verified against `scripts/wire-schema.ts` via `node scripts/gen-wire.ts --check`.",
    " *",
    " * ZERO imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.",
    " */",
    "",
    fmtBlock("Kind", WIRE_KINDS),
    "export type KindValue = (typeof Kind)[keyof typeof Kind];",
    "",
    fmtBlock("CmdOp", WIRE_CMD_OPS),
    "",
    fmtBlock("StylePropId", WIRE_STYLE_PROPS),
    "export type StylePropIdValue = (typeof StylePropId)[keyof typeof StylePropId];",
    "",
    fmtBlock("ValueUnit", WIRE_VALUE_UNITS),
    "",
    `export const AtomMetaFlag = {`,
    `  None: 0,`,
    `  HasTextKeys: 1 << 0,`,
    `  HasColor: 1 << 1,`,
    `  IsFlex: 1 << 2,`,
    `  IsInline: 1 << 3,`,
    `  IsHidden: 1 << 4,`,
    `  HasGridCols: 1 << 5,`,
    `  HasGridSpan: 1 << 6,`,
    `  HasClamp: 1 << 7,`,
    `  HasLogicalRadius: 1 << 8,`,
    `} as const;`,
    "",
    fmtBlock("SlotState", WIRE_SLOT_STATES),
    "",
    fmtBlock("CoreStatus", WIRE_CORE_STATUS),
    "export type CoreStatusValue = (typeof CoreStatus)[keyof typeof CoreStatus];",
    "",
    "// Bit-packed 32-bit handle layout matching `WireConstants.h` (`[0x40020000..0x5FFFFFFE]`).",
    `const DIRECT_TAG_PREFIX = 0x${WIRE_HANDLE_CONSTANTS.DIRECT_TAG_PREFIX.toString(16)};`,
    `const DIRECT_TAG_PREFIX_MASK = 0x${WIRE_HANDLE_CONSTANTS.DIRECT_TAG_PREFIX_MASK.toString(16)};`,
    `const SLOT_SHIFT = ${WIRE_HANDLE_CONSTANTS.SLOT_SHIFT};`,
    `const SLOT_MASK = 0x${WIRE_HANDLE_CONSTANTS.SLOT_MASK.toString(16)};`,
    `const GEN_LOW_SHIFT = ${WIRE_HANDLE_CONSTANTS.GEN_LOW_SHIFT};`,
    `const GEN_LOW_MASK = 0x${WIRE_HANDLE_CONSTANTS.GEN_LOW_MASK.toString(16)};`,
    `const GEN_LOW_MODULUS = ${WIRE_HANDLE_CONSTANTS.GEN_LOW_MODULUS};`,
    "",
    `export const INITIAL_SLOT_CAPACITY = ${WIRE_HANDLE_CONSTANTS.INITIAL_SLOT_CAPACITY};`,
    `export const MAX_SLOTS = ${WIRE_HANDLE_CONSTANTS.MAX_SLOTS};`,
    `export const MAX_COMMAND_INTS_PER_BATCH = 1 << 20;`,
    `export const MAX_STRINGS_PER_BATCH = ${WIRE_HANDLE_CONSTANTS.MAX_STRINGS_PER_BATCH};`,
    `export const MAX_ATOMS_IN_POOL = ${WIRE_HANDLE_CONSTANTS.MAX_ATOMS_IN_POOL};`,
    `export const MAX_TEXT_FRAGMENTS_PER_NODE = ${WIRE_HANDLE_CONSTANTS.MAX_TEXT_FRAGMENTS_PER_NODE};`,
    "",
    "function genLowOf(fullGen: number): number {",
    "  return fullGen === 0 ? 0 : (((fullGen - 1) % GEN_LOW_MODULUS) + 1);",
    "}",
    "",
    "export function packDirectTag(slot: number, fullGen: number): number {",
    "  const gLow = genLowOf(fullGen);",
    "  return (DIRECT_TAG_PREFIX | ((gLow & GEN_LOW_MASK) << GEN_LOW_SHIFT) | ((slot & SLOT_MASK) << SLOT_SHIFT)) | 0;",
    "}",
    "",
    "export function isDirectTag(tag: number): boolean {",
    "  const u = tag >>> 0;",
    "  if ((u & DIRECT_TAG_PREFIX_MASK) !== DIRECT_TAG_PREFIX) return false;",
    "  if ((u & 1) !== 0) return false;",
    "  return ((u >>> GEN_LOW_SHIFT) & GEN_LOW_MASK) !== 0;",
    "}",
    "",
    "export function slotOf(tag: number): number {",
    "  return (tag >>> SLOT_SHIFT) & SLOT_MASK;",
    "}",
    "",
    "// IEEE-754 float32 <-> int32 bit reinterpretation (zero allocations).",
    "const _f32Buf = new ArrayBuffer(4);",
    "const _f32 = new Float32Array(_f32Buf);",
    "const _i32 = new Int32Array(_f32Buf);",
    "",
    "export function floatToBits(v: number): number {",
    "  _f32[0] = v;",
    "  return _i32[0]!;",
    "}",
    "",
  ].join("\n");
}

function main(): void {
  const args = process.argv.slice(2);
  const pkgRoot = resolve(import.meta.dirname, "..");
  if (args.includes("--write")) {
    writeFileSync(resolve(pkgRoot, WIRE_TARGET_PATHS.ts), renderTsWireConstants(), "utf8");
  }
  const mismatches = verifyWireParity(pkgRoot);
  if (mismatches.length > 0) {
    console.error(`Wire parity check FAILED (${mismatches.length} mismatch${mismatches.length === 1 ? "" : "es"}):`);
    for (const m of mismatches) {
      console.error(`  ${m.file} [${m.section}] ${m.symbol}: expected=${m.expected}, actual=${m.actual}`);
    }
    process.exit(1);
  }
  const totalChecked =
    WIRE_KINDS.length * 4 +
    WIRE_MOUNT_OPS.length * 3 +
    WIRE_CMD_OPS.length * 2 +
    WIRE_STYLE_PROPS.length * 2 +
    WIRE_VALUE_UNITS.length * 2 +
    WIRE_SLOT_STATES.length * 3 +
    WIRE_CORE_STATUS.length * 2 +
    WIRE_MOTION_PROPS.length * 4;
  console.log(`PASS wire-codegen-parity (${totalChecked}+ constants verified across TS, C++20, Kotlin, Swift)`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main();
}
