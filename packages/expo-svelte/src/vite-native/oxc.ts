/**
 * Shared Rust Oxc AST & TS/ES transform bridge backed by `rolldown/experimental` (bundled with Vite 8),
 * with automatic fail-safe fallback to `@babel/parser` / `esbuild` when Rolldown is absent.
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import { parse as babelParse, type ParserPlugin } from "@babel/parser";
import type { SourceMapInput } from "@jridgewell/remapping";
import { transformSync as esbuildTransformSync } from "esbuild";

export type AstNode = {
  type: string;
  start?: number | null;
  end?: number | null;
  loc?: { start: { line: number; column: number } } | null;
  [key: string]: unknown;
};

type OxcParseResult = {
  program: AstNode;
  errors: readonly { message: string }[];
};

type OxcTransformResult = {
  code: string;
  map?: SourceMapInput | null;
  errors: readonly { message: string }[];
};

type OxcExperimentalApi = {
  parseSync: (
    filename: string,
    sourceText: string,
    options?: { lang?: "js" | "jsx" | "ts" | "tsx"; sourceType?: "module" | "script" | "unambiguous" },
  ) => OxcParseResult;
  transformSync: (
    filename: string,
    sourceText: string,
    options?: {
      lang?: "js" | "jsx" | "ts" | "tsx";
      target?: string | string[];
      sourcemap?: boolean;
      jsx?: "preserve" | Record<string, unknown>;
    },
  ) => OxcTransformResult;
};

let cachedOxc: OxcExperimentalApi | null | undefined;

function tryLoadOxcFrom(anchor: string): OxcExperimentalApi | null {
  try {
    const mod = createRequire(anchor)("rolldown/experimental") as Partial<OxcExperimentalApi>;
    if (typeof mod.parseSync === "function" && typeof mod.transformSync === "function") {
      return mod as OxcExperimentalApi;
    }
  } catch { /* try next resolution anchor */ }
  return null;
}

/** Lazily loads `rolldown/experimental` once per process (zero new npm dependencies). */
function loadOxc(projectRoot?: string): OxcExperimentalApi | null {
  if (cachedOxc !== undefined) return cachedOxc;
  if (projectRoot) {
    const pkgAnchor = join(projectRoot, "package.json");
    const direct = tryLoadOxcFrom(pkgAnchor);
    if (direct) { cachedOxc = direct; return direct; }
    try {
      const vitePkg = createRequire(pkgAnchor).resolve("vite/package.json");
      const fromVite = tryLoadOxcFrom(vitePkg);
      if (fromVite) { cachedOxc = fromVite; return fromVite; }
    } catch { /* try self */ }
  }
  const fromSelf = tryLoadOxcFrom(import.meta.url);
  if (fromSelf) { cachedOxc = fromSelf; return fromSelf; }
  try {
    const vitePkg = createRequire(import.meta.url).resolve("vite/package.json");
    const fromSelfVite = tryLoadOxcFrom(vitePkg);
    if (fromSelfVite) { cachedOxc = fromSelfVite; return fromSelfVite; }
  } catch { /* no rolldown installed */ }
  cachedOxc = null;
  return null;
}

function inferOxcLang(filename: string): "js" | "jsx" | "ts" | "tsx" {
  const clean = filename.split("?")[0].toLowerCase();
  if (clean.endsWith(".tsx")) return "tsx";
  if (clean.endsWith(".ts") || clean.endsWith(".mts") || clean.endsWith(".cts")) return "ts";
  return "jsx";
}

export type ParseAstOptions = {
  lang?: "js" | "jsx" | "ts" | "tsx";
  sourceType?: "module" | "script" | "unambiguous";
  allowReturnOutsideFunction?: boolean;
  strict?: boolean;
  projectRoot?: string;
};

export type ParsedAst = { program: AstNode; engine: "oxc" | "babel" };

/**
 * Parses JS/JSX/TS/TSX into an ESTree-compatible `Program` node using Rust Oxc `parseSync` (~6x faster than Babel),
 * falling back to `@babel/parser` when Oxc is unavailable or reports syntax errors (e.g. CJS top-level `return`).
 */
export function parseAstSync(code: string, filename: string, opts: ParseAstOptions & { strict: true }): ParsedAst;
export function parseAstSync(code: string, filename: string, opts?: ParseAstOptions): ParsedAst | null;
export function parseAstSync(code: string, filename: string, opts: ParseAstOptions = {}): ParsedAst | null {
  const lang = opts.lang ?? inferOxcLang(filename);
  const sourceType = opts.sourceType ?? "module";
  const oxc = loadOxc(opts.projectRoot);
  if (oxc) {
    try {
      const res = oxc.parseSync(filename, code, { lang, sourceType });
      if (res.errors.length === 0) {
        return { program: res.program, engine: "oxc" };
      }
    } catch { /* fall through to Babel parser */ }
  }

  const isTs = lang === "ts" || lang === "tsx";
  const plugins: ParserPlugin[] = [
    ...(isTs ? (["typescript"] as const) : []),
    ...(lang === "jsx" || lang === "tsx" ? (["jsx"] as const) : []),
    "decorators-legacy",
    "importAttributes",
  ];
  try {
    const parsed = babelParse(code, {
      sourceType,
      allowReturnOutsideFunction: opts.allowReturnOutsideFunction,
      plugins,
    }) as unknown as { program: AstNode };
    return { program: parsed.program, engine: "babel" };
  } catch (error) {
    if (opts.strict) throw error;
    return null;
  }
}

const SKIP_WALK_KEYS = new Set([
  "type",
  "start",
  "end",
  "loc",
  "range",
  "raw",
  "extra",
  "comments",
  "tokens",
  "leadingComments",
  "trailingComments",
  "innerComments",
]);

const TYPE_ANNOTATION_KEYS = new Set([
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
]);

const MAX_AST_WALK_STEPS = 2_000_000;

function pushAstChildren(node: AstNode, skipTypes: boolean, push: (child: AstNode) => void): void {
  const keys = Object.keys(node);
  // Push children in reverse key order so earlier properties are popped first.
  for (let k = keys.length - 1; k >= 0; k--) {
    const key = keys[k];
    if (SKIP_WALK_KEYS.has(key) || (skipTypes && TYPE_ANNOTATION_KEYS.has(key))) continue;
    const val = node[key];
    if (!val || typeof val !== "object") continue;
    if (Array.isArray(val)) {
      for (let i = val.length - 1; i >= 0; i--) {
        const item = val[i];
        if (item && typeof item === "object" && typeof (item as AstNode).type === "string") {
          push(item as AstNode);
        }
      }
    } else if (typeof (val as AstNode).type === "string") {
      push(val as AstNode);
    }
  }
}

/**
 * Iterative (zero-recursion) AST walker supporting both Oxc ESTree and Babel AST shapes.
 * Returning `false` from `visit` prunes descent into that node's children.
 */
export function walkAst(root: AstNode, visit: (node: AstNode) => boolean | void): void {
  const stack: AstNode[] = [root];
  for (let steps = 0, node = stack.pop(); node && steps < MAX_AST_WALK_STEPS; steps++, node = stack.pop()) {
    if (visit(node) === false) continue;
    pushAstChildren(node, false, (child) => stack.push(child));
  }
}

/** True for string literal nodes in both Oxc ESTree (`Literal`) and Babel (`StringLiteral`). */
export function readStringLiteral(node: AstNode | null | undefined): string | null {
  if (!node) return null;
  if (node.type === "StringLiteral" && typeof node.value === "string") return node.value;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return null;
}

/** True for numeric literal nodes in both Oxc ESTree (`Literal`) and Babel (`NumericLiteral`). */
export function readNumericLiteral(node: AstNode | null | undefined): number | null {
  if (!node) return null;
  if (node.type === "NumericLiteral" && typeof node.value === "number") return node.value;
  if (node.type === "Literal" && typeof node.value === "number") return node.value;
  return null;
}

/** True for object property nodes in both Oxc ESTree (`Property`) and Babel (`ObjectProperty`). */
export function isObjectPropertyNode(node: AstNode | null | undefined): boolean {
  if (!node) return false;
  return node.type === "ObjectProperty" || (node.type === "Property" && node.kind === "init");
}

/** Reads an Identifier name or string literal value from a property/import/export key node. */
export function readKeyName(node: AstNode | null | undefined): string | null {
  if (!node) return null;
  if (node.type === "Identifier" && typeof node.name === "string") return node.name;
  return readStringLiteral(node);
}

/** Converts a 0-based UTF-16 code-unit offset into 1-based line and 0-based column (Babel `loc.start` shape). */
export function offsetToLineCol(source: string, offset: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.min(offset, source.length));
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < clamped; i++) {
    if (source.charCodeAt(i) === 10) {
      line++;
      lastNl = i;
    }
  }
  return { line, column: clamped - lastNl - 1 };
}

/**
 * Strips TypeScript annotations while preserving JSX using Rust Oxc `transformSync` (~4x faster than esbuild),
 * falling back to `esbuildTransformSync` when Oxc is unavailable or reports errors.
 */
export function stripTypeScriptFast(
  id: string,
  code: string,
  projectRoot?: string,
): { code: string; map?: Exclude<SourceMapInput, null> } {
  const isTsx = id.endsWith(".tsx");
  const oxc = loadOxc(projectRoot);
  if (oxc) {
    try {
      const res = oxc.transformSync(id, code, {
        lang: isTsx ? "tsx" : "ts",
        jsx: "preserve",
        target: "es2022",
        sourcemap: true,
      });
      if (res.errors.length === 0) {
        return { code: res.code, map: res.map ?? undefined };
      }
    } catch { /* fall back to esbuild */ }
  }
  const stripped = esbuildTransformSync(code, {
    loader: isTsx ? "tsx" : "ts",
    jsx: "preserve",
    target: "es2022",
    sourcemap: "external",
    sourcefile: id,
  });
  return { code: stripped.code, map: stripped.map };
}
