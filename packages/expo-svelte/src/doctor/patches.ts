import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { packageRoot } from "../package-root.ts";
import type { Reader } from "./resolve.ts";

/** The directory of the library's optional consumer patch files, if any. */
export const patchesDirectory = resolve(packageRoot, "patches");

export type PatchSpec = {
  /** The patched package's name. */
  package: string;
  /** What the patch changes, in a line. */
  does: string;
  /** Where the package is found when an app does not depend on it itself: the installed package whose own dependency it is. */
  via?: string;
  /** The problems in the installed package, from its files and the patch file (an empty list means the patch is in). */
  inspect(installed: Reader, patch: string): string[];
};

/** Patch shape specs for consumer patches (empty: core Direct Svelte Engine requires zero patches). */
export const patchSpecs: readonly PatchSpec[] = [];

export type PatchFile = { package: string; version: string; file: string; path: string };

/** The patch files of a directory, named `<package>@<version>.patch` (a scoped package's slash is `__`). */
export function patchFiles(directory = patchesDirectory): PatchFile[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((file) => file.endsWith(".patch"))
    .sort()
    .map((file) => {
      const stem = file.slice(0, -".patch".length);
      const at = stem.lastIndexOf("@");
      if (at <= 0) throw new Error(`${file}: a patch is named <package>@<version>.patch`);
      return { package: stem.slice(0, at).replaceAll("__", "/"), version: stem.slice(at + 1), file, path: resolve(directory, file) };
    });
}

/** The key `patchedDependencies` uses for a patch. */
export const patchKey = (patch: Pick<PatchFile, "package" | "version">): string => `${patch.package}@${patch.version}`;
