// src/svelte-build.ts
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
var requiredSvelte = {
  version: "5.61.0",
  /** The first release with custom renderers. */
  firstWithRenderer: "5.59.0"
};
function before(version, release) {
  const parse = (v) => {
    const match = /^(\d+)\.(\d+)\.(\d+)(-)?/.exec(v);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? 0 : 1] : null;
  };
  const a = parse(version);
  const b = parse(release);
  if (!a) return true;
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}
function inspectSvelte(from) {
  let manifestPath;
  try {
    manifestPath = from ?? createRequire(import.meta.url).resolve("svelte/package.json");
  } catch {
    return { ok: false, version: null, directory: null, reason: "missing" };
  }
  const directory = dirname(manifestPath);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const version = manifest.version ?? null;
  const exported = manifest.exports !== void 0 && "./renderer" in manifest.exports;
  if (!exported || !existsSync(join(directory, "src/renderer/index.js"))) return { ok: false, version, directory, reason: "no-renderer" };
  if (version === null || before(version, requiredSvelte.firstWithRenderer)) return { ok: false, version, directory, reason: "before-release" };
  return { ok: true, version: version ?? "unknown", directory };
}
function customRendererMessage(inspection, what) {
  const installed = `The installed svelte${inspection.version ? ` ${inspection.version}` : ""} (${inspection.directory})`;
  const found = inspection.reason === "missing" ? "No `svelte` package can be resolved from it." : inspection.reason === "no-renderer" ? `${installed} has no \`./renderer\` export: custom renderers came with Svelte ${requiredSvelte.firstWithRenderer}.` : `${installed} is from before Svelte ${requiredSvelte.firstWithRenderer}, the release with custom renderers: a build of the pull request (pkg.pr.new or a tarball) has a \`./renderer\` export with other method names.`;
  return [`${what} needs Svelte ${requiredSvelte.version}, with custom renderers. ${found}`, "Install it from the registry:", `  pnpm add svelte@${requiredSvelte.version}`].join("\n");
}
function assertCustomRenderer(what, from) {
  const inspection = inspectSvelte(from);
  if (!inspection.ok) throw new Error(customRendererMessage(inspection, what));
}

export {
  requiredSvelte,
  assertCustomRenderer
};
