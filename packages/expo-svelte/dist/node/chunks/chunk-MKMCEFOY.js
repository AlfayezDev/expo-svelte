import {
  packageRoot
} from "./chunk-VV3FTVYI.js";

// src/doctor/patches.ts
import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
var patchesDirectory = resolve(packageRoot, "patches");
var patchSpecs = [];
function patchFiles(directory = patchesDirectory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter((file) => file.endsWith(".patch")).sort().map((file) => {
    const stem = file.slice(0, -".patch".length);
    const at = stem.lastIndexOf("@");
    if (at <= 0) throw new Error(`${file}: a patch is named <package>@<version>.patch`);
    return { package: stem.slice(0, at).replaceAll("__", "/"), version: stem.slice(at + 1), file, path: resolve(directory, file) };
  });
}
var patchKey = (patch) => `${patch.package}@${patch.version}`;

export {
  patchSpecs,
  patchFiles,
  patchKey
};
