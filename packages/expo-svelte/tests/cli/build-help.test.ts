import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const packageRoot = resolve(import.meta.dirname, "../..");
const cliEntry = join(packageRoot, "dist/node/cli.js");

describe("#205 item 1: expo-svelte build --help / -h", () => {
  test("build --help and build -h exit 0 with usage even outside a Svelte project", () => {
    const emptyDir = mkdtempSync(join(tmpdir(), "cli-build-help-"));
    try {
      for (const flag of ["--help", "-h"]) {
        const res = spawnSync(process.execPath, [cliEntry, "build", flag], {
          cwd: emptyDir,
          encoding: "utf8",
        });
        expect(res.status).toBe(0);
        expect(res.stdout).toContain("Usage: expo-svelte build");
        expect(res.stderr).toBe("");
      }

      // Negative control: running `build` without `--help` in an empty dir still fails cleanly instead of silently succeeding.
      const neg = spawnSync(process.execPath, [cliEntry, "build", "--platform", "invalid"], {
        cwd: emptyDir,
        encoding: "utf8",
      });
      expect(neg.status).not.toBe(0);
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
